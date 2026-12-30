// Inkslide diagnostics tests: report, lint, ASCII map, explain, SVG, reply extraction,
// the CLI flags and a scripted MCP session.
//
// Run from the game directory:
//   node tests/diagnose.mjs
//
// One line per check; the last line is the PASS/FAIL count. Exit 1 on any failure.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deepStrictEqual } from 'node:assert';

import { applyAction, isGameOver, parseTrack, REFERENCE_TRACK, runTrack, setup, validateAction } from '../logic.js';
import { asciiMap, explain, extractTrack, lint as lintTrackOnly, report, toSvg } from '../src/diagnose.js';
import { CHALLENGES, evaluate } from '../src/challenges.js';
import { agentBrief } from '../src/prompt.js';
import { TRACKS } from '../src/tracks.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SIMULATE = join(ROOT, 'cli', 'simulate.mjs');
const MCP = join(ROOT, 'cli', 'mcp.mjs');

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

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

const files = readdirSync(join(ROOT, 'tracks')).filter((name) => name.endsWith('.txt')).sort();
const texts = new Map(files.map((file) => [file, readFileSync(join(ROOT, 'tracks', file), 'utf8')]));
const reports = new Map([...texts].map(([file, text]) => [file, report(text)]));
const INVALID = 'inkslide 1\nstart 300 260\nink 250 300 900 600\nink 1 2 3\nfoo 1 2';
const CLEAN = 'inkslide 1\nstart 300 280\nink 250 300 1200 400\nflag 1100 375';

// ---------- report ----------

for (const [name, text] of [...texts, ['invalid track', INVALID], ['empty string', '']]) {
  check(`summary identical to runTrack: ${name}`, () => {
    const rep = report(text);
    const direct = runTrack(text);
    deepStrictEqual(rep.summary, direct);
    expect(JSON.stringify(rep.summary) === JSON.stringify(direct), 'JSON differs');
    return direct.end.reason;
  });
}

check('report keys and invalid track ride data', () => {
  const rep = report(INVALID);
  expect(JSON.stringify(Object.keys(rep)) === '["summary","lint","events","nearestFlag","trace","path","bounds"]', 'keys ' + Object.keys(rep));
  expect(rep.events.length === 0 && rep.path.length === 0 && rep.trace.length === 0 && rep.nearestFlag === null, 'ride data not empty');
  expect(rep.summary.errors.length === 2 && rep.bounds.every(Number.isFinite), 'errors or bounds');
  return 'no ride data, ' + rep.summary.errors.length + ' errors';
});

for (const [file, rep] of reports) {
  check(`events complete and ordered: ${file}`, () => {
    const { events, summary } = rep;
    const end = summary.end;
    expect(events[0].kind === 'ride' && events[0].tick === 0, 'first event ' + JSON.stringify(events[0]));
    expect(events.every((ev, i) => i === 0 || ev.tick >= events[i - 1].tick), 'ticks go backwards');
    const last = events[events.length - 1];
    expect(last.kind === end.reason && last.tick === end.tick && last.x === end.x && last.y === end.y, 'last event ' + JSON.stringify(last));
    const count = (kind) => events.filter((ev) => ev.kind === kind).length;
    expect(count('loop') === summary.stats.loops, 'loops');
    expect(count('gap') === summary.stats.gaps, 'gaps');
    expect(count('pencil') === summary.stats.pencilPassed, 'pencil events ' + count('pencil'));
    expect(events.every((ev) => !('id' in ev) && Number.isFinite(ev.x) && Number.isFinite(ev.y)), 'event fields');
    const p = rep.path;
    expect(Math.abs(p[p.length - 2] - end.x) <= 0.06 && Math.abs(p[p.length - 1] - end.y) <= 0.06, 'path does not end at the end point');
    return events.length + ' events';
  });
}

check('events beyond the 32 the state keeps (03-speed)', () => {
  const rep = reports.get('03-speed.txt');
  expect(rep.events.length > 32, 'only ' + rep.events.length + ' events');
  return rep.events.length + ' events';
});

// Closest approach measured by stepping the logic directly, the way runTrack does.
function nearestByHand(text, flag) {
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  let best = null;
  for (let tick = 1; tick <= 10000; tick++) {
    ctx.tick = tick;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1 && validateAction(s, 'player-1', { type: 'load', text }, ctx)) s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    const d = Math.hypot(s.rider.prevCx - flag[0], s.rider.prevCy - flag[1]);
    if (!best || d < best.d) best = { d, tick: s.rideTick };
    if (isGameOver(s, ctx).over) break;
  }
  return best;
}

check('nearestFlag on a track that misses the flag', () => {
  const text = REFERENCE_TRACK.replace('flag 2060 1045', 'flag 2060 985');
  const rep = report(text);
  const want = nearestByHand(text, [2060, 985]);
  expect(rep.summary.end.reason !== 'flag', 'track reaches the flag');
  expect(rep.nearestFlag.tick === want.tick && rep.nearestFlag.dist === Math.round(want.d * 10) / 10, JSON.stringify(rep.nearestFlag) + ' vs ' + JSON.stringify(want));
  expect(rep.nearestFlag.dist > 26 && rep.nearestFlag.y > 985, 'should pass under the flag');
  expect(/Closest approach 55 units at tick 202 .*passing 55 units below the flag/.test(explain(rep)), 'explain wording');
  expect(report(texts.get('05-crash.txt')).nearestFlag === null, 'nearestFlag without a flag');
  return JSON.stringify(rep.nearestFlag);
});

check('trace samples every N ticks plus the last tick', () => {
  const rep = report(texts.get('05-crash.txt'), { trace: 50 });
  const ticks = rep.trace.map((s) => s[0]);
  expect(ticks[0] === 0 && ticks.slice(0, -1).every((t, i) => t === i * 50), 'ticks ' + ticks);
  expect(ticks[ticks.length - 1] === rep.summary.end.tick, 'last sample is not the end tick');
  expect(rep.trace.every((s) => s.length === 6 && s.slice(0, 5).every(Number.isFinite) && typeof s[5] === 'boolean'), 'sample shape');
  expect(report(texts.get('05-crash.txt')).trace.length === 0, 'trace without the option');
  return rep.trace.length + ' samples';
});

// ---------- lint ----------

const lintOf = (text) => report(text).lint;
const lintCases = [
  ['seam', 'inkslide 1\nstart 300 280\nink 250 300 640 300\nink 643 301 1200 400', 'warn', 3,
    'gap of 3.2 units between text line 3 (ends 640 300) and text line 4 (starts 643 301): make text line 4 start at 640 300'],
  ['kink at a crest', 'inkslide 1\nstart 300 280\nink 250 300 640 300\nink 640 300 1200 700', 'warn', 3, 'sharp crest: text line 3 meets text line 4 at 640 300 with a 36 degree bend'],
  ['kink at a dip', 'inkslide 1\nstart 300 280\nink 250 300 640 600\nink 640 600 1200 600', 'note', 3, 'sharp dip: text line 3 meets text line 4 at 640 600'],
  ['kink inside a polyline', 'inkslide 1\nstart 300 280\nink 250 300 640 300 1200 700', 'warn', 3, 'sharp crest: text line 3 bends 36 degrees at 640 300'],
  ['start drop', 'inkslide 1\nstart 300 60\nink 250 1000 1200 1100', 'warn', 2, 'start 300 60 is 945.3 units above text line 3'],
  ['start on the line', 'inkslide 1\nstart 300 305\nink 250 300 1200 400', 'warn', 2, 'start 300 305 is 0.3 units above text line 3, so the tray starts inside the line'],
  ['flag in the air', 'inkslide 1\nstart 300 280\nink 250 300 1200 400\nflag 1100 200', 'warn', 4, 'flag 1100 200 has no solid line within 80 units under it'],
  ['flag under a line', 'inkslide 1\nstart 300 280\nink 250 300 1200 400\nflag 1100 430', 'warn', 4, 'flag 1100 430 sits 40.5 units under text line 3'],
  ['no solid lines', 'inkslide 1\nstart 300 280\npencil 250 300 1200 400', 'warn', 0, 'no ink or speed lines'],
  ['duplicate segment', 'inkslide 1\nstart 300 280\nink 250 300 1200 400\nink 1200 400 250 300', 'note', 4, 'text line 4 repeats the segment ink 1200 400 250 300 of text line 3'],
  ['start just below a line (y grows down)', 'inkslide 1\nstart 120 235\nink 100 220 900 400', 'warn', 2,
    'start 120 235 is 10.5 units below text line 3 (y grows down: a larger y is lower), so the head hits that line within a few ticks. Put the start 20 units above the line, e.g. start 120 205'],
];
for (const [name, text, level, line, msg] of lintCases) {
  check(`lint ${name}`, () => {
    const lint = lintOf(text);
    expect(lint.length === 1, 'expected one finding, got ' + JSON.stringify(lint));
    expect(lint[0].level === level && lint[0].line === line && lint[0].msg.startsWith(msg), JSON.stringify(lint[0]));
    return lint[0].msg.slice(0, 60);
  });
}

check('lint clean track has no findings', () => {
  const lint = lintOf(CLEAN);
  expect(lint.length === 0, JSON.stringify(lint));
  expect(report(CLEAN).summary.end.reason === 'flag', 'clean track should reach its flag');
});

check('lint ignores the chords of arcs and curves', () => {
  const text = 'inkslide 1\nstart 300 280\nink 250 300 700 300\nink arc 700 360 60 -90 0\nink 760 360 760 400\nink curve 760 400 760 600 1200 600';
  const lint = lintOf(text);
  expect(lint.length === 0, JSON.stringify(lint));
});

check('lint caps the list at 12 and counts the rest', () => {
  const lines = ['inkslide 1', 'start 300 280', 'ink 250 300 1200 400'];
  for (let i = 0; i < 20; i++) lines.push('ink 250 300 1200 400');
  const lint = lintOf(lines.join('\n'));
  expect(lint.length === 13 && lint[12].msg === 'and 8 more like these', JSON.stringify(lint.slice(-2)));
});

check('lint is available when the track has errors', () => {
  const lint = lintOf('inkslide 1\nstart 300 280\nink 250 300 640 300\nink 643 301 1200 400\nbogus');
  expect(lint.length === 1 && lint[0].msg.startsWith('gap of 3.2 units'), JSON.stringify(lint));
});

check('lint-only helper matches report().lint on clean, invalid and warning tracks', () => {
  const cases = [...texts.values(), INVALID, CLEAN, ...lintCases.map(c => c[1]), ''];
  for (const text of cases) deepStrictEqual(lintTrackOnly(text).lint, report(text).lint);
  return `${cases.length} inputs identical without simulating`;
});

for (const [file, rep] of reports) {
  check(`lint has no warn on ${file}`, () => {
    const warns = rep.lint.filter((l) => l.level === 'warn');
    expect(warns.length === 0, JSON.stringify(warns));
    return rep.lint.length ? rep.lint.length + ' note' + (rep.lint.length === 1 ? '' : 's') : 'clean';
  });
}

// ---------- ASCII map ----------

check('asciiMap size, legend, labels and markers', () => {
  const rep = reports.get('05-crash.txt');
  const lines = asciiMap(rep, { cols: 60, rows: 20 }).split('\n');
  expect(lines.length === 20 + 5, lines.length + ' lines');
  const grid = lines.slice(2, 22);
  const width = lines[1].length;
  expect(lines.slice(1, 23).every((l) => l.length === width), 'ragged lines');
  expect(grid.every((l) => /\|.{60}\|$/.test(l)), 'grid rows are not 60 wide');
  expect(lines[lines.length - 1] === 'legend: # ink  = speed  . pencil  o ride path  S start  F flag  X end', 'legend');
  expect(/^ *-?\d+ \+-{60}\+$/.test(lines[1]) && /^ *-?\d+ \+-{60}\+$/.test(lines[22]) && /^ +-?\d+ +-?\d+$/.test(lines[23]), 'corner labels');
  const body = grid.join('');
  expect(['S', 'X', 'o', '#', '.'].every((ch) => body.includes(ch)), 'missing markers');
  const def = asciiMap(rep).split('\n');
  expect(def.length === 28 + 5 && def[2].endsWith('|') && def[2].length === def[1].length, 'default size');
});

check('asciiMap shows F, not X, when the ride ends at the flag', () => {
  for (const file of ['01-loop.txt', '10-teapot-loop.txt']) {
    const lines = asciiMap(reports.get(file), { cols: 60, rows: 20 }).split('\n');
    const body = lines.slice(2, 22).join('');
    expect(body.includes('F') && !body.includes('X'), file + ': F missing or X drawn');
    expect(lines[lines.length - 1] === 'legend: # ink  = speed  . pencil  o ride path  S start  F flag, where the ride ended', file + ' legend');
  }
});

check('asciiMap draws steep and shallow lines without holes', () => {
  // An invalid track keeps its parsed lines and has no ride path to cover them.
  const rep = report('start 100 100\nink 200 200 700 2900\nink 200 3000 3100 2700\nbogus');
  expect(rep.summary.errors.length === 1, JSON.stringify(rep.summary.errors));
  const lines = asciiMap(rep, { cols: 50, rows: 20 }).split('\n').slice(2, 22).map((l) => l.slice(l.indexOf('|') + 1, -1));
  const cells = [];
  lines.forEach((row, r) => [...row].forEach((ch, c) => { if (ch === '#') cells.push([r, c]); }));
  // Every '#' must touch another one (8-neighbours) and the lines must span the map.
  const has = (r, c) => cells.some((p) => p[0] === r && p[1] === c);
  const lonely = cells.filter(([r, c]) => ![-1, 0, 1].some((dr) => [-1, 0, 1].some((dc) => (dr || dc) && has(r + dr, c + dc))));
  expect(lonely.length === 0, 'isolated cells ' + JSON.stringify(lonely));
  const rows = new Set(cells.map((p) => p[0]));
  for (let r = Math.min(...rows); r <= Math.max(...rows); r++) expect(rows.has(r), 'row ' + r + ' has no ink');
  // The steep line drops about 3 rows per column, so a naive raster would leave gaps.
  expect(rows.size >= 18, 'ink spans only ' + rows.size + ' rows');
  return cells.length + ' ink cells';
});

// ---------- explain ----------

for (const [file, rep] of reports) {
  check(`explain under 3500 characters: ${file}`, () => {
    const before = JSON.stringify(rep);
    const text = explain(rep);
    expect(JSON.stringify(rep) === before, 'explain changed the report');
    expect(text.length < 3500, text.length + ' characters');
    expect(text.startsWith('Verdict: ') && text.includes('\nSummary: ' + JSON.stringify(rep.summary) + '\n'), 'verdict and summary lines');
    expect(text.includes('legend: ') && text.includes('\nNext:\n  1. '), 'map or next steps missing');
    return text.length + ' characters';
  });
}

check('explain names the crash segment and its source line on 05-crash', () => {
  const text = texts.get('05-crash.txt');
  expect(text.split('\n')[13] === 'ink 1500 1900 4400 1900', 'fixture moved');
  const out = explain(reports.get('05-crash.txt'));
  expect(out.includes('Crash: the head hit text line 14 ("ink 1500 1900 4400 1900")'), 'crash line missing');
  expect(/fell \d+ units/.test(out), 'fall height missing');
  expect(out.includes('a fall of more than about 750 units is a hard landing'), 'fall limit wording');
});

check('the 750-unit fall limit explain quotes holds in the simulator', () => {
  // Tray resting 5 units above flat ink after a fall of h units from rest.
  const fall = (h) => runTrack(`inkslide 1\nstart 500 300 0 0\nink 200 ${305 + h} 1200 ${305 + h}`).end;
  const safe = fall(700);
  const hard = fall(750);
  expect(safe.detail !== 'hard landing' && hard.detail === 'hard landing', '700: ' + safe.detail + ', 750: ' + hard.detail);
  return '700 units: ' + safe.reason + ', 750 units: ' + hard.detail;
});

check('explain lists every challenge card with PASS or MISS and its detail', () => {
  for (const file of ['01-loop.txt', '05-crash.txt', '10-teapot-loop.txt']) {
    const rep = reports.get(file);
    const out = explain(rep);
    const block = out.slice(out.indexOf('\nChallenges:\n') + 13).split('\n').slice(0, CHALLENGES.length);
    const want = evaluate(rep.summary).map((c) => '  ' + (c.pass ? 'PASS ' : 'MISS ') + CHALLENGES.find((card) => card.id === c.id).title + ': ' + c.detail);
    deepStrictEqual(block, want);
  }
  expect(explain(reports.get('10-teapot-loop.txt')).includes('  PASS Loop and Leap: 1 loop and 2 gaps in one ride'), 'loop and leap pass');
  expect(!explain(report(INVALID)).includes('Challenges:'), 'invalid track has a challenge block');
});

check('explain says "text line" for every source line', () => {
  for (const [file, rep] of [...reports, ['invalid', report(INVALID)], ['seam', report(lintCases[0][1])]]) {
    const stray = explain(rep).split('\n').filter((l) => !l.startsWith('Summary: ') && /(?<!text) lines? \d/.test(l));
    expect(stray.length === 0, file + ': ' + stray.join(' | '));
  }
  const rows = explain(reports.get('10-teapot-loop.txt'));
  expect(rows.includes('takeoff from text line 10') && rows.includes('land on text line 11') && rows.includes('onto text line 21'), 'timeline wording');
});

check('explain prints the tray speed on takeoff, landing and loop rows', () => {
  for (const file of ['01-loop.txt', '10-teapot-loop.txt']) {
    const rows = explain(reports.get(file)).split('\n').filter((l) => /^ +\d+ +\d+\.\d\d s /.test(l));
    for (const row of rows) {
      if (row.includes(' takeoff from ')) expect(/takeoff from text line \d+ at \d+(\.\d)? u\/t$/.test(row), row);
      if (row.includes(' land on ')) expect(/impact [\d.]+ u\/t, then \d+(\.\d)? u\/t$/.test(row), row);
      if (/ loop \d/.test(row)) expect(/loop \d+ at \d+(\.\d)? u\/t, entered at \d+(\.\d)? u\/t \(tick \d+\)$/.test(row), row);
    }
    expect(rows.some((r) => / loop 1 /.test(r)), file + ' has no loop row');
  }
  // 10-teapot-loop enters its loop from the level lead at about 13.5 u/t (trace samples 345-360).
  const loop = reports.get('10-teapot-loop.txt').events.find((ev) => ev.kind === 'loop');
  expect(loop.entryTick > 340 && loop.entryTick < loop.tick && loop.entrySpeed > 12 && loop.entrySpeed < 15, JSON.stringify(loop));
  return 'teapot loop entered at ' + loop.entrySpeed + ' u/t, tick ' + loop.entryTick;
});

check('explain names the pencil statements passed', () => {
  const rep = reports.get('09-pencil-gallery.txt');
  const out = explain(rep);
  const line = out.split('\n').find((l) => l.startsWith('Pencil passed: '));
  const lines = [...new Set(rep.events.filter((ev) => ev.kind === 'pencil').map((ev) => ev.line))];
  const src = texts.get('09-pencil-gallery.txt').split('\n');
  expect(lines.every((n) => /^\s*pencil\s/.test(src[n - 1])), 'event lines are not pencil statements');
  const listed = line.replace(/^.*drawn on text lines? /, '').replace(/\.$/, '').split(', ')
    .flatMap((p) => { const [a, b = a] = p.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });
  deepStrictEqual(listed, [...lines].sort((a, b) => a - b));
  expect(line.startsWith('Pencil passed: ' + rep.summary.stats.pencilPassed + ' of ' + rep.summary.track.pencil + ' pencil lines'), line);
  return line;
});

check('explain gives collapsed rows a tick range and a time range', () => {
  const out = explain(reports.get('10-teapot-loop.txt'));
  const row = out.split('\n').find((l) => / short hops/.test(l));
  expect(/^ +(\d+)-(\d+) +(\d+\.\d\d)-(\d+\.\d\d) s /.test(row), row);
  const [, a, b, ta, tb] = row.match(/^ +(\d+)-(\d+) +(\d+\.\d\d)-(\d+\.\d\d) s /);
  expect(ta === (a / 60).toFixed(2) && tb === (b / 60).toFixed(2), row);
});

check('explain never leaves out key events when the timeline is long', () => {
  // Five blocks of flight, gap and loop with two filler events between each: too many rows
  // for the fine timeline, so filler is merged, but every key row stays.
  const rep = report(CLEAN);
  const events = [{ tick: 0, kind: 'ride', x: 300, y: 280 }];
  let t = 10;
  for (let n = 1; n <= 5; n++) {
    events.push({ tick: t, kind: 'boost', x: t, y: 300 }, { tick: t + 2, kind: 'pencil', x: t, y: 300, seg: 0, line: 9 });
    events.push({ tick: t + 5, kind: 'takeoff', x: t, y: 300, line: 3, speed: 9.5 });
    events.push({ tick: t + 40, kind: 'land', x: t, y: 400, impact: 4, line: 4, speed: 10.1 });
    events.push({ tick: t + 40, kind: 'gap', x: t, y: 400, n, dx: 200, line: 4 });
    events.push({ tick: t + 60, kind: 'loop', x: t, y: 380, n, speed: 9, entrySpeed: 13, entryTick: t + 45 });
    t += 100;
  }
  events.push({ tick: t, kind: 'flag', x: t, y: 300, detail: 'reached the flag' });
  rep.events = events;
  const out = explain(rep);
  for (let n = 1; n <= 5; n++) {
    expect(out.includes(' gap ' + n + ' (') && out.includes(' loop ' + n + ' at '), 'gap or loop ' + n + ' missing');
  }
  expect((out.match(/ takeoff from /g) || []).length === 5 && (out.match(/ land on /g) || []).length === 5, 'flight rows missing');
  expect(out.includes('flag: reached the flag') && !out.includes('left out'), 'ending missing or rows left out');
  expect((out.match(/1 speed-line boost, 1 pencil line passed/g) || []).length === 5, 'filler not merged');
});

check('explain on a hard landing gives the impact against the limit', () => {
  const out = explain(report('inkslide 1\nstart 300 100\nink 200 1000 900 1000'));
  expect(/Crash: hard landing on text line 3 .* About 1\d\.\d u\/t of speed went into the line; the limit is 15 u\/t/.test(out), out.split('\n').find((l) => l.startsWith('Crash')));
});

check('explain on a stall gives where and the slope', () => {
  const out = explain(reports.get('06-stall.txt'));
  expect(/Stall at x \d+ y \d+ on text line \d+, which is [\d.]+ degrees, rising to the (left|right)/.test(out), 'stall line');
});

check('explain on an invalid track lists the errors by text line', () => {
  const out = explain(report(INVALID));
  expect(out.includes('  text line 4: ink expects an even count of at least 4 numbers') && out.includes('  text line 5: unknown keyword "foo"'), out);
  expect(out.startsWith('Verdict: the track has errors, so the ride never started. The map below shows only the shapes that parsed.'), 'verdict');
});

check('explain on a track without a start asks for one, not for a fix on line 1', () => {
  const out = explain(report('inkslide 1\nname No Start\nink 100 300 900 400\nflag 800 370'));
  expect(out.includes('\n  no start statement: the track needs one, e.g. "start 120 282", 20 units above the start of text line 3\n'), out);
  expect(out.includes('\n  1. Add a start statement, e.g. "start 120 282"'), 'next step');
  expect(!/line 1\b/.test(out), 'blames line 1');
  expect(out.includes('\nlegend: # ink  = speed  . pencil  o ride path  S start  F flag\n'), 'legend promises an X that a track with errors never has');
  expect(explain(report('')).includes('Nothing parsed that can be drawn.'), 'empty text verdict');
});

check('explain collapses runs of small events', () => {
  // Steps 14 units down: the rider hops off every edge.
  const lines = ['inkslide 1', 'start 300 280 6 0'];
  for (let i = 0; i < 40; i++) lines.push(`ink ${250 + i * 100} ${300 + i * 14} ${350 + i * 100} ${300 + i * 14}`);
  const rep = report(lines.join('\n'));
  const out = explain(rep);
  const timeline = out.slice(out.indexOf('Timeline'), out.indexOf('\nSpeed at the end'));
  expect(rep.events.length > 20 && timeline.split('\n').length < 12, rep.events.length + ' events, ' + timeline.split('\n').length + ' rows');
  return rep.events.length + ' events in ' + (timeline.split('\n').length - 1) + ' rows';
});

check('lint start below a line matches the ride: the head hits that line at once', () => {
  const end = runTrack('inkslide 1\nstart 120 235\nink 100 220 900 400').end;
  expect(end.reason === 'crash' && end.detail === 'head hit ink 100 220 900 400' && end.tick <= 30, JSON.stringify(end));
  expect(lintOf('inkslide 1\nstart 120 205\nink 100 220 900 400').length === 0, 'the suggested start is still flagged');
  return 'crash at tick ' + end.tick;
});

check('lint advice uses the brief numbers: start 20 above, flag 5 to 20 above', () => {
  const msgs = lintCases.flatMap(([, text]) => lintOf(text).map((l) => l.msg));
  expect(msgs.every((m) => !/10 to 30|10 to 20/.test(m)), msgs.filter((m) => /10 to 30|10 to 20/.test(m)).join(' | '));
  expect(msgs.some((m) => m.includes('Put the start 20 units above the line')) && msgs.some((m) => m.includes('Put the flag 5 to 20 units above')), 'advice missing');
  expect(explain(report('inkslide 1\nflag 500 500')).includes('20 units above the first ink line'), 'start hint without lines');
});

// The crash event exactly as logic.js emits it, stepping the ride the way runTrack does.
function crashEventByHand(text) {
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  for (let tick = 1; tick <= 10000; tick++) {
    ctx.tick = tick;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (tick === 1 && validateAction(s, 'player-1', { type: 'load', text }, ctx)) s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    if (isGameOver(s, ctx).over) break;
  }
  return s.events[s.events.length - 1];
}

check('crash line comes from the seg logic.js puts on the crash event', () => {
  for (const text of [texts.get('05-crash.txt'), 'inkslide 1\nstart 120 235\nink 100 220 900 400']) {
    const want = crashEventByHand(text);
    const got = report(text).events.at(-1);
    const { segLines } = parseTrack(text);
    expect(want.kind === 'crash' && want.seg >= 0 && got.seg === want.seg && got.line === segLines[want.seg], JSON.stringify([want, got]));
  }
});

check('speeds in explain are tray-centre movement per tick and never beat topSpeed', () => {
  for (const [file, rep] of reports) {
    const top = rep.summary.stats.topSpeed;
    // Event speeds are rounded to 0.1 u/t, which is 6 u/s.
    const fast = rep.events.filter((ev) => ev.speed !== undefined && ev.speed * 60 > top + 3);
    expect(fast.length === 0, file + ': ' + JSON.stringify(fast[0]) + ' over topSpeed ' + top);
    const m = explain(rep).match(/Speed at the end: [\d.]+ u\/t \(([\d.]+) u\/s; topSpeed ([\d.]+)\)/);
    expect(m && Number(m[1]) <= Number(m[2]) + 0.1 && Number(m[2]) === top, file + ': ' + (m ? m[0] : 'no speed line'));
  }
  const crash = explain(reports.get('05-crash.txt')).match(/Speed at the end: ([\d.]+) u\/t \(([\d.]+) u\/s/);
  return '05-crash ends at ' + crash[1] + ' u/t = ' + crash[2] + ' u/s, topSpeed ' + reports.get('05-crash.txt').summary.stats.topSpeed;
});

check('explain next steps read right for the parser errors added on main', () => {
  const curve = explain(report('inkslide 1\nstart 100 100\nink curve 100 200 99999999 100 200 300'));
  expect(curve.includes('\n  1. Fix text line 3 first (curve needs more than 2000 chords: bring the control point closer), then run again;'), curve);
  const many = ['inkslide 1', 'start 100 100'];
  for (let i = 0; i < 25; i++) many.push('foo ' + i);
  const out = explain(report(many.join('\n')));
  expect((out.match(/\n  text line \d+: unknown keyword/g) || []).length === 20, 'error list');
  expect(out.includes('The parser stops after 20 errors, so more may show up once these are fixed.'), 'cap note');
  expect(!explain(report(INVALID)).includes('parser stops'), 'cap note on a short error list');
  const teapot = explain(reports.get('10-teapot-loop.txt'));
  expect(teapot.includes('MISS Fifty to the Flag: Flag reached, but 190 lines: cut 140') && teapot.includes('Pencil passed: 2 of 90 pencil lines'), 'track 10 numbers');
});

// ---------- SVG ----------

function svgProblems(svg) {
  const stack = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) {
    if (m[1]) {
      if (stack.pop() !== m[2]) return 'unbalanced </' + m[2] + '>';
    } else if (!m[4]) stack.push(m[2]);
  }
  if (stack.length) return 'unclosed ' + stack.join(',');
  if (/NaN|undefined|Infinity/.test(svg)) return 'bad number';
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(svg)) return 'character XML 1.0 forbids';
  if (/<script|href=|url\(/i.test(svg)) return 'script or external reference';
  if (!/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(\d+)" height="(\d+)" viewBox="[-\d. ]+">/.test(svg)) return 'svg header';
  const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/);
  if (Number(w) > 1200 || Number(h) > 960) return 'too big ' + w + 'x' + h;
  return null;
}

for (const [name, rep] of [...reports, ['invalid track', report(INVALID)], ['empty string', report('')]]) {
  check(`toSvg well-formed: ${name}`, () => {
    const svg = toSvg(rep);
    const problem = svgProblems(svg);
    expect(!problem, problem);
    return svg.length + ' bytes';
  });
}

check('toSvg uses the game colours and marks the events', () => {
  const svg = toSvg(reports.get('01-loop.txt'));
  for (const c of ['#f6f1e3', '#1d2340', '#7d838f', 'stroke-dasharray']) expect(svg.includes(c), 'missing ' + c);
  expect(svg.includes('>loop 1</text>') && svg.includes('>gap 1</text>'), 'event markers');
  expect(toSvg(reports.get('03-speed.txt')).includes('#ff7a1a'), 'speed colour');
  expect(toSvg(reports.get('05-crash.txt')).includes('>crash</text>'), 'crash marker');
});

check('toSvg drops characters XML forbids from the name and author', () => {
  const rep = report('inkslide 1\nname bad\u0001na\uFFFEme\nauthor x\uD800y \uD83D\uDE00\nstart 300 280\nink 250 300 1200 400');
  expect(rep.summary.track.name === 'bad\u0001na\uFFFEme', 'the parser no longer passes the control character');
  const svg = toSvg(rep);
  const problem = svgProblems(svg);
  expect(!problem, problem);
  expect(svg.includes('<title>badname</title>'), 'name');
  return 'kept the surrogate pair: ' + toSvg(report('inkslide 1\nname a\uD83D\uDE00b\nstart 300 280\nink 250 300 1200 400')).includes('a\uD83D\uDE00b');
});

// ---------- extractTrack ----------

const TRACK = 'inkslide 1\nname Tiny\nstart 300 280\nink 250 300 1200 400\nflag 1100 375';
const extractCases = [
  ['a bare track returns unchanged', TRACK + '\n', TRACK + '\n'],
  ['a fenced block with prose around it', 'Here is the track:\n\n```text\n' + TRACK + '\n```\n\nIt rides to the flag.', TRACK],
  ['two fenced blocks, one a track', 'Run it with:\n```sh\nnode cli/simulate.mjs t.txt\n```\nTrack:\n~~~\n' + TRACK + '\n~~~\n', TRACK],
  ['a quoted reply', 'Sure.\n\n> ' + TRACK.split('\n').join('\n> ') + '\n\nEnjoy.', TRACK],
  ['a bulleted reply', 'The track:\n' + TRACK.split('\n').map((l) => '- ' + l).join('\n') + '\nDone.', TRACK],
  ['statement lines in prose', 'I made this:\n\n' + TRACK + '\n\nThe start is 20 units above the line.', TRACK],
  ['a reply with no track', 'I could not build a track that reaches the flag.\nstart over?', ''],
  ['a fenced block without a start', '```\nink 1 2 3 4\n```', ''],
  ['a corrected track after the first try', 'First try:\n```\n' + TRACK + '\nink 1200 400 1300 400\n```\nOops, fixed version:\n```\n' + TRACK + '\n```', TRACK],
  ['the last of two unfenced tracks', 'First try:\n\n' + TRACK + '\nink 1200 400 1300 400\n\nFixed:\n\n' + TRACK + '\n\nDone.', TRACK],
  ['a snippet after the track is skipped', '```\n' + TRACK + '\n```\nThe key line:\n```\nink 250 300 1200 400\n```', TRACK],
  ['a wrapper fence around prose and an inner fence', '````markdown\nHere is my answer.\n\n```text\n' + TRACK + '\n```\n\nThanks.\n````', TRACK],
  ['prose inside the only fence', '```\nMy track:\n' + TRACK + '\nHope it works.\n```', TRACK],
];
for (const [name, reply, want] of extractCases) {
  check(`extractTrack: ${name}`, () => {
    const got = extractTrack(reply);
    expect(got === want, JSON.stringify(got));
  });
}

check('extractTrack keeps broken statements for the parser to judge', () => {
  const reply = 'Track:\n```\nstart 300 280\nink 250 300 1200\nflag 1100 375\n```';
  const got = extractTrack(reply);
  expect(got === 'start 300 280\nink 250 300 1200\nflag 1100 375', JSON.stringify(got));
  expect(runTrack(got).errors[0].line === 2, 'parser error line');
});

check('extractTrack keeps a mistyped statement between prose lines inside a fence', () => {
  const got = extractTrack('```\nMy track:\nstart 300 280\nink: 250 300 1200 400\nflag 1100 375\nThat is all.\n```');
  expect(got === 'start 300 280\nink: 250 300 1200 400\nflag 1100 375', JSON.stringify(got));
});

for (const [name, reply, want, msg] of [
  ['a capitalized start line without a header', 'Start 160 300\nink 100 340 900 600', 'Start 160 300\nink 100 340 900 600', 'unknown keyword "Start"'],
  ['capitalized header and start', 'Inkslide 1\nname Cap\nStart 160 300\nink 100 340 900 600', 'Inkslide 1\nname Cap\nStart 160 300\nink 100 340 900 600', 'unknown keyword "Inkslide"'],
  ['a capitalized start line inside a fence', 'Here:\n```\nStart 160 300\nink 100 340 900 600\n```', 'Start 160 300\nink 100 340 900 600', 'unknown keyword "Start"'],
]) {
  check(`extractTrack passes ${name} to the parser for a keyword error`, () => {
    const got = extractTrack(reply);
    expect(got === want, JSON.stringify(got));
    const res = parseTrack(got);
    expect(!res.ok && res.errors.some((e) => e.msg === msg), JSON.stringify(res.errors));
  });
}

// ---------- CLI ----------

function cli(args, input) {
  const result = spawnSync(process.execPath, [SIMULATE, ...args], { cwd: ROOT, encoding: 'utf8', input, timeout: 60000 });
  if (result.error) throw result.error;
  return result;
}

for (const file of files) {
  check(`CLI default output unchanged: ${file}`, () => {
    const summary = runTrack(texts.get(file));
    const plain = cli([join('tracks', file)]);
    expect(plain.stdout === JSON.stringify(summary) + '\n' && plain.status === 0 && plain.stderr === '', 'plain output differs');
    const pretty = cli([join('tracks', file), '--pretty']);
    expect(pretty.stdout === JSON.stringify(summary, null, 2) + '\n' && pretty.status === 0, '--pretty output differs');
  });
}

check('CLI --explain', () => {
  const r = cli(['tracks/05-crash.txt', '--explain']);
  expect(r.status === 0 && r.stdout === explain(reports.get('05-crash.txt')) + '\n', 'status ' + r.status);
  const bad = cli(['-', '--explain'], INVALID);
  expect(bad.status === 1 && bad.stdout.startsWith('Verdict: the track has errors, so the ride never started.'), 'invalid status ' + bad.status);
});

check('CLI --report and --trace', () => {
  const r = cli(['tracks/05-crash.txt', '--report']);
  const rep = JSON.parse(r.stdout);
  expect(r.status === 0 && r.stdout.split('\n').length === 2, 'one JSON line');
  deepStrictEqual(rep, JSON.parse(JSON.stringify(reports.get('05-crash.txt'))));
  const t = JSON.parse(cli(['tracks/05-crash.txt', '--report', '--trace', '100']).stdout);
  expect(t.trace.length === 5 && t.trace[1][0] === 100, 'trace ' + t.trace.map((s) => s[0]));
  const p = cli(['tracks/05-crash.txt', '--report', '--pretty']);
  expect(p.stdout.startsWith('{\n  "summary": {'), '--pretty');
});

check('CLI --map', () => {
  const r = cli(['tracks/01-loop.txt', '--map']);
  expect(r.status === 0 && r.stdout === asciiMap(reports.get('01-loop.txt')) + '\n', 'map differs');
});

check('CLI --svg writes the file and keeps stdout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inkslide-svg-'));
  try {
    const out = join(dir, 'ride.svg');
    const r = cli(['tracks/02-gap.txt', '--svg', out]);
    expect(r.status === 0 && r.stdout === JSON.stringify(runTrack(texts.get('02-gap.txt'))) + '\n', 'stdout');
    expect(readFileSync(out, 'utf8') === toSvg(reports.get('02-gap.txt')), 'file differs');
    const both = cli(['tracks/02-gap.txt', '--explain', '--svg', out]);
    expect(both.status === 0 && both.stdout.startsWith('Verdict: '), 'with --explain');
    const bad = cli(['-', '--svg', out], INVALID);
    expect(bad.status === 1 && svgProblems(readFileSync(out, 'utf8')) === null, 'invalid track');
    const unwritable = cli(['tracks/02-gap.txt', '--svg', join(dir, 'missing', 'x.svg')]);
    expect(unwritable.status === 2 && unwritable.stdout === '' && unwritable.stderr.includes('cannot write'), 'unwritable path');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [args, msg] of [
  [['tracks/01-loop.txt', '--bogus'], 'unknown option --bogus'],
  [['tracks/01-loop.txt', '--explain', '--map'], '--explain and --map exclude each other'],
  [['tracks/01-loop.txt', '--trace', '10'], '--trace only works with --report'],
  [['tracks/01-loop.txt', '--report', '--trace', '0'], '--trace needs a whole number'],
  [['tracks/01-loop.txt', '--svg'], '--svg needs a value'],
  [['--explain'], 'missing track file'],
]) {
  check(`CLI usage error: ${args.join(' ')}`, () => {
    const r = cli(args);
    expect(r.status === 2 && r.stdout === '' && r.stderr.startsWith('simulate: ' + msg), r.status + ' ' + r.stderr.split('\n')[0]);
  });
}

check('CLI --help lists the new flags', () => {
  const r = cli(['--help']);
  expect(r.status === 0 && ['--explain', '--report', '--trace N', '--map', '--svg <file>'].every((f) => r.stdout.includes(f)), 'help text');
});

// ---------- MCP ----------

check('MCP scripted stdio session', () => {
  const crash = texts.get('05-crash.txt');
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'inkslide_brief', arguments: { challenge: 'loop-and-leap' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'inkslide_simulate', arguments: { track: crash } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'inkslide_explain', arguments: { track: crash } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'inkslide_example', arguments: {} } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'inkslide_example', arguments: { id: '05-crash' } } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'inkslide_simulate', arguments: {} } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'inkslide_brief', arguments: { challenge: 'moon' } } },
    { jsonrpc: '2.0', id: 12, method: 'resources/list' },
    { jsonrpc: '2.0', id: 13, method: 'tools/call', params: 'inkslide_brief' },
    { jsonrpc: '2.0', id: 'b', method: 'initialize', params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'old', version: '0' } } },
  ].map((m) => JSON.stringify(m));
  requests.push('{"jsonrpc":"2.0","id":14,"method":', '{"id":15,"method":"ping"}', '{"jsonrpc":"2.0","method":"notifications/unknown"}');
  const r = spawnSync(process.execPath, [MCP], { cwd: ROOT, encoding: 'utf8', input: requests.join('\n') + '\n', timeout: 60000 });
  if (r.error) throw r.error;
  expect(r.status === 0 && r.stderr === '', 'exit ' + r.status + ' ' + r.stderr);
  const out = r.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const byId = new Map(out.map((m) => [m.id, m]));
  expect(out.length === 16, out.length + ' responses');
  expect(out.every((m) => m.jsonrpc === '2.0' && Object.keys(m).length === 3 && ('result' in m) !== ('error' in m)), 'envelope shape');

  const init = byId.get(1).result;
  deepStrictEqual({ ...init, instructions: typeof init.instructions },
    { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'inkslide', title: 'Inkslide', version: '1.0.0' }, instructions: 'string' });
  expect(byId.get('b').result.protocolVersion === '2025-11-25', 'fallback protocol version');
  deepStrictEqual(byId.get(2), { jsonrpc: '2.0', id: 2, result: {} });

  const tools = byId.get(3).result.tools;
  deepStrictEqual(tools.map((t) => t.name), ['inkslide_brief', 'inkslide_simulate', 'inkslide_explain', 'inkslide_example']);
  expect(tools.every((t) => t.description.length > 80 && t.inputSchema.type === 'object' && !('run' in t)), 'tool definitions');
  deepStrictEqual(tools[1].inputSchema.required, ['track']);

  const text = (id) => byId.get(id).result.content[0].text;
  expect(byId.get(4).result.isError === false && text(4) === agentBrief('loop-and-leap'), 'brief text');
  expect(byId.get(4).result.content[1].text.startsWith('TESTING WITH THIS SERVER'), 'brief tool note');
  expect(text(5) === JSON.stringify(runTrack(crash)), 'simulate text');
  expect(text(6) === explain(report(crash)), 'explain text');
  const list = JSON.parse(text(7));
  expect(list.length === TRACKS.length && list[4].id === '05-crash' && list[4].end === 'crash' && list[4].lines === 18, 'example list');
  expect(text(8) === crash, 'example text');

  deepStrictEqual(byId.get(9), { jsonrpc: '2.0', id: 9, error: { code: -32602, message: 'Unknown tool: nope' } });
  expect(byId.get(10).result.isError === true && text(10).startsWith('missing argument "track"'), 'missing track');
  expect(byId.get(11).result.isError === true && text(11).startsWith('unknown challenge "moon"'), 'unknown challenge');
  deepStrictEqual(byId.get(12), { jsonrpc: '2.0', id: 12, error: { code: -32601, message: 'Method not found: resources/list' } });
  expect(byId.get(13).error.code === -32602, 'params not an object');
  deepStrictEqual(out[out.length - 2], { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  deepStrictEqual(out[out.length - 1], { jsonrpc: '2.0', id: 15, error: { code: -32600, message: 'Invalid Request' } });
  return out.length + ' responses to ' + requests.length + ' messages';
});

// One MCP session: send every message, return the parsed stdout lines.
function mcpSession(messages) {
  const input = messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join('\n') + '\n';
  const r = spawnSync(process.execPath, [MCP], { cwd: ROOT, encoding: 'utf8', input, timeout: 60000 });
  if (r.error) throw r.error;
  expect(r.status === 0 && r.stderr === '', 'exit ' + r.status + ' ' + r.stderr);
  return r.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const init = (version) => ({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
const ping = (id) => ({ jsonrpc: '2.0', id, method: 'ping' });
const note = { jsonrpc: '2.0', method: 'notifications/initialized' };

check('MCP batches on protocol 2025-03-26', () => {
  const out = mcpSession([init('2025-03-26'), note, [ping(1), note, ping(2)], [], [note], [init('2025-03-26')]]);
  expect(out.length === 4, out.length + ' responses');
  expect(out[0].result.protocolVersion === '2025-03-26', 'negotiated version');
  deepStrictEqual(out[1], [{ jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: 2, result: {} }]);
  deepStrictEqual(out[2], { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } });
  deepStrictEqual(out[3], [{ jsonrpc: '2.0', id: 0, error: { code: -32600, message: 'Invalid Request: initialize cannot be part of a batch' } }]);
});

check('MCP refuses batches on other protocol versions', () => {
  const out = mcpSession([init('2025-06-18'), [ping(1), ping(2)]]);
  deepStrictEqual(out[1], { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: batches need protocol version 2025-03-26' } });
});

check('MCP rejects inherited property names as tool arguments', () => {
  const call = (id, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'inkslide_example', arguments: args } });
  const out = mcpSession([init('2025-06-18'), '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkslide_example","arguments":{"__proto__":"x"}}}',
    call(2, { toString: 'x' }), call(3, { constructor: '05-crash' })]);
  for (const [i, key] of [[1, '__proto__'], [2, 'toString'], [3, 'constructor']]) {
    const res = out[i].result;
    expect(res.isError === true && res.content[0].text.startsWith('unknown argument "' + key + '"'), JSON.stringify(out[i]));
  }
});

console.log(`PASS ${passed}, FAIL ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
