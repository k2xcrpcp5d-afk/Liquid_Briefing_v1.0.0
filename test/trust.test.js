// A1: one trusted-domain door for every finding.
// Rework R2 widened it: an outlet that is not on the vetted list now goes to
// the AI source judge instead of being dropped. The strict A1 functions
// (keepTrusted, untrustedReason) are still tested here, because
// UNLISTED_SOURCES=drop brings them back. The tests of the wide door are in
// door.test.js, judge.test.js and wide-door.test.js.
// No network: every fetch below is a canned reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { domainAllowed, keepTrusted, mergeDomains, untrustedReason, webAddress } from '../checker/trust.js';
import { loadSearch, parseFeed } from '../server/pipeline/rss.js';
import { handCheckedDomains, vettedDomains } from '../server/pipeline/episode.js';
import { listedDomains } from '../server/pipeline/outlets.js';
import { searchWeb } from '../server/pipeline/openai.js';
import { articlesFromSearchText, claimsFromQuotes, findingsAbout, knowsTopic, mentions, shouldSearch, topicAnchors } from '../server/pipeline/briefing.js';
import { loadTopicShelves } from '../server/pipeline/scout.js';
import { episodeWith, rssOf, spaceFeed } from './support/episode.js';

// Replaces fetch for one call to searchWeb and records the request body.
async function withSearchReply(reply, fn) {
  const previous = global.fetch;
  const bodies = [];
  global.fetch = async (url, options) => {
    if (!String(url).includes('api.openai.com/v1/responses')) throw new Error(`unexpected network call: ${url}`);
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => reply };
  };
  try {
    return await fn(bodies);
  } finally {
    global.fetch = previous;
  }
}

const searchReply = (articles, sources) => ({
  output: [
    ...(sources ? [{ type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'q', sources: sources.map(url => ({ type: 'url', url })) } }] : []),
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ articles }), annotations: [] }] },
  ],
});

const article = (url, publisher = 'BBC') => ({
  title: 'Rover finds rock', url, publisher,
  quotes: ['The rover found a layered rock in Jezero crater, the agency said on Wednesday.'],
});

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

test('the live list is the outlet list plus the trust list, the country shelves and the topic shelves', () => {
  const domains = vettedDomains();
  // trusted-domains.json, registry.json and sources/topics/*.json each add their own.
  for (const domain of ['wired.com', 'spiegel.de', 'nos.nl', 'spacenews.com', 'carbonbrief.org', 'abendblatt.de']) {
    assert.ok(domains.includes(domain), domain);
  }
  // sources/outlets.json adds several hundred more: wires, papers, trade press, official sources.
  for (const domain of ['apnews.com', 'nytimes.com', 'nrc.nl', 'faz.net', 'esa.int', 'ecb.europa.eu', 'destatis.de', 'statnews.com', 'kicker.de']) {
    assert.ok(domains.includes(domain), domain);
  }
  assert.ok(domains.length >= 300, `${domains.length} domains`);
  assert.deepEqual(domains, mergeDomains(listedDomains(), handCheckedDomains()));
  assert.equal(domains.includes('news.google.com'), false);
  assert.equal(domains.includes('x.com'), false);
});

test('an outlet on the outlet list passes the door, an unknown one waits for the judge, and the web search has no domain list', async () => {
  const news = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<item><title>Tesla shows the Cybercab robotaxi to reporters in Austin, Texas - The New York Times</title>
  <link>https://news.google.com/rss/articles/CBMiNYTfake?oc=5</link><pubDate>Wed, 03 Dec 2026 08:00:00 GMT</pubDate>
  <source url="https://www.nytimes.com">The New York Times</source></item>
<item><title>The Cybercab secret that Tesla does not want you to know about - Some Blog</title>
  <link>https://news.google.com/rss/articles/CBMiBlogfake?oc=5</link><pubDate>Wed, 03 Dec 2026 09:00:00 GMT</pubDate>
  <source url="https://someblog.example">Some Blog</source></item>
<item><title>Why I will never ride in a Cybercab, a reader writes - The Blogs</title>
  <link>https://news.google.com/rss/articles/CBMiToIBlogfake?oc=5</link><pubDate>Wed, 03 Dec 2026 10:00:00 GMT</pubDate>
  <source url="https://blogs.timesofisrael.com">The Blogs</source></item>
</channel></rss>`;
  const { seen } = await episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': news },
    writer: user => [{ kind: 'finding', text: 'The New York Times says Tesla showed the Cybercab in Austin.', claim_ids: [user.claims.find(claim => claim.outlet === 'listed').id] }],
  });
  // nytimes.com is not on the older lists, only on sources/outlets.json.
  // timesofisrael.com is listed too, but its reader blogs are excluded.
  assert.equal(handCheckedDomains().includes('nytimes.com'), false);
  // Some Blog is on no list. The judge was unsure, so it reaches the writer
  // marked unverified (newest first, as always).
  assert.deepEqual(seen.writer.user.claims.map(claim => [claim.source, claim.outlet]), [['Some Blog', 'unverified'], ['The New York Times', 'listed']]);
  assert.deepEqual(seen.judge.map(body => JSON.parse(body.input).sources), [[{ source: 'someblog.example', name: 'Some Blog' }]]);
  // Too few findings, so the web search ran, with no list of domains.
  assert.deepEqual(seen.search.tools, [{ type: 'web_search' }]);
});

test('a forum page on a listed site is turned away in a real episode, and the article next to it is kept', async () => {
  const ars = rssOf([
    ['Starship flight 12 thread', 'https://arstechnica.com/civis/threads/starship-flight-12.1500000/',
      'A reader posts that Starship flight 12 lost its booster and that SpaceX is hiding it.', 'Wed, 03 Dec 2026 08:00:00 GMT'],
    ['SpaceX catches the Starship booster on flight 12', 'https://arstechnica.com/space/2026/12/spacex-catches-the-starship-booster/',
      'SpaceX caught the Super Heavy booster with the tower arms on Starship flight 12, the company said.', 'Wed, 03 Dec 2026 07:00:00 GMT'],
  ]);
  const { job, seen } = await episodeWith({
    question: 'What happened on Starship flight 12?',
    routes: { [spaceFeed('Ars Technica Space')]: ars },
    writer: user => [{ kind: 'finding', text: 'Ars Technica reports that SpaceX caught the booster on flight 12.', claim_ids: [user.claims[0].id] }],
  });
  const statements = seen.writer.user.claims.map(claim => claim.statement).join(' | ');
  assert.match(statements, /caught the Super Heavy booster/);
  // arstechnica.com is listed, but arstechnica.com/civis/ is its forum.
  assert.doesNotMatch(statements, /hiding it/);
  assert.equal(job.result.script_checks.untrusted_dropped, 1);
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

test('Google News puts listed outlets first, keeps unknown ones for the judge, and the request has a real timeout', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, text: async () => googleNews };
  };
  const items = await loadSearch('NASA Mars news', 'nl', { allowedDomains: TRUSTED, limit: 5, timeoutMs: 1234, fetchImpl });
  // Some Blog is on no list: it comes after the listed outlets. The item that names no outlet is dropped.
  assert.deepEqual(items.map(item => item.publication), ['BBC', 'SpaceNews', 'Some Blog']);
  assert.ok(items.every(item => item.language === 'nl'), 'Dutch results used to be tagged as German');
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'the request can be cancelled');
  assert.deepEqual((await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, limit: 1, fetchImpl })).map(item => item.publication), ['BBC']);
  // A blocked outlet is dropped. The strict door of A1 (UNLISTED_SOURCES=drop) keeps only listed outlets.
  assert.deepEqual((await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, blocked: ['someblog.example'], fetchImpl })).map(item => item.publication), ['BBC', 'SpaceNews']);
  assert.deepEqual((await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, unlisted: 'drop', fetchImpl })).map(item => item.publication), ['BBC', 'SpaceNews']);
  assert.equal((await loadSearch('NASA Mars news', 'en', { unlisted: 'drop', fetchImpl })).length, 0);
  // A request that fails or times out gives nothing, instead of hanging the episode.
  const slow = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason));
  });
  assert.deepEqual(await loadSearch('NASA Mars news', 'en', { allowedDomains: TRUSTED, timeoutMs: 20, fetchImpl: slow }), []);
});

test('the web search is not limited to a list of domains, asks for its sources, and runs at low reasoning', async () => {
  const reply = searchReply([article('https://www.bbc.co.uk/news/rover')], ['https://www.bbc.co.uk/news/rover?utm_source=openai']);
  await withSearchReply(reply, async bodies => {
    const found = await searchWeb('test-key', 'NASA Mars news', 'en', { blocked: ['theonion.com'], listed: TRUSTED });
    assert.equal(found.length, 1);
    const [body] = bodies;
    // Rework R2: no allowed_domains filter. The blocklist and the judge decide afterwards.
    assert.deepEqual(body.tools, [{ type: 'web_search' }]);
    assert.equal(JSON.stringify(body).includes('allowed_domains'), false);
    assert.doesNotMatch(body.instructions, /allowed outlets/);
    assert.deepEqual(body.include, ['web_search_call.action.sources']);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.text.format.strict, true);
    assert.equal(body.input, 'NASA Mars news');
  });
});

test('a blocked web result, a non-http link, or a page the search never returned is dropped', async () => {
  const reply = searchReply([
    article('https://www.bbc.co.uk/news/rover'),
    article('https://www.teslarati.com/rover', 'Teslarati'),
    article('https://www.theonion.com/rover', 'The Onion'),
    article('https://www.bbc.co.uk/news/made-up-page'),
    article('javascript://bbc.co.uk/%0Aalert(1)'),
  ], ['https://bbc.co.uk/news/rover/', 'https://www.teslarati.com/rover', 'https://www.theonion.com/rover']);
  const options = { blocked: ['theonion.com'], listed: TRUSTED };
  await withSearchReply(reply, async () => {
    const found = await searchWeb('test-key', 'NASA Mars news', 'en', options);
    // Teslarati is on no list, but the search really returned it: the judge decides.
    assert.deepEqual(found.map(item => item.url), ['https://www.bbc.co.uk/news/rover', 'https://www.teslarati.com/rover']);
  });
  // When the reply lists no sources, a real page cannot be told from a made-up
  // one, so only pages on the vetted list are kept, as before.
  await withSearchReply(searchReply([article('https://www.bbc.co.uk/news/a'), article('https://www.teslarati.com/b', 'Teslarati')]), async () => {
    const found = await searchWeb('test-key', 'NASA Mars news', 'en', options);
    assert.deepEqual(found.map(item => item.url), ['https://www.bbc.co.uk/news/a']);
  });
});

test('a prose answer from the search makes no finding', async () => {
  const prose = 'Tesla showed the Cybercab in Texas. The company said the robotaxi has no steering wheel and is meant to enter limited service next year.';
  assert.deepEqual(articlesFromSearchText(prose), []);
  assert.deepEqual(claimsFromQuotes(articlesFromSearchText(prose)), []);
  const proseReply = { output: [{ type: 'message', content: [{ type: 'output_text', text: prose }] }] };
  await withSearchReply(proseReply, async () => {
    assert.deepEqual(await searchWeb('test-key', 'What is the Cybercab?', 'en', { listed: TRUSTED }), []);
  });
});

test('the disclosure names the outlets the spoken lines used, not the whole shelf', async () => {
  const routes = {
    [spaceFeed('SpaceNews')]: rssOf([
      ['Starship flies', 'https://spacenews.com/starship-flight', 'SpaceX said the Starship vehicle completed its flight test and the booster returned to the tower.'],
      ['Starship pad', 'https://spacenews.com/starship-pad', 'SpaceX said the Starship launch pad needs repairs after the flight test this week.'],
    ]),
    // A shelf outlet's story that links to a tracker host, not to the outlet's
    // own site. The door turns it away.
    [spaceFeed('Ars Technica Space')]: rssOf([
      ['SpaceX via a tracker', 'https://feeds.tracker.example/~r/ars/spacex', 'SpaceX said a tracker link should never reach the listener as a source.'],
    ]),
    [spaceFeed('NASA')]: rssOf([
      ['NASA and SpaceX', 'https://www.nasa.gov/news-release/spacex-crew', 'NASA said SpaceX will fly the next crew rotation to the space station.'],
    ]),
    'https://news.google.com/': googleNews.replace(/NASA's Mars rover finds a layered rock in Jezero crater/g, 'SpaceX Starship flight test ends with the booster back on the tower'),
  };
  const { job, seen } = await episodeWith({
    question: 'What is happening with SpaceX?',
    routes,
    // Some Blog is on no list, and the source judge blocks it.
    judge: { 'someblog.example': 'block' },
    writer: user => {
      const fromSpaceNews = user.claims.find(claim => claim.source === 'SpaceNews');
      return [
        { kind: 'greeting', text: 'Hi Ada.', claim_ids: [] },
        { kind: 'finding', text: 'SpaceX says Starship finished its flight test.', claim_ids: [fromSpaceNews.id] },
      ];
    },
  });
  const sources = seen.writer.user.claims.map(claim => claim.source);
  assert.ok(sources.includes('NASA') && sources.includes('BBC'), sources.join(', '));
  assert.equal(sources.some(source => /Ars|Some Blog/.test(source)), false, 'a tracker link and a blocked outlet never reach the writer');
  assert.equal(job.result.disclosure, 'Facts in this briefing come only from these trusted outlets: SpaceNews.');
  assert.deepEqual(job.result.script_checks.sources_checked, ['SpaceNews']);
  assert.ok(job.result.script_checks.untrusted_dropped >= 1);
});

test('when no trusted outlet has anything, the listener is told so plainly', async () => {
  const untrusted = rssOf([['Cybercab', 'https://evil.example/cybercab', 'Tesla showed the Cybercab, a robotaxi with no steering wheel, in Texas.']]);
  const search = searchReply([article('https://evil.example/cybercab', 'Evil')], ['https://evil.example/cybercab']);
  const { job, seen } = await episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': untrusted },
    search,
    // evil.example is on no list, and the source judge blocks it.
    judge: { 'evil.example': 'block' },
    writer: () => { throw new Error('the writer must not be called without trusted findings'); },
  });
  assert.equal(seen.writer, null);
  assert.ok(seen.search, 'the web search ran');
  assert.equal(seen.judge.length, 1, 'one judge call for the feed item and the web result together');
  assert.equal(job.result.transcript.length, 1);
  assert.match(job.result.transcript[0].text, /outlets I trust, and none of them had anything on it/);
  assert.equal(/evil|open web/i.test(job.result.transcript[0].text), false);
  assert.equal(job.result.disclosure, 'No trusted outlet had anything on this question, so no fact was reported.');
  assert.deepEqual(job.result.script_checks.sources_checked, []);
});

test("'NASA Mars news' counts the findings about NASA and Mars", () => {
  const anchors = topicAnchors('NASA Mars news');
  assert.ok(anchors.includes('nasa') && anchors.includes('mars'), anchors.join(', '));
  assert.equal(anchors.includes('news'), false);
  const rover = { statement: "Nasa's Mars rover found a layered rock in Jezero crater, the agency said." };
  // Before, both words were too short to count: 0 findings, so a paid web search with a 20 second budget, every time.
  assert.equal(findingsAbout('NASA Mars news', [rover, rover, rover, rover]), 4);
  assert.equal(shouldSearch('NASA Mars news', [rover, rover, rover, rover]), false);
  assert.equal(knowsTopic('NASA Mars news', 'Follows: NASA, space.'), true);
});

test('short names count, but stopwords and look-alikes do not', () => {
  const anchors = topicAnchors('What is new with the ECB, AI and the EU in Iran?');
  for (const word of ['ecb', 'ai', 'eu', 'iran']) assert.ok(anchors.includes(word), word);
  for (const word of ['what', 'is', 'new', 'with', 'the', 'and', 'in']) assert.equal(anchors.includes(word), false, word);
  assert.deepEqual(topicAnchors('What Is The News'), []);
  assert.deepEqual(topicAnchors('Was gibt es Neues bei der EZB?').filter(word => word.length < 5), ['EZB'.toLowerCase()]);
  // A short anchor is a word of its own: "ai" is not in "said" or "rain", "eu" is not in "Europe".
  assert.equal(findingsAbout('AI news', [{ statement: 'The minister said the rain will stop by Friday afternoon.' }]), 0);
  assert.equal(findingsAbout('EU news', [{ statement: 'Europe faces a neutral outlook, Reuters reported on Friday.' }]), 0);
  assert.equal(findingsAbout('AI news', [{ statement: "OpenAI's rivals say AI chips are scarce this quarter." }]), 1);
  // "US" and "IT" are names only in capitals, so the pronouns do not count.
  assert.deepEqual(topicAnchors('IT jobs in the US').filter(word => word.length < 5), ['IT', 'US']);
  assert.equal(mentions('They told us it was over.', 'US'), false);
  assert.equal(mentions('The US economy grew in the third quarter.', 'US'), true);
  // Long words still match inside longer ones, as before.
  assert.equal(mentions('Two rockets launched from Florida.', 'rocket'), true);
});

test('a quote becomes a finding only with an http(s) link', () => {
  const quote = 'The rover found a layered rock in Jezero crater, the agency said on Wednesday.';
  const claims = claimsFromQuotes([
    { url: 'javascript:alert(1)', publisher: 'BBC', quotes: [quote] },
    { url: '', publisher: 'Web', quotes: [quote] },
    { publisher: 'BBC', quotes: [quote] },
    { url: 'https://www.bbc.co.uk/news/rover', publisher: '', quotes: [quote] },
  ]);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].source_url, 'https://www.bbc.co.uk/news/rover');
  // With no outlet name, the site's own name is used instead of "Web".
  assert.equal(claims[0].publication, 'bbc.co.uk');
});
