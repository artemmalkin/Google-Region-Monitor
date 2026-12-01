const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sidepanelSource = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');

function extract(source, startMarker, endMarker, returnName, injected = {}) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return new Function(...Object.keys(injected), `${source.slice(start, end)}\nreturn ${returnName};`)(...Object.values(injected));
}

const normalizeExcludedDomains = extract(
  sidepanelSource,
  'function normalizeExcludedDomains(value) {',
  'function profileValues(profile) {',
  'normalizeExcludedDomains',
  { URL }
);

const profileValues = extract(
  sidepanelSource,
  'function profileValues(profile) {',
  'function sameProfileValues(a, b) {',
  'profileValues',
  { normalizeExcludedDomains, normalizeProfileQueryGroups: (profile) => profile.queryGroups || [] }
);

const isGoogleGotoUrl = extract(
  sidepanelSource,
  'function isGoogleGotoUrl(value) {',
  '// A result may contain a direct destination in a structured API field even',
  'isGoogleGotoUrl',
  { URL }
);

const domainFilter = extract(
  sidepanelSource,
  'function getReportResultHostnames(result) {',
  'function collectUniqueReportLinks(report) {',
  '({ getReportResultHostnames, filterReportResultsByExcludedDomains })',
  { URL, normalizeExcludedDomains, normalizeRegionFilterUrl: (value) => {
    try {
      const url = new URL(String(value || ''));
      url.hash = '';
      url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
      return url.toString();
    } catch { return String(value || '').trim(); }
  }, isGoogleGotoUrl }
);

test('excluded domains normalize URLs, wildcard prefixes and duplicate entries', () => {
  assert.deepEqual(normalizeExcludedDomains('facebook.com\nhttps://www.facebook.com/news, *.instagram.com; .example.org'), [
    'facebook.com', 'instagram.com', 'example.org'
  ]);
  assert.deepEqual(normalizeExcludedDomains(['FACEBOOK.COM', 'facebook.com', 'https://m.facebook.com/path']), [
    'facebook.com', 'm.facebook.com'
  ]);
  assert.deepEqual(normalizeExcludedDomains('.AR, .com\nhttps://www.example.org/news'), [
    '.ar', '.com', 'example.org'
  ]);
});

test('allowed domains are included in normalized profile values for import and export', () => {
  const values = profileValues({
    name: 'Argentina',
    allowedDomains: '.AR, .com\nhttps://news.publisher.org/category'
  });
  assert.deepEqual(values.allowedDomains, ['.ar', '.com', 'news.publisher.org']);
});

test('profile-domain filter removes exact domains and subdomains only', () => {
  const report = {
    queries: [{ pages: [{ results: [
      { title: 'Root', url: 'https://facebook.com/story' },
      { title: 'WWW', url: 'https://www.facebook.com/story2' },
      { title: 'Mobile', url: 'https://m.facebook.com/story3' },
      { title: 'Lookalike', url: 'https://notfacebook.com/story' },
      { title: 'Suffix attack', url: 'https://facebook.com.evil.example/story' },
      { title: 'Other', url: 'https://news.example.org/article' }
    ] }] }]
  };

  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: ['facebook.com'] });
  assert.equal(stats.status, 'completed');
  assert.equal(stats.excludedDomains, 1);
  assert.equal(stats.excludedUniqueLinks, 3);
  assert.equal(stats.excludedResultEntries, 3);
  assert.deepEqual(report.queries[0].pages[0].results.map((result) => result.title), ['Lookalike', 'Suffix attack', 'Other']);
});

test('profile-domain filter uses a resolved-site hint but never creates a hidden-links list', () => {
  const report = {
    queries: [{ pages: [{ results: [
      { title: 'Unresolved Google redirect', url: 'https://www.google.com/goto?opaque=1', siteUrlHint: 'https://www.facebook.com/' },
      { title: 'Kept', url: 'https://publisher.example/article' }
    ] }] }],
    mediaFilterHiddenResults: []
  };
  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: ['facebook.com'] });
  assert.equal(stats.excludedResultEntries, 1);
  assert.equal(report.queries[0].pages[0].results.length, 1);
  assert.equal(report.queries[0].pages[0].results[0].title, 'Kept');
  assert.deepEqual(report.mediaFilterHiddenResults, []);
});

test('empty or invalid exclusion settings leave report results unchanged', () => {
  const report = { queries: [{ pages: [{ results: [{ url: 'https://facebook.com/' }] }] }] };
  assert.equal(domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: [] }).status, 'disabled');
  assert.equal(domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: ['https://'] }).status, 'disabled');
  assert.equal(report.queries[0].pages[0].results.length, 1);
});



test('profile-domain filter removes already hidden ChatGPT results from the report too', () => {
  const hidden = [
    { query: 'example query', pageIndex: 1, result: { title: 'Excluded hidden result', url: 'https://m.facebook.com/article' }, reason: 'outside region' },
    { query: 'example query', pageIndex: 1, result: { title: 'Allowed hidden result', url: 'https://publisher.example/article' }, reason: 'outside region' }
  ];
  const report = {
    queries: [{ pages: [{ results: [{ title: 'Visible', url: 'https://publisher.example/visible' }] }] }],
    mediaFilterHiddenResults: hidden,
    mediaFilter: { hiddenResults: hidden }
  };
  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: ['facebook.com'] });
  assert.equal(stats.excludedUniqueLinks, 1);
  assert.equal(stats.excludedResultEntries, 1);
  assert.deepEqual(report.mediaFilterHiddenResults.map((item) => item.result.title), ['Allowed hidden result']);
  assert.deepEqual(report.mediaFilter.hiddenResults.map((item) => item.result.title), ['Allowed hidden result']);
});

test('leading-dot TLD entries are preserved as suffix rules alongside ordinary domains', () => {
  assert.deepEqual(normalizeExcludedDomains('facebook.com, .ru\n.vn'), ['facebook.com', '.ru', '.vn']);
});

test('TLD suffix rules exclude every matching zone but not lookalike endings', () => {
  const report = { queries: [{ pages: [{ results: [
    { title: 'RU', url: 'https://news.example.ru/story' },
    { title: 'VN', url: 'https://publisher.vn/article' },
    { title: 'Nested', url: 'https://sub.site.com.ru/path' },
    { title: 'Not RU', url: 'https://example.rus/story' },
    { title: 'Other', url: 'https://example.com/story' }
  ] }] }] };
  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { excludedDomains: ['.ru', '.vn'] });
  assert.equal(stats.excludedDomains, 2);
  assert.equal(stats.excludedResultEntries, 3);
  assert.deepEqual(report.queries[0].pages[0].results.map((result) => result.title), ['Not RU', 'Other']);
});

test('allowed domain rules keep only matching domains and suffixes', () => {
  const report = { queries: [{ pages: [{ results: [
    { title: 'Argentina', url: 'https://news.publisher.ar/story' },
    { title: 'Com', url: 'https://example.com/story' },
    { title: 'Exact', url: 'https://publisher.net/story' },
    { title: 'Subdomain', url: 'https://news.publisher.net/story' },
    { title: 'Other zone', url: 'https://publisher.org/story' },
    { title: 'Lookalike', url: 'https://publisher.com.evil.example/story' }
  ] }] }] };

  const stats = domainFilter.filterReportResultsByExcludedDomains(report, {
    allowedDomains: ['.ar', '.com', 'publisher.net']
  });
  assert.equal(stats.status, 'completed');
  assert.equal(stats.allowedDomains, 3);
  assert.equal(stats.excludedDomains, 0);
  assert.equal(stats.excludedUniqueLinks, 2);
  assert.deepEqual(report.queries[0].pages[0].results.map((result) => result.title), [
    'Argentina', 'Com', 'Exact', 'Subdomain'
  ]);
});

test('excluded domains take precedence while unresolved Google redirects wait for a destination', () => {
  const report = { queries: [{ pages: [{ results: [
    { title: 'Allowed', url: 'https://publisher.ar/story' },
    { title: 'Explicitly excluded', url: 'https://blocked.publisher.ar/story' },
    { title: 'Not allowed', url: 'https://publisher.org/story' },
    { title: 'Unknown', url: 'https://www.google.com/goto?url=https%3A%2F%2Fpublisher.org%2Fstory' }
  ] }] }] };

  const stats = domainFilter.filterReportResultsByExcludedDomains(report, {
    allowedDomains: ['.ar', '.com'], excludedDomains: ['blocked.publisher.ar']
  });
  assert.equal(stats.allowedDomains, 2);
  assert.equal(stats.excludedDomains, 1);
  assert.equal(stats.excludedResultEntries, 2);
  assert.deepEqual(report.queries[0].pages[0].results.map((result) => result.title), ['Allowed', 'Unknown']);
});

test('allow list checks siteUrlHint for unresolved Google redirects', () => {
  const report = { queries: [{ pages: [{ results: [
    {
      title: 'Hint is allowed',
      url: 'https://www.google.com/goto?url=https%3A%2F%2Fpublisher.ar%2Fstory',
      siteUrlHint: 'https://publisher.ar/'
    },
    {
      title: 'Hint is not allowed',
      url: 'https://www.google.com/goto?url=https%3A%2F%2Fpublisher.org%2Fstory',
      siteUrlHint: 'https://publisher.org/'
    }
  ] }] }] };

  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { allowedDomains: ['.ar'] });
  assert.equal(stats.excludedResultEntries, 1);
  assert.deepEqual(report.queries[0].pages[0].results.map((result) => result.title), ['Hint is allowed']);
});

test('allowed-domain filtering also applies to ChatGPT-hidden results', () => {
  const hidden = [
    { query: 'example query', pageIndex: 1, result: { title: 'Allowed hidden', url: 'https://publisher.ar/article' }, reason: 'outside region' },
    { query: 'example query', pageIndex: 1, result: { title: 'Other hidden', url: 'https://publisher.com/article' }, reason: 'outside region' }
  ];
  const report = {
    queries: [{ pages: [{ results: [{ title: 'Visible', url: 'https://publisher.ar/visible' }] }] }],
    mediaFilterHiddenResults: hidden,
    mediaFilter: { hiddenResults: hidden }
  };
  const stats = domainFilter.filterReportResultsByExcludedDomains(report, { allowedDomains: ['.ar'] });
  assert.equal(stats.excludedResultEntries, 1);
  assert.deepEqual(report.mediaFilterHiddenResults.map((item) => item.result.title), ['Allowed hidden']);
  assert.deepEqual(report.mediaFilter.hiddenResults.map((item) => item.result.title), ['Allowed hidden']);
});
