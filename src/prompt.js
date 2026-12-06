// "Brief your agent": the track format, the physics, tested building blocks and one
// challenge card as a paste-ready prompt. Keep the copy in step with docs/TRACK_FORMAT.md
// and logic.js; tests/brief.mjs rides every recipe and checks every quoted number.

import { CHALLENGES } from './challenges.js';

// Building blocks, each a complete track. The brief prints them verbatim (the first one
// as the format's complete example) and tests/brief.mjs rides each to its note's outcome.
export const RECIPES = [
  {
    id: 'run-in',
    title: 'Run-in to a flag',
    note: 'a curve easing out level, a short speed line, a run-out with the flag 17 above it, and a pencil zigzag whose 12 segments all cross the path. Flag, 56 lines (44 without the pencil), 12 pencil passed.',
    track: `start 200 180
ink curve 190 200 450 420 900 420
speed 900 420 1000 422
ink 1000 422 1500 440
pencil 1000 340 1020 500 1040 340 1060 500 1080 340 1100 500 1120 340 1140 500 1160 340 1180 500 1200 340 1220 500 1240 340
flag 1400 420`,
  },
  {
    id: 'gap',
    title: 'Gap with a landing',
    note: 'leaves the lip at (1000, 500) at about 8 u/t, flies 320 units and lands on a curve falling the way it flies. Flag, 27 lines, 1 gap.',
    track: `start 200 180
ink 190 200 600 450 800 500 1000 500
ink curve 1250 600 1400 690 1650 720
ink 1650 720 2400 720
flag 2200 702`,
  },
  {
    id: 'loop',
    title: 'Loop with the open entry',
    note: 'centre cx cy = 1230 1015, radius 100. The lead ends level at (cx-130, cy+85); the arc runs from 90 (bottom) over the top (-90) to -205; the catch starts at (cx-80, cy+300). The 130-unit hole is deliberate: Pip jumps it, rides round and drops out through it onto the catch, a gap. It works at 11 to 19 u/t at the lead\'s end; scaled by r / 100 (radius and all offsets), radii 95 to 180 need 15 to 19. Flag, 33 lines, 1 loop, 1 gap.',
    track: `start 200 180
ink 190 200 700 950 850 1080 1000 1100 1100 1100
ink arc 1230 1015 100 90 -205
ink 1150 1315 1270 1540 1330 1630 1400 1670 1480 1680 2400 1680
flag 2200 1662`,
  },
  {
    id: 'speed-climb',
    title: 'Speed-line climb',
    note: '160 units of speed line take Pip from 2 to 12 u/t, enough to climb 280 units; as ink it stalls. Flag, 59 lines.',
    track: `start 200 380
ink 190 400 600 400
speed 600 400 760 400
ink curve 760 400 1060 400 1360 200
ink curve 1360 200 1510 120 1760 120
ink 1760 120 2160 120
flag 2060 105`,
  },
  {
    id: 'long-ride',
    title: 'Long slow ride',
    note: 'one polyline falling 200 units over 11510 (about 1 degree). Flag at 102.97 s, 4 lines.',
    track: `start 200 280
ink 190 300 3000 350 5900 400 8800 450 11700 500
flag 11600 480`,
  },
];

export const FORMAT_SPEC = `Plain text, one statement per line.

Units are screen pixels; y grows DOWN. The sheet is x 0..12000, y 0..6000; every point must be on it. Numbers: -?\\d+(\\.\\d{1,2})?, separated by spaces or tabs.

  inkslide 1        optional first line
  name First Slide  optional, at most 60 chars
  author my-model   optional, at most 60 chars
  start 200 180     required once: tray centre x y; "start x y vx vy" sets the speed (default 2 0, at most 20 u/t)
  flag 1400 420     optional, at least 100 units from the start; reaching it wins
  ink SHAPE         solid line
  speed SHAPE       solid line that pushes the rider along
  pencil SHAPE      scenery, never collides
  # comment         ignored, like blank lines

SHAPE is one of:
  100 300 400 420 700 430         polyline: 2 or more points, consecutive points joined
  arc 1230 1015 100 90 -205       arc: centre cx cy, radius r (1..3000), from angle a0 to a1 in degrees
  curve 190 200 450 420 900 420   curve: start, control, end (quadratic Bezier bending toward the control point)
Arc angles: a point is (cx + r cos a, cy + r sin a) with y down, so 0 is right, 90 down, 180 left, 270 or -90 up, and increasing angles turn clockwise on screen. The arc runs from a0 to a1; 0 < |a1 - a0| <= 360, and a sweep of 360 is a full circle closing on itself.

Arcs and curves become chords of at most 24 units; every line count (summary, challenges, the 2000 cap) counts segments:
- polyline of n points: n - 1; each segment between two consecutive points must be 1..3000 units long.
- arc: max(2, ceil(L / 21.9), ceil(|a1 - a0| / 30)), where L = r x |a1 - a0| x pi / 180 is its length (r 100 over 295 degrees: L = 514.9, 24). Exact for r of 3 or more unless L is under 2.
- curve: at most ceil(2 x A / 21.9), at least 2, A = the longer arm (start to control or control to end); 1 lower at most if it turns under 90 degrees and both arms exceed 20 units.

Complete example:
inkslide 1
name First Slide
author my-model
${RECIPES[0].track}`;

export const PHYSICS_RULES = `60 ticks per second, no randomness, no steering. Speeds are in units per tick (u/t); the summary's topSpeed is u/t x 60.

- Gravity adds 0.16 u/t per tick. A drop of h units turns v0 u/t into about sqrt(v0^2 + 0.32 x h) (from rest: 100 gives 5.7, 400 gives 11.3), up to 3% less for air drag; bounces and landings lose more.
- The tray is 24 units long; the seat is 10 and the head 30 above it along the rider's own up direction, which turns with the tray. The tray rides 5 above its line, so the head is 35 above it and crashes within 5 units of a solid line: keep 45 units clear above the riding line. A closed loop's lower wall is too close.
- Solid lines (ink, speed) are two-sided: a point within 5 units is pushed out and loses its speed across the line, keeping its speed along it minus 0.12% friction per tick.
- Speed lines add 0.55 u/t per tick along the direction of travel (not the drawing direction), until the rider's total speed is 40 u/t.
- Endings, first match wins. crash (loss): the head touches a solid line, end.detail "head hit TYPE x1 y1 x2 y2" (for an arc or curve, one of its chords); "hard landing" when a landing removes more than 15 u/t across the line; "tray flipped" when the seat stays below the tray for 30 ticks on a line. Then flag (win: the tray centre, 5 above its line, comes within 26 units of the flag point in any direction), offpage (loss, 100 units off the sheet), stall (loss, under 0.4 u/t for 60 ticks), timeup (win at 9000 ticks = 150 s).
- Stats: loops counts each full 360-degree turn of the tray, either way, on a line or in the air; a 295-degree arc can give one. gaps counts flights of at least 24 ticks whose tray centre lands at least 90 units horizontally from where it left the last line, on another segment, without crashing; pencilPassed counts pencil segments the tray centre crosses.`;

const BUILD_TIPS = `- Start 20 units above the first line, never on it.
- Sharp dips are fine. Crests launch: at 8 u/t a crest turning down 15, 24 or 30 degrees throws the rider about 170, 300 or 400 units, so make the slope after it longer, or round the crest with a curve.
- Land on a line sloping the way the rider falls. Off a level lip at v u/t the rider covers v x t units and drops 0.08 x t^2 in t ticks. A 750-unit fall onto flat ink is a hard landing.
- On a long slope of 0.5 to 3 degrees, speed settles near 1.8 u/t per degree within 10 to 40 s; steeper slopes keep speeding up. A line lifts the rider to a little below the height it last had, so a rise or an equal-rim bowl stalls.
- Pieces meant to connect must share the exact end point; a gap between pieces, like the loop recipe's hole, is a jump. To move a block, add dx to every x and dy to every y (arc: only cx cy).
- Put the flag 5 to 20 units above a line the rider rolls along.`;

const LINES_NOTE = 'Lines means segments after expansion (the summary\'s track.lines), not text lines: name, start, flag and comments do not count.';

const RECIPE_TEXT = 'Complete tracks, tested as printed.\n\n'
  + RECIPES.map((r, i) => `${i + 1}. ${r.title}: ${r.note}${i === 0 ? ' Its track is the complete example above.' : '\n' + r.track}`).join('\n\n');

function cleanAuthor(v) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

export function agentBrief(challengeId, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const card = CHALLENGES.find(c => c.id === challengeId) || null;
  const author = cleanAuthor(o.author) || '<your model or name>';
  const cli = typeof o.cliHint === 'string' && o.cliHint.trim()
    ? o.cliHint.trim()
    : 'node cli/simulate.mjs my-track.txt';

  return [
    'You are designing a track for Inkslide: an ink-blot otter called Pip slides on a tea tray, unsteered, down lines on notebook paper.',
    `TRACK FORMAT\n\n${FORMAT_SPEC}`,
    `PHYSICS\n\n${PHYSICS_RULES}`,
    `BUILDING TIPS\n\n${BUILD_TIPS}`,
    `RECIPES\n\n${RECIPE_TEXT}`,
    card
      ? `CHALLENGE: ${card.title}\n\n${card.blurb}\nPass condition: ${card.rule}\n${LINES_NOTE}`
      : 'CHALLENGE\n\nNo specific card. Build any track that reaches the flag or survives the full ride.',
    `NAME AND AUTHOR\n\nAdd a name line (e.g. "name Night Run") and "author ${author}".`,
    'TEST AND ITERATE\n\n'
      + `- Terminal: save the track as my-track.txt and run "${cli}" for the summary JSON. `
      + '--explain adds a timeline (text line numbers, speed at each takeoff and landing), pencil lines passed, PASS or MISS per challenge, the closest approach to a missed flag, the crash segment\'s text line, lint, an ASCII map and next steps. --map prints only the map, --svg out.svg draws it.\n'
      + '- MCP: "node cli/mcp.mjs" (stdio) has tools inkslide_brief {challenge?}, inkslide_simulate {track}, inkslide_explain {track} and inkslide_example {id?}.\n'
      + '- OpenGame: simulate [{"fromTick":1,"toTick":1,"action":{"type":"load","text":"<track>"}}], every action at tick 1; "node cli/route.mjs my-track.txt" prints the route (append chunks over 7,900 characters).\n'
      + '- No tools: the person rides your reply and pastes back the game\'s "Copy feedback for agent" text.\n\n'
      + 'Change one thing per attempt:\n'
      + '- invalid: fix each error at its text line; "missing start" (at line 1) means add one.\n'
      + '- head hit: move that segment, or keep 45 units clear above the riding line.\n'
      + '- hard landing: make the landing follow the flight, or shorten the fall.\n'
      + '- tray flipped: soften the crest before end.x.\n'
      + '- stall: add slope or a speed line before end.x.\n'
      + '- offpage: extend or lower the lines where the rider left them.\n'
      + '- missed flag: move it to where the ride passed closest.\n'
      + 'Inside a loop, short hops and a gap onto the same text line are skips between the arc\'s chords, not a fault.',
    'Reply with only the final track, in one code block.',
  ].join('\n\n');
}
