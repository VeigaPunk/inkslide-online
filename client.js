// Inkslide client: stage scaling, modes (title → edit ⇄ ride → card), input, camera, replay controls,
// gallery/import/export/share, the agent loop (brief, paste a reply, copy feedback), window.inkslide for agents,
// and the window.__omGame test hook.
// Physics comes only from logic.js (the same module the simulator and cli/simulate.mjs run).
import * as L from './logic.js';
import { createRenderer } from './src/render.js';
import { createAudio } from './src/audio.js';
import { createEditor } from './src/editor.js';
import { CHALLENGES, evaluate } from './src/challenges.js';
import { agentBrief } from './src/prompt.js';
import * as D from './src/diagnose.js';
import * as share from './src/share.js';
import { $, toast, showModal, closeModal, modalOpen, fillCard, fillBriefList, fillGallery, fillPaste } from './src/ui.js';

const W = 960, H = 540, STEP = 1000 / 60;
const SHEET = L.SHEET || { w: 12000, h: 6000 };
const MAX_LINES = L.LIMITS?.maxLines ?? 2000;
const SLOW_MO = 0.25;                 // slow-motion speed factor
const KEY = k => 'arcade.inkslide.' + k;
const store = {
  get(k, d) { try { const v = localStorage.getItem(KEY(k)); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(KEY(k), JSON.stringify(v)); return true; } catch { return false; } },
};
// Stored values parse as JSON but may have the wrong shape (corruption or an older version): never trust their types.
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const BEST_FIELDS = ['time', 'distance', 'topSpeed', 'airtime', 'loops', 'gaps', 'lines'];
function readBest() {
  const b = store.get('best', null);
  if (!isObj(b)) return null;
  const out = {};
  for (const k of BEST_FIELDS) if (Number.isFinite(b[k]) && b[k] >= 0) out[k] = b[k];
  return Object.keys(out).length ? out : null;
}
const STAMP_IDS = new Set(CHALLENGES.map(c => c.id));
const readStamps = () => {
  const s = store.get('stamps', []);
  return Array.isArray(s) ? [...new Set(s.filter(id => STAMP_IDS.has(id)))] : [];
};
const readTracks = () => { const t = store.get('tracks', {}); return isObj(t) ? t : {}; };

// ---------- stage: fixed 960x540, scaled crisply and letterboxed ----------
const stage = $('stage'), canvas = $('game'), g = canvas.getContext('2d');
const params = new URLSearchParams(location.search);
// Backing-store pixels per stage pixel. The page is a 960x540 design, so past about 6 megapixels (a 4K screen,
// or Retina at full size) more pixels only cost fill rate.
const MAX_PX = Math.sqrt(6e6 / (W * H));
// Dynamic resolution: when frames run long for a while, the backing store steps down (CSS size and input mapping
// stay the same) and steps back up once there is headroom; if a step down does not help, the frames were not
// fill-bound and it is undone for good. Off under automation (captures must not change resolution mid-run)
// unless ?res=auto; ?res=fixed turns it off anywhere.
const res = { q: 1, auto: params.get('res') === 'auto' || (!navigator.webdriver && params.get('res') !== 'fixed'), n: 0, sum: 0, t0: 0, slow: 0, fast: 0, hold: 0, trial: null };
// Prompts name what the player has: keys and clicks with a mouse, taps on a touch screen (style.css switches its key
// hints on the same (hover: none) query).
const touchUi = matchMedia('(hover: none)');
let S = 1, dpr = 1, px = 1, fit = 1;
// A soft keyboard that shrinks the view (the Android app, some mobile browsers) would scale the page down to a strip
// nobody can read. While a text field in a dialog has focus on a touch screen, the page keeps the size it had in the
// last roomy view and slides up instead, so the dialog (or, when that is taller than what is left, its field) shows.
const FIELD = '.modal input,.modal textarea';
const roomy = { vw: 0, vh: 0 };
let slid = false;
function layout() {
  const vw = innerWidth, vh = innerHeight;
  fit = Math.min(vw / W, vh / H); dpr = Math.min(devicePixelRatio || 1, 2);
  const field = touchUi.matches && document.activeElement?.matches?.(FIELD) ? document.activeElement : null;
  slid = !!field && vw === roomy.vw && vh < roomy.vh * 0.8;
  if (!slid) { roomy.vw = vw; roomy.vh = vh; }
  S = slid ? Math.min(roomy.vw / W, roomy.vh / H) : fit;
  const full = Math.min(S * dpr, MAX_PX);
  px = Math.min(full, Math.max(1, full * res.q));
  const ox = (vw - W * S) / 2;
  let oy = (vh - H * S) / 2;
  if (slid) {
    // stage px of an element's top and bottom, read through the transform that is still in place
    const box = stage.getBoundingClientRect(), k = H / box.height;
    const span = el => { const r = el.getBoundingClientRect(); return [(r.top - box.top) * k, (r.bottom - box.top) * k]; };
    const [m0, m1] = span(field.closest('.modal')), [f0, f1] = span(field), room = vh / S;
    const top = m1 - m0 <= room ? (m0 + m1 - room) / 2 : Math.max(m0, Math.min(m1 - room, (f0 + f1 - room) / 2));
    oy = -Math.max(0, Math.min(H - room, top)) * S;
  }
  stage.style.transform = `translate(${ox}px,${oy}px) scale(${S})`;
  stage.style.setProperty('--s', S);
  Object.assign(canvas.style, { left: ox + 'px', top: oy + 'px', width: W * S + 'px', height: H * S + 'px' });
  const cw = Math.round(W * px), ch = Math.round(H * px);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
}
addEventListener('resize', layout); layout();
// moving between two fields with the keyboard up, and leaving a field while it stays up
addEventListener('focusin', e => { if (slid && e.target.matches?.(FIELD)) layout(); });
addEventListener('focusout', () => { if (slid) setTimeout(layout, 300); });
// Frame intervals (ms) for getStats percentiles, and the governor's one-second windows.
const frameMs = new Float32Array(240);
let frameN = 0;
function governor(now, gap) {
  frameMs[frameN++ % frameMs.length] = gap;
  if (!res.auto || mode === 'loading' || document.hidden) { res.n = res.sum = 0; res.t0 = now; return; }
  res.n++; res.sum += gap;
  if (now - res.t0 < 1000) return;
  const avg = res.sum / res.n;
  res.n = res.sum = 0; res.t0 = now;
  if (res.trial) {
    // judge the last step down after two windows: no real gain means the cost was not pixels
    if (++res.trial.windows < 2) return;
    if (avg > res.trial.avg * 0.9) { res.q = res.trial.q; res.auto = false; layout(); }
    res.trial = null; return;
  }
  res.slow = avg > 22 ? res.slow + 1 : 0;
  res.fast = avg < 15 ? res.fast + 1 : 0;
  if (res.slow >= 2 && res.q > 0.6) {
    res.trial = { q: res.q, avg, windows: 0 };
    res.q = Math.round((res.q - 0.1) * 10) / 10; res.slow = 0; res.hold = now + 20000; layout();
  } else if (res.fast >= 4 && res.q < 1 && now > res.hold) {
    res.q = Math.round((res.q + 0.1) * 10) / 10; res.fast = 0; layout();
  }
}
function frameStats() {
  const n = Math.min(frameN, frameMs.length);
  if (!n) return null;
  const a = Array.from(frameMs.subarray(0, n)).sort((x, y) => x - y), at = p => Math.round(a[Math.min(n - 1, Math.floor(p * n))] * 10) / 10;
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

const renderer = createRenderer(g);
const audio = createAudio();
let mode = 'loading';
let refit = false;   // the editor camera fits the track when the editor next shows, so its chrome can be measured
function setMode(m) { mode = m; stage.dataset.mode = m; if (m === 'edit' && refit) fitCamera(); }

// ---------- editor ----------
let draftTimer = 0;
const editor = createEditor({
  sheet: SHEET, maxLines: MAX_LINES,
  onChange() { refreshStatus(); clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400); dropLink(); if (coach === 1 && mode === 'edit' && pointer) coachEdited = true; },
  onLimit() { toast(`The page holds at most ${MAX_LINES} lines.`, true); audio.sfx('error'); },
});
const trackText = () => L.serializeTrack(editor.track);
let draftWarned = false;
function saveDraft() {
  draftTimer = 0;
  if (store.set('draft', trackText())) draftWarned = false;
  else if (!draftWarned) { draftWarned = true; toast('Could not autosave your draft: browser storage is full or blocked. Use Save .txt to keep this track.', true, 5200); }
}
// A track link in the address bar (a shared link, or Copy link with the clipboard blocked) stops describing the
// page as soon as the track changes, and must not win over the newer draft on a reload.
const dropLink = () => { if (/[#&]track=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); };
let lineage = 0;   // bumps whenever a different track is loaded; a ghost only ever replays a ride of the same track
// The text the editor's track was loaded from (agent: it came from an agent's reply). While the editor still holds
// exactly that track, rides (and their feedback) use it, so arcs, curves and line numbers stay the author's own.
let source = null;
const rideText = () => { const t = trackText(); return source?.canon === t ? source.text : t; };

function loadText(text, { quiet = false, agent = false } = {}) {
  const res = L.parseTrack(text);
  if (!res.ok) {
    const first = res.errors[0];
    if (!quiet) { toast(`Could not load: line ${first.line}: ${first.msg}`, true, 4200); audio.sfx('error'); }
    return res;
  }
  releasePointer(false);
  editor.load(res.track);
  lineage++; ghost = null; lastRide = null; source = { text, canon: trackText(), agent };
  if (mode === 'edit') fitCamera(); else refit = true;
  return res;
}

// ---------- cameras ----------
const editCam = { x: 480, y: 270, zoom: 1 };
const rideCam = { x: 0, y: 0, zoom: 1.3, followZoom: 1.3 };
function trackBounds(track, extra) {
  let x0 = track.start[0], x1 = x0, y0 = track.start[1], y1 = y0;
  const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
  for (const s of track.segs) { add(s[0], s[1]); add(s[2], s[3]); }
  if (track.flag) add(track.flag[0], track.flag[1]);
  if (extra) add(extra[0], extra[1]);
  return [x0, y0, x1, y1];
}
// The stage area the chrome leaves free, [x0, y0, x1, y1] in stage px: in the editor between the palette (and its
// pulled-out tab), the side column and the status line; in a ride between the HUD and the ride bar.
function freeArea() {
  const box = id => { const e = $(id); return e.offsetWidth ? [e.offsetLeft, e.offsetTop, e.offsetLeft + e.offsetWidth, e.offsetTop + e.offsetHeight] : null; };
  if (mode === 'ride') { const hud = box('ride-hud'), bar = box('ride-bar'); return [0, hud ? hud[3] : 0, W, bar ? bar[1] : H]; }
  const pal = box('palette'), side = box('side'), st = box('status');
  return [pal ? pal[2] + 9 : 0, 0, side ? side[0] : W, st ? st[1] : H];
}
const FIT_PAD = 44;   // stage px kept clear around the track for Pip's bubble at the start and the flag
function fitView(track, extra) {
  const [x0, y0, x1, y1] = trackBounds(track, extra), [ax0, ay0, ax1, ay1] = freeArea();
  const zoom = Math.max(0.04, Math.min(1.2, (ax1 - ax0 - 2 * FIT_PAD) / Math.max(1, x1 - x0), (ay1 - ay0 - 2 * FIT_PAD) / Math.max(1, y1 - y0)));
  return { x: (x0 + x1) / 2 - ((ax0 + ax1) / 2 - W / 2) / zoom, y: (y0 + y1) / 2 - ((ay0 + ay1) / 2 - H / 2) / zoom, zoom };
}
function fitCamera() {
  refit = false;
  const t = editor.track;
  if (t.segs.length) { Object.assign(editCam, fitView(t)); return; }
  const [ax0, ay0] = freeArea();
  Object.assign(editCam, { x: t.start[0] + W / 2 - ax0 - 150, y: t.start[1] + H / 2 - ay0 - 150, zoom: 1 });
}
const toWorld = (cam, lx, ly) => [(lx - W / 2) / cam.zoom + cam.x, (ly - H / 2) / cam.zoom + cam.y];
function zoomAt(cam, lx, ly, factor, min = 0.04, max = 4) {
  const [wx, wy] = toWorld(cam, lx, ly);
  cam.zoom = Math.max(min, Math.min(max, cam.zoom * factor));
  cam.x = wx - (lx - W / 2) / cam.zoom; cam.y = wy - (ly - H / 2) / cam.zoom;
}
// Follow-cam state outside rideCam (whose keys getStats reports): smoothed rider velocity, and the camera
// as of the previous fixed step so frames between steps can be interpolated on high-refresh displays.
const follow = { vx: 0, vy: 0, px: 0, py: 0, pz: 1.3 };
function camSettle() { follow.px = rideCam.x; follow.py = rideCam.y; follow.pz = rideCam.zoom; }

// ---------- ride (replay viewer) ----------
let ride = null, ghost = null, lastRide = null;
const shake = { t: 0, dur: 1, mag: 0, ax: 1 };
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function restPose(start) { const [x, y] = start; return [[x - 12, y], [x + 12, y], [x, y - 10], [x, y - 30]]; }
function keepGhost() { if (ride && ride.rec.length > 8 && ride.lineage === lineage) ghost = { rec: ride.rec, trail: ride.trail }; }

// First session, in three beats: press Ride on the starter page; then change the page and ride again; then the
// coach is gone for good. Save .txt and Copy link join the side column after the first ride, when there is a ride
// worth keeping. Players with a best ride from before this coach skip it.
const COACH = ['<b>Start here:</b> press <b>Ride</b> and watch Pip slide down the page.', '<b>Your turn:</b> draw a line with the <b>Pencil</b>, then press <b>Ride</b> again.'];
const savedCoach = store.get('coach', null);
let coach = savedCoach === 0 || savedCoach === 1 || savedCoach === 2 ? savedCoach : (readBest() ? 2 : 0), coachEdited = false;
function setCoach(n) { coach = n; store.set('coach', n); syncCoach(); }
function syncCoach() { stage.dataset.coach = coach; $('coach-text').innerHTML = COACH[coach] || ''; }
syncCoach();
$('coach-close').addEventListener('click', e => { setCoach(2); e.currentTarget.blur(); });

// Which tracks were ridden, reached the flag and how many challenge cards they passed, for the gallery. Keyed by a
// hash of the track as the editor writes it (same text, same ride: there is no per-track best to beat).
function trackKey(track) {
  const s = L.serializeTrack(track);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
function recordTrack(track, summary, passed) {
  const all = readTracks(), k = trackKey(track), was = all[k];
  delete all[k];   // re-inserted last: the oldest records go first past the cap
  all[k] = { f: was?.f || summary.end?.reason === 'flag' ? 1 : 0, c: Math.max(Number.isFinite(was?.c) ? was.c : 0, passed) };
  const keys = Object.keys(all);
  for (let i = 0; i < keys.length - 300; i++) delete all[keys[i]];
  store.set('tracks', all);
}

function startRide(text) {
  if (coach === 0 || (coach === 1 && coachEdited)) setCoach(coach + 1);
  closeModal(); releasePointer(true);
  text ??= rideText();
  keepGhost();
  const ctx = { tick: 0, now: 0 };
  let state = L.setup(ctx, ['player-1']);
  const load = { type: 'load', text };
  if (L.validateAction(state, 'player-1', load, ctx)) state = L.applyAction(state, 'player-1', load, ctx);
  // from: 'agent' when this is exactly the agent's text, 'edited' when the player changed it, 'player' otherwise
  const from = !source?.agent ? 'player' : text === source.text ? 'agent' : 'edited';
  ride = { ctx, state, track: state.track, text, from, lineage, rec: [], trail: [], seen: 0, beat: 0, debris: null, takeoff: null, paused: false, slow: false, overview: false, acc: 0, ghostOn: ride?.ghostOn ?? true, hold: 0, impact: null };
  for (const e of state.events) ride.seen = Math.max(ride.seen, e.id);
  record();
  const c = centre(state);
  Object.assign(rideCam, { x: c[0] + 120, y: c[1], zoom: rideCam.followZoom }); follow.vx = follow.vy = 0; camSettle();
  shake.t = 0;
  $('ride-title').innerHTML = '';
  $('ride-title').append(Object.assign(document.createElement('b'), { textContent: `“${state.track.name || 'Untitled'}”` }), `by ${state.track.author || 'unknown'} · ${state.track.segs.length} lines`);
  setMode('ride'); syncRideButtons();
  audio.unlock(); audio.sfx('ride');
  if (state.phase !== 'playing') onRideOver();
}
const centre = st => { const p = st.rider.pts; return [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]; };
function record() {
  const p = ride.state.rider.pts;
  ride.rec.push(p[0][0], p[0][1], p[1][0], p[1][1], p[2][0], p[2][1], p[3][0], p[3][1]);
  const c = centre(ride.state); ride.trail.push(c[0], c[1]);
}
function stepRide() {
  const r = ride; if (!r || r.state.phase !== 'playing') return;
  r.ctx.tick++; r.ctx.now = r.ctx.tick * STEP;
  r.state = L.applyAction(r.state, null, { type: 'tick' }, r.ctx);
  record();
  for (const e of r.state.events) if (e.id > r.seen) { r.seen = e.id; onEvent(e); }
  if (r.takeoff && !quiet && r.state.rideTick - r.takeoff.tick > SKID_TICKS) { fire(r.takeoff); r.takeoff = null; }
  if (r.state.phase !== 'playing') onRideOver();
}
const SFX = { ride: 'ride', takeoff: 'takeoff', land: 'land', boost: 'boost', loop: 'loop', gap: 'gap', pencil: 'pencil', crash: 'crash', stall: 'stall', flag: 'flag', offpage: 'offpage', timeup: 'timeup', invalid: 'error' };
let quiet = false;   // fast-forwarding: skip per-event sound and effects
// A takeoff followed within a few ticks by a soft landing is the tray skipping over a joint (arc loops do it many
// times): that pair gets no sound or effect. So a takeoff waits SKID_TICKS before it plays.
const SKID_TICKS = 4, SKID_IMPACT = 1.5;
function onEvent(e) {
  if (quiet) return;
  const t = ride.takeoff;
  if (e.kind === 'takeoff') { if (t) fire(t); ride.takeoff = e; return; }
  if (t) {
    ride.takeoff = null;
    if (e.kind === 'land' && e.tick - t.tick <= SKID_TICKS && e.impact < SKID_IMPACT) return;
    fire(t);
  }
  fire(e);
}
function fire(e) {
  renderer.event(e, ride.state.rider);
  if (SFX[e.kind]) audio.sfx(SFX[e.kind], e);
  if (e.kind === 'land' && e.impact > 3.5) kick(Math.min(9, (e.impact - 2.5) * 0.8), 0.24, 0.35);
  if (e.kind === 'land' && e.impact >= HITSTOP_IMPACT) { hitstop(Math.min(5, 2 + Math.floor((e.impact - HITSTOP_IMPACT) / 2.5)), e, Math.min(1, e.impact / 12), false); buzz(e.impact > 8 ? 22 : 12); }
  if (e.kind === 'crash') { kick(12, 0.5, 1); hitstop(6, e, 1, true); buzz([28, 40, 22]); }
  if (e.kind === 'flag') { kick(4, 0.3, 0.25); buzz([10, 50, 10]); }
  if (e.kind === 'loop') popHud('h-loops');
  if (e.kind === 'gap') popHud('h-gaps');
  if (SAY[e.kind]) $('ride-live').textContent = SAY[e.kind](e);
}
// Hit-stop: a crash or a hard landing holds the picture for a few fixed steps (presentation only: the ride itself
// is the same, it just resumes a moment later), with an impact frame drawn over the held instant.
const HITSTOP_IMPACT = 4.5;
function hitstop(steps, e, power, crash) {
  if (steps <= ride.hold) return;
  ride.hold = steps;
  ride.impact = { x: e.x, y: e.y, n: steps, k: 1, power, crash, seed: e.id };
}
// Phones feel the thump the shake and the sound sell elsewhere; never before a gesture, when muted or under reduced motion.
const coarse = matchMedia('(pointer: coarse)');
function buzz(pattern) { if (coarse.matches && !calm.matches && !audio.muted && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(pattern); }
// Screen readers hear the moments the stamps and the HUD show.
const SAY = { loop: e => `Loop ${e.n}!`, gap: e => `Gap cleared, ${e.n} so far.`, crash: () => 'Crash!', flag: () => 'Flag reached!' };
// mag: screen px; ax: how much of it is sideways (landings thump mostly vertically)
function kick(mag, dur, ax) { if (mag > shake.mag * Math.max(0, shake.t / shake.dur)) Object.assign(shake, { mag, dur, t: dur, ax }); }
function shakeOffset() {
  if (shake.t <= 0 || calm.matches) return [0, 0];
  const k = shake.t / shake.dur, m = shake.mag * k * k;
  return [Math.sin(realTime * 67 + 1.7) * m * shake.ax, Math.sin(realTime * 83) * m];
}
function popHud(id) { const el = $(id).parentElement; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }

// The ending gets a beat on screen (tumble, splats, confetti) before the card covers it. Fixed steps at 60 Hz;
// pausing holds it, K / Result skips it, R and Esc never wait for it.
const BEAT = { crash: 80, flag: 90, timeup: 90, stall: 60, offpage: 60, invalid: 1 };
function onRideOver() {
  const r = ride; r.beat = BEAT[r.state.end?.reason] || 60;
  audio.ride(null);
  if (r.state.end?.reason === 'crash') {
    const p = r.state.rider.pts;
    r.debris = p.map(q => ({ x: q[0], y: q[1], px: q[0], py: q[1], vx: (q[0] - q[2]) * 0.9, vy: (q[1] - q[3]) * 0.9 - 3.5 }));
  }
  lastRide = L.summarize(r.state);
  // bests and stamps are kept the moment the ride ends (the beat can be paused or cut short); the card shows
  // this ride against the values from before it
  const best = readBest() || {}, stamps = readStamps();
  r.before = { best, stamps };
  if (lastRide.end?.reason === 'invalid') return;
  const s = lastRide.stats;
  store.set('best', { time: Math.max(best.time || 0, s.time), distance: Math.max(best.distance || 0, s.distance), loops: Math.max(best.loops || 0, s.loops) });
  const passed = evaluate(lastRide).filter(c => c.pass).map(c => c.id);
  store.set('stamps', [...new Set([...stamps, ...passed])]);
  recordTrack(r.track, lastRide, passed.length);
}
function skipToEnd() {
  if (!ride) return;
  seekTo(12000);
  showCard();
}
// Replay scrub: advance the ride silently to ride tick `t` (deterministic, so this is the same ride).
// The camera lands exactly on Pip, so a seek + pause frames the same picture every time.
function seekTo(t) {
  quiet = true; ride.takeoff = null; ride.hold = 0; ride.impact = null;
  try { let guard = 0; while (ride.state.phase === 'playing' && ride.state.rideTick < t && guard++ < 12000) stepRide(); }
  finally { quiet = false; }
  const c = centre(ride.state); rideCam.x = c[0]; rideCam.y = c[1]; rideCam.zoom = rideCam.followZoom;
  follow.vx = follow.vy = 0; camSettle();
}
function showCard() {
  if (!ride || ride.state.phase === 'playing') return;
  ride.beat = 0;
  const summary = lastRide || L.summarize(ride.state);
  fillCard(summary, ride.before.best, new Set(ride.before.stamps));
  setMode('card'); stage.classList.remove('paused', 'slow');
  $('card-fallback').hidden = true;
  showModal('card', () => { if (mode === 'card') toEdit(); });
  audio.sfx('card');
}
function toEdit() {
  closeModal(); audio.ride(null);
  keepGhost(); releasePointer(false);
  setMode('edit'); stage.classList.remove('paused', 'slow', 'overview');
  refreshStatus();
}
function togglePause() { if (!ride || mode !== 'ride') return; ride.paused = !ride.paused; if (!ride.paused) ride.manual = false; audio.sfx('click'); syncRideButtons(); }
function toggleSlow() { if (!ride || mode !== 'ride') return; ride.slow = !ride.slow; audio.sfx('click'); syncRideButtons(); }
function toggleView() { if (!ride || mode !== 'ride') return; ride.overview = !ride.overview; audio.sfx('click'); syncRideButtons(); }
function toggleGhost() { if (!ride) return; ride.ghostOn = !ride.ghostOn; audio.sfx('click'); syncRideButtons(); }
function syncRideButtons() {
  if (!ride) return;
  stage.classList.toggle('paused', ride.paused); stage.classList.toggle('slow', ride.slow); stage.classList.toggle('overview', ride.overview);
  $('pause').setAttribute('aria-pressed', ride.paused); $('pause').innerHTML = ride.paused ? '<svg class="ico"><use href="#i-play"/></svg>Play' : '<svg class="ico"><use href="#i-pause"/></svg>Pause';
  $('slow').setAttribute('aria-pressed', ride.slow); $('ghost').setAttribute('aria-pressed', ride.ghostOn); $('view').setAttribute('aria-pressed', ride.overview);
}

// ---------- status line ----------
const TOOL_HINT = { pencil: 'Drag to draw freehand', line: 'Drag a straight line, Shift snaps the angle', eraser: 'Drag over lines to rub them out', start: 'Click or drag to place the start', flag: 'Click to plant the flag, drag it to move, click it to remove', pan: 'Drag to move the page, pinch or wheel to zoom' };
const TOOL_HINT_TOUCH = { line: 'Drag a straight line', start: 'Tap or drag to place the start', flag: 'Tap to plant the flag, drag it to move, tap it to remove', pan: 'Drag to move the page, pinch to zoom' };
const toolHint = t => (touchUi.matches && TOOL_HINT_TOUCH[t]) || TOOL_HINT[t];
const rideHint = () => touchUi.matches ? 'Tap Ride to ride.' : 'Press Enter to ride.';
const TYPE_NAME = ['Ink', 'Speed', 'Pencil'];
const TYPE_HINT = ['', ': pushes Pip up to 2400 speed, but land too hard and he crashes', ': scenery, Pip slides through it'];
function refreshStatus() {
  const t = editor.track, n = t.segs.length;
  $('status').innerHTML = `<span class="${n > MAX_LINES * 0.95 ? 'warn' : ''}">${n} / ${MAX_LINES} lines</span> · ${TYPE_NAME[editor.type]}${TYPE_HINT[editor.type]} · ${toolHint(editor.tool)}${t.flag ? '' : ' · no flag yet'}`;
  for (const b of document.querySelectorAll('button[data-tool]')) { const on = b.dataset.tool === editor.tool; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const b of document.querySelectorAll('button[data-type]')) { const on = +b.dataset.type === editor.type; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  $('undo').disabled = !editor.canUndo(); $('redo').disabled = !editor.canRedo();
  stage.dataset.tool = editor.tool;
}

// ---------- pointer input ----------
let pointer = null;          // the one pointer that draws or pans: { id, pan, lx, ly, cam, wx, wy }
const TOUCH_REACH = 1.6;     // a fingertip hides its target: the eraser and the endpoint magnet reach this much further
const touches = new Map();   // fingers on the canvas: id -> [lx, ly]
let pinch = null;            // two-finger zoom + pan: { d, mx, my }
let spaceHeld = false, shiftHeld = false;
function logical(e) { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; }
const capture = id => { try { canvas.setPointerCapture(id); } catch {} };
const coalesced = e => { const l = e.getCoalescedEvents?.(); return l && l.length ? l : [e]; };
const activeCam = () => mode === 'ride' ? rideCam : editCam;
function beginPan(id, lx, ly) {
  pointer = { id, pan: true, lx, ly, cam: activeCam() };
  stage.classList.add('panning');
  if (mode === 'ride' && ride) { ride.overview = false; ride.manual = true; syncRideButtons(); }
}
// Drop whatever gesture is in progress (focus loss, mode change): a stroke is kept (commit) or taken back.
function releasePointer(commit) {
  if (pointer && !pointer.pan && editor.busy) {
    if (!commit) editor.cancel();
    else if (editor.up(pointer.wx, pointer.wy, editCam.zoom, shiftHeld) === 'draw') audio.sfx('draw');
  }
  pointer = null; pinch = null; touches.clear();
  if (!spaceHeld) stage.classList.remove('panning');
}
function pinchSpan() {
  const [a, b] = touches.values();
  return { d: Math.max(1, Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
}
function movePinch() {
  const n = pinchSpan(), cam = activeCam(), f = n.d / pinch.d, riding = mode === 'ride';
  if (riding) { rideCam.followZoom = Math.max(0.15, Math.min(3, rideCam.followZoom * f)); if (ride) { ride.overview = false; ride.manual = true; } }
  zoomAt(cam, n.mx, n.my, f, riding ? 0.15 : 0.04, riding ? 3 : 4);
  cam.x -= (n.mx - pinch.mx) / cam.zoom; cam.y -= (n.my - pinch.my) / cam.zoom;
  if (riding) camSettle();
  pinch = n;
}
// True when the finger belonged to a pinch; the finger left behind then pans and never draws.
function endTouch(e) {
  if (!touches.delete(e.pointerId) || !pinch) return false;
  if (touches.size >= 2) { pinch = pinchSpan(); return true; }
  pinch = null;
  if (touches.size === 1) { const [[id, [lx, ly]]] = touches; beginPan(id, lx, ly); }
  return true;
}
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  audio.unlock();
  if (mode !== 'edit' && mode !== 'ride') return;
  const [lx, ly] = logical(e);
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, [lx, ly]); capture(e.pointerId);
    if (touches.size >= 2) {
      // a second finger turns the gesture into pinch-zoom and pan, and takes back anything the first finger began
      if (!pinch) { if (pointer && !pointer.pan) editor.cancel(); pointer = null; editor.leave(); pinch = pinchSpan(); }
      e.preventDefault(); return;
    }
  } else capture(e.pointerId);
  if (pointer) return;
  if (mode === 'ride' || e.button === 1 || e.button === 2 || spaceHeld || editor.tool === 'pan') { beginPan(e.pointerId, lx, ly); e.preventDefault(); return; }
  const [wx, wy] = toWorld(editCam, lx, ly);
  pointer = { id: e.pointerId, pan: false, lx, ly, cam: editCam, wx, wy };
  editor.setReach(e.pointerType === 'touch' ? TOUCH_REACH : 1);
  const did = editor.down(wx, wy, editCam.zoom);
  if (did === 'start' || did === 'flag') audio.sfx('tool');
  else if (did === 'blocked') { audio.sfx('error'); toast('Keep the flag at least 100 units away from the start.', true); }
  else if (did === 'erase') audio.sfx('erase');
  e.preventDefault();
});
canvas.addEventListener('pointermove', e => {
  const [lx, ly] = logical(e);
  if (touches.has(e.pointerId)) { touches.set(e.pointerId, [lx, ly]); if (pinch) { movePinch(); return; } }
  if (pointer && e.pointerId === pointer.id) {
    if (pointer.pan) {
      pointer.cam.x -= (lx - pointer.lx) / pointer.cam.zoom; pointer.cam.y -= (ly - pointer.ly) / pointer.cam.zoom;
      pointer.lx = lx; pointer.ly = ly;
      if (pointer.cam === rideCam) camSettle();
      return;
    }
    let did = null;
    for (const c of coalesced(e)) {
      const [x, y] = logical(c);
      [pointer.wx, pointer.wy] = toWorld(editCam, x, y);
      did = editor.move(pointer.wx, pointer.wy, editCam.zoom) || did;
    }
    if (did === 'draw') audio.sfx('draw'); else if (did === 'erase') audio.sfx('erase');
  } else if (mode === 'edit' && e.pointerType !== 'touch') { const [wx, wy] = toWorld(editCam, lx, ly); editor.setReach(1); editor.hover(wx, wy, editCam.zoom); }
});
function endPointer(e) {
  if (endTouch(e)) return;
  if (!pointer || e.pointerId !== pointer.id) return;
  if (!pointer.pan && mode === 'edit') {
    const [lx, ly] = logical(e), [wx, wy] = toWorld(editCam, lx, ly);
    const did = editor.up(wx, wy, editCam.zoom, shiftHeld || e.shiftKey);
    if (did === 'draw') audio.sfx('draw'); else if (did === 'unflag') audio.sfx('erase');
  }
  pointer = null;
  if (!spaceHeld) stage.classList.remove('panning');
  if (e.pointerType === 'touch') editor.leave();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', e => { if (!endTouch(e) && pointer && e.pointerId === pointer.id) releasePointer(false); });
canvas.addEventListener('lostpointercapture', e => { if (pointer && e.pointerId === pointer.id && !touches.has(e.pointerId)) releasePointer(true); });
canvas.addEventListener('pointerleave', () => { if (!pointer) editor.leave(); });
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (mode !== 'edit' && mode !== 'ride') return;
  const [lx, ly] = logical(e), d = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? H : 1);
  const f = Math.exp(-Math.sign(d) * Math.min(Math.abs(d), 120) / 400);
  if (mode === 'edit') { zoomAt(editCam, lx, ly, f); return; }
  rideCam.followZoom = Math.max(0.15, Math.min(3, rideCam.followZoom * f));
  if (!ride) return;
  ride.overview = false; syncRideButtons();
  // a paused ride holds its camera, so zooming it is a manual zoom about the cursor; a following camera eases to the new zoom
  if (ride.paused) { ride.manual = true; zoomAt(rideCam, lx, ly, f, 0.15, 3); camSettle(); }
}, { passive: false });

// ---------- keyboard ----------
const TOOL_KEYS = { KeyP: 'pencil', KeyL: 'line', KeyE: 'eraser', KeyS: 'start', KeyF: 'flag', KeyH: 'pan' };
addEventListener('keydown', e => {
  if (e.target.closest?.('input,textarea')) {
    if (e.key === 'Escape') closeModal();
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'paste-text') { e.preventDefault(); loadPasted(true); }
    return;
  }
  // Enter and Space press the focused control and nothing else; the shortcuts below get them from the page
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('button,[role=button]')) return;
  shiftHeld = e.shiftKey;
  if (modalOpen()) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    else if (modalOpen() === 'card' && (e.code === 'Enter' || e.code === 'KeyR')) { e.preventDefault(); audio.sfx('click'); startRide(); }
    else if (modalOpen() === 'card' && e.code === 'KeyE') { e.preventDefault(); toEdit(); }
    return;
  }
  if (mode === 'title') { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); play(); } return; }
  if (mode === 'edit') {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ') { e.preventDefault(); (e.shiftKey ? editor.redo() : editor.undo()) && audio.sfx('tool'); return; }
    if (mod && e.code === 'KeyY') { e.preventDefault(); editor.redo() && audio.sfx('tool'); return; }
    if (mod) return;
    if (e.code === 'Space') { e.preventDefault(); spaceHeld = true; stage.classList.add('panning'); return; }
    if (e.repeat && !e.code.startsWith('Arrow')) return;
    if (e.code === 'Enter') { e.preventDefault(); startRide(); return; }
    if (TOOL_KEYS[e.code]) { pickTool(TOOL_KEYS[e.code]); return; }
    if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') { pickType(+e.code.slice(5) - 1); return; }
    if (e.code === 'KeyV') { fitCamera(); audio.sfx('click'); return; }
    const pan = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.code];
    if (pan) { e.preventDefault(); editCam.x += pan[0] * 80 / editCam.zoom; editCam.y += pan[1] * 80 / editCam.zoom; return; }
    if (e.code === 'Escape') { editor.cancel(); return; }
  } else if (mode === 'ride') {
    if (e.repeat) return;
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    else if (e.code === 'KeyM') toggleSlow();
    else if (e.code === 'KeyG') toggleGhost();
    else if (e.code === 'KeyV') toggleView();
    else if (e.code === 'KeyK') skipToEnd();
    else if (e.code === 'KeyH') stage.classList.toggle('clean');
    else if (e.code === 'KeyR') startRide(ride.text);
    else if (e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); toEdit(); }
  }
});
addEventListener('keyup', e => { shiftHeld = e.shiftKey; if (e.code === 'Space') { spaceHeld = false; if (!pointer?.pan) stage.classList.remove('panning'); } });
addEventListener('blur', () => { spaceHeld = false; shiftHeld = false; releasePointer(true); if (mode === 'ride' && ride && !ride.paused) togglePause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (mode === 'ride' && ride && !ride.paused) togglePause(); if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; saveDraft(); } } });
addEventListener('pagehide', () => { if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; saveDraft(); } });

function pickTool(t) { editor.setTool(t); audio.sfx('tool'); refreshStatus(); }
function pickType(i) { editor.setType(i); if (editor.tool !== 'pencil' && editor.tool !== 'line') editor.setTool('pencil'); audio.sfx('tool'); refreshStatus(); }

// ---------- buttons ----------
const on = (id, fn) => $(id).addEventListener('click', e => { audio.unlock(); fn(e); e.currentTarget.blur(); });
for (const b of document.querySelectorAll('button[data-tool]')) b.addEventListener('click', () => { audio.unlock(); pickTool(b.dataset.tool); b.blur(); });
for (const b of document.querySelectorAll('button[data-type]')) b.addEventListener('click', () => { audio.unlock(); pickType(+b.dataset.type); b.blur(); });
on('undo', () => editor.undo() && audio.sfx('tool'));
on('redo', () => editor.redo() && audio.sfx('tool'));
on('fit', () => { fitCamera(); audio.sfx('click'); });
on('clear', () => { if (editor.track.segs.length) { audio.sfx('card'); showModal('clear-ask'); } });
on('clear-ok', () => { closeModal(); editor.clear(); audio.sfx('erase'); toast(touchUi.matches ? 'Page cleared. Undo brings it back.' : 'Page cleared. Ctrl+Z to undo.'); });
on('ride', () => startRide());
on('stop', () => toEdit());
on('pause', togglePause);
on('slow', toggleSlow);
on('ghost', toggleGhost);
on('view', toggleView);
on('skip', skipToEnd);
on('restart', () => { audio.sfx('click'); startRide(ride?.text); });
on('card-edit', () => toEdit());
on('card-save', () => openSave());
on('card-brief', () => openBrief());
on('card-feedback', () => ride && copyOut(feedback(ride.text, ride.from), 'card-fallback', 'Feedback copied. Paste it into your agent\'s chat for its next try.'));
on('brief-btn', () => openBrief());
on('gallery-btn', () => openGallery());
on('title-gallery', () => { play(); openGallery(); });
on('howto-btn', () => { audio.sfx('card'); showModal('howto'); });
on('paste-btn', () => openPaste());
on('paste-open', () => $('file-input').click());
on('gal-import', () => $('file-input').click());
on('gal-paste', () => openPaste());
on('export-btn', () => { const name = share.fileName(editor.track); audio.sfx('copy'); if (share.downloadText(name, trackText())) toast(`Saved ${name}`); });
on('share-btn', async () => copyLink(trackText()));
on('mute', () => setMuted(!audio.muted));
on('start', () => play());

// One yes/no dialog. onResult(ok) runs inside closeModal's callback, once the dialog has closed, so ok=false can
// reopen the caller's list or form and ok=true can act straight away without closing a second time.
let confirmResultCb = null, confirmYes = false;
function askConfirm({ title, text, okLabel, onResult }) {
  $('confirm-h').textContent = title;
  $('confirm-msg').textContent = text;
  $('confirm-ok').textContent = okLabel;
  confirmResultCb = onResult; confirmYes = false;
  showModal('confirm', () => {
    const cb = confirmResultCb, ok = confirmYes;
    confirmResultCb = null; confirmYes = false;
    cb?.(ok);
  });
  $('confirm').querySelector('[data-close]').focus();
}
on('confirm-ok', () => { confirmYes = true; closeModal(); });

// Ask before a user-initiated load replaces a drawing the player has edited (undoable edits) and that differs from
// what is coming in. Boot, agent calls and internal reloads go through loadText directly and never prompt.
function guardUnsaved(text, action, reopen, parsed) {
  const res = parsed || L.parseTrack(text);
  if (!res.ok || !editor.canUndo() || L.serializeTrack(res.track) === trackText()) { action(); return; }
  askConfirm({
    title: 'Replace your drawing?',
    text: 'Loading this track replaces the drawing on the page. Your drawing and its Undo steps cannot be brought back.',
    okLabel: 'Load track',
    onResult(ok) { if (ok) action(); else reopen?.(); },
  });
}

function setMuted(m) {
  audio.setMuted(m); store.set('muted', m);
  $('mute').classList.toggle('off', m); $('mute').setAttribute('aria-label', m ? 'Sound off' : 'Sound on');
  if (!m) audio.music(true);
}

// Every way into the editor: from the title, or out of a ride, a card or a dialog through the same teardown.
function showEditor() { if (mode === 'title') play(); else if (mode !== 'loading') toEdit(); }
async function importFile(f) {
  const fromModal = modalOpen();
  try {
    const raw = await share.readTextFile(f), res = L.parseTrack(raw);
    if (!res.ok) { toast(`Could not load the track file: ${res.errors.slice(0, 2).map(e => `line ${e.line}: ${e.msg}`).join('; ')}`, true, 4200); audio.sfx('error'); return; }
    guardUnsaved(raw, () => {
      loadText(raw);
      showEditor(); toast(`Loaded “${editor.track.name}” by ${editor.track.author || 'unknown'}`); audio.sfx('card');
    }, () => { if (fromModal === 'gallery') openGallery(); else if (fromModal === 'paste') openPaste(); }, res);
  } catch (err) { toast(err.message, true); audio.sfx('error'); }
}
// A file opened from the paste dialog (or dropped on it) goes into its text box and gets the same checks as a paste.
async function pasteFile(f) {
  try { $('paste-text').value = await share.readTextFile(f); scanPaste(); $('paste-text').focus(); }
  catch (err) { toast(err.message, true); audio.sfx('error'); }
}
const takeFile = f => (modalOpen() === 'paste' ? pasteFile : importFile)(f);
$('file-input').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) takeFile(f); });
// a track file dropped anywhere on the page loads like Import
addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
addEventListener('drop', e => { const f = e.dataTransfer?.files[0]; if (!f) return; e.preventDefault(); if (mode !== 'loading') takeFile(f); });

// ---------- paste: a track, or an agent's whole reply with the track somewhere in it ----------
const EXTRACT_CAP = 262144; // never scan more than 256 KB for a track in a pasted reply or file
let pasted = { raw: null }, lintTimer = 0;
function clearPasteLint() { clearTimeout(lintTimer); lintTimer = 0; pasted = { raw: null }; }
function showPaste() { showModal('paste', clearPasteLint); }
function scanPaste() {
  const rawAll = $('paste-text').value;
  if (rawAll === pasted.raw) return;
  clearTimeout(lintTimer); lintTimer = 0;
  const capped = rawAll.length > EXTRACT_CAP, raw = capped ? rawAll.slice(0, EXTRACT_CAP) : rawAll;
  const text = D.extractTrack(raw), res = text ? L.parseTrack(text) : null, p = pasted = { raw: rawAll, text, res, lint: null, capped };
  $('paste-ride').disabled = $('paste-ok').disabled = !res?.ok;
  $('paste-feedback').hidden = !res || res.ok;
  $('paste-fallback').hidden = true;
  fillPaste(p); if (slid) layout();   // the dialog grew or shrank around its box
  // static lint only (no physics simulation); cancelled when the dialog closes or the text changes
  if (res && modalOpen() === 'paste') lintTimer = setTimeout(() => {
    lintTimer = 0;
    if (pasted !== p || modalOpen() !== 'paste') return;
    p.lint = D.lint(text).lint; fillPaste(p); if (slid) layout();
  }, 250);
}
function openPaste() { showPaste(); pasted.raw = null; scanPaste(); $('paste-text').focus(); }
function loadPasted(andRide) {
  clearTimeout(lintTimer); lintTimer = 0;
  const rawAll = $('paste-text').value, text = pasted.text && pasted.raw === rawAll ? pasted.text : D.extractTrack(rawAll.slice(0, EXTRACT_CAP));
  const res = text ? L.parseTrack(text) : null;
  if (!res?.ok) { audio.sfx('error'); return; }
  guardUnsaved(text, () => {
    loadText(text, { agent: true });
    if (andRide) { startRide(); return; }
    showEditor();
    toast(`Loaded “${editor.track.name}” (${editor.track.segs.length} lines). ${rideHint()}`); audio.sfx('card');
  }, openPaste, res);
}
$('paste-text').addEventListener('input', scanPaste);
on('paste-ride', () => loadPasted(true));
on('paste-ok', () => loadPasted(false));
on('paste-feedback', () => copyOut(feedback(pasted.text), 'paste-fallback', 'Feedback copied. Paste it into your agent\'s chat.'));

// What goes back to the agent: the --explain text for exactly the text that was ridden, and what to do with it.
// When that is not the agent's own text, the ridden copy goes along, since the line numbers refer to it.
const CHANGED = {
  edited: 'The player changed your track before this ride, so the line numbers above refer to this copy of the track as ridden:',
  player: 'The player drew or loaded this track instead of taking it from your reply, so the line numbers above refer to this copy of the track as ridden:',
};
const feedback = (text, from = 'agent') => D.explain(D.report(text))
  + (CHANGED[from] ? `\n\n${CHANGED[from]}\n\`\`\`\n${text.trimEnd()}\n\`\`\`` : '')
  + '\n\nFix the track using this feedback and reply with the corrected full track in one code block.';
// Copy for pasting elsewhere; when the clipboard is blocked, the text waits selected in a read-only box instead.
async function copyOut(text, fallbackId, done) {
  const fb = $(fallbackId);
  if (await share.copyText(text)) { fb.hidden = true; toast(done, false, 4200); audio.sfx('copy'); return true; }
  fb.hidden = false; fb.value = text; fb.focus(); fb.select();
  toast(`Clipboard is blocked here: the text is selected below, ${touchUi.matches ? 'press and hold it to copy' : 'press Ctrl+C'}.`, true, 4200);
  return false;
}

async function copyLink(text) {
  const url = await share.trackLink(text);
  // most chat apps and mail clients cut links somewhere past 8 KB; the .txt always works
  const long = url.length > 8000 ? ` It is long (${Math.round(url.length / 1024)} KB); if it breaks, share the .txt file instead.` : '';
  if (await share.copyText(url)) { toast('Link copied. Anyone who opens it gets this track.' + long, false, long ? 4200 : undefined); audio.sfx('copy'); }
  else if (typeof share.host?.share === 'function') { share.host.share(url); toast('Clipboard is blocked here: pick an app to send the link to.' + long, true, 4200); }
  else { history.replaceState(null, '', url); toast('Clipboard is blocked here: the link is in the address bar, copy it from there.' + long, true, 4200); }
}

// ---------- save / gallery ----------
const onSaveClose = () => { if (mode === 'card') toEdit(); };
function showSave() { showModal('save', onSaveClose); }
function openSave() {
  const author = store.get('author', '');
  $('save-name').value = editor.track.name === 'Untitled' ? '' : editor.track.name;
  $('save-author').value = editor.track.author || (typeof author === 'string' ? author : '');
  showSave();
  $('save-name').focus();
}
const savedList = () => { const g = store.get('gallery', []); return Array.isArray(g) ? g.filter(t => isObj(t) && typeof t.key === 'string' && typeof t.name === 'string' && typeof t.author === 'string' && typeof t.text === 'string') : []; };
// Returns true only if the gallery really reached localStorage. Identical earlier entries with the same name and
// author are replaced; a different track with that name and author is only replaced after asking.
function commitGallerySave(name, author, text) {
  const saved = savedList().filter(t => !(t.name === name && t.author === author));
  saved.unshift({ key: 's' + Date.now().toString(36), name, author, text });
  if (!store.set('gallery', saved.slice(0, 60))) {
    toast('Could not save to the gallery: browser storage is full or blocked. Delete a saved track or use Save .txt.', true, 5200);
    audio.sfx('error');
    return false;
  }
  store.set('author', author);
  editor.setMeta(name, author);
  return true;
}
function savedOk(name, author) { toast(`Saved “${name}” by ${author} to the gallery.`); audio.sfx('copy'); }
on('save-ok', () => {
  const name = $('save-name').value.trim().slice(0, 60) || 'Untitled', author = $('save-author').value.trim().slice(0, 60) || 'anonymous';
  const text = L.serializeTrack({ ...editor.track, name, author }), clash = savedList().find(t => t.name === name && t.author === author);
  if (clash && clash.text !== text) {
    askConfirm({
      title: 'Replace saved track?',
      text: `Your gallery already has a different track named “${name}” by ${author}. Replace it with this one, or cancel and pick another name.`,
      okLabel: 'Replace',
      onResult(ok) {
        if (ok) { if (commitGallerySave(name, author, text)) { closeModal(); savedOk(name, author); } else { showSave(); $('save-ok').focus(); } }
        else { showSave(); $('save-name').focus(); $('save-name').select(); }
      },
    });
    return;
  }
  if (commitGallerySave(name, author, text)) { closeModal(); savedOk(name, author); }
});
$('save').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) $('save-ok').click(); });

let bundled = [];
function galleryEntries() {
  const out = [], recs = readTracks(), recOf = k => { const r = recs[k]; return isObj(r) ? { f: r.f ? 1 : 0, c: Number.isFinite(r.c) ? r.c : 0 } : undefined; };
  for (const t of savedList()) { const r = L.parseTrack(t.text); if (r.ok) out.push({ key: t.key, kind: 'saved', track: r.track, text: t.text, rec: recOf(trackKey(r.track)) }); }
  for (const t of bundled) { const r = L.parseTrack(t.text); if (r.ok) out.push({ key: t.id, kind: 'bundled', track: r.track, text: t.text, rec: recOf(trackKey(r.track)), start: /finish/.test(t.id) }); }
  return out;
}
function drawThumb(cv, track) { const c = cv.getContext('2d'); renderer.drawThumb(c, track, cv.width, cv.height); }
function focusGalleryCard(key, cls) {
  const cards = [...$('gallery-list').querySelectorAll('.gal')], c = cards.find(el => el.dataset.key === key) || cards[0];
  (c?.querySelector(`.${cls}`) || c?.querySelector('.load') || $('gallery')).focus({ preventScroll: true });
}
const galleryHandlers = {
  load(e) {
    guardUnsaved(e.text, () => {
      loadText(e.text); showEditor(); toast(`Loaded “${e.track.name}” by ${e.track.author || 'unknown'}. ${rideHint()}`); audio.sfx('tool');
    }, () => { openGallery(); focusGalleryCard(e.key, 'load'); });
  },
  txt(e) { share.downloadText(share.fileName(e.track), e.text); audio.sfx('copy'); },
  link(e) { copyLink(e.text); },
  // confirm first; on confirm, focus stays where the card was (next card, previous one, or the dialog)
  del(e) {
    const at = [...$('gallery-list').querySelectorAll('.gal')].findIndex(c => c.dataset.key === e.key);
    askConfirm({
      title: 'Delete saved track?',
      text: `Delete “${e.track.name}” by ${e.track.author || 'unknown'} from your gallery? This cannot be undone.`,
      okLabel: 'Delete',
      onResult(ok) {
        if (!ok) { openGallery(); focusGalleryCard(e.key, 'del'); return; }
        if (!store.set('gallery', savedList().filter(t => t.key !== e.key))) {
          toast('Could not delete from the gallery: browser storage is full or blocked.', true);
          openGallery(); focusGalleryCard(e.key, 'del'); return;
        }
        openGallery(); audio.sfx('erase');
        const cards = $('gallery-list').querySelectorAll('.gal'), c = cards[at] || cards[at - 1];
        (c?.querySelector('.del') || c?.querySelector('.load') || $('gallery')).focus({ preventScroll: true });
      },
    });
  },
};
function openGallery() {
  audio.sfx('card');
  fillGallery(galleryEntries(), drawThumb, galleryHandlers);
  showModal('gallery');
}

// ---------- brief your agent ----------
const brief = id => agentBrief(id, { author: 'your-model-name' });
const setBriefPick = fillBriefList(async id => {
  const card = CHALLENGES.find(c => c.id === id);
  $('brief-next').hidden = false; $('brief-paste').className = 'big';
  if (await copyOut(brief(id), 'brief-fallback', `Copied! The brief for “${card.title}” is on your clipboard. Paste it into your agent's chat.`)) $('brief-paste').focus();
});
function openBrief() {
  $('brief-fallback').hidden = $('brief-next').hidden = true; $('brief-paste').className = 'pill';
  setBriefPick(null);
  audio.sfx('card'); showModal('brief', () => { if (mode === 'card') toEdit(); });
  $('brief-list').querySelector('li')?.focus({ preventScroll: true });
}
on('brief-paste', () => openPaste());

// ---------- title / play ----------
// The quiet "Android app" link on the title goes to the app's download page (app/ on the site). Hidden inside the app
// and inside the OpenGame workspace (served under /api/games/, framed, or from an opaque origin).
const inWorkspace = (() => { try { return location.origin === 'null' || /\/api\/games\//.test(location.pathname) || window.top !== window; } catch { return true; } })();
$('app-link').hidden = !!share.host || inWorkspace;

function play() {
  if (mode !== 'title') return;
  audio.unlock(); audio.sfx('click'); if (!audio.muted) audio.music(true);
  $('title').hidden = true; closeModal();
  setMode('edit'); refreshStatus();
}

// ---------- main loop: fixed 60 Hz step, drawn at the display's own rate ----------
let acc = 0, last = -1, fps = 60, fpsN = 0, fpsT = performance.now(), realTime = 0, steps60 = 0;
const rideRate = () => ride.paused ? 0 : ride.slow ? SLOW_MO : 1;
function frame(now) {
  // devicePixelRatio can change without a resize event (zoom, moving screens, headless capture)
  if (Math.min(devicePixelRatio || 1, 2) !== dpr || Math.min(innerWidth / W, innerHeight / H) !== fit) layout();
  // a gap longer than a hitch (hidden tab, sleep, debugger) resumes where it stopped instead of fast-forwarding
  const gap = last < 0 ? STEP : now - last; last = now;
  const dt = gap > 100 ? STEP : Math.max(0, gap);
  if (gap <= 100) governor(now, gap);
  realTime += dt / 1000;
  fpsN++; if (now - fpsT >= 500) { fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; }
  acc += dt;
  let steps = 0;
  while (acc >= STEP && steps < 6) { acc -= STEP; steps++; fixed(); }
  if (acc >= STEP) acc %= STEP;   // a device too slow for 60 steps a second runs slow rather than spiralling
  renderer.update(dt / 1000 * (mode === 'ride' && ride ? (ride.hold ? 0 : rideRate()) : 1));
  draw(acc / STEP);
  requestAnimationFrame(frame);
}
function fixed() {
  steps60++;
  if (shake.t > 0) shake.t -= 1 / 60;
  if (mode !== 'ride' || !ride) return;
  const r = ride, rate = rideRate();
  camSettle();
  // hit-stop: the ride, the debris, the beat and the camera hold (the shake runs on) for a few steps
  if (r.hold > 0) {
    if (rate) { r.hold--; r.impact.k = r.hold / r.impact.n; if (!r.hold) r.impact = null; }
    return;
  }
  if (r.state.phase === 'playing') { r.acc += rate; while (r.acc >= 1 && !r.hold) { r.acc -= 1; stepRide(); } }
  if (r.hold) return;   // a hit this step: hold the exact pose it happened in
  if (r.debris) for (const d of r.debris) {
    d.px = d.x; d.py = d.y;
    if (!rate) continue;
    d.vy += 0.3 * rate; d.vx *= 1 - 0.01 * rate;
    // substeps so a fast piece cannot pass through a line between two steps
    const n = Math.min(8, Math.ceil(Math.hypot(d.vx, d.vy) * rate / 3) || 1);
    for (let i = 0; i < n; i++) { d.x += d.vx * rate / n; d.y += d.vy * rate / n; settle(d, r.track.segs); }
  }
  if (r.beat > 0 && rate && (r.beat -= Math.max(rate, 0.5)) <= 0) { showCard(); return; }
  if (r.overview || !r.paused) followCamera(rate);
  const p = r.state.rider.pts;
  audio.ride(r.state.phase === 'playing' && rate ? Math.sqrt((p[0][0] - p[0][2]) ** 2 + (p[0][1] - p[0][3]) ** 2) * rate : null);
}
// Crash debris is the client's own scenery (the ride is over): its pieces bounce off solid lines and come to rest
// on them instead of falling through the page.
function settle(d, segs) {
  const R = 5;
  for (const s of segs) {
    if (s[4] === 2 || d.x < Math.min(s[0], s[2]) - R || d.x > Math.max(s[0], s[2]) + R || d.y < Math.min(s[1], s[3]) - R || d.y > Math.max(s[1], s[3]) + R) continue;
    const ex = s[2] - s[0], ey = s[3] - s[1], l2 = ex * ex + ey * ey;
    const t = l2 ? Math.max(0, Math.min(1, ((d.x - s[0]) * ex + (d.y - s[1]) * ey) / l2)) : 0;
    const qx = s[0] + ex * t, qy = s[1] + ey * t;
    let nx = d.x - qx, ny = d.y - qy;
    const dist = Math.hypot(nx, ny);
    if (dist >= R || dist < 1e-6) continue;
    nx /= dist; ny /= dist;
    d.x = qx + nx * R; d.y = qy + ny * R;
    const vn = d.vx * nx + d.vy * ny;
    if (vn < 0) { d.vx = (d.vx - 1.35 * vn * nx) * 0.88; d.vy = (d.vy - 1.35 * vn * ny) * 0.88; }
  }
}
function followCamera(rate) {
  const r = ride, t = r.trail, n = t.length, live = r.state.phase === 'playing' && rate > 0;
  let c = centre(r.state);
  // a crash keeps the splat in view and leans a little after the tumbling otter
  if (r.debris) {
    const k = r.debris.length, mx = 90 / rideCam.zoom, my = 70 / rideCam.zoom;
    const dx = r.debris.reduce((s, d) => s + d.x, 0) / k - c[0], dy = r.debris.reduce((s, d) => s + d.y, 0) / k - c[1];
    c = [c[0] + Math.max(-mx, Math.min(mx, dx)), c[1] + Math.max(-my, Math.min(my, dy))];
  }
  // tray-centre travel per ride tick, smoothed so bumps and loop joints do not jerk the view
  follow.vx += ((live && n >= 4 ? t[n - 2] - t[n - 4] : 0) - follow.vx) * 0.06;
  follow.vy += ((live && n >= 4 ? t[n - 1] - t[n - 3] : 0) - follow.vy) * 0.06;
  if (r.overview) {
    const v = fitView(r.track, c);
    rideCam.x += (v.x - rideCam.x) * 0.12; rideCam.y += (v.y - rideCam.y) * 0.12; rideCam.zoom += (v.zoom - rideCam.zoom) * 0.1;
    return;
  }
  const z = rideCam.zoom, sp = Math.sqrt(follow.vx ** 2 + follow.vy ** 2), lx = 0.4 * W / 2 / z, ly = 0.3 * H / 2 / z;
  // look ahead along the travel, at most 40% / 30% of the half view
  const tx = c[0] + Math.max(-lx, Math.min(lx, follow.vx * 20)), ty = c[1] + Math.max(-ly, Math.min(ly, follow.vy * 12));
  // pull back with speed so a fast ride shows what is coming; lean in a touch on a flag finish
  const tz = rideCam.followZoom / (calm.matches ? 1 : 1 + sp * 0.014) * (r.state.end?.reason === 'flag' ? 1.08 : 1);
  // travel with the rider (no lag at any speed), then ease out the remaining offset
  if (live) { rideCam.x += follow.vx * rate; rideCam.y += follow.vy * rate; }
  rideCam.x += (tx - rideCam.x) * 0.08; rideCam.y += (ty - rideCam.y) * 0.08;
  rideCam.zoom += (tz - rideCam.zoom) * (tz < rideCam.zoom ? 0.05 : 0.03);
  // and never let Pip slip out of a generous box around the centre
  const bx = (W / 2 - 150) / rideCam.zoom, by = (H / 2 - 110) / rideCam.zoom;
  rideCam.x = Math.max(c[0] - bx, Math.min(c[0] + bx, rideCam.x)); rideCam.y = Math.max(c[1] - by, Math.min(c[1] + by, rideCam.y));
}

// a: 0..1 between the last two recorded ride ticks (1 = the newest)
function riderPose(a, fa) {
  if (!ride) return null;
  if (ride.debris) return { pts: ride.debris.map(d => [d.px + (d.x - d.px) * fa, d.py + (d.y - d.py) * fa]), crashed: true };
  return { pts: recPose(ride.rec, ride.rec.length / 8 - 1, a), crashed: false };
}
function recPose(r, i, a) {
  const o1 = i * 8, o0 = Math.max(0, i - 1) * 8, out = [];
  for (let k = 0; k < 8; k += 2) out.push([r[o0 + k] + (r[o1 + k] - r[o0 + k]) * a, r[o0 + k + 1] + (r[o1 + k + 1] - r[o0 + k + 1]) * a]);
  return out;
}
function ghostView(a) {
  if (!ghost || (ride && !ride.ghostOn)) return null;
  const last = ghost.rec.length / 8 - 1, i = ride && mode !== 'edit' ? Math.min(ride.rec.length / 8 - 1, last) : last;
  return { trail: ghost.trail, pts: recPose(ghost.rec, i, i === last && ride && ride.rec.length / 8 - 1 > last ? 1 : a) };
}
function draw(fa) {
  g.setTransform(px, 0, 0, px, 0, 0);
  if (mode === 'loading' || mode === 'title') { renderer.drawTitle(realTime); return; }
  const inRide = mode === 'ride' || mode === 'card';
  const live = mode === 'ride' && ride;
  if (!live) fa = 1;
  // between fixed steps, draw the camera and Pip where they are part-way to the next step
  const a = live && ride.state.phase === 'playing' && !ride.paused && !ride.hold ? Math.min(1, ride.acc + fa * rideRate()) : 1;
  const cam = !inRide ? editCam : live ? { x: follow.px + (rideCam.x - follow.px) * fa, y: follow.py + (rideCam.y - follow.py) * fa, zoom: follow.pz + (rideCam.zoom - follow.pz) * fa } : rideCam;
  const [sx, sy] = inRide ? shakeOffset() : [0, 0];
  const track = inRide && ride ? ride.track : editor.track;
  let trail = null;
  if (inRide && ride) {
    trail = ride.trail.slice(-1200);
    const m = trail.length, t = ride.trail, n = t.length;
    if (a < 1 && m >= 4) { trail[m - 2] = t[n - 4] + (t[n - 2] - t[n - 4]) * a; trail[m - 1] = t[n - 3] + (t[n - 1] - t[n - 3]) * a; }
  }
  const scene = {
    frozen: !!(live && ride.hold), impact: live ? ride.impact : null, clean: inRide && stage.classList.contains('clean'),
    time: realTime, cam: { x: cam.x + sx / cam.zoom, y: cam.y + sy / cam.zoom, zoom: cam.zoom }, track,
    rider: inRide ? riderPose(a, fa) : { pts: restPose(track.start), crashed: false },
    trail,
    ghost: ghostView(a),
    tool: mode === 'edit' && !pointer?.pan ? editor.toolView(editCam.zoom) : null,
    preview: mode === 'edit' ? editor.preview(shiftHeld) : null,
    selection: null,
    hint: mode === 'edit' && !(pointer?.pan || spaceHeld || pinch || modalOpen()) ? editor.hint(shiftHeld) : null,
    mode: inRide ? (ride?.overview ? 'overview' : 'ride') : 'edit',
  };
  renderer.drawScene(scene);
  if (inRide && ride) updateHud();
}
function updateHud() {
  const st = ride.state, s = st.stats, p = st.rider.pts;
  const v = Math.sqrt((p[0][0] - p[0][2]) ** 2 + (p[0][1] - p[0][3]) ** 2) * 60;
  $('h-time').textContent = (st.rideTick / 60).toFixed(2);
  $('h-speed').textContent = Math.round(v);
  $('h-air').textContent = s.airtime.toFixed(2);
  $('h-loops').textContent = s.loops;
  $('h-gaps').textContent = s.gaps;
}

// ---------- test hook ----------
function phaseNow() {
  if (mode === 'loading') return 'loading';
  if (mode === 'ride' && ride?.state.phase === 'playing') return 'playing';
  if ((mode === 'ride' || mode === 'card') && ride) return ride.state.result || 'loss';
  return mode === 'edit' ? 'sandbox' : 'ready';
}
function selfTests() {
  const out = {};
  const check = (name, fn) => { try { const [pass, detail] = fn(); out[name] = { pass: !!pass, detail }; } catch (e) { out[name] = { pass: false, detail: String(e?.message || e) }; } };
  const ref = L.REFERENCE_TRACK;
  check('determinism', () => {
    const a = JSON.stringify(L.runTrack(ref)), b = JSON.stringify(L.runTrack(ref));
    // browser path: the same stepping the replay viewer uses
    const ctx = { tick: 0, now: 0 }; let s = L.setup(ctx, ['player-1']);
    s = L.applyAction(s, 'player-1', { type: 'load', text: ref }, ctx);
    let n = 0; while (s.phase === 'playing' && n++ < 10000) { ctx.tick++; s = L.applyAction(s, null, { type: 'tick' }, ctx); }
    const c = JSON.stringify(L.summarize(s));
    return [a === b && a === c, `runTrack twice + browser stepping identical: ${a === b && a === c} (${JSON.parse(a).end?.reason})`];
  });
  check('parserRejectsMalformed', () => {
    const bad = ['start 10 10\nwobble 1 2 3 4', 'start 10 10\nink 1 2 3', 'start 10 10\nink 1 2 3 x', 'start 10 10\nink 1 2 99999 4', 'start 10 10\nink 5 5 5 5', 'ink 1 2 300 4', 'start 10 10\nstart 20 20', 'start 10 10\nink 1.234 2 3 4'];
    const fails = bad.filter(t => { const r = L.parseTrack(t); return r.ok || !r.errors.length || !Number.isInteger(r.errors[0].line); });
    const good = L.parseTrack(ref).ok;
    return [!fails.length && good, `${bad.length - fails.length}/${bad.length} malformed rejected with line numbers; reference parses: ${good}`];
  });
  check('pencilIsScenery', () => {
    const base = L.runTrack(ref), extra = ref + '\n' + Array.from({ length: 12 }, (_, i) => `pencil ${200 + i * 40} 100 ${260 + i * 40} 2000`).join('\n');
    const withP = L.runTrack(extra), k = ['time', 'distance', 'topSpeed', 'airtime', 'loops', 'gaps'];
    const same = k.every(x => base.stats[x] === withP.stats[x]) && base.end.reason === withP.end.reason;
    return [same, `physics stats unchanged by 12 pencil lines: ${same}`];
  });
  check('everyRideEnds', () => {
    const idle = L.runTrack('start 160 300'), r = L.runTrack(ref);
    const ok = idle.end?.reason === 'offpage' && idle.rideTick < 2500 && !!r.end && r.rideTick <= (L.LIMITS?.maxRideTicks ?? 9000);
    return [ok, `empty page ends ${idle.end?.reason} at ${idle.rideTick}; reference ends ${r.end?.reason} at ${r.rideTick}`];
  });
  check('editorRoundTrip', () => {
    const text = trackText(), back = L.parseTrack(text);
    const same = back.ok && JSON.stringify(back.track.segs) === JSON.stringify(editor.track.segs) && JSON.stringify(back.track.start) === JSON.stringify(editor.track.start);
    const rideSame = JSON.stringify(L.runTrack(text)) === JSON.stringify(L.runTrack(L.serializeTrack(back.track)));
    return [same && rideSame, `${editor.track.segs.length} editor lines survive save/load and ride the same: ${same && rideSame}`];
  });
  return out;
}
window.__omGame = {
  getState() {
    const st = ride?.state, c = st ? centre(st) : editor.track.start;
    return {
      selfId: 'player-1', players: { 'player-1': { connected: true, x: c[0], z: c[1] } },
      phase: phaseNow(), result: (mode === 'ride' || mode === 'card') && st && st.phase !== 'playing' ? st.result : null,
      mode, tool: editor.tool, lineType: TYPE_NAME[editor.type], lines: editor.track.segs.length,
      paused: !!ride?.paused, slow: !!ride?.slow, overview: !!ride?.overview, ghost: !!ghost && (ride?.ghostOn ?? true),
      cardOpen: modalOpen() === 'card', summary: st ? L.summarize(st) : null,
    };
  },
  getStats: () => ({ fps, tick: steps60, rideTick: ride?.state.rideTick ?? 0, entities: (ride ? ride.track : editor.track).segs.length, drawCalls: 1, camera: mode === 'edit' ? { ...editCam } : { x: rideCam.x, y: rideCam.y, zoom: rideCam.zoom },
    frameMs: frameStats(), render: { scale: Math.round(px * 100) / 100, quality: res.q, auto: res.auto, megapixels: Math.round(canvas.width * canvas.height / 1e4) / 100 }, hitstop: ride?.hold ?? 0 }),
  sendAction(a) {
    if (!a || typeof a !== 'object') return false;
    if (mode === 'title' || mode === 'loading') play();
    switch (a.type) {
      case 'load': if (loadText(String(a.text || '')).ok) startRide(); break;
      case 'example': {
        const t = bundled.find(b => b.id === a.id);
        if (!t || !loadText(t.text).ok) return false;
        startRide();
        if (a.seek > 0) seekTo(a.seek | 0);
        if (a.zoom > 0) { rideCam.zoom = rideCam.followZoom = Math.max(0.15, Math.min(3, +a.zoom)); camSettle(); }
        if (a.pause && !ride.paused) togglePause();
        if (a.clean) stage.classList.add('clean');
        break;
      }
      case 'ride': startRide(); break;
      case 'pause': togglePause(); break;
      case 'slow': toggleSlow(); break;
      case 'ghost': toggleGhost(); break;
      case 'view': toggleView(); break;
      case 'stop': toEdit(); break;
      case 'skip': case 'card': skipToEnd(); break;
      case 'tool': pickTool(a.tool); break;
      case 'lineType': pickType(a.index | 0); break;
      case 'gallery': openGallery(); break;
      case 'brief': openBrief(); break;
      case 'close': closeModal(); break;
      default: return false;
    }
    return true;
  },
  runSelfTests: selfTests,
};

// For agents that drive a browser: the simulator, the diagnosis and the brief, as in cli/simulate.mjs and cli/mcp.mjs.
// All pure except load, which puts a track in the editor (no ride) and answers { ok, errors }.
window.inkslide = Object.freeze({
  simulate: text => L.runTrack(text),
  report: (text, opts) => D.report(text, opts),
  explain: text => D.explain(D.report(text)),
  load(text) {
    const res = loadText(String(text ?? ''), { agent: true });
    if (res.ok) { showEditor(); toast(`Loaded “${editor.track.name}” by ${editor.track.author || 'unknown'}. ${rideHint()}`); }
    return { ok: res.ok, errors: res.errors };
  },
  brief: challengeId => brief(challengeId),
});

// ---------- boot: short preloader, then title ----------
const HAS_TRACK_HASH = /[#&]track=[zp][A-Za-z0-9_-]+/;
const sharedToast = () => touchUi.matches ? 'Shared track loaded. Press Play, then Ride.' : 'Shared track loaded. Press Play, then Enter to ride.';
function sharedError(res, text) {
  const why = text == null ? 'the link is too large or damaged' : res.errors.slice(0, 2).map(e => `line ${e.line}: ${e.msg}`).join('; ');
  toast(`Shared track could not be loaded (${why}). Your drawing was not changed.`, true, 5200);
  audio.sfx('error');
}
let bootDone = false, bootHash = location.hash, hashToken = 0;
// A pasted track link into the address bar of an open tab is same-document navigation: only a hashchange tells us.
addEventListener('hashchange', async () => {
  if (!bootDone) return;
  const hash = location.hash;
  if (!HAS_TRACK_HASH.test(hash)) return;
  const token = ++hashToken;
  const text = await share.hashToTrack(hash);
  if (token !== hashToken || location.hash !== hash) return;
  const res = text != null ? L.parseTrack(text) : null;
  if (!res?.ok) { sharedError(res, text); return; }
  const fromModal = modalOpen();
  guardUnsaved(text, () => { loadText(text, { quiet: true }); showEditor(); toast(sharedToast()); audio.sfx('card'); },
    () => { if (fromModal === 'card') showCard(); else if (fromModal === 'gallery') openGallery(); else if (fromModal) showModal(fromModal); }, res);
});
(async () => {
  const bar = $('loader-bar');
  const stepTo = p => { bar.style.width = p + '%'; return new Promise(r => setTimeout(r, 70)); };
  try {
    await stepTo(25);
    try { bundled = (await import('./src/tracks.js')).TRACKS || []; } catch { bundled = []; }
    await stepTo(55);
    const shared = HAS_TRACK_HASH.test(bootHash) ? await share.hashToTrack(bootHash) : null;
    const sharedRes = shared != null ? L.parseTrack(shared) : null;
    const sharedLoaded = !!(sharedRes?.ok && loadText(shared, { quiet: true }).ok);
    const draft = store.get('draft', null);
    if (!sharedLoaded && !(typeof draft === 'string' && draft && loadText(draft, { quiet: true }).ok)) {
      const starter = bundled.find(t => /finish/.test(t.id))?.text || ref0();
      loadText(starter, { quiet: true });
    }
    await stepTo(85);
    setMuted(!!store.get('muted', false));
    const best = readBest(), stamps = readStamps();
    $('title-best').textContent = best?.time > 0 ? `Best ride ${best.time.toFixed(1)} s · ${stamps.length}/${CHALLENGES.length} challenge stamps` : '';
    await stepTo(100);
    $('loader').classList.add('done');
    setMode('title');
    $('start').disabled = false;
    if (sharedLoaded) toast(sharedToast());
    else if (HAS_TRACK_HASH.test(bootHash)) sharedError(sharedRes, shared);
    bootDone = true;
    if (location.hash !== bootHash) dispatchEvent(new HashChangeEvent('hashchange'));
    if (new URLSearchParams(location.search).has('autostart')) play();
  } catch (err) {
    console.error(err);
  } finally {
    $('loader').classList.add('done');
    if (mode === 'loading') setMode('title');
    $('start').disabled = false;
    bootDone = true;
  }
})();
const ref0 = () => L.REFERENCE_TRACK || 'inkslide 1\nname Blank Page\nstart 160 300';
requestAnimationFrame(frame);
