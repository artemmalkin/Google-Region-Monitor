const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');

const googleUrlHelpers = (() => {
  const start = source.indexOf('function isGoogleGotoUrl(value) {');
  const end = source.indexOf('async function resolveGoogleGotoLinksInReport(report) {', start);
  if (start < 0 || end < 0) throw new Error('Google result URL helpers not found');
  return new Function('URL', `${source.slice(start, end)}\nreturn {
    isGoogleGotoUrl, normalizeDirectGoogleResultUrl, getDirectGoogleResultUrlFromItem,
    getDirectGoogleResultUrlFromAnchor, getGoogleDisplayUrlMetadata
  };`)(URL);
})();

function getTaskScheduler(maxConcurrentTasks = 3, stopped = false) {
  const start = source.indexOf('let activeTwoCaptchaTasks = 0;');
  const end = source.indexOf('async function searchGoogleVia2Captcha(url, apiKey, maxPages, apiLog = [], searchOptions = {}) {', start);
  assert.notEqual(start, -1, 'Task scheduler not found');
  assert.notEqual(end, -1, 'Task scheduler end not found');
  return new Function('twoCaptchaMaxConcurrentTasks', 'stopRequested', `${source.slice(start, end)}\nreturn { withTwoCaptchaTaskSlot, runWithConcurrency };`)(maxConcurrentTasks, stopped);
}

function extractFunction(startMarker, endMarker, returnName, injected = {}) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing function marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  const body = source.slice(start, end);
  return new Function(...Object.keys(injected), `${body}\nreturn ${returnName};`)(...Object.values(injected));
}

const immediateTimeout = (callback) => { callback(); return 0; };

function htmlPage(items, text = '') { return JSON.stringify({ items, text }); }
function organicItems(page, count) {
  return Array.from({ length: count }, (_, index) => ({
    title: `Page ${page} result ${index + 1}`,
    url: `https://example.com/page-${page}-${index + 1}`,
    snippet: `Snippet ${index + 1}`,
    displayUrl: 'example.com'
  }));
}

class FakeDOMParser {
  parseFromString(raw) {
    const data = JSON.parse(raw);
    const headings = (data.items || []).map((item) => {
      const block = {
        querySelector(selector) {
          if (selector.includes('.VwiC3b')) return { textContent: item.snippet || '', innerText: item.snippet || '' };
          if (selector === 'cite') return { textContent: item.displayUrl || 'example.com', innerText: item.displayUrl || 'example.com' };
          return null;
        }
      };
      const anchor = { href: item.url, getAttribute: (name) => name === 'href' ? item.url : null, closest: () => block };
      return {
        textContent: item.title, innerText: item.title,
        closest: (selector) => selector === 'a[href]' ? anchor : block,
        querySelector: () => anchor,
        parentElement: block
      };
    });
    const root = { querySelectorAll: () => headings };
    return {
      body: { innerText: data.text || '', textContent: data.text || '' },
      querySelector: (selector) => selector === '#rso' ? root : null
    };
  }
}

function apiResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : '',
    url: 'https://scraper.2captcha.com/tasks/sync',
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => JSON.stringify(payload)
  };
}

function getScrapeFunction(overrides = {}) {
  const limit = Number(overrides.twoCaptchaMaxConcurrentTasks) || 3;
  const scheduler = getTaskScheduler(limit);
  return extractFunction(
    'async function searchGoogleVia2CaptchaScrape(url, apiKey, maxPages, apiLog = []) {',
    "$('stop-monitor').addEventListener('click'",
    'searchGoogleVia2CaptchaScrape',
    { ...googleUrlHelpers, ...scheduler, twoCaptchaMaxConcurrentTasks: limit, fetch: async () => { throw new Error('fetch not mocked'); }, setTimeout: immediateTimeout, stopRequested: false, DOMParser: FakeDOMParser, ...overrides }
  );
}

test('Scrape performs page tasks in parallel and preserves filters and page order', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      calls.push({ url, options, body });
      const page = Number(new URL(body.url).searchParams.get('start') || 0) / 10 + 1;
      return apiResponse({ status: 'pending', response_id: `scrape-${page}` }, 201);
    }
    const page = Number(String(url).split('/').pop().replace('scrape-', ''));
    return apiResponse({ status: 'success', http_code: 200, headers: { 'content-type': 'text/html' }, body: htmlPage(organicItems(page, 3)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch, twoCaptchaMaxConcurrentTasks: 3 })(
    'https://www.google.com/search?q=example&hl=id&gl=ID&lr=lang_id&tbs=qdr%3Aw&filter=0&num=10',
    'test-key', 3
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => call.body.task_type), ['scrape', 'scrape', 'scrape']);
  assert.deepEqual(calls.map((call) => call.body.data_format), ['raw', 'raw', 'raw']);
  assert.deepEqual(calls.map((call) => call.body.format), ['json', 'json', 'json']);
  const urls = calls.map((call) => new URL(call.body.url));
  assert.deepEqual(urls.map((url) => url.searchParams.get('start') || '0'), ['0', '10', '20']);
  for (const url of urls) {
    assert.equal(url.searchParams.get('hl'), 'id');
    assert.equal(url.searchParams.get('gl'), 'ID');
    assert.equal(url.searchParams.get('lr'), 'lang_id');
    assert.equal(url.searchParams.get('tbs'), 'qdr:w');
    assert.equal(url.searchParams.get('filter'), '0');
    assert.equal(url.searchParams.has('num'), false);
  }
  assert.deepEqual(result.pages.map((page) => page.results.length), [3, 3, 3]);
  assert.deepEqual(result.missingPages, []);
  assert.equal(result.pagesReceived, 3);
  assert.equal(result.resultsReceived, 9);
  assert.equal(result.tasks[2].responseId, 'scrape-3');
});

test('Scrape API exchange log captures response HTML and redacts the API key', async () => {
  const apiLog = [];
  const mockFetch = async (url, options) => options.method === 'POST'
    ? apiResponse({ status: 'pending', response_id: 'diagnostic-scrape' }, 201)
    : apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 1)) });
  await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=diagnostic', 'secret-scrape-key', 1, apiLog
  );
  const request = apiLog.find((item) => item.type === 'request');
  const response = apiLog.find((item) => item.type === 'response' && item.endpoint.includes('/tasks/result/'));
  assert.equal(request.body.task_type, 'scrape');
  assert.equal(request.headers.Authorization, 'Bearer [REDACTED]');
  assert.equal(response.httpStatus, 200);
  assert.ok(response.body.includes('example.com/page-1-1'));
  assert.equal(JSON.stringify(apiLog).includes('secret-scrape-key'), false);
});

test('Scrape does not misclassify ordinary Google SERP scripts as a CAPTCHA', async () => {
  const realGoogleScriptHtml = `<!doctype html><html><head><title>Google Search</title></head><body>
    <script>var hasCaptchaSupport=true; if (location.pathname.indexOf("/sorry/index") > -1) return false;</script>
    <div id="search"><div id="rso"><div class="MjjYud"><a href="/goto?url=encoded-result&amp;gsessionid=session"><h3>Example result title</h3></a></div></div></div>
  </body></html>`;
  class ModernGoogleDomParser {
    parseFromString() {
      const block = {
        querySelector(selector) {
          if (selector.includes('.VwiC3b')) return { textContent: 'A real search result snippet', innerText: 'A real search result snippet' };
          if (selector === 'cite') return { textContent: 'https://example.org › news', innerText: 'https://example.org › news' };
          return null;
        }
      };
      const anchor = {
        href: '/goto?url=encoded-result&gsessionid=session',
        getAttribute: (name) => name === 'href' ? '/goto?url=encoded-result&gsessionid=session' : null,
        closest: () => block
      };
      const heading = {
        textContent: 'Example result title', innerText: 'Example result title',
        closest: (selector) => selector === 'a[href]' ? anchor : block,
        querySelector: () => anchor,
        parentElement: block
      };
      const root = { querySelectorAll: () => [heading] };
      const body = {
        innerText: '',
        textContent: '',
        cloneNode: () => ({
          innerText: '',
          textContent: 'Example result title A real search result snippet',
          querySelectorAll: () => []
        })
      };
      return {
        body,
        querySelector: (selector) => selector === '#rso' ? root : null
      };
    }
  }
  const mockFetch = async (url, options) => options.method === 'POST'
    ? apiResponse({ status: 'pending', response_id: 'real-html' }, 201)
    : apiResponse({ status: 'success', http_code: 200, body: realGoogleScriptHtml });
  const result = await getScrapeFunction({ fetch: mockFetch, DOMParser: ModernGoogleDomParser, ...googleUrlHelpers })(
    'https://www.google.com/search?q=example&tbs=qdr%3Aw', 'test-key', 1
  );
  assert.equal(result.googleBlocked, false);
  assert.equal(result.pagesReceived, 1);
  assert.equal(result.resultsReceived, 1);
  assert.equal(result.pages[0].results[0].title, 'Example result title');
  assert.match(result.pages[0].results[0].displayUrl, /example\.org/);
});

test('Scrape stops pagination when Google returns an automated-traffic page', async () => {
  let calls = 0;
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      calls++;
      return apiResponse({ status: 'pending', response_id: 'blocked-page' }, 201);
    }
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage([], 'Our systems have detected unusual traffic from your computer network.') });
  };
  const result = await getScrapeFunction({ fetch: mockFetch, twoCaptchaMaxConcurrentTasks: 1 })(
    'https://www.google.com/search?q=blocked&tbs=qdr%3Aw', 'test-key', 4
  );
  assert.equal(calls, 1);
  assert.equal(result.googleBlocked, true);
  assert.deepEqual(result.missingPages, [1, 2, 3, 4]);
  assert.match(result.errors[0].message, /CAPTCHA|ограничение/i);
});

test('Scrape polls a pending async task using response_id without duplicating the task', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    calls.push({ url, method: options.method });
    if (options.method === 'POST') {
      return apiResponse({ status: 'pending' }, 408, { 'x-debug': JSON.stringify({ response_id: 'pending-scrape' }) });
    }
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 2)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=pending', 'test-key', 1
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'GET');
  assert.match(calls[1].url, /pending-scrape$/);
  assert.equal(result.pages[0].results.length, 2);
});


test('Scrape continues polling beyond the former two-minute limit', async () => {
  let pollCount = 0;
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') return apiResponse({ status: 'pending', response_id: 'long-running-scrape' }, 201);
    pollCount++;
    if (pollCount <= 40) return apiResponse({ status: 'pending' }, 202);
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 1)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=long-running', 'test-key', 1
  );
  assert.equal(pollCount, 41);
  assert.equal(result.pagesReceived, 1);
  assert.deepEqual(result.missingPages, []);
});

test('Scrape retries task creation after HTTP 503 using Retry-After', async () => {
  let postCount = 0;
  const apiLog = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      postCount++;
      if (postCount === 1) return apiResponse({ status: 'error', error: 'Service overloaded' }, 503, { 'retry-after': '7' });
      return apiResponse({ status: 'pending', response_id: 'after-overload' }, 201);
    }
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 1)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=overloaded', 'test-key', 1, apiLog
  );
  assert.equal(postCount, 2);
  assert.equal(result.tasks[0].retryCount, 1);
  const retry = apiLog.find((item) => item.type === 'retry');
  assert.equal(retry.delayMs, 7000);
  assert.equal(result.pagesReceived, 1);
});

test('Scrape retries a completed page task after temporary target-site network/5xx failure', async () => {
  const postCounts = new Map();
  const responsePages = new Map();
  const apiLog = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const page = Number(new URL(body.url).searchParams.get('start') || 0) / 10 + 1;
      const attempt = (postCounts.get(page) || 0) + 1;
      postCounts.set(page, attempt);
      const responseId = `retry-page-${page}-${attempt}`;
      responsePages.set(responseId, { page, attempt });
      return apiResponse({ status: 'pending', response_id: responseId }, 201);
    }
    const responseId = String(url).split('/').pop();
    const { page, attempt } = responsePages.get(responseId);
    if (page === 1 && attempt === 1) {
      return apiResponse({ status: 'error', http_code: 503, error: 'net::ERR_CONNECTION_RESET' });
    }
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(page, 2)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch, twoCaptchaMaxConcurrentTasks: 3 })(
    'https://www.google.com/search?q=retry-pages', 'test-key', 3, apiLog
  );
  assert.deepEqual(result.missingPages, []);
  assert.equal(result.pagesReceived, 3);
  assert.equal(postCounts.get(1), 2);
  assert.equal(postCounts.get(2), 1);
  assert.equal(postCounts.get(3), 1);
  assert.deepEqual(result.tasks[0].responseIds, ['retry-page-1-1', 'retry-page-1-2']);
  assert.equal(result.tasks[0].retryCount, 1);
  assert.equal(result.pages[0].results.length, 2);
  assert.ok(apiLog.some((entry) => entry.type === 'retry' && /temporary|временная ошибка загрузки страницы 1/i.test(entry.reason)));
});

test('Scrape recovers pages 1–3 and keeps pages 4–10 when the first batch has temporary errors', async () => {
  const postCounts = new Map();
  const responsePages = new Map();
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const page = Number(new URL(body.url).searchParams.get('start') || 0) / 10 + 1;
      const attempt = (postCounts.get(page) || 0) + 1;
      postCounts.set(page, attempt);
      const responseId = `first-batch-${page}-${attempt}`;
      responsePages.set(responseId, { page, attempt });
      return apiResponse({ status: 'pending', response_id: responseId }, 201);
    }
    const responseId = String(url).split('/').pop();
    const { page, attempt } = responsePages.get(responseId);
    if (page <= 3 && attempt === 1) {
      return apiResponse({ status: 'error', http_code: 0, error: 'net::ERR_CONNECTION_RESET' });
    }
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(page, 1)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch, twoCaptchaMaxConcurrentTasks: 3 })(
    'https://www.google.com/search?q=ten-pages', 'test-key', 10
  );
  assert.equal(result.pagesReceived, 10);
  assert.deepEqual(result.missingPages, []);
  assert.deepEqual(result.pages.map((page) => Number(new URL(page.url).searchParams.get('start') || 0) / 10 + 1), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (let page = 1; page <= 10; page++) assert.equal(postCounts.get(page), page <= 3 ? 2 : 1);
});

test('Scrape adds per-request AbortSignal timeouts for task creation and result polling', async () => {
  const signals = [];
  const mockFetch = async (url, options) => {
    signals.push(options.signal);
    if (options.method === 'POST') return apiResponse({ status: 'pending', response_id: 'timeout-signal' }, 201);
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 1)) });
  };
  await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=timeout-signal', 'test-key', 1
  );
  assert.equal(signals.length, 2);
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  }
});

test('Scrape retries transient polling network failures without creating a duplicate task', async () => {
  let postCount = 0;
  let pollCount = 0;
  const apiLog = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      postCount++;
      return apiResponse({ status: 'pending', response_id: 'retry-poll' }, 201);
    }
    pollCount++;
    if (pollCount === 1) throw new Error('temporary fetch failure');
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(1, 1)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=retry-poll', 'test-key', 1, apiLog
  );
  assert.equal(postCount, 1);
  assert.equal(pollCount, 2);
  assert.equal(result.pagesReceived, 1);
  assert.ok(apiLog.some((entry) => entry.type === 'retry' && entry.reason.includes('Сетевая ошибка')));
});

test('Scrape honours the configured global concurrency ceiling', async () => {
  let activeRequests = 0;
  let maxActiveRequests = 0;
  const pageForTask = new Map();
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const page = Number(new URL(body.url).searchParams.get('start') || 0) / 10 + 1;
      const responseId = `limited-${page}`;
      pageForTask.set(responseId, page);
      activeRequests++;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeRequests--;
      return apiResponse({ status: 'pending', response_id: responseId }, 201);
    }
    const responseId = String(url).split('/').pop();
    const page = pageForTask.get(responseId);
    return apiResponse({ status: 'success', http_code: 200, body: htmlPage(organicItems(page, 1)) });
  };
  const result = await getScrapeFunction({ fetch: mockFetch, twoCaptchaMaxConcurrentTasks: 2 })(
    'https://www.google.com/search?q=concurrency', 'test-key', 5
  );
  assert.equal(maxActiveRequests, 2);
  assert.equal(result.pagesReceived, 5);
  assert.deepEqual(result.pages.map((page) => page.results[0].url), [1, 2, 3, 4, 5].map((page) => `https://example.com/page-${page}-1`));
});

test('Scrape backend remains available in the normal monitoring UI', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  assert.match(html, /<option value="2captcha-scrape">2Captcha Scrape/);
  assert.equal(manifest.version, '1.12.0');
  assert.match(source, /task_type: 'scrape'/);
  assert.match(source, /searchGoogleVia2CaptchaScrape/);
});
