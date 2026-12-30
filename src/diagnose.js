// Inkslide ride diagnostics for a model writing or fixing a track: static lint, a ride
// report with every event and the tray-centre path, an ASCII map, plain-text advice, an
// SVG picture, and the track text inside a pasted chat reply.
// Imports only ../logic.js and ./challenges.js and runs unchanged in Node and in the browser.

import { applyAction, config, isGameOver, parseTrack, setup, summarize, validateAction } from '../logic.js';
import { CHALLENGES, evaluate } from './challenges.js';

const KEYWORD = ['ink', 'speed', 'pencil'];
const RUN_TICKS = 10000;   // runTrack's default tick limit
const PATH_STEP = 6;       // drawn path keeps points at least this many units apart
const LINT_CAP = 12;
const SEAM_MAX = 6;
const KINK_DEG = 30;
const START_DROP = 60;
const START_UNDER = 40;    // a line this close above the start is the one it was meant to sit on
const MAX_ERRORS = 20;     // parseTrack stops after this many errors
const FLAG_BELOW = 80;
const TRAY_HALF = 12;
const FLIGHT_TICKS = config.gapAirTicks; // a hop shorter than this is not worth a timeline row
const GEOMETRY = Symbol('inkslide report geometry');

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const deg = (rad) => rad * 180 / Math.PI;

// A number as the track format writes it: at most 2 decimals, never "-0".
function num(v) {
  const s = r2(v);
  return s === 0 ? '0' : String(s);
}

function pt(x, y) {
  return num(x) + ' ' + num(y);
}

function segText(s) {
  return KEYWORD[s[4]] + ' ' + pt(s[0], s[1]) + ' ' + pt(s[2], s[3]);
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

// A source line, worded so it cannot be mistaken for a segment count.
function textLine(n) {
  return 'text line ' + n;
}

function seconds(tick) {
  return (tick / 60).toFixed(2) + ' s';
}

// Source lines exactly as parseTrack sees them: BOM dropped, CR and outer spaces/tabs trimmed.
function sourceLines(text) {
  if (typeof text !== 'string') return [];
  const body = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  return body.split('\n').map((l) => l.replace(/\r$/, '').replace(/^[ \t]+|[ \t]+$/g, ''));
}

// 1-based line of the first `kw x y ...` statement whose first two numbers are x and y, or 0.
function statementLine(lines, kw, x, y) {
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].split(/[ \t]+/);
    if (t[0] === kw && Number(t[1]) === x && Number(t[2]) === y) return i + 1;
  }
  return 0;
}

function isCurved(lines, lineNo) {
  const t = (lines[lineNo - 1] || '').split(/[ \t]+/);
  return t[1] === 'arc' || t[1] === 'curve';
}

// ---------- lint ----------

function ptKey(x, y) {
  return Math.round(x * 100) + ':' + Math.round(y * 100);
}

// y of segment s at x (x clamped into its span), or null for a vertical segment.
function yAt(s, x) {
  const dx = s[2] - s[0];
  if (dx === 0) return null;
  let t = (x - s[0]) / dx;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  return s[1] + (s[3] - s[1]) * t;
}

// Solid segments under or over x (within `reach` units sideways), with dy = line y - y.
function linesAcross(segs, solid, x, y, reach) {
  const out = [];
  for (const i of solid) {
    const s = segs[i];
    if (x < Math.min(s[0], s[2]) - reach || x > Math.max(s[0], s[2]) + reach) continue;
    const ly = yAt(s, x);
    if (ly !== null) out.push({ i, dy: ly - y, ly });
  }
  return out;
}

function lintTrack(parsed, lines, startLine, flagLine) {
  const { segs } = parsed.track;
  const segLines = parsed.segLines;
  const found = [];
  const add = (line, level, msg) => found.push({ line, level, msg });
  const solid = [];
  for (let i = 0; i < segs.length; i++) if (segs[i][4] !== 2) solid.push(i);

  if (solid.length === 0) {
    // On a track with errors the missing lines are often the ones that failed to parse.
    if (parsed.ok) add(0, 'warn', 'no ink or speed lines: nothing holds the rider up, so it falls off the page. Draw an ink line 20 units under the start');
  } else {
    // Endpoints of solid segments, grouped by exact point.
    const groups = new Map();
    for (const i of solid) {
      const s = segs[i];
      for (let e = 0; e < 2; e++) {
        const x = s[e * 2];
        const y = s[e * 2 + 1];
        const k = ptKey(x, y);
        let g = groups.get(k);
        if (!g) groups.set(k, g = { x, y, ends: [] });
        g.ends.push({ i, e });
      }
    }
    lintSeams(segs, segLines, lines, groups, add);
    lintKinks(segs, segLines, lines, groups, add);
    if (startLine) lintStart(parsed.track, segs, solid, segLines, startLine, add);
    if (flagLine) lintFlag(parsed.track, segs, solid, segLines, flagLine, add);
  }
  lintDuplicates(segs, segLines, add);

  found.sort((a, b) => (a.level === b.level ? a.line - b.line : a.level === 'warn' ? -1 : 1));
  if (found.length <= LINT_CAP) return found;
  const kept = found.slice(0, LINT_CAP);
  kept.push({ line: 0, level: 'note', msg: 'and ' + (found.length - LINT_CAP) + ' more like these' });
  return kept;
}

function lintSeams(segs, segLines, lines, groups, add) {
  const cell = (v) => Math.floor(v / SEAM_MAX);
  const grid = new Map();
  for (const g of groups.values()) {
    const k = cell(g.x) + ':' + cell(g.y);
    const list = grid.get(k);
    if (list) list.push(g); else grid.set(k, [g]);
  }
  const other = (i, e) => groups.get(ptKey(segs[i][2 - e * 2], segs[i][3 - e * 2]));
  const reported = new Set();
  for (const p of groups.values()) {
    if (p.ends.length !== 1) continue; // only an open end can be a near miss
    const { i, e } = p.ends[0];
    const joined = other(i, e).ends; // segments sharing this segment's far end
    let best = null;
    let bestD = SEAM_MAX;
    const gx = cell(p.x);
    const gy = cell(p.y);
    for (let cx = gx - 1; cx <= gx + 1; cx++) {
      for (let cy = gy - 1; cy <= gy + 1; cy++) {
        for (const q of grid.get(cx + ':' + cy) || []) {
          if (q === p) continue;
          const d = Math.hypot(q.x - p.x, q.y - p.y);
          if (d > bestD) continue;
          if (q.ends.every((o) => o.i === i || joined.some((j) => j.i === o.i))) continue;
          best = q;
          bestD = d;
        }
      }
    }
    if (!best) continue;
    const pair = [ptKey(p.x, p.y), ptKey(best.x, best.y)].sort().join('|');
    if (reported.has(pair)) continue;
    reported.add(pair);
    const q = best.ends.find((o) => o.i !== i);
    const a = { line: segLines[i], end: e, x: p.x, y: p.y };
    const b = { line: segLines[q.i], end: q.e, x: best.x, y: best.y };
    const [first, second] = a.line <= b.line ? [a, b] : [b, a];
    const side = (o) => textLine(o.line) + ' (' + (o.end ? 'ends ' : 'starts ') + pt(o.x, o.y) + ')';
    // Move the open end onto a joint; between two open ends move the later line, unless only it is an arc or curve.
    const later = a.line > b.line ? a : b;
    const earlier = later === a ? b : a;
    const mover = best.ends.length > 1 ? a : isCurved(lines, later.line) && !isCurved(lines, earlier.line) ? earlier : later;
    const target = mover === a ? b : a;
    const fix = isCurved(lines, mover.line)
      ? 'make them share one point'
      : 'make ' + textLine(mover.line) + ' ' + (mover.end ? 'end' : 'start') + ' at ' + pt(target.x, target.y);
    add(first.line, 'warn', 'gap of ' + (bestD < 1 ? r2(bestD) : r1(bestD)) + ' units between ' + side(first) + ' and ' + side(second) + ': ' + fix);
  }
}

function lintKinks(segs, segLines, lines, groups, add) {
  for (const g of groups.values()) {
    if (g.ends.length !== 2) continue; // forks and open ends are not bends
    const [m, n] = g.ends;
    const lm = segLines[m.i];
    const ln = segLines[n.i];
    if (lm === ln && isCurved(lines, lm)) continue; // chords of one arc or curve
    const sm = segs[m.i];
    const sn = segs[n.i];
    const ax = sm[2 - m.e * 2];
    const ay = sm[3 - m.e * 2];
    const bx = sn[2 - n.e * 2];
    const by = sn[3 - n.e * 2];
    const ux = ax - g.x;
    const uy = ay - g.y;
    const vx = bx - g.x;
    const vy = by - g.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
    const turn = 180 - deg(Math.acos(cos));
    if (turn <= KINK_DEG || (ax === bx && ay === by)) continue; // a repeated segment is a duplicate, not a bend
    const where = lm === ln
      ? textLine(lm) + ' bends ' + Math.round(turn) + ' degrees at ' + pt(g.x, g.y)
      : textLine(Math.min(lm, ln)) + ' meets ' + textLine(Math.max(lm, ln)) + ' at ' + pt(g.x, g.y) + ' with a ' + Math.round(turn) + ' degree bend';
    // Round the corner with a curve from d units before it to d units after it.
    const d = Math.min(40, lu / 2, lv / 2);
    const q1 = pt(g.x + ux / lu * d, g.y + uy / lu * d);
    const q2 = pt(g.x + vx / lv * d, g.y + vy / lv * d);
    const curve = '"' + KEYWORD[sm[4]] + ' curve ' + q1 + ' ' + pt(g.x, g.y) + ' ' + q2 + '"';
    if (ux * vx < 0) {
      const chordY = ay + (by - ay) * (g.x - ax) / (bx - ax);
      if (g.y < chordY) {
        add(Math.min(lm, ln), 'warn', 'sharp crest: ' + where + ', and the rider takes off there. Round it: stop the lines at ' + q1 + ' and ' + q2 + ' and join them with ' + curve);
      } else {
        add(Math.min(lm, ln), 'note', 'sharp dip: ' + where + '. Dips are forgiving; to keep more speed, stop the lines at ' + q1 + ' and ' + q2 + ' and join them with ' + curve);
      }
    } else {
      add(Math.min(lm, ln), 'warn', 'sharp corner: ' + where + ' and the line folds back on itself, so the rider cannot follow it. Join the two lines with a wide arc or curve instead');
    }
  }
}

function lintStart(track, segs, solid, segLines, line, add) {
  const [sx, sy] = track.start;
  const across = linesAcross(segs, solid, sx, sy, TRAY_HALF);
  // y grows down, so a start written with too large a y sits under the line it was meant for,
  // and the head, 35 units above the tray's line, meets that line within a few ticks.
  const over = across.filter((c) => c.dy <= -config.radius && c.dy >= -START_UNDER);
  if (over.length) {
    const o = over.reduce((a, b) => (b.dy > a.dy ? b : a));
    add(line, 'warn', 'start ' + pt(sx, sy) + ' is ' + r1(-o.dy) + ' units below ' + textLine(segLines[o.i])
      + ' (y grows down: a larger y is lower), so the head hits that line within a few ticks. Put the start 20 units above the line, e.g. start '
      + pt(sx, Math.round(o.ly - 20)));
    return;
  }
  const under = across.filter((c) => c.dy > -config.radius);
  if (under.length === 0) {
    add(line, 'warn', 'start ' + pt(sx, sy) + ' has no solid line under it, so the rider falls until it meets a line or leaves the page. Draw the first line 20 units under the start');
    return;
  }
  const near = under.reduce((a, b) => (b.dy < a.dy ? b : a));
  const fix = 'Put the start 20 units above the line, e.g. start ' + pt(sx, Math.round(near.ly - 20));
  if (near.dy < config.radius) {
    add(line, 'warn', 'start ' + pt(sx, sy) + ' is ' + r1(Math.abs(near.dy)) + ' units ' + (near.dy >= 0 ? 'above' : 'below')
      + ' ' + textLine(segLines[near.i]) + ', so the tray starts inside the line and can ride through it. ' + fix);
  } else if (near.dy > START_DROP) {
    // Free fall onto the line: speed across it on touchdown, against the hard-landing limit.
    const s = segs[near.i];
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
    const fall = Math.sqrt(Math.max(0, track.start[3]) ** 2 + 2 * config.gravity * near.dy);
    const across = Math.abs(track.start[2] * (s[3] - s[1]) - fall * (s[2] - s[0])) / len;
    add(line, across > config.bondBreak * 0.75 ? 'warn' : 'note', 'start ' + pt(sx, sy) + ' is ' + r1(near.dy) + ' units above ' + textLine(segLines[near.i])
      + ', the first solid line under it, so the rider free-falls first and meets it at about ' + r1(across)
      + ' u/t across the line (over ' + config.bondBreak + ' is a hard landing). ' + fix);
  }
}

function lintFlag(track, segs, solid, segLines, line, add) {
  const [fx, fy] = track.flag;
  const across = linesAcross(segs, solid, fx, fy, config.flagRadius);
  let below = null;
  let above = null;
  for (const c of across) {
    if (c.dy >= 0) { if (!below || c.dy < below.dy) below = c; } else if (!above || c.dy > above.dy) above = c;
  }
  if (below && below.dy <= FLAG_BELOW) return;
  const reach = config.flagRadius - config.radius; // tray centre rides `radius` above its line
  if (above && -above.dy <= FLAG_BELOW) {
    if (-above.dy <= reach) return;
    add(line, 'warn', 'flag ' + pt(fx, fy) + ' sits ' + r1(-above.dy) + ' units under ' + textLine(segLines[above.i])
      + ': a rider on that line passes about ' + r1(-above.dy + config.radius) + ' units above the flag and wins only within '
      + config.flagRadius + '. Put the flag 5 to 20 units above the line, e.g. flag ' + pt(fx, Math.round(above.ly - 15)));
    return;
  }
  add(line, 'warn', 'flag ' + pt(fx, fy) + ' has no solid line within ' + FLAG_BELOW + ' units under it'
    + (below ? ' (the nearest, ' + textLine(segLines[below.i]) + ', is ' + r1(below.dy) + ' units down)' : '')
    + ', so the rider can reach it only in the air. Put the flag 5 to 20 units above a line the rider rolls along'
    + (below ? ', e.g. flag ' + pt(fx, Math.round(below.ly - 15)) : ''));
}

function lintDuplicates(segs, segLines, add) {
  const first = new Map();
  const pairs = new Map();
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const a = ptKey(s[0], s[1]);
    const b = ptKey(s[2], s[3]);
    const k = s[4] + '|' + (a < b ? a + '|' + b : b + '|' + a);
    const j = first.get(k);
    if (j === undefined) { first.set(k, i); continue; }
    const pk = segLines[j] + ':' + segLines[i];
    const p = pairs.get(pk);
    if (p) p.count++; else pairs.set(pk, { j, i, count: 1 });
  }
  for (const { j, i, count } of pairs.values()) {
    const what = count === 1 ? 'the segment ' + segText(segs[i]) : count + ' segments';
    const msg = segLines[i] === segLines[j]
      ? textLine(segLines[i]) + ' draws ' + what + ' twice: drop the repeated points; repeats add to the line count'
      : textLine(segLines[i]) + ' repeats ' + what + ' of ' + textLine(segLines[j]) + ': delete the copy; it adds to the line count';
    add(segLines[i], 'note', msg);
  }
}

// ---------- report ----------

// Static checks only, without simulating a ride: the paste box's lint matches report(text).lint exactly.
export function lint(text) {
  const parsed = parseTrack(text);
  const lines = sourceLines(text);
  const { start, flag } = parsed.track;
  const startLine = statementLine(lines, 'start', start[0], start[1]);
  const flagLine = flag ? statementLine(lines, 'flag', flag[0], flag[1]) : 0;
  return { parsed, lint: lintTrack(parsed, lines, startLine, flagLine) };
}

export function report(text, { trace = 0 } = {}) {
  const every = trace >= 1 ? Math.floor(trace) : 0;
  const parsed = parseTrack(text);
  const lines = sourceLines(text);
  const { segs, start, flag } = parsed.track;
  const segLines = parsed.segLines;
  const startLine = statementLine(lines, 'start', start[0], start[1]);
  const flagLine = flag ? statementLine(lines, 'flag', flag[0], flag[1]) : 0;
  const lint = lintTrack(parsed, lines, startLine, flagLine);

  const events = [];
  const path = [];
  const samples = [];
  let nearest = null;
  let seen = 0;
  let riding = false;
  let cx = 0;
  let cy = 0;
  let vx = 0;
  let vy = 0;
  let px = 0;
  let py = 0;
  let contact = -1;
  let before = -1;
  let air = null;      // the airborne stretch in progress: { tick, x, y, line it left, start }
  let prevAir = null;  // the same one tick earlier, so a crash on touchdown still sees its flight
  const vin = [0, 0, 0, 0, 0, 0, 0, 0]; // point velocities going into the current tick
  const spin = [];   // tray angle per ride tick in degrees, unwrapped, so turns add up
  const speeds = []; // tray-centre speed per ride tick, u/t
  let angle = 0;
  let lastLoop = 0;

  const lineOf = (j) => (j >= 0 ? segLines[j] : 0);
  const keep = (ev, speed) => {
    const out = { tick: ev.tick, kind: ev.kind, x: ev.x, y: ev.y };
    for (const k in ev) if (!(k in out) && k !== 'id') out[k] = ev[k];
    let seg = -1;
    if (ev.kind === 'takeoff') seg = before;
    else if (ev.kind === 'land' || ev.kind === 'gap' || ev.kind === 'stall') seg = contact;
    else if (ev.kind === 'pencil') seg = ev.seg;
    else if (ev.kind === 'crash') seg = ev.seg >= 0 ? ev.seg : contact; // logic puts seg on a head hit
    if (seg >= 0) out.line = lineOf(seg);
    if (ev.kind === 'takeoff' || ev.kind === 'land' || ev.kind === 'loop') out.speed = speed;
    if (ev.kind === 'loop') {
      // The logic counts a loop once the tray has crossed four quadrants, about 270 degrees from a
      // level start. The loop began at the last tick the tray was that far behind (260 degrees,
      // allowing for a tilted entry); without one, where it was furthest behind.
      let from = ev.tick;
      let most = 0;
      for (let k = ev.tick - 1; k >= lastLoop; k--) {
        const turned = Math.abs(spin[ev.tick] - spin[k]);
        if (turned > most) {
          most = turned;
          from = k;
        }
        if (turned >= 260) break;
      }
      lastLoop = ev.tick;
      out.entryTick = from;
      out.entrySpeed = speeds[from];
    }
    events.push(out);
  };
  const observe = (s) => {
    const rider = s.rider;
    const t = s.rideTick;
    const x = rider.prevCx;
    const y = rider.prevCy;
    if (t === 0) {
      vx = start[2];
      vy = start[3];
    } else {
      vx = x - cx;
      vy = y - cy;
    }
    cx = x;
    cy = y;
    before = contact;
    contact = -1;
    for (let i = 0; i < 4; i++) if (rider.touching[i] >= 0) { contact = rider.touching[i]; break; }
    prevAir = air;
    if (contact >= 0) air = null;
    else if (!air) air = { tick: t, x, y, line: lineOf(before), start: t === 0 };
    // Tray-centre movement this tick, the measure topSpeed uses (topSpeed is the largest x 60).
    const speed = r1(Math.hypot(vx, vy));
    const pts = rider.pts;
    const a = deg(Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]));
    let turn = a - angle;
    if (turn > 180) turn -= 360; else if (turn < -180) turn += 360;
    spin.push(t === 0 ? a : spin[t - 1] + turn);
    speeds.push(speed);
    angle = a;
    for (const ev of s.events) {
      if (ev.id > seen) {
        seen = ev.id;
        keep(ev, speed);
      }
    }
    if (t === 0 || (x - px) * (x - px) + (y - py) * (y - py) >= PATH_STEP * PATH_STEP) {
      path.push(r1(x), r1(y));
      px = x;
      py = y;
    }
    if (flag) {
      const d = Math.hypot(x - flag[0], y - flag[1]);
      if (!nearest || d < nearest.d) nearest = { d, tick: t, x, y };
    }
    if (every && t % every === 0) samples.push([t, r2(x), r2(y), r2(vx), r2(vy), contact >= 0]);
  };

  // The same steps as logic.runTrack, so the summary is identical.
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  for (let tick = 1; tick <= RUN_TICKS; tick++) {
    ctx.tick = tick;
    ctx.now = tick * 1000 / 60;
    if (riding) {
      const pts = s.rider.pts;
      for (let i = 0; i < 4; i++) {
        vin[i * 2] = pts[i][0] - pts[i][2];
        vin[i * 2 + 1] = pts[i][1] - pts[i][3];
      }
    }
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1 && validateAction(s, 'player-1', { type: 'load', text }, ctx)) {
      seen = s.serial;
      s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
      riding = s.phase === 'playing';
      if (riding) observe(s);
    } else if (riding) {
      observe(s);
    }
    if (isGameOver(s, ctx).over) break;
  }
  const summary = summarize(s);
  if (riding && (path[path.length - 2] !== r1(cx) || path[path.length - 1] !== r1(cy))) path.push(r1(cx), r1(cy));
  if (every && riding && samples[samples.length - 1][0] !== s.rideTick) {
    samples.push([s.rideTick, r2(cx), r2(cy), r2(vx), r2(vy), contact >= 0]);
  }

  // Normal speed going into the final contact, an estimate of what a hard landing removed.
  let impact = 0;
  if (riding) {
    const touching = s.rider.touching;
    for (let i = 0; i < 4; i++) {
      const j = touching[i];
      if (j < 0) continue;
      const g = segs[j];
      const len = Math.hypot(g[2] - g[0], g[3] - g[1]);
      const nx = -(g[3] - g[1]) / len;
      const ny = (g[2] - g[0]) / len;
      const ivx = vin[i * 2] * config.drag;
      const ivy = vin[i * 2 + 1] * config.drag + config.gravity;
      impact = Math.max(impact, Math.abs(ivx * nx + ivy * ny));
    }
  }

  let x0 = start[0];
  let y0 = start[1];
  let x1 = x0;
  let y1 = y0;
  const grow = (x, y) => {
    if (x < x0) x0 = x; else if (x > x1) x1 = x;
    if (y < y0) y0 = y; else if (y > y1) y1 = y;
  };
  if (flag) grow(flag[0], flag[1]);
  for (const g of segs) {
    grow(g[0], g[1]);
    grow(g[2], g[3]);
  }
  for (let i = 0; i < path.length; i += 2) grow(path[i], path[i + 1]);

  const rep = {
    summary,
    lint,
    events,
    nearestFlag: nearest ? { dist: r1(nearest.d), tick: nearest.tick, x: r2(nearest.x), y: r2(nearest.y) } : null,
    trace: samples,
    path,
    bounds: [Math.floor(x0), Math.floor(y0), Math.ceil(x1), Math.ceil(y1)],
  };
  // What the drawing and advice functions need beyond the JSON shape; JSON.stringify skips it.
  rep[GEOMETRY] = {
    segs,
    segLines,
    lines,
    start: startLine ? start : null,
    flag: flagLine ? flag : null,
    // Tray movement in the last tick, as topSpeed measures it.
    endMove: riding ? [vx, vy] : [0, 0],
    // Tray velocity going into the last tick: for a crash, the direction it came in from.
    inVel: riding ? [(vin[0] + vin[2]) / 2 * config.drag, (vin[1] + vin[3]) / 2 * config.drag + config.gravity] : [0, 0],
    endLine: riding ? lineOf(contact) : 0,
    endSeg: riding ? contact : -1,
    flight: riding ? prevAir : null,
    impact,
  };
  return rep;
}

function geometry(rep) {
  const g = rep && rep[GEOMETRY];
  if (!g) throw new TypeError('expected the object returned by report()');
  return g;
}

// ---------- ASCII map ----------

export function asciiMap(rep, { cols = 96, rows = 28 } = {}) {
  const g = geometry(rep);
  const [bx0, by0, bx1, by1] = rep.bounds;
  // A terminal cell is about twice as tall as wide: one row covers two columns' worth of units.
  const unit = Math.max((bx1 - bx0) / cols, (by1 - by0) / (rows * 2), 1);
  const ox = (bx0 + bx1) / 2 - cols * unit / 2;
  const oy = (by0 + by1) / 2 - rows * unit;
  const grid = [];
  for (let r = 0; r < rows; r++) grid.push(new Array(cols).fill(' '));
  const col = (x) => (x - ox) / unit;
  const row = (y) => (y - oy) / (unit * 2);
  const plot = (c, r, ch) => {
    const ci = Math.min(Math.floor(c), cols - 1);
    const ri = Math.min(Math.floor(r), rows - 1);
    if (ci >= 0 && ri >= 0) grid[ri][ci] = ch;
  };
  const line = (xa, ya, xb, yb, ch) => {
    const ca = col(xa);
    const ra = row(ya);
    const cb = col(xb);
    const rb = row(yb);
    const n = Math.ceil(Math.max(Math.abs(cb - ca), Math.abs(rb - ra)) * 2) + 1;
    for (let k = 0; k <= n; k++) plot(ca + (cb - ca) * k / n, ra + (rb - ra) * k / n, ch);
  };
  for (const ch of ['.', '#', '=']) {
    const type = ch === '.' ? 2 : ch === '#' ? 0 : 1;
    for (const s of g.segs) if (s[4] === type) line(s[0], s[1], s[2], s[3], ch);
  }
  const p = rep.path;
  for (let i = 0; i + 3 < p.length; i += 2) line(p[i], p[i + 1], p[i + 2], p[i + 3], 'o');
  if (p.length === 2) plot(col(p[0]), row(p[1]), 'o');
  if (g.start) plot(col(g.start[0]), row(g.start[1]), 'S');
  if (g.flag) plot(col(g.flag[0]), row(g.flag[1]), 'F');
  const end = rep.summary.end;
  // A ride that ends at the flag keeps its F visible; any other ending is marked X. A track
  // with errors never rode, so it has no end point.
  const atFlag = end !== null && end.reason === 'flag';
  const endMark = end !== null && end.reason !== 'invalid' && !atFlag;
  if (endMark) plot(col(end.x), row(end.y), 'X');

  const top = String(Math.round(oy));
  const bottom = String(Math.round(oy + rows * unit * 2));
  const left = String(Math.round(ox));
  const right = String(Math.round(ox + cols * unit));
  const w = Math.max(top.length, bottom.length) + 1;
  const pad = ' '.repeat(w);
  const border = '+' + '-'.repeat(cols) + '+';
  const out = ['map: 1 column = ' + r1(unit) + ' units, 1 row = ' + r1(unit * 2) + ' units, y grows down; corner labels are sheet coordinates'];
  out.push(top.padStart(w - 1) + ' ' + border);
  for (const r of grid) out.push(pad + '|' + r.join('') + '|');
  out.push(bottom.padStart(w - 1) + ' ' + border);
  out.push(pad + left + right.padStart(cols + 2 - left.length));
  out.push('legend: # ink  = speed  . pencil  o ride path  S start  ' + (atFlag ? 'F flag, where the ride ended' : endMark ? 'F flag  X end' : 'F flag'));
  return out.join('\n');
}

// ---------- explain ----------

const ENDING = {
  flag: 'reached the flag',
  timeup: 'survived the full 150 s',
  crash: 'crashed',
  stall: 'stalled',
  offpage: 'left the page',
  invalid: 'did not ride: the track has errors',
};
const FILLER = new Set(['takeoff', 'land', 'boost', 'pencil']);
const TIMELINE_ROWS = 18;
// Parser errors about the whole text; the parser files them under line 1.
const WHOLE_TRACK = new Set(['missing start', 'track text must be a string', 'track text is longer than 131072 characters']);

function direction(vx, vy) {
  const sp = Math.hypot(vx, vy);
  if (sp < config.stallSpeed) return 'almost still';
  const a = Math.round(deg(Math.atan2(vy, Math.abs(vx))));
  const side = vx >= 0 ? 'right' : 'left';
  if (a > 80) return 'straight down';
  if (a < -80) return 'straight up';
  if (Math.abs(a) < 3) return 'level to the ' + side;
  return (a > 0 ? a + ' degrees below level' : -a + ' degrees above level') + ', to the ' + side;
}

function slopeWords(s) {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  if (dx === 0) return 'vertical';
  const a = Math.round(deg(Math.atan(Math.abs(dy) / Math.abs(dx))) * 10) / 10;
  if (a === 0) return 'level';
  return a + ' degrees, rising to the ' + ((dy < 0) === (dx > 0) ? 'right' : 'left');
}

// "3, 7-9, 12" for a list of line numbers, duplicates dropped.
function lineList(nums) {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? sorted[i] + '-' + sorted[j] : String(sorted[i]));
    i = j;
  }
  return parts.join(', ');
}

function timeRow(ticks, time, where, what) {
  return String(ticks).padStart(9) + '  ' + time.padStart(13) + '  ' + where.padEnd(16) + what;
}

function eventRow(ev, air) {
  return timeRow(ev.tick, seconds(ev.tick), 'x ' + Math.round(ev.x) + ' y ' + Math.round(ev.y), describe(ev, air));
}

function runRow(run) {
  const count = (k) => run.filter((ev) => ev.kind === k).length;
  const parts = [];
  if (count('land')) parts.push(plural(count('land'), 'short hop', 'short hops'));
  if (count('boost')) parts.push(plural(count('boost'), 'speed-line boost', 'speed-line boosts'));
  if (count('pencil')) parts.push(plural(count('pencil'), 'pencil line', 'pencil lines') + ' passed');
  if (!parts.length) parts.push(plural(run.length, 'small event', 'small events'));
  const a = run[0];
  const b = run[run.length - 1];
  return timeRow(a.tick + '-' + b.tick, (a.tick / 60).toFixed(2) + '-' + seconds(b.tick), 'x ' + Math.round(a.x) + '..' + Math.round(b.x), parts.join(', '));
}

// Timeline rows. Key moments (the start, flights of FLIGHT_TICKS or more, which include every
// counted gap, loops, gaps and the ending) always get a row of their own. Short hops, boosts and
// pencil passes between them are filler: a run of up to 3 is listed, a longer run is one summary
// row, and every run becomes one row when the timeline is too long.
function timeline(events) {
  const keyAir = new Map(); // filler kinds that are key moments; a landing maps to its ticks in the air
  let lastTakeoff = null;
  for (const ev of events) {
    if (ev.kind === 'takeoff') {
      lastTakeoff = ev;
    } else if (ev.kind === 'land' && lastTakeoff) {
      if (ev.tick - lastTakeoff.tick >= FLIGHT_TICKS) {
        keyAir.set(lastTakeoff, 0);
        keyAir.set(ev, ev.tick - lastTakeoff.tick);
      }
      lastTakeoff = null;
    }
  }
  if (lastTakeoff) keyAir.set(lastTakeoff, 0); // the flight the ride ended in
  const parts = [];
  for (const ev of events) {
    if (FILLER.has(ev.kind) && !keyAir.has(ev)) {
      const last = parts[parts.length - 1];
      if (last && last.run) last.run.push(ev); else parts.push({ run: [ev] });
    } else {
      parts.push({ key: ev });
    }
  }
  const build = (coarse) => {
    const rows = [];
    for (const p of parts) {
      if (p.key) rows.push(eventRow(p.key, keyAir.get(p.key)));
      else if (p.run.length === 1 || (!coarse && p.run.length <= 3)) for (const ev of p.run) rows.push(eventRow(ev));
      else rows.push(runRow(p.run));
    }
    return rows;
  };
  const rows = build(false);
  return rows.length <= TIMELINE_ROWS ? rows : build(true);
}

function describe(ev, air) {
  const on = ev.line ? ' ' + textLine(ev.line) : '';
  switch (ev.kind) {
    case 'ride': return 'start';
    case 'takeoff': return 'takeoff from' + (on || ' a line') + ' at ' + ev.speed + ' u/t';
    case 'land': return 'land on' + (on || ' a line') + (air ? ' after ' + air + ' ticks in the air' : '') + ', impact ' + ev.impact + ' u/t, then ' + ev.speed + ' u/t';
    case 'loop': return 'loop ' + ev.n + ' at ' + ev.speed + ' u/t, entered at ' + ev.entrySpeed + ' u/t (tick ' + ev.entryTick + ')';
    case 'gap': return 'gap ' + ev.n + ' (' + Math.abs(ev.dx) + ' units across, onto' + on + ')';
    case 'boost': return 'speed-line boost';
    case 'pencil': return 'passed pencil' + on;
    default: return ev.kind + (ev.detail ? ': ' + ev.detail : '') + (on ? ' (' + on.trim() + ')' : '');
  }
}

// A start 20 units above a point 20 units into the first solid line, for a track without one.
function startHint(g) {
  const i = g.segs.findIndex((s) => s[4] !== 2);
  if (i < 0) return ' 20 units above the first ink line, e.g. "start 200 200" over a line from 190 220';
  const s = g.segs[i];
  const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
  const x = s[0] + (s[2] - s[0]) / len * Math.min(20, len / 2);
  const ly = yAt(s, x);
  return ', e.g. "start ' + Math.round(x) + ' ' + Math.round((ly === null ? Math.min(s[1], s[3]) : ly) - 20) + '", 20 units above the start of ' + textLine(g.segLines[i]);
}

function errorWords(e, g) {
  if (e.msg === 'missing start') return 'no start statement: the track needs one' + startHint(g);
  if (WHOLE_TRACK.has(e.msg)) return 'whole track: ' + e.msg;
  return textLine(e.line) + ': ' + e.msg;
}

export function explain(rep) {
  const g = geometry(rep);
  const sum = rep.summary;
  const end = sum.end;
  const reason = end ? end.reason : 'none';
  const drawn = g.segs.length > 0 || rep.path.length > 2;
  const out = [];
  const name = sum.track.name ? '"' + sum.track.name + '"' : 'the track';
  if (reason === 'invalid') {
    out.push('Verdict: ' + name + ' has errors, so the ride never started. '
      + (drawn ? 'The map below shows only the shapes that parsed.' : 'Nothing parsed that can be drawn.'));
  } else {
    out.push('Verdict: ' + name + ' ' + (ENDING[reason] || reason)
      + (reason === 'crash' ? ' (' + end.detail + ')' : '') + ' at tick ' + end.tick + ' (' + seconds(end.tick) + '), x ' + num(end.x) + ' y ' + num(end.y) + '.');
  }
  out.push('Summary: ' + JSON.stringify(sum));

  const steps = [];
  const alternative = [];
  if (reason === 'invalid') {
    out.push('', 'Errors:');
    for (const e of sum.errors) out.push('  ' + errorWords(e, g));
    const first = sum.errors[0];
    if (first.msg === 'missing start') steps.push('Add a start statement' + startHint(g) + ', then run again.');
    else if (WHOLE_TRACK.has(first.msg)) steps.push('Fix the whole-track error first (' + first.msg + '), then run again.');
    else steps.push('Fix ' + textLine(first.line) + ' first (' + first.msg + '), then run again; later errors often go away with it.'
      + (sum.errors.length >= MAX_ERRORS ? ' The parser stops after ' + MAX_ERRORS + ' errors, so more may show up once these are fixed.' : ''));
  } else {
    out.push('', 'Timeline (tick, time, tray centre, event; speed = tray-centre movement per tick, u/t, as topSpeed / 60):');
    out.push(...timeline(rep.events));
    const pencil = rep.events.filter((ev) => ev.kind === 'pencil');
    if (pencil.length) {
      out.push('Pencil passed: ' + sum.stats.pencilPassed + ' of ' + plural(sum.track.pencil, 'pencil line', 'pencil lines')
        + ', drawn on text ' + (new Set(pencil.map((ev) => ev.line)).size === 1 ? 'line ' : 'lines ') + lineList(pencil.map((ev) => ev.line)) + '.');
    }
    const [vx, vy] = g.endMove;
    const sp = Math.hypot(vx, vy);
    out.push('', 'Speed at the end: ' + r1(sp) + ' u/t (' + r1(sp * 60) + ' u/s; topSpeed ' + sum.stats.topSpeed + '), ' + direction(vx, vy) + '.');
    out.push(...flagWords(rep, g, alternative));
    out.push(...endWords(rep, g, steps));
    out.push('', 'Challenges:');
    for (const card of evaluate(sum)) {
      out.push('  ' + (card.pass ? 'PASS ' : 'MISS ') + CHALLENGES.find((c) => c.id === card.id).title + ': ' + card.detail);
    }
  }

  if (rep.lint.length) {
    out.push('', 'Lint (static checks; warn = likely to break the ride):');
    for (const l of rep.lint) out.push('  ' + l.level + (l.line ? ', ' + textLine(l.line) : '') + ': ' + l.msg);
    const warn = rep.lint.find((l) => l.level === 'warn');
    if (warn) steps.push('Fix the lint warning' + (warn.line ? ' on ' + textLine(warn.line) : '') + ': ' + warn.msg + '.');
  }
  steps.push(...alternative);

  if (drawn) out.push('', asciiMap(rep, { cols: 64, rows: 13 }));
  if (!steps.length) steps.push('Nothing to fix: keep this text as the baseline and change one thing at a time.');
  out.push('', 'Next:');
  steps.slice(0, 2).forEach((s, i) => out.push('  ' + (i + 1) + '. ' + s));
  return out.join('\n');
}

function flagWords(rep, g, steps) {
  const sum = rep.summary;
  if (!g.flag) return ['Flag: none, so the ride can only win by surviving 150 s.'];
  const near = rep.nearestFlag;
  if (sum.end.reason === 'flag') return [];
  const dx = near.x - g.flag[0];
  const dy = near.y - g.flag[1];
  const parts = [];
  if (Math.abs(dy) >= 1) parts.push(Math.round(Math.abs(dy)) + ' units ' + (dy < 0 ? 'above' : 'below'));
  if (Math.abs(dx) >= 1) parts.push(Math.round(Math.abs(dx)) + ' units ' + (dx < 0 ? 'left of' : 'right of'));
  const words = ['Flag ' + pt(g.flag[0], g.flag[1]) + ': not reached. Closest approach ' + near.dist + ' units at tick ' + near.tick
    + ' (' + seconds(near.tick) + '), passing ' + (parts.length ? parts.join(' and ') : 'at') + ' the flag; a win needs ' + config.flagRadius + ' or less.'];
  const st = g.start;
  if (Math.hypot(near.x - st[0], near.y - st[1]) >= 100) {
    steps.push('Or keep the ride and move the flag onto its path: "flag ' + Math.round(near.x) + ' ' + Math.round(near.y)
      + '" is where the tray centre was at tick ' + near.tick + '.');
  }
  return words;
}

// What went wrong at the end of a lost ride, with the first next step; nothing for a win.
function endWords(rep, g, steps) {
  const end = rep.summary.end;
  if (end.reason === 'flag' || end.reason === 'timeup') return [];
  const out = [''];
  const at = 'x ' + Math.round(end.x) + ' y ' + Math.round(end.y);
  const flight = g.flight;
  const fell = flight ? Math.round(end.y - flight.y) : 0;
  const left = flight && flight.line ? textLine(flight.line) : 'a line';
  const flightWords = flight
    ? ' It had been in the air for ' + (end.tick - flight.tick) + ' ticks since ' + (flight.start ? 'the start' : 'leaving ' + left)
      + ' at x ' + Math.round(flight.x) + ' y ' + Math.round(flight.y) + (fell > 0 ? ' and fell ' + fell + ' units.' : '.')
    : '';
  const [vx, vy] = g.inVel;
  const fallAngle = Math.round(deg(Math.atan2(vy, Math.abs(vx))));
  const endLine = textLine(g.endLine);
  const seg = g.endSeg >= 0 ? g.segs[g.endSeg] : null;

  if (end.reason === 'crash' && end.detail.startsWith('head hit')) {
    const line = rep.events[rep.events.length - 1].line;
    out.push('Crash: the head hit ' + textLine(line) + ' ("' + g.lines[line - 1] + '") at ' + at + '.' + flightWords);
    if (flight && fell > 200) {
      steps.push('Give the rider a slope to ride down instead of a ' + fell + '-unit fall: from where it ' + (flight.start ? 'starts' : 'left ' + left) + ' (x ' + Math.round(flight.x)
        + ' y ' + Math.round(flight.y) + '), continue with ink sloping down 30 to 40 degrees until it meets ' + textLine(line)
        + '. Onto flat ink, a fall of more than about 750 units is a hard landing even when the tray stays level.');
    } else {
      steps.push('Give the head room: keep ' + textLine(line) + ' at least 45 units from the path near ' + at + ', or move it so the rider meets it tray first.');
    }
  } else if (end.reason === 'crash' && end.detail === 'hard landing') {
    out.push('Crash: hard landing on ' + endLine + ' at ' + at + '. About ' + r1(g.impact) + ' u/t of speed went into the line; the limit is '
      + config.bondBreak + ' u/t. The rider came in ' + direction(vx, vy) + '.' + flightWords);
    steps.push('Make ' + endLine + ' follow the flight: slope it about ' + Math.max(10, Math.min(fallAngle, 60))
      + ' degrees down towards the ' + (vx >= 0 ? 'right' : 'left') + ' where the rider lands, so less speed goes across it' + (fell > 300 ? ', or shorten the ' + fell + '-unit fall.' : '.'));
  } else if (end.reason === 'crash') {
    out.push('Crash: the tray flipped at ' + at + (seg ? ' on ' + endLine + ' (' + slopeWords(seg) + ')' : '') + ': the seat stayed below the tray line for '
      + config.flipTicks + ' ticks.');
    steps.push('Smooth the track before ' + at + ': a sharp bend or a steep wall there turns the tray over. Use an arc or curve with a radius of 100 units or more.');
  } else if (end.reason === 'stall') {
    out.push('Stall at ' + at + (seg ? ' on ' + endLine + ', which is ' + slopeWords(seg) : ' in the air')
      + '. The tray centre moved under ' + config.stallSpeed + ' u/t for ' + config.stallTicks + ' ticks.');
    steps.push('Add speed before ' + at + ': make the run-up steeper, or turn the last 200 units before it into a speed line'
      + (seg ? ' (change "ink" to "speed" on ' + endLine + ' or the statement before it)' : '') + '. A line only lifts the rider a little below the height it last had.');
  } else {
    const edge = end.x < 0 ? 'left' : end.x > 12000 ? 'right' : end.y < 0 ? 'top' : 'bottom';
    out.push('Off the page through the ' + edge + ' edge at ' + at + '.' + flightWords);
    if (edge !== 'bottom') {
      steps.push('Keep the ride inside the sheet (x 0..12000, y 0..6000): end the track with a flag or a rise before the ' + edge + ' edge.');
    } else if (flight) {
      steps.push('The rider left ' + (flight.line ? left : 'the track') + ' at x ' + Math.round(flight.x) + ' y ' + Math.round(flight.y)
        + ' and never landed again: extend the track past that point, or draw a landing line under the flight that slopes down along it.');
    } else {
      steps.push('Draw a line under the path before x ' + Math.round(end.x) + ' so the rider has something to ride on.');
    }
  }
  return out;
}

// ---------- SVG ----------

// Game colours from design/style.md; the ride path is a blue that stands apart from ink and speed.
const COLOURS = { paper: '#f6f1e3', ink: '#1d2340', speed: '#ff7a1a', pencil: '#7d838f', path: '#3d7cc9', mark: '#2f8f4e', end: '#b8322a', flag: '#e58b86' };

// Characters XML 1.0 forbids (C0 controls except tab, LF and CR; U+FFFE and U+FFFF; lone
// surrogates) are dropped; a track name or author may carry them past the parser.
const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function xml(s) {
  return String(s).replace(XML_FORBIDDEN, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function toSvg(rep) {
  const g = geometry(rep);
  const [bx0, by0, bx1, by1] = rep.bounds;
  const w = Math.max(bx1 - bx0, 200);
  const h = Math.max(by1 - by0, 200);
  const pad = Math.max(w, h) * 0.04;
  const vw = w + pad * 2;
  const vh0 = h + pad * 2;
  // At most 1200 px wide and 900 px tall; k is sheet units per pixel.
  const k = Math.max(vw / 1200, vh0 / 900);
  const caption = 26 * k;
  const vx0 = (bx0 + bx1) / 2 - vw / 2;
  const vy0 = (by0 + by1) / 2 - vh0 / 2;
  const vh = vh0 + caption;
  const n = (v) => num(v);
  const px = (p) => n(p * k);
  const out = [];
  out.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(vw / k) + '" height="' + Math.round(vh / k)
    + '" viewBox="' + n(vx0) + ' ' + n(vy0) + ' ' + n(vw) + ' ' + n(vh) + '">');
  const sum = rep.summary;
  const name = sum.track.name || 'Inkslide track';
  out.push('<title>' + xml(name) + '</title>');
  out.push('<rect x="' + n(vx0) + '" y="' + n(vy0) + '" width="' + n(vw) + '" height="' + n(vh) + '" fill="' + COLOURS.paper + '"/>');

  const style = [
    { type: 2, colour: COLOURS.pencil, width: 1.5, extra: ' stroke-dasharray="' + px(6) + ' ' + px(4) + '"' },
    { type: 0, colour: COLOURS.ink, width: 3, extra: '' },
    { type: 1, colour: COLOURS.speed, width: 3.5, extra: '' },
  ];
  for (const st of style) {
    let d = '';
    let lx = NaN;
    let ly = NaN;
    for (const s of g.segs) {
      if (s[4] !== st.type) continue;
      if (s[0] !== lx || s[1] !== ly) d += 'M' + n(s[0]) + ' ' + n(s[1]);
      d += 'L' + n(s[2]) + ' ' + n(s[3]);
      lx = s[2];
      ly = s[3];
    }
    if (d) {
      out.push('<path d="' + d + '" fill="none" stroke="' + st.colour + '" stroke-width="' + px(st.width)
        + '" stroke-linecap="round" stroke-linejoin="round"' + st.extra + '/>');
    }
  }
  const p = rep.path;
  if (p.length >= 4) {
    let pts = '';
    for (let i = 0; i < p.length; i += 2) pts += (i ? ' ' : '') + n(p[i]) + ',' + n(p[i + 1]);
    out.push('<polyline points="' + pts + '" fill="none" stroke="' + COLOURS.path + '" stroke-width="' + px(2)
      + '" stroke-dasharray="' + px(2) + ' ' + px(3) + '" stroke-linecap="round" opacity="0.9"/>');
  }

  const label = (x, y, text, colour) => out.push('<text x="' + n(x + 8 * k) + '" y="' + n(y - 8 * k) + '" font-family="Trebuchet MS, Verdana, sans-serif" font-size="'
    + px(13) + '" font-weight="bold" fill="' + colour + '">' + xml(text) + '</text>');
  const cross = (x, y, r, colour) => out.push('<path d="M' + n(x - r) + ' ' + n(y - r) + 'L' + n(x + r) + ' ' + n(y + r) + 'M' + n(x - r) + ' ' + n(y + r)
    + 'L' + n(x + r) + ' ' + n(y - r) + '" stroke="' + colour + '" stroke-width="' + px(3) + '" stroke-linecap="round"/>');
  for (const ev of rep.events) {
    if (ev.kind === 'loop' || ev.kind === 'gap') {
      out.push('<circle cx="' + n(ev.x) + '" cy="' + n(ev.y) + '" r="' + px(7) + '" fill="none" stroke="' + COLOURS.mark + '" stroke-width="' + px(2.5) + '"/>');
      label(ev.x, ev.y, ev.kind + ' ' + ev.n, COLOURS.mark);
    }
  }
  if (g.start) {
    out.push('<circle cx="' + n(g.start[0]) + '" cy="' + n(g.start[1]) + '" r="' + px(7) + '" fill="' + COLOURS.paper + '" stroke="' + COLOURS.ink + '" stroke-width="' + px(2.5) + '"/>');
    label(g.start[0], g.start[1], 'start', COLOURS.ink);
  }
  if (g.flag) {
    const [fx, fy] = g.flag;
    out.push('<path d="M' + n(fx) + ' ' + n(fy) + 'V' + n(fy - 34 * k) + '" stroke="' + COLOURS.ink + '" stroke-width="' + px(2.5) + '"/>');
    out.push('<path d="M' + n(fx) + ' ' + n(fy - 34 * k) + 'L' + n(fx + 22 * k) + ' ' + n(fy - 27 * k) + 'L' + n(fx) + ' ' + n(fy - 20 * k)
      + 'Z" fill="' + COLOURS.flag + '" stroke="' + COLOURS.ink + '" stroke-width="' + px(1.5) + '"/>');
  }
  const end = sum.end;
  if (end && end.reason !== 'invalid') {
    if (end.reason === 'crash' || end.reason === 'offpage' || end.reason === 'stall') {
      cross(end.x, end.y, 8 * k, COLOURS.end);
      label(end.x, end.y, end.reason, COLOURS.end);
    } else {
      out.push('<circle cx="' + n(end.x) + '" cy="' + n(end.y) + '" r="' + px(6) + '" fill="' + COLOURS.mark + '"/>');
    }
  }

  const verdict = end && end.reason !== 'invalid'
    ? name + ': ' + (ENDING[end.reason] || end.reason) + (end.reason === 'crash' ? ' (' + end.detail + ')' : '') + ' at ' + sum.stats.time + ' s, '
      + plural(sum.stats.loops, 'loop', 'loops') + ', ' + plural(sum.stats.gaps, 'gap', 'gaps') + ', ' + plural(sum.stats.lines, 'line', 'lines')
    : name + ': ' + ENDING.invalid;
  out.push('<text x="' + n(vx0 + 12 * k) + '" y="' + n(vy0 + vh - 9 * k) + '" font-family="Trebuchet MS, Verdana, sans-serif" font-size="' + px(14)
    + '" fill="' + COLOURS.ink + '">' + xml(verdict) + '</text>');
  out.push('</svg>');
  return out.join('\n') + '\n';
}

// ---------- reply extraction ----------

// Keywords match case-insensitively so a capitalized keyword is still extracted and reported by parseTrack.
const STATEMENT = /^(?:inkslide[ \t]+\d|(?:name|author)[ \t]+\S|(?:start|flag|ink|speed|pencil)[ \t]+(?:arc[ \t]|curve[ \t]|[-+.\d])|#)/i;
const START = /^[ \t]*start[ \t]+[-+.\d]/i;
const QUOTE = /^[ \t]*>[ \t]?/;
const BULLET = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

const isStatement = (line) => {
  const t = line.replace(/^[ \t]+|[ \t]+$/g, '');
  return t === '' || STATEMENT.test(t);
};
const isBlank = (line) => /^[ \t]*$/.test(line);
const weight = (lines) => lines.filter((l) => !isBlank(l)).length;

function trimBlank(lines) {
  let a = 0;
  let b = lines.length;
  while (a < b && isBlank(lines[a])) a++;
  while (b > a && isBlank(lines[b - 1])) b--;
  return lines.slice(a, b);
}

// The last run of statement lines holding a start, read raw, as a quote or as a list. A run that
// ends later wins: a reply that corrects itself puts the fixed track last.
function statementRun(lines) {
  const variants = [
    (l) => l,
    (l) => (QUOTE.test(l) ? l.replace(QUOTE, '') : isBlank(l) ? '' : null),
    (l) => (BULLET.test(l) ? l.replace(BULLET, '') : isBlank(l) ? '' : null),
  ];
  let best = null;
  let bestEnd = -1;
  for (const strip of variants) {
    let run = [];
    const close = (end) => {
      const r = trimBlank(run);
      if (r.some((l) => START.test(l)) && (end > bestEnd || (end === bestEnd && weight(r) > weight(best)))) {
        best = r;
        bestEnd = end;
      }
      run = [];
    };
    lines.forEach((raw, i) => {
      const l = strip(raw);
      if (l !== null && isStatement(l)) run.push(l);
      else close(i);
    });
    close(lines.length);
  }
  return best;
}

export function extractTrack(reply) {
  if (typeof reply !== 'string') return '';
  const lines = reply.split('\n').map((l) => l.replace(/\r$/, ''));
  if (lines.some((l) => START.test(l)) && lines.every(isStatement)) return reply;

  // The last fenced block with a start statement: a reply that corrects itself puts the fixed
  // track last. Blocks without a start (shell commands, snippets) are skipped.
  let block = null;
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]);
    if (!open) continue;
    const mark = open[1];
    const closing = new RegExp('^[ \\t]*' + (mark[0] === '`' ? '`' : '~') + '{' + mark.length + ',}[ \\t]*$');
    let j = i + 1;
    while (j < lines.length && !closing.test(lines[j])) j++;
    const body = trimBlank(lines.slice(i + 1, j));
    if (body.some((l) => START.test(l))) block = body;
    i = j;
  }
  // A wrapper fence around prose and an inner fence: extract again from its body.
  if (block && block.some((l) => FENCE.test(l))) return extractTrack(block.join('\n'));
  if (block && !block.every(isStatement)) {
    // Prose around the track inside one fence: keep the first to the last statement line, so a
    // mistyped statement between them still reaches the parser instead of vanishing.
    const shaped = block.map((l) => !isBlank(l) && isStatement(l));
    block = block.slice(shaped.indexOf(true), shaped.lastIndexOf(true) + 1);
  }
  const found = block || statementRun(lines);
  return found ? found.join('\n') : '';
}
