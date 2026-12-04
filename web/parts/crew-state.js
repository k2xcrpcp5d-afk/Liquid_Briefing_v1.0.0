// crew-state.js · Liquid Briefing
// The rules for Iris's animated hosts, and for the water that rises behind the host while an
// episode is made, written as plain functions with no browser code,
// so `npm test` can check them in Node (test/crew-state.test.js).
// crew.js is the browser half: it asks these functions what to show.
// Both page builds load this file: Vite imports it, and web/build_page.js copies it into
// the single GitHub Pages file. It must not import anything. More: docs/crew-animations.md

// Where the clips live inside the public folder (web/public/). The version is part of the
// address, so a browser may cache a file for a year: new drawings go into crew/v2/.
export const CREW_DIR = 'crew/v1/';

// Dewey is the guide. The other five are the hosts a listener can pick.
export const HOSTS = ['dewey', 'pip', 'tide', 'flo', 'brook', 'rain'];

// idle      nothing is happening (the default)
// talking   the briefing audio is playing
// thinking  an episode is being made (it is also the loading picture)
// happy     plays once when the episode is ready
export const STATES = ['idle', 'talking', 'thinking', 'happy'];

// Every clip lasts 3.0 seconds and starts and ends on the same pose,
// so switching clips at the end of a loop cannot be seen.
export const CLIP_MS = 3000;

// An unknown name shows Dewey, the guide, instead of nothing.
export function hostId(id) {
  return HOSTS.includes(id) ? id : 'dewey';
}

function stateId(state) {
  return STATES.includes(state) ? state : 'idle';
}

// ---- the state machine: events in, state out ------------------------------------------
// It remembers three facts and works the state out from them:
//   audio  the briefing audio is playing     -> talking (this one always wins)
//   cheer  the "it's ready" reaction is due  -> happy
//   busy   an episode is being made          -> thinking
//   none of them                             -> idle
// motion: false when the listener asked for less motion (or saves data). Then only still
// pictures are shown, so nothing has to wait for the end of a loop.
export function crewStart({ motion = true } = {}) {
  return { audio: false, busy: false, cheer: false, motion, state: 'idle', next: null };
}

export function wantedState({ audio, busy, cheer }) {
  if (audio) return 'talking';
  if (cheer) return 'happy';
  if (busy) return 'thinking';
  return 'idle';
}

// The audio element's own event names. These switch the clip at once,
// because the host should start and stop talking with the sound.
const AUDIO_ON = ['play', 'playing'];
const AUDIO_OFF = ['pause', 'ended', 'waiting'];

// One step. `event` is an audio event name from above, or one of these:
//   'generate'  the listener tapped to make an episode
//   'ready'     the episode is done
//   'failed'    making it stopped with an error
//   'clip-end'  the happy clip finished (or its 3-second safety timer fired)
//   'boundary'  the clip on screen reached the end of a loop: do the waiting change now
//   'reset'     start again from idle (a new episode on the same player)
// Returns a new model. `state` is the clip to show now. `next` is a change that waits
// for the end of the current loop (never longer than one clip, 3 s).
export function crewStep(model, event) {
  const m = { ...model };
  const audioEvent = AUDIO_ON.includes(event) || AUDIO_OFF.includes(event);
  if (AUDIO_ON.includes(event)) {
    m.audio = true;
    m.cheer = false; // once the briefing plays, the "ready" reaction is over
  } else if (AUDIO_OFF.includes(event)) {
    m.audio = false;
  } else if (event === 'generate') {
    m.busy = true;
    m.cheer = false;
  } else if (event === 'ready') {
    m.busy = false;
    m.cheer = !m.audio; // already talking: skip the reaction, the host keeps talking
  } else if (event === 'failed') {
    m.busy = false;
    m.cheer = false;
  } else if (event === 'clip-end') {
    m.cheer = false;
  } else if (event === 'reset') {
    return crewStart({ motion: m.motion });
  } else if (event === 'boundary') {
    if (m.next) {
      m.state = m.next;
      m.next = null;
    }
    return m;
  } else {
    return m; // an event we do not know changes nothing
  }
  const want = wantedState(m);
  // Switch at once for sound, after a finished clip (we are at its end anyway), and when
  // only stills are shown. Anything else waits for the end of the current loop.
  const now = audioEvent || event === 'clip-end' || !m.motion;
  if (want === m.state) m.next = null;
  else if (now) {
    m.state = want;
    m.next = null;
  } else m.next = want;
  return m;
}

// How long until the clip on screen reaches the end of its loop. elapsedMs is how far
// into the clip we are. The answer is never more than one clip.
export function msToBoundary(elapsedMs, clipMs = CLIP_MS) {
  const length = clipMs > 0 ? clipMs : CLIP_MS;
  const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  return Math.min(length, Math.round(length - (elapsed % length)));
}

// ---- which file to show ----------------------------------------------------------------
// motion is allowed unless the listener asked for less motion or for less data.
export function motionAllowed({ reducedMotion = false, saveData = false } = {}) {
  return !reducedMotion && !saveData;
}

// 'webm' (VP9 with a see-through background) for Chrome, Firefox and Edge,
// 'webp' (animated WebP) for Safari. Safari can play WebM, but it drops the transparency,
// so asking the browser (canPlayVp9 = video.canPlayType('video/webm; codecs="vp9"')) is
// not enough there; the browser's name decides. Every browser on an iPhone or iPad is
// Safari underneath. iPads ask for desktop pages and say "Macintosh", but a Mac has no
// touch screen (maxTouchPoints).
export function pickFormat({ userAgent = '', maxTouchPoints = 0, canPlayVp9 = false } = {}) {
  const apple = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  // Chrome, Edge, Opera and Android browsers also put "Safari" in their name.
  const safari = /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(userAgent);
  if (apple || safari) return 'webp';
  return canPlayVp9 ? 'webm' : 'webp';
}

// The address of one file, relative to `base` (where crew/v1/ is, seen from the page).
//   kind 'webm'    the clip for Chrome, Firefox and Edge
//   kind 'webp'    the clip for Safari
//   kind 'poster'  the clip's first frame, shown while it loads
//   kind 'still'   what reduced motion shows: the first frame, or a smiling frame for happy
//                  (every clip starts on the same calm pose, so happy needs its own picture)
export function crewAsset(base, host, state, kind) {
  const s = stateId(state);
  const name = hostId(host) + '-' + s;
  if (kind === 'webm') return base + 'webm/' + name + '.webm';
  if (kind === 'webp') return base + 'webp/' + name + '.webp';
  if (kind === 'still' && s === 'happy') return base + 'still/' + name + '.webp';
  return base + 'poster/' + name + '.webp';
}

// Every file the page can ask for. The test checks that each one is in the repo.
export function crewFiles(base = CREW_DIR) {
  const files = [];
  for (const host of HOSTS) {
    for (const state of STATES) {
      for (const kind of ['webm', 'webp', 'poster']) files.push(crewAsset(base, host, state, kind));
    }
    files.push(crewAsset(base, host, 'happy', 'still'));
  }
  return files;
}

// What one host shows in one state.
//   still  the picture under the clip while it loads, or the only picture without motion
//   clip   the moving clip for this browser, or null: stills only, or the host cannot be seen
//          (its screen is hidden, or it is scrolled away). A host out of sight keeps no clip at
//          all, so the page only ever holds the clips of the one host that moves on screen.
//          Its poster is the clip's first frame, so the clip can come back without a jump.
//   loop   false for happy, which plays once
export function crewView(host, state, { base = CREW_DIR, format = 'webm', motion = true, visible = true } = {}) {
  const s = stateId(state);
  return {
    still: crewAsset(base, host, s, motion ? 'poster' : 'still'),
    clip: motion && visible ? crewAsset(base, host, s, format) : null,
    loop: s !== 'happy',
  };
}

// Clips to fetch early, so they are ready when they are needed. Only ever for the host
// on screen: the other hosts are never fetched before they are picked. The idle clip is
// not listed: the animated host fetches it itself, and only once it is on screen.
//   'generate'  the "make an episode" page opened  -> thinking and talking
//   'thinking'  an episode is being made           -> happy
//   'player'    the player opened                  -> talking
const PREFETCH = { generate: ['thinking', 'talking'], thinking: ['happy'], player: ['talking'] };
export function prefetchPlan(host, moment, { base = CREW_DIR, format = 'webm', motion = true } = {}) {
  if (!motion) return []; // stills only: nothing to fetch ahead
  return (PREFETCH[moment] || []).map(state => crewAsset(base, host, state, format));
}

// The short line shown next to the host, so the animation is never the only signal.
// The words themselves are in i18n.js (English, German, Dutch).
export function lineKey(state) {
  if (state === 'thinking') return 'crewThinking';
  if (state === 'happy') return 'crewReady';
  return null;
}

// ---- the water on the waiting screen ---------------------------------------------------
// While an episode is made, water rises behind the thinking host: 0 is empty, 1 is full.
// It follows the real progress. The job reports the stage it is in and a progress number
// (server/jobs.js, server/pipeline/episode.js and n8n workflow B use these names and numbers):
//   - when a stage really finishes, the water jumps up to the reported progress
//   - inside a stage it creeps toward the next stage (1.2 % of the gap every 250 ms) and stops
//     0.02 below it, so it never runs ahead of the real work (after the last stage: below 0.97)
//   - when the episode is ready, it is full
// Each stage, with the progress reported when it starts:
export const FILL_STAGES = [['start', 0.04], ['planning', 0.12], ['reading', 0.3], ['writing', 0.5], ['checking', 0.72], ['recording', 0.84]];
export const FILL_TICK_MS = 250;

// stage  the index in FILL_STAGES of the stage the job is in
// real   the highest progress the job has reported (0 until it reports one)
// shown  the level on screen
export function fillStart() {
  return { stage: 0, real: 0, shown: 0 };
}

// The job reported a stage (by name) and, if it sent one, a progress number.
// Neither ever goes back; an unknown stage name changes nothing.
export function fillReport(fill, stage, progress) {
  const i = FILL_STAGES.findIndex(s => s[0] === stage);
  const real = typeof progress === 'number' && progress > fill.real ? Math.min(1, progress) : fill.real;
  return { ...fill, stage: Math.max(fill.stage, i), real };
}

// One step, every FILL_TICK_MS: jump up to the real progress, then creep toward the cap.
export function fillTick(fill) {
  const next = fill.stage + 1 < FILL_STAGES.length ? FILL_STAGES[fill.stage + 1][1] : 0.97;
  const cap = Math.max(fill.real, next - 0.02);
  const shown = Math.max(fill.shown, fill.real);
  return { ...fill, shown: shown + (cap - shown) * 0.012 };
}

// The episode is ready: every stage is done and the water is full.
export function fillDone(fill) {
  return { ...fill, stage: FILL_STAGES.length, real: 1, shown: 1 };
}
