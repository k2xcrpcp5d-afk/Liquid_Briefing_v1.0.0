// A typed question becomes one episode of the length the listener asked for.
// A 3 minute request has to land between 170 and 200 seconds.
// News is searched on the open web and on three feeds. A sentence is spoken
// only when its quote was found in an article we actually read.

import crypto from 'node:crypto';
import { validateClaims } from '../../checker/validate.js';
import { reviewSegment } from '../../checker/gate.js';
import { loadFeeds, loadSearch, pickArticles, readPage } from './rss.js';
import { extractClaims, searchWeb, writeScript } from './openai.js';
import { speak } from './voice.js';

const WPS = 2.5;
const NONE = {
  en: 'I could not check a source for that question.',
  de: 'Dafuer konnte ich keine Quelle pruefen.',
  nl: 'Daarvoor kon ik geen bron controleren.',
};

export function hasModelKeys() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.ELEVENLABS_API_KEY);
}

// short is the 3 minute button. The listener asked for that length, so the
// spoken result has to land in this band, not a single sentence.
export function lengthBand(length) {
  if (length === 'medium') return { min: 280, max: 320 };
  if (length === 'long') return { min: 540, max: 640 };
  return { min: 170, max: 200 };
}

function wordCount(text) {
  return String(text || '').split(/\s+/).filter(Boolean).length;
}
function secondsOf(text) {
  return wordCount(text) / WPS;
}
function scriptText(lines) {
  return lines.map(line => line.text).join(' ');
}
function setStage(job, stage, progress) {
  job.stage = stage;
  job.progress = progress;
}

function gate(lines, byId) {
  const kept = [];
  for (const line of lines) {
    const verdict = reviewSegment({
      kind: line.kind || 'story',
      text: line.text,
      claim_ids: line.claim_ids || [],
    }, byId);
    if (!verdict.ok) continue;
    kept.push({
      kind: line.kind || 'story',
      text: String(line.text || '').trim(),
      claim_ids: verdict.claim_ids,
      sources: sourcesFor(verdict.claim_ids, byId, line.sources),
    });
  }
  return kept.filter(line => line.text);
}

function sourcesFor(ids, byId, fallback) {
  const fromClaims = ids.map(id => byId[id]).filter(Boolean).map(claim => ({
    url: claim.source_url,
    publication: claim.publication,
  }));
  return fromClaims.length ? fromClaims : (fallback || []);
}

function fallbackLines(claims, name) {
  return [
    { kind: 'greeting', text: `Hello ${name}. Here is what I could check.`, claim_ids: [] },
    ...claims.map(claim => ({
      kind: 'story',
      text: claim.statement,
      claim_ids: [claim.claim_id],
    })),
    { kind: 'closer', text: 'That is the briefing. Each fact links to its article.', claim_ids: [] },
  ];
}

function trimToMax(lines, maxSeconds) {
  const copy = lines.slice();
  while (secondsOf(scriptText(copy)) > maxSeconds) {
    const stories = copy.filter(line => line.kind === 'story');
    if (stories.length < 2) break;
    const index = copy.findLastIndex(line => line.kind === 'story');
    copy.splice(index, 1);
  }
  return copy;
}

async function claimsFromArticles(articles, apiKey) {
  const verified = [];
  const queue = articles.slice(0, 8);
  await Promise.all(queue.map(async article => {
    article.article_id = crypto.createHash('sha1').update(article.permalink).digest('hex').slice(0, 12);
    if (article.text_content.length < 500 && !article.permalink.includes('news.google.com')) {
      const page = await readPage(article.permalink);
      if (page.length > article.text_content.length) article.text_content = page;
    }
    if (article.text_content.length < 80) return;
    try {
      const proposed = await extractClaims(apiKey, article);
      for (const claim of validateClaims(article, proposed, article.article_id)) {
        if (claim.status === 'verified') verified.push(claim);
      }
    } catch (error) {
      article.error = error.message;
    }
  }));
  return verified;
}

async function claimsFromSearch(found, fetchImpl) {
  const verified = [];
  for (const hit of found.slice(0, 8)) {
    const url = String(hit.url || '').trim();
    const quotes = (hit.quotes || []).map(quote => String(quote || '').trim()).filter(quote => quote.length >= 20);
    if (!url || !quotes.length) continue;
    const page = await readPage(url, fetchImpl);
    if (page.length < 80) continue;
    const article = {
      article_id: crypto.createHash('sha1').update(url).digest('hex').slice(0, 12),
      permalink: url,
      publication: hit.publisher || hit.title || 'Web',
      language: 'en',
      text_content: page,
    };
    const proposed = quotes.filter(quote => page.toLowerCase().includes(quote.toLowerCase().slice(0, 40))).map(quote => ({
      statement: quote,
      evidence_quote: quote,
      claim_type: 'other_fact',
    }));
    for (const claim of validateClaims(article, proposed, article.article_id)) {
      if (claim.status === 'verified') verified.push(claim);
    }
  }
  return verified;
}

export async function runEpisode(job, request) {
  const name = request.name || 'there';
  const language = request.language || 'en';
  const question = request.question || '';
  const band = lengthBand(request.length);
  const targetWords = Math.round(((band.min + band.max) / 2) * WPS);
  const minWords = Math.round(band.min * WPS);
  const maxWords = Math.round(band.max * WPS);
  const apiKey = process.env.OPENAI_API_KEY;
  setStage(job, 'planning', 0.12);
  setStage(job, 'reading', 0.3);

  const feedItems = await loadFeeds();
  const searched = await loadSearch(question || 'latest news', language);
  const articles = pickArticles([...feedItems, ...searched], question, 8);
  let verified = await claimsFromArticles(articles, apiKey);

  let searchError = '';
  try {
    const found = await searchWeb(apiKey, question, language);
    verified = verified.concat(await claimsFromSearch(found, fetch));
  } catch (error) {
    searchError = error.message;
  }
  if (verified.length < 8) {
    try {
      const wider = await searchWeb(apiKey, `${question || 'today'} background context`, language);
      verified = verified.concat(await claimsFromSearch(wider, fetch));
    } catch (error) {
      searchError = searchError || error.message;
    }
  }

  const seen = new Set();
  verified = verified.filter(claim => {
    if (seen.has(claim.claim_id)) return false;
    seen.add(claim.claim_id);
    return true;
  }).slice(0, 16);

  setStage(job, 'writing', 0.5);
  const byId = Object.fromEntries(verified.map(claim => [claim.claim_id, claim]));
  let lines = null;
  if (verified.length) {
    try {
      lines = await writeScript(apiKey, { language, name, minWords, maxWords, claims: verified });
    } catch (error) {
      job.note = error.message;
    }
  }
  if (!lines) lines = verified.length ? fallbackLines(verified, name) : [
    { kind: 'closer', text: NONE[language] || NONE.en, claim_ids: [] },
  ];

  setStage(job, 'checking', 0.72);
  let spoken = gate(lines, byId);
  if (verified.length && secondsOf(scriptText(spoken)) < band.min) {
    try {
      const again = await writeScript(apiKey, {
        language, name, minWords, maxWords, claims: verified,
      });
      const gated = gate(again || [], byId);
      if (secondsOf(scriptText(gated)) > secondsOf(scriptText(spoken))) spoken = gated;
    } catch (error) {
      job.note = error.message;
    }
  }
  spoken = trimToMax(spoken, band.max);
  if (!spoken.length) throw new Error('Every sentence was dropped by the checker.');

  const estimated = Math.round(secondsOf(scriptText(spoken)));
  setStage(job, 'recording', 0.84);
  let audio = null;
  try {
    audio = await speak(process.env.ELEVENLABS_API_KEY, scriptText(spoken));
  } catch (error) {
    job.note = error.message;
  }

  const short = estimated < band.min;
  job.audio = audio;
  job.result = {
    run_id: job.id,
    version: 'beta-search',
    profile: {
      listener_name: name,
      duration_seconds: band.max,
      language,
      character: { id: 'pip', name: 'Pip' },
    },
    planner: {
      interpretation: question || 'The latest stories I could check.',
      better_character: null,
      short_reason: short ? `About ${estimated} seconds. Not enough checked sources to fill ${band.min} to ${band.max} seconds.` : null,
    },
    script_checks: {
      short_note: short ? (searchError || job.note || `Only ${verified.length} checked facts, so this is shorter than ${band.min} seconds.`) : null,
      mode: 'beta-search',
      verified: verified.length,
      target_seconds: `${band.min}-${band.max}`,
      estimated_seconds: estimated,
    },
    transcript: spoken.map(line => ({
      kind: line.kind,
      story_id: line.claim_ids[0] || null,
      text: line.text,
      sources: line.sources || [],
      t: null,
    })),
    disclosure: 'Spoken only from quotes found in articles that were read for this question.',
    audio_available: Boolean(audio && audio.length),
  };
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
}
