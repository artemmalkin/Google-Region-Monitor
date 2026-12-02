const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');

function extractBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing function marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

const validationSource = extractBetween('function validateRemoteMonitorSettings(', '\nasync function applyRemoteMonitorSettings(');
const parserSource = extractBetween('function extractReleaseAnnouncements(', '\nfunction renderMonitorAnnouncements(');
const { validateRemoteMonitorSettings, extractReleaseAnnouncements } = new Function(
  'VALID_SEARCH_MODES',
  `${validationSource}\n${parserSource}\nreturn { validateRemoteMonitorSettings, extractReleaseAnnouncements };`
)(['browser', '2captcha', '2captcha-scrape', '2captcha+scrape']);

test('valid GRM-SETTINGS JSON is extracted from release notes and normalized as shared settings', () => {
  const releaseBody = [
    '# Release notes',
    'Changes are listed above.',
    '',
    '<!-- GRM-SETTINGS -->',
    JSON.stringify({
      searchBackend: '2captcha-scrape',
      period: 'w',
      maxPages: 5,
      googleSearchMinIntervalSeconds: 4,
      twoCaptchaMaxConcurrentTasks: 2,
      chatGPTRegionFilterEnabled: true,
      chatGPTReasoningEnabled: false,
      chatGPTReasoningEffort: 'high'
    }, null, 2),
    '<!-- /GRM-SETTINGS -->',
    '',
    '<!-- GRM-ANNOUNCEMENT:warning -->',
    'Maintenance starts soon.',
    '<!-- /GRM-ANNOUNCEMENT -->'
  ].join('\n');
  const result = extractReleaseAnnouncements(releaseBody);
  assert.equal(result.settingsBlockFound, true);
  assert.equal(result.settingsError, '');
  assert.deepEqual(result.settings, {
    searchBackend: '2captcha-scrape',
    period: 'w',
    maxPages: 5,
    googleSearchMinIntervalSeconds: 4,
    twoCaptchaMaxConcurrentTasks: 2,
    chatGPTRegionFilterEnabled: true,
    chatGPTReasoningEnabled: false,
    chatGPTReasoningEffort: 'high'
  });
  assert.doesNotMatch(result.description, /GRM-SETTINGS/);
  assert.doesNotMatch(result.description, /searchBackend/);
  assert.equal(result.announcements.length, 1);
  assert.equal(result.announcements[0].severity, 'warning');
});

test('partial shared settings are allowed and a JSON empty object can release all controls', () => {
  const partial = extractReleaseAnnouncements('<!-- GRM-SETTINGS -->\n{"maxPages": 10}\n<!-- /GRM-SETTINGS -->');
  assert.equal(partial.settingsError, '');
  assert.deepEqual(partial.settings, { maxPages: 10 });
  const empty = extractReleaseAnnouncements('<!-- GRM-SETTINGS -->\n{}\n<!-- /GRM-SETTINGS -->');
  assert.equal(empty.settingsError, '');
  assert.deepEqual(empty.settings, {});
});

test('invalid setting values and unknown keys do not replace the previous shared configuration', () => {
  const invalidRange = extractReleaseAnnouncements('<!-- GRM-SETTINGS -->\n{"maxPages": 4}\n<!-- /GRM-SETTINGS -->');
  assert.match(invalidRange.settingsError, /maxPages/);
  assert.equal(invalidRange.settings, null);
  assert.match(invalidRange.description, /GRM-SETTINGS/);
  const unknown = extractReleaseAnnouncements('<!-- GRM-SETTINGS -->\n{"twoCaptchaApiKey": "secret"}\n<!-- /GRM-SETTINGS -->');
  assert.match(unknown.settingsError, /неизвестный параметр/);
  assert.equal(unknown.settings, null);
  assert.match(unknown.description, /twoCaptchaApiKey/);
});

test('malformed or duplicated settings markers are retained in the release description', () => {
  const unclosed = extractReleaseAnnouncements('Release text\n<!-- GRM-SETTINGS -->\n{"maxPages": 3}');
  assert.equal(unclosed.settingsBlockFound, true);
  assert.match(unclosed.settingsError, /конечн.*маркер/);
  assert.match(unclosed.description, /GRM-SETTINGS/);
  const duplicated = extractReleaseAnnouncements([
    '<!-- GRM-SETTINGS -->{}<!-- /GRM-SETTINGS -->',
    '<!-- GRM-SETTINGS -->{}<!-- /GRM-SETTINGS -->'
  ].join('\n'));
  assert.match(duplicated.settingsError, /ровно один полный блок/);
});

test('no GRM-SETTINGS block is a valid signal to release shared overrides', () => {
  const result = extractReleaseAnnouncements('Only release notes and an ordinary announcement.');
  assert.equal(result.settingsBlockFound, false);
  assert.equal(result.settings, null);
  assert.equal(result.settingsError, '');
});

test('schema validation enforces types, values, and numeric limits', () => {
  assert.equal(validateRemoteMonitorSettings({ googleSearchMinIntervalSeconds: 0 }).ok, true);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaMaxConcurrentTasks: 10 }).ok, true);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaGoogleSearchType: 'news', twoCaptchaGoogleSearchWithAi: true }).ok, true);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaGoogleSearchType: 'web_news', twoCaptchaGoogleSearchWithAi: true }).ok, true);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaGoogleSearchType: 'images' }).ok, false);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaGoogleSearchWithAi: 'yes' }).ok, false);
  assert.equal(validateRemoteMonitorSettings({ chatGPTRegionFilterEnabled: false }).ok, true);
  assert.equal(validateRemoteMonitorSettings({ googleSearchMinIntervalSeconds: 601 }).ok, false);
  assert.equal(validateRemoteMonitorSettings({ twoCaptchaMaxConcurrentTasks: 0 }).ok, false);
  assert.equal(validateRemoteMonitorSettings({ chatGPTReasoningEnabled: 'yes' }).ok, false);
  assert.equal(validateRemoteMonitorSettings({ period: 'custom' }).ok, false);
  assert.equal(validateRemoteMonitorSettings(['d']).ok, false);
});

test('release settings JSON example and schema cover every configurable Release field', () => {
  const root = path.join(__dirname, '..');
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config', 'release-settings.example.json'), 'utf8'));
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'config', 'release-settings.schema.json'), 'utf8'));
  const expectedKeys = [
    'searchModePolicy', 'availableSearchModes', 'defaultSearchMode', 'period', 'maxPages',
    'googleSearchMinIntervalSeconds', 'twoCaptchaMaxConcurrentTasks', 'twoCaptchaGoogleSearchType',
    'twoCaptchaGoogleSearchWithAi', 'mediaRegionalityCheckEnabled', 'chatGPTRegionFilterEnabled',
    'chatGPTReasoningEnabled', 'chatGPTReasoningEffort'
  ];
  for (const key of expectedKeys) {
    assert.ok(Object.hasOwn(schema.properties, key), `Missing schema property ${key}`);
    assert.ok(Object.hasOwn(example, key), `Missing example property ${key}`);
  }
  assert.equal(validateRemoteMonitorSettings(example).ok, true);
  assert.equal(Object.hasOwn(schema.properties, 'twoCaptchaApiKey'), false);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  for (const key of [...expectedKeys, 'fixedSearchMode', 'searchBackend']) {
    assert.match(readme, new RegExp(`\`${key}\``), `README should document ${key}`);
  }
});

test('Release can restrict user choices or lock the combined Google Search API + Scrape mode', () => {
  const selectable = validateRemoteMonitorSettings({
    searchModePolicy: 'user-choice',
    availableSearchModes: ['2captcha-scrape', 'browser'],
    defaultSearchMode: '2captcha-scrape'
  });
  assert.equal(selectable.ok, true);

  const fixedCombined = validateRemoteMonitorSettings({
    searchModePolicy: 'fixed',
    fixedSearchMode: '2captcha+scrape'
  });
  assert.equal(fixedCombined.ok, true);

  assert.equal(validateRemoteMonitorSettings({
    searchModePolicy: 'fixed'
  }).ok, false);
  assert.equal(validateRemoteMonitorSettings({
    searchModePolicy: 'user-choice',
    availableSearchModes: ['browser'],
    defaultSearchMode: '2captcha-scrape'
  }).ok, false);
  assert.equal(validateRemoteMonitorSettings({
    availableSearchModes: ['browser', 'browser']
  }).ok, false);
  assert.equal(validateRemoteMonitorSettings({
    searchBackend: 'browser',
    searchModePolicy: 'user-choice',
    availableSearchModes: ['browser']
  }).ok, false);
});

test('fixed mode hides every alternative and leaves only the enforced search mode visible', () => {
  const helperSource = [
    extractBetween('function getRemoteSearchModeConfiguration() {', '\nfunction isSearchModeAvailable('),
    extractBetween("function syncSearchModeControls(preferredMode = '') {", '\nfunction isSearchModeAvailable(')
  ].join('\n');
  const options = ['browser', '2captcha', '2captcha-scrape', '2captcha+scrape'].map((value) => ({
    value, textContent: value, hidden: false
  }));
  const select = {
    options,
    value: 'browser',
    disabled: false,
    querySelector: (selector) => options.find((option) => selector === `option[value=\"${option.value}\"]`) || null
  };
  const status = { textContent: '' };
  const elements = { 'search-backend': select, 'search-mode-status': status };
  const sync = new Function('VALID_SEARCH_MODES', 'DEFAULT_AVAILABLE_SEARCH_MODES', 'remoteMonitorSettings', 'isRunning', 'elements', `
    const normalizeSearchMode = (mode) => VALID_SEARCH_MODES.includes(mode) ? mode : 'browser';
    const $ = (id) => elements[id];
    ${helperSource}
    return syncSearchModeControls;
  `)(['browser', '2captcha', '2captcha-scrape', '2captcha+scrape'], ['browser', '2captcha', '2captcha-scrape', '2captcha+scrape'], {
    searchModePolicy: 'fixed',
    fixedSearchMode: '2captcha+scrape'
  }, false, elements);
  sync('browser');
  assert.equal(select.value, '2captcha+scrape');
  assert.equal(select.disabled, true);
  assert.deepEqual(options.filter((option) => !option.hidden).map((option) => option.value), ['2captcha+scrape']);
  assert.match(status.textContent, /Режим фиксирован/);
});

test('provider page merger combines API and Scrape results by page and deduplicates URLs', () => {
  const helperSource = extractBetween('function getSearchResultPageNumber(', '\nfunction buildMonitorReportQueryList(');
  const merge = new Function(`${helperSource}\nreturn mergeProviderSearchPages;`)();
  const pages = merge([
    { key: 'google_search', label: 'Google Search API', result: { pages: [
      { url: 'https://www.google.com/search?q=x', results: [{ url: 'https://example.com/a', title: 'API A' }, { url: 'https://example.com/b', title: 'API B' }] }
    ] } },
    { key: 'scrape', label: '2Captcha Scrape', result: { pages: [
      { url: 'https://www.google.com/search?q=x&start=0', results: [{ url: 'https://example.com/a#top', title: 'Scrape A' }, { url: 'https://example.com/c', title: 'Scrape C' }] },
      { url: 'https://www.google.com/search?q=x&start=10', results: [{ url: 'https://example.com/d', title: 'Scrape D' }] }
    ] } }
  ]);
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0].sourceBackends, ['google_search', 'scrape']);
  assert.equal(pages[0].results.length, 3);
  assert.deepEqual(pages[0].results[0].searchSources, ['Google Search API', '2Captcha Scrape']);
  assert.equal(pages[1].pageNumber, 2);
  assert.equal(pages[1].results[0].url, 'https://example.com/d');
});

test('combined mode starts API and Scrape providers together and uses one shared task semaphore', () => {
  assert.match(source, /const settledProviders = await Promise\.allSettled\(providers\.map\(\(provider\) => provider\.run\(\)\)\)/);
  assert.match(source, /async function withTwoCaptchaTaskSlot/);
  assert.match(source, /function mergeProviderSearchPages/);
});

test('centrally managed controls are locked and the user API key is excluded from the schema', () => {
  assert.match(source, /function syncSearchModeControls/);
  assert.match(source, /availableSearchModes/);
  assert.match(source, /fixedSearchMode/);
  assert.match(source, /\['twoCaptchaMaxConcurrentTasks', 'two-captcha-max-concurrent-tasks'\]/);
  assert.match(source, /\['twoCaptchaGoogleSearchType', 'two-captcha-google-search-type'\]/);
  assert.match(source, /\['twoCaptchaGoogleSearchWithAi', 'two-captcha-google-search-with-ai'\]/);
  assert.match(source, /\['googleSearchMinIntervalSeconds', 'google-search-min-interval-seconds'\]/);
  assert.match(source, /chatgpt-region-reasoning-effort/);
  assert.doesNotMatch(validationSource, /twoCaptchaApiKey/);
  assert.match(source, /API-ключ 2Captcha по-прежнему хранится отдельно/);
});


test('background search throttling prefers the shared interval without replacing the local interval', async () => {
  const background = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  const reserveStart = background.indexOf('async function reserveGoogleSearchSlot(');
  const reserveEnd = background.indexOf('\nasync function configureSidePanel(', reserveStart);
  assert.notEqual(reserveStart, -1);
  assert.notEqual(reserveEnd, -1);
  const reserveSource = background.slice(reserveStart, reserveEnd);
  const reserveFactory = new Function('chrome', `
    const GOOGLE_SEARCH_INTERVAL_SETTING = 'googleSearchMinIntervalSeconds';
    const GOOGLE_SEARCH_LAST_REQUEST_SETTING = 'googleSearchLastRequestAt';
    let googleSearchLastRequestAtInMemory = 0;
    async function sleep() {}
    ${reserveSource}
    return reserveGoogleSearchSlot;
  `);
  let capturedUrl = '';
  const chromeMock = {
    storage: {
      local: {
        get: async () => ({
          googleSearchMinIntervalSeconds: 23,
          googleSearchLastRequestAt: 0,
          remoteMonitorSettings: { googleSearchMinIntervalSeconds: 0 }
        }),
        set: async () => {}
      }
    },
    tabs: { update: async (_tabId, options) => { capturedUrl = options.url; } }
  };
  const reserveGoogleSearchSlot = reserveFactory(chromeMock);
  const result = await reserveGoogleSearchSlot({ cancelled: false }, 42, 'https://www.google.com/search?q=global');
  assert.equal(result.intervalSeconds, 0);
  assert.equal(capturedUrl, 'https://www.google.com/search?q=global');
});

test('monitor UI overlays only remotely configured fields and keeps local credentials/preferences intact', async () => {
  const extractFunctionSource = (startMarker, endMarker) => {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start);
    assert.notEqual(start, -1, `Missing function marker: ${startMarker}`);
    assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
    return source.slice(start, end);
  };
  const helperSource = [
    validationSource,
    extractFunctionSource('function normalizeGoogleSearchMinInterval(value) {', "\n$('google-search-min-interval-seconds').addEventListener"),
    extractFunctionSource('function normalizeSearchMode(value) {', '\nfunction normalizeTwoCaptchaConcurrency(value) {'),
    extractFunctionSource('function normalizeTwoCaptchaConcurrency(value) {', '\nfunction normalizeTwoCaptchaGoogleSearchType(value) {'),
    extractFunctionSource('function normalizeTwoCaptchaGoogleSearchType(value) {', '\nfunction buildTwoCaptchaGoogleSearchApiUrl('),
    extractFunctionSource('function getRemoteSearchModeConfiguration() {', '\nfunction isSearchModeAvailable('),
    extractFunctionSource("function syncSearchModeControls(preferredMode = '') {", '\nfunction isSearchModeAvailable('),
    extractFunctionSource('function isSearchModeAvailable(mode) {', '\nfunction normalizeTwoCaptchaConcurrency('),
    extractFunctionSource('function syncTwoCaptchaGoogleSearchControls() {', '\nfunction syncRemoteMonitorSettingControls() {'),
    extractFunctionSource('function hasRemoteMonitorSetting(', '\nasync function loadMonitorSettingsFromStorage('),
    extractFunctionSource('function syncRemoteMonitorSettingControls(', '\nfunction renderRemoteMonitorSettingsStatus('),
    extractFunctionSource('function renderRemoteMonitorSettingsStatus(', '\nasync function loadMonitorSettingsFromStorage('),
    extractFunctionSource('async function loadMonitorSettingsFromStorage(', '\n$(' + "'search-backend'" + ').addEventListener')
  ].join('\n');
  const defaults = {
    regionMediaChatGPTFilterEnabled: false,
    regionMediaChatGPTReasoningEnabled: true,
    regionMediaChatGPTReasoningEffort: 'xhigh',
    googleSearchMinIntervalSeconds: 17,
    googleSearchBackend: 'browser',
    twoCaptchaApiKey: 'user-local-secret',
    twoCaptchaMaxConcurrentTasks: 7,
    monitorPeriod: 'm',
    monitorMaxPages: 2,
    twoCaptchaLastReportStats: null,
    remoteMonitorSettings: {
      searchBackend: '2captcha-scrape',
      maxPages: 5,
      googleSearchMinIntervalSeconds: 0,
      chatGPTRegionFilterEnabled: true,
      twoCaptchaGoogleSearchType: 'web_news',
      twoCaptchaGoogleSearchWithAi: true
    },
    remoteMonitorSettingsVersion: '1.12.0'
  };
  const elements = {};
  const searchOptions = [
    { value: 'browser', textContent: 'Обычный режим — мой браузер', hidden: false },
    { value: '2captcha', textContent: 'Google Search API', hidden: false },
    { value: '2captcha-scrape', textContent: '2Captcha Scrape', hidden: false },
    { value: '2captcha+scrape', textContent: 'Google Search API + Scrape', hidden: false }
  ];
  elements['search-backend'] = {
    value: '', disabled: false, options: searchOptions,
    querySelector: (selector) => searchOptions.find((option) => selector === `option[value=\"${option.value}\"]`) || null
  };
  const localChrome = { storage: { local: { get: async (fallbacks) => ({ ...fallbacks, ...defaults }) } } };
  const loader = new Function('chrome', 'elements', `
    const $ = (id) => elements[id] || (elements[id] = { value: '', checked: false, disabled: false, hidden: false, textContent: '', classList: { toggle() {} } });
    const REGION_CHATGPT_FILTER_SETTING = 'regionMediaChatGPTFilterEnabled';
    const REGION_CHATGPT_REASONING_SETTING = 'regionMediaChatGPTReasoningEnabled';
    const REGION_CHATGPT_REASONING_EFFORT_SETTING = 'regionMediaChatGPTReasoningEffort';
    const GOOGLE_SEARCH_MIN_INTERVAL_SETTING = 'googleSearchMinIntervalSeconds';
    const MONITOR_PERIOD_SETTING = 'monitorPeriod';
    const MONITOR_MAX_PAGES_SETTING = 'monitorMaxPages';
    const REMOTE_MONITOR_SETTINGS_STORAGE_KEY = 'remoteMonitorSettings';
    const REMOTE_MONITOR_SETTINGS_VERSION_STORAGE_KEY = 'remoteMonitorSettingsVersion';
    const SEARCH_BACKEND_SETTING = 'googleSearchBackend';
    const SEARCH_MODE_SETTING = 'googleSearchMode';
    const VALID_SEARCH_MODES = ['browser', '2captcha', '2captcha-scrape', '2captcha+scrape'];
    const DEFAULT_AVAILABLE_SEARCH_MODES = [...VALID_SEARCH_MODES];
    const TWO_CAPTCHA_KEY_SETTING = 'twoCaptchaApiKey';
    const TWO_CAPTCHA_CONCURRENCY_SETTING = 'twoCaptchaMaxConcurrentTasks';
    const TWO_CAPTCHA_GOOGLE_SEARCH_TYPE_SETTING = 'twoCaptchaGoogleSearchType';
    const TWO_CAPTCHA_GOOGLE_SEARCH_WITH_AI_SETTING = 'twoCaptchaGoogleSearchWithAi';
    const TWO_CAPTCHA_DEFAULT_CONCURRENCY = 3;
    const TWO_CAPTCHA_MAX_CONCURRENCY = 10;
    let remoteMonitorSettings = {};
    let remoteMonitorSettingsVersion = '';
    let twoCaptchaMaxConcurrentTasks = 3;
    const isRunning = false;
    function renderTwoCaptchaStats() {}
    function refreshPeriodControls() {}
    ${helperSource}
    return loadMonitorSettingsFromStorage;
  `);
  await loader(localChrome, elements)();
  assert.equal(elements['search-backend'].value, '2captcha-scrape');
  assert.equal(elements['search-backend'].disabled, true);
  assert.equal(elements['max-pages'].value, '5');
  assert.equal(elements['max-pages'].disabled, true);
  assert.equal(elements['period'].value, 'm');
  assert.equal(elements['period'].disabled, false);
  assert.equal(elements['google-search-min-interval-seconds'].value, '0');
  assert.equal(elements['google-search-min-interval-seconds'].disabled, true);
  assert.equal(elements['chatgpt-region-filter-enabled'].checked, true);
  assert.equal(elements['chatgpt-region-filter-enabled'].disabled, true);
  assert.equal(elements['chatgpt-region-reasoning-enabled'].checked, true);
  assert.equal(elements['chatgpt-region-reasoning-enabled'].disabled, false);
  assert.equal(elements['two-captcha-max-concurrent-tasks'].value, '7');
  assert.equal(elements['two-captcha-max-concurrent-tasks'].disabled, false);
  assert.equal(elements['two-captcha-api-key'].value, 'user-local-secret');
  assert.equal(elements['two-captcha-google-search-type'].value, 'web_news');
  assert.equal(elements['two-captcha-google-search-type'].disabled, true);
  assert.equal(elements['two-captcha-google-search-with-ai'].checked, true);
  assert.equal(elements['two-captcha-google-search-with-ai'].disabled, true);

  // On a fresh install there is no saved local mode; the Release default must win.
  defaults.googleSearchBackend = '';
  defaults.googleSearchMode = '';
  defaults.remoteMonitorSettings = {
    searchModePolicy: 'user-choice',
    availableSearchModes: ['2captcha-scrape', 'browser'],
    defaultSearchMode: '2captcha-scrape'
  };
  elements['search-backend'].value = '';
  await loader(localChrome, elements)();
  assert.equal(elements['search-backend'].value, '2captcha-scrape');
  assert.equal(elements['search-backend'].disabled, false);
  assert.equal(searchOptions.find((option) => option.value === 'browser').hidden, false);
  assert.equal(searchOptions.find((option) => option.value === '2captcha').hidden, true);
  assert.equal(searchOptions.find((option) => option.value === '2captcha-scrape').hidden, false);
});
