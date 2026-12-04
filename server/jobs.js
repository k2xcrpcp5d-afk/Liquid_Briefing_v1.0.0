// Jobs are the "is it ready yet?" notes the page polls.
// With no Supabase key, they live in memory, which is enough to run the sample
// on a laptop. When SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, each
// job is also written to the jobs table. The service key stays on the server.
import crypto from 'node:crypto';
import { sampleResult } from './sample-episode.js';
import { hasModelKeys, runEpisode } from './pipeline/episode.js';

let realEpisodes = 0;

const jobs = new Map();

// Same stage names the page already draws, so the waiting screen moves for real.
const STAGES = [
  ['start', 0.04],
  ['planning', 0.12],
  ['reading', 0.3],
  ['writing', 0.5],
  ['checking', 0.72],
  ['recording', 0.84],
];

const delay = ms => new Promise(r => setTimeout(r, ms));

export function requestFrom(body) {
  const wrapped = (body && body.profile) || {};
  const account = wrapped.profile || wrapped;
  const today = wrapped.today || {};
  const language = ['en', 'de', 'nl'].includes(today.language) ? today.language : account.language;
  const length = ['short', 'medium', 'long'].includes(today.length) ? today.length : account.default_length;
  // The listener's hour, 0 to 23, so the host says "good morning" only in the morning.
  // Only a whole number counts: "", "8" or true would otherwise read as an hour.
  const hour = today.local_hour;
  return {
    name: String(account.display_name || 'Ada').slice(0, 30),
    question: String((body && body.question) || today.question || '').slice(0, 400),
    language: ['en', 'de', 'nl'].includes(language) ? language : 'en',
    length: ['short', 'medium', 'long'].includes(length) ? length : 'short',
    host: String(today.character || account.character || 'pip'),
    listener: [
      account.country ? `Country: ${account.country}.` : '',
      account.identity ? `Day: ${account.identity}.` : '',
      account.expertise ? `How close they follow the news: ${account.expertise}.` : '',
      Array.isArray(account.topics) && account.topics.length ? `Follows: ${account.topics.join(', ')}.` : '',
      Array.isArray(account.companies) && account.companies.length ? `Companies: ${account.companies.join(', ')}.` : '',
    ].filter(Boolean).join(' '),
    memory: sanitizeMemory((body && body.memory) || account.memory),
    localHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null,
  };
}

function sanitizeMemory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 8).map(row => ({
    question: String((row && row.question) || '').slice(0, 200),
    summary: String((row && row.summary) || '').slice(0, 280),
  })).filter(row => row.question);
}

// The page sends "Authorization: Bearer <token>". We only read the user id
// out of the middle part so the row can belong to that person. Checking the
// signature is week 3, when jobs start costing money.
function userIdFrom(header) {
  if (!header || !header.startsWith('Bearer ')) return null;
  const parts = header.slice(7).split('.');
  if (parts.length < 2) return null;
  try {
    const json = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return json.sub || null;
  } catch {
    return null;
  }
}

async function saveToSupabase(job) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  const row = {
    id: job.id,
    user_id: job.user_id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    result: job.result,
    error: job.error,
  };
  try {
    const res = await fetch(url.replace(/\/$/, '') + '/rest/v1/jobs?on_conflict=id', {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(row),
    });
    if (!res.ok) console.error('Could not save job to Supabase:', res.status, await res.text());
  } catch (err) {
    console.error('Could not reach Supabase:', err.message);
  }
}

export function publicJob(job) {
  return {
    job_id: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    label: job.label,
    error: job.error,
    has_audio: !!(job.result && job.result.audio_available),
    result: job.status === 'done' ? job.result : null,
  };
}

export function getJob(id) {
  return jobs.get(id) || null;
}

export function createJob(body, authHeader) {
  const id = crypto.randomUUID();
  const job = {
    id,
    user_id: userIdFrom(authHeader),
    status: 'running',
    stage: 'start',
    progress: 0.04,
    label: 'Reading your profile',
    result: null,
    error: null,
    created_at: new Date().toISOString(),
  };
  jobs.set(id, job);
  const request = requestFrom(body);
  // Tests set SAMPLE_INSTANT so they never call OpenAI or ElevenLabs.
  const real = process.env.SAMPLE_INSTANT !== '1' && hasModelKeys();
  const limit = Number(process.env.MAX_REAL_EPISODES || 8);
  if (real && realEpisodes >= limit) {
    job.status = 'error';
    job.error = `Stopped after ${limit} real episodes so a test cannot keep spending credit.`;
    return job;
  }
  if (real) realEpisodes += 1;
  const run = real ? runEpisode(job, request) : runSample(job, request.name);
  run.catch(err => {
    job.status = 'error';
    job.error = err.message;
  });
  return job;
}

async function runSample(job, name) {
  const instant = process.env.SAMPLE_INSTANT === '1';
  const step = instant ? 0 : 450;
  for (const [stage, progress] of STAGES) {
    job.stage = stage;
    job.progress = progress;
    job.label = stage;
    if (step) await delay(step);
  }
  job.status = 'done';
  job.progress = 1;
  job.stage = 'done';
  job.result = sampleResult(name);
  await saveToSupabase(job);
}
