// Proves the sample button's server side without opening a browser.
// SAMPLE_INSTANT skips the short waits between stages.
process.env.SAMPLE_INSTANT = '1';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

async function withServer(fn) {
  const app = await createApp({ frontend: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    await fn(port);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}

async function waitUntilDone(port, id) {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`http://127.0.0.1:${port}/api/jobs/${id}`);
    const body = await res.json();
    if (body.status === 'done' || body.status === 'error') return body;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('job did not finish');
}

test('a sample job finishes and can be polled', async () => {
  await withServer(async port => {
    const created = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { profile: { display_name: 'Ada' } }, question: 'What is new?' }),
    });
    assert.equal(created.status, 202);
    const { job_id } = await created.json();
    assert.ok(job_id);
    const done = await waitUntilDone(port, job_id);
    assert.equal(done.status, 'done');
    assert.equal(done.has_audio, true);
    assert.ok(done.result.transcript.some(line => /0\.4%/.test(line.text)));
    assert.match(done.result.disclosure, /Sample only/);
    const audio = await fetch(`http://127.0.0.1:${port}/api/jobs/${job_id}/audio`);
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get('content-type'), /audio/);
    const bytes = Buffer.from(await audio.arrayBuffer());
    assert.ok(bytes.length > 100);
  });
});

test('the server reports when the API keys are missing', async () => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  await withServer(async port => {
    const res = await fetch(`http://127.0.0.1:${port}/api/ready`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).real, false);
  });
});

test('an unknown job does not invent an episode', async () => {
  await withServer(async port => {
    const res = await fetch(`http://127.0.0.1:${port}/api/jobs/missing`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.status, 'unknown');
  });
});

test('the check page keeps a true claim and rejects a paraphrase', async () => {
  await withServer(async port => {
    const page = await fetch(`http://127.0.0.1:${port}/check`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Which claims survived/);
    const article = 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday.';
    const claims = JSON.stringify([
      {
        statement: 'Norland producer prices rose 0.4% in October from the previous month.',
        evidence_quote: 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday',
        claim_type: 'data_release',
        figure: { value: 0.4, value_text: '0.4%', unit: 'percent', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
      },
      {
        statement: 'Norland producer prices rose 0.4% in October from the previous month.',
        evidence_quote: 'Prices jumped a little in October, officials noted on Thursday morning',
        claim_type: 'data_release',
      },
    ]);
    const res = await fetch(`http://127.0.0.1:${port}/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ article, claims }),
    });
    const out = await res.text();
    assert.match(out, /1 kept, 1 rejected/);
    assert.match(out, /evidence_not_found_in_article/);
  });
});
