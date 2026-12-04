// The web server. One program:
//   /            the listener page (Vite serves the files in web/)
//   /api/jobs    start a sample episode, then poll it
//   /check       the private claim checker
// Week 1 and 2 do not call OpenAI or ElevenLabs. There is no key to leak.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJob, getJob, publicJob } from './jobs.js';
import { hasModelKeys } from './pipeline/episode.js';
import { sampleAudio } from './sample-episode.js';
import { checkClaims, checkPage, readClaims } from './check-page.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function createApp({ frontend = true } = {}) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.get('/api/ready', (_req, res) => {
    res.json({ real: hasModelKeys() });
  });

  app.post('/api/jobs', (req, res) => {
    const job = createJob(req.body || {}, req.get('authorization') || '');
    res.status(202).json({ job_id: job.id });
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = getJob(req.params.id);
    if (!job) return res.status(404).json({ job_id: req.params.id, status: 'unknown' });
    res.json(publicJob(job));
  });

  app.get('/api/jobs/:id/audio', (req, res) => {
    const job = getJob(req.params.id);
    if (!job || job.status !== 'done' || !job.result || !job.result.audio_available) {
      return res.status(404).type('text/plain').send('No audio for this job yet.');
    }
    res.set('Content-Type', 'audio/mpeg');
    res.send(job.audio || sampleAudio());
  });

  app.get('/check', (_req, res) => {
    res.type('html').send(checkPage());
  });

  app.post('/check', (req, res) => {
    const articleText = req.body.article || '';
    try {
      const claims = readClaims(req.body.claims || '[]');
      const results = checkClaims(articleText, claims);
      res.type('html').send(checkPage({ articleText, claimsText: req.body.claims, results }));
    } catch (err) {
      res.status(400).type('html').send(checkPage({
        articleText,
        claimsText: req.body.claims || '',
        error: err.message,
      }));
    }
  });

  if (frontend) await attachFrontend(app);
  return app;
}

async function attachFrontend(app) {
  // Vite builds and serves web/ while you are learning locally.
  // NODE_ENV=production serves the already-built dist/ folder instead.
  if (process.env.NODE_ENV === 'production') {
    const dist = path.join(root, 'dist');
    // The crew clips (web/public/crew/v1/, copied into dist/ by the build) have their version in
    // the path, so a browser may keep them for a year. A missing clip is a real 404, not the page.
    app.use('/crew', express.static(path.join(dist, 'crew'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(dist));
    app.get(/^(?!\/api\/|\/check$).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
    return;
  }
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: path.join(root, 'web', 'vite.config.js'),
    server: { middlewareMode: true },
    // 'spa' makes a visit to / return web/index.html. 'custom' would not.
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

export async function start() {
  const app = await createApp();
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () => {
    console.log(`Liquid Briefing is at http://localhost:${port}`);
    console.log(`Claim checker is at http://localhost:${port}/check`);
    if (!process.env.SUPABASE_URL) console.log('No Supabase key set. The sample briefing works without an account.');
  });
  return server;
}
