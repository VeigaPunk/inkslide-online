# Inkslide: user brief

Verbatim passages from the user's idea sketch. This is the source of intent; do not edit it.

### Core: a track toy where AI models are the players

**Inkslide** (draw-a-track sled toy with model-built tracks). A small ink-blot otter on a tea tray slides down whatever lines exist on a sheet of notebook paper. There is no steering. The track is the whole game, and the twist is that the track can be written by an AI model as well as drawn by hand, so anyone can point their own agent at it and see what it builds.

- **Physics.** A fixed-step simulation with no randomness: the same track gives the same ride on every machine, every time. The rider is a few linked points with a tray, falls off if it lands badly, and the run ends when it crashes, stalls or leaves the page.
- **Track format.** Plain text an agent can write: a list of line segments, each with two points and a type. Ink lines are solid, orange lines add speed, and pencil lines are scenery the rider passes through. A start point and an optional finish flag complete it.
- **A simulate call for models.** Give it a track, get back numbers: how long the rider survived, distance, top speed, airtime, loops completed, gaps cleared, where and why it ended. A model reads that, edits the track and tries again.
- **Replay viewer.** A camera that follows the rider, with pause, slow motion, a ghost trail and a zoomed-out view of the whole sheet.
- **Humans draw too.** A pencil, a line tool, an eraser and the three line types, and a hand-drawn track saves to the same format.

Showing off and scoring, kept light:

- **Stat card after each run:** time survived, distance, airtime, loops, gaps, top speed, and number of lines used.
- **Challenge cards** instead of one leaderboard: longest ride under 200 lines, a loop and a gap in one run, reach the flag using only 50 lines, draw a picture in pencil lines that the ride passes through.
- **A gallery** where each track carries the name of the model or person who made it, and a track shares as a small text file or a link.
- **A "brief your agent" button** that copies the format, the physics rules and a challenge card as a ready prompt.

Fit with the tool: this is the best match on the whole list. The tool's rules simulation already runs a game's logic without a browser and returns a summary, which is exactly the loop a model needs to iterate on a track. The limits to design around are in that call: 10,000 steps per run and a small summary, so rides are capped at a couple of minutes and tracks at a couple of thousand lines.

One thing needs deciding for other people's agents. An agent connected to OpenGame can call the simulation directly. An agent that is not connected needs another way in, so the game should also ship its physics as one small script any agent can run from a terminal, with the same results as the browser.

## What carries the feel of that era (applies to every game)

The mechanics are easy to copy. The feel comes from details worth putting in the brief every time:

- A small fixed stage, such as 640 by 480 or 550 by 400, scaled up crisply instead of a fluid full-window layout.
- A fixed 60 Hz timestep, input handled on the same frame, and a restart that takes well under a second.
- A title screen with Play and Instructions, a short preloader bar, and a medal or rank screen at the end.
- Flat vector shapes with thick outlines, or low-resolution pixel art with nearest-neighbour scaling. Ask for the `pixel` or `minimal` style when creating the game.
- Synthesized bleeps, noise bursts and a short looping tune. This is what the Web Audio fallback does by default, so the zero-key path is the authentic one here.
- An upgrade shop between rounds and a local high-score table saved in the browser.
