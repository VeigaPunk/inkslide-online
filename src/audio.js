// Inkslide audio — warm desk-toy sound, synthesised entirely with Web Audio.
//
// Contract (design/lanes.md, "Audio interface"):
//   const audio = createAudio();
//   audio.unlock()               first user gesture; also wakes a suspended context
//   audio.muted                  read/write (the client persists arcade.inkslide.muted)
//   audio.setMuted(bool)         ramps the master fader
//   audio.sfx(name, opts?)       click tool draw erase ride takeoff land({impact})
//                                boost loop({n}) gap({dx}) pencil crash stall flag
//                                offpage timeup card copy error
//   audio.music(on)              8-bar C-major desk tune, booked ahead on ctx.currentTime
//   audio.ride(speed|null)       tray-on-paper slide loop, speed in units/tick (0..40)
//
// Everything is a no-op until unlock(), and when Web Audio is unavailable.
// Graph: sfx, ride and music buses -> 25 Hz high-pass -> compressor -> soft-clip
// ceiling (-1.6 dBFS) -> mute fader -> speakers; the music first passes a low-pass
// that opens with the ride's speed (wide open in the editor) and a fast ride adds
// a shaker to the loop. Every source disconnects its
// nodes when it ends. Repeated sounds are gated per name (minimum spacing and a
// voice cap) so bumpy tracks and freehand drawing never machine-gun.

const SFX_DB = -4;
const RIDE_DB = -11;
const MUSIC_DB = -17;
const MUSIC_DUCK = 0.45;         // music level while a crash or flag sting plays
const MUSIC_OPEN = 18000;        // music low-pass cutoff in the editor and at top speed, Hz
const MUSIC_SHUT = 2400;         // ...and while Pip creeps
const FADE = 0.08;               // mute and music fades, seconds
const RIDE_TOP = 32;             // units/tick where the slide loop reaches full level

// [minimum seconds between plays, maximum overlapping voices]
const GATE = {
  click: [0.035, 3], tool: [0.035, 3], draw: [0.07, 2], erase: [0.11, 2], copy: [0.1, 2], card: [0.15, 2],
  error: [0.3, 1], ride: [0.3, 1], takeoff: [0.15, 2], land: [0.07, 3], boost: [0.25, 2], pencil: [0.07, 3],
  loop: [0.12, 3], gap: [0.12, 2], crash: [0.4, 1], stall: [0.4, 1], flag: [0.4, 1], offpage: [0.4, 1], timeup: [0.4, 1],
};
const BOOST_REPEAT = 1.1;        // a long speed strip re-whooshes at most this often

const note = (m) => 440 * 2 ** ((m - 69) / 12);
const dbToGain = (db) => 10 ** (db / 20);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const vary = (amt = 0.05) => 1 - amt + Math.random() * amt * 2;
const PENTA = [0, 2, 4, 7, 9];
const penta = (i) => 72 + 12 * Math.floor(i / 5) + PENTA[i % 5];   // C major pentatonic from C5

// Eight bars, one value per eighth (0 = hold), over C | Am | F | G | C | Am | Dm | G.
// The last bar is a V turnaround, so the seam back to bar one is a cadence.
const STEPS = 64;
const MELODY = [
  67, 0, 72, 0, 76, 0, 79, 76,
  81, 0, 79, 0, 76, 0, 72, 0,
  65, 0, 69, 0, 72, 0, 77, 76,
  74, 0, 0, 71, 67, 0, 0, 0,
  67, 0, 72, 0, 76, 0, 79, 81,
  84, 0, 81, 0, 76, 0, 81, 79,
  77, 0, 74, 0, 69, 0, 72, 74,
  71, 0, 74, 0, 79, 0, 0, 0,
];
const BASS = [48, 45, 41, 43, 48, 45, 50, 43];
const CHORDS = [[64, 67], [64, 69], [65, 69], [62, 67], [64, 67], [64, 69], [65, 69], [62, 65]];
const BPM = 84;
const EIGHTH = 60 / BPM / 2;
const SWING = 0.03;
const LOOKAHEAD = 0.35;
// Each melody note rings until the next one starts (at most 1.1 s).
const MELODY_LEN = MELODY.map((m, i) => {
  if (!m) return 0;
  let n = 1;
  while (n < STEPS && !MELODY[(i + n) % STEPS]) n++;
  return Math.min(1.1, n * EIGHTH * 0.92);
});

export function createAudio() {
  let ctx = null;
  let master = null;        // mute fader
  let sfxBus = null;
  let rideBus = null;
  let musicBus = null;
  let duck = null;
  let noiseBuf = null;
  let rideNodes = null;
  let musicTone = null;     // music low-pass: wide open in the editor, follows the ride's speed during a ride
  let energy = 0;           // smoothed ride speed, 0..1; 0 when no ride is on

  let muted = false;
  let waking = false;       // resume() in flight: let the gesture's own sound through
  let musicRequested = false;
  let musicTimer = null;
  let musicT0 = 0;
  let musicCount = 0;
  const musicVoices = new Set();
  let rideTarget = null;
  let visibilityBound = false;
  let voiceEnd = 0;

  const gates = Object.create(null);   // name -> { last, ends[], ...per-sound memory }

  // ---------- context ----------
  function unlock() {
    if (ctx && ctx.state === 'closed') {    // closed under us: start over on a fresh clock
      clearInterval(musicTimer);
      musicTimer = ctx = master = rideNodes = noiseBuf = null;
      musicVoices.clear();
      for (const k in gates) delete gates[k];
    }
    if (!ctx) {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      const ua = globalThis.navigator?.userActivation;
      if (!Ctor || (ua && !ua.hasBeenActive)) return;   // before any gesture: stay silent, try again later
      try {
        ctx = new Ctor();
        build();
      } catch {
        ctx = master = null;
        return;
      }
      bindVisibility();
    }
    resume();
    if (musicRequested && !isHidden()) startMusic();
    if (rideTarget !== null) applyRide();
  }

  function resume() {
    if (!ctx || ctx.state === 'running' || !ctx.resume) return;
    waking = true;
    const done = () => { waking = false; };
    try {
      const p = ctx.resume();
      if (p && p.then) p.then(done, done);
      else done();
    } catch {
      done();
    }
  }

  const live = () => !!ctx && !!master && (ctx.state === 'running' || waking);

  function softClip() {
    const n = 1025, curve = new Float32Array(n), knee = 0.5, ceil = 0.89;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
      curve[i] = a <= knee ? x : Math.sign(x) * (knee + (ceil - knee) * Math.tanh((a - knee) / (ceil - knee)));
    }
    const ws = ctx.createWaveShaper();
    ws.curve = curve;
    return ws;
  }

  function build() {
    const gain = (v) => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };
    sfxBus = gain(dbToGain(SFX_DB));
    rideBus = gain(dbToGain(RIDE_DB));
    musicBus = gain(0);
    duck = gain(1);
    master = gain(muted ? 0 : 1);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 25;
    hp.Q.value = 0.6;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 6;
    comp.ratio.value = 12;
    comp.attack.value = 0.002;
    comp.release.value = 0.2;
    sfxBus.connect(hp);
    rideBus.connect(hp);
    musicTone = ctx.createBiquadFilter();
    musicTone.type = 'lowpass';
    musicTone.frequency.value = MUSIC_OPEN;
    musicTone.Q.value = 0.5;
    musicBus.connect(musicTone).connect(duck);
    duck.connect(hp);
    hp.connect(comp);
    comp.connect(softClip()).connect(master);
    master.connect(ctx.destination);
  }

  function isHidden() {
    return typeof document !== 'undefined' && !!document.hidden;
  }

  function bindVisibility() {
    if (visibilityBound || typeof document === 'undefined' || !document.addEventListener) return;
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!ctx || ctx.state === 'closed') return;
      if (!isHidden()) return unlock();
      stopMusic();
      try {
        const p = ctx.suspend();
        if (p && p.catch) p.catch(() => {});
      } catch { /* ignore */ }
    });
  }

  // ---------- voices ----------
  function makeNoise() {
    if (noiseBuf) return noiseBuf;
    const sr = ctx.sampleRate;
    noiseBuf = ctx.createBuffer(1, sr * 2, sr);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  // Shared envelope: exponential attack to peak, optional hold, exponential decay.
  function envelope(g, at, o) {
    const dur = Math.max(0.02, o.dur);
    const attack = Math.min(o.attack ?? 0.005, dur * 0.6);
    const hold = Math.min(o.hold ?? 0, dur - attack - 0.01);
    const peak = Math.max(0.0002, o.peak);
    g.gain.value = 0;              // the intrinsic value leaks before the first event otherwise
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + attack);
    if (hold > 0) g.gain.setValueAtTime(peak, at + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    return at + dur;
  }

  function filterNode(type, freq, to, q, at, end) {
    const f = ctx.createBiquadFilter();
    const hz = (x) => clamp(x, 30, ctx.sampleRate * 0.45);
    f.type = type;
    f.frequency.setValueAtTime(hz(freq), at);
    if (to) f.frequency.exponentialRampToValueAtTime(hz(to), end);
    f.Q.value = q ?? 0.7;
    return f;
  }

  // Start a source and free its whole chain when it ends.
  function launch(src, nodes, at, end, group) {
    src.onended = () => {
      for (const n of nodes) n.disconnect();
      if (group) group.delete(src);
    };
    if (group) {
      src.at = at;
      group.add(src);
    }
    if (end > voiceEnd) voiceEnd = end;
  }

  // One oscillator: optional pitch slide or glide path, vibrato and filter.
  function tone(at, o) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const end = envelope(g, at, o);
    osc.type = o.type || 'triangle';
    osc.frequency.setValueAtTime(Math.max(20, o.freq), at);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), end);
    if (o.glide) for (const [dt, f] of o.glide) osc.frequency.exponentialRampToValueAtTime(f, at + dt);
    const nodes = [osc, g];
    if (o.vib) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = o.vib[0];
      depth.gain.value = o.vib[1];
      lfo.connect(depth).connect(osc.detune);
      lfo.start(at);
      lfo.stop(end + 0.02);
      nodes.push(lfo, depth);
    }
    let head = osc;
    if (o.filter) {
      const f = filterNode(o.filter.type || 'lowpass', o.filter.freq, o.filter.to, o.filter.q, at, end);
      head.connect(f);
      head = f;
      nodes.push(f);
    }
    head.connect(g).connect(o.dest || sfxBus);
    osc.start(at);
    osc.stop(end + 0.02);
    launch(osc, nodes, at, end, o.group);
  }

  // Filtered noise burst; a random read offset keeps repeats from sounding identical.
  function noise(at, o) {
    const src = ctx.createBufferSource();
    src.buffer = makeNoise();
    const g = ctx.createGain();
    const end = envelope(g, at, o);
    const f = filterNode(o.type || 'bandpass', o.freq, o.to, o.q ?? 0.8, at, end);
    src.connect(f).connect(g).connect(o.dest || sfxBus);
    src.start(at, Math.random() * 1.5);
    src.stop(end + 0.02);
    launch(src, [src, f, g], at, end, o.group);
  }

  // Struck object: inharmonic sine partials with their own decays.
  function strike(at, freq, partials, peak) {
    for (const [ratio, level, dur] of partials) {
      tone(at, { type: 'sine', freq: freq * ratio, dur, peak: peak * level, attack: 0.002 });
    }
  }
  const CUP = [[1, 1, 0.22], [1.53, 0.55, 0.14], [2.71, 0.2, 0.07]];
  const TRAY = [[1, 1, 0.34], [2.09, 0.45, 0.2], [3.4, 0.22, 0.11]];
  const BELL = [[1, 1, 1], [2.0, 0.3, 0.6], [3.01, 0.1, 0.3]];
  const clink = (at, peak) => strike(at, 2350 * vary(0.02), CUP, peak);
  const tray = (at, peak, f = 430) => strike(at, f * vary(0.02), TRAY, peak);

  // ---------- sfx ----------
  function playSfx(name, opts, g) {
    const t = ctx.currentTime + 0.005;
    const v = vary();

    switch (name) {
      case 'click': // soft wooden tick
        tone(t, { type: 'sine', freq: 1250 * v, to: 900, dur: 0.035, peak: 0.07, attack: 0.001 });
        noise(t, { dur: 0.02, peak: 0.05, freq: 2200 * v, q: 1.5, attack: 0.001 });
        break;

      case 'tool': // paper tab flick
        noise(t, { dur: 0.06, peak: 0.07, freq: 3000 * v, to: 1500, q: 1.1, attack: 0.002 });
        tone(t, { type: 'sine', freq: 660 * v, dur: 0.045, peak: 0.05, attack: 0.002 });
        break;

      case 'draw': // graphite scratch
        noise(t, { dur: 0.045, peak: 0.075, freq: (2900 + Math.random() * 1400), to: 2400, q: 2.2, attack: 0.006 });
        break;

      case 'erase': // rubber rubbed back and forth
        noise(t, { dur: 0.09, peak: 0.11, type: 'lowpass', freq: 1300 * v, to: 600, q: 1.4, attack: 0.02 });
        noise(t + 0.08, { dur: 0.08, peak: 0.08, type: 'lowpass', freq: 1000 * v, to: 500, q: 1.4, attack: 0.02 });
        break;

      case 'copy': // two pencil taps
        noise(t, { dur: 0.018, peak: 0.07, freq: 3300 * v, q: 2, attack: 0.001 });
        tone(t, { type: 'sine', freq: 1760, dur: 0.05, peak: 0.04, attack: 0.001 });
        noise(t + 0.075, { dur: 0.018, peak: 0.055, freq: 3700 * v, q: 2, attack: 0.001 });
        tone(t + 0.075, { type: 'sine', freq: 2637, dur: 0.07, peak: 0.035, attack: 0.001 });
        break;

      case 'card': // paper slid across the desk, then a rubber stamp
        noise(t, { dur: 0.17, peak: 0.08, freq: 900 * v, to: 2600, q: 0.7, attack: 0.05, hold: 0.05 });
        tone(t + 0.2, { type: 'sine', freq: 150 * v, to: 70, dur: 0.11, peak: 0.11, attack: 0.002 });
        noise(t + 0.2, { dur: 0.06, peak: 0.07, type: 'lowpass', freq: 900, to: 300, q: 0.7, attack: 0.001 });
        break;

      case 'error': // soft double knock on the desk
        for (const [dt, f, p] of [[0, 210, 0.12], [0.13, 175, 0.09]]) {
          tone(t + dt, { type: 'sine', freq: f * v, to: f * 0.72, dur: 0.09, peak: p, attack: 0.001 });
          noise(t + dt, { dur: 0.035, peak: p * 0.4, freq: 850 * v, q: 1.2, attack: 0.001 });
        }
        break;

      case 'ride': // push off: tray scrape that opens into a whoosh
        tone(t, { type: 'sine', freq: 120 * v, to: 80, dur: 0.12, peak: 0.12, attack: 0.002 });
        noise(t, { dur: 0.38, peak: 0.09, freq: 400 * v, to: 1800, q: 0.8, attack: 0.08, hold: 0.06 });
        tone(t + 0.04, { type: 'triangle', freq: note(60), to: note(67), dur: 0.22, peak: 0.04, attack: 0.03,
          filter: { freq: 1400 } });
        break;

      case 'takeoff': // little airy lift
        noise(t, { dur: 0.24, peak: 0.065, freq: 700 * v, to: 2600, q: 1.1, attack: 0.08 });
        tone(t, { type: 'sine', freq: 380 * v, to: 620, dur: 0.16, peak: 0.03, attack: 0.05 });
        break;

      case 'land': { // impact 0..15: a paper tick, a tray thump, then copper ring and teacup clink
        const imp = clamp(Number(opts?.impact) || 0, 0, 15);
        const k = Math.min(1, imp / 12);
        noise(t, { dur: 0.03, peak: 0.065 + 0.07 * k, freq: 2600 * v, q: 1.2, attack: 0.001 });
        if (imp > 0.7) {
          tone(t, { type: 'sine', freq: (95 + 45 * k) * v, to: 48, dur: 0.1 + 0.16 * k, peak: 0.38 * k ** 0.9, attack: 0.002 });
          noise(t, { dur: 0.08 + 0.06 * k, peak: 0.15 * k, type: 'lowpass', freq: 500 + 500 * k, to: 160, attack: 0.001 });
        }
        if (imp > 2.5) tray(t + 0.004, 0.02 + 0.05 * k);
        if (imp > 4.5) clink(t + 0.012, 0.03 + 0.05 * k);
        if (imp > 8) clink(t + 0.075, 0.02 + 0.03 * k);
        g.imp = imp;
        break;
      }

      case 'boost': { // whoosh; a chain of boosts climbs a little each time
        const step = g.chain = (t - (g.last ?? -9) < 2.5 ? (g.chain ?? 0) + 1 : 0);
        const lift = 2 ** (Math.min(step, 4) * 2 / 12);
        noise(t, { dur: 0.32, peak: 0.17, freq: 450 * v * lift, to: 2600 * lift, q: 1.6, attack: 0.08, hold: 0.04 });
        tone(t, { type: 'triangle', freq: note(67) * lift, to: note(79) * lift, dur: 0.26, peak: 0.055, attack: 0.05,
          filter: { freq: 1800, to: 3600 } });
        break;
      }

      case 'loop': { // bright chime arpeggio, one pentatonic step higher per loop
        const n = clamp(Math.round(Number(opts?.n) || 1), 1, 6) - 1;
        [0, 2, 5].forEach((d, i) => strike(t + i * 0.075, note(penta(n + d)), BELL.slice(0, 2), 0.09 - i * 0.01));
        strike(t + 0.225, note(penta(n + 7)), BELL, 0.065);
        break;
      }

      case 'gap': { // quick upward run, longer for wider jumps
        const dx = Math.abs(Number(opts?.dx) || 0);
        const len = 3 + (dx >= 180) + (dx >= 320);
        for (let i = 0; i < len; i++) {
          tone(t + i * 0.055, { type: 'triangle', freq: note(penta(2 + i)), dur: 0.22, peak: 0.14, attack: 0.003,
            filter: { freq: 3000 } });
        }
        strike(t + len * 0.055, note(penta(2 + len)), BELL.slice(0, 2), 0.1);
        break;
      }

      case 'pencil': { // graphite sparkle; passes in a row climb the scale
        const i = g.run = (t - (g.last ?? -9) < 1.5 ? ((g.run ?? 0) + 1) % 8 : 0);
        tone(t, { type: 'sine', freq: note(penta(5 + i)), dur: 0.12, peak: 0.05, attack: 0.002 });
        noise(t, { dur: 0.03, peak: 0.03, type: 'highpass', freq: 4000, q: 0.7, attack: 0.001 });
        break;
      }

      case 'crash': // ink splat, then the tray rattles down like a dropped plate, and the cup clinks
        tone(t, { type: 'sine', freq: 150 * v, to: 42, dur: 0.3, peak: 0.42, attack: 0.002 });
        noise(t, { dur: 0.3, peak: 0.22, type: 'lowpass', freq: 1400 * v, to: 160, q: 0.9, attack: 0.002 });
        clink(t + 0.02, 0.09);
        {
          let at = t + 0.1;
          [0.15, 0.11, 0.085, 0.065, 0.05, 0.04].forEach((gap, i) => {
            tray(at, 0.12 * 0.78 ** i, i & 1 ? 470 : 430);
            at += gap;
          });
        }
        clink(t + 0.34, 0.05);
        duckMusic();
        break;

      case 'stall': // deflating sigh: a wobbling slide down with breath under it
        tone(t, { type: 'triangle', freq: 560 * v, glide: [[0.25, 480 * v], [0.7, 210 * v]], dur: 0.75, peak: 0.095,
          attack: 0.04, hold: 0.25, vib: [7, 35], filter: { freq: 1500, to: 600 } });
        noise(t, { dur: 0.7, peak: 0.04, type: 'lowpass', freq: 1800, to: 300, q: 0.6, attack: 0.08, hold: 0.2 });
        break;

      case 'offpage': // falling whistle off the edge of the sheet
        tone(t, { type: 'triangle', freq: 1250 * v, to: 220, dur: 0.75, peak: 0.095, attack: 0.03, hold: 0.25, vib: [6, 20],
          filter: { freq: 2600, to: 900 } });
        noise(t, { dur: 0.6, peak: 0.032, freq: 1500 * v, to: 300, q: 0.6, attack: 0.12 });
        break;

      case 'timeup': // desk bell, twice
        strike(t, note(84), BELL, 0.15);
        strike(t + 0.3, note(84), BELL, 0.11);
        break;

      case 'flag': // small fanfare, a held chord, then the teacup clinks on its saucer
        [72, 76, 79].forEach((m, i) => {
          tone(t + i * 0.1, { type: 'triangle', freq: note(m), dur: 0.22, peak: 0.24, attack: 0.004, filter: { freq: 3200 } });
        });
        for (const [m, p] of [[84, 0.26], [76, 0.1], [79, 0.1]]) {
          tone(t + 0.3, { type: 'triangle', freq: note(m), dur: 0.85, peak: p, attack: 0.006, hold: 0.12, filter: { freq: 3600, to: 1400 } });
        }
        tone(t + 0.3, { type: 'sine', freq: note(96), dur: 0.5, peak: 0.04, attack: 0.004 });
        clink(t + 0.5, 0.1);
        clink(t + 0.6, 0.06);
        duckMusic();
        break;

      default:
        break;
    }
  }

  function sfx(name, opts) {
    if (muted || !live() || !GATE[name]) return;
    const now = ctx.currentTime;
    const g = gates[name] ??= { last: -9, ends: [] };
    const [gap, cap] = GATE[name];
    g.ends = g.ends.filter((e) => e > now);
    // A clearly harder landing cuts through the gate; a boost only replays after a pause.
    const harder = name === 'land' && (Number(opts?.impact) || 0) > (g.imp ?? 0) * 1.5 + 1.5;
    if (name === 'boost') {
      const quiet = now - (g.call ?? -9) > gap;
      g.call = now;
      if (!quiet && now - g.last < BOOST_REPEAT) return;
    } else if (!harder && (now - g.last < gap || g.ends.length >= cap)) return;
    voiceEnd = now;
    try {
      playSfx(name, opts, g);
    } catch { /* audio must never break the ride */ }
    g.last = now;
    g.ends.push(voiceEnd);
  }

  // ---------- music ----------
  function playStep(i, at) {
    const bar = i >> 3, pos = i & 7;
    const off = pos & 1 ? SWING : 0;
    const m = MELODY[i];
    const group = musicVoices;
    if (m) {
      tone(at + off, { type: 'triangle', freq: note(m), dur: MELODY_LEN[i], peak: 0.3, attack: 0.004, dest: musicBus, group,
        filter: { freq: 2600, to: 900, q: 0.5 } });
      tone(at + off, { type: 'sine', freq: note(m + 12), dur: 0.18, peak: 0.05, attack: 0.002, dest: musicBus, group });
    }
    if (pos === 0 || pos === 4 || (bar === 7 && pos === 6)) {
      const b = pos === 0 ? BASS[bar] : pos === 4 ? BASS[bar] + 7 : BASS[bar] + 4;
      tone(at, { type: 'triangle', freq: note(b), dur: pos === 6 ? 0.3 : 0.62, peak: pos === 0 ? 0.34 : 0.26, attack: 0.008,
        dest: musicBus, group, filter: { freq: 700, q: 0.6 } });
    }
    if (pos === 2 || pos === 6) {
      for (const c of CHORDS[bar]) tone(at, { type: 'sine', freq: note(c), dur: 0.16, peak: 0.06, attack: 0.004, dest: musicBus, group });
      noise(at, { dur: 0.06, peak: 0.05, freq: 6500, q: 0.8, attack: 0.002, dest: musicBus, group });
    }
    // a fast ride lifts the bed: a soft shaker on every eighth, strongest on the off-beats
    if (energy > 0.45) {
      const lift = (energy - 0.45) / 0.55;
      noise(at + off, { dur: 0.045, peak: 0.045 * lift * (pos & 1 ? 1 : 0.55), freq: 9000, q: 1.2, attack: 0.002, dest: musicBus, group });
    }
  }

  // Look-ahead scheduler on a fixed grid from musicT0: the interval only wakes us,
  // so timer jitter never moves a note and a stalled tab skips steps instead of drifting.
  function scheduleMusic() {
    if (!ctx || musicTimer === null || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    let at = musicT0 + musicCount * EIGHTH;
    if (at < now) {
      musicCount += Math.ceil((now - at) / EIGHTH);
      at = musicT0 + musicCount * EIGHTH;
    }
    while (at < now + LOOKAHEAD) {
      if (!muted) {
        try { playStep(musicCount % STEPS, at); } catch { /* keep the grid */ }
      }
      musicCount++;
      at = musicT0 + musicCount * EIGHTH;
    }
  }

  function startMusic() {
    if (!ctx || !musicBus) return;
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t);
    musicBus.gain.setTargetAtTime(dbToGain(MUSIC_DB), t, FADE);
    if (musicTimer !== null) return;      // never stack a second loop
    musicT0 = t + 0.1;
    musicCount = 0;
    musicTimer = setInterval(scheduleMusic, 100);
    musicTimer.unref?.();                 // Node import probes must still be able to exit
    scheduleMusic();
  }

  function stopMusic() {
    if (musicTimer !== null) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
    if (!ctx || !musicBus) return;
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t);
    musicBus.gain.setTargetAtTime(0, t, FADE / 2);
    for (const src of musicVoices) if (src.at > t) src.stop(t);   // drop notes booked ahead
  }

  function duckMusic() {
    const t = ctx.currentTime;
    const g = duck.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(MUSIC_DUCK, t + 0.04);
    g.setTargetAtTime(1, t + 0.7, 0.25);
  }

  function music(on) {
    musicRequested = !!on;
    if (!ctx || !musicBus) return;
    if (musicRequested && !isHidden()) startMusic();
    else stopMusic();
  }

  // ---------- continuous ride loop ----------
  // Two uncorrelated noise layers (one source would notch itself where the filters
  // cross): a papery hush that brightens with speed, and a low air rumble that only
  // arrives when Pip is really moving.
  function ensureRideNodes() {
    if (rideNodes) return;
    const t = ctx.currentTime;
    const offset = Math.random();
    const layer = (filters, start) => {
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      src.buffer = makeNoise();
      src.loop = true;
      g.gain.value = 0;
      let head = src;
      for (const f of filters) head = head.connect(f);
      head.connect(g).connect(rideBus);
      src.start(t, start);
      const nodes = [src, ...filters, g];
      src.onended = () => { for (const n of nodes) n.disconnect(); };
      return { src, g, f: filters[filters.length - 1] };
    };
    rideNodes = {
      paper: layer([filterNode('highpass', 280, 0, 0.6, t), filterNode('lowpass', 900, 0, 0.6, t)], offset),
      air: layer([filterNode('lowpass', 180, 0, 0.9, t)], offset + 0.9),
    };
  }

  function applyRide() {
    if (!live()) return;
    const t = ctx.currentTime;
    if (rideTarget === null || muted) {
      if (energy) {
        energy = 0;
        musicTone.frequency.setTargetAtTime(MUSIC_OPEN, t, 0.35);
      }
      if (!rideNodes) return;
      for (const l of [rideNodes.paper, rideNodes.air]) {
        l.g.gain.setTargetAtTime(0, t, 0.05);
        l.src.stop(t + 0.5);
      }
      rideNodes = null;
      return;
    }
    ensureRideNodes();
    const k = Math.min(1, rideTarget / RIDE_TOP);
    const { paper, air } = rideNodes;
    paper.g.gain.setTargetAtTime(rideTarget < 0.3 ? 0 : 0.16 * k ** 0.7, t, 0.06);
    air.g.gain.setTargetAtTime(0.5 * k ** 1.6, t, 0.08);
    paper.f.frequency.setTargetAtTime(900 + 2100 * k, t, 0.1);
    air.f.frequency.setTargetAtTime(180 + 420 * k, t, 0.1);
    // The music follows the ride: muffled while Pip creeps, opening up as he picks up speed.
    energy += (k - energy) * 0.03;
    musicTone.frequency.setTargetAtTime(MUSIC_SHUT * 2 ** (Math.log2(MUSIC_OPEN / MUSIC_SHUT) * energy), t, 0.15);
  }

  function ride(speed) {
    rideTarget = speed == null ? null : clamp(Number(speed) || 0, 0, 40);
    try {
      applyRide();
    } catch { /* audio must never break the ride */ }
  }

  // ---------- mute ----------
  function setMuted(value) {
    muted = !!value;
    if (!ctx || !master) return;
    const t = ctx.currentTime;
    const g = master.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(muted ? 0 : 1, t + FADE);
    if (muted) applyRide();
  }

  return {
    unlock,
    setMuted,
    sfx,
    music,
    ride,
    get muted() {
      return muted;
    },
    set muted(value) {
      setMuted(!!value);
    },
  };
}
