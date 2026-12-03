// A1: one trusted-domain door for every finding.
// No network: every fetch below is a canned reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { domainAllowed, keepTrusted, mergeDomains, untrustedReason, webAddress } from '../checker/trust.js';
import { loadSearch, parseFeed } from '../server/pipeline/rss.js';
import { vettedDomains } from '../server/pipeline/episode.js';

const TRUSTED = ['bbc.co.uk', 'bbc.com', 'spacenews.com', 'tagesschau.de'];

// Shaped like a real Google News search feed: the description is escaped HTML
// with a colour code, the outlet is in <source url>, and the link is a redirect.
const googleNews = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>"NASA Mars" - Google News</title>
<item>
  <title>NASA's Mars rover finds a layered rock in Jezero crater - BBC</title>
  <link>https://news.google.com/rss/articles/CBMiBBCfake?oc=5</link>
  <pubDate>Wed, 03 Dec 2026 08:00:00 GMT</pubDate>
  <description>&lt;a href="https://news.google.com/rss/articles/CBMiBBCfake?oc=5" target="_blank"&gt;NASA's Mars rover finds a layered rock in Jezero crater&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;BBC&lt;/font&gt;</description>
  <source url="https://www.bbc.com">BBC</source>
</item>
<item>
  <title>The real truth about the Mars rover NASA is hiding from you - Some Blog</title>
  <link>https://news.google.com/rss/articles/CBMiBlogfake?oc=5</link>
  <pubDate>Wed, 03 Dec 2026 09:00:00 GMT</pubDate>
  <description>&lt;ol&gt;&lt;li&gt;&lt;a href="https://news.google.com/x"&gt;Another outlet's headline about 7 rovers&lt;/a&gt;&lt;/li&gt;&lt;/ol&gt;</description>
  <source url="https://someblog.example">Some Blog</source>
</item>
<item>
  <title>Starship - the next Mars test flight is planned for the spring - SpaceNews</title>
  <link>https://news.google.com/rss/articles/CBMiSpaceNewsfake?oc=5</link>
  <pubDate>Tue, 02 Dec 2026 17:30:00 GMT</pubDate>
  <description>&lt;a href="https://news.google.com/x"&gt;Starship - the next Mars test flight is planned for the spring&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;SpaceNews&lt;/font&gt;</description>
  <source url="https://spacenews.com">SpaceNews</source>
</item>
<item>
  <title>A headline with no outlet named at all, about NASA and Mars</title>
  <link>https://news.google.com/rss/articles/CBMiNoSource?oc=5</link>
</item>
</channel></rss>`;

const finding = (source_url, extra = {}) => ({
  claim_id: `c_${source_url}`,
  statement: 'The flight test ended with a splashdown in the ocean, the company said.',
  status: 'verified',
  source_url,
  publication: 'Somebody',
  ...extra,
});

test('a trusted finding passes the door and an untrusted one is dropped', () => {
  const dropped = [];
  const kept = keepTrusted([
    finding('https://www.bbc.co.uk/news/science-1'),
    finding('https://news.bbc.co.uk/2/hi/science'),
    finding('https://evil.example/story'),
    finding('https://evilbbc.co.uk/story'),
    finding('https://bbc.co.uk.evil.example/story'),
  ], TRUSTED, { onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(kept.map(claim => claim.source_url), ['https://www.bbc.co.uk/news/science-1', 'https://news.bbc.co.uk/2/hi/science']);
  assert.equal(dropped.length, 3);
  assert.ok(dropped.some(reason => /evil\.example is not on the trusted list/.test(reason)));
});

test('a javascript: address is dropped, even when its host looks trusted', () => {
  const sneaky = 'javascript://bbc.co.uk/%0Aalert(document.cookie)';
  // The URL parser really does see bbc.co.uk as the host here. Only the scheme check stops it.
  assert.equal(new URL(sneaky).hostname, 'bbc.co.uk');
  assert.equal(webAddress(sneaky), null);
  for (const bad of [sneaky, 'javascript:alert(1)', 'data:text/html,hi', ' java\tscript:alert(1)', 'mailto:a@bbc.co.uk', '', null, 'bbc.co.uk/news']) {
    assert.equal(keepTrusted([finding(bad)], TRUSTED).length, 0, String(bad));
  }
  assert.match(untrustedReason(finding(sneaky), TRUSTED), /not an http\(s\) address/);
});

test('a Google News finding is checked by the outlet address, not the redirect', () => {
  const redirect = 'https://news.google.com/rss/articles/CBMiabc?oc=5';
  const bbc = finding(redirect, { publisher_url: 'https://www.bbc.com' });
  const evil = finding(redirect, { publisher_url: 'https://evil.example' });
  const noOutlet = finding(redirect);
  assert.equal(keepTrusted([bbc], TRUSTED).length, 1);
  assert.equal(keepTrusted([evil], TRUSTED).length, 0);
  // Without a <source url> there is nothing trusted to check, so it is dropped.
  assert.equal(keepTrusted([noOutlet], TRUSTED).length, 0);
  // A trusted outlet name does not carry a link to some other site through the door.
  const elsewhere = finding('https://evil.example/story', { publisher_url: 'https://www.bbc.com' });
  assert.match(untrustedReason(elsewhere, TRUSTED), /link goes to evil\.example/);
  assert.equal(keepTrusted([finding(redirect, { publisher_url: 'javascript:alert(1)' })], TRUSTED).length, 0);
});

test('with no trusted list the door keeps nothing', () => {
  assert.equal(keepTrusted([finding('https://www.bbc.co.uk/news/1')], []).length, 0);
  assert.equal(keepTrusted([finding('https://www.bbc.co.uk/news/1')], undefined).length, 0);
});

test('the vetted lists merge into one clean list', () => {
  const merged = mergeDomains(['BBC.co.uk', 'www.spacenews.com'], new Set(['bbc.co.uk', 'nasa.gov.']), ['', 'not a domain', 'localhost', null]);
  assert.deepEqual(merged, ['bbc.co.uk', 'nasa.gov', 'spacenews.com']);
  assert.equal(domainAllowed('https://www.nasa.gov/news', merged), true);
  assert.equal(domainAllowed('https://nasa.gov.evil.example/news', merged), false);
});

test('the live list is the trust list, the country shelves and the topic shelves together', () => {
  const domains = vettedDomains();
  // trusted-domains.json, registry.json and sources/topics/*.json each add their own.
  for (const domain of ['wired.com', 'spiegel.de', 'nos.nl', 'spacenews.com', 'carbonbrief.org', 'abendblatt.de']) {
    assert.ok(domains.includes(domain), domain);
  }
  assert.equal(domains.includes('news.google.com'), false);
  assert.equal(domains.includes('x.com'), false);
});

test('a Google News item gives its outlet, its date and only its own headline', () => {
  const items = parseFeed(googleNews, 'Google News', { headlines: true });
  const [bbc, blog, spacenews, unnamed] = items;
  assert.equal(items.length, 4);
  assert.equal(bbc.publication, 'BBC');
  assert.equal(bbc.publisher_url, 'https://www.bbc.com');
  assert.equal(bbc.title, "NASA's Mars rover finds a layered rock in Jezero crater");
  assert.equal(bbc.text_content, bbc.title);
  assert.equal(bbc.published, '2026-12-03T08:00:00.000Z');
  // Cutting at the last " - " used to shorten this headline. <source> names the outlet exactly.
  assert.equal(spacenews.title, 'Starship - the next Mars test flight is planned for the spring');
  assert.equal(spacenews.publication, 'SpaceNews');
  // The description is never used: here it carries another outlet's headline.
  assert.equal(/Another outlet|7 rovers/.test(blog.text_content), false);
  assert.equal(unnamed.publisher_url, null);
});

test('escaped HTML is un-escaped first and then stripped, so no tag or colour code is left', () => {
  const feed = `<rss><channel>
    <item><title>Rover news</title><link>https://www.bbc.com/news/rover</link>
    <description>&lt;a href="https://news.google.com/rss/articles/x" target="_blank"&gt;The rover found a layered rock in the crater, the agency said&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;BBC&lt;/font&gt;</description></item>
    <item><title>Prices</title><link>https://www.bbc.com/news/prices</link>
    <description><![CDATA[<p>Growth stayed &lt; 2% while prices rose 0.4% in October, the office said &amp; added more.</p>]]></description></item>
    <item><title>Atom date</title><link>https://www.bbc.com/news/atom</link><updated>2026-12-02T10:00:00Z</updated>
    <description>An item long enough to keep, dated the way an Atom feed dates it.</description></item>
    <item><title>RDF date</title><link>https://www.heise.de/news/1</link><dc:date>2026-12-01T09:00:00+01:00</dc:date>
    <description>An item long enough to keep, dated the way the heise RDF feed dates it.</description></item>
  </channel></rss>`;
  const [rover, prices, atom, rdf] = parseFeed(feed, 'BBC');
  assert.equal(rover.text_content, 'Rover news. The rover found a layered rock in the crater, the agency said BBC');
  assert.equal(/<|>|6f6f6f|href|&nbsp;/.test(rover.text_content), false);
  // A "<" in running text is not a tag, so the number after it survives.
  assert.match(prices.text_content, /Growth stayed < 2% while prices rose 0\.4% in October, the office said & added more\./);
  assert.equal(atom.published, '2026-12-02T10:00:00.000Z');
  assert.equal(rdf.published, '2026-12-01T08:00:00.000Z');
  assert.equal(parseFeed(feed, 'BBC').every(item => item.publisher_url === null), true);
});

test('Google News keeps only trusted outlets, and the request has a real timeout', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, text: async () => googleNews };
  };
  const items = await loadSearch('NASA Mars news', 'nl', { allowedDomains: TRUSTED, limit: 5, timeoutMs: 1234, fetchImpl });
  assert.deepEqual(items.map(item => item.publication), ['BBC', 'SpaceNews']);
  assert.ok(items.every(item => item.language === 'nl'), 'Dutch results used to be tagged as German');
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'the request can be cancelled');
  assert.equal((await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, limit: 1, fetchImpl })).length, 1);
  // No trusted list means no trusted item.
  assert.equal((await loadSearch('NASA Mars news', 'en', { fetchImpl })).length, 0);
  // A request that fails or times out gives nothing, instead of hanging the episode.
  const slow = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason));
  });
  assert.deepEqual(await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, timeoutMs: 20, fetchImpl: slow }), []);
});
