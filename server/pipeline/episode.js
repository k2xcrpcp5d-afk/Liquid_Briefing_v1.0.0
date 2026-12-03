// A typed question becomes one episode of the length the listener asked for.
// A 3 minute request has to land between 170 and 200 seconds.
// We do not search the open web. The question picks one shelf in sources/registry.json.
// If that shelf is too thin, the scout opens a topic shelf or a trust-listed outlet.
// A sentence is spoken only when its quote was found in an article we read.
// Extra length is background from those same sources, introduced as "For context".

import crypto from 'node:crypto';
import { validateClaims } from '../../checker/validate.js';
import { reviewSegment } from '../../checker/gate.js';
import { fetchIfAllowed, loadFeeds, pickArticles } from './rss.js';
import { extractClaims, understandQuestion, writeScript } from './openai.js';
import { speak } from './voice.js';
import { domainAllowed, loadRegistry, outletDomains, routeByKeywords, selectOutlets } from './registry.js';
import { loadTopicShelves, matchTopicShelf, scoutSources, textMatchesShelf } from './scout.js';
import { fetchOfficialPosts } from './social.js';
import { WORDS_PER_SECOND, assignRoles, coverageNote, lengthMentionOk, linesFromClaims, minutesAsked, scriptText, secondsOf, trimToMax, wordCount } from './fill.js';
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

function gate(lines, byId, minutes) {
  const kept = [];
  for (const line of lines) {
    const kind = line.kind || 'story';
    // The hello line used to invent "2 minutes". Only the button's length may be spoken.
    if ((kind === 'greeting' || kind === 'closer') && !lengthMentionOk(line.text, minutes)) continue;
    const verdict = reviewSegment({
      kind,
      text: line.text,
      claim_ids: line.claim_ids || [],
    }, byId);
    if (!verdict.ok) continue;
    const fromClaims = verdict.claim_ids.map(id => byId[id]).filter(Boolean).map(claim => ({
      url: claim.source_url,
      publication: claim.publication,
    }));
    kept.push({
      kind,
      text: String(line.text || '').trim(),
      claim_ids: verdict.claim_ids,
      sources: fromClaims.length ? fromClaims : (line.sources || []),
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
  setStage(job, 'planning', 0.12);

  const routeStarted = Date.now();
  const guessed = routeByKeywords(question, language);
  const topicMatch = matchTopicShelf(question, loadTopicShelves());
  // A named subject such as SpaceX wins over the listener's country.
  // The country shelf is full of other headlines, and those must not fill this request.
  let understood = { country: null, region: null, topic: null };
  if (!topicMatch.shelf && guessed.topic === 'general' && !guessed.region) {
    understood = await understandQuestion(apiKey, question, language);
  }
  const route = topicMatch.shelf
    ? { country: guessed.country, region: null, topic: topicMatch.shelf.id }
    : {
      country: understood.country || guessed.country,
      region: understood.region || guessed.region,
      topic: understood.topic || guessed.topic,
    };
  const registry = loadRegistry();
  let outlets = topicMatch.shelf ? topicMatch.shelf.outlets : selectOutlets(registry, route).outlets;
  let scoutLog = topicMatch.shelf
    ? {
      triggered: true,
      reason: 'the question names this subject',
      decided_by: 'curated-shelf',
      shelf: topicMatch.shelf.id,
      accepted: topicMatch.shelf.outlets.map(outlet => outlet.name),
      rejected: [],
      skipped: topicMatch.shelf.unavailable || [],
    }
    : { triggered: false, decided_by: null, shelf: null, accepted: [], rejected: [], skipped: [] };
  timings.routing_ms = Date.now() - routeStarted;
  logTiming('routing', timings.routing_ms);

  const domains = outletDomains(outlets);
  const checkedNames = outlets.map(outlet => outlet.name);
  job.sources_checked = checkedNames;

  setStage(job, 'reading', 0.3);
  const feedStarted = Date.now();
  const feedBatches = await Promise.all(outlets.map(outlet => loadFeeds(undefined, outlet.feeds, outlet)));
  let feedItems = feedBatches.flat();
  if (topicMatch.shelf) feedItems = feedItems.filter(item => textMatchesShelf(`${item.title} ${item.text_content}`, topicMatch.shelf));
  // Open web and Google News stay off unless someone sets the flag on purpose.
  if (!topicMatch.shelf && process.env.OPEN_WEB_FALLBACK === 'true') {
    const { loadSearch } = await import('./rss.js');
    const extra = await loadSearch(question || 'latest news', language);
    feedItems.push(...extra.filter(item => domainAllowed(item.permalink, domains)));
  }
  timings.feed_fetch_ms = Date.now() - feedStarted;
  logTiming('feed fetch', timings.feed_fetch_ms);
  let claims = dedupeClaims(await claimsFromArticles(pickArticles(feedItems, question, 8), apiKey, domains, timings));
  // No curated subject: a thin country shelf may still open a topic shelf.
  // A named subject never falls back to general or politics headlines.
  if (!topicMatch.shelf && wordCount(claims.map(claim => claim.statement).join(' ')) < minWords) {
    const scout = await scoutSources({ question, apiKey });
    scoutLog = scout.log;
    const freshOutlets = scout.outlets.filter(outlet => !outlets.some(have => have.feeds[0] === outlet.feeds[0]));
    const scoutDomains = outletDomains(freshOutlets);
    domains.push(...scoutDomains.filter(domain => !domains.includes(domain)));
    const moreFeeds = (await Promise.all(freshOutlets.map(outlet => loadFeeds(undefined, outlet.feeds, outlet)))).flat();
    const shelf = loadTopicShelves().find(item => item.id === scout.log.shelf);
    const topical = shelf ? moreFeeds.filter(item => textMatchesShelf(`${item.title} ${item.text_content}`, shelf)) : moreFeeds;
    for (const outlet of freshOutlets) checkedNames.push(outlet.name);
    if (freshOutlets.length) {
      const more = await claimsFromArticles(pickArticles(topical, question, 8), apiKey, domains, timings);
      claims = dedupeClaims(claims.concat(more));
    }
    outlets = outlets.concat(freshOutlets);
  }
  job.scout = scoutLog;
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
  const ordered = assignRoles(claims, question);
  const byId = Object.fromEntries(ordered.map(claim => [claim.claim_id, claim]));
  const writeStarted = Date.now();
  let writerLines = null;
  if (ordered.length) {
    try { writerLines = await writeScript(apiKey, { language, name, minWords, maxWords, minutes, claims: ordered }); }
    catch (error) { job.note = error.message; }
  }
  timings.writing_ms = Date.now() - writeStarted;
  logTiming('writing', timings.writing_ms);
  const none = (NONE[language] || NONE.en)(checkedNames.join(', ') || 'the trusted list');

  setStage(job, 'checking', 0.72);
  const checkStarted = Date.now();
  let spoken = gate(writerLines || [], byId, minutes);
  // The writer's paraphrase can come out short. The fill uses the checked
  // sentences themselves, with background marked "For context".
  const filled = gate(linesFromClaims(ordered, name), byId, minutes);
  if (secondsOf(scriptText(filled)) > secondsOf(scriptText(spoken))) spoken = filled;
  spoken = trimToMax(spoken, band.max);
  spoken = spoken.filter(line => line.kind === 'story' || line.kind === 'background' || lengthMentionOk(line.text, minutes));
  timings.checking_ms = Date.now() - checkStarted;
  logTiming('checking', timings.checking_ms);
  if (!spoken.some(line => line.claim_ids.length)) {
    spoken = [{ kind: 'closer', text: none, claim_ids: [], sources: [] }];
  }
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
      character: { id: 'pip', name: 'Pip' },
    },
    planner: {
      interpretation: question || 'The latest stories from the trusted sources.',
      better_character: null,
      short_reason: honest,
    },
    script_checks: {
      short_note: honest,
      mode: 'trusted-sources',
      verified: claims.length,
      sources_checked: checkedNames,
      route,
      scout: scoutLog,
      background: ordered.filter(claim => claim.role === 'background').length,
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
