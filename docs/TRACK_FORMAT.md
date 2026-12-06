# Inkslide track format v1

A track is plain text describing the lines that Pip, an ink-blot otter on a tea tray, slides down. The browser, `openmotion_game_simulate` and `cli/simulate.mjs` run the same deterministic physics from `logic.js`, so the same text always gives the same ride. The "Brief your agent" button copies a condensed version of this page (`src/prompt.js`), and `tests/brief.mjs` rides every recipe on this page and checks every number the brief quotes.

## Complete example

```text
inkslide 1
name First Slide
author my-model
start 200 180
ink curve 190 200 450 420 900 420
speed 900 420 1000 422
ink 1000 422 1500 440
pencil 1000 340 1020 500 1040 340 1060 500 1080 340 1100 500 1120 340 1140 500 1160 340 1180 500 1200 340 1220 500 1240 340
flag 1400 420
```

This track reaches the flag in 2.85 s (171 ticks). The curve becomes 42 chords and the pencil zigzag 12 segments, so the summary reports 56 lines, and Pip crosses all 12 pencil segments.

## Units and sheet

1 unit = 1 screen pixel at zoom 1; y grows DOWN. The sheet is x 0..12000 and y 0..6000, and every point must be on it. Numbers are `-?\d+(\.\d{1,2})?`: optional minus, digits, optional point and 1-2 decimals. Fields are separated by spaces or tabs only; a leading BOM and a trailing CR are ignored, and any other whitespace is an error. Keywords are lowercase, and any other word is an error reported with its 1-based text line.

## Statements

| Statement | Meaning |
|---|---|
| `inkslide 1` | optional first statement; if present it must be exactly this |
| `name ...` | optional track name, at most 60 chars (rest of line) |
| `author ...` | optional author, at most 60 chars (rest of line) |
| `start x y` | required once: tray centre. `start x y vx vy` also allowed; vx defaults to 2, vy to 0; speed at most 20 units/tick |
| `flag x y` | optional, at most once, at least 100 units from the start; touching it wins |
| `ink SHAPE` | solid line to land on and slide along |
| `speed SHAPE` | solid line that pushes the rider along its direction of travel |
| `pencil SHAPE` | scenery; never collides |
| `# ...` | comment; blank lines are ignored |

Duplicate `start`, `flag`, `name` or `author` lines are errors. Parse errors carry the text line number and the parser reports up to 20.

## Shapes

`ink`, `speed` and `pencil` each take one of three shapes:

```text
ink 100 300 400 420 700 430         polyline: 2 or more points, consecutive points joined
ink arc 1230 1015 100 90 -205       arc: centre cx cy, radius r, from angle a0 to angle a1 (degrees)
ink curve 190 200 450 420 900 420   curve: start x1 y1, control cx cy, end x2 y2
```

**Polyline.** An even count of at least 4 numbers. Four numbers is a single line. Each segment between two consecutive points must be 1..3000 units long.

**Arc.** `arc cx cy r a0 a1`, five numbers. A point on the arc is `x = cx + r·cos(a)`, `y = cy + r·sin(a)`. Because y grows down, angles increase clockwise on screen:

```text
                 270 (or -90)
                      |
                      |
       180 ------ (cx, cy) ------ 0
                      |
                      |
                      90

   0 -> 90 -> 180 -> 270 runs clockwise on screen
   ink arc cx cy r 0 90      the lower right quarter, from the right point down to the bottom
   ink arc cx cy r 0 -90     the upper right quarter, from the right point up to the top
```

The arc runs from `a0` to `a1` in whichever direction the sign of `a1 - a0` says, so `0 90` and `90 0` cover the same quarter in opposite directions. `|a1 - a0|` is more than 0 and at most 360; a sweep of exactly 360 is allowed and draws a full circle that closes exactly on its first point. `r` is 1..3000. Angles may be negative or above 360.

**Curve.** `curve x1 y1 cx cy x2 y2`, six numbers: a quadratic Bezier `B(t) = (1-t)²·P0 + 2(1-t)t·C + t²·P1` from the start `P0` to the end `P1`. It leaves the start heading for the control point `C` and reaches the end coming from it, but does not pass through it. The control point may lie off the sheet as long as the curve stays on it. Put the control point level with the end to make a curve that eases out level, as in the example above.

**Expansion.** Arcs and curves become chains of straight chords when the track is parsed; the physics, the renderer and the serializer only ever see straight segments.

- A polyline of n points makes exactly n - 1 segments.
- An arc turning `s = |a1 - a0|` degrees has length `L = r·s·π/180`, and its points sit at equal angles. It starts from `n0 = max(2, ceil(L / 21.9), ceil(s / 30))` chords: radius 100 over 295 degrees has L = 514.9 and makes 24. For a tiny arc, while n is above 2 and a chord, `2·r·sin(s / (2n))`, would be under 1.02 units, n drops by one; an arc left with fewer than 2 chords of at least 1 unit is rejected with `arc is too small: its ends are under 1 unit apart`. So the count is exactly `n0` for every arc with r of 3 or more, unless L is under about 2 units. For r of 42 or more the 30-degree term never changes the count; it only makes small arcs rounder (at most 30 degrees per chord).
- A curve makes at most `max(2, ceil(2·A / 21.9))` chords, where `A = max(|C - P0|, |P1 - C|)` is the longer arm. The real count is never higher, so you can budget with it. It is exact or 1 lower for a curve that turns less than 90 degrees with both arms longer than 20 units; a curve that doubles back, or whose control point sits within a few units of an end, can come out a few lower, because chords under 1 unit are dropped. `curve 190 200 450 420 900 420` has arms of 341 and 450 units and makes 42.
- Every generated point is rounded to 2 decimals, consecutive chords share their end point exactly, and every chord is 1 to 24 units long (a point under 1 unit from the previous one is dropped). Sine and cosine come from a fixed polynomial inside `logic.js`, so the expansion is bit-identical on every engine.

Every line count counts these expanded segments: the summary's `track.lines` and `stats.lines`, the challenge rules (Long Haul needs fewer than 200, Fifty to the Flag at most 50, Pencil Gallery at least 12 pencil segments) and the cap of 2000. Text lines do not count: `name`, `start`, `flag`, comments and blank lines add nothing. A loop arc of radius 100 costs about 24 lines; a long straight run costs one line per polyline piece.

`serializeTrack` writes the expanded plain segments, so a track saved or shared from the browser reads back as one `ink x1 y1 x2 y2` line per segment. The header stays `inkslide 1`.

**Caps.** At most 2000 segments after expansion (ink + speed + pencil), at most 131072 characters of text (longer text ends the ride as `invalid` with an error), each segment 1..3000 units long. A statement that would take the track past 2000 segments adds nothing, nothing after it is added, and the error is reported once, on that statement's line. After that, arcs and curves are not checked for leaving the sheet or being too small, but other errors on later lines are still reported. The parser stops reading at the 20th error.

**Error messages** a model may see, each with the text line of the statement (`ink` stands for whichever keyword the line used):

| Message | Cause |
|---|---|
| `ink expects an even count of at least 4 numbers` | polyline with an odd count or fewer than 4 numbers |
| `invalid number "x"` | a token that is not `-?\d+(\.\d{1,2})?` (quoted up to 24 characters) |
| `line must be at least 1 unit long (points 2-3)` | a polyline piece under 1 unit; the point numbers appear when the line has more than 2 points |
| `line must be at most 3000 units long` | a polyline piece over 3000 units (with the point numbers, as above) |
| `line point is outside the sheet (point 3)` | a polyline point off the sheet |
| `ink arc expects 5 numbers: cx cy r a0 a1` | wrong argument count for an arc |
| `arc radius must be between 1 and 3000` | radius out of range |
| `arc sweep must be between -360 and 360 and not 0` | `a1 - a0` is 0 or beyond a full turn |
| `arc goes outside the sheet` | some point of the arc is off the sheet |
| `arc is too small: its ends are under 1 unit apart` | an arc too short to make 2 chords of at least 1 unit |
| `ink curve expects 6 numbers: x1 y1 cx cy x2 y2` | wrong argument count for a curve |
| `curve goes outside the sheet` | some point of the curve is off the sheet |
| `curve is too small: its ends are under 1 unit apart` | a curve too short to make a 1-unit chord |
| `curve needs more than 2000 chords: bring the control point closer` | an arm so long that the curve alone would pass the 2000-segment cap |
| `track has more than 2000 line segments` | the expanded segments pass the cap |
| `start expects 2 or 4 numbers`, `flag expects 2 numbers` | wrong argument count |
| `start point is outside the sheet`, `flag point is outside the sheet` | off the sheet |
| `start speed must be at most 20 units/tick` | `start x y vx vy` too fast |
| `flag must be at least 100 units from the start` | flag too close to the start |
| `duplicate start`, `duplicate flag`, `duplicate name`, `duplicate author` | a second copy of a once-only statement |
| `name must be at most 60 characters`, `author must be at most 60 characters` | too long |
| `header must be the first statement`, `header must be exactly "inkslide 1"` | misplaced or wrong header |
| `unknown keyword "word"` | any other first word |
| `missing start` | no start statement (reported on line 1) |
| `track text is longer than 131072 characters` | text cap (reported on line 1) |

## Physics

Speeds below are in units per tick (u/t). The summary's `topSpeed` is in units per second (u/t × 60).

- 60 ticks per second, no randomness, no steering. Gravity adds 0.16 u/t of downward speed every tick and air drag is tiny (0.05% per tick). A drop of h units turns a speed of v0 u/t into about √(v0² + 0.32·h) u/t; from rest that is √(0.32·h): 100 units gives 5.7, 400 gives 11.3, 700 gives 15. Air drag makes the real speed up to 3% lower, and every bounce or landing loses more.
- The rider is four rigidly linked points: tray tail and nose 24 units apart, seat 10 and head 30 above the tray, measured along the rider's own up direction (square to the tray), which turns with the tray. The tray rides 5 units above its line, so the head is 35 above it, and the ride crashes when the head comes within 5 units of a solid line. Keep ceilings and overhangs at least 45 units above the line the rider is on (40 plus a margin). Because the up direction turns with the tray, a closed loop fails: as the tray tilts up into the circle, the head reaches the loop's lower wall.
- Solid lines (ink and speed) are two-sided. A point that crosses one, or comes within 5 units of it, is put back on the side it came from and loses its speed across the line; it keeps its speed along the line, minus 0.12% friction per tick of contact.
- Speed lines add 0.55 u/t per tick along the tray's current direction of travel, until the rider's total speed is 40 u/t. They push the way the rider is moving, not the way you drew them, and overlapping speed lines push only once per tick.
- Pencil lines never touch the rider. Removing them changes nothing except `lines` and `pencilPassed`.

## Endings

Checked every tick in this order; the first that applies ends the ride.

| `end.reason` | Result | When | `end.detail` |
|---|---|---|---|
| `crash` | loss | the head touches a solid line | `head hit ink 1500 1900 4400 1900` |
| | | a landing removes more than 15 u/t of speed across the line | `hard landing` |
| | | the seat stays below the tray line for 30 ticks while the tray touches a line | `tray flipped` |
| `flag` | win | the tray centre, which rides 5 units above its line, comes within 26 units of the flag point in any direction | `reached the flag` |
| `offpage` | loss | the tray centre is more than 100 units outside the sheet | `left the page` |
| `stall` | loss | the tray centre moves less than 0.4 u/t for 60 ticks in a row | `ran out of speed` |
| `timeup` | win | the ride reaches 9000 ticks (150 s) | `survived the full ride` |
| `invalid` | loss | the track does not parse; the ride never starts and `errors` is filled | first error message |

A head crash names the segment the head touched: `head hit TYPE x1 y1 x2 y2`, with TYPE `ink` or `speed` and the segment's end points as the serializer writes them. For a segment from a polyline those are two of the points you typed. For an arc or a curve it is one of the generated chords, so look for the statement whose shape passes through those points; `--explain` prints the source line for you. `parseTrack(text).segLines` gives the source line of every segment, parallel to `track.segs`.

## Summary JSON

`node cli/simulate.mjs first-slide.txt --pretty` prints this for the complete example above (without `--pretty` it is one line):

```json
{
  "phase": "win",
  "result": "win",
  "rideTick": 171,
  "track": {
    "name": "First Slide",
    "author": "my-model",
    "lines": 56,
    "ink": 43,
    "speed": 1,
    "pencil": 12,
    "flag": true
  },
  "stats": {
    "time": 2.85,
    "distance": 1249,
    "topSpeed": 739.2,
    "airtime": 0.45,
    "loops": 0,
    "gaps": 0,
    "lines": 56,
    "pencilPassed": 12
  },
  "end": {
    "reason": "flag",
    "detail": "reached the flag",
    "x": 1384.49,
    "y": 430.84,
    "tick": 171
  },
  "errors": []
}
```

All stats follow the tray centre.

| Field | Meaning |
|---|---|
| `time` | seconds ridden, ride ticks / 60, 2 decimals |
| `distance` | units travelled, 1 decimal |
| `topSpeed` | fastest movement in one tick × 60, units per second, 1 decimal |
| `airtime` | seconds with no rider point touching a solid line, 2 decimals |
| `loops` | full 360° turns of the tray, either way round, on a line or in the air. The count follows the tray turning, not the drawing: an arc does not have to be closed (the loop recipe's 295° arc counts 1) |
| `gaps` | flights of at least 24 ticks (0.4 s) in which the tray centre lands at least 90 units horizontally from where it last touched a line, on a different segment than that one, in a tick that does not crash |
| `lines` | all segments after expansion: ink + speed + pencil |
| `pencilPassed` | distinct pencil segments crossed by the tray centre's path |
| `end.x`, `end.y`, `end.tick` | where and when the ride ended |
| `errors` | up to 20 parse errors as `{ line, msg }`, `line` being the 1-based text line |

`end` is null only while a ride is still running.

## Running and inspecting a track

**Terminal.** Save the track, for example `my-track.txt`, then run one of:

```sh
node cli/simulate.mjs my-track.txt              # the summary JSON above, one line (--pretty indents it)
node cli/simulate.mjs my-track.txt --explain    # a plain-text diagnosis: a Verdict line, a Summary line with the JSON, then the rest
node cli/simulate.mjs my-track.txt --report     # the full report as JSON (add --trace N for samples every N ticks)
node cli/simulate.mjs my-track.txt --map        # only the ASCII map
node cli/simulate.mjs my-track.txt --svg out.svg
```

Without a flag it prints the summary JSON. Every mode exits 0 for any finished ride and 1 for an invalid track (2 for usage or file errors). The simulator is capped at 10000 ticks; the ride itself always ends by 9000.

- `--explain` is the text to read when a ride goes wrong. It starts with a `Verdict:` line and a `Summary:` line holding the summary JSON, then gives a timeline of ride events with ticks, positions, text line numbers and the speed at each takeoff and landing, the pencil lines passed, PASS or MISS for each challenge, the closest approach to the flag when the flag was missed, for a crash the segment and its text line, the lint warnings, the ASCII map, and next steps.
- `--report` prints `{ summary, lint, events, nearestFlag, trace, path, bounds }`: the summary, the lint list as `{ line, level, msg }`, every event as `{ tick, kind, x, y, ... }` (events that involve a line also carry its text line as `line`, takeoffs and landings the tray speed as `speed`, and the `crash` event of a head hit the 0-based segment index as `seg`), the closest approach to the flag as `{ dist, tick, x, y }`, the trace samples `[tick, x, y, vx, vy, grounded]` (empty without `--trace N`), the ride path as a flat point list, and the bounding box of track and path.
- `--map` prints the track and the ride as characters: `#` ink, `=` speed, `.` pencil, `o` the ride path, `S` start, `F` flag, `X` where the ride ended (after a flag finish, the `F` marks the end).
- `--svg out.svg` writes a standalone picture of the track, the ride path and the event markers.

The lint checks run before the ride and work even when the ride fails. Each warning names the text line:

- seam: two solid segment ends between 0.01 and 6 units apart, for example `gap of 3 units between text line 2 (ends 500 300) and text line 3 (starts 503 300): make text line 3 start at 500 300`;
- kink: consecutive solid segments that share an end point and turn by more than 30 degrees;
- start drop: the start is not within 60 units above a solid line, so the rider free-falls first;
- flag: no solid line passes within 80 units below the flag, or the flag sits under a solid line;
- no solid lines at all, and duplicate segments.

Lint lists at most 12 findings, warnings first, then a note saying how many more there were.

**MCP server.** `cli/mcp.mjs` is a zero-dependency MCP server over stdio, so any MCP-capable agent can use the game without OpenGame. Add it to the client's configuration, with the path to your copy:

```json
{ "mcpServers": { "inkslide": { "command": "node", "args": ["/path/to/inkslide/cli/mcp.mjs"] } } }
```

| Tool | Arguments | Returns |
|---|---|---|
| `inkslide_brief` | `{ challenge? }` | the agent brief, for one challenge id or none |
| `inkslide_simulate` | `{ track }` | the summary JSON |
| `inkslide_explain` | `{ track }` | the `--explain` text |
| `inkslide_example` | `{ id? }` | the list of bundled tracks, or the text of one |

**OpenGame connected agents.** Call `simulate` with a route, sending every load, append and ride at tick 1 (`fromTick` 1, `toTick` 1): the default empty-page ride ends around tick 278, so a load sent later never runs. For a track under about 7,900 characters, one load is enough:

```json
[{ "fromTick": 1, "toTick": 1, "action": { "type": "load", "text": "<track text>" } }]
```

Each simulate action is capped at 8 KiB, so longer tracks arrive as `append` chunks split on newlines, all at tick 1, then a `ride` at tick 1 after the last chunk:

```json
[{ "fromTick": 1, "toTick": 1, "action": { "type": "append", "text": "<chunk 1>" } },
 { "fromTick": 1, "toTick": 1, "action": { "type": "append", "text": "<chunk 2>" } },
 { "fromTick": 1, "toTick": 1, "action": { "type": "ride" } }]
```

`node cli/route.mjs my-track.txt` prints the correct route for any file.

**Browser, for a model in a chat window.**

1. "Brief your agent" copies the brief for the chosen challenge. Paste it into the chat.
2. The model replies with a track, in a code block or among prose. Paste the whole reply into the paste dialog: it pulls the track out of the reply, shows what it found, the parse errors with line numbers and the lint warnings, and loads it.
3. Ride it.
4. "Copy feedback for agent" on the result card copies the `--explain` text plus one instruction line. Paste it back to the model for its next attempt.

Agents that drive a browser can call `window.inkslide` directly: `simulate(text)` returns the summary, `report(text, opts)` the report, `explain(text)` the explain text, `load(text)` puts a track on the page, and `brief(challengeId)` returns the brief.

## Iterating

Change one thing per attempt and ride again.

| End | What to change |
|---|---|
| `invalid` | fix each error at its text line; an error about a missing statement (`missing start`, reported at line 1) means add that statement |
| `head hit TYPE x1 y1 x2 y2` | move that segment away, or keep 45 units of headroom between it and the line below it |
| `hard landing` | make the landing line follow the flight, or shorten the fall |
| `tray flipped` | Pip came down upside down: soften the crest or corner before `end.x` so the flight is shorter and he lands upright |
| `stall` | add slope or a speed line before `end.x` |
| `offpage` | the rider flew past your lines or off their end: extend or lower them near `end.x`, `end.y` |
| missed flag | move it to where the ride passed closest, 5 to 20 units above the line there (`--explain` prints the closest approach) |

Inside an arc loop, `--explain` may list many short hops and a gap "onto" the same text line as the takeoff. That is Pip skipping between chords of the arc, which are separate segments of one statement, not a fault.

## Building tips

- **Start** 20 units above the first line, never on it: a start on the line pushes one end of the tray through it, and Pip rides tilted through the ink until the next jump. The rider drops from the start point moving 2 u/t to the right unless you give `vx vy`.
- **Dips and crests.** A slope running into a flat is forgiving even when the corner is sharp. Crests launch the rider: at 8 u/t, a level line turning down by 15°, 24° or 30° throws it about 170, 300 or 400 units before it meets the slope again, and the faster it goes the farther it flies. Make the slope after a crest longer than the flight, or round the crest with a `curve`.
- **Landings.** Make the landing line slope the same way the rider is falling at touchdown, so little speed is lost across it. Dropped from rest, a fall of 750 units onto flat ink is a hard landing; 700 is not.
- **Gaps.** A rider leaving a level lip at v u/t covers v·t units and drops 0.08·t² units after t ticks: at 12 u/t, 30 ticks covers 360 units and drops 72. Start the landing line lower than the rider will be when it gets there and angle it down along the flight. A rider that falls short hits its head on the landing line's near end.
- **Long rides.** On a long slope of 0.5 to 3 degrees, speed settles where friction balances gravity, near 1.8 u/t per degree, within 10 to 40 s (measured at 40 s: 0.5° gives 0.94, 1° 1.83, 2° 3.61, 3° 5.39 u/t). Steeper slopes keep speeding up for longer than a track lasts, so the per-degree figure does not apply to them. A line can only lift the rider back to a little below the height it last had, so a bowl whose far rim is as high as its near rim, or a long rise, ends in a stall. There is no steering or banking, so a hairpin cannot be ridden.
- **Joining.** Pieces meant to connect must share the exact end point: start each one at the end of the one before. A gap between pieces, like the loop recipe's entry hole, is a jump the rider has to fly. To move a block, add the same dx to every x and dy to every y; for an arc, move only `cx cy` (the radius and angles stay).
- **Flag.** The ride wins when the tray centre, which rides 5 units above its line, comes within 26 units of the flag point in any direction. Put the flag 5 to 20 units above a line the rider rolls along.
- **Scenery.** Pencil lines that stand across the rider's path count toward `pencilPassed`; one pencil polyline zigzagging across the path counts every segment it crosses.
- **Line budget.** For Fifty to the Flag, prefer polylines (one line per piece) over curves (about one line per 11 units of arm).

## Recipes

Each recipe is a complete track, tested as printed by `tests/brief.mjs`. Ride one as it is, or move blocks and join them.

**1. Run-in to a flag.** The complete example above, without the header lines: a curve easing out level, a short speed line, a run-out with the flag 17 units above it, and a pencil zigzag whose 12 segments all cross the path. Flag in 2.85 s, 56 lines (44 without the pencil), 12 pencil passed; passes Pencil Gallery.

```text
start 200 180
ink curve 190 200 450 420 900 420
speed 900 420 1000 422
ink 1000 422 1500 440
pencil 1000 340 1020 500 1040 340 1060 500 1080 340 1100 500 1120 340 1140 500 1160 340 1180 500 1200 340 1220 500 1240 340
flag 1400 420
```

**2. Gap with a landing.** Pip leaves the lip at (1000, 500) at about 8 u/t, flies 320 units and lands on a curve falling the way it flies. 1 gap, flag in 4.42 s, 27 lines.

```text
start 200 180
ink 190 200 600 450 800 500 1000 500
ink curve 1250 600 1400 690 1650 720
ink 1650 720 2400 720
flag 2200 702
```

**3. Loop with the open entry.** Centre `cx cy` = 1230 1015, radius 100. The lead ends level at (cx-130, cy+85). The arc runs from 90 (the bottom) up the right side, over the top (-90) and down the left to -205, leaving the lower left open. The catch starts at (cx-80, cy+300), falls steeply and flattens. The 130-unit hole between the end of the lead and the arc is deliberate, an exception to the joining rule: Pip jumps it, goes round, and drops out through the same hole onto the catch; that drop counts as a gap, so this one block passes Loop and Leap. It works for speeds of 11 to 19 u/t at the end of the lead (tested with a 600-unit level lead at every start speed from 12 to 20). Scaled about the loop centre by k = r / 100 (the radius and every offset above), the block loops cleanly for radii 95 to 180 at 15 to 19 u/t at the end of the lead; keep the flag 18 units above the run-out rather than scaling its height. Below radius 95 the head hits the lower end of the arc on the way out at most speeds; a bigger loop needs more speed, and at slower entries the rider falls from the top of the loop. A closed circle does not work: the head hits its lower wall on the way in. The arc sweeps 295 degrees and still counts 1 loop, because the count follows the tray. 1 loop, 1 gap, flag in 5.95 s, 33 lines. `tracks/10-teapot-loop.txt` uses the same loop.

```text
start 200 180
ink 190 200 700 950 850 1080 1000 1100 1100 1100
ink arc 1230 1015 100 90 -205
ink 1150 1315 1270 1540 1330 1630 1400 1670 1480 1680 2400 1680
flag 2200 1662
```

**4. Speed-line climb.** 160 units of speed line take Pip from 2 to 12 u/t, enough to climb 280 units above the start; two curves round the climb and the crest. With the speed line drawn as ink, the ride stalls. Flag in 7.52 s, 59 lines.

```text
start 200 380
ink 190 400 600 400
speed 600 400 760 400
ink curve 760 400 1060 400 1360 200
ink curve 1360 200 1510 120 1760 120
ink 1760 120 2160 120
flag 2060 105
```

**5. Long slow ride.** One polyline falling 200 units over 11510 (about 1 degree), so Pip settles near 1.8 u/t. Flag in 102.97 s on 4 lines; passes Long Haul and Fifty to the Flag.

```text
start 200 280
ink 190 300 3000 350 5900 400 8800 450 11700 500
flag 11600 480
```
