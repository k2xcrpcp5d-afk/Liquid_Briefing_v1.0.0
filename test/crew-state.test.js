// The animated hosts (Iris's clips). The rules live in web/parts/crew-state.js, which has
// no browser code, so they can be checked here. No keys, no network, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CLIP_MS, CREW_DIR, HOSTS, STATES, crewAsset, crewFiles, crewStart, crewStep, crewView,
  hostId, lineKey, motionAllowed, msToBoundary, pickFormat, prefetchPlan,
  FILL_STAGES, FILL_TICK_MS, fillDone, fillReport, fillStart, fillTick,
} from '../web/parts/crew-state.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'web', 'public');

// Feed a list of events into a fresh host and return the model after the last one.
function run(events, opts) {
  return events.reduce((m, e) => crewStep(m, e), crewStart(opts));
}

test('a host starts idle', () => {
  const m = crewStart();
  assert.equal(m.state, 'idle');
  assert.equal(m.next, null);
});

test('the host talks as soon as the audio plays', () => {
  assert.equal(run(['play']).state, 'talking');
  assert.equal(run(['playing']).state, 'talking');
});

test('pause, ended and waiting stop the talking at once', () => {
  for (const stop of ['pause', 'ended', 'waiting']) {
    const m = run(['play', stop]);
    assert.equal(m.state, 'idle', stop);
    assert.equal(m.next, null, stop);
  }
});

test('making an episode shows thinking, at the end of the loop on screen', () => {
  const waiting = run(['generate']);
  assert.equal(waiting.state, 'idle', 'the idle loop finishes first');
  assert.equal(waiting.next, 'thinking');
  assert.equal(crewStep(waiting, 'boundary').state, 'thinking');
});

test('ready plays happy once, then idle when the clip ends', () => {
  const thinking = run(['generate', 'boundary']);
  const ready = crewStep(thinking, 'ready');
  assert.equal(ready.state, 'thinking', 'the thinking loop finishes first');
  assert.equal(ready.next, 'happy');
  const happy = crewStep(ready, 'boundary');
  assert.equal(happy.state, 'happy');
  const done = crewStep(happy, 'clip-end');
  assert.equal(done.state, 'idle', 'the clip has ended, so no extra wait');
  assert.equal(done.next, null);
});

test('ready while the audio plays keeps the host talking, with no late reaction', () => {
  const m = run(['generate', 'boundary', 'play', 'ready']);
  assert.equal(m.state, 'talking');
  assert.equal(m.next, null);
  assert.equal(crewStep(m, 'pause').state, 'idle');
});

test('audio during the happy reaction takes over at once, and the reaction does not come back', () => {
  const happy = run(['ready', 'boundary']);
  assert.equal(happy.state, 'happy');
  const talking = crewStep(happy, 'play');
  assert.equal(talking.state, 'talking');
  assert.equal(crewStep(talking, 'pause').state, 'idle');
});

test('changes that can wait never interrupt talking', () => {
  let m = run(['play']);
  for (const e of ['generate', 'boundary', 'ready', 'boundary', 'clip-end', 'failed', 'boundary']) {
    m = crewStep(m, e);
    assert.equal(m.state, 'talking', e);
    assert.equal(m.next, null, e);
  }
  assert.equal(crewStep(m, 'pause').state, 'idle');
});

test('when the audio stops while an episode is still being made, the host thinks again', () => {
  const m = run(['generate', 'boundary', 'play', 'pause']);
  assert.equal(m.state, 'thinking');
});

test('a failed episode goes back to idle, and reset starts over', () => {
  assert.equal(crewStep(run(['generate', 'boundary', 'failed']), 'boundary').state, 'idle');
  const m = crewStep(run(['play', 'generate']), 'reset');
  assert.deepEqual(m, crewStart());
  assert.equal(crewStep(crewStart(), 'something-new').state, 'idle', 'unknown events change nothing');
});

test('reduced motion: stills only, and every change happens at once', () => {
  for (const host of HOSTS) {
    for (const state of STATES) {
      const view = crewView(host, state, { motion: false });
      assert.equal(view.clip, null, `${host} ${state}`);
      assert.match(view.still, /\.webp$/);
    }
    // all clips start on the same calm pose, so happy swaps to a smiling frame instead
    assert.equal(crewView(host, 'happy', { motion: false }).still, `${CREW_DIR}still/${host}-happy.webp`);
    assert.equal(crewView(host, 'idle', { motion: false }).still, `${CREW_DIR}poster/${host}-idle.webp`);
  }
  const still = { motion: false };
  assert.equal(run(['generate'], still).state, 'thinking');
  const ready = run(['generate', 'ready'], still);
  assert.equal(ready.state, 'happy');
  assert.equal(crewStep(ready, 'clip-end').state, 'idle');
  assert.equal(motionAllowed({}), true);
  assert.equal(motionAllowed({ reducedMotion: true }), false);
  assert.equal(motionAllowed({ saveData: true }), false);
});

test('with motion, a host shows its clip, and happy does not loop', () => {
  const view = crewView('tide', 'talking', { format: 'webm' });
  assert.equal(view.clip, `${CREW_DIR}webm/tide-talking.webm`);
  assert.equal(view.still, `${CREW_DIR}poster/tide-talking.webp`);
  assert.equal(view.loop, true);
  assert.equal(crewView('tide', 'happy', { format: 'webp' }).clip, `${CREW_DIR}webp/tide-happy.webp`);
  assert.equal(crewView('tide', 'happy').loop, false);
});

test('a host that cannot be seen keeps no clip, only its poster (hidden screens hold no video)', () => {
  for (const host of HOSTS) {
    for (const state of STATES) {
      const hidden = crewView(host, state, { visible: false });
      assert.equal(hidden.clip, null, `${host} ${state}`);
      // the poster is the clip's first frame, so the clip can come back later without a jump
      assert.equal(hidden.still, `${CREW_DIR}poster/${host}-${state}.webp`, `${host} ${state}`);
    }
  }
  assert.equal(crewView('pip', 'talking', { visible: true }).clip, `${CREW_DIR}webm/pip-talking.webm`);
  assert.equal(crewView('pip', 'talking').clip, `${CREW_DIR}webm/pip-talking.webm`, 'seen unless told otherwise');
});

test('Safari and every iPhone browser get WebP; Chrome, Firefox and Edge get WebM', () => {
  const ua = {
    chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
    iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15',
  };
  for (const name of ['chrome', 'chromeMac', 'edge', 'firefox', 'android']) {
    assert.equal(pickFormat({ userAgent: ua[name], canPlayVp9: true }), 'webm', name);
  }
  for (const name of ['safariMac', 'iphone', 'iphoneChrome', 'iphoneEdge']) {
    assert.equal(pickFormat({ userAgent: ua[name], canPlayVp9: true }), 'webp', name);
  }
  // an iPad asking for the desktop page looks like a Mac, but it has a touch screen
  assert.equal(pickFormat({ userAgent: ua.safariMac, maxTouchPoints: 5, canPlayVp9: true }), 'webp');
  // a browser that cannot play VP9 at all gets the WebP too
  assert.equal(pickFormat({ userAgent: ua.firefox, canPlayVp9: false }), 'webp');
});

test('file addresses are built from host, state and kind', () => {
  assert.equal(crewAsset('/crew/v1/', 'pip', 'idle', 'webm'), '/crew/v1/webm/pip-idle.webm');
  assert.equal(crewAsset('/crew/v1/', 'pip', 'idle', 'webp'), '/crew/v1/webp/pip-idle.webp');
  assert.equal(crewAsset('/crew/v1/', 'pip', 'thinking', 'poster'), '/crew/v1/poster/pip-thinking.webp');
  assert.equal(crewAsset('/crew/v1/', 'pip', 'talking', 'still'), '/crew/v1/poster/pip-talking.webp');
  assert.equal(crewAsset('/crew/v1/', 'pip', 'happy', 'still'), '/crew/v1/still/pip-happy.webp');
  assert.equal(crewAsset('web/public/crew/v1/', 'rain', 'happy', 'webm'), 'web/public/crew/v1/webm/rain-happy.webm');
  // unknown names fall back to Dewey and idle instead of asking for a file that does not exist
  assert.equal(hostId('nobody'), 'dewey');
  assert.equal(crewAsset('/c/', 'nobody', 'dancing', 'webm'), '/c/webm/dewey-idle.webm');
});

test('only the host on screen is fetched early', () => {
  for (const host of HOSTS) {
    for (const moment of ['generate', 'thinking', 'player']) {
      for (const format of ['webm', 'webp']) {
        const plan = prefetchPlan(host, moment, { format });
        assert.ok(plan.length > 0, `${host} ${moment}`);
        for (const url of plan) {
          assert.ok(url.includes(`/${host}-`), url);
          assert.ok(url.endsWith('.' + format), url);
          for (const other of HOSTS.filter(h => h !== host)) assert.ok(!url.includes(`/${other}-`), url);
        }
      }
    }
  }
  assert.deepEqual(prefetchPlan('pip', 'generate'), [`${CREW_DIR}webm/pip-thinking.webm`, `${CREW_DIR}webm/pip-talking.webm`]);
  assert.deepEqual(prefetchPlan('pip', 'thinking'), [`${CREW_DIR}webm/pip-happy.webm`]);
  assert.deepEqual(prefetchPlan('pip', 'generate', { motion: false }), [], 'reduced motion fetches no clips');
  assert.deepEqual(prefetchPlan('pip', 'somewhere'), []);
});

test('a waiting change happens at the end of the current loop, never later than one clip', () => {
  assert.equal(CLIP_MS, 3000);
  assert.equal(msToBoundary(0), 3000);
  assert.equal(msToBoundary(1000), 2000);
  assert.equal(msToBoundary(2999), 1);
  assert.equal(msToBoundary(4500), 1500, 'the second time round the loop');
  assert.equal(msToBoundary(NaN), 3000);
  assert.equal(msToBoundary(500, 2000), 1500);
});

test('thinking and happy come with a line of text in all three languages', () => {
  assert.equal(lineKey('thinking'), 'crewThinking');
  assert.equal(lineKey('happy'), 'crewReady');
  assert.equal(lineKey('idle'), null);
  assert.equal(lineKey('talking'), null);
  const src = fs.readFileSync(path.join(root, 'web', 'parts', 'i18n.js'), 'utf8');
  const STR = new Function('navigator', src + '\nreturn STR;')({ languages: ['en'], language: 'en' });
  for (const lang of ['en', 'de', 'nl']) {
    for (const key of ['crewThinking', 'crewReady']) {
      assert.equal(typeof STR[lang][key], 'string', `${lang}.${key}`);
      assert.ok(STR[lang][key].length > 3, `${lang}.${key}`);
    }
  }
});

test('every file the page can ask for is in the repo, and nothing else', () => {
  const files = crewFiles(CREW_DIR);
  assert.equal(files.length, HOSTS.length * STATES.length * 3 + HOSTS.length, '6 hosts x 4 states x (webm, webp, poster) + 6 happy stills');
  for (const file of files) {
    const full = path.join(publicDir, file);
    assert.ok(fs.existsSync(full), `missing ${file}`);
    const head = Buffer.alloc(12);
    const fd = fs.openSync(full, 'r');
    fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    if (file.endsWith('.webm')) assert.equal(head.subarray(0, 4).toString('hex'), '1a45dfa3', `${file} is not a WebM file`);
    else assert.equal(head.toString('latin1', 0, 4) + head.toString('latin1', 8, 12), 'RIFFWEBP', `${file} is not a WebP file`);
  }
  // copy only what the page uses: no stray files (mp4, png, notes) in the crew folder
  const onDisk = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else onDisk.push(path.relative(publicDir, full).split(path.sep).join('/'));
    }
  };
  walk(path.join(publicDir, CREW_DIR));
  assert.deepEqual(onDisk.sort(), [...files].sort());
});

test('the old drawn crew is gone from the page sources', () => {
  assert.equal(fs.existsSync(path.join(root, 'web', 'parts', 'liquid-crew.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'web', 'parts', 'dewey.js')), false);
  const sources = ['app.js', 'body.html', 'base.css', 'extra.css', 'i18n.js', 'crew.js', 'page.tpl.html']
    .map(f => path.join(root, 'web', 'parts', f))
    .concat([path.join(root, 'web', 'src', 'main.js'), path.join(root, 'web', 'build_page.js')]);
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    for (const old of ['lb-crew', 'lb-dewey', 'dewey(', '__DEWEY__', 'liquid-crew', 'drip-every', '--lb-shade']) {
      assert.ok(!text.includes(old), `${path.relative(root, file)} still mentions ${old}`);
    }
  }
});

test('the GitHub Pages build points at the clips with an address relative to the page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-pages-'));
  try {
    const out = path.join(dir, 'index.html');
    execFileSync(process.execPath, [path.join(root, 'web', 'build_page.js'), path.join(root, 'web', 'config.site.json'), out], { stdio: 'pipe' });
    const html = fs.readFileSync(out, 'utf8');
    const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
    assert.doesNotThrow(() => new Function(script), 'the page script must be valid JavaScript');
    assert.match(script, /customElements\.define\('lb-host'/);
    const url = script.match(/const BASE = "([^"]*)"/);
    assert.ok(url, 'the crew address is filled in');
    assert.ok(!path.isAbsolute(url[1]) && !/^\w+:/.test(url[1]), 'relative, so it works on GitHub Pages and from a folder');
    assert.ok(url[1].endsWith('/'), 'a folder: file names are added to it');
    assert.equal(path.resolve(dir, url[1]), path.resolve(publicDir, CREW_DIR));
    for (const old of ['lb-crew', 'lb-dewey', 'dewey(']) assert.ok(!html.includes(old), old);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // the committed copies of the public page use the same files
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('"web/public/crew/v1/"'));
  assert.ok(fs.readFileSync(path.join(root, 'web', 'site', 'index.html'), 'utf8').includes('"../public/crew/v1/"'));
});

// ---- the water that rises behind the thinking host while an episode is made ----------------

// Tick the water n times (n x 250 ms) and return every level on screen, in order.
function ticks(fill, n) {
  const levels = [];
  for (let i = 0; i < n; i++) {
    fill = fillTick(fill);
    levels.push(fill.shown);
  }
  return { fill, levels };
}
const rising = levels => levels.every((v, i) => i === 0 || v >= levels[i - 1]);
// The page gives up after 12 minutes: the most ticks one episode can see.
const LONGEST = 720 * 1000 / FILL_TICK_MS;

test('the water starts empty and creeps toward the first stage, never past it', () => {
  const start = fillStart();
  assert.deepEqual(start, { stage: 0, real: 0, shown: 0 });
  const first = fillTick(start);
  assert.ok(first.shown > 0 && first.shown < 0.002, `one tick is a small step (${first.shown})`);
  // no report at all: it creeps toward just below 'planning' (0.12 - 0.02) and stops there
  const cap = FILL_STAGES[1][1] - 0.02;
  const { fill, levels } = ticks(start, LONGEST);
  assert.ok(rising(levels), 'the water never goes down');
  assert.ok(levels.every(v => v <= cap), 'never past the cap');
  assert.ok(fill.shown > cap - 0.001, `close to the cap after 12 minutes (${fill.shown})`);
  assert.ok(ticks(start, 100000).fill.shown <= cap, 'not even after a very long time');
});

test('the water jumps when the job reports real progress', () => {
  let fill = fillTick(fillStart());
  fill = fillTick(fillReport(fill, 'start', 0.04));
  assert.ok(fill.shown >= 0.04, 'up to the reported progress at once');
  for (const [name, progress] of FILL_STAGES.slice(1)) {
    const before = fill.shown;
    fill = fillReport(fill, name, progress);
    assert.equal(fill.shown, before, 'a report alone does not draw anything');
    fill = fillTick(fill);
    assert.ok(fill.shown >= progress && fill.shown > before, `${name}: jumped to ${progress} (${fill.shown})`);
    assert.equal(FILL_STAGES[fill.stage][0], name);
  }
  // a stage without a number (an older workflow): the step moves on, the water only creeps
  const quiet = fillReport(fillTick(fillStart()), 'reading');
  assert.equal(quiet.stage, 2);
  assert.equal(quiet.real, 0);
  assert.ok(fillTick(quiet).shown < 0.01, 'no jump without a number');
  // nothing goes back: an earlier stage, a smaller number, an unknown name or a string
  const late = fillReport(fillStart(), 'checking', 0.72);
  assert.deepEqual(fillReport(late, 'planning', 0.12), late);
  assert.deepEqual(fillReport(late, 'done'), late);
  assert.deepEqual(fillReport(late, 'checking', '0.9'), late);
  assert.equal(fillReport(late, 'recording', 7).real, 1, 'never more than full');
});

test('inside every stage the water stops just below the next stage', () => {
  FILL_STAGES.forEach(([name, progress], i) => {
    const next = i + 1 < FILL_STAGES.length ? FILL_STAGES[i + 1][1] : 0.97; // the last stage creeps toward 0.97
    const cap = next - 0.02;
    const { fill, levels } = ticks(fillReport(fillStart(), name, progress), LONGEST);
    assert.ok(levels[0] >= progress, `${name}: starts at its own progress`);
    assert.ok(rising(levels), `${name}: never goes down`);
    assert.ok(levels.every(v => v <= cap && v < next), `${name}: never past ${cap}`);
    assert.ok(fill.shown > progress, `${name}: it does move`);
  });
});

test('the water is full when the episode is ready, and a whole run only ever rises', () => {
  // the sample on the local server: a new stage every 450 ms, the page asks every 400 ms
  let fill = fillStart();
  const levels = [];
  const atStage = [];
  for (let ms = 0; ms < 6 * 450; ms += FILL_TICK_MS) {
    if (ms % 400 < FILL_TICK_MS) { // a poll answered during this tick
      const [name, progress] = FILL_STAGES[Math.min(FILL_STAGES.length - 1, Math.floor(ms / 450))];
      fill = fillReport(fill, name, progress);
    }
    fill = fillTick(fill);
    levels.push(fill.shown);
    atStage[fill.stage] = fill.shown;
  }
  assert.ok(rising(levels), 'never goes down');
  assert.equal(Object.keys(atStage).length, FILL_STAGES.length, 'every stage was reported');
  assert.ok(atStage.every((v, i) => i === 0 || v > atStage[i - 1]), 'higher at every later stage');
  assert.ok(fill.shown < 1, 'not full before the episode is ready');
  const done = fillDone(fill);
  assert.equal(done.shown, 1);
  assert.equal(done.stage, FILL_STAGES.length, 'every step is ticked off');
  assert.equal(fillTick(done).shown, 1, 'and it stays full');
  assert.equal(fillDone(fillStart()).shown, 1, 'ready straight away: full too');
});

test('the water uses the stage names and numbers the jobs report, one step label each', () => {
  assert.equal(FILL_TICK_MS, 250);
  assert.deepEqual(FILL_STAGES.map(s => s[0]), ['start', 'planning', 'reading', 'writing', 'checking', 'recording']);
  assert.ok(FILL_STAGES.every(([, p], i) => p > 0 && p < 1 && (i === 0 || p > FILL_STAGES[i - 1][1])), 'rising numbers below 1');
  // the local server: the sample walks these stages, a real episode reports them as it goes
  const jobs = fs.readFileSync(path.join(root, 'server', 'jobs.js'), 'utf8');
  const episode = fs.readFileSync(path.join(root, 'server', 'pipeline', 'episode.js'), 'utf8');
  for (const [name, progress] of FILL_STAGES) {
    assert.ok(jobs.includes(`['${name}', ${progress}]`), `server/jobs.js: ${name} ${progress}`);
    if (name !== 'start') assert.ok(episode.includes(`setStage(job, '${name}', ${progress})`), `episode.js: ${name} ${progress}`);
  }
  assert.match(jobs, /stage: 'start',\s+progress: 0\.04,/, 'a new job starts at start, 0.04');
  // the step list under the water has one label per stage, in every language
  const src = fs.readFileSync(path.join(root, 'web', 'parts', 'i18n.js'), 'utf8');
  const STR = new Function('navigator', src + '\nreturn STR;')({ languages: ['en'], language: 'en' });
  for (const lang of ['en', 'de', 'nl']) assert.equal(STR[lang].stages.length, FILL_STAGES.length, lang);
});
