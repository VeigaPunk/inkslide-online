// Inkslide challenge cards and pass/fail evaluation.
// The rules are frozen in design/lanes.md; keep this file and the cards in step.
// Pure data plus one function: no imports, no DOM, safe on any summary.
// Each detail fits a small card cell (two lines of about 40 characters).

export const CHALLENGES = [
  {
    id: 'long-haul',
    title: 'Long Haul',
    blurb: 'Keep Pip riding for a full minute on a track of fewer than 200 lines.',
    rule: 'Use fewer than 200 lines (pencil counts) and ride at least 60 seconds. Any ending except a crash counts.',
  },
  {
    id: 'loop-and-leap',
    title: 'Loop and Leap',
    blurb: 'Turn one full loop and clear one gap in the same ride.',
    rule: 'In one ride, at least 1 loop and 1 gap (0.4 s in the air and 90 units across, onto another line).',
  },
  {
    id: 'fifty-flag',
    title: 'Fifty to the Flag',
    blurb: 'Reach the flag on a track of fifty lines or fewer.',
    rule: 'End the ride at the flag with 50 lines or fewer (pencil counts).',
  },
  {
    id: 'pencil-gallery',
    title: 'Pencil Gallery',
    blurb: 'Draw a dozen pencil lines and slide through six of them.',
    rule: 'Draw at least 12 pencil lines and pass through at least 6 different ones.',
  },
];

const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const obj = v => (v && typeof v === 'object' ? v : {});

function read(summary) {
  const s = obj(summary);
  const track = obj(s.track);
  const stats = obj(s.stats);
  const end = s.end && typeof s.end === 'object' ? s.end : null;
  return {
    end,
    reason: end ? String(end.reason ?? '') : '',
    hasFlag: track.flag === true,
    time: num(stats.time),
    lines: num(stats.lines, num(track.lines)),
    loops: num(stats.loops),
    gaps: num(stats.gaps),
    pencil: num(track.pencil),
    pencilPassed: num(stats.pencilPassed),
  };
}

// Round toward the honest side: time down, shortfall up, so 59.96 s never reads "60.0 of 60".
const down1 = v => (Math.floor(v * 10) / 10).toFixed(1);
const up1 = v => (Math.ceil(v * 10 - 1e-9) / 10).toFixed(1);
const count = (v, one, many) => `${v} ${v === 1 ? one : many}`;
const ENDED = { crash: 'Crashed', stall: 'Stalled', offpage: 'Left the page', timeup: 'Ran out of time' };
const ENDED_AT = { flag: 'Flag at', stall: 'Stalled at', offpage: 'Off the page at' };

function longHaul(r) {
  const lineNote = r.lines >= 200 ? `; ${r.lines} lines, max 199` : '';
  if (r.reason === 'crash') {
    return `Crashed at ${down1(r.time)} s` + (r.time < 60 ? `, ${up1(60 - r.time)} s short` : ': crashes never count') + lineNote;
  }
  if (r.time < 60) return `${ENDED_AT[r.reason] || 'Ended at'} ${down1(r.time)} s, ${up1(60 - r.time)} s short` + lineNote;
  if (r.lines >= 200) return `${down1(r.time)} s, but ${r.lines} lines: cut ${r.lines - 199}`;
  return `${down1(r.time)} s on ${count(r.lines, 'line', 'lines')}`;
}

function loopAndLeap(r) {
  if (r.loops >= 1 && r.gaps >= 1) return `${count(r.loops, 'loop', 'loops')} and ${count(r.gaps, 'gap', 'gaps')} in one ride`;
  if (r.loops >= 1) return `${count(r.loops, 'loop', 'loops')}; still needs a gap`;
  if (r.gaps >= 1) return `${count(r.gaps, 'gap', 'gaps')}; still needs a loop`;
  return 'No loop and no gap yet';
}

function fiftyFlag(r) {
  const over = r.lines - 50;
  if (r.reason === 'flag') return over > 0 ? `Flag reached, but ${r.lines} lines: cut ${over}` : `Flag reached with ${count(r.lines, 'line', 'lines')}`;
  const lineNote = over > 0 ? `; ${r.lines} lines, max 50` : `; ${r.lines} of 50 lines`;
  if (!r.hasFlag) return 'No flag on this track' + lineNote;
  return `${ENDED[r.reason] || 'Ended'} before the flag` + lineNote;
}

function pencilGallery(r) {
  if (r.pencil >= 12 && r.pencilPassed >= 6) return `Passed ${r.pencilPassed} of ${count(r.pencil, 'pencil line', 'pencil lines')}`;
  const drawn = r.pencil >= 12 ? `${r.pencil} pencil lines` : `${r.pencil} of 12 pencil lines`;
  const passed = r.pencilPassed >= 6 ? `passed ${r.pencilPassed}` : `passed ${r.pencilPassed} of 6`;
  return `${drawn}, ${passed}`;
}

export function evaluate(summary) {
  const r = read(summary);
  const noRide = r.end === null;

  const longHaulPass = !noRide && r.lines < 200 && r.time >= 60
    && r.reason !== 'crash' && r.reason !== 'invalid';
  const loopPass = r.loops >= 1 && r.gaps >= 1;
  const flagPass = !noRide && r.reason === 'flag' && r.lines <= 50;
  const galleryPass = r.pencil >= 12 && r.pencilPassed >= 6;

  const none = noRide ? 'No finished ride yet' : r.reason === 'invalid' ? 'Track has errors, so no ride' : null;

  // Same order as CHALLENGES.
  return [
    { id: 'long-haul', pass: longHaulPass, detail: none || longHaul(r) },
    { id: 'loop-and-leap', pass: loopPass, detail: (!loopPass && none) || loopAndLeap(r) },
    { id: 'fifty-flag', pass: flagPass, detail: none || fiftyFlag(r) },
    { id: 'pencil-gallery', pass: galleryPass, detail: (!galleryPass && none) || pencilGallery(r) },
  ];
}
