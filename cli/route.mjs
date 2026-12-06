#!/usr/bin/env node
// Build the OpenGame `simulate` route for an Inkslide track.
//
// The runtime caps every action's JSON at 8 KiB and every player at 16 actions
// per tick. A short track is one `load`; a long one arrives as newline-aligned
// `append` chunks at tick 1 followed by one `ride`.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_ACTION_JSON = 8000; // the runtime's hard limit is 8192; keep a margin
export const MAX_ACTIONS_PER_TICK = 16;
export const MAX_TICKS_HINT = 10000;

const APPEND_OVERHEAD = JSON.stringify({ type: 'append', text: '' }).length;

const USAGE = `Usage: node cli/route.mjs <track.txt|->

Print the OpenGame simulate route JSON for a track: one load action when it
fits under 8 KiB, otherwise newline-aligned append chunks at tick 1 followed
by a ride. The route is printed on stdout; the suggested maxTicks is printed
on stderr.

  <track.txt>  track file; - reads stdin
  --help       show this message

Track format and physics: docs/TRACK_FORMAT.md
`;

function escapedLength(text) {
  return JSON.stringify(text).length - 2;
}

function actionLength(action) {
  return JSON.stringify(action).length;
}

// Longest prefix of `text` whose append action still fits the 8000 char cap.
function fittingPrefix(text) {
  const budget = MAX_ACTION_JSON - APPEND_OVERHEAD - 1;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (escapedLength(text.slice(0, mid)) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(1, lo);
}

// Split text into chunks that concatenate back to `text` exactly. Chunks prefer
// whole lines so each append is still readable; a single over-long line is cut.
function splitForAppend(text) {
  const pieces = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const chunks = [];
  let current = '';
  let currentEscaped = 0;
  const fits = escaped => APPEND_OVERHEAD + escaped < MAX_ACTION_JSON;

  for (let piece of pieces) {
    while (piece.length > 0) {
      const pieceEscaped = escapedLength(piece);
      if (fits(currentEscaped + pieceEscaped)) {
        current += piece;
        currentEscaped += pieceEscaped;
        break;
      }
      if (current.length > 0) {
        chunks.push(current);
        current = '';
        currentEscaped = 0;
        continue;
      }
      const take = fittingPrefix(piece);
      chunks.push(piece.slice(0, take));
      piece = piece.slice(take);
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export function buildRoute(text) {
  if (typeof text !== 'string') throw new TypeError('track text must be a string');

  const load = { type: 'load', text };
  if (actionLength(load) < MAX_ACTION_JSON) {
    return [{ fromTick: 1, toTick: 1, action: load }];
  }

  const chunks = splitForAppend(text);
  if (chunks.length >= MAX_ACTIONS_PER_TICK) {
    throw new Error(
      `track needs ${chunks.length} append actions plus a ride; the simulate runtime allows at most `
      + `${MAX_ACTIONS_PER_TICK} actions per tick (16-per-tick cap)`,
    );
  }
  const route = chunks.map(chunk => ({ fromTick: 1, toTick: 1, action: { type: 'append', text: chunk } }));
  route.push({ fromTick: 1, toTick: 1, action: { type: 'ride' } });
  return route;
}

function readTrack(file) {
  return file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8');
}

export function main(argv) {
  let file = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(USAGE);
      return 0;
    }
    if (arg.startsWith('-') && arg !== '-') {
      process.stderr.write(`route: unknown option ${arg}\n\n${USAGE}`);
      return 2;
    }
    if (file !== null) {
      process.stderr.write(`route: only one track file at a time (got ${file} and ${arg})\n\n${USAGE}`);
      return 2;
    }
    file = arg;
  }
  if (file === null) {
    process.stderr.write(`route: missing track file\n\n${USAGE}`);
    return 2;
  }

  let text;
  try {
    text = readTrack(file);
  } catch (error) {
    process.stderr.write(`route: cannot read ${file}: ${error.message}\n`);
    return 2;
  }

  let route;
  try {
    route = buildRoute(text);
  } catch (error) {
    process.stderr.write(`route: ${error.message}\n`);
    return 1;
  }

  process.stdout.write(JSON.stringify(route) + '\n');
  process.stderr.write(`maxTicks ${MAX_TICKS_HINT}\n`);
  return 0;
}

function invokedDirectly() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
