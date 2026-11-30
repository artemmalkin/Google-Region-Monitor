const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const backgroundSource = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const sidepanelSource = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');

function createContext() {
  const event = { addListener() {} };
  const chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: event },
    alarms: { onAlarm: event, get: async () => null, create() {} },
    storage: { onChanged: event, local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    tabs: { onUpdated: event }
  };
  const context = vm.createContext({ chrome, importScripts() {}, atob, TextDecoder, Uint8Array, URL });
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  // Load only the pure profile-normalization/merge helpers from sidepanel.js;
  // the rest of the side panel depends on the Chrome DOM and is not needed here.
  const start = sidepanelSource.indexOf('function normalizeProfileQueryGroups');
  const end = sidepanelSource.indexOf('function getProfileByKey', start);
  assert.ok(start >= 0 && end > start, 'profile helper section should exist');
  vm.runInContext(sidepanelSource.slice(start, end), context, { filename: 'sidepanel-profile-helpers.js' });
  const languageHelpersStart = sidepanelSource.indexOf('const GOOGLE_LANGUAGE_CODES =');
  const languageHelpersEnd = sidepanelSource.indexOf('function renderResultLangsUi', languageHelpersStart);
  assert.ok(languageHelpersStart >= 0 && languageHelpersEnd > languageHelpersStart, 'Google language helpers should exist');
  vm.runInContext(sidepanelSource.slice(languageHelpersStart, languageHelpersEnd), context, { filename: 'sidepanel-language-helpers.js' });
  const searchUrlStart = sidepanelSource.indexOf('function parseDateInputValue');
  const searchUrlEnd = sidepanelSource.indexOf('function setDefaultCustomDateRange', searchUrlStart);
  assert.ok(searchUrlStart >= 0 && searchUrlEnd > searchUrlStart, 'Google search date and URL helpers should exist');
  vm.runInContext(sidepanelSource.slice(searchUrlStart, searchUrlEnd), context, { filename: 'sidepanel-search-url.js' });
  const writerStart = sidepanelSource.indexOf('function slugify');
  const writerEnd = sidepanelSource.indexOf('function downloadJsonFile', writerStart);
  assert.ok(writerStart >= 0 && writerEnd > writerStart, 'profile serialization helpers should exist');
  vm.runInContext(sidepanelSource.slice(writerStart, writerEnd), context, { filename: 'sidepanel-profile-writer.js' });
  return context;
}

const context = createContext();

 test('remote profile normalization keeps queryGroupsRevision', () => {
  const normalized = vm.runInContext(`normalizeRemoteProfile({
    id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
    allowedDomains: ['.ar', '.com'],
    queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['новый запрос'] }]
  }, 0)`, context);

  assert.equal(normalized.queryGroupsRevision, 2);
  assert.deepEqual(Array.from(normalized.allowedDomains), ['.ar', '.com']);
});

test('revisioned GitHub query groups remain authoritative over bundled defaults', () => {
  const result = vm.runInContext(`(() => {
    const remote = normalizeRemoteProfile({
      id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
      queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['запрос из GitHub'] }]
    }, 0);
    const bundled = {
      id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
      queryGroups: [
        { id: 'main', name: 'Основные запросы', queries: ['старый встроенный запрос'] },
        { id: 'extra', name: 'Старая группа', queries: ['старый дополнительный запрос'] }
      ]
    };
    return mergeStandardProfiles([remote], [bundled]);
  })()`, context);

  assert.equal(result[0].queryGroups.length, 1);
  assert.deepEqual(Array.from(result[0].queryGroups[0].queries), ['запрос из GitHub']);
  assert.deepEqual(Array.from(result[0].queries), ['запрос из GitHub']);
});

test('legacy profiles without a revision migrate defaults and retain GitHub-only extras', () => {
  const result = vm.runInContext(`(() => {
    const remote = normalizeRemoteProfile({
      id: 'argentina', name: 'Аргентина',
      queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['старый запрос'] }]
    }, 0);
    const bundled = {
      id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
      queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['новый встроенный запрос'] }]
    };
    return mergeStandardProfiles([remote], [bundled]);
  })()`, context);

  assert.deepEqual(Array.from(result[0].queries), ['новый встроенный запрос', 'старый запрос']);
  assert.equal(result[0].queryGroups.length, 2);
});

test('invalid queryGroupsRevision is rejected instead of silently downgrading', () => {
  assert.throws(() => vm.runInContext(`normalizeRemoteProfile({
    id: 'argentina', name: 'Аргентина', queryGroupsRevision: 101
  }, 0)`, context), /queryGroupsRevision/);
});

test('forced GitHub sync persists the revision marker in the local profile cache', async () => {
  const stored = {};
  const remoteConfig = {
    schemaVersion: 1,
    profiles: [{
      id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
      queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['сохранённый запрос'] }]
    }]
  };
  context.GITHUB_CONFIG = {
    owner: 'test-owner', repository: 'test-repo', branch: 'main',
    standardProfilesPath: 'config/standard-profiles.json'
  };
  context.fetch = async () => ({ ok: true, text: async () => JSON.stringify(remoteConfig) });
  context.chrome.storage.local.get = async (defaults) => ({ ...defaults, ...stored });
  context.chrome.storage.local.set = async (values) => Object.assign(stored, values);

  const result = await vm.runInContext('syncStandardProfiles(true)', context);

  assert.equal(result.ok, true);
  assert.equal(stored.standardProfiles[0].queryGroupsRevision, 2);
  assert.deepEqual(Array.from(stored.standardProfiles[0].queryGroups[0].queries), ['сохранённый запрос']);
});


test('GitHub profile serialization writes the current query-group revision', () => {
  const entry = vm.runInContext(`profileToConfigEntry({
    id: 'argentina', name: 'Аргентина', interfaceLang: 'es', resultLangs: 'es', region: 'AR', excludedDomains: ['facebook.com'], allowedDomains: ['.ar', '.com'],
    queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['проверочный запрос'] }]
  }, 'argentina')`, context);

  assert.equal(entry.queryGroupsRevision, 2);
  assert.deepEqual(Array.from(entry.excludedDomains), ['facebook.com']);
  assert.deepEqual(Array.from(entry.allowedDomains), ['.ar', '.com']);
  assert.deepEqual(Array.from(entry.queries), ['проверочный запрос']);
});

test('forced sync reads through GitHub Contents API when a token exists (avoids stale raw CDN)', async () => {
  const stored = { githubToken: 'test-token' };
  const freshConfig = {
    schemaVersion: 1,
    profiles: [{
      id: 'argentina', name: 'Аргентина', queryGroupsRevision: 2,
      queryGroups: [{ id: 'main', name: 'Основные запросы', queries: ['самый новый запрос после commit'] }]
    }]
  };
  const bytes = new TextEncoder().encode(JSON.stringify(freshConfig));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 = btoa(binary);
  context.GITHUB_CONFIG = {
    owner: 'test-owner', repository: 'test-repo', branch: 'main',
    standardProfilesPath: 'config/standard-profiles.json'
  };
  context.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/test-owner\/test-repo\/contents\//);
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    return { ok: true, json: async () => ({ encoding: 'base64', content: base64 }) };
  };
  context.chrome.storage.local.get = async (defaults) => ({ ...defaults, ...stored });
  context.chrome.storage.local.set = async (values) => Object.assign(stored, values);

  const result = await vm.runInContext('syncStandardProfiles(true)', context);
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(stored.standardProfiles[0].queryGroups[0].queries), ['самый новый запрос после commit']);
});

test('manual Check Updates forces standard profile sync', () => {
  assert.match(sidepanelSource, /const syncResult = await requestStandardSync\(!silent, true\)/);
});


test('standalone Google query URL applies region, interface/result languages and search period', () => {
  const url = new URL(context.createSearchUrl('energy transition AND solar', {
    interfaceLang: 'vi', resultLangs: 'id, en', region: 'VN'
  }, 'w', 0));

  assert.equal(url.origin, 'https://www.google.com');
  assert.equal(url.pathname, '/search');
  assert.equal(url.searchParams.get('q'), 'energy transition AND solar');
  assert.equal(url.searchParams.get('gl'), 'VN');
  assert.equal(url.searchParams.get('hl'), 'vi');
  assert.equal(url.searchParams.get('lr'), 'lang_id|lang_en');
  assert.equal(url.searchParams.get('tbs'), 'qdr:w');
  assert.equal(url.searchParams.get('filter'), '0');
  assert.equal(url.searchParams.has('start'), false, 'direct query link must open the first results page only');
});

test('Google hl includes documented regional interface variants', () => {
  const match = sidepanelSource.match(/const GOOGLE_LANGUAGE_CODES = \('([^']+)'\)\.split\(' '\);/);
  assert.ok(match, 'interface language code list should exist');
  const codes = match[1].split(' ');
  for (const code of ['es-419', 'fr-CA', 'en-GB', 'pt-BR', 'pt-PT', 'sr-Latn']) assert.ok(codes.includes(code), `${code} should be available for hl`);
  assert.equal(codes.length, 96, 'the interface list should combine the two Google-published hl tables, including regional variants');
  const resultCodes = Array.from(vm.runInContext('GOOGLE_RESULT_LANGUAGE_CODES', context));
  assert.equal(resultCodes.length, 37, 'the lr list is narrower than hl but includes Thai and Vietnamese for Google Search');
  assert.equal(resultCodes.includes('es-419'), false, 'regional Spanish uses the generic Spanish lr value');
  assert.ok(resultCodes.includes('es'), 'Spanish must be available as a result-language filter');
  assert.equal(vm.runInContext("getGoogleResultLanguageFilter('es').parameter", context), 'lang_es');

  const resultOptions = Array.from(vm.runInContext('resultLanguageOptions()', context));
  const spanish = resultOptions.find((item) => item.code === 'es');
  const portuguese = resultOptions.find((item) => item.code === 'pt');
  assert.match(spanish.label, /^Испанский/);
  assert.match(portuguese.label, /^Португальский/);
  const labels = resultOptions.map((item) => item.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, 'ru', { sensitivity: 'base' })),
    'result-language options should be sorted alphabetically for visibility');
});

test('Mexico uses Latin-American Spanish for hl and generic Spanish/English lr values', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'config', 'standard-profiles.json'), 'utf8'));
  const mexico = config.profiles.find((profile) => profile.id === 'mexico');
  assert.ok(mexico);
  assert.equal(mexico.interfaceLang, 'es-419');
  assert.equal(mexico.region, 'MX');
  assert.equal(mexico.resultLangs, 'es, en');
  const url = new URL(context.createSearchUrl('energía nuclear México', mexico, 'all', 0));
  assert.equal(url.searchParams.get('hl'), 'es-419');
  assert.equal(url.searchParams.get('gl'), 'MX');
  assert.equal(url.searchParams.get('lr'), 'lang_es|lang_en');
});

test('regional interface language tags map to Google base-language lr collections', () => {
  const url = new URL(context.createSearchUrl('regional language test', {
    interfaceLang: 'pt-BR', resultLangs: 'pt-BR, en-GB', region: 'BR'
  }, 'all', 0));
  assert.equal(url.searchParams.get('hl'), 'pt-BR');
  assert.equal(url.searchParams.get('lr'), 'lang_pt|lang_en');
});

test('Google Search lr supports Vietnamese and Thai; Bengali and Malay remain hl-only', () => {
  const vietnamUrl = new URL(context.createSearchUrl('nuclear energy Vietnam', {
    interfaceLang: 'ru', resultLangs: 'vi, en', region: 'VN'
  }, 'all', 0));
  assert.equal(vietnamUrl.searchParams.get('lr'), 'lang_vi|lang_en');

  const thailandUrl = new URL(context.createSearchUrl('nuclear energy Thailand', {
    interfaceLang: 'th', resultLangs: 'th, en', region: 'TH'
  }, 'all', 0));
  assert.equal(thailandUrl.searchParams.get('lr'), 'lang_th|lang_en');
  assert.equal(thailandUrl.searchParams.get('hl'), 'th');

  for (const code of ['bn', 'ms']) {
    const filter = vm.runInContext(`getGoogleResultLanguageFilter('${code}, en')`, context);
    assert.equal(filter.parameter, '', `${code} must not silently become an English-only filter`);
    assert.deepEqual(Array.from(filter.unsupported), [code]);
  }
  const vietnamOnly = vm.runInContext("getGoogleResultLanguageFilter('vi')", context);
  assert.equal(vietnamOnly.parameter, 'lang_vi');
  const thaiOnly = vm.runInContext("getGoogleResultLanguageFilter('th')", context);
  assert.equal(thaiOnly.parameter, 'lang_th');
});

test('standalone Google query URL omits period filter for all-time searches', () => {
  const url = new URL(context.createSearchUrl('test query', {
    interfaceLang: 'en', resultLangs: '', region: 'US'
  }, 'all', 0));

  assert.equal(url.searchParams.has('tbs'), false);
  assert.equal(url.searchParams.has('lr'), false);
  assert.equal(url.searchParams.has('start'), false);
});


test('custom Google search date range uses cdr with inclusive calendar dates', () => {
  const url = new URL(context.createSearchUrl('example query', {
    interfaceLang: 'en', resultLangs: 'en', region: 'GB'
  }, 'custom', 0, { start: '2026-11-27', end: '2026-11-28' }));

  assert.equal(url.searchParams.get('tbs'), 'cdr:1,cd_min:11/27/2026,cd_max:11/28/2026');
  assert.equal(url.searchParams.get('q'), 'example query');
  assert.equal(url.searchParams.get('gl'), 'GB');
});

test('custom Google search date range rejects missing, impossible and reversed dates', () => {
  assert.throws(() => context.buildGoogleDateRangeFilter({ start: '', end: '2026-11-28' }), /Выберите начальную и конечную даты/);
  assert.throws(() => context.buildGoogleDateRangeFilter({ start: '2026-02-30', end: '2026-03-01' }), /Выберите начальную и конечную даты/);
  assert.throws(() => context.buildGoogleDateRangeFilter({ start: '2026-11-29', end: '2026-11-28' }), /не может быть позже/);
});
