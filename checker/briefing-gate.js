// The gate on the live path: it decides which lines of the writer's script are
// spoken. It used to be reviewBriefingLine() in server/pipeline/briefing.js.
// There the attack tests never reached it, and it was much looser than the rest
// of the checker. Every rule here can only remove a line or a repeated sentence.
// None adds or rewrites a fact, and none asks a model.
//
// Two kinds of line:
// - A sourced line cites findings (claim_ids). Its numbers, months and
//   quotations must be in the findings that line cites, each finding read in
//   its own language. A finding whose page was read includes the key
//   paragraphs of its article.
// - Host talk (greeting, explanation, outlook, closer, transition) cites
//   nothing. So it may not report news: no numbers, no dates, no quotations,
//   and no fresh event ("announced", "resigned", "fired") told about someone.
//   Plain definitions and transitions stay.

import { close, extractNumbers, mentions, norm } from './numbers.js';
import { hasAdvice, monthsIn } from './validate.js';
import { siteOf, sourceKey } from './trust.js';
import { socialLineAttributes } from '../server/pipeline/social.js';

// The host's own words. Such a line cites nothing, so it may say nothing new.
// Every other kind (finding, story, answer, background...) must cite a finding.
export const HOST_KINDS = new Set(['greeting', 'explanation', 'outlook', 'closer', 'transition', 'explainer', 'personal', 'hook', 'reaction', 'signoff']);

// Hello and goodbye frame the episode. The cap on host talk neither counts nor removes them.
export const FRAME_KINDS = new Set(['greeting', 'closer', 'signoff']);

// At most this share of the words between hello and goodbye may be host talk.
// The review says to start at about 40% and tune it by listening.
export const MAX_UNSOURCED_SHARE = 0.4;

// A sentence this short ("Mr.", "Okay.") is not checked for repeats.
const REPEAT_MIN_WORDS = 4;

const LANGUAGES = ['en', 'de', 'nl', 'fr', 'es', 'it'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// ---------- Length: a line may name only the length the listener chose ----------

const MINUTE_WORDS = [
  [10, ['10', 'ten', 'tien', 'zehn']],
  [5, ['5', 'five', 'vijf', 'fünf', 'fuenf']],
  [3, ['3', 'three', 'drie', 'drei']],
  [2, ['2', 'two', 'twee', 'zwei']],
  [1, ['1', 'one', 'een', 'ein']],
];

// null when the line does not name a length. 10 is checked before 1 so "10" is not read as "1".
export function statedMinutes(text) {
  const n = String(text || '').toLowerCase();
  if (!/(minute|minuten|minuut)/.test(n)) return null;
  for (const [minutes, words] of MINUTE_WORDS) {
    if (words.some(word => new RegExp(`\\b${word}\\b`, 'i').test(n))) return minutes;
  }
  return null;
}

// A line may stay silent about length. If it names one, it has to be the button the listener pressed.
export function lengthMentionOk(text, minutes) {
  const said = statedMinutes(text);
  return said == null || said === minutes;
}

// "Your 3-minute briefing" is about the episode, not news. It is taken out
// before host talk is searched for numbers.
function withoutLengthMention(text, minutes) {
  const row = MINUTE_WORDS.find(([value]) => value === minutes);
  if (!row) return text;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${row[1].join('|')})[\\s-]*(minuten|minutes|minute|minuut|min)(?=$|[^\\p{L}\\p{N}])`, 'giu');
  return text.replace(re, '$1 ');
}

// ---------- Sourced lines ----------

// A finding is read in its own language. One without a known language is read
// in the episode's language.
function languageOf(claim, fallback) {
  const code = String((claim && claim.language) || '').toLowerCase().slice(0, 2);
  return LANGUAGES.includes(code) ? code : fallback;
}

// What a finding says: its statement, its quote, and, when its page was read
// (server/pipeline/article.js), the key paragraphs of the article itself.
function evidenceOf(claim) {
  return [claim.statement, claim.internal && claim.internal.evidence_quote, claim.evidence_quote, claim.article_text].filter(Boolean).join(' \n ');
}

// The date the feed gave a finding is part of that finding, so "on 3 December" may use it.
function dateOf(claim) {
  const time = Date.parse((claim && claim.published) || '');
  if (!Number.isFinite(time)) return null;
  const day = new Date(time);
  return { numbers: [day.getUTCDate(), day.getUTCFullYear()], month: MONTHS[day.getUTCMonth()] };
}

// Numbers and clock times in a line that are not in the findings it cites.
// Values are compared after scale words, so 59 million is not 59 billion.
// "2,7" is 2.7 in German and Dutch. In English it cannot be read, so it is refused.
function unsupportedNumbers(text, language, cited) {
  const line = extractNumbers(text, language);
  const values = [];
  const times = new Set();
  for (const claim of cited) {
    const read = extractNumbers(evidenceOf(claim), languageOf(claim, language));
    for (const number of read.nums) values.push(number.v);
    for (const time of read.times) times.add(time);
    const date = dateOf(claim);
    if (date) values.push(...date.numbers);
  }
  return [
    ...line.unparsed,
    ...line.nums.filter(number => !values.some(value => close(value, number.v))).map(number => number.tok),
    ...line.times.filter(time => !times.has(time)),
  ];
}

function unsupportedMonths(text, cited) {
  const said = monthsIn(text);
  if (!said.length) return [];
  const known = new Set(cited.flatMap(claim => monthsIn(evidenceOf(claim))));
  for (const claim of cited) {
    const date = dateOf(claim);
    if (date) known.add(date.month);
  }
  return said.filter(month => !known.has(month));
}

// Quoted words in any of the usual marks: "…", “…”, „…“, »…«, «…», ‘…’ and ‚…‘.
// A plain apostrophe (it's, Ada's) is not a quotation mark.
export function quotations(text) {
  const spans = [];
  for (const match of norm(text).matchAll(/"([^"]+)"/g)) spans.push(match[1].trim());
  for (const match of String(text || '').matchAll(/[‘‚]([^‘’‚]+)[’‘]/g)) spans.push(norm(match[1]));
  return spans.filter(Boolean);
}

function sourcedProblems(text, cited, language) {
  const reasons = [];
  const numbers = unsupportedNumbers(text, language, cited);
  if (numbers.length) reasons.push(`number not in the findings it cites: ${numbers.join(', ')}`);
  const months = unsupportedMonths(text, cited);
  if (months.length) reasons.push(`month not in the findings it cites: ${months.join(', ')}`);
  // A direct quote must be copied from what the line cites. A quote in another
  // language than its source is not copied, so it is refused too.
  const evidence = norm(cited.map(evidenceOf).join(' \n '));
  if (quotations(text).some(span => !evidence.includes(norm(span)))) reasons.push('quotation not in the findings it cites');
  // A post is the account speaking, not a fact we checked ourselves.
  for (const claim of cited) {
    if (claim.source_kind === 'social' && !socialLineAttributes(text, claim.account || claim.publication)) reasons.push('social post stated as fact');
  }
  // An outlet that nobody vetted is named in the line, so the listener knows
  // whose report it is: "according to Teslarati".
  for (const claim of cited) {
    if (claim.unverified_outlet && !namesOutlet(text, claim)) reasons.push('unverified outlet not named');
  }
  return reasons;
}

// ---------- Outlets the list does not vouch for ----------

// Words that do not tell one outlet from another.
const NAME_FILLER = new Set('the and der die das den dem des het een und von van for les las los del'.split(' '));

function lowerPlain(text) {
  return norm(text).toLowerCase();
}

// The phrase as whole words: "times" is not in "sometimes".
function hasPhrase(said, phrase) {
  if (!phrase) return false;
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(said);
}

// The site's own name: teslarati for teslarati.com, example for news.example.co.uk,
// and the account for a platform page (someone for x.com/someone).
function siteLabel(claim) {
  const key = String(claim.source_key || sourceKey(claim.publisher_url || claim.source_url) || '').toLowerCase();
  if (!key) return '';
  if (key.includes('/')) return key.split('/').at(-1);
  return siteOf(key).split('.')[0];
}

// True when the line names the outlet of a finding: its whole name, every
// distinctive word of its name, or its site's own name.
export function namesOutlet(text, claim) {
  const said = lowerPlain(text);
  for (const raw of [claim && claim.publication, claim && claim.account]) {
    const name = lowerPlain(raw);
    if (name.length < 2) continue;
    if (hasPhrase(said, name)) return true;
    const words = name.split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !NAME_FILLER.has(word));
    if (words.length && words.every(word => hasPhrase(said, word))) return true;
  }
  const label = claim ? siteLabel(claim) : '';
  return label.length >= 3 && hasPhrase(said, label);
}

// ---------- Host talk ----------

// Number words. "One", "ein" and "een" are left out: they are also "a" or "the one to watch".
const NUMBER_WORDS = new Set((
  'two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen ' +
  'twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million millions billion billions trillion trillions dozen dozens percent ' +
  'zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn ' +
  'zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig hundert hunderte tausend tausende millionen milliarde milliarden billionen prozent dutzend ' +
  'twee drie vier vijf zes zeven acht negen tien elf twaalf dertien veertien vijftien zestien zeventien achttien negentien ' +
  'twintig dertig veertig vijftig zestig zeventig tachtig negentig honderd honderden duizend duizenden miljoen miljoenen miljard miljarden biljoen procent dozijn'
).split(' '));
// German and Dutch write tens and ones as one word: fünfundzwanzig, vijfentwintig.
const JOINED_NUMBER = /^\p{L}+(und|en)(zwanzig|dreißig|vierzig|fünfzig|sechzig|siebzig|achtzig|neunzig|twintig|dertig|veertig|vijftig|zestig|zeventig|tachtig|negentig)$/u;

// Verbs that report a fresh event: past tense and participles, plus "says".
const EVENT_WORDS = new Set((
  'announced announces launched resigned said says fired sacked ousted quit elected appointed hired killed died injured wounded arrested charged convicted ' +
  'sentenced sued fined banned blocked approved rejected vetoed signed voted won lost defeated closed opened rose fell jumped surged soared plunged slumped ' +
  'tumbled climbed dropped crashed collapsed exploded landed unveiled revealed released published reported confirmed denied admitted warned claimed accused ' +
  'agreed bought sold acquired merged invested raised hiked slashed delayed postponed cancelled canceled scrubbed struck attacked invaded bombed evacuated ' +
  'filed posted tweeted ordered demanded threatened promised pledged completed introduced presented ' +
  'angekündigt kündigte gestartet startete zurückgetreten trat sagte sagt gesagt erklärte entlassen entließ gefeuert gewählt wählte ernannt getötet tötete ' +
  'gestorben starb verletzt verhaftet festgenommen angeklagt verurteilt verklagt verboten genehmigt abgelehnt unterzeichnet unterschrieb gewann gewonnen ' +
  'verlor verloren schloss geschlossen eröffnet öffnete stieg gestiegen fiel sank gesunken explodierte explodiert landete gelandet abgestürzt stürzte ' +
  'vorgestellt enthüllt veröffentlicht veröffentlichte berichtete berichtet bestätigte bestätigt dementierte warnte gewarnt kaufte gekauft verkaufte verkauft ' +
  'übernahm übernommen kürzte gekürzt erhöhte erhöht senkte gesenkt verschoben abgesagt angegriffen ' +
  'aangekondigd kondigde gelanceerd lanceerde afgetreden trad zei gezegd zegt ontslagen ontsloeg gekozen koos benoemd gedood doodde overleden overleed ' +
  'gewond gearresteerd opgepakt aangeklaagd veroordeeld goedgekeurd afgewezen ondertekend tekende gesloten sloot geopend opende steeg gestegen daalde ' +
  'gedaald ontplofte ontploft landde geland neergestort onthuld onthulde gepubliceerd publiceerde meldde gemeld bevestigde bevestigd ontkende waarschuwde ' +
  'gewaarschuwd kocht gekocht overgenomen verhoogd verhoogde verlaagd verlaagde uitgesteld afgelast aangevallen'
).split(' '));
// "According to the office" reports news too. "Laut" and "volgens" only count
// before a source ("laut Polizei", "volgens de minister"), not in "volgens mij".
const EVENT_PHRASES = [
  /\b(according to|stepped down)\b/i,
  /(^|[^\p{L}])[Ll]aut (dem|der|den|einem|einer|\p{Lu})/u,
  /(^|[^\p{L}])[Vv]olgens (de|het|een|\p{Lu})/u,
];
// "is launched when", "wird gestartet", "wordt gelanceerd": how something works, not an event.
const PRESENT_PASSIVE = {
  en: new Set(['is', 'are', 'be', 'being', 'get', 'gets', 'getting']),
  de: new Set(['wird', 'werden']),
  nl: new Set(['wordt', 'worden']),
};
// Things hosts say that contain an event verb but report nothing.
const HOST_IDIOMS = /\b(that said|having said that|as (i|we) (have |had |just |already )?said|like i said|(you|i|we) (just |already )?(said|told)|needless to say|so-called|kurz gesagt|anders gesagt|wie gesagt|ehrlich gesagt|einfach gesagt|zoals gezegd|eerlijk gezegd|anders gezegd|kort gezegd|zogezegd)\b/gi;

// When it happened. With an event verb, these make a line news even with no name in it.
const FRESH_TIME = new Set((
  'yesterday today tonight monday tuesday wednesday thursday friday saturday sunday ' +
  'gestern vorgestern heute montag dienstag mittwoch donnerstag freitag samstag sonntag ' +
  'gisteren eergisteren vandaag vanochtend vanmorgen vanavond maandag dinsdag woensdag donderdag vrijdag zaterdag zondag'
).split(' '));
const FRESH_PHRASES = /\b(this (morning|afternoon|evening|week)|last (night|week)|earlier today|just now|diese woche|letzte woche|deze week|vorige week)\b/i;

// Who usually does things in the news, written in lower case.
const ACTOR_WORDS = new Set((
  'government minister ministers ministry president chancellor premier officials official police court judge prosecutors agency regulator regulators ' +
  'authorities authority party company companies firm firms startup bank union army military spokesperson spokesman spokeswoman ceo chief board council ' +
  'parliament congress senate committee commission investors analysts economists scientists researchers team club office ' +
  'regierung ministerin ministerium präsident präsidentin kanzler kanzlerin behörde behörden polizei gericht richter staatsanwaltschaft partei unternehmen ' +
  'konzern firma gewerkschaft armee militär sprecher sprecherin chef chefin vorstand parlament bundestag kommission anleger analysten ökonomen forscher verein amt ' +
  'regering kabinet ministerie politie rechter rechtbank justitie partij bedrijf bedrijven vakbond leger woordvoerder topman topvrouw bestuur raad ' +
  'kamer commissie beleggers analisten economen onderzoekers'
).split(' '));
// Words that often start a sentence with a capital without being a name.
const STARTERS = new Set((
  'the a an this that these those it its there here so and but or now then well yes no okay ok hi hello hey morning good evening welcome today tonight ' +
  'quick let lets i we you he she they what why how when where who which if as in on at for with from by after before since while once just also still ' +
  'even some many most all both each every not nothing nobody more less next last first finally meanwhile overall put think remember imagine picture ' +
  'der die das ein eine einer es er sie wir ihr ich du man dies diese dieser dieses und aber oder nun jetzt dann hallo guten morgen willkommen heute kurz ' +
  'also wie was warum wann wo wer wenn als im am an auf für mit von nach vor seit während noch auch schon nur mehr zuerst schließlich stell denk ' +
  'de het een dit dat deze er hier zo en maar of nu dan hoi goedemorgen welkom vandaag kort wat waarom hoe wanneer waar wie op aan voor met van na ' +
  'sinds tijdens nog ook al alleen meer eerst je jij u wij ze zij hij stel denk'
).split(' '));
const COMMON_CAPS = new Set(['i', 'ok', 'tv']);

function splitWords(text) {
  return String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// A name, a group that acts in the news, or the subject of the question.
// The listener's and the host's names do not count.
function namesSomeone(text, anchors, ignore) {
  if (anchors.some(word => !ignore.has(String(word).toLowerCase()) && mentions(text, word))) return true;
  for (const sentence of String(text || '').split(/(?<=[.!?:;])\s+/)) {
    const words = sentence.split(/[^\p{L}\p{N}'’]+/u).filter(Boolean);
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i].replace(/['’]s?$/u, '');
      const lower = word.toLowerCase();
      if (!lower || ignore.has(lower) || COMMON_CAPS.has(lower)) continue;
      if (ACTOR_WORDS.has(lower)) return true;
      if (!/^\p{Lu}/u.test(word)) continue;
      if (i === 0 && STARTERS.has(lower)) continue;
      // A capital inside a sentence is a name (in German, any noun). So is a
      // capitalised first word that is not a common one: "SpaceX fired...".
      return true;
    }
  }
  return false;
}

function hostTalkProblem(text, { language, minutes, anchors, ignore }) {
  let plain = minutes ? withoutLengthMention(String(text), minutes) : String(text);
  plain = plain.replace(HOST_IDIOMS, ' ');
  const words = splitWords(plain);
  if (/\p{N}/u.test(plain) || words.some(word => NUMBER_WORDS.has(word) || JOINED_NUMBER.test(word)) || /\bper ?cent\b/i.test(plain)) {
    return 'a number in host talk';
  }
  if (monthsIn(plain).length) return 'a date in host talk';
  // One quoted word is a term: a "booster". Two or more words are a quotation.
  if (quotations(plain).some(span => span.split(/\s+/).length > 1)) return 'a quotation in host talk';
  // "is launched when..." describes how something works. With a time word
  // ("the port is closed today") it is news again.
  const generic = PRESENT_PASSIVE[language] || PRESENT_PASSIVE.en;
  let event = EVENT_PHRASES.some(phrase => phrase.test(plain));
  let describes = false;
  words.forEach((word, i) => {
    if (!EVENT_WORDS.has(word)) return;
    if (i > 0 && generic.has(words[i - 1])) describes = true;
    else event = true;
  });
  if (!event && !describes) return '';
  const fresh = words.some(word => FRESH_TIME.has(word)) || FRESH_PHRASES.test(plain);
  if (fresh || (event && namesSomeone(plain, anchors, ignore))) return 'news in host talk, with no finding behind it';
  return '';
}

// ---------- One line ----------

// line: { kind, text, claim_ids }
// claimsById: the findings that passed the trusted-domain door.
// language: the episode's language. minutes: the length the listener chose.
// anchors: words that name the subject. names: the listener's and the host's names.
export function reviewBriefingLine(line, { claimsById = {}, language = 'en', minutes = null, anchors = [], names = [] } = {}) {
  const text = String((line && line.text) || '').replace(/\s+/g, ' ').trim();
  const kind = String((line && line.kind) || 'story');
  const asked = Array.isArray(line && line.claim_ids) ? line.claim_ids : [];
  const ids = [...new Set(asked.filter(id => claimsById[id] && claimsById[id].status !== 'rejected'))];
  const reasons = [];
  if (!text) reasons.push('empty line');
  else {
    if (hasAdvice(text)) reasons.push('sounds like investment advice');
    if (minutes && !lengthMentionOk(text, minutes)) reasons.push('names a length the listener did not choose');
    if (ids.length) reasons.push(...sourcedProblems(text, ids.map(id => claimsById[id]), language));
    else if (!HOST_KINDS.has(kind)) reasons.push(asked.length ? 'cites no valid finding' : 'cites no finding');
    else {
      const ignore = new Set(names.map(name => String(name || '').toLowerCase()).filter(Boolean));
      const problem = hostTalkProblem(text, { language, minutes, anchors, ignore });
      if (problem) reasons.push(problem);
    }
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)], claim_ids: ids, kind, sourced: ids.length > 0, text };
}

// ---------- The whole script ----------

function sentencesOf(text) {
  return String(text || '').split(/(?<=[.!?…])\s+/).map(sentence => sentence.trim()).filter(Boolean);
}

function wordsIn(text) {
  return String(text || '').split(/\s+/).filter(Boolean).length;
}

// The share of words between hello and goodbye that cite nothing.
export function unsourcedShare(lines) {
  const body = (lines || []).filter(line => !FRAME_KINDS.has(line.kind));
  const total = body.reduce((sum, line) => sum + wordsIn(line.text), 0);
  if (!total) return 0;
  const unsourced = body.filter(line => !(line.claim_ids || []).length).reduce((sum, line) => sum + wordsIn(line.text), 0);
  return unsourced / total;
}

// Checks each line, then the script as a whole:
// - no sentence is said twice,
// - host talk is at most MAX_UNSOURCED_SHARE of the body. The outlook goes
//   first, then other host talk, the last line first.
// Returns the lines to speak, with the links of the findings they cite.
export function reviewBriefingScript(lines, options = {}) {
  const claimsById = options.claimsById || {};
  const kept = [];
  const dropped = [];
  const said = new Set();
  for (const line of Array.isArray(lines) ? lines : []) {
    const verdict = reviewBriefingLine(line, options);
    if (!verdict.ok) {
      dropped.push({ kind: verdict.kind, text: verdict.text, reasons: verdict.reasons });
      continue;
    }
    // A sentence already said is taken out. If nothing new is left, the line goes.
    const sentences = sentencesOf(verdict.text);
    const fresh = sentences.filter(sentence => {
      if (wordsIn(sentence) < REPEAT_MIN_WORDS) return true;
      const key = norm(sentence).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (said.has(key)) return false;
      said.add(key);
      return true;
    });
    if (fresh.length < sentences.length && !fresh.some(sentence => wordsIn(sentence) >= REPEAT_MIN_WORDS)) {
      dropped.push({ kind: verdict.kind, text: verdict.text, reasons: ['repeats what was already said'] });
      continue;
    }
    const sources = [];
    for (const id of verdict.claim_ids) {
      const claim = claimsById[id];
      if (sources.some(source => source.url === claim.source_url)) continue;
      // The page marks a source that is not on the vetted list.
      sources.push({ url: claim.source_url, publication: claim.publication, ...(claim.unverified_outlet ? { unverified: true } : {}) });
    }
    kept.push({ kind: verdict.kind, text: fresh.join(' '), claim_ids: verdict.claim_ids, sources });
  }
  const hostTalk = line => !(line.claim_ids || []).length && !FRAME_KINDS.has(line.kind);
  while (unsourcedShare(kept) > MAX_UNSOURCED_SHARE) {
    let index = kept.findLastIndex(line => hostTalk(line) && line.kind === 'outlook');
    if (index < 0) index = kept.findLastIndex(hostTalk);
    if (index < 0) break;
    const [line] = kept.splice(index, 1);
    dropped.push({ kind: line.kind, text: line.text, reasons: ['more host talk than the facts allow'] });
  }
  return { lines: kept, dropped, unsourced_share: Math.round(unsourcedShare(kept) * 100) / 100 };
}
