const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const sidepanelHtml = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const viewerHtml = fs.readFileSync(path.join(root, 'report-viewer.html'), 'utf8');
const viewerJs = fs.readFileSync(path.join(root, 'report-viewer.js'), 'utf8');
const storageJs = fs.readFileSync(path.join(root, 'report-storage.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function extract(source, startMarker, endMarker, returnName, injected = {}) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return new Function(...Object.keys(injected), `${source.slice(start, end)}\nreturn ${returnName};`)(...Object.values(injected));
}

test('monitoring saves the report and opens the dedicated report page in a new tab', () => {
  assert.match(sidepanel, /GRMReportStorage\.saveReport\(/);
  assert.match(sidepanel, /chrome\.tabs\.create\(\{ url: reportUrl, active: true \}\)/);
  assert.match(sidepanel, /chrome\.runtime\.getURL\('report-viewer\.html'\)/);
  assert.match(sidepanel, /Отчёт открыт в новой вкладке/);
  assert.match(sidepanelHtml, /report-storage\.js/);
  assert.ok(manifest.permissions.includes('tabs'));
});

test('report tab has a dedicated HTML export button and no manual autosave control', () => {
  assert.match(viewerHtml, /id="export-html"/);
  assert.match(viewerHtml, /Экспорт в HTML/);
  assert.match(viewerHtml, /report-viewer\.js/);
  assert.match(viewerJs, /function exportHtml\(/);
  assert.match(viewerJs, /function buildExportHtml\(/);
  assert.match(viewerJs, /anchor\.download = `google-report-/);
  assert.doesNotMatch(sidepanel, /Включить автосохранение в этот файл/);
  assert.doesNotMatch(sidepanel, /autoSaveControls/);
});

test('processed Google redirect destinations are restored and automatically saved', () => {
  assert.match(viewerJs, /GRMReportStorage\.getResolutions\(reportId\)/);
  assert.match(viewerJs, /GRMReportStorage\.saveResolution\(reportId, source, destination, excluded\)/);
  assert.match(viewerJs, /RESOLVE_GOOGLE_GOTO_URL/);
  assert.match(viewerJs, /applyResolvedDestination\(item\.source, item\.destination/);
  assert.match(viewerJs, /Новые обработанные ссылки будут сохраняться автоматически/);
});

test('report storage is isolated from chrome.storage.local and has explicit retention and size limits', () => {
  assert.match(storageJs, /const DB_NAME = 'google-region-monitor-reports'/);
  assert.match(storageJs, /const MAX_REPORTS = 6/);
  assert.match(storageJs, /const MAX_TOTAL_BYTES = 30 \* 1024 \* 1024/);
  assert.match(storageJs, /const MAX_REPORT_HTML_BYTES = 8 \* 1024 \* 1024/);
  assert.match(storageJs, /const MAX_RESOLUTION_BYTES_PER_REPORT = 2 \* 1024 \* 1024/);
  assert.match(storageJs, /const MAX_RESOLUTIONS_PER_REPORT = 3000/);
  assert.match(storageJs, /const MAX_AGE_MS = 21 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(storageJs, /async function cleanup\(/);
  assert.match(storageJs, /resolutionStore\.index\('byReport'\)/);
  assert.doesNotMatch(storageJs, /chrome\.storage\.local/);
});

test('generated report embeds restoration metadata and has no visible manual autosave button', () => {
  const isGoogleGotoUrl = extract(
    sidepanel,
    'function isGoogleGotoUrl(value) {',
    '// A result may contain a direct destination in a structured API field',
    'isGoogleGotoUrl',
    { URL }
  );
  const createResolverScript = extract(
    sidepanel,
    'function createReportGoogleGotoResolverScript(initialResolved = 0, totalTokens = 0, excludedDomains = [], allowedDomains = []) {',
    'function getReportPageNumber(page, pageIndex = 0) {',
    'createReportGoogleGotoResolverScript',
    { chrome: { runtime: { id: 'test-extension-id' } } }
  );
  const helpers = extract(
    sidepanel,
    'function getReportPageNumber(page, pageIndex = 0) {',
    'function createReportHtml(report) {',
    '({ getReportPageNumber, collectReportPageStats })',
    { URL }
  );
  const normalizeRegionFilterUrl = (value) => {
    try {
      const url = new URL(String(value || ''));
      url.hash = '';
      url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
      return url.toString();
    } catch (_) {
      return String(value || '').trim();
    }
  };
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const createReport = extract(
    sidepanel,
    'function createReportHtml(report) {',
    'function sleep(ms) {',
    'createReportHtml',
    {
      URL,
      isGoogleGotoUrl,
      ...helpers,
      getGoogleResultLanguageFilter: () => ({ parameter: '', unsupported: [] }),
      createReportGoogleGotoResolverScript: createResolverScript,
      normalizeRegionFilterUrl,
      escapeHtml
    }
  );
  const html = createReport({
    profile: { name: 'Test', interfaceLang: 'en', resultLangs: '', region: 'US' },
    periodLabel: 'Last day',
    searchBackend: '2captcha',
    createdAt: '2026-11-30',
    queries: [{ query: 'example', pages: [{ url: 'https://google.com/search', results: [{ title: 'Result', url: 'https://www.google.com/goto?url=opaque' }] }] }],
    googleGotoResolution: { total: 1, resolved: 0, unresolved: 1 },
    pageStats: { pagesReceived: 1, pagesWithResults: 1, pagesWithoutResults: 0, resultsReceived: 1, queries: [] },
    periodSelection: {},
    reportId: 'test-report'
  });
  assert.match(html, /google-region-monitor:report-id/);
  assert.match(html, /google-region-monitor:goto-total/);
  assert.match(html, /google-region-monitor:excluded-domains/);
  assert.match(html, /test-extension-id/);
  assert.doesNotMatch(html, /<button[^>]*id=\"report-autosave-button\"/);
  assert.doesNotMatch(html, /Включить автосохранение в этот файл/);
});
