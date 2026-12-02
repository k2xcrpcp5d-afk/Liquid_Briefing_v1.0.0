// A typed question becomes one episode of the length the listener asked for.
// A 3 minute request has to land between 170 and 200 seconds.
// We do not search the open web. The question picks one shelf in sources/registry.json,
// and only those outlets are read. A sentence is spoken only when its quote
// was found in an article from that shelf.

import crypto from 'node:crypto';
import { validateClaims } from '../../checker/validate.js';
import { reviewSegment } from '../../checker/gate.js';
import { fetchIfAllowed, loadFeeds, pickArticles } from './rss.js';
import { extractClaims, understandQuestion, writeScript } from './openai.js';
import { speak } from './voice.js';
import { domainAllowed, loadRegistry, outletDomains, routeByKeywords, selectOutlets } from './registry.js';

const WPS = 2.5;
const NONE = {
  en: names => `I checked ${names}. None of those outlets had a sentence I could verify for this question.`,
  de: names => `Ich habe ${names} gelesen. Darin war kein Satz, den ich fuer diese Frage belegen konnte.`,
  nl: names => `Ik heb ${names} gelezen. Daar stond geen zin in die ik voor deze vraag kon staven.`,
};

export function hasModelKeys() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.ELEVENLABS_API_KEY);
}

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
    const fromClaims = verdict.claim_ids.map(id => byId[id]).filter(Boolean).map(claim => ({
      url: claim.source_url,
      publication: claim.publication,
    }));
    kept.push({
      kind: line.kind || 'story',
      text: String(line.text || '').trim(),
      claim_ids: verdict.claim_ids,
      sources: fromClaims.length ? fromClaims : (line.sources || []),
    });
  }
  return kept.filter(line => line.text);
}

function fallbackLines(claims, name) {
  return [
    { kind: 'greeting', text: `Hello ${name}. Here is what I could check.`, claim_ids: [] },
    ...claims.map(claim => ({ kind: 'story', text: claim.statement, claim_ids: [claim.claim_id] })),
    { kind: 'closer', text: 'That is the briefing. Each fact links to its article.', claim_ids: [] },
  ];
}

function trimToMax(lines, maxSeconds) {
  const copy = lines.slice();
  while (secondsOf(scriptText(copy)) > maxSeconds) {
    if (copy.filter(line => line.kind === 'story').length < 2) break;
    copy.splice(copy.findLastIndex(line => line.kind === 'story'), 1);
  }
  return copy;
}

async function readAllowed(url, domains) {
  // A page outside the chosen outlets is never requested. This is the allowlist.
  return fetchIfAllowed(url, domains);
}

async function claimsFromArticles(articles, apiKey, domains) {
  const verified = [];
  for (const article of articles.slice(0, 8)) {
    article.article_id = crypto.createHash('sha1').update(article.permalink).digest('hex').slice(0, 12);
    if (article.text_content.length < 500) {
      const page = await readAllowed(article.permalink, domains);
      if (page.length > article.text_content.length) article.text_content = page;
    }
    if (article.text_content.length < 80) continue;
    try {
      const proposed = await extractClaims(apiKey, article);
      for (const claim of validateClaims(article, proposed, article.article_id)) {
        if (claim.status === 'verified') verified.push(claim);
      }
    } catch (error) {
      article.error = error.message;
    }
  }
  return verified;
}

export async function runEpisode(job, request) {
  const name = request.name || 'there';
  const language = request.language || 'en';
  const question = request.question || '';
  const band = lengthBand(request.length);
  const target = Math.round(((band.min + band.max) / 2) * WPS);
  const apiKey = process.env.OPENAI_API_KEY;
  setStage(job, 'planning', 0.12);

  const guessed = routeByKeywords(question, language);
  const understood = await understandQuestion(apiKey, question, language);
  const route = {
    country: understood.country || guessed.country,
    region: understood.region || guessed.region,
    topic: understood.topic || guessed.topic,
  };
  const registry = loadRegistry();
  const { outlets } = selectOutlets(registry, route);
  const domains = outletDomains(outlets);
  const checkedNames = outlets.map(outlet => outlet.name);
  job.sources_checked = checkedNames;

  setStage(job, 'reading', 0.3);
  const feedItems = [];
  for (const outlet of outlets) {
    const batch = await loadFeeds(undefined, outlet.feeds, outlet);
    feedItems.push(...batch);
  }
  // Open web and Google News stay off unless someone sets the flag on purpose.
  if (process.env.OPEN_WEB_FALLBACK === 'true') {
    const { loadSearch } = await import('./rss.js');
    const extra = await loadSearch(question || 'latest news', language);
    feedItems.push(...extra.filter(item => domainAllowed(item.permalink, domains)));
  }
  const articles = pickArticles(feedItems, question, 8);
  const verified = await claimsFromArticles(articles, apiKey, domains);
  const seen = new Set();
  const claims = verified.filter(claim => {
    if (seen.has(claim.claim_id)) return false;
    seen.add(claim.claim_id);
    return true;
  }).slice(0, 16);

  setStage(job, 'writing', 0.5);
  const byId = Object.fromEntries(claims.map(claim => [claim.claim_id, claim]));
  const minWords = Math.round(band.min * WPS);
  const maxWords = Math.round(band.max * WPS);
  let lines = null;
  if (claims.length) {
    try { lines = await writeScript(apiKey, { language, name, minWords, maxWords, claims }); }
    catch (error) { job.note = error.message; }
  }
  const none = (NONE[language] || NONE.en)(checkedNames.join(', ') || 'the trusted list');
  if (!lines) {
    lines = claims.length
      ? fallbackLines(claims, name)
      : [{ kind: 'closer', text: none, claim_ids: [] }];
  }

  setStage(job, 'checking', 0.72);
  let spoken = gate(lines, byId);
  if (claims.length && secondsOf(scriptText(spoken)) < band.min) {
    try {
      const again = await writeScript(apiKey, { language, name, minWords, maxWords, claims });
      const gated = gate(again || [], byId);
      if (secondsOf(scriptText(gated)) > secondsOf(scriptText(spoken))) spoken = gated;
    } catch (error) { job.note = error.message; }
  }
  spoken = trimToMax(spoken, band.max);
  if (!spoken.some(line => line.claim_ids.length)) {
    spoken = [{ kind: 'closer', text: none, claim_ids: [], sources: [] }];
  }
  if (!spoken.length) throw new Error('Every sentence was dropped by the checker.');

  const estimated = Math.round(secondsOf(scriptText(spoken)));
  setStage(job, 'recording', 0.84);
  let audio = null;
  try { audio = await speak(process.env.ELEVENLABS_API_KEY, scriptText(spoken)); }
  catch (error) { job.note = error.message; }

  const short = Boolean(claims.length) && estimated < band.min;
  const empty = !claims.length;
  job.audio = audio;
  job.result = {
    run_id: job.id,
    version: 'trusted-sources',
    profile: {
      listener_name: name,
      duration_seconds: empty ? 20 : band.max,
      language,
      character: { id: 'pip', name: 'Pip' },
    },
    planner: {
      interpretation: question || 'The latest stories from the trusted sources.',
      better_character: null,
      short_reason: empty ? none : (short ? `About ${estimated} seconds. The trusted sources did not have enough checked facts to fill ${band.min} seconds.` : null),
    },
    script_checks: {
      short_note: empty || short ? (job.note || null) : null,
      mode: 'trusted-sources',
      verified: claims.length,
      sources_checked: checkedNames,
      route,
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
    disclosure: `Checked only these outlets: ${checkedNames.join(', ')}.`,
    audio_available: Boolean(audio && audio.length),
  };
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
}
