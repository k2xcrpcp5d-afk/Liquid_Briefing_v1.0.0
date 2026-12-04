// A question becomes one episode of the length the listener asked for.
// Findings are looked up on the open web, and on a topic shelf when the
// question names one (space, and so on). The host then answers in their own
// words. Numbers, quotations, and fresh events have to be in those findings.
// A country headline about something else is never used to fill the time.

import { loadFeeds, loadSearch, pickArticles } from './rss.js';
import { searchWeb, writeScript } from './openai.js';
import { speak } from './voice.js';
import { allDomains, loadRegistry } from './registry.js';
import { blockedDomains, excludedAddresses, listedDomains, listedHandles } from './outlets.js';
import { loadTopicShelves, loadTrustedDomains, matchTopicShelf, textMatchesShelf } from './scout.js';
import { admitFindings, applyVerdicts, mergeDomains } from '../../checker/trust.js';
import { reviewBriefingScript, unsourcedShare } from '../../checker/briefing-gate.js';
import { MAX_POSTS, fetchOfficialPosts, socialEnabled } from './social.js';
import { JUDGE_BUDGET_MS, judgeSources, sourcesToJudge } from './judge.js';
import { ARTICLES_BUDGET_MS, readArticles } from './article.js';
import { WORDS_PER_SECOND, coverageNote, minutesAsked, scriptText, secondsOf, trimToMax } from './fill.js';
import { askCopy, briefingMaterial, claimsFromItems, claimsFromQuotes, findingsAbout, findingsWanted, hostStyle, memoryNote, needsTopic, SEARCH_BUDGET_MS, shouldSearch, talksIndustry, topicWords } from './briefing.js';
// Trusted outlets had findings, but no sentence about them survived.
const NONE = {
  en: names => `I checked ${names}. None of those outlets had a sentence I could verify for this question.`,
  de: names => `Ich habe ${names} gelesen. Darin war kein Satz, den ich fuer diese Frage belegen konnte.`,
  nl: names => `Ik heb ${names} gelezen. Daar stond geen zin in die ik voor deze vraag kon staven.`,
};
// No trusted outlet had anything at all. Said plainly, instead of naming outlets that were never used.
const NOTHING_TRUSTED = {
  en: 'I looked for this in the outlets I trust, and none of them had anything on it that I could verify. So I will not guess.',
  de: 'Ich habe in den Quellen gesucht, denen ich vertraue. Keine davon hatte dazu etwas, das ich belegen kann. Darum rate ich nicht.',
  nl: 'Ik heb gezocht in de bronnen die ik vertrouw. Geen daarvan had er iets over dat ik kan staven. Dus ik ga niet gokken.',
};

// Outlet names, in the order they first appear, once each.
function outletNames(claims) {
  return [...new Set((claims || []).map(claim => claim && claim.publication).filter(Boolean))];
}

export function nothingFoundLine(language, foundOutlets) {
  if (!foundOutlets.length) return NOTHING_TRUSTED[language] || NOTHING_TRUSTED.en;
  return (NONE[language] || NONE.en)(foundOutlets.join(', '));
}

// The outlets of these findings, once each, split by how far they were vetted
// (rework R2): on the vetted list, passed the AI source judge, or not vetted.
export function outletsByCheck(claims) {
  const groups = { listed: [], judged: [], unverified: [] };
  const seen = new Set();
  for (const claim of claims || []) {
    const name = claim && claim.publication;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    groups[claim.unverified_outlet ? 'unverified' : claim.outlet_check === 'judged' ? 'judged' : 'listed'].push(name);
  }
  return groups;
}

const allOutlets = groups => [...groups.listed, ...groups.judged, ...groups.unverified];

// What the listener is told about sources: the outlets the spoken lines rest on.
// An outlet that is not on the vetted list is named apart, with what that means.
// used and found are outletsByCheck() groups.
export function disclosureFor(used, found) {
  const spoken = allOutlets(used);
  if (spoken.length) {
    if (spoken.length === used.listed.length) return `Facts in this briefing come only from these trusted outlets: ${spoken.join(', ')}.`;
    const parts = [`Facts in this briefing come from these outlets: ${spoken.join(', ')}.`];
    if (used.judged.length) parts.push(`Not on our vetted list, but an AI source check found no problem with: ${used.judged.join(', ')}.`);
    if (used.unverified.length) parts.push(`Not vetted, so the briefing names them where it uses them: ${used.unverified.join(', ')}.`);
    return parts.join(' ');
  }
  const looked = allOutlets(found);
  if (looked.length) return `${looked.length === found.listed.length ? 'Trusted outlets' : 'Outlets'} had reports (${looked.join(', ')}), but no sentence about them passed the check, so none was spoken.`;
  return 'No trusted outlet had anything on this question, so no fact was reported.';
}

// The judge and the article reader run once the findings are in. When finding
// them already took long, they get less time, so the writer still starts early
// enough for the episode to stay under about 30 seconds.
const MATERIAL_DEADLINE_MS = 22000;
const MIN_STEP_MS = 1500;
export function stepBudget(elapsedMs, fullMs) {
  return Math.max(MIN_STEP_MS, Math.min(fullMs, MATERIAL_DEADLINE_MS - elapsedMs));
}

// Findings from vetted outlets first, then judged ones, then unverified ones.
// Within each group the order stays as it was.
const CHECK_RANK = { listed: 0, judged: 1 };
function vettedFirst(claims) {
  return claims
    .map((claim, order) => ({ claim, order, rank: claim.unverified_outlet ? 2 : CHECK_RANK[claim.outlet_check] ?? 2 }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map(row => row.claim);
}

// The findings the writer gets: the best `wanted` articles, plus at most
// MAX_POSTS posts on X on top, so a post never pushes an article out.
function forWriter(claims, wanted) {
  const isPost = claim => claim.source_kind === 'social';
  return [
    ...vettedFirst(claims.filter(claim => !isPost(claim))).slice(0, wanted),
    ...vettedFirst(claims.filter(isPost)).slice(0, MAX_POSTS),
  ];
}

export function hasModelKeys() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.ELEVENLABS_API_KEY);
}

// Every vetted domain: the several hundred outlets in sources/outlets.json, plus
// the older lists it was built from, so editing one file never loses a domain.
// A finding from one of these passes the door (checker/trust.js) as listed.
// Any other outlet goes to the AI source judge (rework R2).
export function vettedDomains(shelves = loadTopicShelves()) {
  return mergeDomains(listedDomains(), handCheckedDomains(shelves));
}

// The older lists, checked by hand on 2 December 2026: the trust list for
// proposed outlets, every country shelf in the registry, and every topic shelf.
export function handCheckedDomains(shelves = loadTopicShelves()) {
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
  // About 10 findings for 3 minutes, 16 for 5 and 24 for 10, instead of 5 for every length.
  const wanted = findingsWanted(request.length);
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
  // The door's lists (checker/trust.js): the vetted outlets; the forums, reader
  // blogs and press releases on their sites, which are not their own reporting;
  // and the blocklist (sources/blocklist.json).
  // A post on X from an account in an outlet's x_handles is listed too.
  const lists = { listed: vettedDomains(shelves), excluded: excludedAddresses(), blocked: blockedDomains(), handles: listedHandles() };
  // UNLISTED_SOURCES=drop brings back the strict door of A1: listed outlets only.
  const unlisted = process.env.UNLISTED_SOURCES === 'drop' ? 'drop' : 'judge';
  timings.routing_ms = Date.now() - routeStarted;
  logTiming('routing', timings.routing_ms);

  setStage(job, 'reading', 0.3);
  const outlets = topicMatch.shelf ? topicMatch.shelf.outlets : [];
  const shelfNames = outlets.map(outlet => outlet.name);
  // The one door (checker/trust.js). Each batch of findings goes through it as
  // it arrives. A listed outlet passes, an unlisted one waits for the AI source
  // judge, and the clearly unusable is dropped (a blocked site, no http(s) link).
  const turnedAway = [];
  const onDrop = (claim, reason) => turnedAway.push(`${claim.publication || 'a finding'}: ${reason}`);
  const admit = list => admitFindings(list, lists, { unlisted, onDrop });
  // Posts on X (social.js), when they are turned on: one request with its own
  // budget, started now so it runs alongside the feeds and the searches.
  const socialStarted = Date.now();
  const postsLater = socialEnabled()
    ? fetchOfficialPosts(question).then(posts => { timings.social_ms = Date.now() - socialStarted; return posts; })
    : Promise.resolve([]);
  const feedStarted = Date.now();
  const feedBatches = await Promise.all(outlets.map(outlet => loadFeeds(undefined, outlet.feeds, outlet)));
  let feedItems = feedBatches.flat();
  if (topicMatch.shelf) feedItems = feedItems.filter(item => textMatchesShelf(`${item.title} ${item.text_content}`, topicMatch.shelf));
  timings.feed_fetch_ms = Date.now() - feedStarted;
  logTiming('feed fetch', timings.feed_fetch_ms);
  let claims = admit(claimsFromItems(pickArticles(feedItems, question, wanted)));
  const searchStarted = Date.now();
  if (shouldSearch(question, claims)) {
    // Any subject, not only the shelves. The question itself is the search.
    // Listed outlets come first. The request is cancelled after the budget
    // instead of left running.
    const news = await loadSearch(question, language, { allowedDomains: lists.listed, excluded: lists.excluded, blocked: lists.blocked, unlisted, limit: wanted, timeoutMs: SEARCH_BUDGET_MS });
    if (news.length) {
      console.log(`[briefing] news search items ${news.length}`);
      claims = dedupeClaims([...claims, ...admit(claimsFromItems(news))]);
    }
  }
  if (shouldSearch(question, claims)) {
    // A subject the feeds do not mention has nowhere else to come from.
    // Eight seconds was cutting that search off before it returned.
    const budget = findingsAbout(question, claims) === 0 ? 20000 : SEARCH_BUDGET_MS;
    try {
      // The search is not limited to a list of domains. What it finds goes
      // through the door like every other finding.
      const articles = await waitAtMost(searchWeb(apiKey, question, language, { blocked: lists.blocked, listed: lists.listed }), budget, null);
      if (articles == null) console.log('[briefing] web search timed out');
      else {
        const found = admit(claimsFromQuotes(articles));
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
  job.scout = topicMatch.shelf
    ? { triggered: true, decided_by: 'curated-shelf', shelf: topicMatch.shelf.id, accepted: shelfNames, rejected: [], skipped: topicMatch.shelf.unavailable || [] }
    : { triggered: false, decided_by: 'trusted-search', shelf: null, accepted: [], rejected: [], skipped: [] };
  const posts = await postsLater;
  if (posts.length) {
    console.log(`[briefing] posts on X ${posts.length}`);
    claims = [...claims, ...admit(claimsFromItems(posts))];
  }

  // The door, right before the judge and the writer. Every path above already
  // admits its findings. This last pass is the guarantee that nothing added
  // later skips it.
  claims = vettedFirst(admit(claims));
  // Two steps run side by side, each cancelled after its budget:
  // - The AI source judge (judge.js): one call for every outlet that is not on
  //   the vetted list, answered from a 30-day cache when it can be. A blocked
  //   outlet is dropped. One the judge could not vouch for, because it was
  //   unsure, slow or down, stays marked unverified, and the gate makes every
  //   line that uses it name it.
  // - The article reader (article.js): the pages of the findings the writer
  //   will get, for their key paragraphs, with Google News links resolved.
  const stepsStarted = Date.now();
  const elapsed = stepsStarted - started;
  const beforeJudge = turnedAway.length;
  const [judged, read] = await Promise.all([
    judgeSources(sourcesToJudge(claims), { apiKey, timeoutMs: stepBudget(elapsed, JUDGE_BUDGET_MS) })
      .then(result => { timings.judge_ms = Date.now() - stepsStarted; return result; }),
    readArticles(forWriter(claims, wanted), { question, budgetMs: stepBudget(elapsed, ARTICLES_BUDGET_MS) })
      .then(result => { timings.article_download_ms = Date.now() - stepsStarted; return result; }),
  ]);
  const readById = new Map(read.claims.map(claim => [claim.claim_id, claim]));
  claims = applyVerdicts(claims.map(claim => readById.get(claim.claim_id) || claim), judged.verdicts, { onDrop });
  const judge = { ...judged.stats, blocked: turnedAway.length - beforeJudge };
  logTiming('source judge', timings.judge_ms);
  if (judge.sources) console.log(`[briefing] source judge: ${judge.outcome}, ${judge.sources} sources, ${judge.cached} cached, ${judge.blocked} findings blocked`);
  if (read.stats.asked) console.log(`[briefing] articles read ${read.stats.read} of ${read.stats.asked}, Google News links resolved ${read.stats.resolved}`);
  // A resolved Google News link names the real page now, so it passes the door
  // again: a forum or reader-blog page of a listed site is caught here.
  claims = admit(claims);
  if (turnedAway.length) console.log(`[briefing] the door turned away ${turnedAway.length} findings: ${[...new Set(turnedAway)].slice(0, 8).join('; ')}`);
  claims = forWriter(claims, wanted);
  const anchors = topicWords(question, claims);
  // Newest first, grouped into stories, old findings marked as background.
  claims = briefingMaterial(claims, question);
  const foundOutlets = outletNames(claims);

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
        industry: talksIndustry(hostId),
        listener: request.listener,
        memory: memory.note,
        localHour: request.localHour,
      });
    } catch (error) { job.note = error.message; }
  }
  timings.writing_ms = Date.now() - writeStarted;
  logTiming('writing', timings.writing_ms);
  const none = nothingFoundLine(language, foundOutlets);

  setStage(job, 'checking', 0.72);
  const checkStarted = Date.now();
  // The host's own wording is the episode. Raw findings are not read out in its place.
  // The gate (checker/briefing-gate.js) keeps a line only if what it says is in
  // the findings it cites, or, when it cites nothing, if it reports no news.
  const review = reviewBriefingScript(writerLines || [], {
    claimsById: byId, language, minutes, anchors, names: [name, hostId],
  });
  for (const line of review.dropped) console.log(`[briefing] dropped a ${line.kind} line: ${line.reasons.join('; ')}`);
  let spoken = trimToMax(review.lines, band.max);
  timings.checking_ms = Date.now() - checkStarted;
  logTiming('checking', timings.checking_ms);
  // An answer needs at least one line that rests on a finding. Host talk alone is not one.
  const hasAnswer = spoken.some(line => line.claim_ids.length > 0);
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
  const honest = empty || short ? coverageNote(estimated, band, claims.length, foundOutlets.join(', ')) : null;
  // The outlets the spoken lines rest on. Not the shelf, and not every outlet that was looked at.
  const usedClaims = [...new Set(spoken.flatMap(line => line.claim_ids))].map(id => byId[id]);
  const usedOutlets = outletNames(usedClaims);
  const checks = outletsByCheck(claims);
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
      memory: { returning: memory.returning, familiar: memory.familiar, follows: memory.follows, earlier: memory.earlier },
      stories: new Set(claims.map(claim => claim.story_key)).size,
      sources_checked: usedOutlets,
      // Every finding the door turned away: blocked, no http(s) link, an excluded
      // part of a site, or blocked by the source judge.
      untrusted_dropped: turnedAway.length,
      // The findings the writer got, by how far their outlet was vetted (rework R2).
      outlets: {
        listed: claims.filter(claim => claim.outlet_check === 'listed').length,
        judged: claims.filter(claim => claim.outlet_check === 'judged').length,
        unverified: claims.filter(claim => claim.unverified_outlet).length,
        unverified_names: checks.unverified,
      },
      judge,
      // The article pages read for their key paragraphs (rework R3).
      articles: read.stats,
      lines_dropped: review.dropped.length,
      // Share of the words between hello and goodbye that cite nothing. The gate caps it.
      unsourced_share: Math.round(unsourcedShare(spoken) * 100) / 100,
      scout: job.scout,
      background: spoken.filter(line => line.kind === 'explanation').length,
      target_seconds: `${band.min}-${band.max}`,
      estimated_seconds: estimated,
      timings,
    },
    transcript: spoken.map(line => ({
      kind: line.kind,
      // The page counts stories by story_id. Lines about one story share its key.
      story_id: line.claim_ids.length ? (byId[line.claim_ids[0]] && byId[line.claim_ids[0]].story_key) || line.claim_ids[0] : null,
      text: line.text,
      sources: line.sources || [],
      t: null,
    })),
    disclosure: disclosureFor(outletsByCheck(usedClaims), checks),
    audio_available: Boolean(audio && audio.length),
  };
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
}
