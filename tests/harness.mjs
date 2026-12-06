// Inkslide CLI + runtime parity harness.
//
// Run from the game directory:
//   node tests/harness.mjs
//
// One line per check; the last line is the PASS/FAIL count. Exit 1 on any
// failure, 0 when everything passes. Missing track files are FAIL lines, never
// crashes, so the harness is usable while the example tracks are still landing.

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REFERENCE_TRACK, referenceRoute, runTrack } from '../logic.js';
import { evaluate } from '../src/challenges.js';
import { bundleTracks } from '../cli/bundle-tracks.mjs';
import { buildRoute } from '../cli/route.mjs';
import { simulateLikeOpenGame } from './runtime-replica.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRACKS = join(ROOT, 'tracks');
const SIMULATE = join(ROOT, 'cli', 'simulate.mjs');
const LOGIC_SOURCE = readFileSync(join(ROOT, 'logic.js'), 'utf8');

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

function listTracks() {
  try {
    return readdirSync(TRACKS).filter(name => name.endsWith('.txt')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function trackText(file) {
  return readFileSync(join(TRACKS, file), 'utf8');
}

function firstDifference(actual, expected) {
  const length = Math.min(actual.length, expected.length);
  for (let i = 0; i < length; i++) if (actual[i] !== expected[i]) return i;
  return length;
}

function makeChunkTrack() {
  const lines = ['inkslide 1', 'name Chunk Probe', 'author harness', 'start 300 260 3 0'];
  let x = 300;
  let y = 320;
  for (let i = 0; i < 1500; i++) {
    const nx = x + 6;
    const ny = y + 3;
    lines.push(`ink ${x} ${y} ${nx} ${ny}`);
    x = nx;
    y = ny;
  }
  return lines.join('\n');
}

const files = listTracks();

// One shared ride per bundled track, used by determinism, expectations and the
// cross-track checks. A broken file is kept as an error so checks can report it.
const summaries = new Map();
for (const file of files) {
  try {
    summaries.set(file, runTrack(trackText(file)));
  } catch (error) {
    summaries.set(file, { __error: error });
  }
}

// (1) Determinism: every bundled track twice gives the same JSON.
for (const file of files) {
  check(`determinism ${file}`, () => {
    const text = trackText(file);
    const first = JSON.stringify(runTrack(text));
    const second = JSON.stringify(runTrack(text));
    if (first !== second) throw new Error('two runs of the same text differ');
    const summary = summaries.get(file);
    if (summary && summary.__error) throw new Error(`runTrack threw: ${summary.__error.message}`);
    return 'identical JSON';
  });
}

// (2) Parity: the CLI stdout must be byte-identical to the runtime replica.
for (const file of files) {
  check(`parity ${file}`, () => {
    const text = trackText(file);
    const route = buildRoute(text);
    const replica = simulateLikeOpenGame(LOGIC_SOURCE, route, 10000);
    const expected = JSON.stringify(replica) + '\n';
    const result = spawnSync(process.execPath, [SIMULATE, join(TRACKS, file)], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120000,
    });
    if (result.error) throw result.error;
    if (result.stdout !== expected) {
      throw new Error(`stdout differs from the runtime replica at byte ${firstDifference(result.stdout, expected)}`);
    }
    const wantStatus = replica.end && replica.end.reason === 'invalid' ? 1 : 0;
    if (result.status !== wantStatus) throw new Error(`exit status ${result.status}, expected ${wantStatus}`);
    return `byte-identical, ${route.length} route step${route.length === 1 ? '' : 's'}`;
  });
}

// (3) Every entry in tracks/expect.json must hold for its track.
let expectations = {};
let expectationsError = null;
try {
  const parsed = JSON.parse(readFileSync(join(TRACKS, 'expect.json'), 'utf8'));
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) expectations = parsed;
  else expectationsError = new Error('expect.json must be an object keyed by file name');
} catch (error) {
  expectationsError = error;
}

check('tracks/expect.json readable', () => {
  if (expectationsError) throw expectationsError;
  if (!expectations || typeof expectations !== 'object' || Array.isArray(expectations)) throw new Error('expect.json must be an object keyed by file name');
  return `${Object.keys(expectations).length} entries`;
});

for (const file of Object.keys(expectations).sort()) {
  check(`expectation ${file}`, () => {
    if (!files.includes(file)) throw new Error(`track file missing: tracks/${file}`);
    const summary = summaries.get(file);
    if (!summary || summary.__error) throw new Error('no ride summary');

    const want = expectations[file] || {};
    const problems = [];
    const reason = summary.end ? summary.end.reason : null;
    if (want.reason && reason !== want.reason) problems.push(`ended ${reason ?? 'null'}, wanted ${want.reason}`);
    if (Number.isFinite(want.minLoops) && !(summary.stats.loops >= want.minLoops)) problems.push(`loops ${summary.stats.loops} < ${want.minLoops}`);
    if (Number.isFinite(want.minGaps) && !(summary.stats.gaps >= want.minGaps)) problems.push(`gaps ${summary.stats.gaps} < ${want.minGaps}`);
    if (Number.isFinite(want.minPencilPassed) && !(summary.stats.pencilPassed >= want.minPencilPassed)) problems.push(`pencilPassed ${summary.stats.pencilPassed} < ${want.minPencilPassed}`);
    if (Number.isFinite(want.maxLines) && !(summary.stats.lines <= want.maxLines)) problems.push(`lines ${summary.stats.lines} > ${want.maxLines}`);
    if (Number.isFinite(want.minTime) && !(summary.stats.time >= want.minTime)) problems.push(`time ${summary.stats.time} < ${want.minTime}`);
    if (want.challenge) {
      const card = evaluate(summary).find(entry => entry.id === want.challenge);
      if (!card) problems.push(`unknown challenge ${want.challenge}`);
      else if (!card.pass) problems.push(`challenge ${want.challenge} fails (${card.detail})`);
    }
    if (problems.length) throw new Error(problems.join('; '));
    return reason + (want.challenge ? `, ${want.challenge} passes` : '');
  });
}

// 03-speed must ride a speed segment and the ink-only variant must be worse.
check('03-speed speed-line effect', () => {
  if (!files.includes('03-speed.txt')) throw new Error('track file missing: tracks/03-speed.txt');
  const summary = summaries.get('03-speed.txt');
  if (!summary || summary.__error) throw new Error('no ride summary');
  if (!summary.track || summary.track.speed < 1) throw new Error('track has no speed segment');

  const text = trackText('03-speed.txt');
  const inkOnly = text.split('\n').map(line => line.replace(/^([ \t]*)speed([ \t])/, '$1ink$2')).join('\n');
  const alt = runTrack(inkOnly);
  const differentEnding = alt.end && summary.end && alt.end.reason !== summary.end.reason;
  const slower = alt.stats.topSpeed < summary.stats.topSpeed;
  if (!differentEnding && !slower) {
    throw new Error(`speed lines to ink changed nothing (topSpeed ${summary.stats.topSpeed} -> ${alt.stats.topSpeed}, `
      + `ended ${summary.end ? summary.end.reason : 'null'} -> ${alt.end ? alt.end.reason : 'null'})`);
  }
  return `topSpeed ${summary.stats.topSpeed} vs ink ${alt.stats.topSpeed}`;
});

// Cross-track rule: some bundled track passes loop-and-leap, or 01 loops and 02 gaps.
check('cross-track loop-and-leap or 01+02', () => {
  const anyLoopLeap = [...summaries.values()].some(summary => {
    if (!summary || summary.__error) return false;
    const card = evaluate(summary).find(entry => entry.id === 'loop-and-leap');
    return Boolean(card && card.pass);
  });
  if (anyLoopLeap) return 'a bundled track passes loop-and-leap';

  const loop = summaries.get('01-loop.txt');
  const gap = summaries.get('02-gap.txt');
  if (!loop || loop.__error) throw new Error('no loop-and-leap track and 01-loop.txt is missing');
  if (!gap || gap.__error) throw new Error('no loop-and-leap track and 02-gap.txt is missing');
  if (!(loop.stats.loops >= 1)) throw new Error(`01-loop.txt has ${loop.stats.loops} loops`);
  if (!(gap.stats.gaps >= 1)) throw new Error(`02-gap.txt has ${gap.stats.gaps} gaps`);
  return '01-loop loops and 02-gap gaps';
});

// (4) A >8 KiB track must ride identically through chunked append + ride.
check('chunked append route', () => {
  const text = makeChunkTrack();
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= 8000) throw new Error(`test track is only ${bytes} bytes`);
  const route = buildRoute(text);
  if (!route.some(step => step.action.type === 'append')) throw new Error('route did not use append chunks');
  if (route[route.length - 1].action.type !== 'ride') throw new Error('route does not end with ride');

  const direct = JSON.stringify(runTrack(text, 10000));
  const replica = JSON.stringify(simulateLikeOpenGame(LOGIC_SOURCE, route, 10000));
  if (replica !== direct) throw new Error('chunked replica summary differs from runTrack');
  return `${bytes} bytes in ${route.length} steps, summaries identical`;
});

// (5) src/tracks.js must match tracks/*.txt.
check('src/tracks.js up to date', () => {
  const expected = bundleTracks();
  let actual;
  try {
    actual = readFileSync(join(ROOT, 'src', 'tracks.js'), 'utf8');
  } catch (error) {
    throw new Error(`${error.message}; run node cli/bundle-tracks.mjs`);
  }
  if (actual !== expected) throw new Error('differs from tracks/*.txt; run node cli/bundle-tracks.mjs');
  return files.length ? `${files.length} tracks bundled` : 'no tracks yet';
});

// (6) Idle ride on the default sheet must fall off the page quickly.
check('idle offpage', () => {
  const summary = simulateLikeOpenGame(LOGIC_SOURCE, [], 2500);
  if (summary.phase !== 'loss') throw new Error(`phase ${summary.phase}, wanted loss`);
  if (!summary.end || summary.end.reason !== 'offpage') throw new Error(`ended ${summary.end ? summary.end.reason : 'null'}, wanted offpage`);
  if (!(summary.rideTick < 2500)) throw new Error(`took ${summary.rideTick} ticks`);
  return `offpage at tick ${summary.rideTick}`;
});

// (7) The bundled reference route must win.
check('reference route flag', () => {
  if (typeof REFERENCE_TRACK !== 'string' || REFERENCE_TRACK.length === 0) throw new Error('REFERENCE_TRACK is empty');
  const route = referenceRoute(0);
  const summary = simulateLikeOpenGame(LOGIC_SOURCE, route, 10000);
  if (!summary.end || summary.end.reason !== 'flag') throw new Error(`ended ${summary.end ? summary.end.reason : 'null'}, wanted flag`);
  return `flag at tick ${summary.end.tick}`;
});

console.log(`PASS ${passed}, FAIL ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
