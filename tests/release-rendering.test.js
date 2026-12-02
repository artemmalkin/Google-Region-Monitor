const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function extractFunction(startMarker, endMarker, returnName) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing function marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  const dependencies = returnName === 'extractReleaseAnnouncements'
    ? source.slice(source.indexOf('function validateRemoteMonitorSettings('), source.indexOf('\nasync function applyRemoteMonitorSettings('))
    : '';
  return new Function(`${dependencies}\n${source.slice(start, end)}\nreturn ${returnName};`)();
}

test('GitHub announcement blocks are separated from release notes and support multiple severity levels', () => {
  const extract = extractFunction(
    'function extractReleaseAnnouncements(markdown) {',
    '\nfunction renderMonitorAnnouncements',
    'extractReleaseAnnouncements'
  );
  const result = extract([
    '# Release v1.10.7',
    '',
    '- Fix one',
    '',
    '<!-- GRM-ANNOUNCEMENT:warning -->',
    '### Planned maintenance',
    'The service may be **slow**.',
    '<!-- /GRM-ANNOUNCEMENT -->',
    '',
    '<!-- GRM-ANNOUNCEMENT:critical -->',
    'Please save your reports.',
    '<!-- /GRM-ANNOUNCEMENT -->',
    '',
    'More release notes.'
  ].join('\n'));
  assert.match(result.description, /Fix one/);
  assert.match(result.description, /More release notes/);
  assert.doesNotMatch(result.description, /GRM-ANNOUNCEMENT/);
  assert.equal(result.announcements.length, 2);
  assert.deepEqual(result.announcements.map((item) => item.severity), ['warning', 'critical']);
  assert.match(result.announcements[0].message, /\*\*slow\*\*/);
});

test('announcement blocks without an explicit level default to info; malformed markers are not stripped', () => {
  const extract = extractFunction(
    'function extractReleaseAnnouncements(markdown) {',
    '\nfunction renderMonitorAnnouncements',
    'extractReleaseAnnouncements'
  );
  const ordinary = extract('Release text\n<!-- GRM-ANNOUNCEMENT -->\nHeads up\n<!-- /GRM-ANNOUNCEMENT -->');
  assert.equal(ordinary.announcements[0].severity, 'info');
  assert.equal(ordinary.description, 'Release text');
  const malformed = extract('Release text\n<!-- GRM-ANNOUNCEMENT:warning -->\nnot closed');
  assert.equal(malformed.announcements.length, 0);
  assert.match(malformed.description, /GRM-ANNOUNCEMENT/);
});

test('the same Markdown renderer is used for installed and remote Release notes', () => {
  assert.match(source, /function renderMarkdownInto\(target, markdown\)/);
  assert.match(source, /renderMarkdownInto\(notesNode, noteBody\)/);
  assert.match(source, /renderMarkdownInto\(notesNode, String\(release\?\.body/);
  assert.match(source, /appendInlineMarkdown/);
  assert.match(source, /link\.rel = 'noopener noreferrer'/);
  assert.doesNotMatch(source, /available-release-notes[^\n]*\.innerHTML/);
});

test('monitoring tab includes announcement container and the release checker passes extracted notices to it', () => {
  assert.match(html, /id="monitor-announcements"[^>]*hidden/);
  assert.match(html, /id="monitor-announcements-list"/);
  assert.match(html, /id="monitor-remote-settings"/);
  assert.match(source, /const parsedReleaseBody = extractReleaseAnnouncements\(release\.body\)/);
  assert.match(source, /applyRemoteMonitorSettings\(parsedReleaseBody\.settings \|\| \{\}, releaseVersion\)/);
  assert.match(source, /settingsBlockFound && parsedReleaseBody\.settingsError/);
  assert.match(source, /announcements: parsedReleaseBody\.announcements/);
  assert.match(source, /renderMonitorAnnouncements\(release\?\.announcements \|\| \[\]/);
  assert.match(css, /\.monitor-announcement\.is-warning/);
  assert.match(css, /\.monitor-announcement\.is-critical/);
  assert.match(readme, /GRM-ANNOUNCEMENT:warning/);
  assert.equal(manifest.version, '1.12.0');
});
