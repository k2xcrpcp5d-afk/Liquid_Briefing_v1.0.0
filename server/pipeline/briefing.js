// A topic briefing answers the question. Findings come from articles.
// The host then explains them in the listener's language. Stable background
// can be the model's own knowledge. A recent event, a number, or a quotation
// has to be in what we retrieved. Another subject is not filler.

import { mentions } from '../../checker/numbers.js';
import { hostOf, webAddress } from '../../checker/trust.js';

const STOP = new Set('what when where which while with from that this there about after before today yesterday tomorrow happened happening news week weeks last next your youre want know tell something anything please today heute nachrichten nieuw nieuws'.split(' '));

const HOSTS = {
  pip: 'Pip, a student before class. Short sentences, curious, explains a term the moment it appears.',
  tide: 'Tide, a markets host before the open. What moved, whether it was expected, and what it does to competitors. Never buy or sell advice.',
  flo: 'Flo, a shift lead. What is disrupted, where, for how long, and the workaround.',
  brook: 'Brook, a shop owner over coffee. What this does to costs, customers, and cash. No lecture.',
  rain: 'Rain, a parent on local radio. Calm, concrete, what it means at home.',
};

export function hostStyle(id) {
  return HOSTS[id] || HOSTS.pip;
}

// "What it means for competitors or the industry" fits a markets host and a
// shop owner. For Pip, Flo or Rain it only made the writer reach for it.
const INDUSTRY_HOSTS = new Set(['tide', 'brook']);

export function talksIndustry(id) {
  return INDUSTRY_HOSTS.has(id);
}

export function needsTopic(question) {
  const q = String(question || '').trim().toLowerCase().replace(/[.!?]+$/g, '');
  if (!q) return true;
  return /^(the news|news|headlines|what'?s new|whats new|what is new|was gibt es neues|was gibt's neues|nachrichten|het nieuws|nieuws|wat is er nieuw|what is happening|what'?s happening|was ist los|was passiert|wat gebeurt er)$/.test(q);
}

// Short words that are only grammar, even when a question starts with one in capitals.
const SHORT_STOP = new Set((
  'a an the and or but nor is are was were be been am do does did has had have can could will would may might must ' +
  'so if as at by for from in into of off on onto out over to up with via per than then that this what when who whom why how ' +
  'which all any some more most much many new news last next week day days year time now just also only very here there ' +
  'it its i me my we us our you your he him his she her they them their let lets tell give show get got go goes like same ' +
  'say says said look top big good best hi hey pip ' +
  'der die das den dem des ein eine und oder aber ist sind war gibt es er sie wir ihr ich du mir mich dir wie was wer wo ' +
  'wann mit von zu zum zur im am an auf aus bei für über nach vor neu neue los mal noch auch nur sehr gut bitte ' +
  'de het een en of maar is zijn er wat wie hoe waar met van naar op aan bij uit voor over door nu nog ook al wel niet ' +
  'geen ik je jij u we wij ze zij hij mij me ons hoi'
).split(' '));

// The words that name the subject. Long words count, as before. A short word
// (NASA, Mars, ECB, AI, EU) counts when it is written with a capital letter,
// so "is" or "news" never become the subject. "US", "IT" and "WHO" are names
// only in capitals, so they are kept in capitals and matched that way.
// short: false keeps only the long words (used for the text of findings).
export function topicAnchors(text, { short = true } = {}) {
  const anchors = new Set();
  for (const raw of String(text || '').split(/[^\p{L}\p{N}]+/u)) {
    const word = raw.toLowerCase();
    if (word.length < 2 || STOP.has(word)) continue;
    if (word.length > 4) { anchors.add(word); continue; }
    if (!short || !/\p{Lu}/u.test(raw)) continue;
    if (!SHORT_STOP.has(word)) anchors.add(word);
    else if (raw === raw.toUpperCase()) anchors.add(raw);
  }
  return [...anchors];
}

// mentions() moved into the checker, because the gate uses it too.
export { mentions };

// The subject is whatever was asked, plus the words in what we found about it.
// A shelf of rockets must not be required for a briefing to stay on topic.
export function topicWords(question, claims) {
  const words = new Set(topicAnchors(question));
  for (const claim of claims || []) {
    const blob = `${claim.statement || ''} ${claim.internal ? claim.internal.evidence_quote : ''}`;
    for (const word of topicAnchors(blob, { short: false })) words.add(word);
  }
  return [...words];
}

// The gate that decides which lines are spoken used to be here, as
// reviewBriefingLine(). It is now checker/briefing-gate.js, next to the other
// checks, so the attack tests run against it.

// The search answers in JSON, sometimes wrapped in a code fence. A prose answer
// is the model's own summary, not a source: it used to become a finding from
// "Web" with no link. Now it is logged and gives no finding.
export function articlesFromSearchText(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(body.slice(start, end + 1));
      if (Array.isArray(parsed.articles)) return parsed.articles;
    } catch { /* not JSON, so it is prose */ }
  }
  console.log('[briefing] web search answered in prose, so it gave no finding:', raw.slice(0, 300));
  return [];
}

// A quote becomes a finding only with an http(s) page to link to.
export function claimsFromQuotes(articles) {
  const claims = [];
  for (const article of articles || []) {
    const url = article && (article.url || article.permalink);
    if (!webAddress(url)) continue;
    const quotes = Array.isArray(article.quotes) ? article.quotes : [];
    for (const raw of quotes) {
      const quote = String(raw || '').trim();
      if (quote.length < 20 || quote.length > 600) continue;
      const id = `web_${claims.length}_${quote.slice(0, 24).replace(/\W+/g, '')}`;
      claims.push({
        claim_id: id,
        statement: quote,
        status: 'verified',
        source_url: url,
        publication: article.publisher || article.publication || hostOf(url),
        source_kind: 'article',
        // The gate reads the quote's numbers in this language ("2,7" is 2.7 in German).
        language: article.language || null,
        internal: { evidence_quote: quote },
      });
    }
  }
  return claims;
}

export function knowsTopic(question, listener) {
  return topicAnchors(question).some(word => mentions(listener, word));
}

// Past briefings are the memory. A shared word with today's question means
// this topic was already heard, so the host dives in instead of introducing it.
export function remember(question, history) {
  const anchors = topicAnchors(question);
  const rows = (Array.isArray(history) ? history : []).filter(row => row && row.question).slice(0, 8);
  const same = rows.filter(row => anchors.some(word => mentions(`${row.question} ${row.summary || ''}`, word)));
  return {
    returning: rows.length > 0,
    familiar: same.length > 0,
    earlier: same.slice(0, 3).map(row => ({
      question: String(row.question).slice(0, 200),
      summary: String(row.summary || '').slice(0, 280),
    })),
  };
}

// Free feeds are enough only when they actually mention the subject.
// "Cybercab" is not on the space or AI shelf, so four unrelated stories must not turn the search off.
export const ENOUGH_FINDINGS = 4;
export const SEARCH_BUDGET_MS = 8000;

export function findingsAbout(question, claims) {
  const anchors = topicAnchors(question);
  if (!anchors.length) return 0;
  return (claims || []).filter(claim => {
    const blob = `${claim.statement || ''} ${claim.internal ? claim.internal.evidence_quote : ''}`;
    return anchors.some(word => mentions(blob, word));
  }).length;
}

export function shouldSearch(question, claims) {
  return findingsAbout(question, claims) < ENOUGH_FINDINGS;
}

// Only an earlier briefing makes someone "returning". A topic in their profile
// means they follow it, and that is no reason to welcome them back: before,
// a first-time listener who follows SpaceX was told "welcome back".
export function memoryNote(question, history, listener) {
  const recalled = remember(question, history);
  const follows = knowsTopic(question, listener);
  const prior = recalled.earlier.map(row => `${row.question}${row.summary ? ` (${row.summary})` : ''}`).join(' | ');
  let note;
  if (!recalled.returning) {
    note = 'This is their first briefing. Say hello. Do not say welcome back.';
    note += follows ? ' They follow this topic, so keep the basics short.' : ' Introduce the topic.';
  } else if (recalled.familiar) {
    note = `Welcome them back. They already heard about this topic, so do not introduce it from scratch. Dive into what changed. Earlier: ${prior}`;
  } else {
    note = 'Welcome them back. This topic is new to them, so introduce it after the hello.';
    if (follows) note += ' It is in their profile, so keep the basics short.';
  }
  return { returning: recalled.returning, familiar: recalled.familiar, follows, earlier: recalled.earlier.length, note };
}

// How many findings the writer gets. Five headlines cannot fill three minutes
// without the model making up the rest, so the number grows with the length.
const FINDINGS_FOR_LENGTH = { short: 10, medium: 16, long: 24 };

export function findingsWanted(length) {
  return FINDINGS_FOR_LENGTH[length] || FINDINGS_FOR_LENGTH.short;
}

// A finding older than this is context, not news. The writer is told so.
export const FRESH_DAYS = 7;

function timeOf(claim) {
  const time = Date.parse((claim && claim.published) || '');
  return Number.isFinite(time) ? time : null;
}

// Newest first. A finding with no date goes after those with one, in the order it came.
export function newestFirst(claims) {
  return (claims || [])
    .map((claim, order) => ({ claim, order, time: timeOf(claim) }))
    .sort((a, b) => {
      if (a.time !== b.time) {
        if (a.time == null) return 1;
        if (b.time == null) return -1;
        return b.time - a.time;
      }
      return a.order - b.order;
    })
    .map(row => row.claim);
}

// Words that say little about which story a finding belongs to.
const STORY_STOP = new Set((
  'announced announces reported reports report according statement statements officials official company companies government ' +
  'percent million millions billion billions thousand people would could should their there these those about after before ' +
  'between during against because through under while years first second third other another where which latest update updates ' +
  'breaking video watch live expected planned plans monday tuesday wednesday thursday friday saturday sunday january february ' +
  'march april june july august september october november december ' +
  'prozent millionen milliarden berichtet berichten sagte erklärte unternehmen regierung heute gestern montag dienstag mittwoch ' +
  'donnerstag freitag samstag sonntag zwischen nachdem wieder schon procent miljoen miljard volgens vandaag gisteren maandag ' +
  'dinsdag woensdag donderdag vrijdag zaterdag zondag tussen nadat'
).split(' '));

// Names (a capital letter, three letters or more) and long words, without
// the words of the question: every finding shares those, so they say nothing
// about which story it is.
function storyWords(text, skip) {
  const words = new Set();
  for (const raw of String(text || '').split(/[^\p{L}\p{N}]+/u)) {
    const word = raw.toLowerCase();
    if (word.length < 3 || skip.has(word) || STOP.has(word) || SHORT_STOP.has(word) || STORY_STOP.has(word)) continue;
    if (word.length >= 6 || /^\p{Lu}/u.test(raw)) words.add(word);
  }
  return words;
}

// Simple story groups, in code: two findings that share at least two names or
// long words are one story, and so is anything joined to either of them.
// Returns one key per finding: s1, s2, ... in the order the stories first appear.
export function storyKeys(claims, question = '') {
  const skip = new Set(topicAnchors(question).map(word => word.toLowerCase()));
  const words = (claims || []).map(claim => storyWords(`${claim.statement || ''} ${claim.internal ? claim.internal.evidence_quote : ''}`, skip));
  const parent = words.map((_, i) => i);
  const root = i => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < words.length; i += 1) {
    for (let j = i + 1; j < words.length; j += 1) {
      let shared = 0;
      for (const word of words[j]) if (words[i].has(word)) shared += 1;
      if (shared >= 2) parent[root(j)] = root(i);
    }
  }
  const names = new Map();
  return words.map((_, i) => {
    const group = root(i);
    if (!names.has(group)) names.set(group, `s${names.size + 1}`);
    return names.get(group);
  });
}

// What the writer gets: newest first, a story_key per finding, and old
// findings marked as background.
export function briefingMaterial(claims, question, now = Date.now()) {
  const ordered = newestFirst(claims);
  const keys = storyKeys(ordered, question);
  return ordered.map((claim, i) => {
    const time = timeOf(claim);
    return { ...claim, story_key: keys[i], background: time != null && now - time > FRESH_DAYS * 24 * 60 * 60 * 1000 };
  });
}

// Feed text is the finding. No second model call to rephrase it into a quote.
export function claimsFromItems(items) {
  const claims = [];
  for (const item of items || []) {
    const quote = String(item.text_content || '').trim().slice(0, 500);
    if (quote.length < 40) continue;
    claims.push({
      // Posts get their own prefix, so a post's id never equals a feed item's.
      claim_id: `${item.source_kind === 'social' ? 'post' : 'feed'}_${claims.length}_${quote.slice(0, 18).replace(/\W+/g, '')}`,
      statement: quote,
      status: 'verified',
      source_url: item.permalink || '',
      // Google News: the outlet's own address, which the trusted-domain door checks.
      publisher_url: item.publisher_url || null,
      publication: item.publication || 'Web',
      source_kind: item.source_kind || 'article',
      account: item.account || null,
      // The outlet's language. The gate reads the finding's numbers in it.
      language: item.language || null,
      // When the outlet published it, from the feed. The writer gets findings newest first.
      published: item.published || null,
      // A Google News headline is all we have of that article. The writer may say no more.
      headline_only: Boolean(item.headline_only),
      internal: { evidence_quote: quote },
    });
  }
  return claims;
}

export function askCopy(language) {
  if (language === 'de') return 'Worüber soll dieses Briefing gehen? Nenn mir ein Thema.';
  if (language === 'nl') return 'Waar moet deze briefing over gaan? Noem een onderwerp.';
  return 'What should this briefing be about? Name a topic.';
}
