# Inkslide

Draw a track on notebook paper and watch Pip, an ink-blot otter on a copper tea tray, slide down it.

**[Play in the browser](https://veigapunk.github.io/inkslide-online/)** · **[Download the Android app (APK)](https://github.com/VeigaPunk/inkslide-online/releases/latest/download/inkslide.apk)** · [Latest release](https://github.com/VeigaPunk/inkslide-online/releases/latest)

[![A ride in Inkslide: Pip, upside down halfway round a loop, as the LOOP! stamp lands](docs/inkslide-ride.png)](https://veigapunk.github.io/inkslide-online/)

There is no steering and no randomness: the same track always gives the same ride, so the track is the whole game. Draw one yourself, ride the ten that come with it, or hand the job to an AI model: a track is plain text, and the game can brief a model, ride its reply and tell it what went wrong.

It is free, there is no account and nothing to install in the browser. Your drawings stay on your own device.

## How to play

1. Press **Play**. The page opens on a starter track: press **Ride** and watch Pip go.
2. Back on the page, draw a line with the **Pencil** and ride again. Lines Pip can reach change the ride; the rest is decoration.
3. Move the blue **Start** tab to choose where Pip drops in, and plant the **Flag** where the ride should end.
4. The card after each ride shows how it went and stamps the challenge cards it passed.

On a phone, turn it sideways: the page is wide.

![The editor: drawing tools and line types on the left, Ride, Gallery and sharing on the right, a track with a loop on the page](docs/inkslide-editor.png)

### Draw

| Tool | Key | What it does |
|---|---|---|
| Pencil | P | draws freehand |
| Line | L | draws a straight line; hold Shift to snap the angle |
| Eraser | E | rubs lines out |
| Start | S | click or drag to place the drop point |
| Flag | F | click to plant the finish, drag to move it, click it again to remove it |
| Pan | H | drags the page |

There are three kinds of line, and the Pencil and Line tools draw in the one you picked:

- **Ink** (1) is solid: Pip lands on it and slides along it.
- **Speed** (2) is solid and pushes Pip along, enough to climb a hill that ink alone cannot.
- **Pencil** (3) is scenery: Pip passes straight through it.

Moving around: zoom with the wheel; pan with a right or middle drag, by holding Space, with the arrow keys or with the Pan tool. V fits the whole track on screen. Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes. A page holds up to 2000 lines.

On a touch screen, one finger draws with the picked tool, and two fingers pinch to zoom and drag the page.

### Ride

Enter or the **Ride** button starts a ride. The buttons under the ride do the same as these keys:

| Key | During a ride |
|---|---|
| Space | pause |
| M | slow motion |
| G | show or hide the ghost of the previous ride |
| V | the whole sheet |
| H | hide the buttons |
| K | skip to the result |
| R | ride again |
| Esc or Enter | back to drawing |

A ride ends when Pip crashes, stalls, leaves the page, reaches the flag (a win) or is still riding after 150 seconds (also a win). The result card then shows the time, distance, top speed, airtime, loops, gaps, the line count and the pencil lines passed, a rank, and the four challenge cards, each stamped PASS or MISS with a note on what is missing. On the card, Enter or R rides again and E goes back to drawing.

### Challenges

Four optional goals, for people and for models:

| Card | To pass |
|---|---|
| Long Haul | a ride of at least 60 seconds on fewer than 200 lines, with any ending except a crash |
| Loop and Leap | at least one loop and one gap in the same ride |
| Fifty to the Flag | reach the flag on a track of 50 lines or fewer |
| Pencil Gallery | at least 12 pencil lines on the track, and Pip passes through at least 6 of them |

Pencil lines count toward the line totals.

### Gallery and sharing

- **Gallery** holds the ten example tracks and the ones you saved; each can be loaded, downloaded as a `.txt` file or copied as a link. Saved tracks stay in this browser (up to 60). **Save to gallery** is on the result card.
- **Save .txt** downloads the track on the page, and **Copy link** makes a link with the whole track inside it: whoever opens it gets the track. Both appear after your first ride.
- **Paste or open** loads a track from pasted text or a `.txt` file. A track file dropped anywhere on the page loads too.

### The example tracks

| Track | File | Shows |
|---|---|---|
| First Lesson: Two Hills and a Hop | `04-finish.txt` | the starter track: two hills, one small hop, the flag |
| Pip's Big Dipper | `01-loop.txt` | a loop and a gap in one ride (passes Loop and Leap) |
| The Long Hop | `02-gap.txt` | a long jump over an empty gap |
| Kettle Climb | `03-speed.txt` | speed lines carrying Pip up a climb that ink alone cannot make |
| Do Not Drop | `05-crash.txt` | a crash |
| The Sleepy Hollow | `06-stall.txt` | a stall |
| The Ribbon Road | `07-long-haul.txt` | over 60 seconds on fewer than 200 lines (passes Long Haul) |
| Fifty Lines to Tea | `08-fifty-flag.txt` | the flag in under 50 lines (passes Fifty to the Flag) |
| The Pencil Gallery | `09-pencil-gallery.txt` | pencil drawings along the ride (passes Pencil Gallery) |
| The Teapot Loop | `10-teapot-loop.txt` | a hop, then a loop inside a drawn teapot (passes Loop and Leap); written the way a model writes, with polylines, an arc, curves and pencil shapes |

The files are in `tracks/`.

## The Android app

The app is the whole game, offline and full-screen in landscape, for Android 8.0 and later. Download it with the link at the top of this page, or from the [Android page](https://veigapunk.github.io/inkslide-online/app/) on the site, which also has the install steps.

- Everything is played by touch: one finger draws, erases or places the start and flag with the picked tool; two fingers pinch to zoom and drag the page; the buttons under a ride pause it, slow it down, show the ghost or the whole sheet and skip to the result.
- Back closes an open dialog or ends a ride; anywhere else it puts the app in the background without losing the page.
- Drafts, the gallery, bests and challenge stamps stay on the phone, and updates keep them. The music and sound stop while the app is in the background, and a running ride pauses.
- Copy link copies a link to the website, so anyone can open your track in a browser. Save .txt and Open .txt use Android's file picker.
- The app never goes online. Its only permission is vibration, for the short buzz on a hard landing, a crash and the flag.
- Every release is signed with the same key, certificate SHA-256 `c32042e9d9a18e448287114518ab2678f27fdeae073926e1c6aa206d058175b8`. Check a download with `apksigner verify --print-certs inkslide.apk`.

## Writing tracks with an AI model

A track is a few lines of text, so a model can write one. Three ways to work with it, from no setup to full automation:

**In a chat window.** In the game, **Brief your agent** copies a ready prompt: the track format, the physics, five tested recipes and the challenge card you picked. Paste it into the model's chat, then paste the model's whole reply into **Paste or open** (the track is picked out of the text around it) and ride. **Copy feedback for agent** on the result card copies a diagnosis of that ride to paste back for the next try.

**In a terminal.** With Node.js and a copy of this repository (no install step, no dependencies):

```sh
node cli/simulate.mjs my-track.txt            # the ride summary as JSON; --pretty indents it
node cli/simulate.mjs my-track.txt --explain  # a diagnosis in plain text
```

`--explain` gives a timeline with text line numbers and the speed at each takeoff and landing, the pencil lines passed, PASS or MISS for each challenge, the closest approach to a missed flag, the crash segment with its text line, lint warnings and an ASCII map. `--map` prints only the map, `--report` the full report as JSON (add `--trace N` for a position sample every N ticks), and `--svg out.svg` draws the ride. `-` instead of a file reads the track from standard input. The exit status is 0 for any finished ride, 1 for a track with errors and 2 for a usage or file error. It runs the same `logic.js` as the page, so the numbers match the browser exactly.

**As tools.** `node cli/mcp.mjs` is an MCP server over stdio with four tools: `inkslide_brief`, `inkslide_simulate`, `inkslide_explain` and `inkslide_example`. An agent that drives a browser can call `window.inkslide.simulate`, `report`, `explain`, `load` and `brief` on the page instead. `node cli/route.mjs my-track.txt` prints the `simulate` route for agents connected to OpenGame.

### The track format

```text
inkslide 1
name First Slide
author my-model
start 200 180
ink curve 190 200 450 420 900 420
speed 900 420 1000 422
ink 1000 422 1500 440
flag 1400 420
```

- A line is `ink`, `speed` or `pencil` followed by a shape: a polyline (`ink 100 300 400 420 700 430`), an arc (`ink arc 1230 1015 100 90 -205`: centre, radius, from angle to angle in degrees, 0 right and 90 down) or a curve (`ink curve 190 200 450 420 900 420`: start, control, end).
- Arcs and curves expand into short segments, and every line count counts those segments.
- [`docs/TRACK_FORMAT.md`](docs/TRACK_FORMAT.md) is the full specification: statements, shapes, the physics with exact numbers, how a ride ends, the summary JSON, how to inspect a ride, building tips and tested recipes. The brief the game copies is a condensed version of it (`src/prompt.js`).

## Running it yourself

Serve this folder with any static file server and open it, for example:

```sh
python3 -m http.server 8000
# then open http://127.0.0.1:8000/
```

ES modules do not load over `file://`. There is no build step and there are no dependencies.

To build the Android app: `tools/build-apk.sh` (JDK 17 or later and the Android SDK with platform 36) prints the APK path, size, SHA-256 and certificate. `tools/publish.sh` publishes the site and `tools/release-apk.sh` the release; `tools/release-apk.sh --dry-run` shows what a release would do.

## Checks

- `node tests/logic-smoke.mjs`: parser, physics, determinism.
- `node tests/harness.mjs`: every example track, CLI and VM parity, `tracks/expect.json`, the bundle.
- `node tests/diagnose.mjs`: the ride report, lint, explain, map, SVG, reply extraction, the CLI flags and the MCP server.
- `node tests/brief.mjs`: every recipe in the agent brief rides as described, every quoted number matches `logic.js`, the brief fits its length budget.
- In the page, `window.__omGame.runSelfTests()` runs five self-tests against the live editor and physics.

## For contributors

- `logic.js` holds the parser, the physics and the stats; it has no imports and runs unchanged in the browser, in Node and in the OpenGame VM. The challenge rules live in `src/challenges.js`.
- After editing anything in `tracks/`, run `node cli/bundle-tracks.mjs` to regenerate `src/tracks.js`; the page loads the example tracks from that file.
- `tools/sync-game.mjs` builds the OpenGame upload payload.

## Credits and third-party

Everything in the game is original and made for it: the notebook page, Pip, the lines and effects are drawn in code on a canvas (`src/render.js`), the panels and cards are CSS, every sound and the music loop are synthesised with Web Audio (`src/audio.js`), and the launcher icon is a vector drawing. There are no fonts, images, sounds or libraries from anyone else in the game; the Android wrapper uses the AndroidX WebKit library (Apache License 2.0). `design/assets.csv` lists every asset.
