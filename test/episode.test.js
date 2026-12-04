// The real button, with the network replaced by canned replies.
// This proves the path from a question to a checked sentence and an audio file
// without spending credit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { parseFeed, pickArticles } from '../server/pipeline/rss.js';

const quote = 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday';
// The outlet has to be on the vetted list now (A1). example.com was a stand-in and is refused.
const page = 'https://www.bbc.co.uk/news/norland';
const rss = `<?xml version="1.0"?><rss><channel><item>
<title>Norland prices</title>
<link>${page}</link>
<description>${quote}.</description>
</item></channel></rss>`;

function json(body) {
  return { ok: true, json: async () => body, text: async () => JSON.stringify(body) };
}

async function withServer(fn) {
  const app = await createApp({ frontend: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    await fn(server.address().port);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}

test('a feed item can be chosen when the question shares a word', () => {
  const items = parseFeed(rss, 'NDR Hamburg');
  assert.equal(items.length, 1);
  const picked = pickArticles(items, 'What happened to Norland prices?');
  assert.equal(picked.length, 1);
  assert.equal(pickArticles(items, 'unrelated zebra question').length, 0);
});

test('a question becomes a checked episode when the keys are set', async () => {
  const previous = {
    fetch: global.fetch,
    openai: process.env.OPENAI_API_KEY,
    eleven: process.env.ELEVENLABS_API_KEY,
    instant: process.env.SAMPLE_INSTANT,
  };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  delete process.env.SAMPLE_INSTANT;
  const audio = Buffer.from('ID3-fake-audio-bytes-for-the-player-test');
  global.fetch = async (url, options) => {
    const address = String(url);
    if (address.startsWith('http://127.0.0.1') || address.startsWith('http://localhost')) return previous.fetch(url, options);
    if (address.includes('/v1/responses')) {
      return json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ articles: [{ title: 'Norland prices', url: page, publisher: 'BBC', quotes: [quote] }] }) }] }] });
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body || '{}');
      const system = body.messages ? body.messages[0].content : '';
      if (system.includes('spoken news briefing')) {
        const user = JSON.parse(body.messages[1].content);
        const id = user.claims[0].id;
        return json({ choices: [{ message: { content: JSON.stringify({ segments: [
          { kind: 'greeting', text: 'Hi Ada, welcome back to your morning briefing.', claim_ids: [] },
          { kind: 'explanation', text: 'Norland is what you asked about, so here is the picture in plain words.', claim_ids: [] },
          { kind: 'finding', text: 'Prices there rose 0.4% in October from the previous month.', claim_ids: [id] },
          { kind: 'outlook', text: 'The next thing to watch is whether that pace holds.', claim_ids: [] },
        ] }) } }] });
      }
      return json({ choices: [{ message: { content: '{}' } }] });
    }
    if (address.includes('elevenlabs.io')) {
      return { ok: true, arrayBuffer: async () => audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) };
    }
    return { ok: true, text: async () => rss };
  };
  try {
    await withServer(async port => {
      const created = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Norland prices', profile: { profile: { display_name: 'Ada' }, today: { language: 'en' } } }),
      });
      const { job_id } = await created.json();
      let done;
      for (let i = 0; i < 40; i++) {
        const res = await fetch(`http://127.0.0.1:${port}/api/jobs/${job_id}`);
        done = await res.json();
        if (done.status === 'done' || done.status === 'error') break;
        await new Promise(r => setTimeout(r, 20));
      }
      assert.equal(done.status, 'done', done.error);
      assert.ok(done.result.transcript.some(line => /0\.4%/.test(line.text)));
      assert.ok(done.result.transcript.some(line => (line.sources || []).some(source => source.url === page)));
      assert.equal(done.has_audio, true);
      const sound = await fetch(`http://127.0.0.1:${port}/api/jobs/${job_id}/audio`);
      assert.equal(sound.status, 200);
      assert.ok((await sound.arrayBuffer()).byteLength > 20);
    });
  } finally {
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
    if (previous.instant == null) delete process.env.SAMPLE_INSTANT; else process.env.SAMPLE_INSTANT = previous.instant;
  }
});
