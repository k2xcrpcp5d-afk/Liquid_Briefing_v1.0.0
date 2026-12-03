// A topic briefing answers the question. Findings come from articles.
// The host then explains them in the listener's language. Stable background
// can be the model's own knowledge. A recent event, a number, or a quotation
// has to be in what we retrieved. Another subject is not filler.

import { extractNumbers } from '../../checker/numbers.js';
import { hasAdvice } from '../../checker/validate.js';
import { hostOf, webAddress } from '../../checker/trust.js';
import { socialLineAttributes } from './social.js';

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

// Does the text name this anchor? A long anchor may sit inside a longer word
// (rocket in rockets, klima in klimawandel). A short one must be a word of its
// own, so "ai" is not found in "said" and "eu" is not found in "Europe".
export function mentions(text, anchor) {
  const word = String(anchor || '');
  if (!word) return false;
  const exactCase = word !== word.toLowerCase();
  const haystack = exactCase ? String(text || '') : String(text || '').toLowerCase();
  if (!exactCase && word.length > 4) return haystack.includes(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(haystack);
}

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

function otherSubject(text) {
  return /\b(today|yesterday|tomorrow|announced|launched|elected|resigned|demanded|bought|killed|closed|opened|rose|fell|voted)\b/i.test(text);
}

function quotedSpans(text) {
  const spans = [];
  const re = /["“]([^"”]{15,})["”]/g;
  let match;
  while ((match = re.exec(text))) spans.push(match[1]);
  return spans;
}

function poolNumbers(claims) {
  const nums = [];
  for (const claim of claims) {
    const blob = `${claim.statement || ''} ${claim.internal ? claim.internal.evidence_quote : ''} ${claim.evidence_quote || ''}`;
    nums.push(...extractNumbers(blob, 'en').nums);
  }
  return nums;
}

function numberMissing(text, pool) {
  const nums = extractNumbers(text, 'en').nums.filter(n => !n.isYear);
  return nums.filter(n => !pool.some(p => p.v === n.v || p.raw === n.raw || p.tok === n.tok));
}

// A line stays if its numbers and quotations are in the findings, and it is
// either about the asked topic or stable explanation with no fresh event.
export function reviewBriefingLine(line, { claimsById = {}, anchors = [], claims = [] } = {}) {
  const text = String(line.text || '').trim();
  const kind = line.kind || 'story';
  const ids = [...new Set((line.claim_ids || []).filter(id => claimsById[id] && claimsById[id].status !== 'rejected'))];
  const reasons = [];
  if (!text) return { ok: true, reasons, claim_ids: ids, kind };
  if (hasAdvice(text)) reasons.push('sounds like investment advice');

  // Any finding may supply a number. One bad figure used to delete the whole
  // paragraph, which left only the hello, about five seconds of audio.
  const pool = poolNumbers(claims.length ? claims : ids.map(id => claimsById[id]).filter(Boolean));
  const pieces = text.split(/(?<=[.!?])\s+/).filter(sentence => numberMissing(sentence, pool).length === 0);
  const keptText = pieces.join(' ').trim();
  if (!keptText) reasons.push('number not in the findings');
  else if (keptText !== text) reasons.push('dropped a sentence whose number was not in the findings');

  const evidence = (ids.length ? ids.map(id => claimsById[id]) : claims).map(claim => (
    `${claim.statement || ''} ${claim.internal ? claim.internal.evidence_quote : ''} ${claim.evidence_quote || ''}`
  )).join(' ').toLowerCase();
  for (const span of quotedSpans(text)) {
    if (!evidence.includes(span.toLowerCase())) reasons.push('quotation was not in the findings');
  }
  for (const id of ids) {
    const claim = claimsById[id];
    if (claim.source_kind === 'social' && !socialLineAttributes(text, claim.account || claim.publication)) {
      reasons.push('social post stated as fact');
    }
  }

  const touched = anchors.length === 0 || anchors.some(word => mentions(text, word));
  // A different subject, told as news, with no link to the question. The host's
  // own explanation and outlook stay, as long as they do not do that.
  if (!ids.length && !touched && otherSubject(text) && kind !== 'greeting' && kind !== 'closer') reasons.push('another topic');

  const showSource = ids.length > 0 && kind !== 'explanation' && kind !== 'greeting' && kind !== 'closer' && kind !== 'outlook';
  const blocking = reasons.filter(reason => !reason.startsWith('dropped a sentence'));
  return {
    ok: blocking.length === 0 && Boolean(keptText),
    reasons: [...new Set(reasons)],
    claim_ids: ids,
    kind,
    showSource,
    text: keptText || text,
  };
}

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

export function memoryNote(question, history, listener) {
  const recalled = remember(question, history);
  const familiar = recalled.familiar || knowsTopic(question, listener);
  const prior = recalled.earlier.map(row => `${row.question}${row.summary ? ` (${row.summary})` : ''}`).join(' | ');
  let note;
  if (!recalled.returning && !familiar) note = 'This is their first briefing. Say hello. Do not say welcome back. Introduce the topic.';
  else if (familiar) note = `Welcome them back. They already heard about this topic, so do not introduce it from scratch. Dive into what changed. Earlier: ${prior || 'the topic is in their profile.'}`;
  else note = 'Welcome them back. This topic is new to them, so introduce it after the hello.';
  return { returning: recalled.returning, familiar, earlier: recalled.earlier.length, note };
}

// Feed text is the finding. No second model call to rephrase it into a quote.
export function claimsFromItems(items) {
  const claims = [];
  for (const item of items || []) {
    const quote = String(item.text_content || '').trim().slice(0, 500);
    if (quote.length < 40) continue;
    claims.push({
      claim_id: `feed_${claims.length}_${quote.slice(0, 18).replace(/\W+/g, '')}`,
      statement: quote,
      status: 'verified',
      source_url: item.permalink || '',
      // Google News: the outlet's own address, which the trusted-domain door checks.
      publisher_url: item.publisher_url || null,
      publication: item.publication || 'Web',
      source_kind: item.source_kind || 'article',
      account: item.account || null,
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
