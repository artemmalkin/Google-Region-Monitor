const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const githubUpdates = fs.readFileSync(path.join(root, 'GITHUB_UPDATES.md'), 'utf8');
const bundledUpdates = fs.readFileSync(path.join(root, 'updates.md'), 'utf8');

function extractFunction(startMarker, endMarker, returnName) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing function marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return new Function(`${source.slice(start, end)}\nreturn ${returnName};`)();
}

test('release version and manifest are prepared for v1.12.0', () => {
  assert.equal(manifest.version, '1.12.0');
  assert.match(readme, /Chrome extension v1\.12\.0/);
  assert.match(githubUpdates, /Обновления Google Region Monitor — v1\.12\.0/);
  assert.match(githubUpdates, /## 1\.10\.9 — разрешённые домены/);
  assert.match(readme, /## Изменения версии 1\.11\.1/);
  assert.match(readme, /twoCaptchaGoogleSearchType/);
  assert.match(readme, /web_news/);
  assert.match(html, /value="web_news"/);
  assert.match(source, /twoCaptchaGoogleSearchType: \(item\) => \['web', 'news', 'web_news', 'ai_mode'\]/);
  assert.match(readme, /filter=0.*не поддерживается/s);
  assert.match(githubUpdates, /## 1\.10\.4 — автоматическое открытие отчёта/);
  assert.match(bundledUpdates, /## 1\.10\.4 — отчёт в новой вкладке/);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes('clipboardWrite'), false);
  assert.equal(manifest.permissions.includes('webRequest'), true);
  assert.match(manifest.description, /Google Search API/);
  assert.match(html, /id="period-start-date"/);
  assert.match(html, /id="period-end-date"/);
  assert.match(html, /value="custom"/);
  assert.match(source, /google-region-monitor:period-start/);
  assert.match(source, /google-region-monitor:period-end/);
});

test('developer console UI, scripts, styles and tests are removed', () => {
  assert.doesNotMatch(html, /two-captcha-developer-mode|two-captcha-dev-/);
  assert.doesNotMatch(source, /TwoCaptchaDeveloper|twoCaptchaDeveloper|two-captcha-dev-/i);
  assert.doesNotMatch(css, /api-developer|api-dev-/);
  assert.equal(fs.existsSync(path.join(root, 'tests', 'two-captcha-developer.test.js')), false);
});

test('ordinary API settings, statistics refresh and API log export remain available', () => {
  assert.match(html, /id="two-captcha-api-key"/);
  assert.match(html, /id="refresh-two-captcha-stats"/);
  assert.match(html, /id="download-api-log"/);
  assert.match(source, /function downloadLastTwoCaptchaApiLog/);
  assert.match(html, /AI Overview в веб-выдаче \(with_ai\)/);
  assert.match(source, /\[TWO_CAPTCHA_GOOGLE_SEARCH_WITH_AI_SETTING\]: true/);
});

test('task history costs are used for average and confirmed last-report cost', () => {
  const summarize = extractFunction(
    'function summarizeTwoCaptchaTaskHistory(history, reportResponseIds = []) {',
    '\nasync function refreshTwoCaptchaStats',
    'summarizeTwoCaptchaTaskHistory'
  );
  const result = summarize([
    { response_id: 'a', status: 'done', price: 0.002 },
    { response_id: 'b', status: 'done', price: 0.004 },
    { response_id: 'c', status: 'error', price: 0 },
    { response_id: 'd', status: 'done', price: null }
  ], ['a', 'b']);
  assert.equal(result.averageTaskCost, 0.003);
  assert.equal(result.successfulTaskCount, 2);
  assert.equal(result.lastReportCost, 0.006);
  assert.equal(result.lastReportRequests, 2);
  assert.equal(result.lastReportHistoryComplete, true);
});

test('last-report cost is not guessed when task history has not confirmed every response ID', () => {
  const summarize = extractFunction(
    'function summarizeTwoCaptchaTaskHistory(history, reportResponseIds = []) {',
    '\nasync function refreshTwoCaptchaStats',
    'summarizeTwoCaptchaTaskHistory'
  );
  const result = summarize([{ response_id: 'a', status: 'done', price: 0.002 }], ['a', 'missing']);
  assert.equal(result.lastReportCost, null);
  assert.equal(result.lastReportRequests, null);
  assert.equal(result.lastReportHistoryComplete, false);
});

test('refresh includes Bearer auth and requests history for both Scraper API task types', () => {
  assert.match(source, /https:\/\/scraper\.2captcha\.com\/task_history\?/);
  assert.match(source, /'Authorization': `Bearer \$\{apiKey\}`/);
  assert.match(source, /task_type: taskType/);
  assert.match(source, /status === 'done'/);
  assert.doesNotMatch(source, /x-debug\.price/);
});


test('user can configure and persist a global 2Captcha concurrency limit from 1 to 10', () => {
  assert.match(html, /id="two-captcha-max-concurrent-tasks"\s+type="number"\s+min="1"\s+max="10"\s+step="1"\s+value="3"/);
  assert.match(html, /общий лимит для всех поисковых запросов и страниц отчёта/i);
  assert.match(source, /const TWO_CAPTCHA_CONCURRENCY_SETTING = 'twoCaptchaMaxConcurrentTasks'/);
  assert.match(source, /chrome\.storage\.local\.set\(\{ \[TWO_CAPTCHA_CONCURRENCY_SETTING\]: limit \}\)/);
  assert.match(source, /TWO_CAPTCHA_CONCURRENCY_SETTING\]: TWO_CAPTCHA_DEFAULT_CONCURRENCY/);

  const start = source.indexOf('function normalizeTwoCaptchaConcurrency(value) {');
  const end = source.indexOf('\nfunction hasRemoteMonitorSetting(', start);
  const normalize = new Function('TWO_CAPTCHA_DEFAULT_CONCURRENCY', 'TWO_CAPTCHA_MAX_CONCURRENCY',
    `${source.slice(start, end)}\nreturn normalizeTwoCaptchaConcurrency;`)(3, 10);
  assert.equal(normalize(1), 1);
  assert.equal(normalize(2.6), 3);
  assert.equal(normalize(10), 10);
  assert.equal(normalize(0), 1);
  assert.equal(normalize(99), 10);
  assert.equal(normalize('invalid'), 3);
});
