# Crew animations (Iris's 3D hosts)

The hosts on the page (Dewey and the five hosts Pip, Tide, Flo, Brook and Rain) are short clips
that Iris made in 3D, not drawings made by code. Each host has four clips: **idle**, **talking**,
**thinking** and **happy**. Each clip is 3.0 seconds long, 512 x 512 px, and starts and ends on
the same calm pose, so one clip can follow another without a jump.

The pictures are decoration. They carry no facts, and they are hidden from screen readers
(`aria-hidden="true"`). The words on the page carry the meaning. That is why "thinking" and
"happy" also show a short line of text.

## How it works

There are two files. One holds the rules, the other puts them on the page.

| File | What it does |
|---|---|
| `web/parts/crew-state.js` | **The rules.** Plain functions, no browser code: which state a host is in, which file to show, what to fetch early. `npm test` checks them (`test/crew-state.test.js`). |
| `web/parts/crew.js` | **The browser part.** One HTML tag, `<lb-host>`. It asks `crew-state.js` what to show and shows it. |

```html
<lb-host who="pip"></lb-host>           <!-- a still picture of Pip -->
<lb-host who="pip" animate></lb-host>   <!-- Pip moves: idle, talking, thinking or happy -->
```

`app.js` tells an animated host what happens, and the host picks its clip:

| In `app.js` | Event sent | What the host does |
|---|---|---|
| `start()`: the listener taps "Start briefing" | `workHost.send('generate')` | thinking |
| `check()`: the episode is done | `workHost.send('ready')` | happy, once |
| `fail()`: making it stopped | `workHost.send('failed')` | idle |
| `render()`: the player opens | `playHost.send('reset')`, then `send('ready')` for a new episode (not for one from the library) | happy once, then idle |
| the `<audio>` element fires `play` / `playing` | the same name | talking, at once |
| the `<audio>` element fires `pause` / `ended` / `waiting` | the same name | stops talking, at once |

Every state change fires a `crewstate` event. `app.js` listens for it and writes the line under
the host ("Thinking it through…", "Your briefing is ready"; the words are in `i18n.js` as
`crewThinking` and `crewReady`, in English, German and Dutch).

`host.hello('Hi!')` shows a short speech bubble (the carousel and the hero use it). It is
skipped when the listener asked for less motion.

### State diagram

```
                     audio play / playing  (at once)
        ┌─────────────────────────────────────────────────────┐
        │                                                     ▼
      idle ◄──────────────────────────────────────────────  talking
      │  ▲         audio pause / ended / waiting  (at once)
      │  │
      │  │ the happy clip ended (or its 3 s safety timer fired)
      │  │
      │  └──────────────── happy  (plays once, never loops)
      │                      ▲
      │ generate             │ ready
      │ (at loop end)        │ (at loop end)
      └──────► thinking ─────┘
```

Inside, the rules do not keep a list of arrows. They remember three facts and work the state out
from them, so no order of events can leave a host stuck:

| Fact | Set by | Cleared by |
|---|---|---|
| `audio` (the briefing plays) | `play`, `playing` | `pause`, `ended`, `waiting` |
| `cheer` (the "it's ready" reaction is due) | `ready` (only when no audio plays) | the happy clip ending, audio starting, `generate`, `failed` |
| `busy` (an episode is being made) | `generate` | `ready`, `failed` |

The state is the first that is true: **audio → talking**, **cheer → happy**, **busy → thinking**,
otherwise **idle**. So talking always wins: an episode that becomes ready while the audio plays
does not interrupt it, and the happy reaction does not come later either.

**When the clip changes.** Audio starting or stopping switches the clip at once, because the host
should talk with the sound. Every other change waits for the end of the loop on screen (never more
than 3 s; `msToBoundary`), so the cut lands on the calm pose. If nothing is playing yet (for
example, the host's screen was just opened), the change happens at once.

**Happy plays once.** The happy clip plays without `loop`, and its `ended` event moves the host on.
A safety timer does the same if `ended` never comes. The timer starts at 3.0 s and is restarted at
3.25 s when the clip really starts playing. An animated WebP (Safari) has no `ended` event, so
there the timer alone ends it.

### Which picture is shown

- **Chrome, Firefox, Edge:** a `<video muted playsinline>` with the WebM file (VP9 with a
  see-through background). The code sets `src` directly; there is no `<source type="…">` to get
  wrong. Before choosing WebM it asks the browser `canPlayType('video/webm; codecs="vp9"')`.
- **Safari, and every browser on an iPhone or iPad:** an `<img>` with the animated WebP. Safari can
  play WebM, but it drops the see-through background, so asking `canPlayType` is not enough. The
  browser's name decides (`pickFormat`). An iPad asking for the desktop page says "Macintosh", but a
  Mac has no touch screen (`maxTouchPoints`).
- **No flash between clips.** Under the clip there is always the poster (the clip's first frame).
  A new clip loads in a hidden second layer and is shown only once it can play (`canplay`, or the
  decoded first frame for a WebP). Until then the old frame stays on screen. So a host has at most
  two layers: the clip on screen, and the next one while it loads. The spare layer is kept, so
  switching back (talking → idle → talking) is instant.
- **Only hosts you can see hold a clip.** An `IntersectionObserver` watches every host. When a
  host is on a hidden screen or scrolled out of sight, its `<video>` elements are removed (the file
  is let go, not just paused). When it comes back, the clip loads again over its poster, from the
  browser's cache. So the page never has more than two `<video>` elements and never plays more than
  two clips (the headless check below counts them over a whole session).
- **Less motion:** when the listener asks for reduced motion (`prefers-reduced-motion: reduce`) or
  to save data (`navigator.connection.saveData`), no clip is ever fetched or played. The host shows
  a still picture. Happy becomes a quick swap to a smiling still for 3 s, together with the line
  "Your briefing is ready". Switching reduced motion on while the page is open works too.

### Where hosts appear, and which one moves

A light design: **one moving host per screen**. Every other host is a still poster (about 25 KB).
A host's clip is fetched only when it is the one that moves.

| Place | What moves |
|---|---|
| Logo (header) | nothing: a still Dewey |
| Start screen (hero: Pip, Dewey, Tide) | Dewey. With a mouse, the host nearest the pointer takes over, so still only one moves. Touch screens: Dewey only. Pip and Tide say hello once. |
| Onboarding, first step | Dewey |
| Quiz row (five hosts rising with the answers) | nothing: stills |
| Reveal ("your host") | the big host. The carousel under it ("Meet the other hosts") is all stills. |
| Host picker (carousel on the briefing screen) | the host in front. The others are posters. Once the pick rests for 1.2 s, that host's thinking and talking clips are fetched. |
| Waiting screen | the host thinking, with "Thinking it through…" |
| Player | the host: happy once with "Your briefing is ready", then idle, talking while the audio plays |
| Profile tile, library rows, empty library, error screen | nothing: stills |

**What is fetched, and when** (`prefetchPlan`): on load, only the moving host's idle clip. When the
pick on the briefing screen rests: that host's thinking and talking. When thinking starts: its
happy. When the player opens: its talking. The other hosts' clips are not fetched until they move
(picked in a carousel, or, on the start screen, with the mouse near them); until then only their
posters are.

## Files

```
web/parts/crew-state.js        the rules (an ES module; it must not import anything)
web/parts/crew.js              the <lb-host> tag
web/parts/extra.css            the "v1.5 Iris's 3D crew" block: the square box, layers, bubble, text line
web/parts/i18n.js              crewThinking, crewReady (en, de, nl)
web/parts/app.js               where hosts are placed and told what happens
test/crew-state.test.js        the rules, the file list, the Pages build
web/public/crew/v1/
  webm/<host>-<state>.webm     24 clips, VP9 with alpha, 512 px, 24 fps   (Chrome, Firefox, Edge)
  webp/<host>-<state>.webp     24 clips, animated WebP, 384 px, 12 fps    (Safari, iPhone, iPad)
  poster/<host>-<state>.webp   24 first frames, 512 px, with alpha        (under every clip; the stills)
  still/<host>-happy.webp      6 smiling frames (1.0 s into the happy clip), for reduced motion
```

`webm/`, `webp/` and `poster/` are byte-for-byte copies of Iris's files
(`/workspace/lb-team/iris/characters-v3/out/`). The `still/` files are new: every clip starts on
the same calm pose, so all four posters of a host look the same, and a "happy" poster would show
no smile. Her review MP4s and PNG stills are not in the repo.

| Folder | Files | Size |
|---|---:|---:|
| `webm/` | 24 | 6,067,563 bytes (5.9 MB) |
| `webp/` | 24 | 11,135,092 bytes (11 MB) |
| `poster/` | 24 | 591,234 bytes (0.6 MB) |
| `still/` | 6 | 154,104 bytes (0.15 MB) |
| **Total** | **78** | **17,947,993 bytes (18 MB)** |

A listener downloads far less than that: one host's four WebM clips are 0.6 to 1.3 MB (Safari:
four WebP clips, 1.5 to 2 MB), plus about 25 KB per poster.

**The version is in the path** (`crew/v1/`). A file under `crew/v1/` never changes, so a browser
may keep it for a year. New drawings go into `crew/v2/` (change `CREW_DIR` in `crew-state.js`).

### How each way of serving the page finds the files

| How the page runs | Where the files are | How the page knows |
|---|---|---|
| `npm start` (Vite inside the Express server) | Vite serves `web/public/` at the top of the site: `/crew/v1/…` | `web/src/main.js` fills in `BASE_URL + CREW_DIR` |
| `npm run build`, then `NODE_ENV=production npm start` | the build copies `web/public/` into `dist/`. Express serves `/crew` with `Cache-Control: max-age=31536000, immutable`, and a missing clip is a real 404 | same as above |
| GitHub Pages (`npm run pages`: `index.html` and `web/site/index.html`) | the files stay where they are in the repo | `web/build_page.js` writes a path relative to the page: `web/public/crew/v1/` for `index.html`, `../public/crew/v1/` for `web/site/index.html`. `crew_base` in the config file can point somewhere else. |

Both page builds load the same two files. Vite imports `crew-state.js` as a module and hands it
to the page script. `web/build_page.js` puts everything into one HTML file: it drops the word
`export` from `crew-state.js` and wraps its functions into one `CrewState` object.

## The test hook: force a state without making an episode

For screenshots and headless checks. It changes only the pictures. It calls no service and costs
nothing.

It is switched on when the page runs on this computer (`localhost`, `127.0.0.1`), or when the
address has `?crew=` or `?host=` in it. On the public page it does nothing unless you add those.

```
http://localhost:3000/?crew=talking&host=pip     every moving host shows Pip talking
http://localhost:3000/?crew=thinking             the usual host, thinking
http://localhost:3000/?host=rain                 Rain instead of the usual host, normal states
```

In the browser console (or from a headless script):

```js
window.__crew.setState('happy')   // pin a state: idle, talking, thinking or happy (null lets go)
window.__crew.setHost('tide')     // pin a host (null lets go)
window.__crew.send('ready')       // send an event to every animated host, as app.js would
window.__crew.info()              // one entry per host: who, state, next, clip, still, playing, loop, layers, visible
window.__crew.format              // 'webm' or 'webp'
window.__crew.motion              // false with reduced motion or data saving
```

A pinned state loops, even happy, so a screenshot can be taken at any moment. The pins apply to
animated hosts only (`animate`); the still ones stay as they are.

**The real transitions, without keys.** When the server cannot see the API keys it only ever runs
the free sample episode, which walks its steps in a few seconds. That shows the real order:
thinking while the steps tick off, happy when it is ready, talking when its audio plays. The page
blocks the start button without keys, and the "Try the sample briefing" button is hidden, so start
it from the console (this is what the headless check does):

```js
document.getElementById('demoGo').click()          // the briefing screen, as the demo listener "Ada"
document.getElementById('go').disabled = false     // the server has no keys: it runs the free sample
document.getElementById('go').click()
```

## How to add a host

1. **Clips.** Ask Iris for the four states made the same way as the others (3.0 s, 512 px,
   starting and ending on the same pose), and copy into `web/public/crew/v1/`:
   `webm/<host>-<state>.webm`, `webp/<host>-<state>.webp` and `poster/<host>-<state>.webp` for each
   state, without her MP4s or PNGs.
2. **The smiling still** for reduced motion: frame 24 (1.0 s) of the happy clip. The
   `-c:v libvpx-vp9` before `-i` matters: ffmpeg's own VP9 decoder drops the see-through
   background.

   ```
   ffmpeg -c:v libvpx-vp9 -i webm/<host>-happy.webm -vf "select=eq(n\,24)" -frames:v 1 -c:v libwebp -quality 80 still/<host>-happy.webp
   ```

3. **The rules:** add the id to `HOSTS` in `web/parts/crew-state.js`.
4. **The page:** add the host to `CREW_BASE` in `web/parts/app.js` (name, tag, tile colour,
   `dark: true` for a dark tile) and its words to `crew` in `web/parts/i18n.js`, in all three
   languages. How the host writes and sounds lives in the briefing code
   (`server/pipeline/briefing.js`; the n8n site has its own list, see `docs/WEBSITE.md`). This doc
   is only about the pictures.
5. Run `npm test`. The file test fails until every file the page can ask for exists, and also if
   a stray file sits in the crew folder. Then `npm run pages` to rebuild the committed pages.

Changing a drawing that is already in use: put the whole new set in `crew/v2/` and change
`CREW_DIR`, so no browser keeps showing the old file from its cache. Delete `crew/v1/` once
nothing points at it.

## Checking it

- `npm test` checks the rules with no browser and no keys: the states and their order, reduced
  motion, the format choice, the file addresses, what is fetched early, hidden hosts holding no
  clip, the text lines in three languages, every file existing (and nothing else in the folder),
  the old drawn crew being gone, and the GitHub Pages build pointing at the files.
- A headless Chrome script runs the real page on a local server with no keys. It is not in the
  repo, because it needs Playwright (for this job it was `/tmp/crew-smoke/smoke.cjs`). It walks
  the sample flow and checks the clip in each state, the timing, no 404s or console errors, hidden
  and scrolled-away hosts holding no clip, at most two `<video>` elements and two playing clips over
  the whole session, the reduced-motion stills, the WebP path with a Safari browser name, and a
  phone-width window.

## Known gaps

- **Light fringe on dark backgrounds.** Iris removed the background by colour, not on a green
  screen, so a faint light edge can show on dark colours, most of all on Dewey (clear glass), a
  little on Flo and Rain. The app has no dark theme, but Tide's tile (`#0B0B0F`) and Rain's
  (`#1F6FA3`) are dark: the waiting screen, the player card, and the profile and library tiles.
  Nothing on our side makes it worse (no filters, no upscaling). A real fix needs the clips made
  again on a green screen.
- **Dewey's glass is not see-through.** His body is filled in, so on dark colours he looks like a
  pale glass ball.
- **No lip sync.** "Talking" is a looping mouth and gesture motion. It does not follow the words.
- **Safari and phones are untested.** Everything was checked in headless Chrome on Linux only. A
  fake Safari browser name proves the WebP code path runs, not how real Safari draws it. A 390 px
  wide window stood in for a phone. Real Safari, iPhone, Android and Firefox still need a look.
- **Safari gets animated WebP, not WebM.** Safari may play WebM but drops the see-through
  background, so Safari and all iPhone/iPad browsers get WebP, chosen by the browser's name. The
  WebP clips are 384 px at 12 fps, so a little softer and less smooth than the WebM. They cannot
  be paused, have no `ended` event (happy ends on its timer), and restart from the first frame
  whenever the clip changes.
- **No HEVC with alpha.** That is Safari's own see-through video format. It would most likely be
  much smaller than the WebP and behave like the WebM, but it can only be made on a Mac
  (`avconvert` or Compressor). With such files, Safari could get `<video>` too.
- **Reduced motion: talking and thinking look like idle.** Every clip starts on the same calm pose,
  so the talking and thinking stills are the same neutral picture. Only happy has its own still. The
  text line ("Thinking it through…") and the audio player say what is going on.
- **Coming back into view reloads the clip.** A host scrolled away lets go of its clip and loads it
  again from the browser's cache when it is seen. The poster is the same first frame, so this
  should not show, but a slow phone may show the still for a moment.
- **18 MB in the repo, over the ~12 MB target.** See below.

## Making the files smaller

The 11 MB Safari WebP set is the biggest part of the 18 MB (the WebM set is 5.9 MB). Ways to
shrink it, best first:

1. **HEVC with alpha for Safari** (made on a Mac). It would replace the 11 MB of WebP with files
   probably close to the size of the WebM set (not measured: none could be made here), and Safari
   would get real video (pause, `ended`, 24 fps).
2. **Iris re-exports the WebP at a lower quality** from her kept originals (`raw/` and
   `run_all.sh`). That is a first encode, so it loses less than squeezing our copies again. Tested
   on our copies (a second lossy encode): about 26 % smaller at quality 60, average PSNR about
   43 dB.
3. **Fewer WebP clips:** Safari could swap to the smiling still for happy, as reduced motion
   does. That saves the six happy WebPs, about 2.8 MB. Thinking and talking are seen for a long
   time, so they should stay clips.
4. **Keep the clips out of git:** Git LFS, or a storage bucket or CDN with the same `crew/v1/`
   layout. The Pages build already takes `crew_base` in its config file for that.

Making the WebP smaller than 384 px is not a good trade: the hosts are shown at up to 256 px, so
on a phone screen (2x or 3x) 384 px is already less than one source pixel per screen pixel.
