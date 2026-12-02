const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const resultViewer = fs.readFileSync(path.join(root, 'regionality-result.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function loadBackgroundRegionalityHelpers() {
  const start = background.indexOf('function sanitizeRegionalityTargetUrl');
  const end = background.indexOf('async function callRegionalityTwoCaptchaTask');
  assert.ok(start >= 0 && end > start, 'regionality helper functions should exist');
  const context = { URL, URLSearchParams };
  vm.runInNewContext(
    `${background.slice(start, end)}\nglobalThis.helpers = { sanitizeRegionalityTargetUrl, extractRegionalityPageContext, detectRegionalityPlatform };`,
    context
  );
  return context.helpers;
}

function loadRemoteSettingsValidator() {
  const start = sidepanel.indexOf('function validateRemoteMonitorSettings(value)');
  const end = sidepanel.indexOf('async function applyRemoteMonitorSettings', start);
  assert.ok(start >= 0 && end > start, 'remote settings validator should exist');
  const context = { VALID_SEARCH_MODES: ['browser', '2captcha', '2captcha-scrape', '2captcha+scrape'] };
  vm.runInNewContext(
    `${sidepanel.slice(start, end)}\nglobalThis.validateRemoteMonitorSettings = validateRemoteMonitorSettings;`,
    context
  );
  return context.validateRemoteMonitorSettings;
}

test('manifest enables Chrome page context menus and 2Captcha Scraper API access', () => {
  assert.ok(manifest.permissions.includes('contextMenus'));
  assert.ok(manifest.host_permissions.includes('https://scraper.2captcha.com/*'));
});

test('the context menu is scoped to HTTP and HTTPS pages and honors the remote disable flag', () => {
  assert.match(background, /id:\s*REGIONALITY_CONTEXT_MENU_ID/);
  assert.match(background, /title:\s*'Проверить региональность СМИ \/ аудиторию профиля'/);
  assert.match(background, /contexts:\s*\['all'\]/);
  assert.match(background, /documentUrlPatterns:\s*\['http:\/\/\*\/\*', 'https:\/\/\*\/\*'\]/);
  assert.match(background, /stored\.remoteMonitorSettings\?\.\[REGIONALITY_REMOTE_SETTING_KEY\] !== false/);
  assert.match(background, /if \(stored\.remoteMonitorSettings\?\.\[REGIONALITY_REMOTE_SETTING_KEY\] === false\)/);
});

test('the regionality workflow scrapes the page and then uses Google AI Mode', () => {
  assert.match(background, /task_type:\s*'scrape'/);
  assert.match(background, /task_type:\s*'google_search'/);
  assert.match(background, /\/tasks\/request/);
  assert.match(background, /\/tasks\/result\//);
  assert.doesNotMatch(background, /\/tasks\/sync/);
  assert.match(background, /searchParams\.set\('udm',\s*'50'\)/);
  assert.match(background, /groups\?\.ai_overview/);
  assert.match(background, /collectRegionalityAiSources/);
});

test('remote release settings accept a boolean mediaRegionalityCheckEnabled flag only', () => {
  const validate = loadRemoteSettingsValidator();
  assert.equal(validate({ mediaRegionalityCheckEnabled: false }).ok, true);
  assert.equal(validate({ mediaRegionalityCheckEnabled: true }).ok, true);
  assert.equal(validate({ mediaRegionalityCheckEnabled: 'false' }).ok, false);
  assert.equal(validate({ mediaRegionalityCheckEnabled: 0 }).ok, false);
});


test('GitHub Release can remotely disable the regionality menu without overwriting other shared settings', async () => {
  const start = background.indexOf('async function syncMediaRegionalityRemoteReleaseSetting');
  const end = background.indexOf('\nfunction sanitizeRegionalityTargetUrl', start);
  assert.ok(start >= 0 && end > start, 'remote regionality setting sync should exist');
  let savedSettings = { searchBackend: '2captcha', mediaRegionalityCheckEnabled: true };
  const releaseBody = [
    '<!-- GRM-SETTINGS -->',
    JSON.stringify({ mediaRegionalityCheckEnabled: false }),
    '<!-- /GRM-SETTINGS -->'
  ].join('\n');
  const context = {
    REGIONALITY_REMOTE_SETTING_KEY: 'mediaRegionalityCheckEnabled',
    GITHUB_CONFIG: { owner: 'example-owner', repository: 'example-repo' },
    fetch: async () => ({ ok: true, json: async () => ({ body: releaseBody, tag_name: 'v1.12.0' }) }),
    chrome: {
      storage: { local: {
        get: async () => ({ remoteMonitorSettings: savedSettings }),
        set: async (values) => { savedSettings = values.remoteMonitorSettings; }
      } }
    },
    refreshMediaRegionalityContextMenu: async () => {}
  };
  vm.runInNewContext(
    `${background.slice(start, end)}\nglobalThis.syncRegionalitySettings = syncMediaRegionalityRemoteReleaseSetting;`,
    context
  );
  await context.syncRegionalitySettings();
  assert.equal(savedSettings.searchBackend, '2captcha');
  assert.equal(savedSettings.mediaRegionalityCheckEnabled, false);
});

test('page URL sanitizer removes credentials, tracking and obvious session secrets', () => {
  const helpers = loadBackgroundRegionalityHelpers();
  const safe = helpers.sanitizeRegionalityTargetUrl(
    'https://user:pass@www.instagram.com/brand/?utm_source=share&access_token=secret&story_fbid=123#comments'
  );
  assert.equal(safe, 'https://www.instagram.com/brand/?story_fbid=123#comments');
  assert.equal(helpers.sanitizeRegionalityTargetUrl('https://example.org/profile#access_token=secret'), 'https://example.org/profile');
  assert.throws(() => helpers.sanitizeRegionalityTargetUrl('chrome://settings'));
});

test('Scrape metadata extraction returns title, description, site name and visible text', () => {
  const helpers = loadBackgroundRegionalityHelpers();
  const parsed = helpers.extractRegionalityPageContext(`
    <html><head>
      <title>Diario del Sur</title>
      <meta name="description" content="Noticias de Argentina &amp; la región">
      <meta property="og:site_name" content="Diario del Sur">
    </head><body><script>doNotIncludeMe()</script><main><p>Actualidad de Buenos Aires y Argentina</p></main></body></html>
  `);
  assert.equal(parsed.title, 'Diario del Sur');
  assert.equal(parsed.description, 'Noticias de Argentina & la región');
  assert.equal(parsed.siteName, 'Diario del Sur');
  assert.match(parsed.excerpt, /Buenos Aires y Argentina/);
  assert.doesNotMatch(parsed.excerpt, /doNotIncludeMe/);
});

test('social platform detection recognizes common profile hosts', () => {
  const helpers = loadBackgroundRegionalityHelpers();
  assert.equal(helpers.detectRegionalityPlatform('https://www.instagram.com/example/'), 'Instagram');
  assert.equal(helpers.detectRegionalityPlatform('https://x.com/example'), 'X');
  assert.equal(helpers.detectRegionalityPlatform('https://www.youtube.com/@example'), 'YouTube');
  assert.equal(helpers.detectRegionalityPlatform('https://example.org/'), '');
});


test('2Captcha regionality tasks are created once and polled asynchronously until complete', async () => {
  const start = background.indexOf('async function callRegionalityTwoCaptchaTask');
  const end = background.indexOf('\nfunction collectRegionalityAiSources', start);
  assert.ok(start >= 0 && end > start, 'async 2Captcha helper should exist');
  const calls = [];
  const queue = [
    { status: 201, body: { response_id: 'regionality-task-1', status: 'pending' } },
    { status: 202, body: { status: 'pending' } },
    { status: 200, body: { status: 'success', http_code: 200, body: '<html>ok</html>' } }
  ];
  const context = {
    fetch: async (url, options = {}) => {
      calls.push({ url: String(url), options });
      const next = queue.shift();
      return {
        status: next.status,
        ok: next.status >= 200 && next.status < 300,
        headers: { get: () => null },
        text: async () => JSON.stringify(next.body)
      };
    },
    setTimeout: (callback) => { callback(); return 0; }
  };
  vm.runInNewContext(
    `${background.slice(start, end)}\nglobalThis.runRegionalityTask = callRegionalityTwoCaptchaTask;`,
    context
  );
  const result = await context.runRegionalityTask({ task_type: 'scrape', url: 'https://example.org', data_format: 'raw' }, 'local-test-key', 'Scrape');
  assert.equal(result.status, 'success');
  assert.equal(result.body, '<html>ok</html>');
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/tasks\/request$/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer local-test-key');
  assert.match(calls[1].url, /\/tasks\/result\/regionality-task-1$/);
  assert.equal(calls[1].options.headers.Authorization, undefined);
  assert.match(calls[2].url, /\/tasks\/result\/regionality-task-1$/);
});

test('the result page renders model output and AI links as text and validated links', () => {
  assert.match(resultViewer, /\$\('answer'\)\.textContent\s*=\s*result\.answer/);
  assert.match(resultViewer, /\['http:', 'https:'\]\.includes\(url\.protocol\)/);
  assert.match(resultViewer, /link\.rel\s*=\s*'noopener noreferrer'/);
});
