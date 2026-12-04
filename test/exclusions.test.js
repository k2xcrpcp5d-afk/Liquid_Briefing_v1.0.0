// A listed site can hold pages its own newsroom did not write: a forum, reader
// blogs, paid press releases. Those parts are cut out of the trusted list
// (checker/trust.js). No network: Google News is a canned reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { exclusionFor, keepTrusted, untrustedReason } from '../checker/trust.js';
import { loadSearch } from '../server/pipeline/rss.js';

const LISTED = ['heise.de', 'macrumors.com', 'timesofisrael.com', 'apnews.com', 'sec.gov'];
const EXCLUDED = ['heise.de/forum/', 'forums.macrumors.com', 'blogs.timesofisrael.com', 'apnews.com/press-release/', 'sec.gov/archives/edgar/'];

const finding = (source_url, extra = {}) => ({
  claim_id: `c_${source_url}`,
  statement: 'The launch was moved to Friday because of high winds, the agency said.',
  status: 'verified',
  source_url,
  publication: 'Somebody',
  ...extra,
});

test('an exclusion covers a host and everything under it, or one folder and what is below it', () => {
  // A host: the host itself and its subdomains, not the rest of the site.
  assert.equal(exclusionFor('https://forums.macrumors.com/threads/1/', EXCLUDED), 'forums.macrumors.com');
  assert.equal(exclusionFor('https://m.forums.macrumors.com/threads/1/', EXCLUDED), 'forums.macrumors.com');
  assert.equal(exclusionFor('https://www.macrumors.com/2026/12/03/iphone/', EXCLUDED), '');
  assert.equal(exclusionFor('https://notforums.macrumors.com/x', EXCLUDED), '');
  // A folder: the folder and below, not a page whose name only starts the same way.
  assert.equal(exclusionFor('https://www.heise.de/forum/heise-online/thread-1/', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.heise.de/forum', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.heise.de/forumsregeln/', EXCLUDED), '');
  assert.equal(exclusionFor('https://www.heise.de/news/Rakete-1.html', EXCLUDED), '');
  // Capitals, escapes, doubled slashes and ../ do not slip past it.
  assert.equal(exclusionFor('https://WWW.HEISE.DE/Forum/x', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.heise.de/f%6Frum/x', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.heise.de//forum/x', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.heise.de/news/../forum/x', EXCLUDED), 'heise.de/forum/');
  assert.equal(exclusionFor('https://www.sec.gov/Archives/edgar/data/1/filing.htm', EXCLUDED), 'sec.gov/archives/edgar/');
  // Nothing to cover: no list, or not a web address.
  assert.equal(exclusionFor('https://www.heise.de/forum/x', []), '');
  assert.equal(exclusionFor('https://www.heise.de/forum/x', undefined), '');
  assert.equal(exclusionFor('javascript://heise.de/forum/%0Aalert(1)', EXCLUDED), '');
});

test('the door turns away a page in an excluded part, even though its domain is listed', () => {
  const dropped = [];
  const kept = keepTrusted([
    finding('https://www.heise.de/news/Rakete-1.html', { publication: 'heise online' }),
    finding('https://www.heise.de/forum/heise-online/News-Kommentare/Rakete/thread-1/', { publication: 'heise forum' }),
    finding('https://forums.macrumors.com/threads/apple-car.1/', { publication: 'MacRumors Forums' }),
    finding('https://apnews.com/press-release/business-wire/a-company-says-1', { publication: 'AP' }),
    finding('https://apnews.com/article/rocket-launch-1', { publication: 'AP' }),
  ], LISTED, { excluded: EXCLUDED, onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(kept.map(claim => claim.source_url), ['https://www.heise.de/news/Rakete-1.html', 'https://apnews.com/article/rocket-launch-1']);
  assert.equal(dropped.length, 3);
  assert.match(dropped[0], /^heise\.de\/forum\/ is a forum, reader blog or press-release part of a listed site/);
  // A Google News item is checked by its outlet address, so a reader-blog host is turned away.
  const blog = finding('https://news.google.com/rss/articles/CBMiBlog?oc=5', { publisher_url: 'https://blogs.timesofisrael.com' });
  assert.match(untrustedReason(blog, LISTED, EXCLUDED), /^blogs\.timesofisrael\.com is a forum/);
  const newsroom = finding('https://news.google.com/rss/articles/CBMiToI?oc=5', { publisher_url: 'https://www.timesofisrael.com' });
  assert.equal(untrustedReason(newsroom, LISTED, EXCLUDED), '');
});

test('an exclusion can only make the door stricter', () => {
  // Without the exclusions, the same forum page passes, as it did before.
  assert.equal(keepTrusted([finding('https://forums.macrumors.com/threads/apple-car.1/')], LISTED).length, 1);
  // An exclusion never lets in a domain that is not listed, and never undoes another check.
  assert.match(untrustedReason(finding('https://evil.example/news/x'), LISTED, ['evil.example/forum/']), /evil\.example is not on the trusted list/);
  assert.match(untrustedReason(finding('javascript://heise.de/news/%0Aalert(1)'), LISTED, EXCLUDED), /not an http\(s\) address/);
  assert.equal(keepTrusted([finding('https://www.heise.de/news/1')], [], { excluded: EXCLUDED }).length, 0);
});

test('Google News drops an item from an excluded part of a listed site', async () => {
  const feed = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<item><title>Israel and Saudi Arabia resume talks on a defence pact - The Times of Israel</title>
  <link>https://news.google.com/rss/articles/CBMiToIfake?oc=5</link><pubDate>Wed, 03 Dec 2026 08:00:00 GMT</pubDate>
  <source url="https://www.timesofisrael.com">The Times of Israel</source></item>
<item><title>Why the talks will fail, a reader writes - The Blogs</title>
  <link>https://news.google.com/rss/articles/CBMiBlogfake?oc=5</link><pubDate>Wed, 03 Dec 2026 09:00:00 GMT</pubDate>
  <source url="https://blogs.timesofisrael.com">The Blogs</source></item>
</channel></rss>`;
  const fetchImpl = async () => ({ ok: true, text: async () => feed });
  const items = await loadSearch('Saudi talks', 'en', { allowedDomains: LISTED, excluded: EXCLUDED, fetchImpl });
  assert.deepEqual(items.map(item => item.publication), ['The Times of Israel']);
  // Without the exclusions both pass, which is how it worked before.
  assert.equal((await loadSearch('Saudi talks', 'en', { allowedDomains: LISTED, fetchImpl })).length, 2);
});
