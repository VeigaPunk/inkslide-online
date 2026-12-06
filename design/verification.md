# Inkslide verification (2026-12-01, after the polish pass and agent ergonomics)

Only checks that actually ran are listed, and who ran them: "parent" is the coordinator on the integrated `main`; "lane" is the worker that owned the files, in its own worktree before the merge. Workspace game `d90d1464-92d1-483c-a40f-f90a6be84708`.

## Concept polish pass (2026-12-06, worker in worktree `tower/concept-polish/inkslide`)
Presentation only: `logic.js`, `cli/`, `docs/`, `tests/` and `tracks/` are unchanged, so rides, summaries and the agent surface are the same.
- `node tests/logic-smoke.mjs` → 105 passed, 0 failed; `node tests/harness.mjs` → PASS 37; `node tests/diagnose.mjs` → PASS 136; `node tests/brief.mjs` → PASS 39 (same as before the pass); `node --check` on every changed `.js` → clean.
- Headless Chromium 155 via Playwright, served from the worktree (a script kept outside the repository) → 26 checks pass:
  - 960x540 and 390x844: title → Play → Enter → the starter track reaches the flag card (14.67 s), the five self-tests pass, console clean, no failed requests.
  - Hit-stop with a frozen page clock: the 9.12 landing on `01-loop` (tick 225) holds the ride 3 fixed steps, the crash on `05-crash` holds 6; ride ticks do not advance during the hold. Frames looked at (impact wash and strike lines; reduced motion draws neither).
  - Backing store: a 3840x2160 window at device pixel ratio 1 is capped at 6.0 MP (scale 3.4). With `?res=auto`: 26 ms of non-pixel work per frame → one step down, judged no help and undone (governor off); work proportional to pixels → steps to 0.8 and stays. Off by default under automation.
  - Music low-pass from the live page: 18 kHz in the editor, 2.98 to 7.3 kHz following a ride of `01-loop`, back to 18 kHz after; output peak 0.475 (−6.5 dBFS), no NaN.
  - Coach: 0 → 1 on the first ride, → 2 after a drawn line and a second ride; a stored best ride skips it. Speed type hint in the status line. A saved gallery card fits Load plus three 30 px buttons.
  - Cover capture `{type:'example', id:'01-loop', seek:257, pause:true, clean:true, zoom:0.95}` at 1280x720 → identical canvas bytes on two fresh loads.
- Looked at: editor with the coach (both steps, desktop and phone landscape), result card with the stamp tally and NEXT UP card, gallery with Start here and the Flag ✓ mark, contact shadow on a slope and in the air, flag bearing badge, speed-line bleed, crash debris resting on the line, cover.
- Frame cost (time inside each animation-frame callback, 1920x1080, 3 s of ride): `01-loop` and a 2000-line track both under 1 ms mean before and after the pass; the difference is within run-to-run noise.
- Not verified: hit-stop, impact frames, music and haptics as felt or heard; vibration on a real phone; the resolution governor on real slow hardware or a 30 Hz-capped display (its trial step should undo itself there, by design, not observed); screen-reader announcements in a real reader.

## Local gates (parent, on the final commit)
- `node tests/logic-smoke.mjs` → **105 passed, 0 failed**: parser round trip, malformed classes rejected with line numbers, determinism, idle offpage, reference flag, pencil does not change physics, crash/stall/loop cases, 2000-segment track cost, polylines, arcs and curves (chord bound, shared endpoints, closure, direction, caps, `segLines`), sine and cosine against `Math.sin` (largest difference 2.2e-14 in the lane's sweep), worst-case parse time in a fresh VM under the 50 ms budget.
- `node tests/harness.mjs` → **PASS 37, FAIL 0**: every bundled track run twice gives identical JSON; `cli/simulate.mjs` stdout byte-identical to a VM replica of the OpenGame simulate loop; every intent in `tracks/expect.json` holds; chunked route equals `runTrack`; `src/tracks.js` up to date.
- `node tests/diagnose.mjs` → **PASS 136, FAIL 0**: `report().summary` equals `runTrack`; events, closest flag approach, each lint rule, ASCII map geometry, explain content and length, SVG well-formedness, `extractTrack` cases, CLI flags and exit codes, scripted MCP sessions including batches.
- `node tests/brief.mjs` → **PASS 39, FAIL 0**: every recipe in the brief rides as its note says; the loop recipe rides at radii 95 to 180; every quoted number matches `logic.js`; brief length at most 8,800 characters.
- `node --check` on every `.js` and `.mjs` file → clean.
- `node tools/sync-game.mjs` → 42 files, 700,282 bytes (payload built, not sent).

| Track | End | Time s | Loops | Gaps | Lines | Pencil | Passed | Notes |
|---|---|---|---|---|---|---|---|---|
| 01-loop Pip's Big Dipper | flag | 6.6 | 1 | 1 | 397 | 116 | 4 | passes Loop and Leap |
| 02-gap The Long Hop | flag | 8.82 | 0 | 1 | 365 | 120 | 4 | |
| 03-speed Kettle Climb | flag | 9.57 | 0 | 0 | 244 | 89 | 2 | |
| 04-finish First Lesson | flag | 14.67 | 0 | 1 | 286 | 155 | 4 | starter track |
| 05-crash Do Not Drop | crash | 6.58 | 0 | 0 | 18 | 15 | 1 | `head hit ink 1500 1900 4400 1900` |
| 06-stall The Sleepy Hollow | stall | 13.45 | 0 | 0 | 247 | 75 | 2 | |
| 07-long-haul The Ribbon Road | flag | 70.3 | 0 | 0 | 192 | 100 | 2 | passes Long Haul |
| 08-fifty-flag Fifty Lines to Tea | flag | 17.28 | 0 | 1 | 49 | 28 | 1 | passes Fifty to the Flag |
| 09-pencil-gallery The Pencil Gallery | flag | 24.47 | 0 | 0 | 220 | 67 | 15 | passes Pencil Gallery |
| 10-teapot-loop The Teapot Loop | flag | 9.02 | 1 | 2 | 190 | 90 | 2 | passes Loop and Leap; 26 source lines |

Summaries of the nine original tracks are byte-identical to commit `8e60211` under the new parser except: the head-crash detail in 05; added pencil scenery (lines, pencil, pencilPassed) in 01 to 08; and the rides of 01 and 02, whose starts moved off their first line (lane and reviewer runs).

## Browser, headless Chromium (parent, on the final commit, served from the repository)
- Scripted loop at 1365x768 and 844x390 → **35 checks pass, console clean**: brief copied equals `window.inkslide.brief`; a reply with prose around a fenced track is found; Load and ride reaches the flag; "Copy feedback for agent" equals `node cli/simulate.mjs --explain` plus the instruction line; parse-error, seam and no-track replies; `window.inkslide.simulate` equals `runTrack`; the five self-tests pass.
- Fit view for all ten examples at both viewports → start and flag inside the chrome-free area, console clean.
- The fifteen review items re-run on the integrated commit → all fixed (keys on focused controls: 310 presses, 0 misrouted; feedback after an edit; drop during a ride; bests on Esc during the ending beat; stale link; crash card wording; flag drag; arc-loop rattle; paused camera; touch How to Play; toast wrap; gallery delete focus; Open .txt checks; `scene.hint`; reduced motion).
- Looked at: title, editor (eraser tint and joint ring drawn by the renderer), ride of 01, 03, 05 and 10 (loop stamp below the HUD, crash, flag confetti), result cards, gallery with ten examples, paste dialog, phone landscape editor.
- MCP server mounted in a real MCP client (`node cli/mcp.mjs` over stdio) → 4 tools listed; `inkslide_brief`, `inkslide_example`, `inkslide_explain` and `inkslide_simulate` each called and answered. Batches are covered by the scripted sessions in `tests/diagnose.mjs`.

## Lane and reviewer evidence (not re-run by the parent)
- Renderer: frame time unchanged or lower on `01-loop` and a synthetic 2000-segment track (about 2.5 ms ride view, 3.3 ms whole sheet, device pixel ratio 2).
- Audio: every sound, the music loop and worst-case bursts rendered through `OfflineAudioContext`: no clipping, no NaN, peak at most −2.7 dBFS; lifecycle checks with a stub context; live page run with no Web Audio warnings.
- Client: cover-capture action gives identical canvas bytes on two fresh loads; simulated 144 Hz gives 60 steps per second; a 5 s hidden gap advances 2 ticks; pinch zoom adds no lines.
- Parser fuzz: 40,000 random arcs and curves, chords 1 to 21.91 units, all round-trip; 5,000 old-format tracks give the same summaries as `8e60211` apart from intended message changes.
- Diagnostics fuzz: `report().summary` equals `runTrack` on 8,000 random and mutated tracks; no throws.
- MCP inspector CLI (`@modelcontextprotocol/inspector`): `tools/list` and `tools/call` for each tool.
- Blind trial: a small model given only the brief wrote three original tracks by hand (a gap before a loop; Fifty to the Flag with a loop and a speed line; a pencil house with a sun and a gap) and passed on attempts 1, 1 and 2.
- Final review: two independent reviewers (player walk-through; agent surface and code). No P0; 3 P1 and 25 P2 findings, all fixed except the ones under Known gaps.

## Not verified
- **OpenGame platform gates** (`openmotion_game_validate`, `simulate`, `playtest`, `capture_cover`, `update_meta`) were not re-run: the platform tools were not available in this session. `logic.js` changed (parser only), so validate and simulate should be re-run, and the cover re-captured with `{type:'example', id:'01-loop', seek:257, pause:true, clean:true, zoom:0.95}` (the old seek 246 no longer shows the top of the loop). The workspace copy has not been synced.
- Audio as heard: levels and lifecycle are measured, nobody has listened.
- Feel on real hardware: touch screens, high-refresh displays, Firefox and Safari, a real OS clipboard and drag-and-drop.
- Models other than the one family used in the blind trial.

## Known gaps (P2)
1. A hairpin (180° switchback) cannot be ridden: lines are frictionless walls without banking.
2. Hiding the tab restarts the music from bar 1 on return.
3. Arc-shaped loops other than the tested radii (95 to 180, scaled recipe) need testing by the author; `--explain` reports the entry speed.
4. If the window loses focus while the flag is held without moving, the release counts as a click and removes the flag (one undo restores it).
5. More than 32 events in one tick (mass pencil crossings) are truncated in `report().events`; stats are unaffected.
6. The editor has no arc or curve tool: tracks written with them load as plain segments.
