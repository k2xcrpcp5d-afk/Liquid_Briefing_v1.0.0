// Rework R2 in a whole episode: an outlet that is not on the vetted list is no
// longer dropped. One call to the AI source judge decides about all of them:
// block drops a finding, ok keeps it as judged, and anything else (unsure, a
// failed or slow judge) keeps it marked unverified. The writer is told which is
// which, the gate makes a line name an unverified outlet, and the disclosure
// and the page mark them.
// No network: the feeds, the web search, the judge and the writer are canned
// replies (test/support/episode.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stepBudget } from '../server/pipeline/episode.js';
import { episodeWith, googleNewsOf } from './support/episode.js';

const DAY = 'Thu, 03 Dec 2026';
const news = googleNewsOf([
  ['Tesla shows the Cybercab robotaxi to reporters in Austin', 'The New York Times', 'https://www.nytimes.com', `${DAY} 08:00:00 GMT`],
  ['Tesla Cybercab production line spotted at Giga Texas', 'Teslarati', 'https://www.teslarati.com', `${DAY} 09:00:00 GMT`],
  ['You will not believe what the Cybercab can do, number 7 will shock you', 'Junk Farm', 'https://junk.example', `${DAY} 10:00:00 GMT`],
  ['Area man insists Cybercab is just a car with the wheel taken off', 'The Onion', 'https://www.theonion.com', `${DAY} 11:00:00 GMT`],
]);
const quietQuote = 'Tesla said the Cybercab will be built at its factory near Austin, Texas.';
const search = {
  output: [
    { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'q', sources: [{ type: 'url', url: 'https://quiet.example/cybercab' }, { type: 'url', url: 'https://www.theonion.com/cybercab' }] } },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ articles: [
      { title: 'Cybercab', url: 'https://quiet.example/cybercab', publisher: 'Quiet Site', language: 'en', quotes: [quietQuote] },
      { title: 'Cybercab', url: 'https://www.theonion.com/cybercab', publisher: 'The Onion', language: 'en', quotes: ['Tesla said the Cybercab steering wheel was stolen by a raccoon.'] },
    ] }) }] },
  ],
};

const by = (user, source) => user.claims.find(claim => claim.source === source).id;
const writer = user => [
  { kind: 'greeting', text: 'Hi Ada.', claim_ids: [] },
  { kind: 'finding', text: 'The New York Times says Tesla showed the Cybercab to reporters in Austin.', claim_ids: [by(user, 'The New York Times')] },
  { kind: 'finding', text: 'Teslarati reports a Cybercab production line at Giga Texas.', claim_ids: [by(user, 'Teslarati')] },
  { kind: 'finding', text: 'According to Quiet Site, Tesla will build the Cybercab near Austin.', claim_ids: [by(user, 'Quiet Site')] },
  // The same finding, but the line does not say whose report it is.
  { kind: 'finding', text: 'Tesla will build the Cybercab at its factory near Austin.', claim_ids: [by(user, 'Quiet Site')] },
];

test('one judge call covers every unlisted outlet, and its verdicts decide what the writer gets', async () => {
  const { job, seen } = await episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': news },
    search,
    judge: { 'teslarati.com': 'ok', 'junk.example': 'block' },
    writer,
  });
  // The web search was not limited to a list of domains.
  assert.deepEqual(seen.search.tools, [{ type: 'web_search' }]);
  // One batched call, for the unlisted outlets from Google News and the web search
  // together. The Onion is on the blocklist, so the judge is never asked about it.
  assert.equal(seen.judge.length, 1);
  assert.deepEqual(JSON.parse(seen.judge[0].input).sources.map(item => item.source), ['teslarati.com', 'junk.example', 'quiet.example']);
  // block drops Junk Farm. ok makes Teslarati judged. Quiet Site, about which the judge was unsure, is unverified.
  assert.deepEqual(seen.writer.user.claims.map(claim => [claim.source, claim.outlet]).sort(), [
    ['Quiet Site', 'unverified'], ['Teslarati', 'judged'], ['The New York Times', 'listed'],
  ]);
  assert.match(seen.writer.system, /Prefer listed findings/);
  assert.match(seen.writer.system, /must say whose report it is/);
  const checks = job.result.script_checks;
  assert.deepEqual({ ...checks.judge, ms: 0 }, { sources: 3, cached: 0, asked: 3, answered: 3, outcome: 'answered', ms: 0, blocked: 1 });
  assert.deepEqual(checks.outlets, { listed: 1, judged: 1, unverified: 1, unverified_names: ['Quiet Site'] });
  // Junk Farm, blocked by the judge. The Onion never got that far: Google News
  // and the web search drop a blocked outlet themselves.
  assert.equal(checks.untrusted_dropped, 1);
  assert.ok(Number.isFinite(checks.timings.judge_ms));
  // The line that does not name Quiet Site was dropped. The one that names it is marked on the page.
  const said = job.result.transcript.map(line => line.text);
  assert.equal(said.includes('Tesla will build the Cybercab at its factory near Austin.'), false);
  const quiet = job.result.transcript.find(line => /Quiet Site/.test(line.text));
  assert.deepEqual(quiet.sources, [{ url: 'https://quiet.example/cybercab', publication: 'Quiet Site', unverified: true }]);
  assert.equal(job.result.disclosure, [
    'Facts in this briefing come from these outlets: The New York Times, Teslarati, Quiet Site.',
    'Not on our vetted list, but an AI source check found no problem with: Teslarati.',
    'Not vetted, so the briefing names them where it uses them: Quiet Site.',
  ].join(' '));
});

test('when the judge fails, unlisted outlets are kept and marked unverified', async () => {
  const { job, seen } = await episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': news },
    judge: 'fail',
    writer: user => [
      { kind: 'finding', text: 'Teslarati reports a Cybercab production line at Giga Texas.', claim_ids: [by(user, 'Teslarati')] },
      { kind: 'finding', text: 'A Cybercab production line was spotted at Giga Texas.', claim_ids: [by(user, 'Teslarati')] },
    ],
  });
  assert.equal(seen.judge.length, 1);
  assert.equal(job.result.script_checks.judge.outcome, 'failed');
  // Nothing is blocked when nobody could judge: Junk Farm stays too, but marked.
  assert.deepEqual(seen.writer.user.claims.map(claim => [claim.source, claim.outlet]).sort(), [
    ['Junk Farm', 'unverified'], ['Teslarati', 'unverified'], ['The New York Times', 'listed'],
  ]);
  assert.deepEqual(job.result.transcript.map(line => line.text), ['Teslarati reports a Cybercab production line at Giga Texas.']);
  assert.equal(job.result.transcript[0].sources[0].unverified, true);
  assert.match(job.result.disclosure, /Not vetted, so the briefing names them where it uses them: Teslarati\./);
});

test('a verdict is kept for 30 days, so the next episode asks the judge nothing', async () => {
  const verdictsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lb-door-')), 'verdicts.json');
  const run = () => episodeWith({
    question: 'What is the Cybercab?',
    routes: { 'https://news.google.com/': news },
    judge: { 'teslarati.com': 'ok', 'junk.example': 'block' },
    verdictsFile,
    writer: user => [{ kind: 'finding', text: 'Teslarati reports a Cybercab production line at Giga Texas.', claim_ids: [by(user, 'Teslarati')] }],
  });
  const first = await run();
  assert.equal(first.seen.judge.length, 1);
  const second = await run();
  assert.equal(second.seen.judge.length, 0, 'every source was answered from the cache');
  assert.equal(second.job.result.script_checks.judge.outcome, 'all cached');
  assert.deepEqual(second.seen.writer.user.claims.map(claim => [claim.source, claim.outlet]).sort(), [['Teslarati', 'judged'], ['The New York Times', 'listed']]);
});

test('UNLISTED_SOURCES=drop brings back the strict door: listed outlets only, and no judge', async () => {
  const previous = process.env.UNLISTED_SOURCES;
  process.env.UNLISTED_SOURCES = 'drop';
  try {
    const { seen } = await episodeWith({
      question: 'What is the Cybercab?',
      routes: { 'https://news.google.com/': news },
      search,
      writer: user => [{ kind: 'finding', text: 'The New York Times says Tesla showed the Cybercab to reporters in Austin.', claim_ids: [by(user, 'The New York Times')] }],
    });
    assert.equal(seen.judge.length, 0);
    assert.deepEqual(seen.writer.user.claims.map(claim => claim.source), ['The New York Times']);
  } finally {
    if (previous == null) delete process.env.UNLISTED_SOURCES; else process.env.UNLISTED_SOURCES = previous;
  }
});

test('the judge gets less time when finding the news already took long, but never less than 1.5 seconds', () => {
  assert.equal(stepBudget(2000, 3000), 3000);
  assert.equal(stepBudget(20000, 3000), 2000);
  assert.equal(stepBudget(26000, 3000), 1500);
});
