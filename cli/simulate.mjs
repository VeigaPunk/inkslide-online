#!/usr/bin/env node
// Inkslide headless simulator: run a track file and print the summary JSON.
// Zero dependencies; imports ../logic.js so it prints exactly what the page runs.
// --explain, --report, --map and --svg add the diagnosis from ../src/diagnose.js.

import { readFileSync, writeFileSync } from 'node:fs';

const USAGE = `Usage: node cli/simulate.mjs <track.txt|-> [--pretty]
       node cli/simulate.mjs <track.txt|-> --explain | --report [--trace N] | --map
       node cli/simulate.mjs <track.txt|-> --svg <out.svg>

Run an Inkslide track through the deterministic physics and print the summary
JSON (phase, result, rideTick, track, stats, end, errors).

  <track.txt>    track file to simulate; - reads stdin
  --pretty       indent JSON output by two spaces
  --explain      print a diagnosis instead: verdict, summary JSON, event
                 timeline, flag approach, crash or stall details, lint
                 warnings, ASCII map and next steps
  --report       print the full ride report as JSON: summary, lint, events,
                 nearestFlag, trace, path, bounds
  --trace N      with --report, add a sample [tick, x, y, vx, vy, grounded]
                 every N ticks
  --map          print only the ASCII map of the track and the ride
  --svg <file>   also write a picture of the track and the ride as SVG
  --help         show this message

--explain, --report and --map exclude each other; --svg combines with any.
Exit status: 0 on any finished ride, 1 when the track is invalid, 2 on usage
or file errors.
Track format and physics: docs/TRACK_FORMAT.md
`;

function usageError(msg) {
  process.stderr.write(`simulate: ${msg}\n\n${USAGE}`);
  return 2;
}

async function main(argv) {
  let file = null;
  let pretty = false;
  let mode = null;
  let trace = 0;
  let svg = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(USAGE);
      return 0;
    }
    if (arg === '--pretty') {
      pretty = true;
      continue;
    }
    if (arg === '--explain' || arg === '--report' || arg === '--map') {
      if (mode !== null && mode !== arg) return usageError(`${mode} and ${arg} exclude each other`);
      mode = arg;
      continue;
    }
    if (arg === '--trace' || arg === '--svg') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) return usageError(`${arg} needs a value`);
      if (arg === '--svg') {
        svg = value;
      } else {
        if (!/^[1-9]\d*$/.test(value)) return usageError(`--trace needs a whole number of ticks, 1 or more (got ${value})`);
        trace = Number(value);
      }
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') return usageError(`unknown option ${arg}`);
    if (file !== null) return usageError(`only one track file at a time (got ${file} and ${arg})`);
    file = arg;
  }
  if (file === null) return usageError('missing track file');
  if (trace && mode !== '--report') return usageError('--trace only works with --report');

  let text;
  try {
    text = file === '-' ? readFileSync(0, 'utf8') : readFileSync(file, 'utf8');
  } catch (error) {
    process.stderr.write(`simulate: cannot read ${file}: ${error.message}\n`);
    return 2;
  }

  // Resolve against this file, not the caller's cwd.
  const logic = await import(new URL('../logic.js', import.meta.url).href);
  let summary;
  let out;
  if (mode === null && svg === null) {
    summary = logic.runTrack(text);
    out = JSON.stringify(summary, null, pretty ? 2 : 0);
  } else {
    const diagnose = await import(new URL('../src/diagnose.js', import.meta.url).href);
    const rep = diagnose.report(text, { trace });
    summary = rep.summary;
    if (mode === '--explain') out = diagnose.explain(rep);
    else if (mode === '--map') out = diagnose.asciiMap(rep);
    else out = JSON.stringify(mode === '--report' ? rep : summary, null, pretty ? 2 : 0);
    if (svg !== null) {
      try {
        writeFileSync(svg, diagnose.toSvg(rep));
      } catch (error) {
        process.stderr.write(`simulate: cannot write ${svg}: ${error.message}\n`);
        return 2;
      }
    }
  }
  process.stdout.write(out + '\n');
  return summary.end && summary.end.reason === 'invalid' ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));
