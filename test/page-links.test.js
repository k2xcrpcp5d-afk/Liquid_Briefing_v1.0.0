// The page's source links (web/parts/app.js, review item C4).
// app.js is a browser script that the build pastes into the page, so it cannot
// be imported here. The test lifts the three one-line helpers out of the file
// and runs them in a sandbox. Nothing reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/parts/app.js', import.meta.url), 'utf8');

function lineOf(pattern) {
  const match = source.match(pattern);
  assert.ok(match, `web/parts/app.js no longer has ${pattern}`);
  return match[0];
}

function pageHelpers() {
  const code = [
    lineOf(/^const esc = .*$/m),
    lineOf(/^function webLink\(url\) .*$/m),
    lineOf(/^function srcLinks\(seg\) .*$/m),
    'this.srcLinks = srcLinks;',
  ].join('\n');
  const sandbox = { URL, t: key => key };
  vm.runInNewContext(code, sandbox);
  return sandbox;
}

const hrefs = html => [...html.matchAll(/href="([^"]*)"/g)].map(match => match[1]);

test('a source link opens only an http(s) address', () => {
  const { srcLinks } = pageHelpers();
  const html = srcLinks({ sources: [
    { url: 'https://www.bbc.co.uk/news/articles/abc', publication: 'BBC' },
    { url: 'http://example.org/a?b=1&c=2', publication: 'Example' },
    { url: 'javascript:alert(1)', publication: 'Bad' },
    { url: ' JavaScript:alert(1)', publication: 'Bad' },
    { url: 'java\tscript:alert(1)', publication: 'Bad' },
    { url: 'data:text/html,hi', publication: 'Bad' },
    { url: '', publication: 'Empty' },
    { url: null, publication: 'Empty' },
    { publication: 'Missing' },
    null,
  ] });
  assert.deepEqual(hrefs(html), ['https://www.bbc.co.uk/news/articles/abc', 'http://example.org/a?b=1&amp;c=2']);
  assert.doesNotMatch(html, /Bad|Empty|Missing/);
});

test('a line with no usable source shows no link at all', () => {
  const { srcLinks } = pageHelpers();
  assert.equal(srcLinks({ sources: [{ url: 'javascript:alert(1)', publication: 'Bad' }] }), '');
  assert.equal(srcLinks({}), '');
});

test('the outlet name in a link is still escaped', () => {
  const { srcLinks } = pageHelpers();
  const html = srcLinks({ sources: [{ url: 'https://www.bbc.co.uk/news', publication: '<b>BBC</b>' }] });
  assert.match(html, /&lt;b&gt;BBC&lt;\/b&gt;/);
});

// Rework R2: a source that is not on the vetted list is marked next to its name.
test('an outlet that is not vetted is marked, in every language', () => {
  const { srcLinks } = pageHelpers();
  const html = srcLinks({ sources: [
    { url: 'https://www.teslarati.com/cybercab', publication: 'Teslarati', unverified: true },
    { url: 'https://www.bbc.co.uk/news', publication: 'BBC' },
  ] });
  const [teslarati, bbc] = html.split('</a>');
  assert.match(teslarati, /Teslarati · unverifiedSrc · openSrc/);
  assert.doesNotMatch(bbc, /unverifiedSrc/);
  const i18n = fs.readFileSync(new URL('../web/parts/i18n.js', import.meta.url), 'utf8');
  assert.equal((i18n.match(/unverifiedSrc: '/g) || []).length, (i18n.match(/openSrc: '/g) || []).length);
});
