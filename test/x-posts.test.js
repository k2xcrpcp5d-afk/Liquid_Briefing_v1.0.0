// Rework R4: posts on X again. Accounts in the outlets' x_handles are listed;
// any other account goes to the AI source judge. A post is still never a
// checked fact: the gate keeps a line about it only when it says whose post it
// is. The X API is faked here: nothing reaches the network or costs money.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_POSTS, SOCIAL_BUDGET_MS, accountsFor, fetchOfficialPosts } from '../server/pipeline/social.js';
import { listedHandles, loadOutlets } from '../server/pipeline/outlets.js';
import { episodeWith, googleNewsOf } from './support/episode.js';

const ON = { SOCIAL_SOURCES: 'true', X_BEARER_TOKEN: 'test-token' };

const xReply = (tweets, users) => ({
  data: tweets.map(([id, author_id, text, created_at = '2026-12-03T10:00:00.000Z']) => ({ id, author_id, text, created_at, lang: 'en' })),
  includes: { users: users.map(([id, username, name]) => ({ id, username, name })) },
});

test('the X handles on the outlet list are listed sources', () => {
  const handles = listedHandles();
  for (const handle of ['x.com/spacex', 'x.com/nasa', 'x.com/esa', 'x.com/reuters']) assert.ok(handles.includes(handle), handle);
  assert.ok(handles.every(handle => /^x\.com\/[a-z0-9_]{1,15}$/.test(handle)));
  const all = new Set(loadOutlets().flatMap(outlet => outlet.x_handles || []).map(handle => handle.toLowerCase()));
  assert.equal(handles.length, all.size);
});

test('the accounts read are the official ones the question names, listed ones first, at most four', () => {
  assert.deepEqual(accountsFor('What is NASA planning for Artemis?'), [{ handle: 'NASA', name: 'NASA', listed: true }]);
  // Starship calls for SpaceX, which is on the list, and Musk, who is not.
  assert.deepEqual(accountsFor('What did Elon Musk say about Starship?'), [
    { handle: 'SpaceX', name: 'SpaceX', listed: true },
    { handle: 'elonmusk', name: 'Elon Musk', listed: false },
  ]);
  assert.deepEqual(accountsFor('Will the ECB cut rates in March?').map(account => account.handle), ['ecb']);
  assert.deepEqual(accountsFor('Was sagt die Bundesbank zur Inflation?').map(account => account.handle), ['bundesbank']);
  // A news outlet's posts are its headlines, which its feed already gives. Common words pick nothing.
  assert.deepEqual(accountsFor('What does the BBC say about the election?'), []);
  assert.deepEqual(accountsFor('What time is the launch?'), []);
  assert.equal(accountsFor('What is new with OpenAI, Anthropic, Google DeepMind, Meta AI and Microsoft?').length, 4);
});

test('one request asks for every account, and each post is credited to its account', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => xReply([
      ['101', 'u1', 'Artemis II is set to fly crew around the Moon in April, NASA &amp; its partners said. https://t.co/AbC123xyz'],
      ['102', 'u2', 'Starship flight 12 is targeted for next week, pending the final license from the regulator.'],
      ['103', 'u9', 'A post by someone who was never asked about, long enough to count as a post.'],
      ['104', 'u1', 'Liftoff!'],
    ], [['u1', 'NASA', 'NASA'], ['u2', 'SpaceX', 'SpaceX'], ['u9', 'someone', 'Someone']]) };
  };
  const posts = await fetchOfficialPosts('NASA and SpaceX news', fetchImpl, { env: ON });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://api.x.com/2/tweets/search/recent');
  assert.equal(url.searchParams.get('query'), '(from:NASA OR from:SpaceX) -is:retweet -is:reply');
  assert.equal(url.searchParams.get('max_results'), '10');
  assert.equal(url.searchParams.get('expansions'), 'author_id');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'the request can be cancelled');
  assert.deepEqual(posts.map(post => [post.publication, post.permalink, post.source_kind]), [
    ['NASA', 'https://x.com/NASA/status/101', 'social'],
    ['SpaceX', 'https://x.com/SpaceX/status/102', 'social'],
  ]);
  // The link inside a post is not part of what it says, and &amp; is &.
  assert.equal(posts[0].text_content, 'Artemis II is set to fly crew around the Moon in April, NASA & its partners said.');
  assert.equal(posts[0].published, '2026-12-03T10:00:00.000Z');
  // Off without the flag and the token, and nothing to ask when no account fits.
  const never = async () => { throw new Error('X was called'); };
  assert.deepEqual(await fetchOfficialPosts('NASA news', never, { env: {} }), []);
  assert.deepEqual(await fetchOfficialPosts('What time is the launch?', never, { env: ON }), []);
});

test('a slow or failing X API is cancelled or skipped, and the episode goes on without posts', async () => {
  let cancelled = false;
  const slow = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => { cancelled = true; reject(options.signal.reason); });
  });
  const started = Date.now();
  assert.deepEqual(await fetchOfficialPosts('NASA news', slow, { env: ON, timeoutMs: 30 }), []);
  assert.ok(cancelled, 'the request itself was aborted');
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(await fetchOfficialPosts('NASA news', async () => ({ ok: false, status: 429, json: async () => ({}) }), { env: ON }), []);
  assert.equal(SOCIAL_BUDGET_MS, 3000);
});

test('in an episode, a listed account passes, another account goes to the judge, and a post must be attributed', async () => {
  const previous = { social: process.env.SOCIAL_SOURCES, token: process.env.X_BEARER_TOKEN };
  Object.assign(process.env, ON);
  try {
    // Twelve listed articles: more than the ten a short briefing takes.
    const news = googleNewsOf(Array.from({ length: 12 }, (_, i) => [
      `Starship update ${i + 1}: SpaceX readies the next test flight from Texas`, 'SpaceNews', 'https://spacenews.com', `Thu, 03 Dec 2026 0${i % 10}:00:00 GMT`,
    ]));
    const x = xReply([
      ['201', 'u1', 'The next Starship flight test is set for March, pending the license from the FAA.'],
      ['202', 'u2', 'Starship will reach orbit and catch the ship with the tower arms very soon.'],
    ], [['u1', 'SpaceX', 'SpaceX'], ['u2', 'elonmusk', 'Elon Musk']]);
    const { job, seen } = await episodeWith({
      question: 'What did Elon Musk say about Starship?',
      routes: { 'https://news.google.com/': news, 'https://api.x.com/': x },
      writer: user => {
        const post = name => user.claims.find(claim => claim.source_kind === 'social' && claim.source === name).id;
        return [
          { kind: 'finding', text: 'SpaceX says the next Starship flight test is set for March.', claim_ids: [post('SpaceX')] },
          { kind: 'finding', text: 'The next Starship flight test is set for March.', claim_ids: [post('SpaceX')] },
          { kind: 'finding', text: 'Elon Musk posted that Starship will reach orbit very soon.', claim_ids: [post('Elon Musk')] },
        ];
      },
    });
    // The X request went out first, before the feeds, so it adds no waiting.
    assert.match(seen.fetched[0], /^https:\/\/api\.x\.com\/2\/tweets\/search\/recent/);
    // SpaceX is in the outlets' x_handles. Elon Musk is not, so the judge was asked, and was unsure.
    assert.deepEqual(JSON.parse(seen.judge[0].input).sources, [{ source: 'x.com/elonmusk', name: 'Elon Musk' }]);
    const posts = seen.writer.user.claims.filter(claim => claim.source_kind === 'social');
    assert.deepEqual(posts.map(claim => [claim.source, claim.outlet]), [['SpaceX', 'listed'], ['Elon Musk', 'unverified']]);
    assert.match(seen.writer.system, /is a post on X/);
    // The posts come on top of the ten articles, not in their place.
    assert.equal(seen.writer.user.claims.length, 10 + posts.length);
    assert.ok(posts.length <= MAX_POSTS);
    // A post stated as plain fact is dropped. Said as the account's own claim, it stays.
    assert.deepEqual(job.result.transcript.map(line => line.text), [
      'SpaceX says the next Starship flight test is set for March.',
      'Elon Musk posted that Starship will reach orbit very soon.',
    ]);
    assert.deepEqual(job.result.transcript[0].sources, [{ url: 'https://x.com/SpaceX/status/201', publication: 'SpaceX' }]);
    assert.deepEqual(job.result.transcript[1].sources, [{ url: 'https://x.com/elonmusk/status/202', publication: 'Elon Musk', unverified: true }]);
    assert.ok(Number.isFinite(job.result.script_checks.timings.social_ms));
  } finally {
    if (previous.social == null) delete process.env.SOCIAL_SOURCES; else process.env.SOCIAL_SOURCES = previous.social;
    if (previous.token == null) delete process.env.X_BEARER_TOKEN; else process.env.X_BEARER_TOKEN = previous.token;
  }
});
