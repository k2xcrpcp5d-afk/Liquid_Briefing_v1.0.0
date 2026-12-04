// Canned checks for the topic scout, the trust list, social posts, and background fill.
// No network and no paid API calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSegment } from '../checker/gate.js';
import { validateClaims } from '../checker/validate.js';
import { parseFeed } from '../server/pipeline/rss.js';
import { assignRoles, linesFromClaims, scriptText, secondsOf, trimToMax, wordCount } from '../server/pipeline/fill.js';
import { acceptProposed, loadTopicShelves, loadTrustedDomains, matchTopicShelf } from '../server/pipeline/scout.js';
import { fetchOfficialPosts, socialEnabled, socialLineAttributes } from '../server/pipeline/social.js';
import { createApp } from '../server/app.js';

const sentence = word => `SpaceX described the ${word} step of the launch campaign and the report explains what the team changed on the vehicle during that step of the campaign and why the change matters for the next flight of the vehicle from the coast after the review of the change before the next attempt.`;
const WORDS = ['alpha', 'bravo', 'cedar', 'delta', 'ember', 'flint', 'grove', 'haven'];

test('a SpaceX question matches the space shelf and not the country news', () => {
  const shelves = loadTopicShelves();
  const match = matchTopicShelf('What is happening with SpaceX?', shelves);
  assert.equal(match.shelf.id, 'space');
  assert.ok(match.shelf.outlets.some(outlet => outlet.name === 'SpaceNews'));
  assert.equal(match.shelf.outlets.length <= 5, true);
  assert.equal(matchTopicShelf('What is new in Hamburg?', shelves).shelf, null);
});

test('a domain the model proposes is rejected when it is not on the trust list', async () => {
  const probed = [];
  const { accepted, rejected } = await acceptProposed([
    { name: 'Evil', homepage: 'https://evil.example', feeds: ['https://evil.example/rss'], domains: ['evil.example'] },
    { name: 'SpaceNews', homepage: 'https://spacenews.com', feeds: ['https://spacenews.com/feed/'], domains: ['spacenews.com'] },
    { name: 'Quiet', homepage: 'https://arstechnica.com', feeds: ['https://arstechnica.com/feed/'], domains: ['arstechnica.com'] },
  ], {
    trusted: loadTrustedDomains(),
    probe: async url => { probed.push(url); return url.includes('spacenews'); },
  });
  assert.deepEqual(accepted.map(outlet => outlet.name), ['SpaceNews']);
  assert.equal(probed.includes('https://evil.example/rss'), false);
  assert.equal(rejected.some(item => item.name === 'Evil' && /trust list/.test(item.reason)), true);
  assert.equal(rejected.some(item => item.name === 'Quiet'), true);
});

test('an Atom entry is readable', () => {
  const xml = `<?xml version="1.0"?><feed><entry>
    <title>Hello there from the feed</title>
    <link rel="alternate" href="https://www.theverge.com/story"/>
    <summary>This summary is long enough to be kept by the parser for the test case.</summary>
  </entry></feed>`;
  const items = parseFeed(xml, 'The Verge');
  assert.equal(items.length, 1);
  assert.equal(items[0].permalink, 'https://www.theverge.com/story');
});

test('a social post stated as fact is rejected', () => {
  const post = 'SpaceX says the vehicle landed on the pad after the flight test was complete.';
  const article = {
    article_id: 'post1',
    permalink: 'https://x.com/SpaceX/status/1',
    publication: 'SpaceX',
    account: 'SpaceX',
    source_kind: 'social',
    language: 'en',
    text_content: post,
  };
  const bare = validateClaims(article, [{ statement: 'The vehicle landed on the pad after the flight test was complete.', evidence_quote: post }]);
  assert.equal(bare[0].status, 'rejected');
  assert.ok(bare[0].errors.includes('social_claim_not_attributed'));
  const owned = validateClaims(article, [{ statement: post, evidence_quote: post }]);
  assert.equal(owned[0].status, 'verified');

  const claim = { claim_id: 'c1', status: 'verified', source_kind: 'social', account: 'Elon Musk', publication: 'Elon Musk', statement: 'Elon Musk posted that the flight test ended.' };
  const dropped = reviewSegment({ kind: 'story', text: 'The flight test ended.', claim_ids: ['c1'] }, { c1: claim });
  assert.equal(dropped.ok, false);
  assert.ok(dropped.reasons.includes('social post stated as fact'));
  const kept = reviewSegment({ kind: 'story', text: 'Elon Musk posted that the flight test ended.', claim_ids: ['c1'] }, { c1: claim });
  assert.equal(kept.ok, true);
  assert.equal(socialLineAttributes('SpaceX says the vehicle landed.', 'SpaceX'), true);
});

test('social accounts are not called unless the flag is on', async () => {
  const previous = { social: process.env.SOCIAL_SOURCES, token: process.env.X_BEARER_TOKEN };
  try {
    delete process.env.SOCIAL_SOURCES;
    delete process.env.X_BEARER_TOKEN;
    assert.equal(socialEnabled(), false);
    const posts = await fetchOfficialPosts('SpaceX', async () => { throw new Error('X was called while social sources are off'); });
    assert.deepEqual(posts, []);
    process.env.SOCIAL_SOURCES = 'true';
    process.env.X_BEARER_TOKEN = 'test-token';
    assert.equal(socialEnabled(), true);
  } finally {
    if (previous.social == null) delete process.env.SOCIAL_SOURCES; else process.env.SOCIAL_SOURCES = previous.social;
    if (previous.token == null) delete process.env.X_BEARER_TOKEN; else process.env.X_BEARER_TOKEN = previous.token;
  }
});

test('background lines fill the requested length and a made-up line is dropped', () => {
  const claims = WORDS.map((word, index) => ({
    claim_id: `c${index}`,
    status: 'verified',
    statement: sentence(word),
    source_url: `https://spacenews.com/${word}`,
    publication: 'SpaceNews',
    source_kind: 'article',
  }));
  const lines = trimToMax(linesFromClaims(assignRoles(claims, 'What is happening with SpaceX?'), 'Ada'), 200);
  const seconds = secondsOf(scriptText(lines));
  assert.ok(seconds >= 170 && seconds <= 200, seconds);
  const factual = lines.filter(line => line.kind === 'story' || line.kind === 'background');
  assert.ok(factual.every(line => line.sources.length === 1 && line.claim_ids.length === 1));
  assert.ok(factual.some(line => line.kind === 'background' && line.text.startsWith('For context, ')));
  const byId = Object.fromEntries(claims.map(claim => [claim.claim_id, claim]));
  const gated = factual.map(line => reviewSegment(line, byId));
  assert.ok(gated.every(verdict => verdict.ok));
  const fake = reviewSegment({ kind: 'story', text: 'The chancellor resigned yesterday and bought a secret island.', claim_ids: [] }, byId);
  assert.equal(fake.ok, false);
  assert.equal(wordCount(sentence('alpha')) > 40, true);
});

// This test used to expect 20 copies of one unsourced sentence to fill the
// three minutes. B3 closed that: a sentence is said once, so the episode is
// short and says so, as docs/SOURCES.md promises. It does not invent the rest.
test('an empty country shelf opens the space shelf, and 20 copies of one sentence do not fill the time', async () => {
  const previous = {
    fetch: global.fetch,
    openai: process.env.OPENAI_API_KEY,
    eleven: process.env.ELEVENLABS_API_KEY,
    instant: process.env.SAMPLE_INSTANT,
    social: process.env.SOCIAL_SOURCES,
    open: process.env.OPEN_WEB_FALLBACK,
  };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  delete process.env.SAMPLE_INSTANT;
  delete process.env.SOCIAL_SOURCES;
  delete process.env.OPEN_WEB_FALLBACK;
  const spaceFeed = loadTopicShelves().find(shelf => shelf.id === 'space').outlets[0].feeds[0];
  const items = WORDS.map(word => `<item><title>SpaceX update</title><link>https://spacenews.com/${word}</link><description>${sentence(word)}</description></item>`).join('');
  const spaceRss = `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
  const emptyRss = '<?xml version="1.0"?><rss><channel></channel></rss>';
  const spoken = [];
  global.fetch = async (url, options) => {
    const address = String(url);
    if (address.startsWith('http://127.0.0.1') || address.startsWith('http://localhost')) return previous.fetch(url, options);
    if (address.includes('elevenlabs.io')) {
      spoken.push(JSON.parse(options.body).text);
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]).buffer };
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body);
      const system = body.messages ? body.messages[0].content : '';
      if (system.includes('Classify a news question')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ country: 'GB', region: '', topic: 'general' }) } }] }) };
      }
      if (system.includes('Choose a topic shelf')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ shelf_id: '', outlets: [{ name: 'Evil', homepage: 'https://evil.example', feeds: ['https://evil.example/rss'], domains: ['evil.example'] }] }) } }] }) };
      }
      if (system.includes('spoken news briefing')) {
        const user = JSON.parse(body.messages[1].content);
        const bit = 'SpaceX builds orbital rockets, and a booster is the opening stage that lifts the vehicle and then flies back.';
        const segments = Array.from({ length: 20 }, () => ({ kind: 'explanation', text: bit, claim_ids: [] }));
        segments.push({ kind: 'story', text: 'The chancellor resigned yesterday and bought a secret island.', claim_ids: [] });
        segments.push({ kind: 'finding', text: user.claims[0].statement, claim_ids: [user.claims[0].id] });
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ segments }) } }] }) };
      }
      if (system.includes('extract checkable')) {
        const article = body.messages[1].content.split('\n\n').slice(1).join('\n\n');
        const quote = article.replace(/^[^.]+\.\s*/, '');
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ claims: [{ statement: quote, evidence_quote: quote, claim_type: 'other_fact' }] }) } }] }) };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
    }
    if (address.includes('evil.example')) throw new Error('fetched a domain that is not on the trust list');
    if (address === spaceFeed) return { ok: true, text: async () => spaceRss };
    return { ok: true, text: async () => emptyRss };
  };
  const app = await createApp({ frontend: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const created = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is happening with SpaceX?', profile: { profile: { display_name: 'Ada', language: 'en' }, today: { language: 'en', length: 'short' } } }),
    });
    const { job_id } = await created.json();
    let done;
    for (let i = 0; i < 40; i++) {
      done = await (await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/${job_id}`)).json();
      if (done.status === 'done' || done.status === 'error') break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(done.status, 'done', done.error);
    assert.equal(done.result.script_checks.scout.shelf, 'space');
    assert.equal(done.result.script_checks.scout.decided_by, 'curated-shelf');
    assert.ok(done.result.script_checks.sources_checked.includes('SpaceNews'));
    const estimated = done.result.script_checks.estimated_seconds;
    assert.ok(estimated < 170, estimated);
    assert.match(done.result.script_checks.short_note, /not invented/);
    const factual = done.result.transcript.filter(line => line.kind === 'finding' || line.kind === 'explanation');
    assert.ok(factual.length >= 2);
    assert.ok(factual.filter(line => line.kind === 'finding').every(line => line.sources && line.sources.length > 0));
    // The background sentence is said once, not twenty times.
    assert.equal(factual.filter(line => line.kind === 'explanation' && line.sources.length === 0).length, 1);
    const said = done.result.transcript.map(line => line.text).join(' ');
    assert.equal(/secret island/.test(said), false);
    assert.equal(spoken.some(part => /secret island/.test(part)), false);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
    if (previous.instant == null) delete process.env.SAMPLE_INSTANT; else process.env.SAMPLE_INSTANT = previous.instant;
    if (previous.social == null) delete process.env.SOCIAL_SOURCES; else process.env.SOCIAL_SOURCES = previous.social;
    if (previous.open == null) delete process.env.OPEN_WEB_FALLBACK; else process.env.OPEN_WEB_FALLBACK = previous.open;
  }
});
