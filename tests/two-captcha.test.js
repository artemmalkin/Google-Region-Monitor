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

const twoCaptchaApiUrlHelpers = (() => {
  const start = source.indexOf('function normalizeTwoCaptchaGoogleSearchType(value) {');
  const end = source.indexOf('function hasRemoteMonitorSetting(key) {', start);
  if (start < 0 || end < 0) throw new Error('2Captcha Google Search URL helpers not found');
  return new Function('URL', `${source.slice(start, end)}\nreturn { normalizeTwoCaptchaGoogleSearchType, buildTwoCaptchaGoogleSearchApiUrl };`)(URL);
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
  const parameterNames = Object.keys(injected);
  const parameterValues = Object.values(injected);
  return new Function(...parameterNames, `${body}\nreturn ${returnName};`)(...parameterValues);
}

function response(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : '',
    url: 'https://scraper.2captcha.com/tasks/sync',
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => JSON.stringify(payload)
  };
}

const immediateTimeout = (callback) => { callback(); return 0; };

function organicItems(page, count, startPosition = (page - 1) * 10) {
  return Array.from({ length: count }, (_, index) => ({
    title: `Page ${page} result ${index + 1}`,
    url: `https://example.com/page-${page}-${index + 1}`,
    description: `Snippet ${index + 1}`,
    position: startPosition + index + 1,
    page_position: { page, position: index + 1 }
  }));
}

function htmlPage(items) { return JSON.stringify({ items }); }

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
      const anchor = {
        href: item.url,
        getAttribute: (name) => name === 'href' ? item.url : name === 'data-url' ? (item.dataUrl || null) : name === 'ping' ? (item.ping || null) : null,
        closest: () => block
      };
      return {
        textContent: item.title, innerText: item.title,
        closest: (selector) => selector === 'a[href]' ? anchor : block,
        querySelector: () => anchor,
        parentElement: block
      };
    });
    const root = { querySelectorAll: () => headings };
    return { querySelector: (selector) => selector === '#rso' ? root : null };
  }
}

function getSearchFunction(overrides = {}) {
  const limit = Number(overrides.twoCaptchaMaxConcurrentTasks) || 3;
  const scheduler = getTaskScheduler(limit);
  return extractFunction(
    'async function searchGoogleVia2Captcha(url, apiKey, maxPages, apiLog = [], searchOptions = {}) {',
    "$('stop-monitor').addEventListener('click'",
    'searchGoogleVia2Captcha',
    { ...googleUrlHelpers, ...twoCaptchaApiUrlHelpers, ...scheduler, twoCaptchaMaxConcurrentTasks: limit, fetch: async () => { throw new Error('fetch not mocked'); }, setTimeout: immediateTimeout, stopRequested: false, DOMParser: FakeDOMParser, ...overrides }
  );
}

function payloadForRange(pageStart, pageEnd, { structured = true, html = true } = {}) {
  const items = [];
  const htmlEntries = [];
  for (let page = pageStart; page <= pageEnd; page++) {
    const pageItems = organicItems(page, page === 1 ? 7 : 5, (page - 1) * 10);
    if (structured) items.push(...pageItems);
    if (html) htmlEntries.push(htmlPage(pageItems));
  }
  return {
    status: items.length || htmlEntries.length ? 'success' : 'no_results',
    results: 124,
    task_param: { pages: pageEnd - pageStart + 1 },
    groups: { organic: { items } },
    ...(html ? { html: htmlEntries } : {})
  };
}

test('2Captcha URL builder preserves supported Google options and drops filter, num, and start', () => {
  const input = 'https://www.google.com/search?q=climate&hl=en&gl=nl&lr=lang_en&tbs=qdr:w&safe=active&num=100&filter=0&start=20&tbm=isch&udm=2';
  const webUrl = new URL(twoCaptchaApiUrlHelpers.buildTwoCaptchaGoogleSearchApiUrl(input, 'web'));
  assert.equal(webUrl.searchParams.get('q'), 'climate');
  assert.equal(webUrl.searchParams.get('hl'), 'en');
  assert.equal(webUrl.searchParams.get('gl'), 'nl');
  assert.equal(webUrl.searchParams.get('lr'), 'lang_en');
  assert.equal(webUrl.searchParams.get('tbs'), 'qdr:w');
  assert.equal(webUrl.searchParams.get('safe'), 'active');
  for (const key of ['filter', 'num', 'start', 'tbm', 'udm']) assert.equal(webUrl.searchParams.has(key), false, `${key} should be removed for standard web search`);
  const newsUrl = new URL(twoCaptchaApiUrlHelpers.buildTwoCaptchaGoogleSearchApiUrl(input, 'news'));
  assert.equal(newsUrl.searchParams.get('udm'), '12');
  const aiUrl = new URL(twoCaptchaApiUrlHelpers.buildTwoCaptchaGoogleSearchApiUrl(input, 'ai_mode'));
  assert.equal(aiUrl.searchParams.get('udm'), '50');
  const webNewsUrl = new URL(twoCaptchaApiUrlHelpers.buildTwoCaptchaGoogleSearchApiUrl(input, 'web_news'));
  assert.equal(webNewsUrl.searchParams.has('udm'), false, 'combined mode starts with a standard Web URL before launching the News task');
});

test('News search uses udm=12, omits with_ai, and maps the news group across pages', async () => {
  let createBody;
  const newsItems = [
    { title: 'News first', url: 'https://news.example/first', description: 'First story', source: 'News One', time: '2 hours ago', position: 1, page_position: { page: 1, position: 1 } },
    { title: 'News second page', url: 'https://news.example/second', description: 'Second story', source: 'News Two', time: '1 day ago', position: 11 }
  ];
  const mockFetch = async (_url, options) => {
    if (options.method === 'POST') {
      createBody = JSON.parse(options.body);
      return response({ status: 'pending', response_id: 'news-task' });
    }
    return response({
      status: 'success', task_param: { pages: 2 }, layout: 'news',
      groups: { news: { items: newsItems } }
    });
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=climate&hl=en&gl=nl&filter=0&start=0', 'test-key', 2, [], { searchType: 'news', withAi: true }
  );
  const requestUrl = new URL(createBody.url);
  assert.equal(requestUrl.searchParams.get('udm'), '12');
  assert.equal(requestUrl.searchParams.has('filter'), false);
  assert.equal('with_ai' in createBody, false);
  assert.deepEqual(result.pages.map((page) => page.results.length), [1, 1]);
  assert.equal(result.pages[0].searchType, 'news');
  assert.equal(result.pages[0].results[0].source, 'News One');
  assert.equal(result.pages[0].results[0].time, '2 hours ago');
  assert.equal(result.pages[1].results[0].title, 'News second page');
  assert.equal(new URL(result.pages[1].url).searchParams.has('start'), false);
  assert.deepEqual(result.missingPages, []);
});


test('Web + News starts two Google Search API tasks, merges both result groups, and applies with_ai only to Web', async () => {
  const createdTasks = [];
  const payloads = {
    'web-task': {
      status: 'success', layout: 'organic', results: 1, task_param: { pages: 1 },
      groups: {
        organic: { items: [{ title: 'Web result', url: 'https://web.example/story', description: 'Web snippet', position: 1, page_position: { page: 1, position: 1 } }] },
        ai_overview: { text: 'AI Overview answer', sources: [{ url: 'https://ai.example/source', label: 'AI source', domain: 'ai.example' }] }
      }
    },
    'news-task': {
      status: 'success', layout: 'news', results: 1, task_param: { pages: 1 },
      groups: { news: { items: [{ title: 'News result', url: 'https://news.example/story', description: 'News snippet', source: 'News Desk', time: '1 hour ago', position: 1, page_position: { page: 1, position: 1 } }] } }
    }
  };
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const isNews = new URL(body.url).searchParams.get('udm') === '12';
      const responseId = isNews ? 'news-task' : 'web-task';
      createdTasks.push({ body, responseId });
      return response({ status: 'pending', response_id: responseId });
    }
    const responseId = decodeURIComponent(String(url).split('/').pop());
    return response(payloads[responseId]);
  };

  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=climate&hl=en&gl=nl&filter=0',
    'test-key', 1, [], { searchType: 'web_news', withAi: true }
  );

  assert.equal(createdTasks.length, 2);
  const webTask = createdTasks.find((item) => !new URL(item.body.url).searchParams.has('udm'));
  const newsTask = createdTasks.find((item) => new URL(item.body.url).searchParams.get('udm') === '12');
  assert.ok(webTask);
  assert.ok(newsTask);
  assert.equal(webTask.body.with_ai, true);
  assert.equal('with_ai' in newsTask.body, false);
  assert.deepEqual(result.tasks.map((task) => task.searchType), ['web', 'news']);
  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0].searchType, 'web_news');
  assert.equal(result.pages[0].aiOverview.text, 'AI Overview answer');
  assert.deepEqual(result.pages[0].results.map((item) => item.searchTypeLabel), ['Web', 'Web', 'News']);
  assert.deepEqual(result.pages[0].results.map((item) => item.url), [
    'https://web.example/story', 'https://ai.example/source', 'https://news.example/story'
  ]);
  assert.equal(result.pages[0].searchSources.web.resultsCount, 2);
  assert.equal(result.pages[0].searchSources.news.resultsCount, 1);
  assert.equal(result.pages[0].pageNumber, 1);
  assert.deepEqual(result.missingPages, []);
  assert.equal(result.errors.length, 0);
});

test('AI Mode uses udm=50 and includes the answer text and source citations in the report data', async () => {
  let createBody;
  const mockFetch = async (_url, options) => {
    if (options.method === 'POST') {
      createBody = JSON.parse(options.body);
      return response({ status: 'pending', response_id: 'ai-mode-task' });
    }
    return response({
      status: 'success', layout: 'ai_mode', results: -1, task_param: { pages: 1 },
      groups: { ai_overview: {
        text: '# Synthesized answer\\n\\nA useful summary from Google AI.',
        sources: [{ url: 'https://source.example/story', label: 'Source Story', domain: 'source.example' }]
      } }
    });
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=climate', 'test-key', 1, [], { searchType: 'ai_mode', withAi: true }
  );
  assert.equal(new URL(createBody.url).searchParams.get('udm'), '50');
  assert.equal('with_ai' in createBody, false);
  assert.equal(result.pages.length, 1);
  assert.match(result.pages[0].aiOverview.text, /Synthesized answer/);
  assert.equal(result.pages[0].results[0].url, 'https://source.example/story');
  assert.equal(result.pages[0].results[0].source, 'Google AI');
  assert.deepEqual(result.missingPages, []);
});

test('AI Overview answer is retained even when Google returns no organic results or citations', async () => {
  const mockFetch = async (_url, options) => options.method === 'POST'
    ? response({ status: 'pending', response_id: 'overview-text-only' })
    : response({
      status: 'success', layout: 'organic', results: 0, task_param: { pages: 1 },
      groups: { ai_overview: { text: 'Answer without citations', sources: [] } }
    });
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=climate', 'test-key', 1, [], { searchType: 'web', withAi: true }
  );
  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0].results.length, 0);
  assert.equal(result.pages[0].aiOverview.text, 'Answer without citations');
});

test('with_ai=true enables AI Overview collection on standard web results separately from AI Mode', async () => {
  let createBody;
  const mockFetch = async (_url, options) => {
    if (options.method === 'POST') {
      createBody = JSON.parse(options.body);
      return response({ status: 'pending', response_id: 'overview-task' });
    }
    return response({
      status: 'success', layout: 'organic', results: 1, task_param: { pages: 1 },
      groups: {
        organic: { items: organicItems(1, 1) },
        ai_overview: {
          text: 'AI Overview summary',
          sources: [{ url: 'https://overview.example/reference', label: 'Overview reference', domain: 'overview.example' }]
        }
      }
    });
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=climate', 'test-key', 1, [], { searchType: 'web', withAi: true }
  );
  assert.equal(createBody.with_ai, true);
  assert.equal(new URL(createBody.url).searchParams.has('udm'), false);
  assert.equal(result.pages[0].aiOverview.text, 'AI Overview summary');
  assert.equal(result.pages[0].results.some((item) => item.source === 'Google AI'), true);
});

test('multi-page google_search uses one API task with page_num equal to the selected page count', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    const body = JSON.parse(options.body || '{}');
    calls.push({ url, method: options.method, body });
    if (options.method === 'POST') return response({ status: 'pending', response_id: 'task-1' });
    return response(payloadForRange(1, 5));
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example&hl=en&gl=nl&num=10&filter=0&start=0', 'test-key', 5
  );

  const createRequest = calls.find((call) => call.method === 'POST');
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1, 'all requested pages are collected in one billable task');
  assert.equal(createRequest.body.task_type, 'google_search');
  assert.equal(createRequest.body.page_num, 5);
  assert.equal(createRequest.body.with_html, true);
  const requestUrl = new URL(createRequest.body.url);
  assert.equal(requestUrl.searchParams.has('start'), false);
  assert.equal(requestUrl.searchParams.has('num'), false);
  assert.equal(requestUrl.searchParams.has('filter'), false);
  assert.equal(requestUrl.searchParams.get('hl'), 'en');
  assert.equal(requestUrl.searchParams.get('gl'), 'nl');
  assert.deepEqual(result.pages.map((page) => page.results.length), [7, 5, 5, 5, 5]);
  assert.deepEqual(result.pages.map((page) => Number(new URL(page.url).searchParams.get('start'))), [0, 10, 20, 30, 40]);
  assert.deepEqual(result.missingPages, []);
  assert.equal(result.pagesReceived, 5);
  assert.equal(result.resultsReceived, 27);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].pageStart, 1);
  assert.equal(result.tasks[0].pageEnd, 5);
  assert.equal(result.tasks[0].apiPageEnd, 5);
  assert.equal(result.tasks[0].pagesRequested, 5);
});



test('google_search retries overloaded task creation after Retry-After without exceeding configured concurrency', async () => {
  const calls = [];
  const delays = [];
  let createAttempts = 0;
  const mockFetch = async (url, options) => {
    calls.push({ url, method: options.method });
    if (options.method === 'POST') {
      createAttempts++;
      if (createAttempts === 1) return response({ status: 'error', error: 'Service overloaded' }, 503, { 'retry-after': '7' });
      return response({ status: 'pending', response_id: 'task-after-overload' }, 201);
    }
    return response(payloadForRange(1, 1, { html: false }));
  };
  const result = await getSearchFunction({
    fetch: mockFetch,
    twoCaptchaMaxConcurrentTasks: 1,
    setTimeout: (callback, ms) => { delays.push(ms); callback(); return 0; }
  })(
    'https://www.google.com/search?q=overload', 'test-key', 1
  );
  assert.equal(calls.filter((call) => call.method === 'POST').length, 2);
  assert.equal(calls.filter((call) => call.method === 'GET').length, 1);
  assert.equal(delays.includes(7000), true);
  assert.equal(result.tasks[0].retryCount, 1);
  assert.equal(result.pages.length, 1);
});

test('global task scheduler caps concurrent workers and preserves result order', async () => {
  const scheduler = getTaskScheduler(2);
  let active = 0;
  let maximumActive = 0;
  const results = await scheduler.runWithConcurrency(
    [0, 1, 2, 3, 4, 5],
    6,
    (value) => scheduler.withTwoCaptchaTaskSlot(async () => {
      active++;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return value * 10;
    })
  );
  assert.equal(maximumActive, 2);
  assert.deepEqual(results, [0, 10, 20, 30, 40, 50]);
});

test('missing pages in the combined response are reported without extra API tasks', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      calls.push(JSON.parse(options.body));
      return response({ status: 'pending', response_id: 'task-missing' });
    }
    return response({
      status: 'success', results: 124, task_param: { pages: 3 },
      groups: { organic: { items: [...organicItems(1, 7), ...organicItems(3, 5, 20)] } },
      html: [{ page: 1, html: htmlPage(organicItems(1, 7)) }, { page: 3, html: htmlPage(organicItems(3, 5, 20)) }]
    });
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 3
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].page_num, 3);
  assert.deepEqual(result.missingPages, [2]);
  assert.equal(result.pagesReceived, 2);
  assert.equal(result.pagesWithResults, 2);
  assert.equal(result.resultsReceived, 12);
});

test('HTML-only pages from a combined response fill pages missing from structured results', async () => {
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.page_num, 2);
      assert.equal(body.with_html, true);
      return response({ status: 'pending', response_id: 'task-html-only' });
    }
    return response({
      status: 'success', task_param: { pages: 2 },
      groups: { organic: { items: organicItems(1, 2) } },
      html: [htmlPage(organicItems(1, 2)), htmlPage(organicItems(2, 4, 10))]
    });
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 2
  );
  assert.equal(result.pages.length, 2);
  assert.equal(result.pages[1].results.length, 4);
  assert.equal(result.pages[1].results[0].url, 'https://example.com/page-2-1');
  assert.deepEqual(result.missingPages, []);
});

test('a direct URL in a structured 2Captcha field wins over the primary Google /goto URL', async () => {
  const gotoUrl = 'https://www.google.com/goto?url=opaque-structured&gsessionid=session';
  const directUrl = 'https://publisher.example/from-json';
  const mockFetch = async (url, options) => options.method === 'POST'
    ? response({ status: 'pending', response_id: 'task-json-link' })
    : response({
      status: 'success',
      task_param: { pages: 1 },
      groups: { organic: { items: [{
        title: 'Result with direct JSON target', url: gotoUrl, link: directUrl,
        description: 'JSON result', position: 1, page_position: { page: 1, position: 1 }
      }] } }
    });
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 1
  );
  assert.equal(result.pages[0].results[0].url, directUrl);
  assert.equal(result.pages[0].results[0].urlSource, '2captcha-json');
  assert.equal(result.pages[0].results[0].googleGotoSourceUrl, gotoUrl);
});

test('a direct data-url in Google HTML wins over /goto and retains a domain hint', async () => {
  const gotoUrl = 'https://www.google.com/goto?url=opaque-html&gsessionid=session';
  const directUrl = 'https://publisher.example/from-html';
  const html = htmlPage([{
    title: 'Result with direct HTML target', url: gotoUrl, dataUrl: directUrl,
    displayUrl: 'https://publisher.example › articles › result-title'
  }]);
  const mockFetch = async (url, options) => options.method === 'POST'
    ? response({ status: 'pending', response_id: 'task-html-link' })
    : response({
      status: 'success', task_param: { pages: 2 }, groups: { organic: { items: [] } }, html: [html]
    });
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 2
  );
  const item = result.pages[0].results[0];
  assert.equal(item.url, directUrl);
  assert.equal(item.urlSource, '2captcha-html');
  assert.equal(item.googleGotoSourceUrl, gotoUrl);
  assert.equal(item.siteUrlHint, 'https://publisher.example/');
});

test('single-page search makes one API task and does not request HTML', async () => {
  let sentBody;
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      sentBody = JSON.parse(options.body);
      return response({ status: 'pending', response_id: 'task-single' });
    }
    return response(payloadForRange(1, 1, { html: false }));
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 1
  );
  assert.equal(sentBody.page_num, 1);
  assert.equal('with_html' in sentBody, false);
  assert.equal(result.pages[0].results.length, 7);
  assert.equal(result.tasks.length, 1);
});

test('pending synchronous task is polled by response_id instead of being recreated', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    calls.push({ url, method: options.method });
    if (options.method === 'POST') return response({ status: 'pending', response_id: 'pending-task' }, 408);
    return response(payloadForRange(1, 1, { html: false }), 200);
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=example', 'test-key', 1
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'GET');
  assert.match(calls[1].url, /pending-task$/);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.pages[0].results.length, 7);
});

test('API diagnostics record one combined page_num task and redact the API key', async () => {
  const apiLog = [];
  const mockFetch = async (url, options) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.page_num, 2);
      return response({ status: 'pending', response_id: 'diagnostic-combined' });
    }
    return response(payloadForRange(1, 2, { html: true }));
  };
  const result = await getSearchFunction({ fetch: mockFetch })(
    'https://www.google.com/search?q=diagnostic', 'secret-test-key', 2, apiLog
  );
  const requests = apiLog.filter((event) => event.type === 'request');
  const responses = apiLog.filter((event) => event.type === 'response');
  assert.equal(requests.filter((event) => event.method === 'POST').length, 1);
  assert.equal(requests.filter((event) => event.method === 'GET').length, 1);
  assert.equal(responses.length, 2);
  const createEvent = requests.find((event) => event.method === 'POST');
  assert.equal(createEvent.body.page_num, 2);
  assert.equal(new URL(createEvent.body.url).searchParams.has('start'), false);
  assert.equal(createEvent.headers.Authorization, 'Bearer [REDACTED]');
  assert.equal(responses.every((event) => event.httpStatus === 200), true);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].responseId, 'diagnostic-combined');
  assert.equal(JSON.stringify(apiLog).includes('secret-test-key'), false);
  assert.equal(JSON.stringify(apiLog).includes('Bearer secret-test-key'), false);
});

test('API diagnostics download button is hidden by default and has a JSON export handler', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
  assert.match(html, /id="download-api-log"[^>]*hidden/);
  assert.match(source, /format: 'google-region-monitor-2captcha-api-log'/);
  assert.match(source, /download-api-log'\)\.addEventListener\('click', downloadLastTwoCaptchaApiLog\)/);
  assert.match(source, /apiKeyIncluded: false/);
  assert.match(source, /Authorization: 'Bearer \[REDACTED\]'/);
});

test('task history is only fetched from the explicit statistics refresh action', () => {
  assert.match(source, /async function fetchTwoCaptchaTaskHistory/);
  assert.match(source, /async function fetchRecentTwoCaptchaTaskHistory/);
  assert.match(source, /refresh-two-captcha-stats'\)\.addEventListener\('click'/);
  assert.match(source, /refreshTwoCaptchaStats\(\)\.catch/);
  assert.match(source, /fetchRecentTwoCaptchaTaskHistory\(key, 'google_search'/);
  assert.match(source, /fetchRecentTwoCaptchaTaskHistory\(key, 'scrape'/);
  assert.equal(source.includes('Баланс 2Captcha перед запуском'), false);
  assert.equal(source.includes('Баланс после отчёта'), false);
  assert.equal(source.includes('Расход 2Captcha на этот отчёт'), false);
});
