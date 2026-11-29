const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sidepanelSource = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function extract(source, startMarker, endMarker, returnName, injected = {}) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return new Function(...Object.keys(injected), `${source.slice(start, end)}\nreturn ${returnName};`)(...Object.values(injected));
}

const gotoA = 'https://www.google.com/goto?url=CAESopaque-token-A&gsessionid=abc';
const gotoB = 'https://www.google.com/goto?url=CAESopaque-token-B&gsessionid=abc';
const getGoogleResultLanguageFilter = extract(
  sidepanelSource,
  'const GOOGLE_RESULT_LANGUAGE_CODES =',
  'function renderResultLangsUi',
  'getGoogleResultLanguageFilter'
);

test('Google /goto links are resolved once per unique token across report results', async () => {
  const calls = [];
  const chrome = {
    runtime: {
      sendMessage: async (message) => {
        calls.push(message.url);
        if (message.url === gotoA) return { ok: true, url: 'https://publisher.example/story?id=1' };
        return { ok: false, url: '' };
      }
    }
  };
  const resolveLinks = extract(
    sidepanelSource,
    'function isGoogleGotoUrl(value) {',
    'function createReportHtml(report) {',
    'resolveGoogleGotoLinksInReport',
    { chrome, URL }
  );
  const report = {
    queries: [{ pages: [{ results: [
      { title: 'First', url: gotoA },
      { title: 'Duplicate', url: gotoA },
      { title: 'Unresolved', url: gotoB },
      { title: 'Already direct', url: 'https://publisher.example/direct' }
    ] }] }]
  };

  const stats = await resolveLinks(report);
  assert.deepEqual(calls.sort(), [gotoA, gotoB].sort());
  assert.equal(stats.total, 2);
  assert.equal(stats.resolved, 1);
  assert.equal(stats.unresolved, 1);
  assert.equal(report.queries[0].pages[0].results[0].url, 'https://publisher.example/story?id=1');
  assert.equal(report.queries[0].pages[0].results[1].url, 'https://publisher.example/story?id=1');
  assert.equal(report.queries[0].pages[0].results[2].url, gotoB, 'an unresolved token must not be guessed');
  assert.equal(report.queries[0].pages[0].results[3].url, 'https://publisher.example/direct');
});

test('background resolver validates Google /goto URLs and normalizes HTTP Location targets', async () => {
  const pendingGoogleGotoResolutions = new Map();
  let requestOptions;
  const fakeFetch = async (url, options) => {
    requestOptions = options;
    pendingGoogleGotoResolutions.get(url).finish('https://publisher.example/article');
    return { headers: { get: (name) => name === 'location' ? 'https://publisher.example/article' : null } };
  };
  const functions = extract(
    backgroundSource,
    'function normalizeGoogleGotoDestination(destination, sourceUrl) {',
    'async function reserveGoogleSearchSlot(state, tabId, url) {',
    '({ normalizeGoogleGotoDestination, resolveGoogleGotoUrl })',
    { pendingGoogleGotoResolutions, fetch: fakeFetch, URL, setTimeout, clearTimeout }
  );

  const resolved = await functions.resolveGoogleGotoUrl(gotoA);
  assert.equal(resolved, 'https://publisher.example/article');
  assert.equal(requestOptions.method, 'GET');
  assert.equal(requestOptions.redirect, 'manual');
  assert.equal(requestOptions.credentials, 'include');
  assert.equal(functions.normalizeGoogleGotoDestination('javascript:alert(1)', gotoA), '');
  assert.equal(functions.normalizeGoogleGotoDestination('https://www.google.com/goto?url=next', gotoA), '');
  await assert.rejects(() => functions.resolveGoogleGotoUrl('https://example.com/not-google'), /Разрешены только ссылки Google/);
});

test('Google /goto resolver reads Location from response headers, including non-3xx responses', () => {
  const getLocation = extract(
    backgroundSource,
    'function getGoogleGotoLocationHeader(responseHeaders) {',
    '// Google /goto normally responds',
    'getGoogleGotoLocationHeader'
  );
  assert.equal(getLocation([
    { name: 'content-type', value: 'text/html' },
    { name: 'Location', value: 'https://publisher.example/article' }
  ]), 'https://publisher.example/article');
  assert.equal(getLocation([{ name: 'location', value: '' }]), '');
  assert.equal(getLocation([{ name: 'content-type', value: 'text/html' }]), '');
  assert.ok(backgroundSource.includes('chrome.webRequest.onHeadersReceived.addListener'));
  assert.ok(backgroundSource.includes("{ urls: ['https://www.google.com/goto*'] }, ['responseHeaders']"));
});


test('direct-address discovery ignores opaque CAES tokens but unwraps legacy Google /url links', () => {
  const helpers = extract(
    sidepanelSource,
    'function isGoogleGotoUrl(value) {',
    'async function resolveGoogleGotoLinksInReport(report) {',
    '({ normalizeDirectGoogleResultUrl, getDirectGoogleResultUrlFromAnchor, getGoogleDisplayUrlMetadata })',
    { URL }
  );
  assert.equal(helpers.normalizeDirectGoogleResultUrl('CAESopaque-token', 'https://www.google.com/'), '');
  assert.equal(helpers.normalizeDirectGoogleResultUrl('/goto?url=CAESopaque-token', 'https://www.google.com/'), '');
  assert.equal(
    helpers.normalizeDirectGoogleResultUrl('https://www.google.com/url?q=https%3A%2F%2Fpublisher.example%2Fstory', 'https://www.google.com/'),
    'https://publisher.example/story'
  );
  const anchor = { href: 'https://www.google.com/goto?url=CAESopaque-token', getAttribute: (name) => name === 'href' ? '/goto?url=CAESopaque-token' : name === 'ping' ? '/url?url=CAESopaque-token' : null };
  assert.equal(helpers.getDirectGoogleResultUrlFromAnchor(anchor, 'https://www.google.com/search?q=test'), '');
  assert.equal(helpers.getGoogleDisplayUrlMetadata('https://ugm.ac.id › berita › title...').siteUrlHint, 'https://ugm.ac.id/');
});

test('direct JSON/HTML addresses skip Google redirect requests for that token', async () => {
  const pendingGoogleGotoResolutions = [];
  const chrome = { runtime: { sendMessage: async (message) => { pendingGoogleGotoResolutions.push(message.url); return { ok: false, url: '' }; } } };
  const resolveLinks = extract(
    sidepanelSource,
    'function isGoogleGotoUrl(value) {',
    'function createReportHtml(report) {',
    'resolveGoogleGotoLinksInReport',
    { chrome, URL }
  );
  const report = { queries: [{ pages: [{ results: [
    { title: 'From JSON', url: 'https://publisher.example/json', urlSource: '2captcha-json', googleGotoSourceUrl: gotoA },
    { title: 'Duplicate token', url: gotoA, googleGotoSourceUrl: gotoA, siteUrlHint: 'https://publisher.example/' }
  ] }] }] };
  const stats = await resolveLinks(report);
  assert.deepEqual(pendingGoogleGotoResolutions, [], 'no Google request is needed when JSON/HTML already supplied the destination');
  assert.equal(report.queries[0].pages[0].results[1].url, 'https://publisher.example/json');
  assert.equal(stats.total, 1);
  assert.equal(stats.resolved, 1);
  assert.equal(stats.fromJson, 1);
  assert.equal(stats.fromRedirect, 0);
});

test('Google /goto redirect capture is scoped to the Google endpoint', () => {
  assert.match(backgroundSource, /onBeforeRedirect\.addListener[\s\S]*?https:\/\/www\.google\.com\/goto\*/);
  assert.match(backgroundSource, /redirect:\s*'manual'/);
  assert.ok(backgroundSource.includes('chrome.webRequest.onHeadersReceived.addListener'));
  assert.ok(backgroundSource.includes("{ urls: ['https://www.google.com/goto*'] }, ['responseHeaders']"));
});

test('downloaded reports retry unresolved Google /goto links and replace every matching anchor', () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(2, 5);
  assert.match(script, /test-extension-id/);
  assert.match(script, /RESOLVE_GOOGLE_GOTO_URL/);
  assert.match(script, /chrome\.runtime\.sendMessage/);
  assert.match(script, /link\.href = destination/);
  assert.match(script, /data-google-goto-display/);
  assert.match(script, /const MIN_REQUEST_INTERVAL_MS = 2500/);
  assert.match(script, /const INITIAL_RETRY_DELAY_MS = 15000/);
  assert.match(script, /const MAX_RETRY_DELAY_MS = 60 \* 1000/);
  assert.match(script, /const retryStates = new Map/);
  assert.doesNotMatch(script, /attempt < 2/);
  assert.doesNotMatch(script, /Retry once/);
  assert.doesNotMatch(script, /PLACEHOLDER/);
});


test('report keeps retrying unresolved Google /goto links with capped exponential backoff and request spacing', async () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(0, 1).replace(/^<script>|<\/script>$/g, '');
  let now = 1_000_000;
  const fakeDate = { now: () => now };
  const timers = [];
  const fakeSetTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    timers.push(timer);
    return timer;
  };
  const fakeClearTimeout = (timer) => { if (timer) timer.cleared = true; };
  const attributes = { 'data-google-goto-source': gotoA, 'data-google-goto-display': 'true' };
  const link = {
    href: gotoA,
    textContent: gotoA,
    getAttribute: (name) => attributes[name] ?? null,
    removeAttribute: (name) => { delete attributes[name]; },
    closest: () => null
  };
  const summary = { textContent: '' };
  const document = {
    getElementById: (id) => id === 'google-goto-summary' ? summary : null,
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '[data-google-goto-source]' ? [link] : []
  };
  let sendCount = 0;
  const mockChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (_extensionId, message, callback) => {
        assert.equal(message.url, gotoA);
        sendCount++;
        callback(sendCount === 1
          ? { ok: false, url: '' }
          : { ok: true, url: 'https://publisher.example/recovered' });
      }
    }
  };
  const windowStub = { location: { protocol: 'https:', href: 'https://reports.example/report.html', pathname: '/report.html' } };
  const execute = new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', 'Date', script);
  execute(document, mockChrome, URL, fakeSetTimeout, fakeClearTimeout, windowStub, fakeDate);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sendCount, 1, 'the first attempt is made immediately');
  const retryTimer = timers.find((timer) => !timer.cleared);
  assert.ok(retryTimer);
  assert.equal(retryTimer.delay, 15000, 'first retry waits 15 seconds');
  assert.match(summary.textContent, /повторные проверки продолжаются/);

  now += 15000;
  retryTimer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sendCount, 2, 'the same URL is attempted again after its backoff');
  assert.equal(link.href, 'https://publisher.example/recovered');
  assert.equal(attributes['data-google-goto-source'], undefined);
  assert.match(summary.textContent, /разрешено 1 из 1/);
});

test('report retry backoff never exceeds 60 seconds after repeated failures', async () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(0, 1).replace(/^<script>|<\/script>$/g, '');
  let now = 2_000_000;
  const timers = [];
  const fakeSetTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    timers.push(timer);
    return timer;
  };
  const fakeClearTimeout = (timer) => { if (timer) timer.cleared = true; };
  const attributes = { 'data-google-goto-source': gotoA, 'data-google-goto-display': 'true' };
  const link = {
    href: gotoA,
    textContent: gotoA,
    getAttribute: (name) => attributes[name] ?? null,
    removeAttribute: (name) => { delete attributes[name]; },
    closest: () => null
  };
  const elements = new Map();
  const document = {
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, {
        textContent: '', hidden: false, disabled: false,
        getAttribute: () => null,
        setAttribute: () => {},
        addEventListener: () => {},
        remove: () => {}
      });
      return elements.get(id);
    },
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '[data-google-goto-source]' ? [link] : []
  };
  let sendCount = 0;
  const mockChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (_extensionId, _message, callback) => {
        sendCount++;
        callback({ ok: false, url: '' });
      }
    }
  };
  const windowStub = { location: { protocol: 'https:', href: 'https://reports.example/report.html', pathname: '/report.html' } };
  const execute = new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', 'Date', script);
  execute(document, mockChrome, URL, fakeSetTimeout, fakeClearTimeout, windowStub, { now: () => now });
  await new Promise((resolve) => setImmediate(resolve));

  const observedDelays = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const timer = timers.filter((item) => !item.cleared).at(-1);
    assert.ok(timer, `retry timer exists after failed attempt ${attempt + 1}`);
    observedDelays.push(timer.delay);
    now += timer.delay;
    timer.callback();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(observedDelays, [15000, 30000, 60000]);
  assert.equal(sendCount, 4);
  const cappedTimer = timers.filter((item) => !item.cleared).at(-1);
  assert.ok(cappedTimer);
  assert.equal(cappedTimer.delay, 60000, 'all later retries are capped at one minute');
});

test('report builder marks unresolved result links in both heading and visible URL', () => {
  const helpers = extract(
    sidepanelSource,
    'function isGoogleGotoUrl(value) {',
    '// A result may contain a direct destination in a structured API field',
    'isGoogleGotoUrl',
    { URL }
  );
  const createResolverScript = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const createHtml = extract(
    sidepanelSource,
    'function createReportHtml(report) {',
    'function sleep(ms) {',
    'createReportHtml',
    {
      URL,
      isGoogleGotoUrl: helpers,
      getGoogleResultLanguageFilter,
      createReportGoogleGotoResolverScript: createResolverScript,
      normalizeRegionFilterUrl: (value) => { try { const url = new URL(String(value || '')); url.hash = ''; url.hostname = url.hostname.toLowerCase().replace(/^www\./, ''); return url.toString(); } catch (_) { return String(value || '').trim(); } },
      escapeHtml: (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    }
  );
  const html = createHtml({
    profile: { name: 'Test profile', interfaceLang: 'en', resultLangs: 'en', region: 'US' },
    queries: [{
      query: 'example query',
      pages: [{
        url: 'https://www.google.com/search?q=example',
        totalText: 'About 1 result',
        results: [{ title: 'Result title', url: gotoA, snippet: 'Result snippet' }]
      }]
    }],
    periodLabel: 'Last month',
    searchBackend: '2captcha',
    createdAt: '2026-11-29',
    selectedQueryCount: 1,
    startedQueryCount: 1,
    stoppedByUser: false,
    googleBlocked: false,
    googleSearchMinIntervalSeconds: 2,
    twoCaptchaMaxConcurrentTasks: 1,
    mediaFilter: { status: 'disabled' },
    domainFilter: { status: 'completed', excludedDomains: 1, excludedDomainList: ['excluded.example'], excludedUniqueLinks: 2, excludedResultEntries: 3 },
    googleGotoResolution: { total: 1, resolved: 0, unresolved: 1, fromJson: 0, fromHtml: 0, fromRedirect: 0, domainHints: 0 },
    periodSelection: {}
  });
  assert.match(html, /data-google-goto-source="https:\/\/www\.google\.com\/goto/);
  assert.match(html, /data-google-goto-display="true"/);
  assert.match(html, /google-goto-summary/);
  assert.match(html, /google-region-monitor:report-id/);
  assert.match(html, /report-autosave-button/);
  assert.match(html, /domain-filter-summary/);
  assert.match(html, /report-results-summary/);
  assert.match(html, /excluded\.example/);
  assert.match(html, /test-extension-id/);
});

test('external Google /goto resolution is restricted to local HTML report senders', () => {
  const isLocalReportFileSender = extract(
    backgroundSource,
    'function isLocalReportFileSender(sender) {',
    'function getGoogleGotoLocationHeader(responseHeaders) {',
    'isLocalReportFileSender',
    { URL }
  );
  assert.equal(isLocalReportFileSender({ url: 'file:///C:/reports/report.html' }), true);
  assert.equal(isLocalReportFileSender({ url: 'file:///tmp/report.html' }), true);
  assert.equal(isLocalReportFileSender({ url: 'https://example.com/report.html' }), false);
  assert.equal(isLocalReportFileSender({ url: 'chrome-extension://id/report.html' }), false);
  assert.equal(isLocalReportFileSender({ url: '' }), false);
  assert.match(backgroundSource, /runtime\.onMessageExternal\?\.addListener[\s\S]*?RESOLVE_GOOGLE_GOTO_URL/);
  assert.deepEqual(manifest.externally_connectable?.matches, ['file:///*']);
});

test('report resolver updates duplicate title and URL links in the open document', async () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(0, 1).replace(/^<script>|<\/script>$/g, '');
  const attributes = (display) => ({
    'data-google-goto-source': gotoA,
    ...(display ? { 'data-google-goto-display': 'true' } : {})
  });
  const makeLink = (display) => {
    const attrs = attributes(display);
    return {
      href: gotoA,
      textContent: display ? gotoA : 'Result title',
      getAttribute: (name) => attrs[name] ?? null,
      removeAttribute: (name) => { delete attrs[name]; },
      attrs
    };
  };
  const titleLink = makeLink(false);
  const urlLink = makeLink(true);
  const summary = { textContent: '' };
  let sendCount = 0;
  const mockChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (extensionId, message, callback) => {
        sendCount++;
        assert.equal(extensionId, 'test-extension-id');
        assert.equal(message.url, gotoA);
        callback({ ok: true, url: 'https://publisher.example/live' });
      }
    }
  };
  const document = {
    getElementById: (id) => id === 'google-goto-summary' ? summary : null,
    querySelector: () => null,
    querySelectorAll: () => [titleLink, urlLink]
  };
  const windowStub = { location: { protocol: 'file:', href: 'file:///tmp/report.html', pathname: '/tmp/report.html' } };

  const execute = new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', script);
  execute(document, mockChrome, URL, setTimeout, clearTimeout, windowStub);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sendCount, 1, 'one network message is sent for each unique token');
  assert.equal(titleLink.href, 'https://publisher.example/live');
  assert.equal(urlLink.href, 'https://publisher.example/live');
  assert.equal(urlLink.textContent, 'https://publisher.example/live');
  assert.equal(titleLink.textContent, 'Result title');
  assert.equal(titleLink.attrs['data-google-goto-source'], undefined);
  assert.equal(urlLink.attrs['data-google-goto-source'], undefined);
  assert.match(summary.textContent, /разрешено 1 из 1/);
});



test('report removes asynchronously resolved excluded domains and refreshes saved report statistics', async () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(0, 1, ['example.com']).replace(/^<script>|<\/script>$/g, '');
  const activeCards = [];
  const activeLinks = [];
  const makeCard = () => {
    const attrs = { 'data-report-result-card': 'true' };
    const card = {
      removed: false,
      getAttribute: (name) => attrs[name] ?? null,
      remove: () => { card.removed = true; }
    };
    activeCards.push(card);
    const makeLink = (display) => {
      const linkAttrs = {
        'data-google-goto-source': gotoA,
        ...(display ? { 'data-google-goto-display': 'true' } : {}),
        ...(display ? {} : { 'data-report-result-link': 'true' })
      };
      const link = {
        href: gotoA,
        textContent: display ? gotoA : 'Excluded publisher result',
        getAttribute: (name) => linkAttrs[name] ?? null,
        removeAttribute: (name) => { delete linkAttrs[name]; },
        closest: () => card
      };
      activeLinks.push(link);
      return link;
    };
    return { card, titleLink: makeLink(false), urlLink: makeLink(true) };
  };
  const first = makeCard();
  const duplicate = makeCard();
  const summary = { textContent: '' };
  const domainStats = {
    textContent: '',
    getAttribute: (name) => ({
      'data-excluded-domains': '1',
      'data-excluded-unique-links': '0',
      'data-excluded-result-entries': '0'
    })[name] ?? null
  };
  const resultsSummary = { textContent: '' };
  const document = {
    getElementById: (id) => ({
      'google-goto-summary': summary,
      'domain-filter-stats': domainStats,
      'report-results-summary': resultsSummary
    })[id] || null,
    querySelector: () => null,
    querySelectorAll: (selector) => {
      if (selector === '[data-google-goto-source]') return activeLinks.filter((link) => link.getAttribute('data-google-goto-source'));
      if (selector === 'article.result[data-report-result-card="true"]') return activeCards.filter((card) => !card.removed);
      if (selector === 'a[data-report-result-link="true"]') return activeLinks.filter((link) => !link.closest().removed && link.getAttribute('data-report-result-link') === 'true');
      return [];
    }
  };
  const mockChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (_extensionId, message, callback) => {
        assert.equal(message.url, gotoA);
        callback({ ok: true, url: 'https://news.example.com/story' });
      }
    }
  };
  const windowStub = { location: { protocol: 'file:', href: 'file:///tmp/report.html', pathname: '/tmp/report.html' } };
  const execute = new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', script);
  execute(document, mockChrome, URL, setTimeout, clearTimeout, windowStub);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(first.card.removed, true);
  assert.equal(duplicate.card.removed, true);
  assert.match(domainStats.textContent, /исключено уникальных ссылок: 1/);
  assert.match(domainStats.textContent, /удалено вхождений: 2/);
  assert.match(resultsSummary.textContent, /Результатов в отчёте: 0/);
  assert.match(summary.textContent, /удалено по фильтру доменов 2/);
});

test('report can write resolved links back into the selected original HTML file', async () => {
  const scriptFactory = extract(
    sidepanelSource,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = []) {',
    'function createReportHtml(report) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const script = scriptFactory(0, 1).replace(/^<script>|<\/script>$/g, '');
  new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', script);

  const attrs = { 'data-google-goto-source': gotoA, 'data-google-goto-display': 'true' };
  const link = {
    href: gotoA,
    textContent: gotoA,
    getAttribute: (name) => attrs[name] ?? null,
    removeAttribute: (name) => { delete attrs[name]; }
  };
  const summary = { textContent: '' };
  const status = { textContent: '' };
  let clickHandler;
  const button = {
    hidden: false,
    disabled: false,
    addEventListener: (event, handler) => { if (event === 'click') clickHandler = handler; }
  };
  const reportId = 'report-id-123';
  let written = '';
  let openedPicker = false;
  const handle = {
    name: 'report.html',
    getFile: async () => ({ text: async () => `<meta name="google-region-monitor:report-id" content="${reportId}">` }),
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
    createWritable: async () => ({
      write: async (value) => { written = value; },
      close: async () => {},
      abort: async () => {}
    })
  };
  const document = {
    doctype: { name: 'html' },
    getElementById: (id) => ({
      'google-goto-summary': summary,
      'report-autosave-button': button,
      'report-autosave-status': status
    })[id] || null,
    querySelector: () => ({ getAttribute: () => reportId }),
    querySelectorAll: () => [link],
    documentElement: {
      get outerHTML() {
        return `<html><head><meta name="google-region-monitor:report-id" content="${reportId}"></head><body><a href="${link.href}">${link.textContent}</a></body></html>`;
      }
    }
  };
  const mockChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (_extensionId, message, callback) => {
        assert.equal(message.url, gotoA);
        callback({ ok: true, url: 'https://publisher.example/saved' });
      }
    }
  };
  const windowStub = {
    location: { protocol: 'file:', href: 'file:///reports/report.html', pathname: '/reports/report.html' },
    showOpenFilePicker: async () => { openedPicker = true; return [handle]; },
    indexedDB: undefined
  };

  const execute = new Function('document', 'chrome', 'URL', 'setTimeout', 'clearTimeout', 'window', script);
  execute(document, mockChrome, URL, setTimeout, clearTimeout, windowStub);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(link.href, 'https://publisher.example/saved');
  assert.equal(attrs['data-google-goto-source'], undefined);
  assert.equal(typeof clickHandler, 'function');

  await clickHandler();
  assert.equal(openedPicker, true);
  assert.match(written, /^<!doctype html>\n/);
  assert.match(written, /https:\/\/publisher\.example\/saved/);
  assert.doesNotMatch(written, /data-google-goto-source/);
  assert.match(status.textContent, /Автосохранение включено/);
});
