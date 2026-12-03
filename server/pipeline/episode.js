// A question becomes one episode of the length the listener asked for.
// Findings are looked up on the open web, and on a topic shelf when the
// question names one (space, and so on). The host then answers in their own
// words. Numbers, quotations, and fresh events have to be in those findings.
// A country headline about something else is never used to fill the time.

import { loadFeeds, loadSearch, pickArticles } from './rss.js';
import { searchWeb, writeScript } from './openai.js';
import { speak } from './voice.js';
import { allDomains, loadRegistry } from './registry.js';
import { loadTopicShelves, loadTrustedDomains, matchTopicShelf, textMatchesShelf } from './scout.js';
import { mergeDomains } from '../../checker/trust.js';
import { fetchOfficialPosts } from './social.js';
import { WORDS_PER_SECOND, coverageNote, lengthMentionOk, minutesAsked, scriptText, secondsOf, trimToMax, wordCount } from './fill.js';
import { askCopy, claimsFromItems, claimsFromQuotes, findingsAbout, hostStyle, memoryNote, needsTopic, reviewBriefingLine, SEARCH_BUDGET_MS, shouldSearch, topicWords } from './briefing.js';
const NONE = {
  en: names => `I checked ${names}. None of those outlets had a sentence I could verify for this question.`,
  de: names => `Ich habe ${names} gelesen. Darin war kein Satz, den ich fuer diese Frage belegen konnte.`,
  nl: names => `Ik heb ${names} gelezen. Daar stond geen zin in die ik voor deze vraag kon staven.`,
};

export function hasModelKeys() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.ELEVENLABS_API_KEY);
}

// Every domain people have vetted so far: the trust list for proposed outlets,
// every country shelf in the registry, and every topic shelf. Searches are
// limited to it, and every finding has to pass it (checker/trust.js).
export function vettedDomains(shelves = loadTopicShelves()) {
  const shelfDomains = shelves.flatMap(shelf => (shelf.outlets || []).flatMap(outlet => outlet.domains || []));
  return mergeDomains(loadTrustedDomains(), allDomains(loadRegistry()), shelfDomains);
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
    if (!verdict.ok) {
      console.log('[briefing] dropped a line:', verdict.reasons.join('; '));
      continue;
    }
    const fromClaims = verdict.claim_ids.map(id => byId[id]).filter(Boolean).map(claim => ({
      url: claim.source_url,
      publication: claim.publication,
    }));
    kept.push({
      kind,
      text: String(verdict.text || line.text || '').trim(),
      claim_ids: verdict.claim_ids,
      sources: verdict.showSource ? fromClaims : [],
    });
  }
  return kept.filter(line => line.text);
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

// Stop waiting after ms. The timer is cleared, so a search that answered in time
// does not keep the process waiting for nothing.
async function waitAtMost(promise, ms, fallback) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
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
  const memory = memoryNote(question, request.memory, request.listener);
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
  const shelves = loadTopicShelves();
  const topicMatch = matchTopicShelf(question, shelves);
  const allowedDomains = vettedDomains(shelves);
  timings.routing_ms = Date.now() - routeStarted;
  logTiming('routing', timings.routing_ms);

  setStage(job, 'reading', 0.3);
  const outlets = topicMatch.shelf ? topicMatch.shelf.outlets : [];
  const checkedNames = outlets.map(outlet => outlet.name);
  const feedStarted = Date.now();
  const feedBatches = await Promise.all(outlets.map(outlet => loadFeeds(undefined, outlet.feeds, outlet)));
  let feedItems = feedBatches.flat();
  if (topicMatch.shelf) feedItems = feedItems.filter(item => textMatchesShelf(`${item.title} ${item.text_content}`, topicMatch.shelf));
  timings.feed_fetch_ms = Date.now() - feedStarted;
  logTiming('feed fetch', timings.feed_fetch_ms);
  let claims = claimsFromItems(pickArticles(feedItems, question, 5));
  const searchStarted = Date.now();
  if (shouldSearch(question, claims)) {
    // Any subject, not only the shelves. The question itself is the search.
    // Only outlets on the vetted list are kept, and the request is cancelled
    // after the budget instead of left running.
    const news = await loadSearch(question, language, { allowedDomains, limit: 5, timeoutMs: SEARCH_BUDGET_MS });
    if (news.length) {
      console.log(`[briefing] news search items ${news.length}`);
      claims = dedupeClaims([...claims, ...claimsFromItems(news.slice(0, 5))]);
    }
  }
  if (shouldSearch(question, claims)) {
    // A subject the feeds do not mention has nowhere else to come from.
    // Eight seconds was cutting that search off before it returned.
    const budget = findingsAbout(question, claims) === 0 ? 20000 : SEARCH_BUDGET_MS;
    try {
      // The search may only look at vetted domains.
      const articles = await waitAtMost(searchWeb(apiKey, question, language, { allowedDomains }), budget, null);
      if (articles == null) console.log('[briefing] web search timed out');
      else {
        const found = claimsFromQuotes(articles);
        console.log(`[briefing] web search findings ${found.length}`);
        claims = dedupeClaims([...claims, ...found]);
      }
    } catch (error) {
      job.note = error.message;
      console.log('[briefing] web search failed:', error.message);
    }
  }
  timings.web_search_ms = Date.now() - searchStarted;
  logTiming('web search', timings.web_search_ms);
  claims = claims.slice(0, 5);
  const anchors = topicWords(question, claims);
  job.scout = topicMatch.shelf
    ? { triggered: true, decided_by: 'curated-shelf', shelf: topicMatch.shelf.id, accepted: checkedNames, rejected: [], skipped: topicMatch.shelf.unavailable || [] }
    : { triggered: false, decided_by: 'open-web', shelf: null, accepted: [], rejected: [], skipped: [] };
  if (process.env.SOCIAL_SOURCES === 'true') {
    const posts = await fetchOfficialPosts(question);
    if (posts.length) {
      claims = dedupeClaims(claims.concat(claimsFromItems(posts)));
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
        language, name, minWords, maxWords, minutes, claims, question,
        host: hostStyle(hostId),
        listener: request.listener,
        memory: memory.note,
      });
    } catch (error) { job.note = error.message; }
  }
  timings.writing_ms = Date.now() - writeStarted;
  logTiming('writing', timings.writing_ms);
  const none = (NONE[language] || NONE.en)(checkedNames.join(', ') || 'the open web');

  setStage(job, 'checking', 0.72);
  const checkStarted = Date.now();
  // The host's own wording is the episode. Raw findings are not read out in its place.
  let spoken = gate(writerLines || [], byId, minutes, anchors, claims);
  spoken = trimToMax(spoken, band.max);
  spoken = spoken.filter(line => line.kind === 'finding' || line.kind === 'story' || line.kind === 'explanation' || line.kind === 'outlook' || line.kind === 'background' || line.kind === 'greeting' || lengthMentionOk(line.text, minutes));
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
      memory: { returning: memory.returning, familiar: memory.familiar, earlier: memory.earlier },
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
