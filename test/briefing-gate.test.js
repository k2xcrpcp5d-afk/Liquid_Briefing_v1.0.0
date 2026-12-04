// B3: the gate on the live path (checker/briefing-gate.js).
// Every hole that section 3.5 of docs/reviews/SOURCES_AND_SCRIPT_REVIEW.md
// found in the old gate has a test here. The strict checker's attack cases
// (checker/fixture.js) run against this gate too, where they apply.
// No network: the episodes below use canned replies (test/support/episode.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_UNSOURCED_SHARE, quotations, reviewBriefingLine, reviewBriefingScript } from '../checker/briefing-gate.js';
import { attackCases } from '../checker/fixture.js';
import { trimToMax } from '../server/pipeline/fill.js';
import { loadTopicShelves } from '../server/pipeline/scout.js';
import { episodeWith, rssOf, spaceFeed } from './support/episode.js';

const finding = (id, statement, extra = {}) => ({
  claim_id: id,
  status: 'verified',
  statement,
  language: 'en',
  source_kind: 'article',
  source_url: `https://www.bbc.co.uk/news/${id}`,
  publication: 'BBC',
  internal: { evidence_quote: statement },
  ...extra,
});
const index = (...claims) => Object.fromEntries(claims.map(claim => [claim.claim_id, claim]));
const line = (kind, text, claim_ids = []) => ({ kind, text, claim_ids });
const check = (kind, text, claim_ids, options = {}) => reviewBriefingLine(line(kind, text, claim_ids), { language: 'en', minutes: 3, ...options });

// Norland is made up on purpose, like checker/fixture.js.
const monthly = finding('month', 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday.');
const yearly = finding('year', 'Compared with October last year, producer prices were up 2.6%, after a 2.3% annual rise in September.');

for (const attack of attackCases.filter(item => item.live)) {
  test(`the live gate meets the "${attack.name}" attack: ${attack.live}`, () => {
    const quote = finding('quote', attack.claim.evidence_quote);
    const verdict = check('finding', attack.claim.statement, ['quote'], { claimsById: index(quote) });
    assert.equal(verdict.ok, attack.live === 'keep', verdict.reasons.join('; '));
  });
}

test('hole 1: an invented event that names the topic is dropped, in every host kind', () => {
  for (const kind of ['explanation', 'outlook', 'greeting', 'closer', 'transition']) {
    const verdict = check(kind, 'SpaceX fired its chief engineer yesterday.', [], { anchors: ['spacex'] });
    assert.equal(verdict.ok, false, kind);
    assert.ok(verdict.reasons.includes('news in host talk, with no finding behind it'), verdict.reasons.join('; '));
  }
  // With no topic word and no name, a fresh event is still news.
  assert.equal(check('explanation', 'The company announced a new rocket.', []).ok, false);
  assert.equal(check('reaction', 'The port is closed today after the storm.', []).ok, false);
  assert.equal(check('explanation', 'Die Regierung hat gestern neue Regeln angekündigt.', [], { language: 'de' }).ok, false);
  assert.equal(check('explanation', 'Volgens de minister is de haven dicht.', [], { language: 'nl' }).ok, false);
});

test('hole: a finding with no claim_ids is dropped, and so is one that cites an unknown id', () => {
  const claimsById = index(monthly);
  assert.deepEqual(check('finding', 'Prices rose in October.', [], { claimsById }).reasons, ['cites no finding']);
  assert.deepEqual(check('story', 'Prices rose in October.', ['made-up-id'], { claimsById }).reasons, ['cites no valid finding']);
  const rejected = index({ ...monthly, claim_id: 'bad', status: 'rejected' });
  assert.equal(check('answer', 'Prices rose in October.', ['bad'], { claimsById: rejected }).ok, false);
  // Every kind that is not host talk needs a source, also a kind the writer makes up.
  assert.equal(check('background', 'Prices rose in October.', [], { claimsById }).ok, false);
  assert.equal(check('finding', 'Prices rose in October.', ['month'], { claimsById }).ok, true);
});

test('hole 3: a number from another finding than the one cited is dropped (0.4% a month, 2.6% a year)', () => {
  const claimsById = index(monthly, yearly);
  const mixed = check('finding', 'Norland producer prices rose 2.6% from the previous month.', ['month'], { claimsById });
  assert.equal(mixed.ok, false);
  assert.deepEqual(mixed.reasons, ['number not in the findings it cites: 2.6']);
  assert.equal(check('finding', 'Norland producer prices rose 0.4% from the previous month.', ['month'], { claimsById }).ok, true);
  assert.equal(check('finding', 'Compared with a year earlier, prices were up 2.6%.', ['year'], { claimsById }).ok, true);
});

test('hole 4: German and Dutch decimals are read, each finding in its own language', () => {
  const german = finding('de', 'Die Erzeugerpreise stiegen im Oktober um 2,7 Prozent.', { language: 'de' });
  const dutch = finding('nl', 'De prijzen stegen in oktober met 2,7 procent.', { language: 'nl' });
  const english = finding('en', 'Prices rose 2.7% in October.');
  const claimsById = index(german, dutch, english);
  const inGerman = { claimsById, language: 'de' };
  assert.equal(check('finding', 'Die Preise stiegen um 2,7 Prozent.', ['de'], inGerman).ok, true);
  assert.equal(check('finding', 'Die Preise stiegen um 2,9 Prozent.', ['de'], inGerman).ok, false);
  assert.equal(check('finding', 'Die Preise stiegen um 27 Prozent.', ['de'], inGerman).ok, false);
  // A German line may rest on an English finding: 2.7 there is 2,7 here.
  assert.equal(check('finding', 'Die Preise stiegen im Oktober um 2,7 Prozent.', ['en'], inGerman).ok, true);
  assert.equal(check('finding', 'De prijzen stegen met 2,7 procent.', ['nl'], { claimsById, language: 'nl' }).ok, true);
  assert.equal(check('finding', 'De prijzen stegen met 3,7 procent.', ['nl'], { claimsById, language: 'nl' }).ok, false);
  // In an English line nobody can read "2,7", so it is refused instead of skipped.
  const unreadable = check('finding', 'Prices rose 2,7 percent.', ['en'], { claimsById });
  assert.equal(unreadable.ok, false);
  assert.match(unreadable.reasons[0], /2,7/);
  // Thousands: 1.500 in German is 1,500 in English, and 1,5 is one and a half.
  const jobs = index(finding('jobs', 'The plant will cut 1,500 jobs.'));
  assert.equal(check('finding', 'Das Werk streicht 1.500 Stellen.', ['jobs'], { claimsById: jobs, language: 'de' }).ok, true);
  assert.equal(check('finding', 'Das Werk streicht 1,5 Stellen.', ['jobs'], { claimsById: jobs, language: 'de' }).ok, false);
});

test('hole 5: 59 billion is not 59 million, and a German Billion is not an English billion', () => {
  const claimsById = index(finding('loss', 'The company lost 59 million dollars in the quarter.'));
  assert.equal(check('finding', 'The company lost 59 billion dollars.', ['loss'], { claimsById }).ok, false);
  assert.equal(check('finding', 'The company lost 59 million dollars.', ['loss'], { claimsById }).ok, true);
  assert.equal(check('finding', 'The company lost $59m.', ['loss'], { claimsById }).ok, true);
  const inGerman = { claimsById, language: 'de' };
  assert.equal(check('finding', 'Der Konzern verlor 59 Milliarden Dollar.', ['loss'], inGerman).ok, false);
  assert.equal(check('finding', 'Der Konzern verlor 59 Millionen Dollar.', ['loss'], inGerman).ok, true);
  const debt = { claimsById: index(finding('debt', 'The debt reached 1 billion euros.')), language: 'de' };
  assert.equal(check('finding', 'Die Schulden erreichten 1 Billion Euro.', ['debt'], debt).ok, false);
  assert.equal(check('finding', 'Die Schulden erreichten 1 Milliarde Euro.', ['debt'], debt).ok, true);
});

test('repeats: a sentence is said once, however often the writer repeats it', () => {
  const claimsById = index(monthly);
  const bit = 'Producer prices are what companies pay.';
  const fact = 'Producer prices in Norland rose 0.4% in October from the previous month, the statistics office said on Thursday.';
  const script = [
    line('greeting', 'Hi Ada.'),
    ...Array.from({ length: 20 }, () => line('explanation', bit)),
    line('finding', fact, ['month']),
    line('finding', fact, ['month']),
  ];
  const { lines, dropped } = reviewBriefingScript(script, { claimsById, language: 'en', minutes: 3 });
  assert.deepEqual(lines.map(kept => kept.text), ['Hi Ada.', bit, fact]);
  assert.equal(dropped.filter(gone => gone.reasons.includes('repeats what was already said')).length, 20);
  // Inside one line too.
  const twice = reviewBriefingScript([line('finding', 'Prices rose 0.4% in October. Prices rose 0.4% in October.', ['month'])], { claimsById, language: 'en' });
  assert.equal(twice.lines[0].text, 'Prices rose 0.4% in October.');
});

test(`host talk is capped at ${MAX_UNSOURCED_SHARE * 100}% of the briefing, and the outlook goes first`, () => {
  const claimsById = index(monthly);
  const script = [
    line('greeting', 'Hi Ada, here is your briefing.'),
    line('explanation', 'Producer prices are what companies pay for goods.'),
    line('finding', 'Producer prices in Norland rose 0.4% in October from the previous month, the statistics office said.', ['month']),
    line('outlook', 'The next thing to watch is whether that pace holds over the coming months.'),
    line('closer', 'That is it from me, Ada.'),
  ];
  const { lines, dropped, unsourced_share: share } = reviewBriefingScript(script, { claimsById, language: 'en', minutes: 3, names: ['Ada'] });
  assert.deepEqual(lines.map(kept => kept.kind), ['greeting', 'explanation', 'finding', 'closer']);
  assert.deepEqual(dropped.map(gone => [gone.kind, gone.reasons[0]]), [['outlook', 'more host talk than the facts allow']]);
  assert.ok(share <= MAX_UNSOURCED_SHARE, share);
  // With no fact at all, no host talk is left between hello and goodbye.
  const empty = reviewBriefingScript([line('greeting', 'Hi Ada.'), line('explanation', 'Producer prices are what companies pay.')], { claimsById, language: 'en' });
  assert.deepEqual(empty.lines.map(kept => kept.kind), ['greeting']);
});

test('host talk may not carry numbers, dates or quotations, but definitions and transitions stay', () => {
  const stays = [
    ['greeting', 'Hi Ada, welcome back to your briefing.'],
    ['greeting', 'Here is your 3 minute briefing, Ada.'],
    ['transition', 'So how did the markets take it?'],
    ['explanation', 'A booster is the first stage of a rocket, and it lifts the vehicle off the pad.'],
    ['explanation', 'A static fire is when the engines are fired while the rocket is held down.'],
    ['explanation', 'Producer prices are what companies pay before goods reach the shop.'],
    ['explanation', 'A "booster" is the part that lifts a rocket first.'],
    ['explanation', 'Kurz gesagt: Erzeugerpreise sind das, was Firmen für ihre Waren zahlen.', 'de'],
    ['explanation', 'Volgens mij is dat goed nieuws voor je, Ada.', 'nl'],
    ['closer', 'That said, the picture is mixed. See you tomorrow, Ada!'],
  ];
  for (const [kind, text, language = 'en'] of stays) {
    const verdict = check(kind, text, [], { language, anchors: ['spacex', 'rocket'], names: ['Ada', 'pip'] });
    assert.equal(verdict.ok, true, `${text}: ${verdict.reasons.join('; ')}`);
  }
  const goes = [
    ['explanation', 'Prices rose 2.6% last year.', 'a number in host talk'],
    ['explanation', 'Flight 11 is the one to watch.', 'a number in host talk'],
    ['explanation', 'Three people were hurt.', 'a number in host talk'],
    ['explanation', 'Fünfundzwanzig Menschen wurden verletzt.', 'a number in host talk', 'de'],
    ['outlook', 'In October, prices went up.', 'a date in host talk'],
    ['explanation', 'Musk said: "We are ready to fly."', 'a quotation in host talk'],
    ['explanation', 'Musk nannte es „einen großen Tag“.', 'a quotation in host talk', 'de'],
    ['explanation', 'Tesla announced the robotaxi for city streets.', 'news in host talk, with no finding behind it'],
    ['explanation', 'According to the office, prices went up.', 'news in host talk, with no finding behind it'],
    ['greeting', 'Here is your 2 minute briefing, Ada.', 'names a length the listener did not choose'],
  ];
  for (const [kind, text, reason, language = 'en'] of goes) {
    const verdict = check(kind, text, [], { language, anchors: ['spacex'], names: ['Ada', 'pip'] });
    assert.equal(verdict.ok, false, text);
    assert.ok(verdict.reasons.includes(reason), `${text}: ${verdict.reasons.join('; ')}`);
  }
});

test('a quotation in a sourced line must be copied from the finding it cites, in any quotation marks', () => {
  const claimsById = index(monthly);
  assert.equal(check('finding', 'The office said prices “rose 0.4% in October”.', ['month'], { claimsById }).ok, true);
  for (const marked of ['„jumped sharply“', '»jumped sharply«', '‘jumped sharply’', '"jumped sharply"']) {
    assert.equal(check('finding', `The office said prices ${marked}.`, ['month'], { claimsById }).ok, false, marked);
  }
  // A quote translated from another language was not copied, so it is refused.
  const german = index(finding('de', 'Der Minister sagte: „Die Preise steigen zu schnell.“', { language: 'de' }));
  assert.equal(check('finding', 'The minister said: "Prices are rising too fast."', ['de'], { claimsById: german }).ok, false);
  // An apostrophe is not a quotation mark.
  assert.deepEqual(quotations('It\'s Ada’s ‘big’ day, she said "hello there".'), ['hello there', 'big']);
});

test('the date the feed gave a finding may be said with it', () => {
  const dated = index(finding('dated', 'SpaceX said Starship will fly again soon.', { published: '2026-12-03T09:00:00.000Z' }));
  assert.equal(check('finding', 'On December 3, 2026, SpaceX said Starship will fly again soon.', ['dated'], { claimsById: dated }).ok, true);
  assert.equal(check('finding', 'On December 4, SpaceX said Starship will fly again soon.', ['dated'], { claimsById: dated }).ok, false);
  assert.equal(check('finding', 'In November, SpaceX said Starship will fly again soon.', ['dated'], { claimsById: dated }).ok, false);
});

// Review 3.5, hole 6: the old gate skipped every year from 1900 to 2100.
// A year in a sourced line is now a number like any other.
test('a year in a finding line must come from the finding it cites, or from its date', () => {
  const history = index(finding('history', 'SpaceX first caught a Super Heavy booster with the tower arms in 2024.'));
  assert.equal(check('finding', 'SpaceX first caught a booster with the tower arms in 2024.', ['history'], { claimsById: history }).ok, true);
  const wrong = check('finding', 'SpaceX first caught a booster with the tower arms in 2019.', ['history'], { claimsById: history });
  assert.equal(wrong.ok, false);
  assert.ok(wrong.reasons.includes('number not in the findings it cites: 2019'), wrong.reasons.join('; '));
  const dated = index(finding('dated', 'SpaceX said Starship will fly again soon.', { published: '2026-12-03T09:00:00.000Z' }));
  assert.equal(check('finding', 'In 2026, SpaceX said Starship will fly again soon.', ['dated'], { claimsById: dated }).ok, true);
  assert.equal(check('finding', 'In 2025, SpaceX said Starship will fly again soon.', ['dated'], { claimsById: dated }).ok, false);
});

// Rework R2: a finding from an outlet that is not on the vetted list, and that
// the source judge could not vouch for, is kept but marked. A line that uses
// it must say whose report it is. This rule only removes lines.
test('a line that cites an unverified outlet must name that outlet', () => {
  const statement = 'Tesla showed the Cybercab robotaxi to reporters in Austin, the site reported.';
  const unverified = finding('tes', statement, { publication: 'Teslarati', source_url: 'https://www.teslarati.com/cybercab', source_key: 'teslarati.com', unverified_outlet: true });
  const claimsById = index(unverified, finding('bbc', statement));
  const said = text => check('finding', text, ['tes'], { claimsById });
  assert.equal(said('According to Teslarati, Tesla showed the Cybercab in Austin.').ok, true);
  assert.equal(said('Laut teslarati.com hat Tesla das Cybercab in Austin gezeigt.').ok, true);
  const bare = said('Tesla showed the Cybercab in Austin.');
  assert.equal(bare.ok, false);
  assert.deepEqual(bare.reasons, ['unverified outlet not named']);
  // A listed outlet needs no name, as before.
  assert.equal(check('finding', 'Tesla showed the Cybercab in Austin.', ['bbc'], { claimsById }).ok, true);
  // A longer name needs each of its words, not just one of them.
  const daily = finding('day', statement, { publication: 'The Daily Example', source_url: 'https://dailyexample.net/a', unverified_outlet: true });
  const byDaily = index(daily);
  assert.equal(check('finding', 'The Daily Example says Tesla showed the Cybercab.', ['day'], { claimsById: byDaily }).ok, true);
  assert.equal(check('finding', 'Example data shows Tesla showed the Cybercab.', ['day'], { claimsById: byDaily }).ok, false);
  // An account on a platform is named by its name or its handle.
  const post = finding('post', statement, { publication: 'Sawyer Merritt', source_url: 'https://x.com/SawyerMerritt/status/1', unverified_outlet: true });
  assert.equal(check('finding', 'Sawyer Merritt posted that Tesla showed the Cybercab.', ['post'], { claimsById: index(post) }).ok, true);
  assert.equal(check('finding', 'Tesla showed the Cybercab, a post says.', ['post'], { claimsById: index(post) }).ok, false);
  // The page is told which source is unverified.
  const { lines } = reviewBriefingScript([
    line('finding', 'According to Teslarati, Tesla showed the Cybercab in Austin.', ['tes']),
    line('finding', 'The BBC says Tesla showed the Cybercab in Austin.', ['bbc']),
  ], { claimsById, language: 'en', minutes: 3 });
  assert.deepEqual(lines.map(kept => kept.sources), [
    [{ url: 'https://www.teslarati.com/cybercab', publication: 'Teslarati', unverified: true }],
    [{ url: 'https://www.bbc.co.uk/news/bbc', publication: 'BBC' }],
  ]);
});

test('trimToMax removes host talk before facts, the outlook first, and keeps one fact', () => {
  const words = count => Array.from({ length: count }, () => 'word').join(' ');
  const lines = [
    line('greeting', 'Hi Ada.'),
    line('finding', words(30), ['a']),
    line('explanation', words(30)),
    line('outlook', words(30)),
    line('finding', words(30), ['b']),
    line('closer', 'Bye.'),
  ];
  // 123 words at 2.5 words a second is about 49 seconds.
  assert.deepEqual(trimToMax(lines, 45).map(kept => kept.kind), ['greeting', 'finding', 'explanation', 'finding', 'closer']);
  assert.deepEqual(trimToMax(lines, 30).map(kept => kept.kind), ['greeting', 'finding', 'finding', 'closer']);
  assert.deepEqual(trimToMax(lines, 15).map(kept => kept.kind), ['greeting', 'finding', 'closer']);
  assert.deepEqual(trimToMax(lines, 1).map(kept => kept.kind), ['greeting', 'finding', 'closer']);
});

test('host talk alone is not an answer: the listener hears that nothing could be verified', async () => {
  const { job } = await episodeWith({
    question: 'What is happening with SpaceX?',
    routes: { [spaceFeed('SpaceNews')]: rssOf([['Starship flies', 'https://spacenews.com/starship-flies', 'SpaceX said the Starship vehicle completed a flight test from the Texas coast after the countdown.']]) },
    writer: () => [
      line('greeting', 'Hi Ada, here is your briefing.'),
      line('explanation', 'SpaceX builds big rockets that can fly back and land again.'),
      line('outlook', 'The next thing to watch is how quickly the next flight comes.'),
    ],
  });
  assert.equal(job.status, 'done');
  assert.deepEqual(job.result.transcript.map(spoken => spoken.kind), ['closer']);
  assert.match(job.result.transcript[0].text, /I checked SpaceNews\. None of those outlets had a sentence I could verify/);
  assert.deepEqual(job.result.script_checks.sources_checked, []);
});

test('a German episode reads "2,7 Prozent" in the outlet\'s own language', async () => {
  const heise = loadTopicShelves().find(shelf => shelf.id === 'ai').outlets.find(outlet => outlet.name === 'heise').feeds[0];
  const { job, seen } = await episodeWith({
    question: 'Was gibt es Neues bei OpenAI?',
    language: 'de',
    routes: { [heise]: rssOf([['OpenAI wächst', 'https://www.heise.de/news/openai-umsatz', 'Der Umsatz von OpenAI stieg im Oktober um 2,7 Prozent, teilte das Unternehmen mit.']]) },
    writer: user => [
      line('greeting', 'Hallo Ada.'),
      line('finding', 'Der Umsatz von OpenAI stieg im Oktober um 2,7 Prozent.', [user.claims[0].id]),
      line('finding', 'Ein Jahr davor waren es 2,9 Prozent.', [user.claims[0].id]),
    ],
  });
  assert.equal(job.status, 'done');
  assert.equal(seen.writer.user.claims[0].source, 'heise');
  const said = job.result.transcript.map(spoken => spoken.text).join(' ');
  assert.match(said, /2,7 Prozent/);
  assert.doesNotMatch(said, /2,9/);
  assert.equal(job.result.script_checks.lines_dropped, 1);
});
