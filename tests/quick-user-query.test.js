const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sidepanelSource = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));

function extract(source, startMarker, endMarker, returnName) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return new Function(`${source.slice(start, end)}\nreturn ${returnName};`)();
}

const buildMonitorReportQueryList = extract(
  sidepanelSource,
  'function buildMonitorReportQueryList(profile, selectedBoxes, customQuery = null) {',
  "$('stop-monitor').addEventListener('click'",
  'buildMonitorReportQueryList'
);

test('one-off query becomes the only report query and does not mutate the selected profile', () => {
  const profile = Object.freeze({
    queries: Object.freeze(['profile query one', 'profile query two']),
    queryGroups: Object.freeze([{ name: 'Group', queries: Object.freeze(['profile query one', 'profile query two']) }]),
    region: 'DE',
    interfaceLang: 'de'
  });
  const before = JSON.stringify(profile);

  const queryList = buildMonitorReportQueryList(profile, [], '  "solar energy"\nOR\nwind power  ');

  assert.deepEqual(queryList, ['"solar energy" OR wind power']);
  assert.equal(JSON.stringify(profile), before);
});

test('normal profile report still uses only checked profile queries', () => {
  const profile = { queries: ['first', 'second', 'third'] };
  const selectedBoxes = [
    { dataset: { queryIndex: '0' } },
    { dataset: { queryIndex: '2' } }
  ];
  assert.deepEqual(buildMonitorReportQueryList(profile, selectedBoxes), ['first', 'third']);
});

test('empty one-off query is rejected instead of falling back to profile queries', () => {
  const profile = { queries: ['existing profile query'] };
  assert.deepEqual(buildMonitorReportQueryList(profile, [], '  \n  '), []);
});

test('Monitoring UI exposes an explicitly non-persistent custom-query action', () => {
  assert.match(htmlSource, /id="quick-user-query"/);
  assert.match(htmlSource, /id="run-custom-query"/);
  assert.match(htmlSource, /не добавляя запрос в сам профиль/i);
  assert.match(htmlSource, /не меняются и не сохраняются/i);
  assert.match(sidepanelSource, /runMonitorReport\(\{ customQuery: \$\('quick-user-query'\)\.value \}\)/);
  assert.match(sidepanelSource, /queryMode: isCustomQuery \? 'custom-one-off' : 'profile'/);
  assert.match(sidepanelSource, /Быстрый пользовательский запрос \(не сохранён в профиле\)/);
  assert.match(sidepanelSource, /escapeHtml\(report\.customQuery \|\| ''\)/);
  assert.equal(manifest.version, '1.12.0');
});
