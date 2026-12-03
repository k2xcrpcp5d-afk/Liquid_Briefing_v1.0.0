// The trusted list, the allowlist, and a canned episode where a made-up
// sentence must be thrown away before the voice is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkScript } from '../server/pipeline/voice.js';
import { fetchIfAllowed } from '../server/pipeline/rss.js';
import { createApp } from '../server/app.js';
import {
  COUNTRIES, TOPICS, domainAllowed, loadRegistry, routeByKeywords, selectOutlets,
} from '../server/pipeline/registry.js';

const quote = 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday';

test('the registry has a country, a topic, and at most five outlets', () => {
  const registry = loadRegistry();
  assert.ok(registry.slices.length >= 4);
  for (const slice of registry.slices) {
    assert.ok(COUNTRIES.includes(slice.country), slice.country);
    assert.ok(TOPICS.includes(slice.topic), slice.topic);
    assert.ok(slice.outlets.length >= 1 && slice.outlets.length <= 5);
    for (const outlet of slice.outlets) {
      assert.ok(outlet.name && outlet.homepage && outlet.language && outlet.why);
      assert.equal(outlet.feed_status, 'ok');
      assert.ok(outlet.feeds.length >= 1);
      assert.ok(outlet.domains.length >= 1);
      for (const feed of outlet.feeds) assert.ok(feed.startsWith('https://'));
    }
  }
  assert.ok(registry.unavailable.some(item => item.name === 'Reuters'));
});

test('a page outside the registry is never fetched', async () => {
  let called = false;
  const text = await fetchIfAllowed('https://evil.example/story', ['ndr.de', 'bbc.co.uk'], async () => {
    called = true;
    return { ok: true, text: async () => 'should not run' };
  });
  assert.equal(called, false);
  assert.equal(text, '');
  assert.equal(domainAllowed('https://www.ndr.de/hamburg/story', ['ndr.de']), true);
  assert.equal(domainAllowed('https://evil.example/story', ['ndr.de']), false);
});

test('Hamburg routes to the local shelf, not the whole web', () => {
  const registry = loadRegistry();
  const route = routeByKeywords('Was gibt es Neues in Hamburg?', 'de');
  assert.deepEqual(route, { country: 'DE', region: 'Hamburg', topic: 'local' });
  const { outlets } = selectOutlets(registry, route);
  const names = outlets.map(outlet => outlet.name);
  assert.ok(names.includes('NDR Hamburg'));
  assert.ok(names.includes('BBC World'));
  assert.equal(names.includes('NOS'), false);
});

test('a fabricated sentence is dropped before the voice is called', async () => {
  const previous = {
    fetch: global.fetch,
    openai: process.env.OPENAI_API_KEY,
    eleven: process.env.ELEVENLABS_API_KEY,
    instant: process.env.SAMPLE_INSTANT,
    open: process.env.OPEN_WEB_FALLBACK,
  };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  delete process.env.SAMPLE_INSTANT;
  delete process.env.OPEN_WEB_FALLBACK;
  const spoken = [];
  const rss = `<?xml version="1.0"?><rss><channel><item>
<title>Hamburg prices</title>
<link>https://www.ndr.de/norland</link>
<description>${quote}.</description>
</item></channel></rss>`;
  global.fetch = async (url, options) => {
    const address = String(url);
    if (address.startsWith('http://127.0.0.1') || address.startsWith('http://localhost')) return previous.fetch(url, options);
    if (address.includes('elevenlabs.io')) {
      spoken.push(JSON.parse(options.body).text);
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]).buffer };
    }
    if (address.includes('/v1/responses')) {
      return { ok: true, json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ articles: [{ title: 'Hamburg prices', url: 'https://www.ndr.de/norland', publisher: 'NDR Hamburg', quotes: [quote] }] }) }] }] }) };
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body);
      const system = body.messages ? body.messages[0].content : '';
      if (system.includes('Classify a news question')) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ country: 'DE', region: 'Hamburg', topic: 'local' }) } }] }) };
      }
      if (system.includes('spoken news briefing')) {
        const user = JSON.parse(body.messages[1].content);
        const id = user.claims[0].id;
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ segments: [
          { kind: 'story', text: 'Norland producer prices rose 0.4% in October from the previous month.', claim_ids: [id] },
          { kind: 'story', text: 'The chancellor resigned yesterday and bought a secret island.', claim_ids: [] },
        ] }) } }] }) };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ claims: [{ statement: 'Norland producer prices rose 0.4% in October from the previous month.', evidence_quote: quote, claim_type: 'data_release' }] }) } }] }) };
    }
    if (address.includes('evil.example')) throw new Error('fetched a site that is not in the registry');
    return { ok: true, text: async () => rss };
  };
  const app = await createApp({ frontend: false });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const created = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Hamburg', profile: { profile: { display_name: 'Ada', language: 'en' }, today: { language: 'en', length: 'short' } } }),
    });
    const { job_id } = await created.json();
    let done;
    for (let i = 0; i < 40; i++) {
      done = await (await fetch(`http://127.0.0.1:${server.address().port}/api/jobs/${job_id}`)).json();
      if (done.status === 'done' || done.status === 'error') break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(done.status, 'done', done.error);
    const said = (done.result.transcript || []).map(line => line.text).join(' ');
    assert.match(said, /0\.4%/);
    assert.equal(/secret island/.test(said), false);
    assert.equal(spoken.some(part => /secret island/.test(part)), false);
    assert.ok(done.result.transcript.some(line => (line.sources || []).some(source => /NDR Hamburg/.test(source.publication))));
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
    if (previous.instant == null) delete process.env.SAMPLE_INSTANT; else process.env.SAMPLE_INSTANT = previous.instant;
    if (previous.open == null) delete process.env.OPEN_WEB_FALLBACK; else process.env.OPEN_WEB_FALLBACK = previous.open;
  }
});

test('a long script is split instead of cut at 2500 characters', () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here so the script grows past one request.`).join(' ');
  assert.ok(text.length > 2500);
  const parts = chunkScript(text);
  assert.ok(parts.length >= 2);
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text);
  assert.ok(parts.every(part => part.length <= 2500));
});
