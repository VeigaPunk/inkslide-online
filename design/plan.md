# Inkslide

**Routing:** Full Track (several lanes, multi-part toolset) · 3C `realtime-2d` (side view, editor + replay camera) · Core loop `sandbox-explore` (+ `skill-flow` in the track building) · Runtime `hybrid`: deterministic `logic.js` physics shared by browser, `simulate` and the terminal script; UI in modular ESM · Lookup triggers: none (no named reference title; mechanics from the draw-a-track toy genre only).

**Genre authenticity**
1. *First-glance identity:* a sheet of ruled notebook paper seen side-on, hand-drawn ink lines, a tiny rider sliding along them, and a tool palette clipped to the page edge.
2. *Native fun engine:* draw → ride → watch what physics does with it → tweak. Nobody steers; the joy is authoring a line and seeing the consequence play out exactly.
3. *Native outcome model:* open sandbox with soft goals. Each ride ends in a reason (crash, stall, off the page, flag, time up) and a stat card; challenge cards give optional pass/fail goals. No leaderboard. [locked]

## Pitch
An ink-blot otter on a tea tray slides down whatever lines exist on a notebook page. You draw the track, or an AI model writes it in a plain-text format, and the same track gives exactly the same ride everywhere.

**Signature twist [locked]:** the player can be an AI model. The track format, the physics rules and a challenge fit in one copy-paste prompt ("Brief your agent"); a model iterates through `simulate` or the bundled terminal script and gets the same numbers the browser shows.

**Peak moment [target]:** the otter rips through an orange speed line into a full loop, launches over a gap, lands clean and touches the flag: confetti burst, teacup clink, fanfare, stat card slides in with the challenge stamp.

## Experience target
The player feels like a tinkerer because every edit shows its consequence within a second (instant restart, deterministic replay, ghost of the last ride to compare).

## Core loop (30 s)
Draw a few lines (pencil / line tool, ink / speed / pencil types) → press Ride → follow cam, pause, slow motion, overview → stat card + challenge stamps → Edit, adjust, ride again against the ghost.

## Hooks
- Ghost of the previous ride on every retry: near misses become visible.
- Challenge cards with stamps (Long Haul, Loop and Leap, Fifty to the Flag, Pencil Gallery).
- Gallery of tracks with authors (model or person); share as a `.txt` or a link.

## Outcome model (logic.js)
- Win: reach the flag, or survive the full 150 s ride (`timeup`).
- Loss: crash, stall, off the page, or an invalid track.
- Idle (no track) = empty sheet: rider falls off the page in a few hundred ticks.

## Hard invariants (runSelfTests + harness)
1. **Determinism:** the same track text produces the byte-identical summary on two runs, in the browser, through `simulate` and through `cli/simulate.mjs`.
2. **Parser strictness:** malformed tracks (unknown keyword, wrong argument count, bad number, out-of-sheet point, zero-length line, missing start, over 2000 lines) are rejected with line-numbered errors; `parse(serialize(t))` round-trips.
3. **Pencil is scenery:** pencil lines never alter the ride (same track with pencil lines removed gives identical physics stats except `lines`/`pencilPassed`).
4. **Every ride ends:** within 9000 ride ticks with one of the six reasons; idle ends `offpage` in under 2500 ticks.
5. **Editor round-trip:** a hand-drawn track saved to text and loaded back gives the same segments and the same ride.

## Config levers (`config` in logic.js)
`gravity`, `friction`, `boost`, `bondBreak` (how hard a landing the otter survives), `stallTicks`/`stallSpeed`. Client: `SLOW_MO` factor, pencil simplification step.

## Decisions (recorded per lead brief)
- **Physics lives in `logic.js`**, imported by the client and by `cli/simulate.mjs`; it has no imports itself so the OpenGame VM accepts it. One source of truth.
- **Chunked loading:** `simulate` caps each action at 8 KiB, so a track can arrive as `append` chunks followed by `ride`; small tracks use one `load`. `cli/route.mjs` prints the route for any track.
- **Caps:** 2000 segments, 131072 chars, 150 s ride (9000 ticks; leaves headroom inside the 10000-tick simulate limit), sheet 12000 x 6000 units.
- **Trig-free physics** (only + − × ÷ and sqrt) so results are bit-identical across engines; loops counted with a quadrant counter instead of angles. Arc expansion in the parser uses its own sine and cosine polynomial for the same reason.
- **Lines are two-sided**; speed lines push along the rider's travel direction, not the drawing direction (easier for people and models; drawing direction is invisible).
- **Stage 960x540** (contract default) rather than the brief's 640x480 example: the editor needs a wide page and a tool palette.
- **Brief differences from the Skill defaults:** no upgrade shop (a track toy has nothing to buy; challenge cards replace progression); no paid image generation (procedural only per contract); audio synthesized first, ElevenLabs only if clearly better after gates.

## Difficulty plan
No difficulty curve: the bundled examples go from "watch a finish" to "loop + gap"; challenge cards set optional goals.

## Scope
Must: physics, parser, CLI parity, 10 example tracks, editor (pencil/line/eraser/start/flag/pan, three types, undo), replay (follow, pause, slow-mo, ghost, overview), stat card, challenges, gallery (localStorage), import/export/link, brief-your-agent, title + How to Play, mute, best in localStorage.
Not this time: online sharing service, multiple riders.

## Brief changes
- **Hard landing rule** changed from "seat-bond stress" to "normal speed lost on landing > `bondBreak` (15 units/tick)": the adversarial review showed the stress branch never fired; the impact rule is what actually ends rides, so the contract and docs now say so.
- **Flag must be ≥ 100 units from the start**: otherwise a two-line track wins "Fifty to the Flag" on tick 1 (review finding). The editor refuses such placements with a toast.
- **Loops need an open entry**: a closed circle cannot be entered tangentially because Pip's head (about 35 units above the tray) hits the lower wall first; the loop track leaves a ~45° gap at the entry. Documented in the format tips.
- **Over-long text ends `invalid`** instead of silently dropping an `append` chunk (review finding); error messages quote at most 24 characters so the summary stays small.
- **Arrow keys pan the page** in the editor and `H` hides the ride buttons (clean screenshots); `K` skips to the result card (also used by the playtest), `R` re-rides.
- **Paid media: none.** The brief calls synthesized bleeps and a Web Audio loop "the authentic one here", and every sound already works without assets, so no ElevenLabs calls were made (nothing would be clearly better for a pencil-and-paper toy).
- **Polylines, arcs and curves** are part of the track format (`design/agent-ergonomics.md`): a model writes a loop as one `ink arc` instead of about 24 hand-computed lines. They expand to plain segments at parse time, so the physics, the caps and the saved form are unchanged.
- **Ride diagnostics for models**: `cli/simulate.mjs --explain`, the `cli/mcp.mjs` server, and in the page "Paste or open" (takes a whole model reply) plus "Copy feedback for agent" on the result card.
- **Head-crash detail** names the segment (`head hit ink x1 y1 x2 y2`) instead of a segment index that read like a text line number.
- **`01-loop` and `02-gap` start above their first line**: the old starts sat on the line and the tray rode through the ink. The cover frame for `01-loop` moved from tick 246 to tick 257.

## Follow-up opportunities
- Add arc-shaped tools to the editor, so hand-drawn loops are as easy as written ones.
- Add a "race the ghost" mode that overlays two gallery tracks' rides.
- Add more challenge cards, such as a ride with three loops under 100 lines.
