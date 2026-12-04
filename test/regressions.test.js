// Ole's three bugs: the screen said he asked for 2 minutes, a SpaceX question
// came back as AfD politics, and the run did too much work before speaking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { requestFrom } from '../server/jobs.js';
import { lengthMentionOk, minutesAsked, statedMinutes } from '../server/pipeline/fill.js';
import { articlesFromSearchText, memoryNote, needsTopic, shouldSearch, topicWords } from '../server/pipeline/briefing.js';
import { reviewBriefingLine, reviewBriefingScript } from '../checker/briefing-gate.js';
import { loadRegistry } from '../server/pipeline/registry.js';
import { loadTopicShelves, textMatchesShelf } from '../server/pipeline/scout.js';

const quote = 'SpaceX said the Starship vehicle completed a flight test from the Texas coast after the countdown.';

// This test used to assert that the gate cut the sentence with the invented
// "Flight 11" out of an unsourced line and spoke the rest of that line. B3
// closed that: host talk may not carry a number at all, so the whole line goes.
// What the test protects still holds: one bad line does not take the rest of
// the briefing with it.
test('an invented number drops its own line, and the rest of the briefing stays', () => {
  const finding = 'SpaceX said the flight reached orbit before the booster flew back to the tower.';
  const claimsById = { c1: { claim_id: 'c1', status: 'verified', statement: finding, source_url: 'https://spacenews.com/flight', publication: 'SpaceNews', internal: { evidence_quote: finding } } };
  const invented = 'Hi Ole, welcome back. SpaceX is building toward a faster launch cadence. Flight 11 is the one to watch. The next days are about whether the tower catch is repeated.';
  const options = { claimsById, language: 'en', minutes: 3, anchors: ['spacex'], names: ['Ole', 'pip'] };
  const verdict = reviewBriefingLine({ kind: 'explanation', text: invented, claim_ids: [] }, options);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.includes('a number in host talk'), verdict.reasons.join('; '));
  const { lines } = reviewBriefingScript([
    { kind: 'greeting', text: 'Hi Ole, welcome back.', claim_ids: [] },
    { kind: 'explanation', text: invented, claim_ids: [] },
    { kind: 'finding', text: finding, claim_ids: ['c1'] },
    { kind: 'closer', text: 'That is it from me, Ole.', claim_ids: [] },
  ], options);
  assert.deepEqual(lines.map(line => line.kind), ['greeting', 'finding', 'closer']);
  assert.equal(lines.some(line => /11/.test(line.text)), false);
  assert.deepEqual(lines[1].sources, [{ url: 'https://spacenews.com/flight', publication: 'SpaceNews' }]);
});

// This test used to assert that an unsourced "Tesla announced the robotaxi..."
// line passes, because it names a word from the findings. That is a fresh event
// with no link behind it, so B3 drops it now, on topic or not.
test('any subject stays on topic once the findings mention it, but unsourced news about it is dropped', () => {
  const claims = [{ statement: 'Tesla showed the Cybercab, a robotaxi with no steering wheel.', status: 'verified', internal: { evidence_quote: 'Tesla showed the Cybercab, a robotaxi with no steering wheel.' } }];
  const words = topicWords('What is the Cybercab?', claims);
  assert.ok(words.includes('cybercab'));
  assert.ok(words.includes('tesla'));
  const aboutTesla = reviewBriefingLine({
    kind: 'explanation',
    text: 'Tesla announced the robotaxi for city streets.',
    claim_ids: [],
  }, { anchors: words });
  assert.equal(aboutTesla.ok, false);
  assert.ok(aboutTesla.reasons.includes('news in host talk, with no finding behind it'), aboutTesla.reasons.join('; '));
  const other = reviewBriefingLine({
    kind: 'story',
    text: 'The party announced a new vote.',
    claim_ids: [],
  }, { anchors: words });
  assert.equal(other.ok, false);
  // Explaining the subject, with no fresh event in it, still stays.
  const explained = reviewBriefingLine({
    kind: 'explanation',
    text: 'A robotaxi is a car that drives paying passengers with no one at the wheel.',
    claim_ids: [],
  }, { anchors: words });
  assert.equal(explained.ok, true, explained.reasons.join('; '));
});

// This test used to assert that a prose answer was kept as a finding from "Web"
// with no link. That was the model's own summary, not a source, so A1 closed it.
test('a prose search answer about the Cybercab makes no finding, but fenced JSON still does', () => {
  const prose = 'Tesla showed the Cybercab in Texas. The company said the robotaxi has no steering wheel and is meant to enter limited service next year.';
  assert.deepEqual(articlesFromSearchText(prose), []);
  const fenced = articlesFromSearchText('```json\n{"articles":[{"title":"Cab","url":"https://example.com/cab","publisher":"Wire","quotes":["The Cybercab has no wheel."] }]}\n```');
  assert.equal(fenced[0].publisher, 'Wire');
});

test('cybercab still searches when the shelf stories are about something else', () => {
  const spacex = { statement: 'SpaceX launched a rocket from Texas.' };
  assert.equal(shouldSearch('What is the Cybercab?', [spacex, spacex, spacex, spacex]), true);
  assert.equal(shouldSearch('What happened with SpaceX?', [spacex, spacex, spacex, spacex]), false);
  assert.equal(shouldSearch('What is the Cybercab?', []), true);
});

test('a past SpaceX briefing is remembered and the introduction is skipped', () => {
  const first = memoryNote('What happened with SpaceX last week?', [], '');
  assert.equal(first.returning, false);
  assert.equal(first.familiar, false);
  assert.match(first.note, /first briefing/);
  const again = memoryNote('What happened with SpaceX last week?', [
    { question: 'What happened with SpaceX last week?', summary: 'Starship flew.' },
    { question: 'News from Hamburg', summary: 'The port.' },
  ], '');
  assert.equal(again.returning, true);
  assert.equal(again.familiar, true);
  assert.match(again.note, /Dive into what changed/);
  assert.match(again.note, /Starship flew/);
  const other = memoryNote('What happened with SpaceX last week?', [
    { question: 'News from Hamburg', summary: 'The port.' },
  ], '');
  assert.equal(other.returning, true);
  assert.equal(other.familiar, false);
  assert.match(other.note, /This topic is new/);
  const request = requestFrom({
    question: 'SpaceX',
    memory: [{ question: 'SpaceX yesterday', summary: 'A flight.' }, { question: '' }],
    profile: { profile: { display_name: 'Ole' }, today: { length: 'short', language: 'en' } },
  });
  assert.equal(request.memory.length, 1);
  assert.equal(request.memory[0].summary, 'A flight.');
});

test('an empty question asks for a topic instead of reading the country news', () => {
  assert.equal(needsTopic(''), true);
  assert.equal(needsTopic('the news'), true);
  assert.equal(needsTopic('Was gibt es Neues'), true);
  assert.equal(needsTopic('What happened with SpaceX last week?'), false);
});

test('the 3 minute button stays 3 minutes all the way through the request', () => {
  assert.equal(minutesAsked('short'), 3);
  assert.equal(minutesAsked('medium'), 5);
  assert.equal(minutesAsked('long'), 10);
  const request = requestFrom({
    profile: {
      profile: { display_name: 'Ole', language: 'de', country: 'DE', default_length: 'long' },
      today: { length: 'short', language: 'de', question: 'What is happening with SpaceX?' },
    },
    question: 'What is happening with SpaceX?',
  });
  assert.equal(request.length, 'short');
  assert.equal(request.question, 'What is happening with SpaceX?');
  assert.equal(minutesAsked(request.length), 3);
  assert.equal(statedMinutes('Here is your 2 minute briefing.'), 2);
  assert.equal(lengthMentionOk('Here is your 2 minute briefing.', 3), false);
  assert.equal(lengthMentionOk('Here is your 3 minute briefing.', 3), true);
  assert.equal(lengthMentionOk('Hello Ole. Here is what I could check.', 3), true);
});

test('an AfD politics shelf is not used for a SpaceX question', async () => {
  const previous = {
    fetch: global.fetch,
    openai: process.env.OPENAI_API_KEY,
    eleven: process.env.ELEVENLABS_API_KEY,
    instant: process.env.SAMPLE_INSTANT,
  };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  delete process.env.SAMPLE_INSTANT;
  const politicsFeeds = loadRegistry().slices
    .filter(slice => slice.country === 'DE' && slice.topic === 'politics')
    .flatMap(slice => slice.outlets.flatMap(outlet => outlet.feeds));
  const spaceFeeds = new Set(loadTopicShelves().find(shelf => shelf.id === 'space').outlets.flatMap(outlet => outlet.feeds));
  assert.ok(politicsFeeds.length >= 1);
  const afd = `<?xml version="1.0"?><rss><channel><item>
    <title>What is happening with the AfD</title>
    <link>https://www.tagesschau.de/afd</link>
    <description>What is happening with the AfD in Berlin: the party demanded a new vote in the Bundestag and called the result unfair.</description>
  </item></channel></rss>`;
  const space = `<?xml version="1.0"?><rss><channel><item>
    <title>SpaceX update</title>
    <link>https://spacenews.com/starship</link>
    <description>${quote}</description>
  </item></channel></rss>`;
  const fetched = [];
  const spoken = [];
  global.fetch = async (url, options) => {
    const address = String(url);
    if (address.startsWith('http://127.0.0.1') || address.startsWith('http://localhost')) return previous.fetch(url, options);
    fetched.push(address);
    if (address.includes('elevenlabs.io')) {
      spoken.push(JSON.parse(options.body).text);
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]).buffer };
    }
    if (address.includes('/v1/responses')) {
      return { ok: true, json: async () => ({ output: [] }) };
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body);
      const system = body.messages ? body.messages[0].content : '';
      if (system.includes('Classify a news question')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ country: 'DE', region: '', topic: 'politics' }) } }] }) };
      }
      if (system.includes('spoken news briefing')) {
        const user = JSON.parse(body.messages[1].content);
        const id = user.claims[0].id;
        const story = user.claims[0].statement;
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ segments: [
          { kind: 'greeting', text: 'Here is your 2 minute briefing on the AfD.', claim_ids: [] },
          { kind: 'story', text: story, claim_ids: [id] },
          { kind: 'story', text: story, claim_ids: [id] },
        ] }) } }] }) };
      }
      if (system.includes('extract checkable')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ claims: [{ statement: 'SpaceX said the Starship vehicle completed a flight test from the Texas coast.', evidence_quote: quote, claim_type: 'other_fact' }] }) } }] }) };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
    }
    if (politicsFeeds.includes(address)) return { ok: true, text: async () => afd };
    if (spaceFeeds.has(address)) return { ok: true, text: async () => space };
    return { ok: true, text: async () => '<?xml version="1.0"?><rss><channel></channel></rss>' };
  };
  const afdStory = textMatchesShelf('What is happening with the AfD in Berlin', loadTopicShelves().find(shelf => shelf.id === 'space'));
  assert.equal(afdStory, false);
  const app = await createApp({ frontend: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const created = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'What is happening with SpaceX?',
        profile: {
          profile: { display_name: 'Ole', language: 'de', country: 'DE', default_length: 'long' },
          today: { length: 'short', language: 'de', question: 'What is happening with SpaceX?' },
        },
      }),
    });
    const { job_id } = await created.json();
    let done;
    for (let i = 0; i < 40; i++) {
      done = await (await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/${job_id}`)).json();
      if (done.status === 'done' || done.status === 'error') break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(done.status, 'done', done.error);
    assert.equal(done.result.profile.minutes_asked, 3);
    assert.equal(done.result.script_checks.scout.shelf, 'space');
    const said = done.result.transcript.map(line => line.text).join(' ');
    assert.equal(/afd/i.test(said), false);
    assert.equal(/2 minute/.test(said), false);
    assert.match(said, /Starship/);
    assert.equal(spoken.some(part => /afd/i.test(part) || /2 minute/.test(part)), false);
    assert.equal(fetched.some(url => politicsFeeds.includes(url)), false);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
    if (previous.instant == null) delete process.env.SAMPLE_INSTANT; else process.env.SAMPLE_INSTANT = previous.instant;
  }
});
