// Rework R3: reading the article behind a finding. Every page here is a canned
// reply: fetch is replaced by a small function, and no host name is looked up
// (lookup is a fake, or null). Nothing reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ARTICLE_CHARS, ARTICLES_BUDGET_MS, PAGE_BUDGET_MS, extractArticle, googleNewsTarget, keyParagraphs, privateAddress, readArticles, resolveGoogleNews, safeFetchAddress } from '../server/pipeline/article.js';
import { reviewBriefingLine } from '../checker/briefing-gate.js';
import { admitFindings } from '../checker/trust.js';
import { episodeWith, googleNewsLink, googleNewsOf } from './support/episode.js';

const html = (body, type = 'text/html; charset=utf-8') => new Response(body, { status: 200, headers: { 'content-type': type } });
const redirect = location => new Response(null, { status: 302, headers: { location } });

// A fake web: address → a function that makes the reply. Records every request.
function web(pages) {
  const asked = [];
  const fetchImpl = async (url, options = {}) => {
    asked.push({ url, options });
    const page = pages[url];
    return page ? page(options) : new Response('not found', { status: 404 });
  };
  return { fetchImpl, asked, urls: () => asked.map(request => request.url) };
}

const STORY = `<!doctype html><html><head><title>Cybercab</title>
<meta property="og:description" content="Tesla showed the Cybercab.">
<script>var tracking = "<p>This is a script, not a paragraph about the Cybercab at all.</p>";</script>
</head><body>
<nav><p>Home · News · Sport · Weather · and the other sections of this site</p></nav>
<article>
<h1>Tesla shows the Cybercab</h1>
<p>Tesla showed its Cybercab robotaxi to reporters in Austin on Wednesday, two years after it first presented the car.</p>
<p>Sign up for our newsletter to get the latest Tesla news.</p>
<p>The company said the two-seat car has no steering wheel and no pedals, and that production at Giga Texas will start in April 2027.</p>
<p>Analysts expect a price below $30,000, the company said, while competitors &amp; regulators watch closely.</p>
<figure><p>A photo caption that should never count as the text of the story.</p></figure>
</article>
<footer><p>© 2026 Example Media. All rights reserved. Terms of use and privacy.</p></footer>
</body></html>`;

const finding = (id, source_url, extra = {}) => ({
  claim_id: id,
  statement: 'Tesla shows the Cybercab robotaxi to reporters in Austin',
  status: 'verified',
  source_url,
  publication: 'Teslarati',
  source_kind: 'article',
  language: 'en',
  headline_only: true,
  ...extra,
});

test('an article page gives the finding its key paragraphs, and the gate counts them as that finding', async () => {
  const { fetchImpl, asked } = web({ 'https://www.teslarati.com/cybercab': () => html(STORY) });
  const claim = finding('c1', 'https://www.teslarati.com/cybercab');
  const { claims, stats } = await readArticles([claim], { question: 'What is the Cybercab?', fetchImpl, lookup: null });
  const [read] = claims;
  assert.equal(read.article_text, [
    'Tesla showed its Cybercab robotaxi to reporters in Austin on Wednesday, two years after it first presented the car.',
    'The company said the two-seat car has no steering wheel and no pedals, and that production at Giga Texas will start in April 2027.',
    'Analysts expect a price below $30,000, the company said, while competitors & regulators watch closely.',
  ].join('\n\n'));
  assert.equal(read.article_url, 'https://www.teslarati.com/cybercab');
  assert.equal(read.headline_only, false, 'the writer may now say what the article says');
  assert.deepEqual({ ...stats, ms: 0 }, { asked: 1, read: 1, resolved: 0, failed: 0, ms: 0 });
  assert.equal(asked[0].options.redirect, 'manual', 'redirects are followed by hand, so each one is checked');
  assert.ok(asked[0].options.signal instanceof AbortSignal, 'the request can be cancelled');
  // The gate: a number or month from the article is in the finding now. Without
  // the article it is not, and a number from another finding's article never is.
  const line = { kind: 'finding', text: 'Teslarati says production at Giga Texas starts in April 2027.', claim_ids: ['c1'] };
  assert.equal(reviewBriefingLine(line, { claimsById: { c1: read } }).ok, true);
  assert.equal(reviewBriefingLine(line, { claimsById: { c1: claim } }).ok, false);
  const other = { ...claim, claim_id: 'c2' };
  assert.equal(reviewBriefingLine({ ...line, claim_ids: ['c2'] }, { claimsById: { c1: read, c2: other } }).ok, false);
});

test('the article body a page declares is used first, and a long body is split without breaking a number', () => {
  const sentences = Array.from({ length: 9 }, (_, i) => `Sentence ${i + 1} of the body says producer prices in Norland rose 0.4% in October.`);
  const page = `<html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [{ '@type': 'WebPage', name: 'Norland' }, { '@type': 'NewsArticle', articleBody: sentences.join(' ') }],
  })}</script></head><body><p>A paragraph outside the article body, which is longer than forty characters.</p></body></html>`;
  const paragraphs = extractArticle(page);
  assert.equal(paragraphs.length, 3);
  assert.equal(paragraphs[0], sentences.slice(0, 3).join(' '));
  assert.ok(paragraphs.every(text => /rose 0\.4% in October\.$/.test(text)));
  // Without an article body or paragraphs, the page's description is all there is.
  assert.deepEqual(extractArticle('<html><head><meta name="description" content="Tesla showed the Cybercab robotaxi in Austin on Wednesday."></head><body><div>x</div></body></html>'), ['Tesla showed the Cybercab robotaxi in Austin on Wednesday.']);
  assert.deepEqual(extractArticle(''), []);
});

test('a page in another character set is read in it', async () => {
  const latin = Buffer.from('<html><head><meta charset="iso-8859-1"></head><body><article><p>Die Fahrgastzahlen in München stiegen im Oktober um 2,7 Prozent, teilte die Stadt am Donnerstag mit.</p><p>Die Verkehrsbetriebe rechnen für das kommende Jahr mit weiter steigenden Zahlen in der ganzen Region.</p></article></body></html>', 'latin1');
  const { fetchImpl } = web({ 'https://www.sueddeutsche.de/muenchen/1': () => new Response(latin, { status: 200, headers: { 'content-type': 'text/html' } }) });
  const { claims } = await readArticles([finding('de', 'https://www.sueddeutsche.de/muenchen/1', { language: 'de' })], { fetchImpl, lookup: null });
  assert.match(claims[0].article_text, /in München stiegen im Oktober um 2,7 Prozent/);
});

test('a slow page is cancelled and its finding keeps the blurb, while the others are read', async () => {
  let cancelled = false;
  const { fetchImpl } = web({
    'https://slow.example/story': options => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => { cancelled = true; reject(options.signal.reason); });
    }),
    'https://www.teslarati.com/cybercab': () => html(STORY),
  });
  const slow = finding('slow', 'https://slow.example/story', { publication: 'Slow' });
  const started = Date.now();
  const { claims, stats } = await readArticles([slow, finding('fast', 'https://www.teslarati.com/cybercab')], { fetchImpl, lookup: null, pageMs: 30 });
  assert.ok(Date.now() - started < 1000);
  assert.ok(cancelled, 'the request itself was aborted, not only the waiting');
  assert.equal(claims[0], slow, 'unchanged: the writer gets the blurb');
  assert.ok(claims[1].article_text);
  assert.deepEqual([stats.asked, stats.read, stats.failed], [2, 1, 1]);
  // One overall budget for all pages, even when a fake never listens to the signal.
  const hanging = web({ 'https://slow.example/story': () => new Promise(() => {}) });
  const begun = Date.now();
  const late = await readArticles([slow], { fetchImpl: hanging.fetchImpl, lookup: null, budgetMs: 40, pageMs: 5000 });
  assert.ok(Date.now() - begun < 1000);
  assert.equal(late.claims[0], slow);
  assert.deepEqual([PAGE_BUDGET_MS, ARTICLES_BUDGET_MS], [2500, 4000]);
});

test('Google News links are resolved to the real article where that is cheap', async () => {
  const article = 'https://www.nytimes.com/2026/12/03/business/tesla-cybercab.html';
  // An old-style link carries the address itself: nothing is fetched to find it.
  assert.equal(googleNewsTarget(googleNewsLink(article)), article);
  const long = `https://www.nytimes.com/2026/12/03/business/${'x'.repeat(150)}.html`;
  assert.equal(googleNewsTarget(googleNewsLink(long)), long);
  assert.equal(googleNewsTarget('https://news.google.com/rss/articles/CBMiAU_yqLOtoken?oc=5'), '');
  // A newer link: Google's redirect is read once, or the address in its page.
  const token = 'https://news.google.com/rss/articles/CBMiAU_yqLOtoken?oc=5';
  const viaRedirect = web({ [token]: () => redirect(article) });
  assert.equal(await resolveGoogleNews(token, { publisher: 'https://www.nytimes.com', fetchImpl: viaRedirect.fetchImpl }), article);
  assert.equal(viaRedirect.asked[0].options.redirect, 'manual');
  const viaPage = web({ [token]: () => html(`<html><body><c-wiz data-n-au="${article}"></c-wiz></body></html>`) });
  assert.equal(await resolveGoogleNews(token, { publisher: 'https://www.nytimes.com', fetchImpl: viaPage.fetchImpl }), article);
  // A target on another site than the outlet the feed named is refused.
  const elsewhere = web({ [token]: () => redirect('https://evil.example/fake-nyt-story') });
  assert.equal(await resolveGoogleNews(token, { publisher: 'https://www.nytimes.com', fetchImpl: elsewhere.fetchImpl }), '');
  assert.equal(googleNewsTarget(googleNewsLink('https://evil.example/x')), 'https://evil.example/x');
  assert.equal(await resolveGoogleNews(googleNewsLink('https://evil.example/x'), { publisher: 'https://www.nytimes.com' }), '');

  // In readArticles: the finding links to the article now, and its page is read.
  const pages = web({ [article]: () => html(STORY) });
  const item = finding('gn', googleNewsLink(article), { publication: 'The New York Times', publisher_url: 'https://www.nytimes.com' });
  const { claims, stats } = await readArticles([item], { fetchImpl: pages.fetchImpl, lookup: null });
  assert.equal(claims[0].source_url, article);
  assert.equal(claims[0].google_news_url, item.source_url);
  assert.match(claims[0].article_text, /April 2027/);
  assert.deepEqual(pages.urls(), [article], 'Google was never asked');
  assert.deepEqual([stats.resolved, stats.read], [1, 1]);
});

test('a resolved Google News link passes the door again, so a reader blog on a listed site is caught', async () => {
  const blog = 'https://blogs.timesofisrael.com/why-the-talks-will-fail/';
  const item = finding('blog', googleNewsLink(blog), { publication: 'The Times of Israel', publisher_url: 'https://www.timesofisrael.com' });
  const lists = { listed: ['timesofisrael.com'], excluded: ['blogs.timesofisrael.com'], blocked: [] };
  // Before: the Google link hides where the page is, so the door lets it in.
  assert.equal(admitFindings([item], lists).length, 1);
  const { claims } = await readArticles([item], { fetchImpl: web({}).fetchImpl, lookup: null });
  assert.equal(claims[0].source_url, blog);
  const dropped = [];
  assert.equal(admitFindings(claims, lists, { onDrop: (claim, reason) => dropped.push(reason) }).length, 0);
  assert.match(dropped[0], /blogs\.timesofisrael\.com is a forum, reader blog or press-release part/);
});

test('the key paragraphs keep the lead, prefer what was asked, and stay under the cap', () => {
  const lead = 'Tesla showed its Cybercab robotaxi to reporters in Austin on Wednesday, two years after it first presented the car.';
  const filler = i => `Paragraph ${i} is about the weather in Texas, the traffic on the highway, and the food trucks outside the factory gates that day.`;
  const battery = 'The battery gives the Cybercab a range of about 300 miles, and it charges without a cable, the company said.';
  const paragraphs = [lead, ...Array.from({ length: 12 }, (_, i) => filler(i + 1)), battery];
  const text = keyParagraphs(paragraphs, { question: 'How far can the Cybercab go on one battery charge?', headline: 'Tesla shows the Cybercab' });
  assert.ok(text.length <= ARTICLE_CHARS, `${text.length} characters`);
  assert.equal(ARTICLE_CHARS, 1200);
  const kept = text.split('\n\n');
  assert.equal(kept[0], lead);
  assert.equal(kept.at(-1), battery, 'the paragraph about the battery is kept, in page order');
  assert.ok(kept.length < paragraphs.length);
  // A lead longer than the cap is cut at the end of a sentence.
  const long = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1} of a very long lead says the rate rose 2.5% this year.`).join(' ');
  const cut = keyParagraphs([long], { cap: 300 });
  assert.ok(cut.length <= 300);
  assert.match(cut, /rose 2\.5% this year\.$/);
});

test('the server never fetches a private or local address, not even through a redirect', async () => {
  for (const url of [
    'http://localhost/x', 'http://127.0.0.1/x', 'http://10.0.0.5/x', 'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/x', 'http://2130706433/x', 'http://intranet/x', 'http://printer.local/x', 'http://db.internal/x',
    'https://www.bbc.co.uk:8443/x', 'ftp://www.bbc.co.uk/x', 'https://user:secret@www.bbc.co.uk/x', 'javascript:alert(1)',
  ]) {
    assert.equal(safeFetchAddress(url), null, url);
  }
  assert.equal(safeFetchAddress('https://www.bbc.co.uk/news/1').hostname, 'www.bbc.co.uk');
  for (const address of ['10.1.2.3', '172.20.0.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'not an address']) {
    assert.equal(privateAddress(address), true, address);
  }
  for (const address of ['93.184.216.34', '151.101.0.81', '2606:4700::1111']) assert.equal(privateAddress(address), false, address);
  // A redirect to the cloud metadata address is never followed.
  const trap = web({ 'https://www.teslarati.com/cybercab': () => redirect('http://169.254.169.254/latest/meta-data/') });
  const { claims } = await readArticles([finding('trap', 'https://www.teslarati.com/cybercab')], { fetchImpl: trap.fetchImpl, lookup: null });
  assert.equal(claims[0].article_text, undefined);
  assert.deepEqual(trap.urls(), ['https://www.teslarati.com/cybercab']);
  // A public name that points at a private address is refused before any request.
  const rebind = web({ 'https://rebind.example/story': () => html(STORY) });
  const lookup = async host => [{ address: host === 'rebind.example' ? '127.0.0.1' : '93.184.216.34', family: 4 }];
  await readArticles([finding('rebind', 'https://rebind.example/story')], { fetchImpl: rebind.fetchImpl, lookup });
  assert.deepEqual(rebind.urls(), []);
  // A redirect to another site is not taken for the outlet's article.
  const away = web({
    'https://www.teslarati.com/cybercab': () => redirect('https://other.example/story'),
    'https://other.example/story': () => html(STORY),
  });
  const moved = await readArticles([finding('away', 'https://www.teslarati.com/cybercab')], { fetchImpl: away.fetchImpl, lookup: null });
  assert.equal(moved.claims[0].article_text, undefined);
});

test('a feed, a PDF, a missing page or a long finding is not read as an article', async () => {
  const { fetchImpl, urls } = web({
    'https://www.teslarati.com/feed': () => html('<?xml version="1.0"?><rss><channel><item><title>x</title></item></channel></rss>', 'text/xml'),
    'https://www.teslarati.com/report.pdf': () => new Response('%PDF-1.7', { status: 200, headers: { 'content-type': 'application/pdf' } }),
  });
  const long = finding('long', 'https://www.teslarati.com/long', { headline_only: false, statement: 'x'.repeat(700) });
  const post = finding('post', 'https://x.com/tesla/status/1', { source_kind: 'social' });
  const { claims, stats } = await readArticles([
    finding('feed', 'https://www.teslarati.com/feed'),
    finding('pdf', 'https://www.teslarati.com/report.pdf'),
    finding('gone', 'https://www.teslarati.com/gone'),
    long,
    post,
  ], { fetchImpl, lookup: null });
  assert.ok(claims.every(claim => !claim.article_text));
  assert.deepEqual([stats.asked, stats.read], [3, 0]);
  assert.equal(urls().includes('https://www.teslarati.com/long'), false, 'a long finding already has its text');
  assert.equal(urls().includes('https://x.com/tesla/status/1'), false, 'a post is not an article');
});

test('in an episode the pages are read alongside the judge, and a line may use what the article says', async () => {
  const article = 'https://www.nytimes.com/2026/12/03/business/tesla-cybercab.html';
  const news = googleNewsOf([
    ['Tesla shows the Cybercab robotaxi to reporters in Austin', 'The New York Times', 'https://www.nytimes.com', 'Thu, 03 Dec 2026 08:00:00 GMT', googleNewsLink(article)],
    ['Tesla Cybercab production line spotted at Giga Texas', 'Teslarati', 'https://www.teslarati.com', 'Thu, 03 Dec 2026 09:00:00 GMT'],
  ]);
  const { job, seen } = await episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': news, [article]: STORY },
    judge: { 'teslarati.com': 'ok' },
    writer: user => [{ kind: 'finding', text: 'The New York Times says production at Giga Texas starts in April 2027.', claim_ids: [user.claims.find(claim => claim.source === 'The New York Times').id] }],
  });
  const nyt = seen.writer.user.claims.find(claim => claim.source === 'The New York Times');
  assert.match(nyt.article, /production at Giga Texas will start in April 2027/);
  assert.equal(nyt.headline_only, false);
  assert.match(seen.writer.system, /key paragraphs of the article itself/);
  // The judge and the article reader both ran.
  assert.equal(seen.judge.length, 1);
  assert.ok(seen.fetched.includes(article));
  // The number and the month come from the article, so the line is spoken, and it links to the article itself.
  assert.deepEqual(job.result.transcript.map(line => line.text), ['The New York Times says production at Giga Texas starts in April 2027.']);
  assert.equal(job.result.transcript[0].sources[0].url, article);
  const { articles, timings } = job.result.script_checks;
  assert.equal(articles.read, 1);
  assert.equal(articles.resolved, 1);
  assert.ok(Number.isFinite(timings.article_download_ms) && Number.isFinite(timings.judge_ms));
});
