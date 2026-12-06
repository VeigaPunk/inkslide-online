// Inkslide agent brief checks: every recipe rides to what its note promises, every
// number the brief quotes matches logic.js, and the brief stays paste-sized.
//
// Run from the game directory:
//   node tests/brief.mjs
//
// One line per check; the last line is the PASS/FAIL count. Exit 1 on any failure.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LIMITS, SHEET, applyAction, config, isGameOver, meta, newRide, parseTrack, runTrack, setup, summarize } from '../logic.js';
import { CHALLENGES, evaluate } from '../src/challenges.js';
import { FORMAT_SPEC, PHYSICS_RULES, RECIPES, agentBrief } from '../src/prompt.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BRIEF_BUDGET = 8800;

let passed = 0;
let failed = 0;

function oneLine(value) {
  return String(value).replace(/\s*\n\s*/g, ' ');
}

function check(name, fn) {
  try {
    const detail = fn();
    passed++;
    console.log(`PASS ${name}${detail ? ' — ' + oneLine(detail) : ''}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name} — ${oneLine(error instanceof Error ? error.message : error)}`);
  }
}

function expectEqual(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${expected}, got ${actual}`);
}

// The first capture of `re` in `text`, as a number.
function quoted(text, re) {
  const m = text.match(re);
  if (!m) throw new Error(`text does not contain ${re}`);
  return Number(m[1]);
}

function ended(summary) {
  return `${summary.end.reason} at ${summary.stats.time} s, ${summary.stats.lines} lines, loops ${summary.stats.loops}, gaps ${summary.stats.gaps}`;
}

// Step a ride tick by tick, as runTrack does, and keep every event and the tray-centre speed.
function rideWithEvents(text) {
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  const events = [];
  const samples = [];
  let seen = 0;
  for (let tick = 1; tick <= 10000; tick++) {
    ctx.tick = tick;
    ctx.now = tick * 1000 / 60;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1) s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    for (const e of s.events) {
      if (e.id > seen) {
        seen = e.id;
        events.push(e);
      }
    }
    if (s.rider) {
      const p = s.rider.pts;
      const vx = (p[0][0] + p[1][0] - p[0][2] - p[1][2]) / 2;
      const vy = (p[0][1] + p[1][1] - p[0][3] - p[1][3]) / 2;
      samples.push({ t: s.rideTick, x: (p[0][0] + p[1][0]) / 2, y: (p[0][1] + p[1][1]) / 2, v: Math.sqrt(vx * vx + vy * vy) });
    }
    if (isGameOver(s, ctx).over) break;
  }
  return { events, samples };
}

const recipe = id => RECIPES.find(r => r.id === id);
const statementLines = text => text.split('\n').filter(l => l.trim() && !l.startsWith('#'));

// (1) Every recipe parses, rides to the flag, and matches the counts its note quotes.
for (const r of RECIPES) {
  check(`recipe ${r.id} rides as its note says`, () => {
    const parsed = parseTrack(r.track);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const s = runTrack(r.track);
    expectEqual(s.end.reason, 'flag', 'end reason');
    if (/at ([\d.]+) s\b/.test(r.note)) expectEqual(s.stats.time, quoted(r.note, /at ([\d.]+) s\b/), 'time');
    expectEqual(s.stats.lines, quoted(r.note, /(\d+) lines/), 'lines');
    for (const [re, key] of [[/(\d+) loops?[,.]/, 'loops'], [/(\d+) gaps?[,.]/, 'gaps'], [/(\d+) pencil passed/, 'pencilPassed']]) {
      expectEqual(s.stats[key], re.test(r.note) ? quoted(r.note, re) : 0, key);
    }
    return ended(s);
  });
}

check('run-in: the line count without the pencil zigzag is as quoted', () => {
  const r = recipe('run-in');
  const noPencil = r.track.split('\n').filter(l => !l.startsWith('pencil')).join('\n');
  const s = runTrack(noPencil);
  expectEqual(s.stats.lines, quoted(r.note, /\((\d+) without the pencil\)/), 'lines without pencil');
  expectEqual(s.end.reason, 'flag', 'end reason');
  expectEqual(quoted(r.note, /whose (\d+) segments all cross/), runTrack(r.track).stats.pencilPassed, 'zigzag segments crossed');
  return ended(s);
});

check('run-in passes Pencil Gallery', () => {
  const card = evaluate(runTrack(recipe('run-in').track)).find(c => c.id === 'pencil-gallery');
  if (!card.pass) throw new Error(card.detail);
  return card.detail;
});

check('gap: lip speed and flight length are as quoted', () => {
  const r = recipe('gap');
  const { events, samples } = rideWithEvents(r.track);
  const gap = events.find(e => e.kind === 'gap');
  if (!gap) throw new Error('no gap event');
  expectEqual(Math.round(gap.dx / 10) * 10, quoted(r.note, /flies (\d+) units/), 'flight (dx to the nearest 10)');
  const lipX = quoted(r.note, /lip at \((\d+), \d+\)/);
  const atLip = samples.find(p => p.x >= lipX);
  expectEqual(Math.round(atLip.v), quoted(r.note, /at about (\d+) u\/t/), 'speed at the lip');
  return `dx ${gap.dx}, ${atLip.v.toFixed(2)} u/t at x ${lipX}`;
});

check('loop passes Loop and Leap', () => {
  const card = evaluate(runTrack(recipe('loop').track)).find(c => c.id === 'loop-and-leap');
  if (!card.pass) throw new Error(card.detail);
  return card.detail;
});

check('loop: geometry in the note matches the track', () => {
  const r = recipe('loop');
  const [cx, cy] = r.note.match(/cx cy = (\d+) (\d+)/).slice(1).map(Number);
  const radius = quoted(r.note, /radius (\d+)/);
  const lines = statementLines(r.track);
  const arc = lines.find(l => l.startsWith('ink arc')).split(' ').slice(2).map(Number);
  const leadNums = lines[1].split(' ').slice(1).map(Number);
  const catchNums = lines.find(l => l.startsWith(`ink ${cx - 80} ${cy + 300} `)).split(' ').slice(1).map(Number);
  expectEqual(JSON.stringify(arc), JSON.stringify([cx, cy, radius, 90, -205]), 'arc');
  expectEqual(`${leadNums.at(-2)} ${leadNums.at(-1)}`, `${cx - 130} ${cy + 85}`, 'lead end');
  expectEqual(leadNums.at(-1), leadNums.at(-3), 'lead ends level');
  expectEqual(catchNums.at(-1), catchNums.at(-3), 'catch ends level');
  return `arc ${arc.join(' ')}`;
});

// The loop block of the recipe, scaled by r / 100 about its centre (the flag keeps its height
// above the run-out), with a 600-unit level lead
// ridden from a start speed of v; returns the ride, the speed at the end of the lead and the
// longest flight between first touching the arc and the loop being counted.
function scaledLoop(radius, v) {
  const r = recipe('loop');
  const [cx, cy] = r.note.match(/cx cy = (\d+) (\d+)/).slice(1).map(Number);
  const k = radius / quoted(r.note, /radius (\d+)/);
  const lines = statementLines(r.track);
  const round = n => Math.round(n * 100) / 100;
  const scale = (x, y) => `${round(cx + (x - cx) * k)} ${round(cy + (y - cy) * k)}`;
  const lead = lines[1].split(' ').slice(1).map(Number);
  const [ex, ey] = scale(lead.at(-2), lead.at(-1)).split(' ').map(Number);
  const catchPts = lines[3].split(' ').slice(1).map(Number);
  const flag = lines[4].split(' ').slice(1).map(Number);
  const pts = [];
  for (let i = 0; i < catchPts.length; i += 2) pts.push(scale(catchPts[i], catchPts[i + 1]));
  const text = [
    `start ${round(ex - 580)} ${round(ey - 20)} ${v} 0`,
    `ink ${round(ex - 600)} ${ey} ${ex} ${ey}`,
    `ink arc ${cx} ${cy} ${radius} 90 -205`,
    `ink ${pts.join(' ')}`,
    `flag ${scale(flag[0], flag[1]).split(' ')[0]} ${round(Number(pts.at(-1).split(' ')[1]) - (catchPts.at(-1) - flag[1]))}`,
  ].join('\n');
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  let entry = null;
  let onArc = false;
  let looped = false;
  let air = 0;
  let longestFlight = 0;
  let seen = 0;
  for (let tick = 1; tick <= 10000; tick++) {
    ctx.tick = tick;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1) s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    for (const e of s.events) {
      if (e.id > seen) {
        seen = e.id;
        if (e.kind === 'loop') looped = true;
      }
    }
    const p = s.rider.pts;
    if (entry === null && (p[0][0] + p[1][0]) / 2 >= ex - 1) {
      entry = Math.hypot((p[0][0] + p[1][0] - p[0][2] - p[1][2]) / 2, (p[0][1] + p[1][1] - p[0][3] - p[1][3]) / 2);
    }
    if (!looped && entry !== null) {
      const touch = s.rider.touching.find(i => i >= 0);
      if (touch !== undefined && touch >= 1) onArc = true;
      air = touch === undefined ? air + 1 : 0;
      if (onArc) longestFlight = Math.max(longestFlight, air);
    }
    if (isGameOver(s, ctx).over) break;
  }
  return { summary: summarize(s), entry, longestFlight };
}

// A clean loop: flag, loop and gap, and the rider never drops off the arc for more than 8 ticks.
function cleanLoop(radius, v) {
  const run = scaledLoop(radius, v);
  const s = run.summary;
  return { ...run, ok: s.end.reason === 'flag' && s.stats.loops >= 1 && s.stats.gaps >= 1 && run.longestFlight <= 8 };
}

check('loop: every quoted speed at the end of the lead gives a clean loop, a gap and the flag', () => {
  const r = recipe('loop');
  const [lo, hi] = r.note.match(/works at (\d+) to (\d+) u\/t at the lead's end/).slice(1).map(Number);
  const radius = quoted(r.note, /radius (\d+)/);
  const bad = [];
  const tried = [];
  for (let v = 8; v <= 20; v++) {
    const run = cleanLoop(radius, v);
    if (run.entry < lo - 0.5 || run.entry > hi + 0.5) continue;
    tried.push(run.entry);
    if (!run.ok) bad.push(`${run.entry.toFixed(1)} u/t: ${ended(run.summary)}, longest flight ${run.longestFlight}`);
  }
  if (bad.length) throw new Error(bad.join('; '));
  if (Math.min(...tried) > lo + 0.5 || Math.max(...tried) < hi) throw new Error(`tested only ${tried.map(t => t.toFixed(1)).join(', ')}`);
  return `${tried.length} speeds from ${Math.min(...tried).toFixed(1)} to ${Math.max(...tried).toFixed(1)} u/t`;
});

check('loop: scaled by r / 100, every quoted radius loops cleanly across the quoted speeds', () => {
  const m = recipe('loop').note.match(/radii (\d+) to (\d+) need (\d+) to (\d+)\./);
  if (!m) throw new Error('scaling sentence changed');
  const [r0, r1, lo, hi] = m.slice(1).map(Number);
  const bad = [];
  let rides = 0;
  for (let radius = r0; radius <= r1; radius += 5) {
    for (let v = 14; v <= 20; v++) {
      const run = cleanLoop(radius, v);
      if (run.entry < lo || run.entry > hi + 0.5) continue;
      rides++;
      if (!run.ok) bad.push(`r ${radius} at ${run.entry.toFixed(1)} u/t: ${ended(run.summary)}, longest flight ${run.longestFlight}`);
    }
  }
  if (bad.length) throw new Error(bad.join('; '));
  return `${rides} rides, radii ${r0}..${r1} step 5`;
});

check('loop: the hole is as quoted, the arc sweep counts a loop, and a closed circle crashes on the head', () => {
  const r = recipe('loop');
  const lead = statementLines(r.track)[1].split(' ').map(Number);
  const arc = statementLines(r.track)[2].split(' ').slice(2).map(Number);
  expectEqual(arc[0] - lead.at(-2), quoted(r.note, /The (\d+)-unit hole is deliberate/), 'hole from lead end to arc centre x');
  expectEqual(Math.abs(arc[4] - arc[3]), quoted(PHYSICS_RULES, /a (\d+)-degree arc can give one/), 'arc sweep');
  expectEqual(runTrack(r.track).stats.loops, 1, 'loops from the open arc');
  if (!/A closed loop's lower wall is too close/.test(PHYSICS_RULES)) throw new Error('closed-loop sentence changed');
  const closed = recipe('loop').track.replace('ink arc 1230 1015 100 90 -205', 'ink arc 1230 1015 100 90 -270');
  if (closed === recipe('loop').track) throw new Error('arc statement not found');
  const s = runTrack(closed);
  if (s.end.reason !== 'crash' || !s.end.detail.startsWith('head hit ink ')) throw new Error(JSON.stringify(s.end));
  return s.end.detail;
});

check('speed-climb: top speed as quoted, and ink alone stalls', () => {
  const r = recipe('speed-climb');
  const s = runTrack(r.track);
  expectEqual(Math.round(s.stats.topSpeed / 60), quoted(r.note, /from 2 to (\d+) u\/t/), 'top speed in u/t');
  expectEqual(quoted(r.note, /^(\d+) units of speed line/), 160, 'speed line length');
  const inkOnly = runTrack(r.track.replace(/^speed /m, 'ink '));
  expectEqual(inkOnly.end.reason, 'stall', 'ink-only ending');
  return `top ${s.stats.topSpeed} u/s; ink only: ${ended(inkOnly)}`;
});

check('long-ride passes Long Haul and Fifty to the Flag; slope and speed as quoted', () => {
  const r = recipe('long-ride');
  const s = runTrack(r.track);
  const cards = evaluate(s).filter(c => c.pass).map(c => c.id);
  if (!cards.includes('long-haul') || !cards.includes('fifty-flag')) throw new Error(cards.join(', '));
  const p = r.track.split('\n').find(l => l.startsWith('ink ')).split(' ').slice(1).map(Number);
  expectEqual(`${p.at(-1) - p[1]} over ${p.at(-2) - p[0]}`, r.note.match(/falling (\d+ units over \d+)/)[1].replace(' units', ''), 'drop and run');
  const degrees = Math.atan((p.at(-1) - p[1]) / (p.at(-2) - p[0])) * 180 / Math.PI;
  if (Math.abs(degrees - 1) > 0.1) throw new Error(`slope ${degrees} degrees`);
  const average = s.stats.distance / s.rideTick;
  if (Math.abs(average - degrees * quoted(agentBrief(null), /settles near ([\d.]+) u\/t per degree/)) > 0.1) throw new Error(`average ${average} u/t`);
  return `${degrees.toFixed(2)} degrees, average ${average.toFixed(2)} u/t`;
});

// (2) The format spec's examples parse.
check('FORMAT_SPEC complete example parses and rides to the flag', () => {
  const example = FORMAT_SPEC.split('Complete example:\n')[1];
  const parsed = parseTrack(example);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  for (const line of statementLines(example)) {
    const alone = line.startsWith('start') ? line : line + '\nstart 100 100';
    const p = parseTrack(alone);
    if (!p.ok) throw new Error(`"${line}": ${JSON.stringify(p.errors)}`);
  }
  expectEqual(runTrack(example).end.reason, 'flag', 'end reason');
  if (!example.endsWith(RECIPES[0].track)) throw new Error('example is not the run-in recipe');
  return `${statementLines(example).length} statements`;
});

check('FORMAT_SPEC statement and shape examples parse', () => {
  const table = FORMAT_SPEC.split('\n').filter(l => /^ {2}\S/.test(l)).map(l => l.trim().split(/ {2,}/)[0]);
  const out = [];
  for (const item of table) {
    const stmt = /^(ink|speed|pencil) SHAPE$/.test(item) || item === '# comment' ? null
      : /^(\d|arc |curve )/.test(item) ? 'ink ' + item : item;
    if (!stmt) continue;
    const text = stmt.startsWith('start') ? stmt : stmt + '\nstart 100 100';
    const p = parseTrack(text);
    if (!p.ok) throw new Error(`"${stmt}": ${JSON.stringify(p.errors)}`);
    out.push(stmt.split(' ').slice(0, 2).join(' '));
  }
  expectEqual(out.length, 8, 'statements checked');
  return out.join(', ');
});

check('line counts: the polyline and arc rules are exact and the curve rule is an upper bound, as quoted', () => {
  const step = quoted(FORMAT_SPEC, /arc: max\(2, ceil\(L \/ ([\d.]+)\)/);
  const floorDeg = quoted(FORMAT_SPEC, /ceil\(\|a1 - a0\| \/ (\d+)\)\)/);
  const minR = quoted(FORMAT_SPEC, /Exact for r of (\d+) or more/);
  const minL = quoted(FORMAT_SPEC, /unless L is under (\d+)/);
  expectEqual(quoted(FORMAT_SPEC, /curve: at most ceil\(2 x A \/ ([\d.]+)\)/), step, 'curve step');
  const count = line => parseTrack('start 100 100\n' + line).track.segs.length;
  let arcs = 0;
  for (let r = minR; r <= 2900; r += r < 60 ? 1 : 13) {
    for (const sweep of [0.5, 3, 10, 33.33, 90, 135, 180, 270, 295, 359.99, 360, -45, -295]) {
      const length = r * Math.abs(sweep) * Math.PI / 180;
      if (length < minL) continue;
      const n = count(`ink arc 6000 3000 ${r} 17 ${(17 + sweep).toFixed(2)}`);
      const want = Math.max(2, Math.ceil(length / step), Math.ceil(Math.abs(sweep) / floorDeg));
      if (n !== want) throw new Error(`arc r ${r} sweep ${sweep}: ${n} segments, rule ${want}`);
      arcs++;
    }
  }
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let curves = 0;
  let gentle = 0;
  for (let i = 0; i < 6000; i++) {
    const size = [10, 100, 1000][i % 3];
    const q = Array.from({ length: 6 }, (_, k) => Math.round(((k % 2 ? 3000 : 5000) + rnd() * size) * 100) / 100);
    if (i % 5 === 0) { q[2] = q[0] + Math.round(rnd() * 40 - 20) / 10; q[3] = q[1] + Math.round(rnd() * 40 - 20) / 10; }
    const a = [q[2] - q[0], q[3] - q[1]];
    const b = [q[4] - q[2], q[5] - q[3]];
    const arm0 = Math.hypot(a[0], a[1]);
    const arm1 = Math.hypot(b[0], b[1]);
    const parsed = parseTrack('start 100 100\nink curve ' + q.join(' '));
    if (!parsed.ok) continue;
    const n = parsed.track.segs.length;
    const want = Math.max(2, Math.ceil(2 * Math.max(arm0, arm1) / step));
    if (n > want) throw new Error(`curve ${q.join(' ')}: ${n} segments, above the rule's ${want}`);
    const turn = Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (arm0 * arm1)))) * 180 / Math.PI;
    if (turn < 90 && arm0 > 20 && arm1 > 20) {
      if (want - n > 1) throw new Error(`gentle curve ${q.join(' ')}: ${n} segments, rule ${want}`);
      gentle++;
    }
    curves++;
  }
  expectEqual(count('ink arc 1230 1015 100 90 -205'), quoted(FORMAT_SPEC, /r 100 over 295 degrees: L = [\d.]+, (\d+)\)/), 'radius 100 over 295 degrees');
  expectEqual(count('ink 100 300 400 420 700 430'), 2, 'polyline of 3 points');
  return `${arcs} arcs exact, ${curves} curves never above the rule, ${gentle} gentle ones within 1`;
});

check('a sweep of 360 is a full circle closing on itself', () => {
  if (!/a sweep of 360 is a full circle closing on itself/.test(FORMAT_SPEC)) throw new Error('sentence changed');
  const ring = parseTrack('start 100 100\nink arc 3000 2000 400 17.5 377.5').track.segs;
  if (!(ring[0][0] === ring.at(-1)[2] && ring[0][1] === ring.at(-1)[3])) throw new Error(JSON.stringify([ring[0], ring.at(-1)]));
  return `${ring.length} chords`;
});

check('every chord in the recipes is at most 24 units, as quoted', () => {
  const max = quoted(FORMAT_SPEC, /chords of at most (\d+) units/);
  let longest = 0;
  for (const r of RECIPES) {
    for (const line of statementLines(r.track).filter(l => / (arc|curve) /.test(l))) {
      for (const s of parseTrack('start 100 100\n' + line).track.segs) longest = Math.max(longest, Math.hypot(s[2] - s[0], s[3] - s[1]));
    }
  }
  if (longest > max) throw new Error(`longest chord ${longest}`);
  return `longest ${longest.toFixed(2)}`;
});

// (3) Every number the brief quotes from logic.js.
check('physics numbers match logic.config', () => {
  const P = PHYSICS_RULES;
  const pairs = [
    [quoted(P, /^(\d+) ticks per second/), meta.tickRate, 'ticks per second'],
    [quoted(P, /Gravity adds ([\d.]+) u\/t/), config.gravity, 'gravity'],
    [quoted(P, /sqrt\(v0\^2 \+ ([\d.]+) x h\)/), 2 * config.gravity, 'sqrt(v0^2 + 2g h)'],
    [quoted(P, /a point within (\d+) units/), config.radius, 'contact radius'],
    [quoted(P, /The tray rides (\d+) above its line/), config.radius, 'ride height'],
    [quoted(P, /crashes within (\d+) units of a solid line/), config.radius, 'head contact distance'],
    [quoted(P, /minus ([\d.]+)% friction/), Math.round(config.friction * 1e4) / 100, 'friction %'],
    [quoted(P, /Speed lines add ([\d.]+) u\/t/), config.boost, 'boost'],
    [quoted(P, /total speed is (\d+) u\/t/), config.maxSpeed, 'max speed'],
    [quoted(P, /removes more than (\d+) u\/t/), config.bondBreak, 'hard landing'],
    [quoted(P, /below the tray for (\d+) ticks/), config.flipTicks, 'flip ticks'],
    [quoted(P, /comes within (\d+) units of the flag point/), config.flagRadius, 'flag radius'],
    [quoted(P, /the tray centre, (\d+) above its line/), config.radius, 'tray centre height'],
    [quoted(P, /loss, (\d+) units off the sheet/), config.pageMargin, 'page margin'],
    [quoted(P, /under ([\d.]+) u\/t for/), config.stallSpeed, 'stall speed'],
    [quoted(P, /u\/t for (\d+) ticks\)/), config.stallTicks, 'stall ticks'],
    [quoted(P, /win at (\d+) ticks/), config.maxRideTicks, 'ride ticks'],
    [quoted(P, /ticks = (\d+) s\)/), config.maxRideTicks / meta.tickRate, 'ride seconds'],
    [quoted(P, /flights of at least (\d+) ticks/), config.gapAirTicks, 'gap ticks'],
    [quoted(P, /lands at least (\d+) units horizontally/), config.gapMinDx, 'gap distance'],
  ];
  for (const [said, code, what] of pairs) expectEqual(said, code, what);
  for (const [h, v] of P.match(/(\d+) gives ([\d.]+)/g).map(s => s.split(' gives ').map(Number))) {
    expectEqual(Number(Math.sqrt(2 * config.gravity * h).toFixed(1)), v, `drop of ${h}`);
  }
  return `${pairs.length} numbers and the drop speeds`;
});

check('rider geometry matches the rest pose', () => {
  const pts = newRide(parseTrack('start 500 500').track).rider.pts;
  const tray = quoted(PHYSICS_RULES, /The tray is (\d+) units long/);
  const seat = quoted(PHYSICS_RULES, /the seat is (\d+) and the head/);
  const head = quoted(PHYSICS_RULES, /and the head (\d+) above it/);
  expectEqual(pts[1][0] - pts[0][0], tray, 'tray length');
  expectEqual(pts[0][1] - pts[2][1], seat, 'seat height');
  expectEqual(pts[0][1] - pts[3][1], head, 'head height');
  const aboveLine = quoted(PHYSICS_RULES, /so the head is (\d+) above it/);
  expectEqual(aboveLine, head + config.radius, 'head above the line');
  const clear = quoted(PHYSICS_RULES, /keep (\d+) units clear above the riding line/);
  if (clear <= aboveLine + config.radius) throw new Error(`${clear} leaves no margin over ${aboveLine + config.radius}`);
  return `${tray}, ${seat}, ${head}; head ${aboveLine} above the line, crash under ${aboveLine + config.radius}, advice ${clear}`;
});

check('building-tip numbers match logic.config and the physics', () => {
  const brief = agentBrief(null);
  expectEqual(quoted(brief, /drops ([\d.]+) x t\^2/), config.gravity / 2, 'fall per tick squared');
  const fall = quoted(brief, /A (\d+)-unit fall onto flat ink is a hard landing/);
  const drop = h => runTrack(`start 500 200 0 0\nink 100 ${200 + h} 1500 ${200 + h}`).end.detail;
  expectEqual(drop(fall), 'hard landing', `${fall}-unit fall`);
  if (drop(fall - 50) === 'hard landing') throw new Error(`${fall - 50}-unit fall is already a hard landing`);
  return `gravity / 2; ${fall}-unit fall lands hard, ${fall - 50} does not`;
});

check('drop speed rule with a starting speed matches the simulator within the quoted margin', () => {
  const margin = quoted(PHYSICS_RULES, /up to (\d+)% less for air drag/) / 100;
  const out = [];
  for (const [v0, h] of [[0, 100], [0, 400], [0, 700], [5, 400], [10, 100], [10, 400], [15, 300]]) {
    const { samples } = rideWithEvents(`start 1000 1000 ${v0} 0\nink 100 5900 3000 5900 5900 5900 8800 5900 11700 5900`);
    const at = samples.find(p => p.y - 1000 >= h);
    const rule = Math.sqrt(v0 * v0 + 2 * config.gravity * h);
    if (at.v > rule || at.v < rule * (1 - margin)) throw new Error(`v0 ${v0}, h ${h}: ${at.v.toFixed(2)} u/t, rule ${rule.toFixed(2)}`);
    out.push(`${v0}/${h}: ${at.v.toFixed(2)} of ${rule.toFixed(2)}`);
  }
  return out.join(', ');
});

check('long shallow slopes settle near the quoted speed per degree', () => {
  const m = agentBrief(null).match(/long slope of ([\d.]+) to (\d+) degrees, speed settles near ([\d.]+) u\/t per degree within (\d+) to (\d+) s/);
  if (!m) throw new Error('slope sentence changed');
  const [lo, hi, perDegree, , by] = m.slice(1).map(Number);
  const out = [];
  for (const deg of [lo, 1, 2, hi]) {
    const tan = Math.tan(deg * Math.PI / 180);
    const pts = [];
    for (let x = 200; x <= 11700; x += 2875) pts.push(x, (300 + tan * (x - 200)).toFixed(2));
    const { samples } = rideWithEvents(`start 220 280\nink ${pts.join(' ')}`);
    const at = samples.find(p => p.t >= by * 60) || samples.at(-1);
    if (Math.abs(at.v - perDegree * deg) > 0.1 * perDegree * deg) throw new Error(`${deg} degrees: ${at.v.toFixed(2)} u/t at ${(at.t / 60).toFixed(1)} s`);
    out.push(`${deg}: ${at.v.toFixed(2)}`);
  }
  return out.join(', ') + ` u/t at ${by} s`;
});

check('crest throws quoted in the tips match the physics', () => {
  const m = agentBrief(null).match(/at (\d+) u\/t a crest turning down (\d+), (\d+) or (\d+) degrees throws the rider about (\d+), (\d+) or (\d+) units/);
  if (!m) throw new Error('crest sentence changed');
  const [v, ...rest] = m.slice(1).map(Number);
  const out = [];
  for (let i = 0; i < 3; i++) {
    const deg = rest[i];
    const said = rest[i + 3];
    const dy = Math.round(Math.tan(deg * Math.PI / 180) * 1000);
    const { events } = rideWithEvents(`start 220 480 ${v} 0\nink 200 500 400 500 1400 ${500 + dy} 3000 ${1100 + dy}`);
    const takeoff = events.find(e => e.kind === 'takeoff' && e.x > 380);
    const land = events.find(e => e.kind === 'land' && takeoff && e.tick > takeoff.tick);
    const flight = land.x - takeoff.x;
    if (Math.abs(flight - said) > 0.15 * said) throw new Error(`${deg} degrees: ${flight.toFixed(0)} units, quoted ${said}`);
    out.push(`${deg}: ${flight.toFixed(0)}`);
  }
  return out.join(', ');
});

check('sheet, caps and statement limits match LIMITS, SHEET and the parser', () => {
  const F = FORMAT_SPEC;
  expectEqual(quoted(F, /x 0\.\.(\d+), y/), SHEET.w, 'sheet width');
  expectEqual(quoted(F, /y 0\.\.(\d+);/), SHEET.h, 'sheet height');
  expectEqual(quoted(F, /the (\d+) cap\)/), LIMITS.maxLines, 'segment cap');
  expectEqual(quoted(F, /consecutive points must be 1\.\.(\d+) units long/), LIMITS.maxSegLen, 'segment length');
  expectEqual(quoted(F, /radius r \(1\.\.(\d+)\)/), LIMITS.maxSegLen, 'arc radius');
  const chars = quoted(F, /name First Slide +optional, at most (\d+) chars/);
  expectEqual(parseTrack('start 1 1\nname ' + 'n'.repeat(chars)).ok && !parseTrack('start 1 1\nname ' + 'n'.repeat(chars + 1)).ok, true, 'name limit');
  expectEqual(JSON.stringify(parseTrack('start 1 1').track.start.slice(2)), JSON.stringify(F.match(/default (\d+) (\d+)/).slice(1).map(Number)), 'default start speed');
  const vmax = quoted(F, /at most (\d+) u\/t\)/);
  expectEqual(parseTrack(`start 1 1 ${vmax} 0`).ok && !parseTrack(`start 1 1 ${vmax}.01 0`).ok, true, 'start speed limit');
  const fd = quoted(F, /at least (\d+) units from the start/);
  expectEqual(parseTrack(`start 1000 1000\nflag ${1000 + fd} 1000`).ok && !parseTrack(`start 1000 1000\nflag ${999 + fd} 1000`).ok, true, 'flag distance');
  return 'sheet, 2 caps, name, start speed, flag distance';
});

check('arc angle convention: 0 right, 90 down, increasing angles clockwise', () => {
  const segs = parseTrack('start 100 100\nink arc 1000 1000 100 0 90').track.segs;
  const first = segs[0];
  const last = segs.at(-1);
  if (!(first[0] === 1100 && first[1] === 1000 && last[2] === 1000 && last[3] === 1100)) throw new Error(JSON.stringify([first, last]));
  if (!/0 is right, 90 down, 180 left, 270 or -90 up, and increasing angles turn clockwise on screen/.test(FORMAT_SPEC)) throw new Error('convention sentence changed');
  return 'from (1100, 1000) to (1000, 1100)';
});

check('head-crash detail in the brief has the format logic.js writes', () => {
  if (!PHYSICS_RULES.includes('"head hit TYPE x1 y1 x2 y2"')) throw new Error('detail pattern changed');
  const crash = runTrack(readFileSync(join(ROOT, 'tracks/05-crash.txt'), 'utf8'));
  if (!/^head hit (ink|speed)( -?\d+(\.\d{1,2})?){4}$/.test(crash.end.detail)) throw new Error(crash.end.detail);
  return crash.end.detail;
});

check('missing start is reported at line 1, as the iterate advice says', () => {
  if (!/"missing start" \(at line 1\) means add one/.test(agentBrief(null))) throw new Error('advice changed');
  const p = parseTrack('ink 100 100 200 100');
  if (!p.errors.some(e => e.line === 1 && e.msg === 'missing start')) throw new Error(JSON.stringify(p.errors));
  return 'line 1';
});

check('challenge line counts: only segments count, as the challenge note says', () => {
  const text = '# a comment\ninkslide 1\nname Counting\nauthor my-model\nstart 200 180\nflag 1400 420\n\nink 190 200 600 300 1500 440\npencil arc 800 100 30 0 90';
  const s = runTrack(text);
  expectEqual(s.track.lines, 2 + parseTrack('start 1 1\npencil arc 800 100 30 0 90').track.segs.length, 'track.lines');
  for (const c of CHALLENGES) {
    if (!agentBrief(c.id).includes('Lines means segments after expansion (the summary\'s track.lines), not text lines: name, start, flag and comments do not count.')) throw new Error(c.id + ' lacks the note');
  }
  return `${s.track.lines} lines from 2 segment statements`;
});

// (4) The brief itself.
for (const id of [null, ...CHALLENGES.map(c => c.id)]) {
  check(`brief ${id || '(no challenge)'} fits the budget and quotes every recipe`, () => {
    const brief = agentBrief(id, { author: 'model-test' });
    if (brief.length > BRIEF_BUDGET) throw new Error(`${brief.length} characters, budget ${BRIEF_BUDGET}`);
    for (const r of RECIPES) if (!brief.includes(r.track)) throw new Error(`recipe ${r.id} missing or altered`);
    if (!brief.includes('author model-test')) throw new Error('author missing');
    const card = CHALLENGES.find(c => c.id === id);
    if (card && !brief.includes(card.rule)) throw new Error('challenge rule missing');
    return `${brief.length} characters`;
  });
}

check('cliHint replaces the terminal command', () => {
  const brief = agentBrief('fifty-flag', { cliHint: 'node sim.mjs t.txt' });
  if (!brief.includes('"node sim.mjs t.txt"') || brief.includes('"node cli/simulate.mjs my-track.txt"')) throw new Error('hint not used');
  return 'ok';
});

check('no "head hit line" leftovers in the brief, docs, README or tracks', () => {
  const texts = [
    ['brief', CHALLENGES.map(c => agentBrief(c.id)).join('\n') + agentBrief(null)],
    ['docs/TRACK_FORMAT.md', readFileSync(join(ROOT, 'docs/TRACK_FORMAT.md'), 'utf8')],
    ['README.md', readFileSync(join(ROOT, 'README.md'), 'utf8')],
    ...readdirSync(join(ROOT, 'tracks')).filter(f => f.endsWith('.txt')).map(f => [f, readFileSync(join(ROOT, 'tracks', f), 'utf8')]),
  ];
  const hits = texts.filter(([, t]) => /head hit line/.test(t)).map(([n]) => n);
  if (hits.length) throw new Error(hits.join(', '));
  return `${texts.length} texts`;
});

check('docs/TRACK_FORMAT.md quotes every recipe verbatim', () => {
  const docs = readFileSync(join(ROOT, 'docs/TRACK_FORMAT.md'), 'utf8');
  const missing = RECIPES.filter(r => !docs.includes(r.track)).map(r => r.id);
  if (missing.length) throw new Error(missing.join(', '));
  return `${RECIPES.length} recipes`;
});

console.log(`PASS ${passed}, FAIL ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
