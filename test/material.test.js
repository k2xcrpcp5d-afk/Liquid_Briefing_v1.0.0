// B1: give the writer a briefing's worth of material.
// More findings for longer episodes, dates, story groups and headline-only
// marks. The writer's request is read from the mocked fetch, so nothing
// reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { briefingMaterial, findingsWanted, newestFirst, storyKeys } from '../server/pipeline/briefing.js';
import { parseFeed } from '../server/pipeline/rss.js';
import { episodeWith, rssOf, spaceFeed } from './support/episode.js';

const DAY = 24 * 60 * 60 * 1000;
const ago = ms => new Date(Date.now() - ms).toUTCString();
const dayOf = ms => new Date(Date.now() - ms).toISOString().slice(0, 10);
const question = 'What is happening with SpaceX?';

// count different SpaceX items, each with its own address.
const manyItems = count => Array.from({ length: count }, (_, i) => [
  `Update ${i}`,
  `https://spacenews.com/update-${i}`,
  `SpaceX shared item number ${i} about its launch site, its engines and its next steps in plain words.`,
]);

const greetingAndFirst = user => [
  { kind: 'greeting', text: 'Hi Ada.', claim_ids: [] },
  { kind: 'finding', text: user.claims[0].statement, claim_ids: [user.claims[0].id] },
];

test('the writer gets about 10 findings for 3 minutes, 16 for 5 and 24 for 10', async () => {
  assert.deepEqual(['short', 'medium', 'long'].map(findingsWanted), [10, 16, 24]);
  for (const [length, wanted] of [['short', 10], ['medium', 16], ['long', 24]]) {
    const { job, seen } = await episodeWith({
      question,
      length,
      routes: { [spaceFeed('SpaceNews')]: rssOf(manyItems(30)) },
      writer: greetingAndFirst,
    });
    assert.equal(job.status, 'done');
    assert.equal(seen.writer.user.claims.length, wanted, length);
  }
});

test('a longer script gets room to finish its JSON', async () => {
  const short = await episodeWith({ question, length: 'short', routes: { [spaceFeed('SpaceNews')]: rssOf(manyItems(3)) }, writer: greetingAndFirst });
  const long = await episodeWith({ question, length: 'long', routes: { [spaceFeed('SpaceNews')]: rssOf(manyItems(3)) }, writer: greetingAndFirst });
  assert.equal(short.seen.writer.body.max_completion_tokens, 5000);
  assert.ok(long.seen.writer.body.max_completion_tokens > 9000, long.seen.writer.body.max_completion_tokens);
});

test('the writer gets each finding\'s date, newest first, and old ones are marked as background', async () => {
  const items = [
    ['Contract', 'https://spacenews.com/contract', 'SpaceX signed a launch contract with a satellite maker from Indonesia last month.', ago(40 * DAY)],
    ['Pad', 'https://spacenews.com/pad', 'SpaceX moved the Starship booster to the launch pad ahead of the next flight test.', ago(2 * DAY)],
    ['Hiring', 'https://spacenews.com/hiring', 'SpaceX is hiring more engineers for the Starbase factory on the Texas coast.'],
    ['Engine', 'https://spacenews.com/engine', 'SpaceX said the Starship upper stage finished a long engine test at its site.', ago(60 * 60 * 1000)],
  ];
  const { seen } = await episodeWith({ question, routes: { [spaceFeed('SpaceNews')]: rssOf(items) }, writer: greetingAndFirst });
  const claims = seen.writer.user.claims;
  assert.deepEqual(claims.map(claim => claim.statement.split('. ')[0]), ['Engine', 'Pad', 'Contract', 'Hiring']);
  assert.deepEqual(claims.map(claim => claim.published), [dayOf(60 * 60 * 1000), dayOf(2 * DAY), dayOf(40 * DAY), null]);
  assert.deepEqual(claims.map(claim => claim.background), [false, false, true, false]);
  assert.match(seen.writer.user.today, /^\d{4}-\d{2}-\d{2}$/);
});

test('newest first keeps findings with no date at the end, in the order they came', () => {
  const ordered = newestFirst([
    { claim_id: 'none-1' },
    { claim_id: 'old', published: '2026-11-01T10:00:00Z' },
    { claim_id: 'none-2', published: 'not a date' },
    { claim_id: 'new', published: '2026-12-03T10:00:00Z' },
  ]);
  assert.deepEqual(ordered.map(claim => claim.claim_id), ['new', 'old', 'none-1', 'none-2']);
});

test('findings that share names and long words get one story_key; the question\'s words do not count', () => {
  const claims = [
    { statement: 'SpaceX caught the Starship booster with the tower arms after the fifth flight test.' },
    { statement: 'The booster catch on the fifth flight test used the tower arms for the first time.' },
    { statement: 'SpaceX signed a launch contract with a satellite maker from Indonesia.' },
    { statement: 'SpaceX Starlink now works on more airline flights in Europe.' },
  ];
  assert.deepEqual(storyKeys(claims, question), ['s1', 's1', 's2', 's3']);
  // Every finding names SpaceX. That alone does not make two findings one story.
  assert.deepEqual(storyKeys([{ statement: 'SpaceX Starlink grows.' }, { statement: 'SpaceX Starlink shrinks.' }], 'SpaceX Starlink'), ['s1', 's2']);
  const material = briefingMaterial(claims.map((claim, i) => ({ ...claim, claim_id: `c${i}` })), question);
  assert.deepEqual(material.map(claim => claim.story_key), ['s1', 's1', 's2', 's3']);
});

test('the writer and the transcript see the story groups', async () => {
  const items = [
    ['Catch', 'https://spacenews.com/catch', 'SpaceX caught the Starship booster with the tower arms after the fifth flight test.'],
    ['Arms', 'https://spacenews.com/arms', 'SpaceX said the booster catch on the fifth flight test used the tower arms for the first time.'],
    ['Deal', 'https://spacenews.com/deal', 'SpaceX signed a launch contract with a satellite maker from Indonesia.'],
  ];
  const { job, seen } = await episodeWith({
    question,
    routes: { [spaceFeed('SpaceNews')]: rssOf(items) },
    writer: user => [
      { kind: 'greeting', text: 'Hi Ada.', claim_ids: [] },
      ...user.claims.map(claim => ({ kind: 'finding', text: claim.statement, claim_ids: [claim.id] })),
    ],
  });
  const keyOf = word => seen.writer.user.claims.find(claim => claim.statement.startsWith(word)).story_key;
  assert.equal(keyOf('Catch'), keyOf('Arms'));
  assert.notEqual(keyOf('Catch'), keyOf('Deal'));
  const storyIds = job.result.transcript.filter(line => line.kind === 'finding').map(line => line.story_id);
  assert.equal(new Set(storyIds).size, 2);
  assert.equal(job.result.script_checks.stories, 2);
});

test('Google News findings are marked headline_only for the writer', async () => {
  const google = `<?xml version="1.0"?><rss><channel><item>
<title>Norland krone climbs after producer prices beat forecasts - BBC</title>
<link>https://news.google.com/rss/articles/abc?oc=5</link>
<pubDate>${ago(3 * 60 * 60 * 1000)}</pubDate>
<description>&lt;a href="https://news.google.com/rss/articles/abc"&gt;Norland krone climbs&lt;/a&gt;</description>
<source url="https://www.bbc.co.uk">BBC</source>
</item></channel></rss>`;
  assert.equal(parseFeed(google, 'Google News', { headlines: true })[0].headline_only, true);
  const { seen } = await episodeWith({
    question: 'What is new with the Norland krone?',
    routes: { 'https://news.google.com/': google },
    writer: greetingAndFirst,
  });
  const [claim] = seen.writer.user.claims;
  assert.equal(claim.source, 'BBC');
  assert.equal(claim.headline_only, true);
  assert.equal(claim.published, dayOf(3 * 60 * 60 * 1000));
  assert.match(seen.writer.system, /headline_only true is only a headline: say no more than it says/);
});
