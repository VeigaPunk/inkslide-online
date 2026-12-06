// Inkslide — track parser, deterministic Verlet physics and ride stats.
// Shared by the browser client, cli/simulate.mjs and the OpenGame runtime VM.
// No module loading, no clock, no randomness: same text, same JSON summary everywhere.

export const meta = { minPlayers: 1, maxPlayers: 1, tickRate: 60, serverTick: true };

export const SHEET = { w: 12000, h: 6000 };

export const LIMITS = { maxLines: 2000, maxChars: 131072, maxRideTicks: 9000, maxSegLen: 3000 };

// All tuning lives here. Units are "sheet units" (= screen px at zoom 1); y grows down.
export const config = {
  gravity: 0.16,        // units / tick^2
  mass: [6, 6, 1, 1],   // heavy copper tray, light ink otter: the COM sits just above the tray
  drag: 0.9995,         // air drag multiplier per tick
  friction: 0.0012,     // tangential velocity multiplier removed per contact tick
  iterations: 8,        // stick relaxation passes per tick
  contactIterations: 8, // stick relaxation passes after contact, before the settling contact pass
  radius: 5,            // contact distance from a solid line
  boost: 0.55,          // speed-line push per contact tick, units / tick
  maxSpeed: 40,         // speed-line cap, units / tick
  bondBreak: 15,        // normal speed lost on a landing (units/tick) that crashes with "hard landing"
  flipTicks: 30,        // ticks the seat may stay below the tray line before "tray flipped"
  flagRadius: 26,
  pageMargin: 100,      // tray centre may leave the sheet by this much before "offpage"
  stallSpeed: 0.4,      // units / tick
  stallTicks: 60,
  maxRideTicks: LIMITS.maxRideTicks,
  gapAirTicks: 24,
  gapMinDx: 90,
};

// ---------- fixed rider geometry (rest pose, tray centre at the start point) ----------
const REST_TRAY = 24;
const REST_SEAT = Math.sqrt(12 * 12 + 10 * 10);   // tail/nose -> seat
const REST_SPINE = 20;                            // seat -> head
const REST_BRACE = Math.sqrt(12 * 12 + 30 * 30);  // nose -> head
const STICK_A = [0, 0, 1, 2, 1];
const STICK_B = [1, 2, 2, 3, 3];
const STICK_R = [REST_TRAY, REST_SEAT, REST_SEAT, REST_SPINE, REST_BRACE];

// ---------- small helpers ----------
const NUM_RE = /^-?\d+(\.\d{1,2})?$/;
const MIN_FLAG_DIST = 100;
const MAX_ERRORS = 20;

function r1(v) { return Math.round(v * 10) / 10; }
function r2(v) { return Math.round(v * 100) / 100; }

function addError(errors, line, msg) {
  if (errors.length < MAX_ERRORS) errors.push({ line, msg });
}

// Error text must never grow with the token: quote at most 24 characters.
function quoteToken(tok) {
  return tok.length > 24 ? tok.slice(0, 24) + '…' : tok;
}

// Only spaces and tabs are layout whitespace. Anything else in a field is an error,
// so NBSP/VT/FF are never silently trimmed away.
function trimLine(s) {
  let a = 0;
  let b = s.length;
  while (a < b) {
    const c = s.charCodeAt(a);
    if (c !== 32 && c !== 9) break;
    a++;
  }
  while (b > a) {
    const c = s.charCodeAt(b - 1);
    if (c !== 32 && c !== 9) break;
    b--;
  }
  return a === 0 && b === s.length ? s : s.slice(a, b);
}

function fmtNum(n) {
  const v = Math.round(n * 100) / 100;
  return v === 0 ? '0' : String(v);
}

function inSheet(x, y) {
  return x >= 0 && x <= SHEET.w && y >= 0 && y <= SHEET.h;
}

function parseNum(tok) {
  if (!NUM_RE.test(tok)) return null;
  const v = Number(tok);
  return v === 0 ? 0 : v; // "-0" parses as 0, so parse(serialize(t)) is exact
}

// The numbers in toks[from..], or the error message for the first bad one.
function parseNums(toks, from) {
  const nums = [];
  for (let t = from; t < toks.length; t++) {
    const v = parseNum(toks[t]);
    if (v === null) return 'invalid number "' + quoteToken(toks[t]) + '"';
    nums.push(v);
  }
  return nums;
}

// Round a generated coordinate to the 2-decimal grid the format writes.
function snap(v) {
  const s = Math.round(v * 100) / 100;
  return s === 0 ? 0 : s;
}

// ---------- sine and cosine in degrees ----------
// No library trig, so arcs expand bit-identically on every engine: the angle is reduced
// to 0..45 degrees by sign flips and subtractions that are exact in floating point
// (each one subtracts within a factor of two), then a fixed-order Taylor polynomial runs.
const RAD_PER_DEG = 0.017453292519943295;

function sinPoly(d) {
  const x = d * RAD_PER_DEG;
  const x2 = x * x;
  return x * (1 - x2 / 6 * (1 - x2 / 20 * (1 - x2 / 42 * (1 - x2 / 72 * (1 - x2 / 110 * (1 - x2 / 156))))));
}

function cosPoly(d) {
  const x = d * RAD_PER_DEG;
  const x2 = x * x;
  return 1 - x2 / 2 * (1 - x2 / 12 * (1 - x2 / 30 * (1 - x2 / 56 * (1 - x2 / 90 * (1 - x2 / 132 * (1 - x2 / 182))))));
}

function trigDeg(a, wantCos) {
  let sign = 1;
  if (a < 0) {
    a = -a;
    if (!wantCos) sign = -1;
  }
  if (a >= 720) a -= 360 * (Math.floor(a / 360) - 1);
  while (a >= 360) a -= 360;
  if (a >= 180) {
    a -= 180;
    sign = -sign;
  }
  if (a > 90) {
    a = 180 - a;
    if (wantCos) sign = -sign;
  }
  if (a > 45) {
    a = 90 - a;
    wantCos = !wantCos;
  }
  return sign * (wantCos ? cosPoly(a) : sinPoly(a)) + 0; // + 0 turns -0 into 0
}

export function sinDeg(a) { return trigDeg(a, false); }
export function cosDeg(a) { return trigDeg(a, true); }

// ---------- segment shapes ----------
// Arcs and curves expand into chords of at most CHORD_STEP units. Rounding to 2 decimals
// and thinning (which can merge one sub-unit chord into each neighbour) keep every chord
// under 24 units.
const CHORD_STEP = 21.9;
const TOO_MANY = 'track has more than 2000 line segments';

// Index of the first point of [x0, y0, x1, y1, ...] outside the sheet, or -1.
function outsidePoint(p) {
  for (let j = 0; j < p.length; j += 2) if (!inSheet(p[j], p[j + 1])) return j / 2;
  return -1;
}

function farFromLast(out, x, y) {
  const dx = x - out[out.length - 2];
  const dy = y - out[out.length - 1];
  return dx * dx + dy * dy >= 1;
}

// Drop generated points under 1 unit from the previous kept point, so no chord is
// degenerate; the end point always stays. Returns null when only the start would be left.
function thinChain(p) {
  const out = [p[0], p[1]];
  const last = p.length - 2;
  for (let j = 2; j < last; j += 2) if (farFromLast(out, p[j], p[j + 1])) out.push(p[j], p[j + 1]);
  while (out.length > 2 && !farFromLast(out, p[last], p[last + 1])) out.length -= 2;
  if (!farFromLast(out, p[last], p[last + 1])) return null;
  out.push(p[last], p[last + 1]);
  return out;
}

// Polyline: user points, every piece checked by the 1..3000 length rule.
function polylinePoints(toks, kw) {
  if (toks.length < 5 || toks.length % 2 === 0) return kw + ' expects an even count of at least 4 numbers';
  const p = parseNums(toks, 1);
  if (typeof p === 'string') return p;
  const many = p.length > 4;
  const out = outsidePoint(p);
  if (out >= 0) return 'line point is outside the sheet' + (many ? ' (point ' + (out + 1) + ')' : '');
  for (let j = 0; j + 3 < p.length; j += 2) {
    const dx = p[j + 2] - p[j];
    const dy = p[j + 3] - p[j + 1];
    const len = Math.sqrt(dx * dx + dy * dy);
    const where = many ? ' (points ' + (j / 2 + 1) + '-' + (j / 2 + 2) + ')' : '';
    if (len < 1) return 'line must be at least 1 unit long' + where;
    if (len > LIMITS.maxSegLen) return 'line must be at most 3000 units long' + where;
  }
  return p;
}

// Push point i of n of an arc onto p; false when it is outside the sheet.
function arcSample(p, cx, cy, r, h0, sweep, n, i) {
  const a = (h0 * n + sweep * i) / (100 * n);
  const x = snap(cx + r * cosDeg(a));
  const y = snap(cy + r * sinDeg(a));
  p.push(x, y);
  return inSheet(x, y);
}

// Arc: centre, radius, angles in degrees (0 right, 90 down), from a0 to a1.
function arcPoints(toks, kw, room) {
  if (toks.length !== 7) return kw + ' arc expects 5 numbers: cx cy r a0 a1';
  const nums = parseNums(toks, 2);
  if (typeof nums === 'string') return nums;
  const cx = nums[0];
  const cy = nums[1];
  const r = nums[2];
  if (!(r >= 1 && r <= LIMITS.maxSegLen)) return 'arc radius must be between 1 and 3000';
  // Angles have at most 2 decimals, so hundredths of a degree are exact integers.
  const h0 = Math.round(nums[3] * 100);
  const sweep = Math.round(nums[4] * 100) - h0;
  if (!(sweep >= -36000 && sweep <= 36000) || sweep === 0) return 'arc sweep must be between -360 and 360 and not 0';
  if (room < 2) return TOO_MANY; // every arc needs at least 2 chords
  const turn = Math.abs(sweep);
  let n = Math.max(2, Math.ceil(r * turn / 100 * RAD_PER_DEG / CHORD_STEP), Math.ceil(turn / 3000));
  // Small arcs get fewer, longer chords, so rounding cannot leave one under 1 unit.
  while (n > 2 && 2 * r * sinDeg(turn / (200 * n)) < 1.02) n--;
  if (n > room) return TOO_MANY;
  const full = turn === 36000;
  const last = full ? n - 1 : n; // a full circle closes exactly on its first point
  // Along each axis the farthest point out is an end point or one on either side of an axis
  // direction the arc passes: when one of those is off the sheet, reject without expanding.
  const probe = [];
  if (!arcSample(probe, cx, cy, r, h0, sweep, n, 0) || !arcSample(probe, cx, cy, r, h0, sweep, n, last)) {
    return 'arc goes outside the sheet';
  }
  const lo = Math.min(h0, h0 + sweep);
  for (let dir = 0; dir < 36000; dir += 9000) {
    const at = Math.ceil((lo - dir) / 36000) * 36000 + dir;
    if (at > lo + turn) continue;
    const i = Math.min(last, Math.floor((at - h0) * n / sweep));
    if (!arcSample(probe, cx, cy, r, h0, sweep, n, i) || (i < last && !arcSample(probe, cx, cy, r, h0, sweep, n, i + 1))) {
      return 'arc goes outside the sheet';
    }
  }
  const p = [];
  for (let i = 0; i <= last; i++) if (!arcSample(p, cx, cy, r, h0, sweep, n, i)) return 'arc goes outside the sheet';
  if (full) p.push(p[0], p[1]);
  const out = thinChain(p);
  if (out === null || out.length < 6) return 'arc is too small: its ends are under 1 unit apart';
  return out;
}

// Push point i of n of the curve q = [x1, y1, cx, cy, x2, y2] onto p; false when it is outside the sheet.
function curveSample(p, q, n, i) {
  const t = i / n;
  const u = 1 - t;
  const x = snap(u * u * q[0] + 2 * u * t * q[2] + t * t * q[4]);
  const y = snap(u * u * q[1] + 2 * u * t * q[3] + t * t * q[5]);
  p.push(x, y);
  return inSheet(x, y);
}

// Curve: quadratic Bezier from (x1, y1) bending towards (cx, cy) and ending at (x2, y2).
function curvePoints(toks, kw, room) {
  if (toks.length !== 8) return kw + ' curve expects 6 numbers: x1 y1 cx cy x2 y2';
  const q = parseNums(toks, 2);
  if (typeof q === 'string') return q;
  // |B'(t)| <= 2 * max(|C - P0|, |P1 - C|), so n chords of equal t are at most CHORD_STEP long.
  const d0 = Math.sqrt((q[2] - q[0]) * (q[2] - q[0]) + (q[3] - q[1]) * (q[3] - q[1]));
  const d1 = Math.sqrt((q[4] - q[2]) * (q[4] - q[2]) + (q[5] - q[3]) * (q[5] - q[3]));
  const n = Math.max(2, Math.ceil(2 * Math.max(d0, d1) / CHORD_STEP));
  if (!(n <= LIMITS.maxLines)) return 'curve needs more than 2000 chords: bring the control point closer';
  if (n > room) return TOO_MANY;
  // Along each axis the farthest point out is an end point or one on either side of the peak
  // at t = (P0 - C) / (P0 - 2C + P1): when one of those is off the sheet, reject without expanding.
  if (!inSheet(q[0], q[1]) || !inSheet(q[4], q[5])) return 'curve goes outside the sheet';
  const probe = [];
  for (let k = 0; k < 2; k++) {
    const t = (q[k] - q[k + 2]) / (q[k] - 2 * q[k + 2] + q[k + 4]);
    if (!(t > 0 && t < 1)) continue;
    const i = Math.floor(t * n);
    if (!curveSample(probe, q, n, i) || !curveSample(probe, q, n, i + 1)) return 'curve goes outside the sheet';
  }
  const p = [];
  for (let i = 0; i <= n; i++) if (!curveSample(p, q, n, i)) return 'curve goes outside the sheet';
  return thinChain(p) || 'curve is too small: its ends are under 1 unit apart';
}

// Points [x0, y0, x1, y1, ...] of one ink/speed/pencil statement, or its error message.
// Arcs and curves return TOO_MANY before expanding when they need more than `room` chords.
function segmentPoints(toks, kw, room) {
  if (toks[1] === 'arc') return arcPoints(toks, kw, room);
  if (toks[1] === 'curve') return curvePoints(toks, kw, room);
  return polylinePoints(toks, kw);
}

// ---------- track parsing ----------
const TYPE_OF = { ink: 0, speed: 1, pencil: 2 };
const KEYWORD_OF = ['ink', 'speed', 'pencil'];

export function parseTrack(text) {
  const errors = [];
  const track = { name: '', author: '', start: [120, 200, 2, 0], flag: null, segs: [] };
  const segLines = []; // source line of each segment, parallel to track.segs
  if (typeof text !== 'string') {
    addError(errors, 1, 'track text must be a string');
    return { ok: false, track, errors, segLines };
  }
  if (text.length > LIMITS.maxChars) {
    addError(errors, 1, 'track text is longer than 131072 characters');
    return { ok: false, track, errors, segLines };
  }
  const body = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const lines = body.split('\n');
  let seenContent = false;
  let startLine = 0;
  let flagLine = 0;
  let nameLine = 0;
  let authorLine = 0;
  let segsOver = false;

  // Stop at the error cap: the list cannot show more, so the rest is not worth parsing.
  for (let i = 0; i < lines.length && errors.length < MAX_ERRORS; i++) {
    const lineNo = i + 1;
    let raw = lines[i];
    if (raw.length > 0 && raw.charCodeAt(raw.length - 1) === 13) raw = raw.slice(0, -1);
    const line = trimLine(raw);
    if (line.length === 0 || line.charCodeAt(0) === 35) continue; // blank or "#"
    const toks = line.split(/[ \t]+/);
    const kw = toks[0];

    if (kw === 'inkslide') {
      if (seenContent) { addError(errors, lineNo, 'header must be the first statement'); continue; }
      if (line !== 'inkslide 1') { addError(errors, lineNo, 'header must be exactly "inkslide 1"'); seenContent = true; continue; }
      seenContent = true;
      continue;
    }
    seenContent = true;

    if (kw === 'name' || kw === 'author') {
      const value = trimLine(line.slice(kw.length));
      if (value.length > 60) { addError(errors, lineNo, kw + ' must be at most 60 characters'); continue; }
      if (kw === 'name') {
        if (nameLine) { addError(errors, lineNo, 'duplicate name'); continue; }
        nameLine = lineNo;
        track.name = value;
      } else {
        if (authorLine) { addError(errors, lineNo, 'duplicate author'); continue; }
        authorLine = lineNo;
        track.author = value;
      }
      continue;
    }

    if (kw === 'start') {
      if (startLine) { addError(errors, lineNo, 'duplicate start'); continue; }
      if (toks.length !== 3 && toks.length !== 5) { addError(errors, lineNo, 'start expects 2 or 4 numbers'); continue; }
      const nums = parseNums(toks, 1);
      if (typeof nums === 'string') { addError(errors, lineNo, nums); continue; }
      if (!inSheet(nums[0], nums[1])) { addError(errors, lineNo, 'start point is outside the sheet'); continue; }
      let vx = 2;
      let vy = 0;
      if (nums.length === 4) {
        vx = nums[2];
        vy = nums[3];
        if (Math.sqrt(vx * vx + vy * vy) > 20) { addError(errors, lineNo, 'start speed must be at most 20 units/tick'); continue; }
      }
      startLine = lineNo;
      track.start = [nums[0], nums[1], vx, vy];
      continue;
    }

    if (kw === 'flag') {
      if (flagLine) { addError(errors, lineNo, 'duplicate flag'); continue; }
      if (toks.length !== 3) { addError(errors, lineNo, 'flag expects 2 numbers'); continue; }
      const nums = parseNums(toks, 1);
      if (typeof nums === 'string') { addError(errors, lineNo, nums); continue; }
      if (!inSheet(nums[0], nums[1])) { addError(errors, lineNo, 'flag point is outside the sheet'); continue; }
      flagLine = lineNo;
      track.flag = [nums[0], nums[1]];
      continue;
    }

    if (kw === 'ink' || kw === 'speed' || kw === 'pencil') {
      const room = segsOver ? 0 : LIMITS.maxLines - track.segs.length;
      const p = segmentPoints(toks, kw, room);
      if (typeof p === 'string' && p !== TOO_MANY) { addError(errors, lineNo, p); continue; }
      // A statement that does not fit adds nothing, and nothing after it is added either.
      if (p === TOO_MANY || p.length / 2 - 1 > room) {
        if (!segsOver) { segsOver = true; addError(errors, lineNo, TOO_MANY); }
        continue;
      }
      const type = TYPE_OF[kw];
      for (let j = 0; j + 3 < p.length; j += 2) {
        track.segs.push([p[j], p[j + 1], p[j + 2], p[j + 3], type]);
        segLines.push(lineNo);
      }
      continue;
    }

    addError(errors, lineNo, 'unknown keyword "' + quoteToken(kw) + '"');
  }

  if (!startLine) addError(errors, 1, 'missing start');
  if (startLine && flagLine) {
    const fdx = track.flag[0] - track.start[0];
    const fdy = track.flag[1] - track.start[1];
    if (fdx * fdx + fdy * fdy < MIN_FLAG_DIST * MIN_FLAG_DIST) {
      addError(errors, flagLine, 'flag must be at least 100 units from the start');
    }
  }
  return { ok: errors.length === 0, track, errors, segLines };
}

function cleanText(s) {
  if (s === undefined || s === null) return '';
  const out = String(s).replace(/[\r\n]/g, '');
  return out.length > 60 ? out.slice(0, 60) : out;
}

export function serializeTrack(track) {
  const out = ['inkslide 1'];
  const name = cleanText(track.name);
  const author = cleanText(track.author);
  if (name) out.push('name ' + name);
  if (author) out.push('author ' + author);
  const st = track.start;
  if (st[2] === 2 && st[3] === 0) out.push('start ' + fmtNum(st[0]) + ' ' + fmtNum(st[1]));
  else out.push('start ' + fmtNum(st[0]) + ' ' + fmtNum(st[1]) + ' ' + fmtNum(st[2]) + ' ' + fmtNum(st[3]));
  if (track.flag) out.push('flag ' + fmtNum(track.flag[0]) + ' ' + fmtNum(track.flag[1]));
  const segs = track.segs;
  for (let i = 0; i < segs.length; i++) out.push(segText(segs[i]));
  return out.join('\n');
}

function segText(s) {
  return KEYWORD_OF[s[4]] + ' ' + fmtNum(s[0]) + ' ' + fmtNum(s[1]) + ' ' + fmtNum(s[2]) + ' ' + fmtNum(s[3]);
}

// ---------- ride state ----------
function defaultTrack() {
  return { name: '', author: '', start: [120, 200, 2, 0], flag: null, segs: [] };
}

function emit(state, kind, x, y, extra) {
  const ev = { id: ++state.serial, kind, tick: state.rideTick, x: r2(x), y: r2(y) };
  if (extra) for (const k in extra) ev[k] = extra[k];
  state.events.push(ev);
  if (state.events.length > 32) state.events.shift();
}

function emptyStats(lines) {
  return { time: 0, distance: 0, topSpeed: 0, airtime: 0, loops: 0, gaps: 0, lines, pencilPassed: 0 };
}

function resetRide(state, track) {
  state.track = track;
  state.rideTick = 0;
  state.phase = 'playing';
  state.result = null;
  state.end = null;
  state.errors = [];
  const st = track.start;
  const sx = st[0];
  const sy = st[1];
  const vx = st[2];
  const vy = st[3];
  const pts = [
    [sx - 12, sy, sx - 12 - vx, sy - vy],
    [sx + 12, sy, sx + 12 - vx, sy - vy],
    [sx, sy - 10, sx - vx, sy - 10 - vy],
    [sx, sy - 30, sx - vx, sy - 30 - vy],
  ];
  state.rider = {
    pts,
    touching: [-1, -1, -1, -1],
    quad: -1,
    quadAcc: 0,
    airTicks: 0,
    airTotal: 0,
    wasTouch: false,
    takeoffSeg: -1,
    takeoffX: sx,
    flipTicks: 0,
    slowTicks: 0,
    lastSpeedSeg: -1,
    distRaw: 0,
    topMove: 0,
    prevCx: sx,
    prevCy: sy,
    pencilSeen: [],
  };
  const me = state.players[state.selfId];
  if (me) { me.x = sx; me.z = sy; }
  state.stats = emptyStats(track.segs.length);
  emit(state, 'ride', sx, sy);
}

export function setup(ctx, players) {
  const id = players && players[0] ? players[0] : 'player-1';
  const state = {
    selfId: id,
    players: {},
    phase: 'playing',
    result: null,
    rideTick: 0,
    buffer: '',
    overflow: false,
    track: null,
    rider: null,
    stats: null,
    end: null,
    errors: [],
    events: [],
    serial: 0,
  };
  state.players[id] = { connected: true, x: 120, z: 200 };
  resetRide(state, defaultTrack());
  return state;
}

// A fresh ride state for an already parsed track. Callers normally use setup + load;
// this is the direct constructor used by tooling.
export function newRide(track) {
  const id = 'player-1';
  const state = {
    selfId: id,
    players: {},
    phase: 'playing',
    result: null,
    rideTick: 0,
    buffer: '',
    overflow: false,
    track: null,
    rider: null,
    stats: null,
    end: null,
    errors: [],
    events: [],
    serial: 0,
  };
  state.players[id] = { connected: true, x: track.start[0], z: track.start[1] };
  resetRide(state, track);
  return state;
}

// ---------- actions ----------
export function validateAction(state, playerId, action, ctx) {
  if (!action || typeof action !== 'object') return false;
  const type = action.type;
  if (type === 'tick' || type === 'membership') return playerId === null;
  if (playerId === null || !state.players || !state.players[playerId]) return false;
  if (type === 'load' || type === 'append') return typeof action.text === 'string';
  if (type === 'ride') return true;
  if (type === 'restart') return true;
  return false;
}

function failRide(state, msg, errors) {
  state.track = defaultTrack();
  state.rideTick = 0;
  state.errors = errors;
  state.stats = emptyStats(0);
  const cx = state.rider ? state.rider.prevCx : 120;
  const cy = state.rider ? state.rider.prevCy : 200;
  state.end = { reason: 'invalid', detail: msg, x: r2(cx), y: r2(cy), tick: 0 };
  state.phase = 'loss';
  state.result = 'loss';
  emit(state, 'invalid', cx, cy, { detail: msg });
  return state;
}

function loadTrack(state, text, overflowed) {
  state.buffer = '';
  state.overflow = false;
  if (overflowed) {
    const msg = 'track text is longer than 131072 characters';
    return failRide(state, msg, [{ line: 1, msg }]);
  }
  const res = parseTrack(text);
  if (res.ok) {
    resetRide(state, res.track);
    return state;
  }
  return failRide(state, res.errors.length ? res.errors[0].msg : 'invalid track', res.errors);
}

export function applyAction(state, playerId, action, ctx) {
  if (!action || typeof action !== 'object') return state;
  const type = action.type;

  if (type === 'membership') return state; // runtime bookkeeping only

  if (type === 'tick') {
    if (playerId !== null || state.phase !== 'playing') return state;
    stepRide(state);
    return state;
  }

  if (playerId === null || !state.players[playerId]) return state;
  if (type !== 'load' && type !== 'append' && type !== 'ride' && type !== 'restart') return state;
  if (!validateAction(state, playerId, action, ctx)) return state;

  if (type === 'append') {
    // Simulate caps a single action at 8 KiB, so a big track arrives in chunks.
    // Past the format cap we stop growing the buffer and remember the overflow:
    // the following ride must fail loudly instead of riding a different track.
    if (state.buffer.length + action.text.length > LIMITS.maxChars) state.overflow = true;
    else state.buffer += action.text;
    return state;
  }
  if (type === 'load') return loadTrack(state, action.text, false);
  if (type === 'ride') return loadTrack(state, state.buffer, state.overflow);
  resetRide(state, state.track);
  return state;
}

export function isGameOver(state, ctx) {
  return { over: state.phase !== 'playing', winners: state.result === 'win' ? [state.selfId] : [] };
}

// ---------- physics ----------
const HIT = { impact: 0 };

function relax(pts, ia, ib, rest) {
  const a = pts[ia];
  const b = pts[ib];
  let dx = b[0] - a[0];
  let dy = b[1] - a[1];
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d < 0.0001) return;
  const k = (d - rest) / d;
  const m = config.mass;
  const iaInv = 1 / m[ia];
  const ibInv = 1 / m[ib];
  const wa = iaInv / (iaInv + ibInv);
  const wb = 1 - wa;
  const ax = dx * k * wa;
  const ay = dy * k * wa;
  const bx = dx * k * wb;
  const by = dy * k * wb;
  a[0] += ax;
  a[1] += ay;
  b[0] -= bx;
  b[1] -= by;
}

// Resolve one point against one solid segment. Returns true on contact and
// stores the removed normal speed in HIT.impact. Mutates p ([x,y,px,py]).
function collidePoint(p, ppx, ppy, ax, ay, bx, by, radius, friction, upX, upY) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  const ex = p[0] - qx;
  const ey = p[1] - qy;
  let hit = ex * ex + ey * ey < radius * radius;
  if (!hit) {
    // A fast point can jump across a thin line between ticks; catch the crossing.
    const c1 = dx * (ppy - ay) - dy * (ppx - ax);
    const c2 = dx * (p[1] - ay) - dy * (p[0] - ax);
    if (c1 * c2 < 0) {
      const mx = p[0] - ppx;
      const my = p[1] - ppy;
      const c3 = mx * (ay - ppy) - my * (ax - ppx);
      const c4 = mx * (by - ppy) - my * (bx - ppx);
      if (c3 * c4 < 0) hit = true;
    }
  }
  if (!hit) return false;

  const cPrev = dx * (ppy - ay) - dy * (ppx - ax);
  let side;
  if (cPrev > 0.000001) side = 1;
  else if (cPrev < -0.000001) side = -1;
  else {
    // A point sitting exactly on the line has no "came from" side; the otter sits
    // on the tray, so the seat marks the rider's side of the ink.
    side = dx * upY - dy * upX >= 0 ? 1 : -1;
  }
  const inv = 1 / Math.sqrt(len2);
  const nx = -dy * inv * side;
  const ny = dx * inv * side;
  const targetX = qx + nx * radius;
  const targetY = qy + ny * radius;

  let vx = p[0] - p[2];
  let vy = p[1] - p[3];
  const vn = vx * nx + vy * ny;
  vx -= nx * vn;
  vy -= ny * vn;
  HIT.impact = vn < 0 ? -vn : 0;
  vx *= (1 - friction);
  vy *= (1 - friction);
  p[0] = targetX;
  p[1] = targetY;
  p[2] = targetX - vx;
  p[3] = targetY - vy;
  return true;
}

function applyBoost(p, ax, ay, bx, by) {
  let vx = p[0] - p[2];
  let vy = p[1] - p[3];
  let len = Math.sqrt(vx * vx + vy * vy);
  if (len < 0.01) {
    vx = bx - ax;
    vy = by - ay;
    len = Math.sqrt(vx * vx + vy * vy);
    if (len < 0.000001) return;
  }
  const ux = vx / len;
  const uy = vy / len;
  let nvx = (p[0] - p[2]) + ux * config.boost;
  let nvy = (p[1] - p[3]) + uy * config.boost;
  const sp = Math.sqrt(nvx * nvx + nvy * nvy);
  if (sp > config.maxSpeed) {
    const k = config.maxSpeed / sp;
    nvx *= k;
    nvy *= k;
  }
  p[2] = p[0] - nvx;
  p[3] = p[1] - nvy;
}

function quadrant(vx, vy) {
  if (vx >= 0) return vy >= 0 ? 0 : 1;
  return vy >= 0 ? 3 : 2;
}

const CONTACT_A = { impact: 0, headSeg: -1, speedSeg: -1 };
const CONTACT_B = { impact: 0, headSeg: -1, speedSeg: -1 };
const BOOSTED = [false, false, false, false];

// One full point-vs-segment contact pass (ink and speed only). Pencil is scenery.
function collidePass(pts, ppx, ppy, segs, touching, R, friction, boostIt, res, upX, upY) {
  res.impact = 0;
  res.headSeg = -1;
  res.speedSeg = -1;
  BOOSTED[0] = false; BOOSTED[1] = false; BOOSTED[2] = false; BOOSTED[3] = false;
  const nSegs = segs.length;
  const margin = R + 80;
  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    const x = p[0];
    const y = p[1];
    for (let j = 0; j < nSegs; j++) {
      const s = segs[j];
      const type = s[4];
      if (type === 2) continue;
      const ax = s[0];
      const ay = s[1];
      const bx = s[2];
      const by = s[3];
      if (x < (ax < bx ? ax : bx) - margin || x > (ax < bx ? bx : ax) + margin) continue;
      if (y < (ay < by ? ay : by) - margin || y > (ay < by ? by : ay) + margin) continue;
      if (collidePoint(p, ppx[i], ppy[i], ax, ay, bx, by, R, friction, upX, upY)) {
        touching[i] = j;
        if (HIT.impact > res.impact) res.impact = HIT.impact;
        if (type === 1) {
          res.speedSeg = j;
          // Overlapping speed lines must not add up: one boost per point per tick.
          if (boostIt && i < 2 && !BOOSTED[i]) {
            applyBoost(p, ax, ay, bx, by);
            BOOSTED[i] = true;
          }
        }
        if (i === 3) res.headSeg = j;
      }
    }
  }
  return res;
}

function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1x = bx - ax;
  const d1y = by - ay;
  const d2x = dx - cx;
  const d2y = dy - cy;
  const den = d1x * d2y - d1y * d2x;
  if (den === 0) return false;
  const t = ((cx - ax) * d2y - (cy - ay) * d2x) / den;
  if (t < 0 || t > 1) return false;
  const u = ((cx - ax) * d1y - (cy - ay) * d1x) / den;
  return u >= 0 && u <= 1;
}

// `seg` (0-based segment index) goes on the event when a line is to blame.
function endRide(state, reason, detail, x, y, result, seg) {
  state.phase = result === 'win' ? 'win' : 'loss';
  state.result = result;
  state.end = { reason, detail, x: r2(x), y: r2(y), tick: state.rideTick };
  emit(state, reason, x, y, seg >= 0 ? { detail, seg } : detail ? { detail } : null);
}

function stepRide(state) {
  state.rideTick++;
  const rider = state.rider;
  const pts = rider.pts;
  const segs = state.track.segs;
  const cfg = config;
  const R = cfg.radius;
  const nSegs = segs.length;

  // 1. integrate (Verlet: gravity + air drag)
  const ppx = [0, 0, 0, 0];
  const ppy = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    ppx[i] = p[0];
    ppy[i] = p[1];
    const vx = (p[0] - p[2]) * cfg.drag;
    const vy = (p[1] - p[3]) * cfg.drag + cfg.gravity;
    p[2] = p[0];
    p[3] = p[1];
    p[0] += vx;
    p[1] += vy;
  }

  // 2. relax sticks
  for (let it = 0; it < cfg.iterations; it++) {
    for (let s = 0; s < 5; s++) relax(pts, STICK_A[s], STICK_B[s], STICK_R[s]);
  }

  // 3. collide every point against every solid segment, in stored order
  const touching = rider.touching;
  const upX = pts[2][0] - (pts[0][0] + pts[1][0]) * 0.5;
  const upY = pts[2][1] - (pts[0][1] + pts[1][1]) * 0.5;
  const c1 = collidePass(pts, ppx, ppy, segs, touching, R, cfg.friction, true, CONTACT_A, upX, upY);
  // A single-pass collision leaves the body free to pivot on one contact point;
  // a short contact-relax pass hands the impulse to the whole tray before the
  // next tick, so the rider lands as one piece instead of cartwheeling.
  for (let it = 0; it < cfg.contactIterations; it++) {
    for (let s = 0; s < 5; s++) relax(pts, STICK_A[s], STICK_B[s], STICK_R[s]);
  }
  touching[0] = -1; touching[1] = -1; touching[2] = -1; touching[3] = -1;
  const c2 = collidePass(pts, ppx, ppy, segs, touching, R, 0, false, CONTACT_B, upX, upY);
  const maxImpact = c1.impact > c2.impact ? c1.impact : c2.impact;
  const headSeg = c1.headSeg >= 0 ? c1.headSeg : c2.headSeg;
  const speedSeg = c1.speedSeg >= 0 ? c1.speedSeg : c2.speedSeg;

  // 4. tray centre, distance/top speed, playtest position
  const cx = (pts[0][0] + pts[1][0]) * 0.5;
  const cy = (pts[0][1] + pts[1][1]) * 0.5;
  const mdx = cx - rider.prevCx;
  const mdy = cy - rider.prevCy;
  const move = Math.sqrt(mdx * mdx + mdy * mdy);
  const pcx = rider.prevCx;
  const pcy = rider.prevCy;
  rider.prevCx = cx;
  rider.prevCy = cy;
  rider.distRaw += move;
  if (move > rider.topMove) rider.topMove = move;
  const me = state.players[state.selfId];
  if (me) { me.x = cx; me.z = cy; }

  // 5. contact bookkeeping: airtime, takeoff, landing, gaps
  let contactSeg = -1;
  for (let i = 0; i < 4; i++) {
    if (touching[i] >= 0) { contactSeg = touching[i]; break; }
  }
  const anyTouch = contactSeg >= 0;
  let landing = false;
  let gapOk = false;
  let gapDx = 0;
  if (anyTouch) {
    if (rider.airTicks > 0) {
      landing = true;
      gapDx = cx - rider.takeoffX;
      gapOk = rider.airTicks >= cfg.gapAirTicks &&
        Math.abs(gapDx) >= cfg.gapMinDx &&
        rider.takeoffSeg >= 0 &&
        contactSeg !== rider.takeoffSeg;
      rider.airTicks = 0;
    }
    rider.takeoffSeg = contactSeg;
    rider.takeoffX = cx;
    rider.wasTouch = true;
  } else {
    rider.airTicks++;
    rider.airTotal++;
    if (rider.wasTouch) emit(state, 'takeoff', cx, cy, null);
    rider.wasTouch = false;
  }

  // 6. loops: quadrant counter on the tray vector (nose - tail)
  const tvx = pts[1][0] - pts[0][0];
  const tvy = pts[1][1] - pts[0][1];
  if (tvx !== 0 || tvy !== 0) {
    const q = quadrant(tvx, tvy);
    if (rider.quad >= 0) {
      const d = q - rider.quad;
      if (d === 1 || d === -3) rider.quadAcc++;
      else if (d === -1 || d === 3) rider.quadAcc--;
      if (rider.quadAcc >= 4 || rider.quadAcc <= -4) {
        rider.quadAcc = 0;
        state.stats.loops++;
        emit(state, 'loop', cx, cy, { n: state.stats.loops });
      }
    }
    rider.quad = q;
  }

  // 7. pencil scenery crossed by the tray centre's movement
  for (let j = 0; j < nSegs; j++) {
    const s = segs[j];
    if (s[4] !== 2) continue;
    if (segsCross(pcx, pcy, cx, cy, s[0], s[1], s[2], s[3])) {
      if (rider.pencilSeen.indexOf(j) < 0) {
        rider.pencilSeen.push(j);
        state.stats.pencilPassed = rider.pencilSeen.length;
        emit(state, 'pencil', cx, cy, { seg: j });
      }
    }
  }

  // 8. speed-line event
  if (speedSeg >= 0) {
    if (speedSeg !== rider.lastSpeedSeg) emit(state, 'boost', cx, cy, null);
    rider.lastSpeedSeg = speedSeg;
  } else {
    rider.lastSpeedSeg = -1;
  }

  // 9. stats snapshot (rounded at the source so state and summary agree)
  const stats = state.stats;
  stats.time = r2(state.rideTick / 60);
  stats.distance = r1(rider.distRaw);
  stats.topSpeed = r1(rider.topMove * 60);
  stats.airtime = r2(rider.airTotal / 60);
  stats.lines = nSegs;

  // 10. endings, first that applies wins
  // tray flip counter (seat below the tray line while the tray touches a line)
  const tdx = pts[1][0] - pts[0][0];
  const tdy = pts[1][1] - pts[0][1];
  const scross = tdx * (pts[2][1] - pts[0][1]) - tdy * (pts[2][0] - pts[0][0]);
  const trayTouch = touching[0] >= 0 || touching[1] >= 0;
  if (scross > 0 && trayTouch) rider.flipTicks++;
  else rider.flipTicks = 0;

  let crashDetail = null;
  if (headSeg >= 0) crashDetail = 'head hit ' + segText(segs[headSeg]);
  else if (landing && maxImpact > cfg.bondBreak) crashDetail = 'hard landing';
  else if (rider.flipTicks >= cfg.flipTicks) crashDetail = 'tray flipped';
  if (crashDetail) {
    endRide(state, 'crash', crashDetail, cx, cy, 'loss', headSeg);
    return;
  }

  if (landing) emit(state, 'land', cx, cy, { impact: r2(maxImpact) });
  if (gapOk) {
    stats.gaps++;
    emit(state, 'gap', cx, cy, { n: stats.gaps, dx: r1(gapDx) });
  }

  const flag = state.track.flag;
  if (flag) {
    const fdx = cx - flag[0];
    const fdy = cy - flag[1];
    if (fdx * fdx + fdy * fdy <= cfg.flagRadius * cfg.flagRadius) {
      endRide(state, 'flag', 'reached the flag', cx, cy, 'win');
      return;
    }
  }

  if (cx < -cfg.pageMargin || cx > SHEET.w + cfg.pageMargin || cy < -cfg.pageMargin || cy > SHEET.h + cfg.pageMargin) {
    endRide(state, 'offpage', 'left the page', cx, cy, 'loss');
    return;
  }

  if (move < cfg.stallSpeed) rider.slowTicks++;
  else rider.slowTicks = 0;
  if (rider.slowTicks >= cfg.stallTicks) {
    endRide(state, 'stall', 'ran out of speed', cx, cy, 'loss');
    return;
  }

  if (state.rideTick >= cfg.maxRideTicks) {
    endRide(state, 'timeup', 'survived the full ride', cx, cy, 'win');
  }
}

// ---------- run / summarize ----------
export function runTrack(text, maxTicks) {
  const limit = maxTicks === undefined ? 10000 : maxTicks;
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  for (let tick = 1; tick <= limit; tick++) {
    ctx.tick = tick;
    ctx.now = tick * 1000 / 60;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1 && validateAction(s, 'player-1', { type: 'load', text }, ctx)) {
      s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    }
    if (isGameOver(s, ctx).over) break;
  }
  return summarize(s);
}

function trackInfo(track) {
  let ink = 0;
  let speed = 0;
  let pencil = 0;
  const segs = track.segs;
  for (let i = 0; i < segs.length; i++) {
    const t = segs[i][4];
    if (t === 0) ink++;
    else if (t === 1) speed++;
    else pencil++;
  }
  return { name: track.name, author: track.author, lines: segs.length, ink, speed, pencil, flag: !!track.flag };
}

export function summarize(state) {
  const t = state.track;
  const st = state.stats;
  const info = trackInfo(t);
  return {
    phase: state.phase,
    result: state.result,
    rideTick: state.rideTick,
    track: {
      name: info.name,
      author: info.author,
      lines: info.lines,
      ink: info.ink,
      speed: info.speed,
      pencil: info.pencil,
      flag: info.flag,
    },
    stats: {
      time: st.time,
      distance: st.distance,
      topSpeed: st.topSpeed,
      airtime: st.airtime,
      loops: st.loops,
      gaps: st.gaps,
      lines: st.lines,
      pencilPassed: st.pencilPassed,
    },
    end: state.end
      ? { reason: state.end.reason, detail: state.end.detail, x: state.end.x, y: state.end.y, tick: state.end.tick }
      : null,
    errors: state.errors.slice(0, 20).map(function (e) { return { line: e.line, msg: e.msg }; }),
  };
}

export function viewFor(state) {
  const t = state.track;
  const out = {};
  for (const k in state) {
    if (k === 'buffer' || k === 'track') continue;
    out[k] = state[k];
  }
  out.track = {
    name: t.name,
    author: t.author,
    start: [t.start[0], t.start[1], t.start[2], t.start[3]],
    flag: t.flag ? [t.flag[0], t.flag[1]] : null,
  };
  out.trackInfo = trackInfo(t);
  return out;
}

// ---------- bundled reference track ----------
// A 30° run, a smoothed run-out and a flag: about 260 ride ticks.
export const REFERENCE_TRACK = [
  'inkslide 1',
  'name Reference Run',
  'author inkslide',
  'start 300 260 3 0',
  'ink 250 320 900 695',
  'ink 900 695 1500 1045',
  'speed 1500 1045 1900 1045',
  'ink 1900 1045 2100 1045',
  'flag 2060 1045',
].join('\n');

export function referenceRoute(i) {
  return [{ fromTick: 1, toTick: 1, action: { type: 'load', text: REFERENCE_TRACK } }];
}
