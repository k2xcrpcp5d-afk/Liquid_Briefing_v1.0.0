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
import { scoutSources } from './scout.js';
import { fetchOfficialPosts } from './social.js';
import { WORDS_PER_SECOND, assignRoles, coverageNote, linesFromClaims, scriptText, secondsOf, trimToMax, wordCount } from './fill.js';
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

async function readAllowed(url, domains) {
  // A page outside the chosen outlets is never requested. This is the allowlist.
  return fetchIfAllowed(url, domains);
}

async function claimsFromArticles(articles, apiKey, domains) {
  const verified = [];
  for (const article of articles.slice(0, 8)) {
    article.article_id = crypto.createHash('sha1').update(article.permalink).digest('hex').slice(0, 12);
    // A social post is already the source. We do not also download x.com.
    if (article.source_kind !== 'social' && article.text_content.length < 500) {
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

export async function runEpisode(job, request) {
  const name = request.name || 'there';
  const language = request.language || 'en';
  const question = request.question || '';
  const band = lengthBand(request.length);
  const minWords = Math.round(band.min * WORDS_PER_SECOND);
  const maxWords = Math.round(band.max * WORDS_PER_SECOND);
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
  let claims = dedupeClaims(await claimsFromArticles(pickArticles(feedItems, question, 8), apiKey, domains));
  let scoutLog = { triggered: false, decided_by: null, shelf: null, accepted: [], rejected: [], skipped: [] };
  // A niche question often misses the country shelf. Open a topic shelf before giving up.
  if (wordCount(claims.map(claim => claim.statement).join(' ')) < minWords) {
    const scout = await scoutSources({ question, apiKey });
    scoutLog = scout.log;
    const freshOutlets = scout.outlets.filter(outlet => !outlets.some(have => have.feeds[0] === outlet.feeds[0]));
    const scoutDomains = outletDomains(freshOutlets);
    domains.push(...scoutDomains.filter(domain => !domains.includes(domain)));
    for (const outlet of freshOutlets) {
      feedItems.push(...await loadFeeds(undefined, outlet.feeds, outlet));
      checkedNames.push(outlet.name);
    }
    if (freshOutlets.length) {
      const more = await claimsFromArticles(pickArticles(feedItems, question, 8), apiKey, domains);
      claims = dedupeClaims(claims.concat(more));
    }
    job.scout = scoutLog;
  }
  if (process.env.SOCIAL_SOURCES === 'true') {
    const posts = await fetchOfficialPosts(question);
    if (posts.length) {
      claims = dedupeClaims(claims.concat(await claimsFromArticles(posts, apiKey, domains)));
      checkedNames.push(...new Set(posts.map(post => post.publication)));
    }
  }

  setStage(job, 'writing', 0.5);
  const ordered = assignRoles(claims, question);
  const byId = Object.fromEntries(ordered.map(claim => [claim.claim_id, claim]));
  let writerLines = null;
  if (ordered.length) {
    try { writerLines = await writeScript(apiKey, { language, name, minWords, maxWords, claims: ordered }); }
    catch (error) { job.note = error.message; }
  }
  const none = (NONE[language] || NONE.en)(checkedNames.join(', ') || 'the trusted list');

  setStage(job, 'checking', 0.72);
  let spoken = gate(writerLines || [], byId);
  // The writer's paraphrase can come out short. The fill uses the checked
  // sentences themselves, with background marked "For context".
  const filled = gate(linesFromClaims(ordered, name), byId);
  if (secondsOf(scriptText(filled)) > secondsOf(scriptText(spoken))) spoken = filled;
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
  const honest = empty || short ? coverageNote(estimated, band, claims.length, checkedNames.join(', ')) : null;
  job.audio = audio;
  job.result = {
    run_id: job.id,
    version: 'trusted-sources',
    profile: {
      listener_name: name,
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
