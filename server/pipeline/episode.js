// A typed question becomes one short episode.
// Feeds are read, a model proposes claims, the checker throws out anything
// it cannot tie to a quote, and only the surviving sentences are spoken.

import crypto from 'node:crypto';
import { validateClaims } from '../../checker/validate.js';
import { reviewSegment } from '../../checker/gate.js';
import { loadFeeds, pickArticles } from './rss.js';
import { extractClaims } from './openai.js';
import { speak } from './voice.js';

const GREETING = {
  en: name => `Hello ${name}. Here is what I could check.`,
  de: name => `Hallo ${name}. Das konnte ich pruefen.`,
  nl: name => `Hallo ${name}. Dit kon ik controleren.`,
};
const CLOSING = {
  en: 'That is the briefing. Each fact links to its article.',
  de: 'Das war die Meldung. Jede Tatsache verlinkt den Artikel.',
  nl: 'Dit was de briefing. Elk feit linkt naar het artikel.',
};
const NONE = {
  en: 'I could not check a source for that question.',
  de: 'Dafuer konnte ich keine Quelle pruefen.',
  nl: 'Daarvoor kon ik geen bron controleren.',
};

export function hasModelKeys() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.ELEVENLABS_API_KEY);
}

function setStage(job, stage, progress) {
  job.stage = stage;
  job.progress = progress;
}

export async function runEpisode(job, request) {
  const name = request.name || 'there';
  const language = request.language || 'en';
  const question = request.question || '';
  setStage(job, 'planning', 0.12);

  setStage(job, 'reading', 0.3);
  const articles = pickArticles(await loadFeeds(), question, 4);
  const verified = [];
  for (const article of articles) {
    article.article_id = crypto.createHash('sha1').update(article.permalink).digest('hex').slice(0, 12);
    let proposed = [];
    try {
      proposed = await extractClaims(process.env.OPENAI_API_KEY, article);
    } catch (error) {
      // One bad article should not throw away the others.
      job.note = error.message;
      continue;
    }
    const checked = validateClaims(article, proposed, article.article_id);
    for (const claim of checked) if (claim.status === 'verified') verified.push(claim);
  }

  setStage(job, 'writing', 0.5);
  const greet = (GREETING[language] || GREETING.en)(name);
  const lines = [{ kind: 'greeting', text: greet, claim_ids: [], sources: [] }];
  const byId = {};
  for (const claim of verified.slice(0, 4)) {
    byId[claim.claim_id] = claim;
    lines.push({
      kind: 'story',
      text: claim.statement,
      claim_ids: [claim.claim_id],
      sources: [{ url: claim.source_url, publication: claim.publication }],
    });
  }
  if (!verified.length) lines.push({ kind: 'closer', text: NONE[language] || NONE.en, claim_ids: [], sources: [] });
  lines.push({ kind: 'closer', text: CLOSING[language] || CLOSING.en, claim_ids: [], sources: [] });

  setStage(job, 'checking', 0.72);
  const spoken = [];
  for (const line of lines) {
    const verdict = reviewSegment(line, byId);
    if (!verdict.ok) continue;
    spoken.push(line);
  }
  if (!spoken.length) throw new Error('Every sentence was dropped by the checker.');

  setStage(job, 'recording', 0.84);
  const script = spoken.map(line => line.text).join(' ');
  let audio = null;
  try {
    audio = await speak(process.env.ELEVENLABS_API_KEY, script);
  } catch (error) {
    job.note = error.message;
  }

  job.audio = audio;
  job.result = {
    run_id: job.id,
    version: 'beta-feeds',
    profile: {
      listener_name: name,
      duration_seconds: 90,
      language,
      character: { id: 'pip', name: 'Pip' },
    },
    planner: {
      interpretation: question || 'The latest stories I could check.',
      better_character: null,
      short_reason: verified.length ? null : (NONE[language] || NONE.en),
    },
    script_checks: { short_note: verified.length ? null : (job.note || null), mode: 'beta-feeds', verified: verified.length },
    transcript: spoken.map(line => ({
      kind: line.kind,
      story_id: line.claim_ids[0] || null,
      text: line.text,
      sources: line.sources || [],
      t: null,
    })),
    disclosure: 'Spoken from claims that matched a quote in the feed. This is a test episode.',
    audio_available: Boolean(audio && audio.length),
  };
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
}
