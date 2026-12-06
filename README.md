# Inkslide

Draw a track on notebook paper and watch Pip, an ink-blot otter on a copper tea tray, slide down it.

**[Play in the browser](https://veigapunk.github.io/inkslide-online/)** · **[Download the Android app (APK)](https://github.com/VeigaPunk/inkslide-online/releases/latest/download/inkslide.apk)** · [Latest release](https://github.com/VeigaPunk/inkslide-online/releases/latest)

There is no steering and no randomness: the same track always gives the same ride, so the track is the whole game.

Tracks are plain text, so an AI model can write one, test it with the same physics in a terminal, an MCP client or the page itself, and hand back a rideable track. Four challenge cards give people and models optional goals.

## How to play

### Draw

- Tools: Pencil (P) draws freehand, Line (L) draws straight lines (hold Shift to snap the angle), Eraser (E) rubs lines out, Start (S) places the drop point and Flag (F) the finish, by clicking or dragging (click the flag again to remove it), Pan (H) drags the page.
- Line types: 1 Ink is solid, 2 Speed is solid and pushes Pip along, 3 Pencil is scenery that Pip passes straight through. The Pencil and Line tools draw in the selected type.
- Pan with right or middle drag, by holding Space, with the arrow keys or with the Pan tool. Zoom with the wheel. On a touch screen, one finger draws with the picked tool, and two fingers pinch to zoom and drag to pan. V fits the whole track on screen. Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes.

### Ride

- Enter (or the Ride button) starts a ride. On a touch screen the buttons under the ride do the same as the keys below. During a ride: Space pauses, M toggles slow motion, G shows the ghost of the previous ride, V switches to the whole-sheet view, H hides the ride buttons, K skips to the result, R rides again, Esc or Enter goes back to editing.
- A ride ends on a crash, a stall, leaving the page, reaching the flag (win) or surviving 150 s (win). A track with errors does not ride; the result card lists the errors with line numbers.
- The result card shows time, distance, top speed, airtime, loops, gaps, lines and pencil lines passed, a rank, and the four challenge cards with a PASS or MISS stamp and a note on what is missing. Enter or R rides again, E goes back to editing.

### Challenges

| Card | Pass rule |
|---|---|
| Long Haul | fewer than 200 lines and at least 60 s of ride, any ending except a crash |
| Loop and Leap | at least 1 loop and at least 1 gap in the same ride |
| Fifty to the Flag | reach the flag with 50 lines or fewer |
| Pencil Gallery | at least 12 pencil lines, at least 6 of them passed through |

Pencil lines count toward the line totals. The rules live in `src/challenges.js`.

### Gallery and sharing

- Gallery lists the ten example tracks and the tracks you saved (kept in this browser, up to 60). Each can be loaded, downloaded as `.txt` or copied as a link.
- Save .txt downloads the current track and Copy link puts the whole track in the page URL. Paste or open loads one: paste a track or an agent's whole reply, or open a .txt file from inside the dialog. A track file dropped anywhere on the page loads too, and the gallery has Import .txt and Paste text.
- "Save to gallery" on the result card stores the current track with a name and an author.

### Example tracks

| File | Shows |
|---|---|
| `01-loop.txt` | a loop and a gap in one ride (passes Loop and Leap) |
| `02-gap.txt` | a long jump over an empty gap |
| `03-speed.txt` | speed lines carrying Pip up a climb that ink alone cannot make |
| `04-finish.txt` | the starter track: two hills, one small hop, the flag |
| `05-crash.txt` | a crash |
| `06-stall.txt` | a stall |
| `07-long-haul.txt` | a ride over 60 s on fewer than 200 lines (passes Long Haul) |
| `08-fifty-flag.txt` | the flag in under 50 lines (passes Fifty to the Flag) |
| `09-pencil-gallery.txt` | pencil drawings along the ride (passes Pencil Gallery) |
| `10-teapot-loop.txt` | the exemplar for agents: polylines, one arc, curves and pencil shapes; a hop, then a loop inside a drawn teapot (passes Loop and Leap) |

## Agents and the track format

- `docs/TRACK_FORMAT.md` is the full spec for agents: statements, the three line shapes, physics with exact numbers, endings, summary JSON, how to inspect a ride, building tips and tested recipes.
- A line is a polyline (`ink 100 300 400 420 700 430`), an arc (`ink arc 1230 1015 100 90 -205`: centre, radius, from angle to angle in degrees, 0 right and 90 down) or a curve (`ink curve 190 200 450 420 900 420`: start, control, end). Arcs and curves expand into short segments, and every line count counts those segments.
- The "Brief your agent" button copies a condensed version of the spec, five tested recipes and one challenge card as a single prompt; `src/prompt.js` builds it and `tests/brief.mjs` rides every recipe in it.
- `node cli/simulate.mjs my-track.txt` prints the ride summary JSON (add `--pretty` to indent it). It runs the same `logic.js` as the page, so the numbers match the browser exactly. `--explain` adds a timeline with text line numbers and the speed at each takeoff and landing, the pencil lines passed, PASS or MISS for each challenge, the closest approach to a missed flag, the crash segment with its text line, lint warnings and an ASCII map; `--map` prints only the map, `--report` the full report as JSON, and `--svg out.svg` draws the ride.
- `node cli/mcp.mjs` is an MCP server over stdio with the tools `inkslide_brief`, `inkslide_simulate`, `inkslide_explain` and `inkslide_example`.
- `node cli/route.mjs my-track.txt` prints the `simulate` route for agents connected to OpenGame.
- For a model in a chat window: paste its whole reply into Paste or open, ride, then "Copy feedback for agent" on the result card copies a diagnosis to paste back. Agents driving a browser can call `window.inkslide.simulate`, `report`, `explain`, `load` and `brief`.

## Running it yourself

Serve this folder with any static file server and open `index.html`, for example:

```sh
python3 -m http.server 8000
# then open http://127.0.0.1:8000/index.html
```

ES modules do not load over `file://`. There is no build step and there are no dependencies. A first visit opens on the starter track, `tracks/04-finish.txt`; after that the page reopens your last drawing.

## Checks

- `node tests/logic-smoke.mjs`: parser, physics, determinism.
- `node tests/harness.mjs`: every example track, CLI and VM parity, `tracks/expect.json`, the bundle.
- `node tests/diagnose.mjs`: the ride report, lint, explain, map, SVG, reply extraction, the CLI flags and the MCP server.
- `node tests/brief.mjs`: every recipe in the agent brief rides as described, every quoted number matches `logic.js`, the brief fits its length budget.
- In the page, `window.__omGame.runSelfTests()` runs five self-tests against the live editor and physics.

## For contributors

- `logic.js` holds the parser, the physics and the stats; it has no imports and runs unchanged in the browser, in Node and in the OpenGame VM.
- After editing anything in `tracks/`, run `node cli/bundle-tracks.mjs` to regenerate `src/tracks.js`; the page loads the example tracks from that file.
- `tools/sync-game.mjs` builds the OpenGame upload payload.

## The Android app

The app is the whole game, offline and full-screen in landscape, for Android 8.0 and later. Download it from the [latest release](https://github.com/VeigaPunk/inkslide-online/releases/latest), or from the [Android page](https://veigapunk.github.io/inkslide-online/app/) on the site, which also has install steps.

- Everything is played by touch: one finger draws, erases or places the start and flag with the picked tool; two fingers pinch to zoom and drag the page; the buttons under a ride pause it, slow it down, show the ghost or the whole sheet and skip to the result.
- Back closes an open dialog or ends a ride; anywhere else it puts the app in the background without losing the page.
- Drafts, the gallery, bests and challenge stamps stay on the phone. The music and sound stop while the app is in the background, and a running ride pauses.
- Copy link copies a link to the website, so anyone can open your track in a browser. Save .txt and Open .txt use Android's file picker.
- Every release is signed with the same key, certificate SHA-256 `c32042e9d9a18e448287114518ab2678f27fdeae073926e1c6aa206d058175b8`. Check a download with `apksigner verify --print-certs inkslide.apk`.

To build it: `tools/build-apk.sh` (JDK 17+ and the Android SDK with platform 36) prints the APK path, size, SHA-256 and certificate. `tools/publish.sh` publishes the site and `tools/release-apk.sh` the release; `tools/release-apk.sh --dry-run` shows what a release would do.

## Credits and third-party

Everything in the game is original and made for it: the notebook page, Pip, the lines and effects are drawn in code on a canvas (`src/render.js`), the panels and cards are CSS, every sound and the music loop are synthesised with Web Audio (`src/audio.js`), and the launcher icon is a vector drawing. There are no fonts, images, sounds or libraries from anyone else in the game; the Android wrapper uses the AndroidX WebKit library (Apache License 2.0). `design/assets.csv` lists every asset.
