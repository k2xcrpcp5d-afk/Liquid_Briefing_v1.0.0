// A question becomes one episode of the length the listener asked for.
// Findings are looked up on the open web, and on a topic shelf when the
// question names one (space, and so on). The host then answers in their own
// words. Numbers, quotations, and fresh events have to be in those findings.
// A country headline about something else is never used to fill the time.

import crypto from 'node:crypto';
import { validateClaims } from '../../checker/validate.js';
import { fetchIfAllowed, loadFeeds, pickArticles } from './rss.js';
import { extractClaims, searchWeb, writeScript } from './openai.js';
import { speak } from './voice.js';
import { loadTopicShelves, matchTopicShelf, textMatchesShelf } from './scout.js';
import { fetchOfficialPosts } from './social.js';
import { WORDS_PER_SECOND, coverageNote, lengthMentionOk, minutesAsked, scriptText, secondsOf, trimToMax, wordCount } from './fill.js';
import { askCopy, claimsFromQuotes, hostStyle, needsTopic, reviewBriefingLine, topicAnchors } from './briefing.js';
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

function setStage(job, stage, progress) {
  job.stage = stage;
  job.progress = progress;
}

function gate(lines, byId, minutes, anchors, claims) {
  const kept = [];
  for (const line of lines) {
    const kind = line.kind || 'story';
    if ((kind === 'greeting' || kind === 'closer') && !lengthMentionOk(line.text, minutes)) continue;
    const verdict = reviewBriefingLine(line, { claimsById: byId, anchors, claims });
    if (!verdict.ok) continue;
    const fromClaims = verdict.claim_ids.map(id => byId[id]).filter(Boolean).map(claim => ({
      url: claim.source_url,
      publication: claim.publication,
    }));
    kept.push({
      kind,
      text: String(line.text || '').trim(),
      claim_ids: verdict.claim_ids,
      sources: verdict.showSource ? fromClaims : [],
    });
  }
  return kept.filter(line => line.text);
}

async function readAllowed(url, domains) {
  // A page outside the chosen outlets is never requested. This is the allowlist.
  return fetchIfAllowed(url, domains);
}

async function claimsFromArticles(articles, apiKey, domains, timings = {}) {
  const chosen = articles.slice(0, 8);
  const downloadStarted = Date.now();
  await Promise.all(chosen.map(async article => {
    article.article_id = crypto.createHash('sha1').update(article.permalink).digest('hex').slice(0, 12);
    // A social post is already the source. A feed summary of a few sentences is enough to quote.
    if (article.source_kind !== 'social' && article.text_content.length < 280) {
      const page = await readAllowed(article.permalink, domains);
      if (page.length > article.text_content.length) article.text_content = page;
    }
  }));
  timings.article_download_ms = (timings.article_download_ms || 0) + (Date.now() - downloadStarted);
  const extractStarted = Date.now();
  const groups = await Promise.all(chosen.map(async article => {
    if (article.text_content.length < 80) return [];
    try {
      const proposed = await extractClaims(apiKey, article);
      return validateClaims(article, proposed, article.article_id).filter(claim => claim.status === 'verified');
    } catch (error) {
      article.error = error.message;
      return [];
    }
  }));
  timings.claim_extract_ms = (timings.claim_extract_ms || 0) + (Date.now() - extractStarted);
  return groups.flat();
}

function dedupeClaims(list) {
  const seen = new Set();
  const claims = [];
  for (const claim of list) {
    if (!claim || seen.has(claim.claim_id)) continue;
    seen.add(claim.claim_id);
    claims.push(claim);
  }
  return claims.slice(0, 24);
}

function logTiming(label, ms) {
  console.log(`[briefing] ${label} ${ms}ms`);
}

function finish(job, result, audio) {
  job.audio = audio;
  job.result = result;
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
}

export async function runEpisode(job, request) {
  const name = request.name || 'there';
  const language = request.language || 'en';
  const question = request.question || '';
  const minutes = minutesAsked(request.length);
  const band = lengthBand(request.length);
  const minWords = Math.round(band.min * WORDS_PER_SECOND);
  const maxWords = Math.round(band.max * WORDS_PER_SECOND);
  const apiKey = process.env.OPENAI_API_KEY;
  const timings = { article_download_ms: 0, claim_extract_ms: 0 };
  const started = Date.now();
  const hostId = request.host || 'pip';
  setStage(job, 'planning', 0.12);

  if (needsTopic(question)) {
    const text = askCopy(language);
    let audio = null;
    try { audio = await speak(process.env.ELEVENLABS_API_KEY, text); }
    catch (error) { job.note = error.message; }
    finish(job, {
      run_id: job.id,
      version: 'answer',
      profile: { listener_name: name, minutes_asked: minutes, duration_seconds: 15, language, character: { id: hostId, name: hostId } },
      planner: { interpretation: text, better_character: null, short_reason: null },
      script_checks: { short_note: null, mode: 'needs-topic', verified: 0, minutes_asked: minutes },
      transcript: [{ kind: 'question', story_id: null, text, sources: [], t: null }],
      disclosure: 'Name a topic and the briefing will answer it.',
      audio_available: Boolean(audio && audio.length),
    }, audio);
    return;
  }

  const routeStarted = Date.now();
  const topicMatch = matchTopicShelf(question, loadTopicShelves());
  const anchors = [...new Set([
    ...topicAnchors(question),
    ...(topicMatch.shelf ? topicMatch.shelf.keywords.map(word => word.toLowerCase()) : []),
  ])];
  timings.routing_ms = Date.now() - routeStarted;
  logTiming('routing', timings.routing_ms);

  setStage(job, 'reading', 0.3);
  const searchStarted = Date.now();
  let webClaims = [];
  try { webClaims = claimsFromQuotes(await searchWeb(apiKey, question, language)); }
  catch (error) { job.note = error.message; }
  timings.web_search_ms = Date.now() - searchStarted;
  logTiming('web search', timings.web_search_ms);

  const outlets = topicMatch.shelf ? topicMatch.shelf.outlets : [];
  const checkedNames = outlets.map(outlet => outlet.name);
  const domains = [...new Set(outlets.flatMap(outlet => outlet.domains || []))];
  const feedStarted = Date.now();
  const feedBatches = await Promise.all(outlets.map(outlet => loadFeeds(undefined, outlet.feeds, outlet)));
  let feedItems = feedBatches.flat();
  if (topicMatch.shelf) feedItems = feedItems.filter(item => textMatchesShelf(`${item.title} ${item.text_content}`, topicMatch.shelf));
  timings.feed_fetch_ms = Date.now() - feedStarted;
  logTiming('feed fetch', timings.feed_fetch_ms);
  let claims = dedupeClaims([
    ...webClaims,
    ...await claimsFromArticles(pickArticles(feedItems, question, 8), apiKey, domains, timings),
  ]);
  job.scout = topicMatch.shelf
    ? { triggered: true, decided_by: 'curated-shelf', shelf: topicMatch.shelf.id, accepted: checkedNames, rejected: [], skipped: topicMatch.shelf.unavailable || [] }
    : { triggered: false, decided_by: 'open-web', shelf: null, accepted: [], rejected: [], skipped: [] };
  if (process.env.SOCIAL_SOURCES === 'true') {
    const posts = await fetchOfficialPosts(question);
    if (posts.length) {
      claims = dedupeClaims(claims.concat(await claimsFromArticles(posts, apiKey, domains, timings)));
      checkedNames.push(...new Set(posts.map(post => post.publication)));
    }
  }

  logTiming('article download', timings.article_download_ms);
  logTiming('claim extract', timings.claim_extract_ms);

  setStage(job, 'writing', 0.5);
  const byId = Object.fromEntries(claims.map(claim => [claim.claim_id, claim]));
  const writeStarted = Date.now();
  let writerLines = null;
  if (claims.length) {
    try {
      writerLines = await writeScript(apiKey, {
        language, name, minWords, maxWords, minutes, claims,
        host: hostStyle(hostId),
        listener: request.listener,
      });
    } catch (error) { job.note = error.message; }
  }
  timings.writing_ms = Date.now() - writeStarted;
  logTiming('writing', timings.writing_ms);
  const none = (NONE[language] || NONE.en)(checkedNames.join(', ') || 'the open web');
  const fallback = claims.map(claim => ({ kind: 'finding', text: claim.statement, claim_ids: [claim.claim_id] }));

  setStage(job, 'checking', 0.72);
  const checkStarted = Date.now();
  let spoken = gate(writerLines || fallback, byId, minutes, anchors, claims);
  if (!spoken.some(line => line.claim_ids.length) && claims.length) spoken = gate(fallback, byId, minutes, anchors, claims);
  spoken = trimToMax(spoken, band.max);
  spoken = spoken.filter(line => line.kind === 'finding' || line.kind === 'story' || line.kind === 'explanation' || line.kind === 'background' || lengthMentionOk(line.text, minutes));
  timings.checking_ms = Date.now() - checkStarted;
  logTiming('checking', timings.checking_ms);
  const hasAnswer = spoken.some(line => line.kind === 'finding' || line.kind === 'story' || line.kind === 'explanation' || line.claim_ids.length);
  if (!hasAnswer) spoken = [{ kind: 'closer', text: none, claim_ids: [], sources: [] }];
  if (!spoken.length) throw new Error('Every sentence was dropped by the checker.');

  const estimated = Math.round(secondsOf(scriptText(spoken)));
  setStage(job, 'recording', 0.84);
  const voiceStarted = Date.now();
  let audio = null;
  try { audio = await speak(process.env.ELEVENLABS_API_KEY, scriptText(spoken)); }
  catch (error) { job.note = error.message; }
  timings.tts_ms = Date.now() - voiceStarted;
  timings.total_ms = Date.now() - started;
  logTiming('TTS', timings.tts_ms);
  logTiming('total', timings.total_ms);

  const short = Boolean(claims.length) && estimated < band.min;
  const empty = !claims.length;
  const honest = empty || short ? coverageNote(estimated, band, claims.length, checkedNames.join(', ')) : null;
  job.audio = audio;
  job.result = {
    run_id: job.id,
    version: 'trusted-sources',
    profile: {
      listener_name: name,
      minutes_asked: minutes,
      duration_seconds: empty ? 20 : (short ? estimated : band.max),
      language,
      character: { id: hostId, name: hostId },
    },
    planner: {
      interpretation: question,
      better_character: null,
      short_reason: honest,
    },
    script_checks: {
      short_note: honest,
      mode: 'answer',
      verified: claims.length,
      sources_checked: checkedNames,
      scout: job.scout,
      background: spoken.filter(line => line.kind === 'explanation').length,
      target_seconds: `${band.min}-${band.max}`,
      estimated_seconds: estimated,
      timings,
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
