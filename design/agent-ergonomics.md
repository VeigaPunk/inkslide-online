# Inkslide: easier for a model to write and fix a track

Status: implemented on 2026-12-01. The sections below are the design as sketched; "As built" at the end lists where the result differs. `docs/TRACK_FORMAT.md` is the user-facing reference.

## What is hard today

Measured against the current repository, a model writing a track runs into four things.

1. **Everything is a single segment with absolute coordinates.** A hill is 20 lines, a loop is about 40, and each point is typed twice (end of one line, start of the next). The docs tell the model to compute `cx + r*cos(a)` itself. Chat models without a code tool get this arithmetic wrong, and one mistyped endpoint leaves a seam that trips the rider.
2. **A failed ride says very little.** The summary gives the end reason and one point. `head hit line 3` means the third segment, not line 3 of the file, so the model cannot find it. There is no trajectory, no event timeline, no "you missed the flag by 40 units", and nothing that warns about a seam or a kink before the ride.
3. **A text-only model cannot see the track.** It has coordinates and one end point, and has to imagine the rest.
4. **A model in a chat window has no loop.** "Brief your agent" copies the prompt, but the human then has to strip the reply down to the track text by hand, and nothing copies the result back for the model's next attempt.

## Design

Three layers. Each one works without the others.

### Layer 1: write less (track format, in the `logic.js` parser)

The parser gains three shapes. They live in `logic.js` so the browser paste dialog, OpenGame `simulate` and `cli/simulate.mjs` all accept them. Every existing track file stays valid and gives the byte-identical summary.

```
ink 100 300 400 420 700 430 900 380        polyline: 2 or more points, consecutive points joined
ink arc 1400 600 150 135 -180              arc: centre cx cy, radius r, from angle a0 to angle a1 (degrees)
ink curve 900 380 1000 330 1100 380        curve: quadratic Bezier, start, control, end
```

- `ink`, `speed` and `pencil` all take the three shapes (`speed 100 300 400 420 700 430`, `pencil arc ...`).
- Polyline: an even count of numbers, at least 4. Four numbers is today's single line.
- Arc: a point on it is `x = cx + r*cos(a)`, `y = cy + r*sin(a)` with y growing down, so angles increase clockwise on screen (0 right, 90 down, 180 left, 270 up). The arc runs from `a0` to `a1`; `|a1 - a0|` is at most 360. `r` is 1..3000.
- Curve: `B(t) = (1-t)^2 P0 + 2(1-t)t C + t^2 P1`.
- Arcs and curves expand into chords at parse time: chord count is chosen so every chord is at most 24 units long (at least 2 chords), and each generated point is rounded to 2 decimals. Consecutive chords share their endpoint exactly.
- Determinism: expansion uses only `+ - * /` and `Math.sqrt`. Sine and cosine come from a polynomial inside `logic.js` (exact symmetry reduction to 0..45 degrees, then a fixed-order Taylor polynomial), never from `Math.sin`, so the expansion is bit-identical on every engine.
- Caps and errors: the 2000-segment cap, the sheet bounds and the 1..3000 length rule apply to the expanded segments; errors name the source line. `serializeTrack` writes the expanded plain segments, so the canonical form and the round-trip invariant are unchanged. The header stays `inkslide 1`.
- `parseTrack` also returns `segLines`: one source line number per segment, parallel to `track.segs`. It is on the parse result, not on the track, so the ride state and the serializer are untouched.
- `end.detail` for a head crash becomes `head hit ink 2200 1900 2400 1900` (type and coordinates of the segment) instead of `head hit line 3`.

Rejected: a CLI-only preprocessor. It would leave out chat-window models and OpenGame-connected agents, which are the two audiences that cannot run it.

### Layer 2: understand the ride (new `src/diagnose.js`, CLI flags, MCP server)

`src/diagnose.js` imports `logic.js`, has no other imports, runs in Node and in the browser, and steps the ride itself so it can record what the summary leaves out. The default output of `cli/simulate.mjs` and `summarize()` do not change (the byte-parity gate depends on them).

```js
report(text, { trace = 0 } = {}) -> {
  summary,        // exactly logic.runTrack(text)
  lint,           // [{ line, level: 'warn' | 'note', msg }] static checks, available even when the ride fails
  events,         // every ride event in order: [{ tick, kind, x, y, ...extra }]
  nearestFlag,    // { dist, tick, x, y } closest approach of the tray centre, or null without a flag
  trace,          // [[tick, x, y, vx, vy, grounded]] every `trace` ticks; [] when trace is 0
  path,           // tray-centre polyline thinned for drawing: [x0, y0, x1, y1, ...]
  bounds          // [x0, y0, x1, y1] of track and path
}
asciiMap(report, { cols = 96, rows = 28 } = {}) -> string   // '#' ink, '=' speed, '.' pencil, 'o' ride path, S start, F flag, X end
explain(report) -> string     // plain text for a model: verdict, timeline, map, lint, what to try next
toSvg(report) -> string       // track, path and event markers as a standalone SVG
extractTrack(reply) -> string // the track text inside a pasted model reply (fenced block or statement lines); '' when none
```

Lint rules (exact, cheap, each with the source line from `segLines`):
- seam: two solid segment endpoints between 0.01 and 6 units apart ("gap of 3.2 units between line 12 and line 13");
- kink: consecutive solid segments sharing an endpoint that turn by more than 30 degrees;
- start drop: the start is not within 60 units above a solid line (the rider free-falls first);
- flag: no solid line passes within 80 units below the flag, or the flag sits under a solid line;
- no solid lines at all; duplicate segments.

`explain` adds, after the ride: the timeline of events with ticks and positions, the speed at the end, the closest approach to the flag ("passed 41 units above the flag at tick 302"), for a crash the segment and its source line, and one or two concrete suggestions tied to the end reason.

CLI, all additive:
```
node cli/simulate.mjs t.txt              unchanged: summary JSON
node cli/simulate.mjs t.txt --explain    the explain text (summary JSON first, then the diagnosis)
node cli/simulate.mjs t.txt --report     the full report as JSON (--trace N to include samples)
node cli/simulate.mjs t.txt --map        only the ASCII map
node cli/simulate.mjs t.txt --svg out.svg
```

`cli/mcp.mjs`: a zero-dependency MCP server over stdio (JSON-RPC, `initialize`, `tools/list`, `tools/call`) so any MCP-capable agent can use the game without OpenGame. Tools: `inkslide_brief { challenge? }`, `inkslide_simulate { track }` (summary), `inkslide_explain { track }` (explain text), `inkslide_example { id? }` (lists or returns the bundled tracks).

### Layer 3: close the loop in the browser (chat-window models)

```mermaid
flowchart LR
  B[Brief your agent] --> M[model writes a track]
  M --> P[Paste the whole reply]
  P --> R[ride]
  R --> F[Copy feedback for agent]
  F --> M
```

- **Paste dialog** takes the whole model reply: `extractTrack` pulls the track out of fences and prose, and the dialog shows what it found, the parse errors with line numbers, and the lint warnings before loading.
- **Stat card** gets "Copy feedback for agent": copies `explain(report)` plus one instruction line, ready to paste back to the model.
- **`window.inkslide`** for agents that drive a browser: `simulate(text)`, `report(text, opts)`, `explain(text)`, `load(text)`, `brief(challengeId)`. `window.__omGame` stays as it is for the platform.

### The brief and the docs

`src/prompt.js` and `docs/TRACK_FORMAT.md` teach the three shapes, give tested building blocks (run-in, loop with the open entry, gap with a landing, flag approach) written with them, and describe the iterate step with `--explain`, the feedback button and the MCP server. Every building block quoted in the brief is simulated by the harness, so the examples cannot rot.

## Lanes

| Wave | Lane | Files | Gate |
|---|---|---|---|
| 1 | F1 format | `logic.js`, `tests/logic-smoke.mjs` | new shape tests; nine bundled summaries byte-identical apart from the head-crash detail; determinism |
| 2 | F2 diagnostics | `src/diagnose.js`, `cli/simulate.mjs`, `cli/mcp.mjs`, `tests/harness.mjs`, `tests/diagnose.mjs` | default CLI output byte-identical; report/explain/map/svg/lint tests; MCP session against a real client |
| 2 | F4 brief and docs | `src/prompt.js`, `docs/TRACK_FORMAT.md`, `README.md`, `src/challenges.js` (wording only) | fresh tracks written from the brief alone pass their challenges |
| 3 | F3 browser loop | `client.js`, `index.html`, `style.css`, `src/ui.js`, `src/share.js` | brief → paste a reply with prose → ride → copy feedback, scripted in headless Chromium |

## As built

- **Chord rule:** an arc has `max(2, ceil(L / 21.9), ceil(|sweep| / 30))` chords, where L is its length; the step is 21.9 so that no chord exceeds 24 units after rounding, and the 30-degree floor keeps small circles round. A curve needing more than 2000 chords is rejected on its own line. The parser stops after 20 errors, and rejects over-cap or off-sheet shapes before expanding them, so the worst 131072-character text parses in about 14 ms inside the platform's 50 ms budget.
- **`explain`** also prints PASS or MISS per challenge card (so `src/diagnose.js` imports `src/challenges.js` as well as `logic.js`), the tray speed at every takeoff, landing and loop, and the text lines of the pencil statements passed. The map inside explain is 64 x 13.
- **`extractTrack`** takes the last fenced block that contains a `start` statement: a model that corrects itself sends the fix last.
- **Lint** adds a rule for a start placed just below a line (the y-down mistake) and rates a start drop by its estimated landing speed.
- **MCP** accepts JSON-RPC batches on protocol version 2025-03-26 only, as that version requires.
- **Browser:** the side column button is "Paste or open". Feedback copied after the player edited the track includes the ridden text, since its line numbers no longer match the model's own.
- **A tenth example**, `tracks/10-teapot-loop.txt`, is written in the new shapes (26 source lines, 190 segments) and is what `inkslide_example` hands to a model.
- **Blind trial:** three runs of a small model given only the brief, each asked for an original hand-written track with an extra requirement, passed on attempt 1, 1 and 2 with 10 to 35 source lines. Their complaints drove the second revision of the brief and of explain. All three runs used the same model family.

## Not verifiable from this repository

The OpenGame gates (`openmotion_game_validate`, `simulate`, `playtest`) need the platform tools. The local stand-in is the VM replica in `tests/harness.mjs`, which runs `logic.js` the way the platform does; it does not prove the platform accepts the new file.
