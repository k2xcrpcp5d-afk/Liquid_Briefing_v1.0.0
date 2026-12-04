/* crew.js · Liquid Briefing
   Iris's 3D hosts as short clips (the files are in web/public/crew/v1/). Adds one HTML tag:
     <lb-host who="pip"></lb-host>           a still picture of Pip
     <lb-host who="pip" animate></lb-host>   Pip moves: idle, talking, thinking or happy
   Tell an animated host what happens, and it picks its clip with CrewState (crew-state.js):
     host.send('generate')   host.send('ready')   host.send('play')   host.send('pause') ...
   Every state change fires a 'crewstate' event, so the page can show a line of text.
   host.hello('Hi!') shows a short speech bubble.
   Crew.prefetch(host, moment) fetches the clips one host will need next.
   The pictures are decoration (aria-hidden): the words on the page carry the meaning.
   How it works, and the test hook window.__crew: docs/crew-animations.md */
const Crew = (() => {
  const S = CrewState;
  const BASE = '__CREW_URL__'; // filled in by the build: where web/public/crew/v1/ is, seen from the page

  // No motion when the listener asked for less motion or to save data: stills only.
  const reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const saveData = !!(navigator.connection && navigator.connection.saveData);
  let motion = S.motionAllowed({ reducedMotion: !!(reduceMQ && reduceMQ.matches), saveData });
  // WebM for Chrome, Firefox and Edge; animated WebP for Safari (see pickFormat).
  const probe = document.createElement('video');
  const format = S.pickFormat({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints || 0,
    canPlayVp9: !!(probe.canPlayType && probe.canPlayType('video/webm; codecs="vp9"')),
  });

  const hosts = new Set(); // every <lb-host> on the page
  const pin = { state: null, host: null }; // only the test hook at the bottom sets these
  // A host keeps a clip only while it can be seen: on a hidden screen, or scrolled away, its
  // <video> elements are removed. So at most one host per screen holds clips (two at most).
  const seen = window.IntersectionObserver
    ? new IntersectionObserver(list => { for (const e of list) e.target._seen(e.isIntersecting); })
    : null;

  function picture(cls) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.className = cls;
    return img;
  }

  class LbHost extends HTMLElement {
    static get observedAttributes() { return ['who', 'animate']; }

    connectedCallback() {
      if (!this._still) this._build();
      hosts.add(this);
      if (seen) seen.observe(this); else this._visible = true;
      this._render();
    }

    disconnectedCallback() {
      hosts.delete(this);
      if (seen) seen.unobserve(this);
      this._visible = false;
      clearTimeout(this._waitT); clearTimeout(this._happyT); clearTimeout(this._sayT);
      this._drop();
    }

    attributeChangedCallback(name, before, after) {
      if (!this._still || before === after) return;
      if (name === 'who') { // a different host starts fresh
        this._model = S.crewStep(this._model, 'reset');
        this._drop();
        this._changed();
      }
      this._render();
    }

    _build() {
      this.setAttribute('aria-hidden', 'true');
      this._model = S.crewStart({ motion });
      this._still = picture('lbh-still on'); // the poster: shown while a clip loads, or alone
      this._still.loading = 'lazy';
      this.append(this._still);
      this._layers = []; // clip layers: the one on screen, and the next one while it loads
      this._cur = null;
      this._token = 0;
      this._visible = false;
    }

    // The host and state on screen. The test hook can pin both, for animated hosts only.
    get who() { return S.hostId(pin.host && this.hasAttribute('animate') ? pin.host : this.getAttribute('who')); }
    get state() { return pin.state && this.hasAttribute('animate') ? pin.state : (this._model ? this._model.state : 'idle'); }

    // Tell the host what happened: 'play', 'pause', 'generate', 'ready', ... (see crew-state.js)
    send(event) {
      if (!this._still) this._build();
      const before = this._model.state;
      this._model = S.crewStep(this._model, event);
      this._apply(before);
    }

    _apply(before) {
      clearTimeout(this._waitT);
      if (this._model.next) {
        // This change waits for the end of the loop on screen. With no clip running, it happens now.
        if (!this._running()) this._model = S.crewStep(this._model, 'boundary');
        else this._waitT = setTimeout(() => this.send('boundary'), S.msToBoundary(this._elapsed(), this._clipMs()));
      }
      if (this._model.state !== before) this._changed();
      this._render();
    }

    _setMotion(on) {
      const before = this._model.state;
      this._model = { ...this._model, motion: on };
      this._apply(before);
    }

    _running() {
      const c = this._cur;
      return !!c && motion && this.hasAttribute('animate') && this._visible && !(c.video && c.el.paused);
    }
    _elapsed() { return this._cur.video ? this._cur.el.currentTime * 1000 : performance.now() - this._shownAt; }
    _clipMs() { const d = this._cur.video ? this._cur.el.duration : NaN; return Number.isFinite(d) ? d * 1000 : S.CLIP_MS; }

    // The state changed: tell the page (for the line of text) and look after happy.
    _changed() {
      clearTimeout(this._happyT);
      // happy plays once: the clip's 'ended' finishes it. This timer is the safety net
      // (it starts again when the clip really starts playing).
      if (this._model.state === 'happy' && !pin.state) this._happyTimer(S.CLIP_MS);
      this.dispatchEvent(new CustomEvent('crewstate', { bubbles: true, detail: { who: this.who, state: this.state } }));
    }

    _happyTimer(ms) {
      clearTimeout(this._happyT);
      this._happyT = setTimeout(() => this.send('clip-end'), ms);
    }

    // Make the screen match the state: the still picture, or a clip on top of it.
    _render() {
      if (!this._still) return;
      const animate = motion && this.hasAttribute('animate');
      const view = S.crewView(this.who, this.state, { base: BASE, format, motion: animate, visible: this._visible });
      if (this._still.getAttribute('src') !== view.still) this._still.src = view.still;
      // No clip: stills only, or the host is out of sight. Then its <video> elements are removed,
      // not just paused, so a hidden screen holds no clip and fetches nothing.
      if (!view.clip) { this._drop(); return; }
      const loop = view.loop || !!pin.state;
      if (this._cur && this._cur.src === view.clip) {
        this._token++; // forget a clip that was still loading: this one is right
        if (this._cur.video) { this._cur.el.loop = loop; this._play(this._cur); }
        return;
      }
      this._load(view.clip, loop, view.still);
    }

    // Load a clip into a hidden layer and show it only once it can play: until then the
    // old frame stays on screen, so there is no flash between two states.
    _load(src, loop, poster) {
      const token = ++this._token;
      let layer = this._layers.find(l => l !== this._cur && l.src === src);
      if (!layer) {
        layer = this._layers.find(l => l !== this._cur) || this._newLayer();
        layer.src = src;
        layer.ready = false;
        if (layer.video) layer.el.poster = poster;
        layer.el.src = src;
      }
      if (layer.video) {
        layer.el.loop = loop;
        if (layer.ready) layer.el.currentTime = 0; // every clip starts on the calm pose
      }
      layer.onready = () => { if (token === this._token) this._swap(layer); };
      if (layer.ready) layer.onready();
    }

    _newLayer() {
      const video = format === 'webm';
      const el = video ? document.createElement('video') : picture('');
      const layer = { el, video, src: '', ready: false, onready: null };
      el.className = 'lbh-clip';
      if (video) {
        // muted and playsinline: phones only autoplay video that is silent and stays in the page
        el.muted = true;
        el.defaultMuted = true;
        el.playsInline = true;
        el.preload = 'auto';
        el.disablePictureInPicture = true;
        el.setAttribute('muted', '');
        el.setAttribute('playsinline', '');
        el.setAttribute('disableremoteplayback', '');
        el.addEventListener('canplay', () => this._ready(layer));
        el.addEventListener('playing', () => {
          if (layer === this._cur && this._model.state === 'happy' && !pin.state) this._happyTimer(S.CLIP_MS + 250);
        });
        el.addEventListener('ended', () => { if (layer === this._cur) this.send('clip-end'); });
      } else {
        // decode first, so the first frame is ready when the layer appears
        el.addEventListener('load', () => {
          const done = () => this._ready(layer);
          if (el.decode) el.decode().then(done, done); else done();
        });
      }
      el.addEventListener('error', () => { layer.src = ''; layer.ready = false; layer.onready = null; }); // keep what is on screen
      this.append(el);
      this._layers.push(layer);
      return layer;
    }

    _ready(layer) {
      layer.ready = true;
      const show = layer.onready;
      layer.onready = null;
      if (show) show();
    }

    _swap(layer) {
      const old = this._cur;
      this._cur = layer;
      this._shownAt = performance.now();
      layer.el.classList.add('on');
      this._still.classList.remove('on');
      if (layer.video) this._play(layer);
      else if (this._model.state === 'happy' && !pin.state) this._happyTimer(S.CLIP_MS); // a WebP cannot say when it ends
      if (old && old !== layer) {
        old.el.classList.remove('on');
        if (old.video) old.el.pause();
      }
    }

    _play(layer) {
      if (!this._visible) return;
      const p = layer.el.play();
      if (p && p.catch) p.catch(() => {}); // autoplay blocked: the first frame stays, like a still
    }

    // Remove the clips (stills only now, a different host, or out of sight). The still shows again.
    _drop() {
      this._token++;
      for (const l of this._layers) {
        l.onready = null;
        if (l.video) { l.el.pause(); l.el.removeAttribute('src'); l.el.load(); } // frees the decoder
        l.el.remove();
      }
      this._layers = [];
      this._cur = null;
      this._still.classList.add('on');
    }

    // The IntersectionObserver says whether the host can be seen. Out of sight (a hidden screen,
    // or scrolled away) its clips are removed; back in sight the clip loads again over the poster
    // (the same first frame), from the browser's cache.
    _seen(visible) {
      if (visible === this._visible) return;
      this._visible = visible;
      this._render();
    }

    // A short speech bubble ("Hi, I'm Pip!"). Decoration, like the picture.
    hello(text) {
      if (!this._say) {
        this._say = document.createElement('span');
        this._say.className = 'lbh-say';
        this.append(this._say);
      }
      this._say.textContent = text;
      this._say.classList.remove('show');
      void this._say.offsetWidth; // restart the CSS animation
      this._say.classList.add('show');
      clearTimeout(this._sayT);
      this._sayT = setTimeout(() => this._say.classList.remove('show'), 1800);
    }

    _info() {
      const c = this._cur;
      return {
        who: this.who, state: this.state, next: this._model ? this._model.next : null,
        animate: this.hasAttribute('animate'), visible: !!this._visible, format, motion,
        still: this._still ? this._still.getAttribute('src') : null,
        clip: c ? c.src : null, playing: !!(c && c.video && !c.el.paused), loop: !!(c && c.video && c.el.loop),
        layers: this._layers ? this._layers.length : 0,
      };
    }
  }
  if (!customElements.get('lb-host')) customElements.define('lb-host', LbHost);

  // The listener can switch reduced motion on while the page is open.
  if (reduceMQ && reduceMQ.addEventListener) {
    reduceMQ.addEventListener('change', () => {
      motion = S.motionAllowed({ reducedMotion: reduceMQ.matches, saveData });
      for (const h of hosts) h._setMotion(motion);
    });
  }

  // Fetch the clips that will be needed next, for this one host only (see prefetchPlan).
  // The browser keeps them, so the clip starts at once when its moment comes.
  const fetched = new Set();
  function prefetch(host, moment) {
    for (const url of S.prefetchPlan(S.hostId(host), moment, { base: BASE, format, motion })) {
      if (fetched.has(url)) continue;
      fetched.add(url);
      fetch(url).then(r => (r.ok ? r.blob() : null)).catch(() => fetched.delete(url));
    }
  }

  // ---- test hook: force a state without making an episode (screenshots, headless checks) ----
  // Only on this computer (localhost), or when the address has ?crew=... or ?host=...
  //   ?crew=talking&host=pip   every animated host shows Pip talking
  //   window.__crew.setState('thinking')  .setHost('tide')  .send('ready')  .info()
  // It changes only the pictures. It calls no service and costs nothing.
  const query = new URLSearchParams(location.search);
  if (query.has('crew') || query.has('host') || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    const refresh = () => { for (const h of hosts) if (h.hasAttribute('animate')) { h._render(); h._changed(); } };
    window.__crew = {
      format,
      get motion() { return motion; },
      setState(state) { pin.state = S.STATES.includes(state) ? state : null; refresh(); },
      setHost(id) { pin.host = S.HOSTS.includes(id) ? id : null; refresh(); },
      send(event) { for (const h of hosts) if (h.hasAttribute('animate')) h.send(event); },
      info() { return [...hosts].map(h => h._info()); },
    };
    if (query.has('host')) window.__crew.setHost(query.get('host'));
    if (query.has('crew')) window.__crew.setState(query.get('crew'));
  }

  return { prefetch, format, get motion() { return motion; } };
})();
