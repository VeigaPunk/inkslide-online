// Inkslide logic smoke tests — plain node, no dependencies.
// Run: node tests/logic-smoke.mjs   (cwd = inkslide/)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { stripExports } from './runtime-replica.mjs';
import {
  meta, config, SHEET, LIMITS, parseTrack, serializeTrack, runTrack, setup, applyAction,
  validateAction, isGameOver, summarize, viewFor, REFERENCE_TRACK, referenceRoute, sinDeg, cosDeg,
} from '../logic.js';

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('PASS ' + name);
  } else {
    fail++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' — ' + detail));
  }
}

const f = (v) => String(Math.round(v * 100) / 100);

// Split a long line into <=2900-unit ink/speed pieces.
function line(x1, y1, x2, y2, type = 'ink') {
  const out = [];
  const n = Math.ceil(Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1)) / 2900);
  for (let i = 0; i < n; i++) {
    const a = i / n;
    const b = (i + 1) / n;
    out.push(type + ' ' + f(x1 + (x2 - x1) * a) + ' ' + f(y1 + (y2 - y1) * a) + ' ' +
      f(x1 + (x2 - x1) * b) + ' ' + f(y1 + (y2 - y1) * b));
  }
  return out;
}

// Concave arc starting at P along angle a0, radius R, total turn `turn` radians.
function arcFrom(P, a0, R, turn, n) {
  const tx = Math.cos(a0);
  const ty = Math.sin(a0);
  const cx = P[0] + R * ty;
  const cy = P[1] - R * tx;
  const th0 = Math.atan2(P[1] - cy, P[0] - cx);
  const out = [];
  for (let i = 0; i < n; i++) {
    const u0 = th0 - turn * i / n;
    const u1 = th0 - turn * (i + 1) / n;
    out.push('ink ' + f(cx + R * Math.cos(u0)) + ' ' + f(cy + R * Math.sin(u0)) + ' ' +
      f(cx + R * Math.cos(u1)) + ' ' + f(cy + R * Math.sin(u1)));
  }
  const u1 = th0 - turn;
  return { lines: out, end: [cx + R * Math.cos(u1), cy + R * Math.sin(u1)] };
}

function track(name, author, startLine, rest) {
  const head = ['inkslide 1'];
  if (name) head.push('name ' + name);
  if (author) head.push('author ' + author);
  head.push(startLine);
  return head.concat(rest).join('\n');
}

function stepRide(text, maxTicks, stop) {
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  let loopTick = -1;
  for (let t = 1; t <= maxTicks; t++) {
    ctx.tick = t;
    ctx.now = t * 1000 / 60;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (t === 1 && validateAction(s, 'player-1', { type: 'load', text }, ctx)) {
      s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    }
    if (loopTick < 0 && s.stats && s.stats.loops >= 1) loopTick = s.rideTick;
    if (stop && stop(s, t)) break;
    if (isGameOver(s, ctx).over) break;
  }
  return { state: s, loopTick };
}

// ---------------------------------------------------------------------------
// 1. parse / serialize round trip
// ---------------------------------------------------------------------------
const sampleText = [
  '# comments are ignored',
  '# so are these',
  'inkslide 1',
  'name Round Trip',
  'author inkslide',
  'start 120 200 3.5 -1.25',
  'flag 3200 900',
  'ink 0 0 1200 1000',
  'ink 1200 1000 1200.25 1002',
  'speed 100.5 200.25 101.5 201.5',
  'pencil 10 20 30 40',
  'pencil 1.5 0 3 1',
  '',
].join('\n');

const parsed1 = parseTrack(sampleText);
check('parse sample track', parsed1.ok, JSON.stringify(parsed1.errors));
const roundText = serializeTrack(parsed1.track);
const parsed2 = parseTrack(roundText);
check('parse(serialize(track)) round-trips',
  JSON.stringify(parsed1.track) === JSON.stringify(parsed2.track));
check('serialize keeps header/name/author/start/flag',
  roundText.split('\n')[0] === 'inkslide 1' &&
  roundText.indexOf('name Round Trip') >= 0 &&
  roundText.indexOf('author inkslide') >= 0 &&
  roundText.indexOf('start 120 200 3.5 -1.25') >= 0 &&
  roundText.indexOf('flag 3200 900') >= 0);

// ---------------------------------------------------------------------------
// 2. malformed tracks: rejected, first error carries a 1-based line number
// ---------------------------------------------------------------------------
const bigLines = ['inkslide 1', 'start 100 100'];
for (let i = 0; i < 2001; i++) bigLines.push('ink ' + (10 + (i % 100)) + ' ' + (10 + i) + ' ' + (20 + (i % 100)) + ' ' + (10 + i));

const bad = [
  ['unknown keyword', 'start 100 100\nwibble 1 2 3 4'],
  ['wrong arg count', 'start 100 100\nink 10 10 20'],
  ['bad number 1e5', 'start 100 100\nink 10 10 1e5 10'],
  ['bad number 1.234', 'start 100 100\nink 10 10 1.234 10'],
  ['out-of-sheet point', 'start 100 100\nink -5 10 100 200'],
  ['zero-length line', 'start 100 100\nink 100 100 100 100'],
  ['missing start', 'ink 10 10 20 20'],
  ['duplicate start', 'start 100 100\nstart 200 200'],
  ['2001 line segments', bigLines.join('\n')],
  ['text over 131072 chars', '# ' + 'x'.repeat(131080)],
];

for (const [name, text] of bad) {
  const r = parseTrack(text);
  const e = r.errors[0];
  check('rejects: ' + name, !r.ok && !!e && Number.isInteger(e.line) && e.line >= 1,
    JSON.stringify(r.errors.slice(0, 2)));
}

const lineNoCase = parseTrack('start 100 100\n# comment\nwibble 1 2').errors[0];
check('unknown keyword reports its line number', lineNoCase && lineNoCase.line === 3, JSON.stringify(lineNoCase));

// ---------------------------------------------------------------------------
// 3. determinism: three tracks, two runs, byte-identical summaries
// ---------------------------------------------------------------------------
const slope = track('Slope', 'smoke', 'start 260 340 2 0', [
  ...line(260, 400, 960, 1100),
  ...line(960, 1100, 11500, 1100),
  'flag 1200 1100',
]);
const valley = track('Valley', 'smoke', 'start 500 530 2 0', [
  ...line(400, 500, 2000, 1100),
  ...line(2000, 1100, 3600, 500),
]);
const drop1500 = track('Big Drop', 'smoke', 'start 400 200 8 0', [
  ...line(0, 1700, 3000, 1700),
  ...line(3000, 1700, 6000, 1700),
  ...line(6000, 1700, 9000, 1700),
  ...line(9000, 1700, 11500, 1700),
]);

for (const [name, text] of [['reference', REFERENCE_TRACK], ['slope', slope], ['valley', valley]]) {
  const a = JSON.stringify(runTrack(text));
  const b = JSON.stringify(runTrack(text));
  check('deterministic x2: ' + name, a === b);
}

// ---------------------------------------------------------------------------
// 4. idle: empty sheet ends offpage well under 2500 ticks
// ---------------------------------------------------------------------------
const idleCtx = { tick: 0, now: 0 };
let idle = setup(idleCtx, ['player-1']);
for (let t = 1; t <= 2500; t++) {
  idleCtx.tick = t;
  idle = applyAction(idle, null, { type: 'tick' }, idleCtx);
  if (isGameOver(idle, idleCtx).over) break;
}
const idleSum = summarize(idle);
check('idle setup run ends offpage under 2500 ticks',
  idleSum.end && idleSum.end.reason === 'offpage' && idleSum.rideTick < 2500,
  JSON.stringify(idleSum.end) + ' tick ' + idleSum.rideTick);

// ---------------------------------------------------------------------------
// 5. reference track reaches the flag fast
// ---------------------------------------------------------------------------
const refSum = runTrack(REFERENCE_TRACK);
check('REFERENCE_TRACK ends flag', refSum.end && refSum.end.reason === 'flag',
  JSON.stringify(refSum.end));
check('REFERENCE_TRACK under 1500 ride ticks', refSum.rideTick < 1500, String(refSum.rideTick));
check('reference route fits 8 KiB',
  JSON.stringify(referenceRoute(0)).length < 8192,
  String(JSON.stringify(referenceRoute(0)).length));

// ---------------------------------------------------------------------------
// 6. pencil is scenery: same physics stats, pencilPassed > 0
// ---------------------------------------------------------------------------
const pencilBase = track('Pencil Base', 'smoke', 'start 300 260 3 0', [
  ...line(250, 320, 900, 695),
  ...line(900, 695, 1500, 1045),
  ...line(1500, 1045, 2100, 1045),
  'flag 2060 1045',
]);
const pencilExtra = track('Pencil Base', 'smoke', 'start 300 260 3 0', [
  ...line(250, 320, 900, 695),
  ...line(900, 695, 1500, 1045),
  ...line(1500, 1045, 2100, 1045),
  'flag 2060 1045',
  'pencil 400 500 460 300',
  'pencil 700 700 760 450',
  'pencil 1000 900 1100 700',
  'pencil 1200 1000 1300 800',
  'pencil 600 800 660 600',
  'pencil 800 600 900 400',
]);
const baseSum = runTrack(pencilBase);
const pencilSum = runTrack(pencilExtra);
const physicsKeys = ['time', 'distance', 'topSpeed', 'airtime', 'loops', 'gaps'];
const samePhysics = physicsKeys.every((k) => baseSum.stats[k] === pencilSum.stats[k]);
check('pencil lines never change ride physics', samePhysics,
  JSON.stringify(physicsKeys.map((k) => [k, baseSum.stats[k], pencilSum.stats[k]])));
check('pencil lines are counted and crossed',
  pencilSum.track.pencil === 6 && pencilSum.stats.pencilPassed > 0 && baseSum.track.pencil === 0,
  'pencil ' + pencilSum.track.pencil + ' passed ' + pencilSum.stats.pencilPassed);

// ---------------------------------------------------------------------------
// 7. endings
// ---------------------------------------------------------------------------
const crashSum = runTrack(drop1500);
check('1500-unit drop onto flat ground crashes', crashSum.end && crashSum.end.reason === 'crash',
  JSON.stringify(crashSum.end));
check('1500-unit drop detail is hard landing',
  crashSum.end && crashSum.end.detail === 'hard landing', crashSum.end && crashSum.end.detail);

const valleySum = runTrack(valley);
check('V valley stalls within 60 s',
  valleySum.end && valleySum.end.reason === 'stall' && valleySum.stats.time <= 60,
  JSON.stringify(valleySum.end) + ' ' + valleySum.stats.time + 's');

// ---------------------------------------------------------------------------
// 8. tuning goals (physics feel)
// ---------------------------------------------------------------------------
const slope45 = track('45 Slope', 'smoke', 'start 260 340 2 0', [
  ...line(260, 400, 967.11, 1107.11),
  ...line(967.11, 1107.11, 11500, 1107.11),
  'flag 1200 1107',
]);
const s45 = runTrack(slope45);
check('45-degree 1000-unit slope rides smoothly',
  s45.end && s45.end.reason !== 'crash' && s45.stats.distance > 900,
  JSON.stringify(s45.end) + ' dist ' + s45.stats.distance);

const dipArc = arcFrom([500, 600], 0, 1146, 20 * Math.PI / 180, 16);
const arcTrack = track('Arc', 'smoke', 'start 260 600 14 0', [
  ...line(200, 600, 500, 600),
  ...dipArc.lines,
  ...line(dipArc.end[0], dipArc.end[1], dipArc.end[0] + 900, dipArc.end[1]),
]);
const arcSum = runTrack(arcTrack);
check('smooth 400-unit arc does not crash',
  arcSum.end && arcSum.end.reason !== 'crash' && arcSum.stats.distance > 600,
  JSON.stringify(arcSum.end) + ' dist ' + arcSum.stats.distance);

const smallDrop = track('Small Drop', 'smoke', 'start 400 1400 8 0', [
  ...line(0, 1700, 3000, 1700),
  ...line(3000, 1700, 6000, 1700),
  ...line(6000, 1700, 9000, 1700),
  ...line(9000, 1700, 11500, 1700),
]);
const smallSum = runTrack(smallDrop);
check('300-unit drop onto flat ground survives',
  smallSum.end && smallSum.end.reason !== 'crash',
  JSON.stringify(smallSum.end));

// Loop: radius 150, 28 of 32 segments. The last 45 degrees of the ring are left
// open at the entry, because a closed circle tangent to its approach puts the
// closing wall inside the head's 40-unit clearance for ~100 units of approach.
const LOOP_R = 150;
const LOOP_CX = 2200;
const LOOP_CY = 1357 - LOOP_R;
const loopRing = [];
for (let k = 0; k < 28; k++) {
  const t0 = Math.PI / 2 - 2 * Math.PI * k / 32;
  const t1 = Math.PI / 2 - 2 * Math.PI * (k + 1) / 32;
  loopRing.push('ink ' + f(LOOP_CX + LOOP_R * Math.cos(t0)) + ' ' + f(LOOP_CY + LOOP_R * Math.sin(t0)) + ' ' +
    f(LOOP_CX + LOOP_R * Math.cos(t1)) + ' ' + f(LOOP_CY + LOOP_R * Math.sin(t1)));
}
const loopEntry = arcFrom([1200, 1240], Math.PI / 4, 400, 45 * Math.PI / 180, 8);
const loopTrack = track('Loop', 'smoke', 'start 300 300 3 0', [
  ...line(280, 320, 1200, 1240),
  ...loopEntry.lines,
  ...line(1483, 1357, 1750, 1357),
  ...line(1750, 1357, LOOP_CX, 1357, 'speed'),
  ...loopRing,
]);
const loopRun = stepRide(loopTrack, 900, (s) => s.stats && s.stats.loops >= 1);
const loopOk = loopRun.loopTick > 0 && (!loopRun.state.end || loopRun.state.end.reason !== 'crash');
check('150-radius loop is completed without crashing', loopOk,
  'firstLoopAt ' + loopRun.loopTick + ' end ' + JSON.stringify(loopRun.state.end));

const gapTrack = track('Gap', 'smoke', 'start 200 240 2 0', [
  ...line(180, 300, 1200, 671),
  ...line(1550, 971, 2600, 971),
  'flag 2500 971',
]);
const gapSum = runTrack(gapTrack);
check('a leap over a gap is counted',
  gapSum.stats.gaps >= 1 && gapSum.end && gapSum.end.reason !== 'crash',
  JSON.stringify(gapSum.end) + ' gaps ' + gapSum.stats.gaps);

// ---------------------------------------------------------------------------
// 9. 2000-segment track stays fast (seeded LCG in the test)
// ---------------------------------------------------------------------------
let seed = 12345;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const bigTrackLines = ['inkslide 1', 'name Two Thousand', 'author smoke', 'start 200 5095 2 0'];
bigTrackLines.push(...line(100, 5100, 11900, 5240));
for (let i = 0; i < 1995; i++) {
  const x = Math.round((100 + rnd() * 11500) * 100) / 100;
  const y = Math.round((5500 + rnd() * 380) * 100) / 100;
  const dx = Math.round((rnd() * 60 - 30) * 100) / 100;
  const dy = Math.round((rnd() * 20 - 10) * 100) / 100;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) { bigTrackLines.push('ink ' + f(x) + ' ' + f(y) + ' ' + f(x + 2) + ' ' + f(y + 2)); continue; }
  bigTrackLines.push('ink ' + f(x) + ' ' + f(y) + ' ' + f(x + dx) + ' ' + f(y + dy));
}
const bigTrack = bigTrackLines.join('\n');
const bigParsed = parseTrack(bigTrack);
check('2000-segment track parses', bigParsed.ok && bigParsed.track.segs.length === 2000,
  JSON.stringify(bigParsed.errors.slice(0, 2)) + ' segs ' + (bigParsed.track ? bigParsed.track.segs.length : -1));
const startMs = Date.now();
const bigSum = runTrack(bigTrack);
const elapsed = Date.now() - startMs;
const perTick = elapsed / Math.max(1, bigSum.rideTick);
check('2000-segment track under 5 ms per tick', perTick < 5,
  elapsed + ' ms / ' + bigSum.rideTick + ' ticks = ' + perTick.toFixed(3) + ' ms');

// ---------------------------------------------------------------------------
// 10. contract shape
// ---------------------------------------------------------------------------
check('meta is single-player at 60 ticks', meta.minPlayers === 1 && meta.maxPlayers === 1 && meta.tickRate === 60 && meta.serverTick === true);
check('sheet and limits match the contract', SHEET.w === 12000 && SHEET.h === 6000 && LIMITS.maxLines === 2000 &&
  LIMITS.maxChars === 131072 && LIMITS.maxRideTicks === 9000 && LIMITS.maxSegLen === 3000);
const fin = runTrack(REFERENCE_TRACK);
const view = viewFor(setup({ tick: 0, now: 0 }, ['player-1']));
check('viewFor drops segs and buffer, adds trackInfo',
  view.track && view.track.segs === undefined && view.buffer === undefined &&
  view.trackInfo && view.trackInfo.lines === 0, JSON.stringify(Object.keys(view)));
const finKeys = Object.keys(fin);
check('summary key order is stable',
  JSON.stringify(finKeys) === JSON.stringify(['phase', 'result', 'rideTick', 'track', 'stats', 'end', 'errors']) &&
  JSON.stringify(Object.keys(fin.stats)) === JSON.stringify(['time', 'distance', 'topSpeed', 'airtime', 'loops', 'gaps', 'lines', 'pencilPassed']),
  JSON.stringify(finKeys));
const tooLong = 'x'.repeat(LIMITS.maxChars + 1);
const longLoadState = setup({ tick: 0, now: 0 }, ['player-1']);
check('validateAction accepts oversized load (the parser reports it)',
  validateAction(longLoadState, 'player-1', { type: 'load', text: tooLong }, { tick: 0 }) === true);

// ---------------------------------------------------------------------------
// 11. adversarial-review fixes
// ---------------------------------------------------------------------------
// 1. error text is bounded
const longTok = 'z'.repeat(3000);
const manyErrLines = ['inkslide 1', 'start 100 100'];
for (let i = 0; i < 20; i++) manyErrLines.push(longTok);
const manyErrSum = runTrack(manyErrLines.join('\n'));
const manyErrBytes = JSON.stringify(manyErrSum).length;
check('20 long errors keep the summary under 4 KiB',
  manyErrSum.errors.length === 20 && manyErrBytes < 4096,
  manyErrSum.errors.length + ' errors, ' + manyErrBytes + ' bytes');

const oneBigTok = 'q'.repeat(131000);
const oneBigText = 'start 100 100\n' + oneBigTok;
const oneBigSum = runTrack(oneBigText);
check('one 131000-char token keeps summary and detail small',
  JSON.stringify(oneBigSum).length < 4096 &&
  oneBigSum.end.detail.length < 100 &&
  oneBigSum.errors[0].msg.length < 100,
  JSON.stringify(oneBigSum).length + ' bytes, detail ' + (oneBigSum.end && oneBigSum.end.detail.length));

const bigCtx = { tick: 0, now: 0 };
let bigState = setup(bigCtx, ['player-1']);
bigState = applyAction(bigState, 'player-1', { type: 'load', text: oneBigText }, bigCtx);
const bigInvalid = bigState.events.filter((e) => e.kind === 'invalid').pop();
check('invalid event detail is bounded', !!bigInvalid && bigInvalid.detail.length < 100,
  bigInvalid && bigInvalid.detail.length);

// 2. append overflow -> ride invalid with the size message
const ovCtx = { tick: 0, now: 0 };
let ov = setup(ovCtx, ['player-1']);
const chunkA = 'a'.repeat(100000);
const chunkB = 'b'.repeat(40000);
check('validateAction only requires a string for load/append',
  validateAction(ov, 'player-1', { type: 'append', text: chunkB }, ovCtx) === true &&
  validateAction(ov, 'player-1', { type: 'load', text: oneBigText }, ovCtx) === true);
ov = applyAction(ov, 'player-1', { type: 'append', text: chunkA }, ovCtx);
const buffered = ov.buffer.length;
ov = applyAction(ov, 'player-1', { type: 'append', text: chunkB }, ovCtx);
check('append past 131072 sets overflow and stops growing the buffer',
  ov.overflow === true && ov.buffer.length === buffered,
  'overflow ' + ov.overflow + ' buffer ' + ov.buffer.length);
ov = applyAction(ov, 'player-1', { type: 'ride' }, ovCtx);
check('ride after overflow ends invalid with the size message',
  ov.phase === 'loss' && !!ov.end && ov.end.reason === 'invalid' &&
  ov.errors.length === 1 && ov.errors[0].msg === 'track text is longer than 131072 characters' &&
  ov.track.segs.length === 0,
  JSON.stringify(ov.end) + ' ' + JSON.stringify(ov.errors));
check('load and ride clear buffer and overflow', ov.buffer === '' && ov.overflow === false);

const longLoadSum = runTrack('start 100 100\n' + 'x'.repeat(131060));
check('load over 131072 reports the size error, not offpage',
  !!longLoadSum.end && longLoadSum.end.reason === 'invalid' &&
  longLoadSum.errors[0].msg === 'track text is longer than 131072 characters',
  JSON.stringify(longLoadSum.end) + ' ' + JSON.stringify(longLoadSum.errors));

// 3. flag must be at least 100 units from the start
const flagAtStart = parseTrack('start 500 500\nflag 500 500');
const flag99 = parseTrack('start 500 500\nflag 500 599');
const flag100 = parseTrack('start 500 500\nflag 500 600');
check('flag on the start is rejected',
  !flagAtStart.ok && flagAtStart.errors.some((e) => e.msg === 'flag must be at least 100 units from the start'),
  JSON.stringify(flagAtStart.errors));
check('flag closer than 100 units is rejected', !flag99.ok, JSON.stringify(flag99.errors));
check('flag at exactly 100 units is accepted', flag100.ok, JSON.stringify(flag100.errors));

// 4. invalid load/ride resets the track to the empty default
const invCtx = { tick: 0, now: 0 };
let inv = setup(invCtx, ['player-1']);
inv = applyAction(inv, 'player-1', { type: 'load', text: REFERENCE_TRACK }, invCtx);
inv = applyAction(inv, 'player-1', { type: 'load', text: 'start 10 10\nnope 1 2' }, invCtx);
const invSum = summarize(inv);
check('invalid load resets track to the empty default sheet',
  !!invSum.end && invSum.end.reason === 'invalid' && invSum.track.name === '' &&
  invSum.track.lines === 0 && invSum.track.flag === false && inv.track.segs.length === 0,
  JSON.stringify(invSum.track));

// 5. restart keeps the buffer
const rbCtx = { tick: 0, now: 0 };
let rb = setup(rbCtx, ['player-1']);
rb = applyAction(rb, 'player-1', { type: 'append', text: 'start 500 500' }, rbCtx);
rb = applyAction(rb, 'player-1', { type: 'restart' }, rbCtx);
check('restart keeps the buffer', rb.buffer === 'start 500 500', JSON.stringify(rb.buffer));

// 6. -0 and serialize name/author sanitising
const negZero = parseTrack('start -0 200 -0 0');
check('-0 parses as 0',
  negZero.ok && Object.is(negZero.track.start[0], 0) && Object.is(negZero.track.start[2], 0),
  JSON.stringify(negZero.track.start));
check('serialize writes -0 as 0', serializeTrack(negZero.track).indexOf('start 0 200') >= 0,
  serializeTrack(negZero.track));
const messy = { name: 'a\nink 0 0 50 0', author: 'x'.repeat(70) + '\r', start: [500, 500, 2, 0], flag: null, segs: [] };
const messyBack = parseTrack(serializeTrack(messy));
check('serialize strips newlines from name/author and clips to 60',
  messyBack.ok && messyBack.track.name === 'aink 0 0 50 0' && messyBack.track.author.length === 60,
  JSON.stringify(messyBack.errors));

// 7. strict whitespace: only spaces/tabs split fields; a BOM and a trailing CR are ignored
check('leading BOM is ignored', parseTrack('\uFEFFstart 100 100').ok);
check('trailing NBSP is rejected', !parseTrack('start 100 100\u00A0').ok);
check('NBSP between fields is rejected', !parseTrack('start\u00A0100 200').ok);
check('VT and FF are rejected',
  !parseTrack('start 100\u000B200').ok && !parseTrack('start 100\u000C200').ok);
check('tabs and a trailing CR still parse', parseTrack('inkslide 1\r\nstart\t100\t200\r').ok);

// 8. stacked speed lines do not stack the boost
function firstSpeedMove(text) {
  const parsed = parseTrack(text);
  const speedIdx = new Set();
  parsed.track.segs.forEach((seg, i) => { if (seg[4] === 1) speedIdx.add(i); });
  const ctx = { tick: 0, now: 0 };
  let s = setup(ctx, ['player-1']);
  let prev = null;
  for (let t = 1; t <= 800; t++) {
    ctx.tick = t;
    ctx.now = t * 1000 / 60;
    s = applyAction(s, null, { type: 'tick' }, ctx);
    if (t === 1) s = applyAction(s, 'player-1', { type: 'load', text }, ctx);
    const p = s.rider.pts;
    const cx = (p[0][0] + p[1][0]) / 2;
    const cy = (p[0][1] + p[1][1]) / 2;
    if (t === 1) { prev = [cx, cy]; continue; }
    const move = Math.sqrt((cx - prev[0]) * (cx - prev[0]) + (cy - prev[1]) * (cy - prev[1]));
    if (s.rider.touching.some((i) => speedIdx.has(i))) return move;
    prev = [cx, cy];
    if (s.end) return -1;
  }
  return -2;
}
const speedOne = ['inkslide 1', 'start 260 560 4 0', 'ink 200 600 500 600', 'speed 500 600 900 600', 'ink 900 600 1200 600'].join('\n');
const speedManyLines = ['inkslide 1', 'start 260 560 4 0', 'ink 200 600 500 600'];
for (let i = 0; i < 30; i++) speedManyLines.push('speed 500 600 900 600');
speedManyLines.push('ink 900 600 1200 600');
const moveOne = firstSpeedMove(speedOne);
const moveMany = firstSpeedMove(speedManyLines.join('\n'));
check('stacked speed lines give the same boost as one',
  moveOne > 0 && moveMany > 0 && Math.abs(moveOne - moveMany) < 0.3,
  'one ' + moveOne.toFixed(3) + ' vs 30 ' + moveMany.toFixed(3));

// ---------------------------------------------------------------------------
// 12. shapes: polylines, arcs and curves expand at parse time
// ---------------------------------------------------------------------------
const segLen = (s) => Math.sqrt((s[2] - s[0]) * (s[2] - s[0]) + (s[3] - s[1]) * (s[3] - s[1]));
const chained = (segs) => segs.every((s, i) => i === 0 || (s[0] === segs[i - 1][2] && s[1] === segs[i - 1][3]));
const onlySegs = (text) => parseTrack('start 100 100\n' + text);

// sine and cosine in degrees
let trigErr = 0;
for (let a = -1080; a <= 1080; a += 0.01) {
  const rad = a * Math.PI / 180;
  trigErr = Math.max(trigErr, Math.abs(sinDeg(a) - Math.sin(rad)), Math.abs(cosDeg(a) - Math.cos(rad)));
}
check('sinDeg/cosDeg within 1e-9 of Math.sin/cos over -1080..1080 step 0.01', trigErr < 1e-9, String(trigErr));
const quadrants = [[0, 0, 1], [90, 1, 0], [180, 0, -1], [270, -1, 0], [360, 0, 1], [-90, -1, 0], [-180, 0, -1], [450, 1, 0], [-630, 1, 0]];
check('sinDeg/cosDeg exact at multiples of 90 (no -0)',
  quadrants.every(([a, s, c]) => Object.is(sinDeg(a), s) && Object.is(cosDeg(a), c)),
  JSON.stringify(quadrants.map(([a]) => [a, sinDeg(a), cosDeg(a)])));

// polylines
const poly = onlySegs('ink 100 300 400 420 700 430 900 380 1000 390');
check('polyline of 5 points gives 4 segments sharing endpoints',
  poly.ok && poly.track.segs.length === 4 && chained(poly.track.segs) &&
  JSON.stringify(poly.track.segs[0]) === '[100,300,400,420,0]' && JSON.stringify(poly.track.segs[3]) === '[900,380,1000,390,0]',
  JSON.stringify(poly.track.segs));
const single = onlySegs('speed 10.5 20 30 40.25');
check('a 4-number line is one segment, serialized unchanged',
  single.ok && JSON.stringify(single.track.segs) === '[[10.5,20,30,40.25,1]]' &&
  serializeTrack(single.track).split('\n').pop() === 'speed 10.5 20 30 40.25',
  JSON.stringify(single.track.segs));
for (const [name, stmt, msg] of [
  ['odd count', 'ink 1 2 3 4 5', 'ink expects an even count of at least 4 numbers'],
  ['under 4', 'pencil 1 2', 'pencil expects an even count of at least 4 numbers'],
  ['no numbers', 'speed', 'speed expects an even count of at least 4 numbers'],
]) {
  const r = parseTrack('start 100 100\n\n# note\n' + stmt);
  check('polyline rejects ' + name + ' on its line', !r.ok && r.errors[0].line === 4 && r.errors[0].msg === msg,
    JSON.stringify(r.errors));
}
const badPiece = parseTrack('start 100 100\nink 500 500 600 500\nink 100 100 200 100 200 100 300 100');
check('failed polyline adds no segments and names the piece',
  !badPiece.ok && badPiece.track.segs.length === 1 && badPiece.segLines.length === 1 &&
  badPiece.errors[0].line === 3 && badPiece.errors[0].msg === 'line must be at least 1 unit long (points 2-3)',
  JSON.stringify(badPiece.errors) + ' segs ' + badPiece.track.segs.length);
const badPoint = onlySegs('ink 100 100 200 100 12001 100');
check('polyline names the point outside the sheet',
  !badPoint.ok && badPoint.track.segs.length === 0 && badPoint.errors[0].msg === 'line point is outside the sheet (point 3)',
  JSON.stringify(badPoint.errors));

// arcs
const arcA = onlySegs('ink arc 1000 1000 150 0 90').track.segs;
check('arc runs from a0 to a1 with exact end points',
  arcA.length >= 2 && arcA[0][0] === 1150 && arcA[0][1] === 1000 &&
  arcA[arcA.length - 1][2] === 1000 && arcA[arcA.length - 1][3] === 1150,
  JSON.stringify([arcA[0], arcA[arcA.length - 1]]));
check('arc chords share endpoints and are 1..24 units long',
  chained(arcA) && arcA.every((s) => segLen(s) >= 1 && segLen(s) <= 24),
  arcA.map(segLen).join(','));
check('increasing angles turn clockwise on screen (0 right, 90 down)',
  arcA[0][3] > 1000 && arcA[0][2] < 1150, JSON.stringify(arcA[0]));
const arcB = onlySegs('ink arc 1000 1000 150 0 -90').track.segs;
check('decreasing angles run the other way (0 right, -90 up)',
  arcB[0][3] < 1000 && arcB[arcB.length - 1][2] === 1000 && arcB[arcB.length - 1][3] === 850 && chained(arcB),
  JSON.stringify([arcB[0], arcB[arcB.length - 1]]));
for (const sweep of ['17.5 377.5', '200 -160']) {
  const ring = onlySegs('ink arc 3000 2000 400 ' + sweep).track.segs;
  const a = ring[0];
  const z = ring[ring.length - 1];
  check('full circle (' + sweep + ') closes exactly on its first point',
    ring.length > 100 && chained(ring) && z[2] === a[0] && z[3] === a[1] && ring.every((s) => segLen(s) <= 24),
    JSON.stringify([a, z, ring.length]));
}
const tinyArc = onlySegs('ink arc 500 500 1 0 30');
check('tiny arc is rejected, not drawn with sub-unit chords',
  !tinyArc.ok && tinyArc.track.segs.length === 0 && tinyArc.errors[0].msg === 'arc is too small: its ends are under 1 unit apart',
  JSON.stringify(tinyArc.errors));
const smallArc = onlySegs('ink arc 500 500 1 0 180');
check('small arc keeps only chords of at least 1 unit',
  smallArc.ok && smallArc.track.segs.length >= 1 && smallArc.track.segs.every((s) => segLen(s) >= 1) && chained(smallArc.track.segs),
  JSON.stringify(smallArc.track.segs));
for (const [name, stmt, msg] of [
  ['argument count', 'speed arc 1 2 3 4', 'speed arc expects 5 numbers: cx cy r a0 a1'],
  ['zero sweep', 'ink arc 500 500 100 45 45', 'arc sweep must be between -360 and 360 and not 0'],
  ['sweep over 360', 'ink arc 500 500 100 0 360.01', 'arc sweep must be between -360 and 360 and not 0'],
  ['sweep under -360', 'ink arc 500 500 100 10 -350.5', 'arc sweep must be between -360 and 360 and not 0'],
  ['radius 0.5', 'ink arc 500 500 0.5 0 90', 'arc radius must be between 1 and 3000'],
  ['radius 3001', 'ink arc 5000 3000 3001 0 90', 'arc radius must be between 1 and 3000'],
  ['outside the sheet', 'ink arc 50 500 100 90 270', 'arc goes outside the sheet'],
  ['long bad token', 'ink arc 500 500 100 0 ' + '9'.repeat(40) + 'x', 'invalid number "' + '9'.repeat(24) + '…"'],
]) {
  const r = parseTrack('start 100 100\nink 10 10 20 10\n' + stmt);
  check('arc rejects ' + name + ' on its line',
    !r.ok && r.errors[0].line === 3 && r.errors[0].msg === msg && r.track.segs.length === 1, JSON.stringify(r.errors));
}

// curves
const curve = onlySegs('pencil curve 900 380 1000 330 1100 380').track.segs;
const bez = (t, a, c, b) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;
check('curve runs from its start to its end along the Bezier',
  curve[0][0] === 900 && curve[0][1] === 380 && curve[curve.length - 1][2] === 1100 && curve[curve.length - 1][3] === 380 &&
  curve.every((s, i) => Math.abs(s[0] - bez(i / curve.length, 900, 1000, 1100)) <= 0.005 &&
    Math.abs(s[1] - bez(i / curve.length, 380, 330, 380)) <= 0.005) && curve.every((s) => s[4] === 2),
  JSON.stringify(curve));
check('curve chords share endpoints and are 1..24 units long',
  curve.length >= 2 && chained(curve) && curve.every((s) => segLen(s) >= 1 && segLen(s) <= 24), curve.map(segLen).join(','));
const easeIn = onlySegs('ink curve 100 1000 100 1000 2000 1000').track.segs;
check('curve with its control on an end point has no sub-unit chords',
  easeIn.length >= 2 && chained(easeIn) && easeIn.every((s) => segLen(s) >= 1 && segLen(s) <= 24) &&
  easeIn[easeIn.length - 1][2] === 2000, easeIn.length + ' chords, min ' + Math.min(...easeIn.map(segLen)));
const ctrlOut = onlySegs('ink curve 10 10 -5 100 10 190');
check('curve control point may sit off the sheet while the curve stays on it', ctrlOut.ok, JSON.stringify(ctrlOut.errors));
const curveOut = parseTrack('start 100 100\n\nink curve 10 100 -200 200 10 300');
check('curve leaving the sheet is rejected on its line with no segments',
  !curveOut.ok && curveOut.errors[0].line === 3 && curveOut.errors[0].msg === 'curve goes outside the sheet' && curveOut.track.segs.length === 0,
  JSON.stringify(curveOut.errors));
const curveArgs = onlySegs('ink curve 1 2 3 4 5');
check('curve argument count message', !curveArgs.ok && curveArgs.errors[0].msg === 'ink curve expects 6 numbers: x1 y1 cx cy x2 y2',
  JSON.stringify(curveArgs.errors));

// the 2000-segment cap counts expanded segments
const capLines = ['inkslide 1', 'start 100 100'];
for (let i = 0; i < 1990; i++) capLines.push('ink 100 ' + (200 + i) + ' 200 ' + (200 + i));
capLines.push('ink arc 5000 3000 300 0 90', 'ink arc 5000 3000 300 90 180', 'ink 10 10 20 10');
const capped = parseTrack(capLines.join('\n'));
const capErrors = capped.errors.filter((e) => e.msg === 'track has more than 2000 line segments');
check('expanded segments overflowing the cap are reported once, on the overflowing statement',
  !capped.ok && capErrors.length === 1 && capErrors[0].line === 1993 && capped.track.segs.length === 1990,
  JSON.stringify(capped.errors) + ' segs ' + capped.track.segs.length);
const farControl = parseTrack('start 100 100\nink curve 100 100 30000 300 600 300\nink 100 200 400 200\nflag 380 190');
check('a curve needing more than 2000 chords is a curve error that does not stop later statements',
  !farControl.ok && farControl.errors.length === 1 && farControl.errors[0].line === 2 &&
  farControl.errors[0].msg === 'curve needs more than 2000 chords: bring the control point closer' &&
  JSON.stringify(farControl.track.segs) === '[[100,200,400,200,0]]' && JSON.stringify(farControl.track.flag) === '[380,190]',
  JSON.stringify(farControl.errors) + ' segs ' + farControl.track.segs.length);

// arc chord counts: one chord per 30 degrees at least; radius 42 and up keep ceil(L / 21.9)
const arcCount = (stmt) => onlySegs(stmt).track.segs.length;
check('small arcs get a chord per 30 degrees, without sub-unit chords or a there-and-back circle',
  arcCount('pencil arc 3330 935 15 180 360') === 6 && arcCount('pencil arc 500 500 10 0 360') === 12 &&
  arcCount('pencil arc 500 500 1 0 360') === 5 && arcCount('pencil arc 500 500 1 0 135') === 2 &&
  ['pencil arc 500 500 1 0 360', 'pencil arc 500 500 2.5 0 360', 'pencil arc 500 500 4 -45 300'].every((s) => onlySegs(s).track.segs.every((g) => segLen(g) >= 1)),
  ['pencil arc 3330 935 15 180 360', 'pencil arc 500 500 10 0 360', 'pencil arc 500 500 1 0 360', 'pencil arc 500 500 1 0 135'].map(arcCount).join(','));
const bigArcCounts = [];
for (const r of [42, 42.5, 60, 100, 517.25, 2999.99]) {
  for (const sweep of [5, 15, 29.99, 30, 30.01, 45, 90, 179, 295, 359.99, 360]) {
    const turn = Math.round(sweep * 100);
    const want = Math.max(2, Math.ceil(r * turn / 100 * 0.017453292519943295 / 21.9));
    const got = arcCount('ink arc 6000 3000 ' + r + ' 10 ' + (1000 + turn) / 100);
    if (got !== want) bigArcCounts.push([r, sweep, got, want]);
  }
}
check('arcs of radius 42 and up keep max(2, ceil(L / 21.9)) chords; the loop recipe stays 24',
  bigArcCounts.length === 0 && arcCount('ink arc 2490 1635 100 90 -205') === 24, JSON.stringify(bigArcCounts));
const edgeCircle = onlySegs('ink arc 3000 3000 3000 0 360');
const pastEdge = onlySegs('ink arc 2999 3000 3000 0 360');
check('a circle touching the sheet edges is kept; one a unit past it is rejected',
  edgeCircle.ok && edgeCircle.track.segs.length === 861 && !pastEdge.ok && pastEdge.errors[0].msg === 'arc goes outside the sheet',
  JSON.stringify(edgeCircle.errors) + ' ' + JSON.stringify(pastEdge.errors));

// parse time: the platform VM gives a call 50 ms; texts at the 131072-character cap made of
// the costliest statements must parse well inside it, cold, in a fresh VM like the platform's
const vmLogic = stripExports(readFileSync(new URL('../logic.js', import.meta.url), 'utf8')) + '\nglobalThis.parse = parseTrack;';
const fillText = (stmts) => {
  const out = ['inkslide 1', 'start 100 100'];
  let len = 30;
  for (let i = 0; len < LIMITS.maxChars - 64; i++) {
    const s = stmts[Math.min(i, stmts.length - 1)];
    out.push(s);
    len += s.length + 1;
  }
  return out.join('\n');
};
const hostile = [
  ['full circles', fillText(['ink arc 6000 3000 2999 0 360'])],
  ['off-sheet circles', fillText(['ink arc 100 100 2999 0 360'])],
  ['off-sheet partial arcs', fillText(['ink arc 6000 2000 2999 181 269'])],
  ['late-exit curves', fillText(['ink curve 11448 3144 -8894 6731 10746 5831'])],
  ['far-control curves', fillText(['ink curve 100 100 30000 300 600 300'])],
  ['1000-chord curves', fillText(['ink curve 1 1 11000 5000 11999 1'])],
  ['tiny circles', fillText(['pencil arc 100 100 1 0 360'])],
  ['18 late-exit curves, then lines', fillText([...Array(18).fill('ink curve 11448 3144 -8894 6731 10746 5831'), 'ink 1 1 2 2'])],
  ['2-point lines', fillText(['ink 1 1 2 2'])],
];
let worstParse = 0;
let worstName = '';
for (const [name, text] of hostile) {
  const sandbox = vm.createContext(Object.create(null));
  vm.runInContext(vmLogic, sandbox);
  sandbox.text = text;
  const t0 = performance.now();
  vm.runInContext('parse(text)', sandbox);
  const ms = performance.now() - t0;
  if (ms > worstParse) { worstParse = ms; worstName = name; }
}
check('worst 128 KB parse stays inside the 50 ms VM budget (' + worstParse.toFixed(1) + ' ms, ' + worstName + ')',
  worstParse < 50, worstParse.toFixed(1) + ' ms for ' + worstName);

// segLines, round trip, determinism
const shapesText = [
  '# mixed shapes',        // 1
  'inkslide 1',            // 2
  'start 340 290',         // 3
  '',                      // 4
  'ink 330 300 1190 1530', // 5
  'ink curve 1190 1530 1330 1720 1560 1720', // 6
  '# lead',                // 7
  'ink 1560 1720 1960 1720 2360 1720',       // 8
  '',                      // 9
  'ink arc 2490 1635 100 90 -205',           // 10
  'ink 2430 1895 2530 2160',                 // 11
  'ink curve 2530 2160 2580 2300 2720 2300', // 12
  'speed 2720 2300 3000 2300',               // 13
  'pencil arc 3300 2100 80 0 360',           // 14
  'ink 3000 2300 3700 2300',                 // 15
  'flag 3500 2282',
].join('\n');
const shapes = parseTrack(shapesText);
const byLine = {};
for (const ln of shapes.segLines) byLine[ln] = (byLine[ln] || 0) + 1;
check('segLines is parallel to segs and names each statement line',
  shapes.ok && shapes.segLines.length === shapes.track.segs.length &&
  JSON.stringify(Object.keys(byLine).map(Number)) === '[5,6,8,10,11,12,13,14,15]' &&
  byLine[5] === 1 && byLine[8] === 2 && byLine[11] === 1 && byLine[13] === 1 && byLine[15] === 1 &&
  shapes.segLines.every((ln, i) => i === 0 || ln >= shapes.segLines[i - 1]),
  JSON.stringify(byLine) + ' ' + JSON.stringify(shapes.errors));
check('segLines stays off the track object', !('segLines' in shapes.track) &&
  JSON.stringify(Object.keys(shapes.track)) === '["name","author","start","flag","segs"]');
const shapesSerial = serializeTrack(shapes.track);
const shapesBack = parseTrack(shapesSerial);
check('parse(serialize(track)) round-trips a track written with all three shapes',
  shapesBack.ok && JSON.stringify(shapesBack.track) === JSON.stringify(shapes.track) &&
  shapesSerial.split('\n').slice(2).every((l) => /^(ink|speed|pencil)( -?\d+(\.\d{1,2})?){4}$/.test(l) || /^flag /.test(l)),
  JSON.stringify(shapesBack.errors));
check('two parses of the same shapes are byte-identical',
  JSON.stringify(parseTrack(shapesText)) === JSON.stringify(shapes));

// physics
const shapesRide = runTrack(shapesText);
check('arc loop and polyline track rides to the flag with a loop and a gap',
  shapesRide.end && shapesRide.end.reason === 'flag' && shapesRide.stats.loops >= 1 && shapesRide.stats.gaps >= 1,
  JSON.stringify(shapesRide.end) + ' loops ' + shapesRide.stats.loops + ' gaps ' + shapesRide.stats.gaps);
const noPencil = runTrack(shapesText.replace('pencil arc 3300 2100 80 0 360', '') + '\npencil arc 2490 1635 100 0 360\npencil curve 330 300 1000 300 1190 1530');
const noPencilBase = runTrack(shapesText.replace('pencil arc 3300 2100 80 0 360', ''));
check('pencil arcs and curves never change ride physics',
  physicsKeys.every((k) => noPencil.stats[k] === noPencilBase.stats[k]) && noPencil.end.tick === noPencilBase.end.tick &&
  noPencil.track.pencil > noPencilBase.track.pencil,
  JSON.stringify(physicsKeys.map((k) => [k, noPencil.stats[k], noPencilBase.stats[k]])));

// head-crash detail names the segment, not its index
const crashText = readFileSync(new URL('../tracks/05-crash.txt', import.meta.url), 'utf8');
const crashRide = runTrack(crashText);
const crashParse = parseTrack(crashText);
const crashIdx = crashParse.track.segs.findIndex((s) => 'head hit ink ' + s.slice(0, 4).join(' ') === crashRide.end.detail);
check('05-crash head-crash detail names the floor segment and its source line',
  crashRide.end.detail === 'head hit ink 1500 1900 4400 1900' && crashIdx === 2 &&
  crashText.split('\n')[crashParse.segLines[crashIdx] - 1] === 'ink 1500 1900 4400 1900',
  crashRide.end.detail + ' at line ' + (crashIdx >= 0 ? crashParse.segLines[crashIdx] : -1));
const crashEvent = stepRide(crashText, 10000).state.events.find((e) => e.kind === 'crash');
const landingEvent = stepRide(drop1500, 10000).state.events.find((e) => e.kind === 'crash');
check('head-crash event carries the segment index; other crashes do not',
  !!crashEvent && crashEvent.seg === 2 && crashEvent.detail === crashRide.end.detail &&
  !!landingEvent && landingEvent.detail === 'hard landing' && !('seg' in landingEvent),
  JSON.stringify([crashEvent, landingEvent]));

// ---------------------------------------------------------------------------
console.log('');
console.log((fail === 0 ? 'PASS' : 'FAIL') + ' total: ' + pass + ' passed, ' + fail + ' failed');
if (fail > 0) process.exitCode = 1;
