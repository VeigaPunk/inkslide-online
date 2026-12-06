// Inkslide renderer (lane L2). See design/lanes.md "Render interface" and design/style.md.
// Plain ES module, no dependencies. Only createRenderer is exported.

const VIEW_W = 960;
const VIEW_H = 540;
const SHEET_W = 12000;
const SHEET_H = 6000;
const RULE_STEP = 32;
const MARGIN_X = 80;
const TAU = Math.PI * 2;
const CONTACT = 6.5; // physics radius 5 plus a little slack: tray points this close to ink are on the line
const MAX_FX = 640;
// Ride chrome over the stage: the HUD covers the top 60 px and the ride bar the bottom 60 px.
const BAND_TOP = 60;
const BAND_BOTTOM = VIEW_H - 60;

const C = {
  paper: '#f6f1e3',
  paperEdge: '#d8cdab',
  rule: 'rgba(185, 207, 233, 0.9)',
  margin: '#e58b86',
  ink: '#1d2340',
  trail: '#7f8794',
  speed: '#ff7a1a',
  speedDeep: 'rgba(150, 62, 0, 0.55)',
  pencil: '#7d838f',
  desk: '#3a2c25',
  deskLight: 'rgba(126, 96, 74, 0.20)',
  deskDark: 'rgba(22, 14, 10, 0.32)',
  copper: '#c9853c',
  copperFace: '#e8b36a',
  copperLight: 'rgba(255, 238, 205, 0.65)',
  cup: '#fffdf6',
  cupLine: '#8f98ab',
  cupBand: '#3d6fb4',
  cream: '#f7e6c2',
  red: '#d6453c',
  crashInk: '#b23a34',
  blue: '#2f5fbf',
  green: '#2f8f4e',
  white: '#fffaf0',
  dust: '#c9b98c',
  carbon: 'rgba(90, 74, 153, 0.55)',
};

// Pip in ink and copper; the ghost is a violet carbon copy of him.
const PIP_PAL = { body: C.ink, cream: C.cream, pupil: C.ink, face: C.copperFace, rim: C.copper, light: C.copperLight, whisker: 'rgba(29, 35, 64, 0.8)' };
const GHOST_PAL = { body: '#5a4a99', cream: '#d6cef0', pupil: '#5a4a99', face: '#b9addf', rim: '#5a4a99', light: 'rgba(255, 255, 255, 0.45)', whisker: '#5a4a99' };
const CONFETTI = [C.red, C.blue, C.speed, C.copper, C.green, C.margin, C.ink, C.cupBand];

// ---------------------------------------------------------------- small helpers

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function smoothstep01(t) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

function hash01(n) {
  let h = Math.imul(n | 0, 0x27d4eb2d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// Deterministic hash of a segment, in centi-units so float noise cannot shimmer static art.
function segHash(x1, y1, x2, y2, salt) {
  const a = Math.round(x1 * 100) | 0;
  const b = Math.round(y1 * 100) | 0;
  const c = Math.round(x2 * 100) | 0;
  const d = Math.round(y2 * 100) | 0;
  let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791) ^ Math.imul(d, 2971215073);
  h ^= Math.imul(salt | 0, 2654435761);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function roundRectPath(g, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rad, y);
  g.arcTo(x + w, y, x + w, y + h, rad);
  g.arcTo(x + w, y + h, x, y + h, rad);
  g.arcTo(x, y + h, x, y, rad);
  g.arcTo(x, y, x + w, y, rad);
  g.closePath();
}

// Screen-pixel stroke width expressed in the current (world) user units.
function strokeWorld(px, zoom, minPx) {
  return Math.max(minPx, px * zoom) / zoom;
}

// Squared distance from a point to a segment.
function segDist2(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - x1 - dx * t;
  const ey = py - y1 - dy * t;
  return ex * ex + ey * ey;
}

function buildTrailPath(trail, maxPoints) {
  if (!trail || trail.length < 4) return null;
  const n = trail.length;
  const pairs = Math.floor(n / 2);
  if (pairs < 2) return null;
  const x0 = +trail[0];
  const y0 = +trail[1];
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
  const stride = Math.max(1, Math.ceil(pairs / Math.max(2, maxPoints)));
  const path = new Path2D();
  path.moveTo(x0, y0);
  for (let i = stride; i < pairs; i += stride) {
    const x = +trail[i * 2];
    const y = +trail[i * 2 + 1];
    if (Number.isFinite(x) && Number.isFinite(y)) path.lineTo(x, y);
  }
  const lx = +trail[n - 2];
  const ly = +trail[n - 1];
  if (Number.isFinite(lx) && Number.isFinite(ly)) path.lineTo(lx, ly);
  return path;
}

// Edit-mode hint: a short dashed arrow from the start point along the launch velocity.
function paintStartArrow(g, start, zoom) {
  if (!start || start.length < 2) return;
  const x = +start[0];
  const y = +start[1];
  let vx = +start[2];
  let vy = +start[3];
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || (vx === 0 && vy === 0)) {
    vx = 2;
    vy = 0;
  }
  const d = Math.sqrt(vx * vx + vy * vy);
  if (!(d > 0.0001)) return;
  const ux = vx / d;
  const uy = vy / d;
  const from = 10 / zoom;
  const len = 32 / zoom;
  const x0 = x + ux * from;
  const y0 = y + uy * from;
  const x1 = x + ux * (from + len);
  const y1 = y + uy * (from + len);
  g.save();
  g.strokeStyle = 'rgba(29, 35, 64, 0.55)';
  g.lineWidth = 1.5 / zoom;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.setLineDash([5 / zoom, 4 / zoom]);
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
  g.setLineDash([]);
  const hs = 7 / zoom;
  const hw = 4 / zoom;
  const nx = -uy;
  const ny = ux;
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x1 - ux * hs + nx * hw, y1 - uy * hs + ny * hw);
  g.moveTo(x1, y1);
  g.lineTo(x1 - ux * hs - nx * hw, y1 - uy * hs - ny * hw);
  g.stroke();
  g.restore();
}

// Pencil: two jittered, slightly bowed sketch strokes. Deterministic from the segment's own coordinates.
function addPencil(path, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 0.0001)) return;
  const nx = -dy / len;
  const ny = dx / len;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  for (let pass = 0; pass < 2; pass++) {
    const j1 = (segHash(x1, y1, x2, y2, pass * 3 + 1 + 0) - 0.5) * 2.6;
    const j2 = (segHash(x1, y2, x2, y1, pass * 7 + 5) - 0.5) * 2.6;
    const jm = (segHash(y1, x2, x1, y2, pass * 11 + 9) - 0.5) * 3.4;
    path.moveTo(x1 + nx * j1, y1 + ny * j1);
    path.quadraticCurveTo(mx + nx * jm, my + ny * jm, x2 + nx * j2, y2 + ny * j2);
  }
}

// Chevrons every `spacing` world units from the segment start; callers widen the spacing by powers of
// two as the page zooms out, so surviving chevrons keep their places.
function addChevrons(path, x1, y1, x2, y2, spacing, size) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < Math.max(16, size * 2.6)) return 0;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  let count = 0;
  for (let d = spacing; d < len - size; d += spacing) {
    const px = x1 + ux * d;
    const py = y1 + uy * d;
    path.moveTo(px - ux * size + nx * size, py - uy * size + ny * size);
    path.lineTo(px + ux * size * 0.8, py + uy * size * 0.8);
    path.lineTo(px - ux * size - nx * size, py - uy * size - ny * size);
    count++;
  }
  return count;
}

// A small teacup with the saucer, drawn around a base point at the origin.
function drawCupGlyph(g, cw, ch, lineW, saucer) {
  if (saucer) {
    g.beginPath();
    g.ellipse(0, 0, cw * 0.74, cw * 0.21, 0, 0, TAU);
    g.fillStyle = C.cup;
    g.fill();
    g.strokeStyle = C.cupLine;
    g.lineWidth = lineW;
    g.stroke();
  }
  // Handle sits behind the body.
  g.beginPath();
  g.arc(cw * 0.5, -ch * 0.52, ch * 0.24, -1.15, 1.15);
  g.strokeStyle = C.cupLine;
  g.lineWidth = lineW;
  g.stroke();
  // Body.
  g.beginPath();
  g.moveTo(-cw / 2, -ch);
  g.quadraticCurveTo(-cw * 0.5, -ch * 0.18, -cw * 0.3, 0);
  g.lineTo(cw * 0.3, 0);
  g.quadraticCurveTo(cw * 0.5, -ch * 0.18, cw / 2, -ch);
  g.closePath();
  g.fillStyle = C.cup;
  g.fill();
  g.strokeStyle = C.cupLine;
  g.lineWidth = lineW;
  g.stroke();
  // Blue band.
  g.fillStyle = C.cupBand;
  g.fillRect(-cw * 0.44, -ch * 0.64, cw * 0.88, ch * 0.2);
  // Rim + tea.
  g.beginPath();
  g.ellipse(0, -ch, cw / 2, cw * 0.12, 0, 0, TAU);
  g.fillStyle = C.cup;
  g.fill();
  g.strokeStyle = C.cupLine;
  g.lineWidth = lineW * 0.8;
  g.stroke();
  g.beginPath();
  g.ellipse(0, -ch, cw * 0.4, cw * 0.085, 0, 0, TAU);
  g.fillStyle = '#a9763f';
  g.fill();
}

function paintStart(g, x, y, zoom, alpha) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const u = Math.max(20, 13 / zoom); // world size; never below ~13 screen px
  const screenPx = 1.2 / zoom;
  g.save();
  g.globalAlpha *= alpha;
  g.strokeStyle = C.ink;
  g.lineWidth = Math.max(screenPx, 0.3);
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x, y - u * 0.28);
  g.stroke();
  g.fillStyle = C.blue;
  g.beginPath();
  g.arc(x, y, Math.max(1 / zoom, 1.2), 0, TAU);
  g.fill();
  g.translate(x, y - u * 0.66);
  g.rotate(-0.08);
  const tw = u;
  const th = u * 0.72;
  roundRectPath(g, -tw / 2, -th / 2, tw, th, Math.min(4, u * 0.18));
  g.fillStyle = C.blue;
  g.fill();
  g.strokeStyle = C.ink;
  g.lineWidth = Math.max(screenPx, 0.25);
  g.stroke();
  if (u * zoom > 9) {
    g.fillStyle = C.white;
    g.font = '700 ' + (u * 0.48).toFixed(2) + 'px "Trebuchet MS", Verdana, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('S', 0, u * 0.015);
  }
  g.restore();
}

// Flag size in world units: never below ~16 screen px, so the goal stays findable when zoomed out.
function flagUnit(zoom) {
  return Math.max(20, 16 / zoom);
}

// `excite` (0..1) makes the pennant snap and flutter right after Pip reaches it.
function paintFlag(g, x, y, zoom, time, alpha, excite) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const ex = excite > 0 ? excite : 0;
  const u = flagUnit(zoom);
  const poleH = u * 2.2;
  const lineW = Math.max(1.35 / zoom, 0.3);
  g.save();
  g.globalAlpha *= alpha;
  g.strokeStyle = C.pencil;
  g.lineWidth = lineW;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x, y - poleH);
  g.stroke();
  g.fillStyle = C.pencil;
  g.beginPath();
  g.arc(x, y, Math.max(1 / zoom, 1.3), 0, TAU);
  g.fill();
  g.fillStyle = C.copper;
  g.beginPath();
  g.arc(x, y - poleH, Math.max(1 / zoom, 1.5), 0, TAU);
  g.fill();

  const fw = u * 1.25 * (1 + ex * 0.12);
  const fh = u * 0.8;
  const wave = Math.sin(time * (2.3 + ex * 11)) * u * (0.06 + ex * 0.13);
  const flagPath = new Path2D();
  flagPath.moveTo(x, y - poleH);
  flagPath.quadraticCurveTo(x + fw * 0.55, y - poleH + fh * 0.06 + wave, x + fw, y - poleH + fh * 0.3 + wave * 1.3);
  flagPath.quadraticCurveTo(x + fw * 0.55, y - poleH + fh * 0.32, x + fw * 0.92, y - poleH + fh * 0.58 + wave * 0.5);
  flagPath.quadraticCurveTo(x + fw * 0.45, y - poleH + fh * 0.52, x, y - poleH + fh * 0.44);
  flagPath.closePath();
  g.fillStyle = C.red;
  g.fill(flagPath);
  g.save();
  g.clip(flagPath);
  g.fillStyle = C.white;
  g.fillRect(x - 1, y - poleH + fh * 0.26, fw + 2, fh * 0.15);
  g.restore();
  g.strokeStyle = C.ink;
  g.lineWidth = lineW;
  g.stroke(flagPath);
  g.restore();
}

// ---------------------------------------------------------------- Pip
// Rest pose (lanes.md): tray tail (-12, 0), nose (12, 0), seat (0, -10), head (0, -30). All the
// shapes below are in those units and scaled by k = tray length / 24, so the drawing stays pinned to
// the four physics points: the tray spans tail-nose, the hips sit on the seat, the skull on the head.

// Side-view tea tray in its own frame: x along tail->nose, y down, tray line at y = 0. Its foot
// reaches 3 units down, where the line's edge sits under the physics contact radius.
function drawTray(c, L, k, pal, zoom) {
  const L2 = L / 2;
  const top = -2.3 * k;
  const bot = 3.1 * k;
  const inset = 3.2 * k;
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(-L2, top);
  c.lineTo(L2, top);
  c.lineTo(L2 - inset, bot);
  c.lineTo(-L2 + inset, bot);
  c.closePath();
  c.fillStyle = pal.face;
  c.fill();
  c.strokeStyle = pal.rim;
  c.lineWidth = Math.max(1.3 * k, 1.1 / zoom);
  c.stroke();
  c.strokeStyle = pal.light;
  c.lineWidth = Math.max(0.9 * k, 0.8 / zoom);
  c.beginPath();
  c.moveTo(-L2 + inset + 0.6 * k, 0.5 * k);
  c.lineTo(L2 - inset - 0.6 * k, 0.5 * k);
  c.stroke();
  const lip = Math.max(1.25 * k, 0.9 / zoom);
  c.fillStyle = pal.rim;
  c.beginPath();
  c.arc(-L2, top, lip, 0, TAU);
  c.moveTo(L2 + lip, top);
  c.arc(L2, top, lip, 0, TAU);
  c.fill();
}

// Thick, tapered otter tail lying along the tray from the hips (sx, sy) and flicking up past its back
// end B. Same frame as drawTray.
function drawTail(c, sx, sy, B, k, pal) {
  const F = -2.3 * k;
  c.fillStyle = pal.body;
  c.beginPath();
  c.moveTo(sx + 1.5 * k, sy + 1.5 * k);
  c.quadraticCurveTo(sx - 8 * k, sy - 0.5 * k, B - 1.5 * k, F - 4.4 * k);
  c.quadraticCurveTo(B - 7 * k, F - 3.6 * k, B - 11.5 * k, F - 5.6 * k);
  c.quadraticCurveTo(B - 12.8 * k, F - 3.2 * k, B - 9.5 * k, F - 1.4 * k);
  c.quadraticCurveTo(B - 3 * k, F + 0.6 * k, sx + 2 * k, F);
  c.closePath();
  c.fill();
}

// Sleek sitting otter, hips at the origin, looking along +x, head centre at (0, -H). `px` is one
// screen pixel in these units.
function drawOtter(c, H, pal, px, crashed, ghost) {
  const hy = -H;
  c.fillStyle = pal.body;
  c.beginPath();
  c.moveTo(-7.5, 7.6);
  c.bezierCurveTo(-11.2, 4, -9.8, hy + 11, -5.8, hy + 3.4);
  c.lineTo(4.6, hy + 3.8);
  c.bezierCurveTo(8.8, hy + 9, 9.4, 1, 6.6, 7.6);
  c.closePath();
  c.fill();
  // Hind foot on the tray.
  c.beginPath();
  c.ellipse(5, 7.1, 3.3, 1.6, 0, 0, TAU);
  c.fill();
  // Broad flat head and small round ear.
  c.beginPath();
  c.ellipse(1.4, hy - 0.4, 8.6, 5.5, 0.05, 0, TAU);
  c.fill();
  c.beginPath();
  c.arc(-4, hy - 4.4, 2.1, 0, TAU);
  c.fill();
  // Pale muzzle running down into the throat bib.
  c.fillStyle = pal.cream;
  c.beginPath();
  c.ellipse(6.3, hy + 1.3, 4.6, 3.2, 0.08, 0, TAU);
  c.fill();
  c.beginPath();
  c.moveTo(2.4, hy + 2.6);
  c.bezierCurveTo(6.6, hy + 3.4, 8.6, hy + 7.6, 8.2, hy + 12);
  c.bezierCurveTo(6, hy + 13.4, 3.2, hy + 9.6, 2.4, hy + 2.6);
  c.fill();
  // Forepaws tucked against the chest, edged in cream so they read on the dark body.
  c.fillStyle = pal.body;
  c.strokeStyle = pal.cream;
  c.lineWidth = Math.max(0.5, 0.8 * px);
  c.beginPath();
  c.ellipse(6.4, hy + 11.6, 2.3, 1.6, 0.5, 0, TAU);
  c.fill();
  c.stroke();
  if (px < 0.5) {
    c.fillStyle = pal.cream;
    c.beginPath();
    c.arc(-3.8, hy - 4.5, 0.9, 0, TAU);
    c.fill();
  }
  c.fillStyle = pal.body;
  c.beginPath();
  c.ellipse(9.8, hy - 0.4, 2.1, 1.5, 0.25, 0, TAU);
  c.fill();
  // Eye; crossed out after a crash.
  if (crashed) {
    c.strokeStyle = pal.cream;
    c.lineWidth = Math.max(0.8, px);
    c.beginPath();
    c.moveTo(2.3, hy - 3.6);
    c.lineTo(5, hy - 1);
    c.moveTo(5, hy - 3.6);
    c.lineTo(2.3, hy - 1);
    c.stroke();
  } else {
    c.fillStyle = pal.cream;
    c.beginPath();
    c.arc(3.6, hy - 2.3, Math.max(1.5, 1.1 * px), 0, TAU);
    c.fill();
    c.fillStyle = pal.pupil;
    c.beginPath();
    c.arc(4.05, hy - 2.2, Math.max(0.85, 0.6 * px), 0, TAU);
    c.fill();
  }
  // Whiskers once Pip is big enough to have them.
  if (!ghost && px < 0.95) {
    c.strokeStyle = pal.whisker;
    c.lineWidth = Math.max(0.45, 0.9 * px);
    c.beginPath();
    c.moveTo(8.6, hy + 1.6);
    c.lineTo(14.6, hy + 0.1);
    c.moveTo(8.7, hy + 2.4);
    c.lineTo(14.9, hy + 2.9);
    c.moveTo(8.2, hy + 3.1);
    c.lineTo(13.6, hy + 5.3);
    c.stroke();
  }
}

// o: { zoom, unit, ghost, crashed, time, squash, cup, cupAngle, cupLift, steam }; unit = coordinate
// units per Pip unit (1 on the page), the size a crashed Pip keeps while his points fly apart.
function drawRider(c, pts, o) {
  if (!pts || pts.length < 4) return;
  const p0 = pts[0];
  const p1 = pts[1];
  const p2 = pts[2];
  const p3 = pts[3];
  if (!p0 || !p1 || !p2 || !p3) return;
  const ax = +p0[0];
  const ay = +p0[1];
  const bx = +p1[0];
  const by = +p1[1];
  const sx = +p2[0];
  const sy = +p2[1];
  const hx = +p3[0];
  const hy = +p3[1];
  if (!Number.isFinite(ax + ay + bx + by + sx + sy + hx + hy)) return;
  const zoom = clamp(+o.zoom || 1, 0.002, 30);
  const pal = o.ghost ? GHOST_PAL : PIP_PAL;
  const crashed = !!o.crashed;

  let fx = bx - ax;
  let fy = by - ay;
  const raw = Math.sqrt(fx * fx + fy * fy);
  const unit = +o.unit || 1;
  let L = 24 * unit;
  if (raw > 0.001) {
    fx /= raw;
    fy /= raw;
    if (!crashed) L = clamp(raw, 10 * unit, 64 * unit);
  } else {
    fx = 1;
    fy = 0;
  }
  const k = L / 24;
  const tcx = (ax + bx) / 2;
  const tcy = (ay + by) / 2;
  const upX = fy;
  const upY = -fx;

  c.save();
  // Far away: a copper dash and an ink blot (the locator badge does the rest).
  if (L * zoom < 5) {
    c.strokeStyle = pal.rim;
    c.lineWidth = Math.max(L * 0.22, 1.2 / zoom);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(ax, ay);
    c.lineTo(bx, by);
    c.stroke();
    c.fillStyle = pal.body;
    c.beginPath();
    c.arc((sx + hx) / 2, (sy + hy) / 2, Math.max(L * 0.4, 1.2 / zoom), 0, TAU);
    c.fill();
    c.restore();
    return;
  }

  let ux = hx - sx;
  let uy = hy - sy;
  let spine = Math.sqrt(ux * ux + uy * uy);
  if (spine > 0.001) {
    ux /= spine;
    uy /= spine;
  } else {
    ux = upX;
    uy = upY;
  }
  spine = crashed ? 20 * k : clamp(spine, 12 * k, 30 * k);
  const rx = -uy;
  const ry = ux;
  const mir = rx * fx + ry * fy < -0.2 ? -1 : 1;

  c.save();
  c.translate(tcx, tcy);
  c.rotate(Math.atan2(fy, fx));
  drawTray(c, L, k, pal, zoom);
  if (!crashed) {
    const lx = (sx - tcx) * fx + (sy - tcy) * fy;
    const ly = -((sx - tcx) * upX + (sy - tcy) * upY);
    c.scale(mir, 1);
    drawTail(c, lx * mir, ly, -L / 2, k, pal);
  }
  c.restore();

  c.save();
  c.translate(sx, sy);
  c.rotate(Math.atan2(ry, rx));
  c.scale(mir * k, k);
  if (crashed) {
    c.translate(0, 10);
    drawTail(c, 0, -10, -12, 1, pal);
    c.translate(0, -10);
  }
  const q = clamp(+o.squash || 0, -0.35, 0.5);
  if (q) {
    c.translate(0, 7.6);
    c.scale(1 + q * 0.35, 1 - q * 0.45);
    c.translate(0, -7.6);
  }
  drawOtter(c, spine / k, pal, 1 / (zoom * k), crashed, !!o.ghost);
  if (crashed && !o.ghost) {
    c.fillStyle = pal.body;
    for (let i = 0; i < 7; i++) {
      const a = i * 2.399963 + 0.4;
      const d = 13 + hash01(i * 97 + 41) * 11;
      c.beginPath();
      c.arc(Math.cos(a) * d, Math.sin(a) * d - 6, 0.7 + hash01(i * 31 + 7) * 1.5, 0, TAU);
      c.fill();
    }
  }
  c.restore();

  // Teacup on the nose end of the tray; it wobbles and hops on landings.
  if (o.cup && !crashed && !o.ghost) {
    const cupW = 6.6 * k;
    const cupH = 8.4 * k;
    c.save();
    c.translate(tcx, tcy);
    c.rotate(Math.atan2(fy, fx));
    c.scale(mir, 1);
    c.translate(L * 0.34, -2.3 * k + (+o.cupLift || 0) * k);
    c.rotate(+o.cupAngle || 0);
    drawCupGlyph(c, cupW, cupH, Math.max(0.7 * k, 0.8 / zoom), true);
    if (o.steam && zoom >= 0.6 && upY < -0.55) {
      const time = +o.time || 0;
      c.strokeStyle = 'rgba(29, 35, 64, 0.2)';
      c.lineWidth = 0.9 / zoom;
      c.lineCap = 'round';
      for (let j = 0; j < 2; j++) {
        const ox = (j === 0 ? -1 : 1) * cupW * 0.18;
        const phase = time * 1.8 + j * 1.7;
        c.beginPath();
        c.moveTo(ox, -cupH - 1.5 * k);
        c.bezierCurveTo(
          ox + Math.sin(phase) * 2.4 * k, -cupH - 5 * k,
          ox - 2.2 * k, -cupH - 8 * k,
          ox + Math.sin(phase * 0.7) * 1.8 * k, -cupH - 12 * k
        );
        c.stroke();
      }
    }
    c.restore();
  }
  c.restore();
}

// ---------------------------------------------------------------- renderer

export function createRenderer(g) {
  const effects = [];
  const pool = [];
  const ghostCache = new WeakMap();
  let vignette = null;
  let titleArt = null;
  let ghostLayer = null;
  let ghostCtx = null;
  let fxTime = 0;
  // prefers-reduced-motion: no slams, spins, streaks, squash or hops; informative marks stay.
  const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let calm = !!(motionQuery && motionQuery.matches);
  if (motionQuery && motionQuery.addEventListener) motionQuery.addEventListener('change', (e) => { calm = e.matches; });
  // What the renderer infers from successive frames: velocity, contact, flag, restarts.
  const mo = {
    live: false, has: false, t: 0, x: 0, y: 0, vx: 0, vy: 0, speed: 0,
    ax: 0, ay: 0, bx: 0, by: 0, hx: 0, hy: 0, upX: 0, upY: -1,
    ground: false, groundType: 0, onSpeedT: -9, zoom: 1, mode: '', trailN: 0,
    flagX: NaN, flagY: NaN, flagHitT: -9, lineAcc: 0, dustAcc: 0, sparkAcc: 0, boostT: -9,
  };
  const cup = { angle: 0, spin: 0, lift: 0, liftV: 0 };
  const squash = { q: 0, v: 0 };
  const riderOpts = { zoom: 1, unit: 1, ghost: false, crashed: false, time: 0, squash: 0, cup: true, cupAngle: 0, cupLift: 0, steam: true };
  const ghostOpts = { zoom: 1, unit: 1, ghost: true, crashed: false, time: 0, squash: 0, cup: false, cupAngle: 0, cupLift: 0, steam: false };
  const miniOpts = { zoom: 1, unit: 1, ghost: false, crashed: false, time: 0, squash: 0, cup: true, cupAngle: 0, cupLift: 0, steam: false };
  const locPts = [[0, 0], [0, 0], [0, 0], [0, 0]];

  // ---------- camera / viewport ----------

  function normaliseCam(cam) {
    if (!cam) return { x: 480, y: 270, zoom: 1 };
    let z = +cam.zoom;
    if (!Number.isFinite(z) || z <= 0) z = 1;
    const x = Number.isFinite(+cam.x) ? +cam.x : 480;
    const y = Number.isFinite(+cam.y) ? +cam.y : 270;
    return { x, y, zoom: clamp(z, 0.004, 24) };
  }

  function camToScreenX(cam, x) {
    return (x - cam.x) * cam.zoom + VIEW_W / 2;
  }

  function camToScreenY(cam, y) {
    return (y - cam.y) * cam.zoom + VIEW_H / 2;
  }

  function viewWindow(cam) {
    const hw = VIEW_W / 2 / cam.zoom;
    const hh = VIEW_H / 2 / cam.zoom;
    return { x0: cam.x - hw, x1: cam.x + hw, y0: cam.y - hh, y1: cam.y + hh };
  }

  function applyCamera(cam) {
    g.translate(VIEW_W / 2 - cam.x * cam.zoom, VIEW_H / 2 - cam.y * cam.zoom);
    g.scale(cam.zoom, cam.zoom);
  }

  // ---------- paper / desk ----------

  function drawDeskGrain(view, zoom) {
    if (zoom < 0.028) return;
    const cell = 512;
    const gx0 = Math.floor(view.x0 / cell) - 1;
    const gx1 = Math.ceil(view.x1 / cell) + 1;
    const gy0 = Math.floor(view.y0 / cell) - 1;
    const gy1 = Math.ceil(view.y1 / cell) + 1;
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 900) return;
    const light = new Path2D();
    const dark = new Path2D();
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        // Grain wholly under the sheet is painted over by the paper.
        if (gx * cell >= 40 && (gx + 2.4) * cell <= SHEET_W && (gy - 0.5) * cell >= 0 && (gy + 1.5) * cell <= SHEET_H) continue;
        for (let k = 0; k < 2; k++) {
          const seed = gx * 7349 + gy * 911 + k * 131;
          const r1 = hash01(seed);
          const r2 = hash01(seed + 17);
          const ax = gx * cell + r1 * cell * 0.9 - 30;
          const ay = gy * cell + r2 * cell;
          const ex = ax + cell * (0.7 + r2 * 0.7);
          const ey = ay + (r1 - 0.5) * cell * 0.5;
          const cx = (ax + ex) / 2 + (r2 - 0.5) * cell * 0.35;
          const cy = (ay + ey) / 2 + (r1 - 0.5) * cell * 0.4;
          const path = r1 < 0.55 ? light : dark;
          path.moveTo(ax, ay);
          path.quadraticCurveTo(cx, cy, ex, ey);
        }
      }
    }
    g.strokeStyle = C.deskLight;
    g.lineWidth = 1.6 / zoom;
    g.stroke(light);
    g.strokeStyle = C.deskDark;
    g.stroke(dark);
  }

  function drawSheet(cam, view) {
    const z = cam.zoom;
    const x = camToScreenX(cam, 0);
    const y = camToScreenY(cam, 0);
    const w = SHEET_W * z;
    const h = SHEET_H * z;
    // Zoomed in, the paper covers the whole view: its drop shadow and edge would be painted only to be hidden.
    const covers = x <= 0 && y <= 0 && x + w >= VIEW_W && y + h >= VIEW_H;
    if (!covers) {
      g.fillStyle = 'rgba(18, 12, 8, 0.42)';
      g.fillRect(x + 4, y + 5, w, h);
    }
    g.fillStyle = C.paper;
    g.fillRect(x, y, w, h);
    if (x > VIEW_W || y > VIEW_H || x + w < 0 || y + h < 0) return;

    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();

    const wx0 = Math.max(0, view.x0);
    const wx1 = Math.min(SHEET_W, view.x1);
    const wy0 = Math.max(0, view.y0);
    const wy1 = Math.min(SHEET_H, view.y1);
    const lx = Math.max(0, x);
    const rx = Math.min(VIEW_W, x + w);
    if (wx1 > wx0 && wy1 > wy0 && rx > lx) {
      // Blue rules every 32 world units. Below ~0.35 zoom the fine grid aliases into
      // moire, so it fades out by 0.15 and every 8th rule (256 units) stays faint.
      const fine = smoothstep01((z - 0.15) / 0.2);
      const coarseExtra = 0.32 * (1 - fine);
      const finePath = new Path2D();
      const coarsePath = new Path2D();
      const coarseOnly = fine <= 0.01;
      let idx = Math.max(1, Math.ceil(wy0 / RULE_STEP));
      if (coarseOnly) idx = Math.ceil(idx / 8) * 8;
      for (; idx * RULE_STEP <= wy1; idx += coarseOnly ? 8 : 1) {
        const sy = Math.round(camToScreenY(cam, idx * RULE_STEP)) + 0.5;
        if (sy < 0 || sy > VIEW_H) continue;
        if (!coarseOnly) {
          finePath.moveTo(lx, sy);
          finePath.lineTo(rx, sy);
        }
        if (idx % 8 === 0) {
          coarsePath.moveTo(lx, sy);
          coarsePath.lineTo(rx, sy);
        }
      }
      g.strokeStyle = C.rule;
      g.lineWidth = 1;
      if (fine > 0.01) {
        g.globalAlpha = fine;
        g.stroke(finePath);
      }
      if (coarseExtra > 0.01) {
        g.globalAlpha = coarseExtra;
        g.stroke(coarsePath);
      }
      g.globalAlpha = 1;

      // Red margin at x = 80, scrolling and zooming with the page.
      const mx = Math.round(camToScreenX(cam, MARGIN_X)) + 0.5;
      if (mx >= lx - 1 && mx <= rx + 1) {
        const top = Math.max(0, Math.round(y));
        const bottom = Math.min(VIEW_H, Math.round(y + h));
        if (bottom > top) {
          g.strokeStyle = C.margin;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(mx, top);
          g.lineTo(mx, bottom);
          g.stroke();
        }
      }
    }
    g.restore();

    if (covers) return;
    g.strokeStyle = C.paperEdge;
    g.lineWidth = 1;
    g.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
  }

  function drawVignette() {
    if (!vignette) {
      const grd = g.createRadialGradient(VIEW_W / 2, VIEW_H * 0.46, 230, VIEW_W / 2, VIEW_H / 2, 720);
      grd.addColorStop(0, 'rgba(20, 12, 8, 0)');
      grd.addColorStop(1, 'rgba(20, 12, 8, 0.22)');
      vignette = grd;
    }
    g.fillStyle = vignette;
    g.fillRect(0, 0, VIEW_W, VIEW_H);
  }

  // ---------- track / trails / markers ----------

  function drawTrack(track, view, zoom) {
    const segs = track && track.segs;
    if (!segs || !segs.length) return;
    const inkPath = new Path2D();
    const speedPath = new Path2D();
    const pencilPath = new Path2D();
    const chevPath = new Path2D();
    let inkCount = 0;
    let speedCount = 0;
    let pencilCount = 0;
    let chevCount = 0;
    // Consecutive segments that share an endpoint (freehand strokes) become one polyline with round joins.
    let ix = NaN;
    let iy = NaN;
    let sx = NaN;
    let sy = NaN;
    let spacing = 26;
    while (spacing * zoom < 18) spacing *= 2;
    const chevSize = Math.min(spacing * 0.28, Math.max(5.5, 4.2 / zoom));
    const chevrons = zoom >= 0.12;
    const pad = 4 + 3 / zoom;
    const vx0 = view.x0 - pad;
    const vx1 = view.x1 + pad;
    const vy0 = view.y0 - pad;
    const vy1 = view.y1 + pad;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s) continue;
      const x1 = s[0];
      const y1 = s[1];
      const x2 = s[2];
      const y2 = s[3];
      if (x1 < x2 ? x2 < vx0 || x1 > vx1 : x1 < vx0 || x2 > vx1) continue;
      if (y1 < y2 ? y2 < vy0 || y1 > vy1 : y1 < vy0 || y2 > vy1) continue;
      if (!Number.isFinite(x1 + y1 + x2 + y2)) continue;
      const type = s[4];
      if (type === 2) {
        addPencil(pencilPath, x1, y1, x2, y2);
        pencilCount++;
      } else if (type === 1) {
        if (x1 !== sx || y1 !== sy) speedPath.moveTo(x1, y1);
        speedPath.lineTo(x2, y2);
        sx = x2;
        sy = y2;
        speedCount++;
        if (chevrons) chevCount += addChevrons(chevPath, x1, y1, x2, y2, spacing, chevSize);
      } else {
        if (x1 !== ix || y1 !== iy) inkPath.moveTo(x1, y1);
        inkPath.lineTo(x2, y2);
        ix = x2;
        iy = y2;
        inkCount++;
      }
    }

    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';

    if (pencilCount) {
      g.strokeStyle = C.pencil;
      g.lineWidth = strokeWorld(1.15, zoom, 0.9);
      g.stroke(pencilPath);
    }
    if (inkCount) {
      g.strokeStyle = C.ink;
      g.lineWidth = strokeWorld(3, zoom, 1.5);
      g.stroke(inkPath);
      if (zoom >= 0.45) {
        g.save();
        g.translate(0, -0.8 / zoom);
        g.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        g.lineWidth = 0.8 / zoom;
        g.stroke(inkPath);
        g.restore();
      }
    }
    if (speedCount) {
      // Highlighter bleeds a little into the paper: a soft warm band under the stroke (flat, no glow pass).
      if (zoom >= 0.25) {
        g.strokeStyle = 'rgba(255, 122, 26, 0.17)';
        g.lineWidth = strokeWorld(8.5, zoom, 3);
        g.stroke(speedPath);
      }
      g.strokeStyle = C.speed;
      g.lineWidth = strokeWorld(3, zoom, 1.5);
      g.stroke(speedPath);
      if (chevCount) {
        g.strokeStyle = C.speedDeep;
        g.lineWidth = strokeWorld(1.5, zoom, 0.9);
        g.stroke(chevPath);
      }
    }
    g.restore();
  }

  function ghostTrailPath(trail) {
    const hit = ghostCache.get(trail);
    if (hit && hit.n === trail.length) return hit.path;
    const path = buildTrailPath(trail, 1800);
    ghostCache.set(trail, { n: trail.length, path });
    return path;
  }

  function drawGhostTrail(trail, zoom) {
    const path = ghostTrailPath(trail);
    if (!path) return;
    g.save();
    g.setLineDash([7 / zoom, 6 / zoom]);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = C.carbon;
    g.lineWidth = strokeWorld(1.7, zoom, 1.2);
    g.stroke(path);
    g.restore();
  }

  function drawTrail(trail, zoom) {
    if (!trail || trail.length < 4) return;
    const pairs = Math.floor(trail.length / 2);
    if (pairs < 2) return;
    const total = pairs - 1;
    const bands = 10;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = C.trail;
    g.lineWidth = 1.5 / zoom;
    g.setLineDash([2 / zoom, 3 / zoom]);
    for (let b = 0; b < bands; b++) {
      const u0 = b / bands;
      const u1 = (b + 1) / bands;
      const uMid = (u0 + u1) / 2;
      // Newest 40% holds a low alpha; the oldest 60% fades to nothing.
      const alpha = uMid >= 0.6 ? 0.46 : 0.46 * (uMid / 0.6);
      if (alpha < 0.015) continue;
      const i0 = Math.floor(u0 * total);
      const i1 = Math.min(total, Math.ceil(u1 * total));
      const sx = +trail[i0 * 2];
      const sy = +trail[i0 * 2 + 1];
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
      const path = new Path2D();
      path.moveTo(sx, sy);
      let drew = false;
      for (let i = i0 + 1; i <= i1; i++) {
        const x = +trail[i * 2];
        const y = +trail[i * 2 + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        path.lineTo(x, y);
        drew = true;
      }
      if (!drew) continue;
      g.globalAlpha = alpha;
      g.stroke(path);
    }
    g.globalAlpha = 1;
    g.restore();
  }

  // The previous ride's Pip as one flat violet carbon copy: drawn opaque on a small layer, then laid
  // down translucent, so overlapping parts never stack into darker seams.
  function drawGhostRider(pts, cam, sc, time) {
    const z = cam.zoom;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      if (!p) return;
      const x = camToScreenX(cam, +p[0]);
      const y = camToScreenY(cam, +p[1]);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (!Number.isFinite(x0 + x1 + y0 + y1)) return;
    const pad = Math.max(8, 40 * z) + 4;
    x0 = Math.max(-2, Math.floor(x0 - pad));
    y0 = Math.max(-2, Math.floor(y0 - pad));
    x1 = Math.min(VIEW_W + 2, Math.ceil(x1 + pad));
    y1 = Math.min(VIEW_H + 2, Math.ceil(y1 + pad));
    if (x1 <= x0 || y1 <= y0) return;
    const w = Math.ceil((x1 - x0) * sc);
    const h = Math.ceil((y1 - y0) * sc);
    ghostOpts.zoom = z;
    ghostOpts.time = time;
    if (!ghostLayer) {
      ghostLayer = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
      ghostCtx = ghostLayer.getContext('2d');
    }
    if (ghostLayer.width < w || ghostLayer.height < h) {
      ghostLayer.width = Math.max(ghostLayer.width, w);
      ghostLayer.height = Math.max(ghostLayer.height, h);
    }
    ghostCtx.setTransform(1, 0, 0, 1, 0, 0);
    ghostCtx.clearRect(0, 0, w, h);
    ghostCtx.setTransform(sc * z, 0, 0, sc * z, (VIEW_W / 2 - cam.x * z - x0) * sc, (VIEW_H / 2 - cam.y * z - y0) * sc);
    drawRider(ghostCtx, pts, ghostOpts);
    g.save();
    g.globalAlpha = 0.52;
    g.drawImage(ghostLayer, 0, 0, w, h, x0, y0, w / sc, h / sc);
    g.restore();
  }

  // Zoomed out, Pip is a speck: a paper-cut badge with a little Pip in it points at him.
  function drawLocator(rider, cam) {
    const a = 1 - smoothstep01((cam.zoom - 0.3) / 0.24);
    if (a <= 0.01) return;
    const pts = rider.pts;
    if (!pts || pts.length < 4 || !pts[0] || !pts[1] || !pts[3]) return;
    const tcx = (+pts[0][0] + +pts[1][0]) / 2;
    const tcy = (+pts[0][1] + +pts[1][1]) / 2;
    const cxw = (tcx + +pts[3][0]) / 2;
    const cyw = (tcy + +pts[3][1]) / 2;
    if (!Number.isFinite(cxw + cyw)) return;
    const mx = camToScreenX(cam, cxw);
    const my = camToScreenY(cam, cyw);
    const R = 15;
    const bx = clamp(mx - 24, R + 4, VIEW_W - R - 4);
    const by = clamp(my - 32, R + 4, VIEW_H - R - 4);
    let dx = mx - bx;
    let dy = my - by;
    const d = Math.sqrt(dx * dx + dy * dy);
    g.save();
    g.globalAlpha = a;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.fillStyle = 'rgba(29, 35, 64, 0.33)';
    g.beginPath();
    g.arc(bx + 2.5, by + 3, R, 0, TAU);
    g.fill();
    if (d > R + 4) {
      dx /= d;
      dy /= d;
      const reach = d - Math.max(3, 16 * cam.zoom);
      g.beginPath();
      g.moveTo(bx - dy * 6, by + dx * 6);
      g.lineTo(bx + dx * Math.max(R + 3, reach), by + dy * Math.max(R + 3, reach));
      g.lineTo(bx + dy * 6, by - dx * 6);
      g.closePath();
      g.fillStyle = C.white;
      g.fill();
      g.strokeStyle = C.ink;
      g.lineWidth = 2;
      g.stroke();
    }
    g.beginPath();
    g.arc(bx, by, R, 0, TAU);
    g.fillStyle = C.white;
    g.fill();
    g.strokeStyle = C.ink;
    g.lineWidth = 2;
    g.stroke();
    g.beginPath();
    g.arc(bx, by, R - 1.5, 0, TAU);
    g.clip();
    const f = 0.62;
    for (let i = 0; i < 4; i++) {
      locPts[i][0] = bx + 1.5 + (+pts[i][0] - cxw) * f;
      locPts[i][1] = by + 2 + (+pts[i][1] - cyw) * f;
    }
    miniOpts.unit = f;
    miniOpts.crashed = !!rider.crashed;
    miniOpts.cupAngle = cup.angle;
    drawRider(g, locPts, miniOpts);
    g.restore();
  }

  // The goal off screen during a ride: a paper-cut badge with a little flag at the stage edge, its point
  // aimed at the real flag, so a long follow-cam ride never loses the destination. Not in a clean capture.
  function drawFlagBearing(scene, cam) {
    const f = scene.track && scene.track.flag;
    if (scene.mode !== 'ride' || !f || scene.clean) return;
    const u = flagUnit(cam.zoom);
    const fx = camToScreenX(cam, +f[0] + u * 0.5);
    const fy = camToScreenY(cam, +f[1] - u * 1.6);
    if (!Number.isFinite(fx + fy)) return;
    // Inset box the badge travels on: clear of the HUD, the ride bar and the track title card.
    const R = 15;
    const x0 = R + 26;
    const x1 = VIEW_W - R - 26;
    const y0 = BAND_TOP + R + 22;
    const y1 = BAND_BOTTOM - R - 56;
    const out = Math.max(-fx, fx - VIEW_W, BAND_TOP - fy, fy - BAND_BOTTOM);
    const a = clamp(out / 50, 0, 1);
    if (a <= 0.01) return;
    const cx = VIEW_W / 2;
    const cy = VIEW_H / 2;
    let dx = fx - cx;
    let dy = fy - cy;
    let t = Infinity;
    if (dx) t = Math.min(t, ((dx > 0 ? x1 : x0) - cx) / dx);
    if (dy) t = Math.min(t, ((dy > 0 ? y1 : y0) - cy) / dy);
    if (!Number.isFinite(t)) return;
    const bx = cx + dx * t;
    const by = cy + dy * t;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    dx /= d;
    dy /= d;
    g.save();
    g.globalAlpha = a;
    g.lineJoin = 'round';
    g.fillStyle = 'rgba(29, 35, 64, 0.33)';
    g.beginPath();
    g.arc(bx + 2.5, by + 3, R, 0, TAU);
    g.fill();
    // the point, toward the flag
    g.beginPath();
    g.moveTo(bx - dy * 7, by + dx * 7);
    g.lineTo(bx + dx * (R + 9), by + dy * (R + 9));
    g.lineTo(bx + dy * 7, by - dx * 7);
    g.closePath();
    g.fillStyle = C.red;
    g.fill();
    g.strokeStyle = C.ink;
    g.lineWidth = 2;
    g.stroke();
    g.beginPath();
    g.arc(bx, by, R, 0, TAU);
    g.fillStyle = C.white;
    g.fill();
    g.stroke();
    g.translate(bx - 4, by + 10.5);
    g.scale(0.5, 0.5);
    paintFlag(g, 0, 0, 1, 0, 1, 0);
    g.restore();
  }

  // ---------- grounding: contact shadows under Pip and the flag ----------

  // The nearest solid line straight below (x, y), at most `reach` units down: { y, dx, dy } with (dx, dy) the
  // line's unit direction pointing right, or null.
  function groundBelow(segs, x, y, reach) {
    let best = null;
    let bestY = y + reach;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s || s[4] === 2) continue;
      const x1 = s[0];
      const x2 = s[2];
      if (x1 === x2 || (x1 < x2 ? x < x1 || x > x2 : x < x2 || x > x1)) continue;
      const sy = s[1] + ((s[3] - s[1]) * (x - x1)) / (x2 - x1);
      if (sy < y - 2 || sy >= bestY) continue;
      bestY = sy;
      best = s;
    }
    if (!best) return null;
    const sgn = best[2] < best[0] ? -1 : 1;
    const dx = best[2] - best[0];
    const dy = best[3] - best[1];
    const d = Math.sqrt(dx * dx + dy * dy);
    return { y: bestY, dx: (dx / d) * sgn, dy: (dy / d) * sgn };
  }

  const SHADOW_REACH = 260;   // world units: past this height above a line Pip casts no shadow on it

  // A soft ink ellipse where the tray meets (or will meet) the line below it: darkest on contact, wider and
  // fainter with height, so landings read with weight and a jump shows where it comes down. Drawn in world
  // units, inside the camera transform.
  function drawContactShadows(scene, zoom) {
    const track = scene.track;
    const segs = track && track.segs;
    if (!segs || zoom < 0.25) return;
    g.save();
    g.fillStyle = C.ink;
    const r = scene.rider;
    const pts = r && r.pts;
    if (pts && !r.crashed && pts[0] && pts[1] && segs.length) {
      const ax = +pts[0][0];
      const ay = +pts[0][1];
      const bx = +pts[1][0];
      const by = +pts[1][1];
      const tcx = (ax + bx) / 2;
      const tcy = (ay + by) / 2;
      const gr = Number.isFinite(tcx + tcy) ? groundBelow(segs, tcx, tcy, SHADOW_REACH) : null;
      if (gr) {
        const h = clamp((gr.y - tcy - 5) / SHADOW_REACH, 0, 1);
        const half = (Math.max(8, Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2) / 2) + 3) * (1 + h * 0.6);
        g.globalAlpha = 0.3 * (1 - h) * (1 - h);
        g.translate(tcx, gr.y);
        g.transform(gr.dx, gr.dy, -gr.dy, gr.dx, 0, 0);
        g.beginPath();
        g.ellipse(0, 1.4, half, Math.max(2.4, 1.4 / zoom) * (1 + h * 0.8), 0, 0, TAU);
        g.fill();
      }
    }
    g.restore();
    const f = track.flag;
    if (f && Number.isFinite(+f[0] + +f[1])) {
      const u = flagUnit(zoom);
      g.save();
      g.globalAlpha = 0.22;
      g.fillStyle = C.ink;
      g.beginPath();
      g.ellipse(+f[0] + u * 0.08, +f[1] + u * 0.04, u * 0.42, u * 0.1, 0, 0, TAU);
      g.fill();
      g.restore();
    }
  }

  // ---------- impact frame: the held instant of a crash or a hard landing ----------
  // imp: { x, y (world), k: 1 at the hit falling to 0 as the hold ends, power 0..1, crash, seed }

  // The page and its lines wash toward paper for the held frames, so Pip, the splats and the strike
  // lines below stand out alone.
  function drawImpactWash(imp) {
    g.save();
    g.globalAlpha = clamp((imp.crash ? 0.5 : 0.22 + 0.25 * imp.power) * imp.k, 0, 0.6);
    g.fillStyle = C.white;
    g.fillRect(0, 0, VIEW_W, VIEW_H);
    g.restore();
  }

  // Tapered ink strike lines radiating from the hit, points toward it, placed by the event's own id.
  function drawImpactLines(imp, cam) {
    const px = camToScreenX(cam, imp.x);
    const py = camToScreenY(cam, imp.y);
    if (!Number.isFinite(px + py)) return;
    const n = imp.crash ? 16 : 10;
    const reach = (imp.crash ? 70 : 34 + 40 * imp.power) * clamp(cam.zoom, 0.6, 1.6);
    const inner = 26 * clamp(cam.zoom, 0.6, 1.6);
    const s = (imp.seed | 0) * 97;
    g.save();
    g.globalAlpha = clamp(imp.k * 1.4, 0, 1);
    for (let i = 0; i < n; i++) {
      const a = ((i + (hash01(s + i) - 0.5) * 0.6) / n) * TAU;
      const r0 = inner * (0.85 + hash01(s + i + 40) * 0.5);
      const r1 = r0 + reach * (0.55 + hash01(s + i + 80) * 0.6);
      const w = imp.crash ? 2.2 + hash01(s + i + 120) * 2.6 : 1.5 + hash01(s + i + 120) * 1.8;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      g.beginPath();
      g.moveTo(px + c * r0, py + sn * r0);
      g.lineTo(px + c * r1 - sn * w, py + sn * r1 + c * w);
      g.lineTo(px + c * r1 + sn * w, py + sn * r1 - c * w);
      g.closePath();
      g.fillStyle = imp.crash && i % 3 === 0 ? C.crashInk : C.ink;
      g.fill();
    }
    g.restore();
  }

  // ---------- editor affordances ----------

  function drawPreview(prev, zoom) {
    if (!prev || prev.length < 5) return;
    const x1 = +prev[0];
    const y1 = +prev[1];
    const x2 = +prev[2];
    const y2 = +prev[3];
    const type = prev[4];
    if (!Number.isFinite(x1 + y1 + x2 + y2)) return;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.globalAlpha = 0.78;
    if (type === 2) {
      const path = new Path2D();
      addPencil(path, x1, y1, x2, y2);
      g.strokeStyle = C.pencil;
      g.lineWidth = strokeWorld(1.2, zoom, 0.9);
      g.stroke(path);
    } else {
      g.strokeStyle = type === 1 ? C.speed : C.ink;
      g.lineWidth = strokeWorld(3, zoom, 1.5);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      if (type === 1) {
        let spacing = 26;
        while (spacing * zoom < 18) spacing *= 2;
        const chev = new Path2D();
        if (addChevrons(chev, x1, y1, x2, y2, spacing, Math.min(spacing * 0.28, Math.max(5.5, 4.2 / zoom)))) {
          g.strokeStyle = C.speedDeep;
          g.lineWidth = strokeWorld(1.5, zoom, 0.9);
          g.stroke(chev);
        }
      }
    }
    g.fillStyle = C.ink;
    const dot = Math.max(2 / zoom, 1.6);
    g.beginPath();
    g.arc(x1, y1, dot, 0, TAU);
    g.moveTo(x2 + dot, y2);
    g.arc(x2, y2, dot, 0, TAU);
    g.fill();
    g.restore();
  }

  // Editor hints: a red rub-out over the lines the eraser is about to take, and a copper eyelet on the
  // line end a new line will join. Both keep a fixed size on screen at any zoom.
  function drawHints(hint, zoom) {
    const erase = hint.erase;
    if (erase && erase.length) {
      const path = new Path2D();
      let n = 0;
      for (let i = 0; i < erase.length; i++) {
        const s = erase[i];
        if (!s) continue;
        const x1 = +s[0];
        const y1 = +s[1];
        const x2 = +s[2];
        const y2 = +s[3];
        if (!Number.isFinite(x1 + y1 + x2 + y2)) continue;
        path.moveTo(x1, y1);
        path.lineTo(x2, y2);
        n++;
      }
      if (n) {
        g.save();
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.strokeStyle = 'rgba(214, 69, 60, 0.3)';
        g.lineWidth = clamp(10 * zoom, 7, 18) / zoom;
        g.stroke(path);
        g.strokeStyle = C.red;
        g.lineWidth = strokeWorld(3, zoom, 1.5);
        g.stroke(path);
        g.strokeStyle = C.paper;
        g.lineWidth = Math.min(1.2, 0.4 * zoom + 0.6) / zoom;
        g.setLineDash([4 / zoom, 5 / zoom]);
        g.stroke(path);
        g.restore();
      }
    }
    const j = hint.joint;
    if (j && Number.isFinite(+j[0] + +j[1])) {
      const x = +j[0];
      const y = +j[1];
      const r = 7 / zoom;
      g.save();
      g.beginPath();
      g.arc(x, y, r + 1.5 / zoom, 0, TAU);
      g.fillStyle = 'rgba(246, 241, 227, 0.7)';
      g.fill();
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.moveTo(x + r * 0.45, y);
      g.arc(x, y, r * 0.45, 0, TAU);
      g.fillStyle = C.copper;
      g.fill('evenodd');
      g.strokeStyle = C.ink;
      g.lineWidth = 1.2 / zoom;
      g.stroke();
      g.restore();
    }
  }

  function drawToolWorld(tool, zoom, time) {
    if (!tool) return;
    const x = +tool.x;
    const y = +tool.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (tool.kind === 'eraser') {
      const r = Math.max(0, +tool.r || 0);
      if (r <= 0) return;
      g.save();
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fillStyle = 'rgba(246, 241, 227, 0.45)';
      g.fill();
      g.setLineDash([7 / zoom, 5 / zoom]);
      g.strokeStyle = 'rgba(29, 35, 64, 0.55)';
      g.lineWidth = strokeWorld(1.5, zoom, 1.1);
      g.stroke();
      g.restore();
    } else if (tool.kind === 'start') {
      paintStart(g, x, y, zoom, 0.45);
    } else if (tool.kind === 'flag') {
      paintFlag(g, x, y, zoom, time, 0.45, 0);
    }
  }

  function drawToolScreen(tool, cam) {
    if (!tool) return;
    const kind = tool.kind;
    if (kind !== 'pencil' && kind !== 'line' && kind !== 'pan') return;
    const x = +tool.x;
    const y = +tool.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const sx = camToScreenX(cam, x);
    const sy = camToScreenY(cam, y);
    if (sx < -40 || sx > VIEW_W + 40 || sy < -40 || sy > VIEW_H + 40) return;
    g.save();
    if (kind === 'pencil') {
      g.beginPath();
      g.arc(sx, sy, 9, 0, TAU);
      g.fillStyle = 'rgba(246, 241, 227, 0.5)';
      g.fill();
      g.translate(sx, sy);
      g.rotate(-Math.PI / 4);
      // Graphite nib.
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(7, -2.7);
      g.lineTo(7, 2.7);
      g.closePath();
      g.fillStyle = C.ink;
      g.fill();
      // Wood cone.
      g.beginPath();
      g.moveTo(7, -2.7);
      g.lineTo(7, 2.7);
      g.lineTo(13, -3.2);
      g.lineTo(13, 3.2);
      g.closePath();
      g.fillStyle = '#e6cfa2';
      g.fill();
      // Painted body.
      g.fillStyle = C.ink;
      g.fillRect(13, -3.2, 15, 6.4);
      g.fillStyle = C.copper;
      g.fillRect(26, -3.3, 3, 6.6);
      roundRectPath(g, 29, -3.4, 5, 6.8, 1.6);
      g.fillStyle = '#e58b86';
      g.fill();
      g.strokeStyle = C.ink;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(13.5, -3.2);
      g.lineTo(13.5, 3.2);
      g.stroke();
    } else if (kind === 'line') {
      g.strokeStyle = 'rgba(246, 241, 227, 0.75)';
      g.lineWidth = 3.4;
      g.beginPath();
      g.arc(sx, sy, 6, 0, TAU);
      g.stroke();
      g.strokeStyle = C.ink;
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(sx, sy, 6, 0, TAU);
      g.moveTo(sx - 14, sy);
      g.lineTo(sx - 9, sy);
      g.moveTo(sx + 9, sy);
      g.lineTo(sx + 14, sy);
      g.moveTo(sx, sy - 14);
      g.lineTo(sx, sy - 9);
      g.moveTo(sx, sy + 9);
      g.lineTo(sx, sy + 14);
      g.stroke();
    } else {
      // Pan: four little arrows.
      g.strokeStyle = C.ink;
      g.lineWidth = 1.4;
      g.lineCap = 'round';
      g.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        const r0 = 7;
        const r1 = 15;
        g.moveTo(sx + ux * r0, sy + uy * r0);
        g.lineTo(sx + ux * r1, sy + uy * r1);
        g.moveTo(sx + ux * (r1 - 4) - uy * 3.5, sy + uy * (r1 - 4) + ux * 3.5);
        g.lineTo(sx + ux * r1, sy + uy * r1);
        g.lineTo(sx + ux * (r1 - 4) + uy * 3.5, sy + uy * (r1 - 4) - ux * 3.5);
      }
      g.stroke();
    }
    g.restore();
  }

  // ---------- ride feel: what the renderer infers between frames ----------

  function clearEffects() {
    for (let i = 0; i < effects.length; i++) pool.push(effects[i]);
    effects.length = 0;
  }

  function resetRide() {
    clearEffects();
    cup.angle = cup.spin = cup.lift = cup.liftV = 0;
    squash.q = squash.v = 0;
    mo.has = false;
    mo.live = false;
    mo.vx = mo.vy = mo.speed = 0;
    mo.lineAcc = mo.dustAcc = mo.sparkAcc = 0;
    mo.flagHitT = mo.boostT = mo.onSpeedT = -9;
  }

  function trackMotion(scene, cam) {
    const mode = scene.mode || 'edit';
    const trailN = scene.trail ? scene.trail.length : 0;
    // A new ride (Ride / R / a bundled example) or the way back to the editor wipes the last ride's effects.
    if ((mode === 'edit') !== (mo.mode === 'edit') || trailN < mo.trailN) resetRide();
    mo.mode = mode;
    mo.trailN = trailN;
    mo.zoom = cam.zoom;
    const flag = scene.track && scene.track.flag;
    mo.flagX = flag ? +flag[0] : NaN;
    mo.flagY = flag ? +flag[1] : NaN;
    mo.live = false;
    const r = scene.rider;
    const pts = r && r.pts;
    if (mode === 'edit' || !pts || pts.length < 4 || !pts[0] || !pts[1] || !pts[3] || r.crashed) {
      mo.has = false;
      return;
    }
    const ax = +pts[0][0];
    const ay = +pts[0][1];
    const bx = +pts[1][0];
    const by = +pts[1][1];
    const x = (ax + bx) / 2;
    const y = (ay + by) / 2;
    if (!Number.isFinite(ax + ay + bx + by + +pts[3][0] + +pts[3][1])) return;
    const t = Number.isFinite(+scene.time) ? +scene.time : 0;
    // Hit-stop: Pip is held still on purpose; keep his velocity and contact as they were, so the cup and
    // the dust do not read the hold as a sudden stop and restart.
    if (scene.frozen && mo.has) {
      mo.t = t;
      mo.live = true;
      return;
    }
    if (mo.has) {
      const dt = t - mo.t;
      const dx = x - mo.x;
      const dy = y - mo.y;
      if (dx * dx + dy * dy > 250000) {
        resetRide(); // scrubbed or restarted elsewhere: no velocity across the jump
      } else if (dt > 0.0005) {
        const k = Math.min(1, dt * 12);
        const nvx = mo.vx + (dx / dt - mo.vx) * k;
        const nvy = mo.vy + (dy / dt - mo.vy) * k;
        // The cup leans against acceleration along the tray.
        let tx = bx - ax;
        let ty = by - ay;
        const tl = Math.sqrt(tx * tx + ty * ty) || 1;
        tx /= tl;
        ty /= tl;
        const acc = ((nvx - mo.vx) * tx + (nvy - mo.vy) * ty) / dt;
        if (!calm) cup.spin = clamp(cup.spin - clamp(acc, -3000, 3000) * 0.0004, -11, 11);
        mo.vx = nvx;
        mo.vy = nvy;
      }
    }
    mo.has = true;
    mo.live = true;
    mo.t = t;
    mo.x = x;
    mo.y = y;
    mo.speed = Math.sqrt(mo.vx * mo.vx + mo.vy * mo.vy);
    mo.ax = ax;
    mo.ay = ay;
    mo.bx = bx;
    mo.by = by;
    mo.hx = +pts[3][0];
    mo.hy = +pts[3][1];
    let fx = bx - ax;
    let fy = by - ay;
    const fl = Math.sqrt(fx * fx + fy * fy) || 1;
    fx /= fl;
    fy /= fl;
    mo.upX = fy;
    mo.upY = -fx;
    // On a line? (either tray end within the contact radius of a solid segment)
    mo.ground = false;
    mo.groundType = 0;
    const segs = scene.track && scene.track.segs;
    if (segs) {
      const c2 = CONTACT * CONTACT;
      const lo = Math.min(ax, bx) - CONTACT;
      const hi = Math.max(ax, bx) + CONTACT;
      const top = Math.min(ay, by) - CONTACT;
      const bot = Math.max(ay, by) + CONTACT;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (!s || s[4] === 2) continue;
        if (s[0] < s[2] ? s[2] < lo || s[0] > hi : s[0] < lo || s[2] > hi) continue;
        if (s[1] < s[3] ? s[3] < top || s[1] > bot : s[1] < top || s[3] > bot) continue;
        if (segDist2(ax, ay, s[0], s[1], s[2], s[3]) <= c2 || segDist2(bx, by, s[0], s[1], s[2], s[3]) <= c2) {
          mo.ground = true;
          if (s[4] === 1) {
            mo.groundType = 1;
            mo.onSpeedT = fxTime;
            break;
          }
        }
      }
    }
  }

  // ---------- effects ----------

  function spawn(kind, x, y, life) {
    if (effects.length >= MAX_FX) pool.push(effects.shift());
    const e = pool.length ? pool.pop() : {};
    e.kind = kind;
    e.x = x;
    e.y = y;
    e.vx = 0;
    e.vy = 0;
    e.grav = 0;
    e.drag = 0;
    e.dx = 1;
    e.dy = 0;
    e.len = 0;
    e.rot = 0;
    e.vr = 0;
    e.size = 1;
    e.grow = 0;
    e.age = 0;
    e.life = life;
    e.color = C.ink;
    e.text = '';
    e.sway = 0;
    e.shape = 0;
    e.w = 0;
    e.back = false;
    effects.push(e);
    return e;
  }

  // New rubber stamps shove older ones off the page so two never pile up.
  function stamp(text, color, x, y, size) {
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      if (e.kind === 'stamp') e.life = Math.min(e.life, e.age + 0.18);
    }
    const z = mo.zoom || 1;
    const e = spawn('stamp', x, y - 40 - 58 / z, 1.35);
    e.text = text;
    e.color = color;
    e.size = size;
    e.vy = calm ? 0 : -16 / z;
    e.rot = -0.1 + Math.random() * 0.12;
    return e;
  }

  // Ink speed streaks behind Pip (highlighter orange on speed lines): world-anchored, so they stay
  // behind on the page while he pulls away.
  function spawnStreak() {
    const sp = mo.speed || 1;
    const dx = mo.vx / sp;
    const dy = mo.vy / sp;
    const h = Math.random();
    const cx = (mo.ax + mo.bx) / 2;
    const cy = (mo.ay + mo.by) / 2;
    const ox = cx + (mo.hx - cx) * h * 1.05;
    const oy = cy + (mo.hy - cy) * h * 1.05;
    const back = 16 + Math.random() * 16;
    const side = (Math.random() - 0.5) * 8;
    const e = spawn('motion', ox - dx * back - dy * side, oy - dy * back + dx * side, 0.2 + Math.random() * 0.14);
    e.dx = dx;
    e.dy = dy;
    e.len = clamp(sp * 0.042, 12, 72) * (0.55 + Math.random() * 0.6);
    e.color = fxTime - mo.onSpeedT < 0.35 ? C.speed : C.ink;
    e.back = true;
  }

  // Paper dust scraped up by the tray's trailing edge.
  function spawnDust(orange) {
    const sp = mo.speed || 1;
    const dx = mo.vx / sp;
    const dy = mo.vy / sp;
    const rearIsTail = (mo.ax - mo.bx) * dx + (mo.ay - mo.by) * dy < 0;
    const px = (rearIsTail ? mo.ax : mo.bx) - mo.upX * 4.5;
    const py = (rearIsTail ? mo.ay : mo.by) - mo.upY * 4.5;
    const e = spawn(orange ? 'spark' : 'dust', px, py, orange ? 0.22 + Math.random() * 0.18 : 0.35 + Math.random() * 0.3);
    const back = 30 + Math.random() * 90;
    const lift = 25 + Math.random() * 75;
    e.vx = -dx * back + mo.upX * lift + mo.vx * 0.15;
    e.vy = -dy * back + mo.upY * lift + mo.vy * 0.15;
    e.grav = 380;
    e.drag = 1.6;
    e.rot = Math.random() * TAU;
    e.vr = (Math.random() - 0.5) * 14;
    if (orange) {
      e.size = 2.4 + Math.random() * 2.2;
      e.color = C.speed;
    } else {
      e.size = 1.1 + Math.random() * 1.5;
      e.color = Math.random() < 0.7 ? C.dust : C.pencil;
    }
    e.back = true;
  }

  function riderDir(rider) {
    const pts = rider && rider.pts;
    if (pts && pts[0] && pts[1]) {
      const dx = +pts[1][0] - +pts[0][0];
      const dy = +pts[1][1] - +pts[0][1];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 0.001) return [dx / d, dy / d];
    }
    return [1, 0];
  }

  function eventPos(ev, rider) {
    if (ev && Number.isFinite(+ev.x) && Number.isFinite(+ev.y)) return [+ev.x, +ev.y];
    const pts = rider && rider.pts;
    if (pts && pts[0] && pts[1]) {
      const x = (+pts[0][0] + +pts[1][0]) / 2;
      const y = (+pts[0][1] + +pts[1][1]) / 2;
      if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
    }
    return null;
  }

  function confettiBurst(x, y, n, spread) {
    const z = mo.zoom || 1;
    if (calm) n = Math.ceil(n / 6);
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * spread;
      const sp = (calm ? 30 + Math.random() * 50 : 150 + Math.random() * 300) / z;
      const e = spawn('confetti', x + (Math.random() - 0.5) * (calm ? 40 : 8) / z, y, 1.9 + Math.random() * 1.2);
      e.vx = calm ? (Math.random() - 0.5) * sp : Math.cos(a) * sp;
      e.vy = calm ? sp * 0.4 : Math.sin(a) * sp;
      e.grav = (calm ? 120 : 430) / z;
      e.drag = 1.5;
      e.size = 4 + Math.random() * 4;
      e.shape = i % 3;
      e.color = CONFETTI[i % CONFETTI.length];
      e.rot = Math.random() * TAU;
      e.vr = calm ? 0 : (Math.random() - 0.5) * 14;
      e.sway = calm ? 0 : Math.random() * TAU;
    }
  }

  function event(ev, rider) {
    if (!ev || !ev.kind) return;
    const pos = eventPos(ev, rider);
    if (!pos) return;
    const x = pos[0];
    const y = pos[1];
    const z = mo.zoom || 1;
    switch (ev.kind) {
      case 'land': {
        const impact = clamp(+ev.impact || 0, 0, 14);
        if (!calm) cup.spin = clamp(cup.spin + impact * 1.4, -11, 11);
        if (impact > 0.8 && !calm) {
          cup.liftV = Math.min(cup.liftV, -Math.min(70, impact * 11));
          squash.v += Math.min(impact * 0.9, 7);
        }
        if (impact > 0.6 && z >= 0.3) {
          const dir = riderDir(rider);
          const upX = dir[1];
          const upY = -dir[0];
          const n = Math.min(10, 2 + Math.round(impact * 1.1));
          for (let i = 0; i < n; i++) {
            const side = i % 2 ? 1 : -1;
            const e = spawn('puff', x - upX * 4 + dir[0] * side * (6 + Math.random() * 8), y - upY * 4 + dir[1] * side * (6 + Math.random() * 8), 0.4 + Math.random() * 0.25);
            const sp = 30 + Math.random() * 50 + impact * 9;
            const lift = 6 + Math.random() * 22;
            e.vx = dir[0] * side * sp + upX * lift;
            e.vy = dir[1] * side * sp + upY * lift;
            e.drag = 3.4;
            e.size = 3.5 + Math.random() * 2.5 + impact * 0.35;
            e.grow = 16;
            e.back = true;
          }
          for (let i = 0, m = impact > 3.5 ? Math.min(8, Math.round((impact - 3.5) * 1.6)) : 0; i < m; i++) {
            const a = -Math.PI * (0.1 + Math.random() * 0.8);
            const sp = 40 + Math.random() * 60 + impact * 6;
            const e = spawn('drop', x + (Math.random() - 0.5) * 16, y - Math.random() * 3, 0.45 + Math.random() * 0.35);
            e.vx = Math.cos(a) * sp;
            e.vy = Math.sin(a) * sp;
            e.grav = 420;
            e.size = 1.2 + Math.random() * 1.6;
          }
        }
        break;
      }
      case 'takeoff':
        if (z >= 0.3) for (let i = 0; i < 3; i++) spawnDust(false);
        break;
      case 'boost': {
        if (fxTime - mo.boostT < 0.2) break;
        mo.boostT = fxTime;
        mo.onSpeedT = fxTime;
        const dir = riderDir(rider);
        for (let i = 0; i < 7; i++) {
          const a = Math.atan2(-dir[1], -dir[0]) + (Math.random() - 0.5) * 1.6;
          const sp = (90 + Math.random() * 140) / z;
          const e = spawn('spark', x - dir[0] * 10, y - dir[1] * 10, 0.3 + Math.random() * 0.2);
          e.vx = Math.cos(a) * sp;
          e.vy = Math.sin(a) * sp - 40 / z;
          e.grav = 300 / z;
          e.drag = 2;
          e.size = 3 + Math.random() * 2.5;
          e.rot = Math.random() * TAU;
          e.vr = calm ? 0 : (Math.random() - 0.5) * 10;
          e.color = C.speed;
        }
        break;
      }
      case 'loop': {
        if (!calm) {
          const e = spawn('ring', x, y, 0.85);
          e.size = 8;
          e.grow = 34;
        }
        stamp('LOOP!', C.blue, x, y, 22);
        break;
      }
      case 'gap':
        stamp('GAP!', C.green, x, y, 22);
        break;
      case 'crash': {
        for (let i = 0; i < 14; i++) {
          const a = Math.random() * TAU;
          const d = 4 + Math.random() * 26;
          const e = spawn('splat', x + Math.cos(a) * d, y + Math.sin(a) * d * 0.7, 1.9 + Math.random() * 0.8);
          e.size = 1.6 + Math.random() * 4.6;
          e.color = i % 4 === 0 ? C.crashInk : C.ink;
          e.back = true;
        }
        for (let i = 0; i < 10; i++) {
          const a = Math.random() * TAU;
          const sp = 30 + Math.random() * 70;
          const e = spawn('drop', x, y, 0.7 + Math.random() * 0.8);
          e.vx = Math.cos(a) * sp;
          e.vy = Math.sin(a) * sp - 30;
          e.grav = 420;
          e.size = 1.4 + Math.random() * 2.2;
        }
        const c = spawn('cup', x + 4, y - 14, 2.4);
        c.vx = 40 + Math.random() * 70;
        c.vy = -140 - Math.random() * 70;
        c.grav = 780;
        c.vr = 5 + Math.random() * 7;
        c.size = 9;
        break;
      }
      case 'flag': {
        mo.flagHitT = fxTime;
        if (!calm) {
          cup.liftV = -60;
          cup.spin = clamp(cup.spin + 7, -11, 11);
        }
        const u = flagUnit(z);
        const topX = Number.isFinite(mo.flagX) ? mo.flagX : x;
        const topY = Number.isFinite(mo.flagY) ? mo.flagY - u * 2.2 : y - 40;
        confettiBurst(topX + u * 0.5, topY, 60, 2.2);
        confettiBurst(x, y - 10, 36, 3.2);
        if (!calm) spawn('burst', topX + u * 0.6, topY + u * 0.3, 0.5).size = 16;
        stamp('TEA TIME!', C.red, x, y, 26);
        break;
      }
      case 'timeup':
        confettiBurst(x, y - 10, 40, 2.6);
        stamp('FULL RIDE!', C.green, x, y, 22);
        break;
      case 'stall': {
        const e = spawn('bubble', x, y - 22, 1.5);
        e.vy = -14;
        break;
      }
      case 'pencil':
        for (let i = 0; i < 7; i++) {
          const e = spawn('spark', x + (Math.random() - 0.5) * 16, y + (Math.random() - 0.5) * 10, 0.35 + Math.random() * 0.35);
          e.size = 2 + Math.random() * 2.5;
          e.vx = (Math.random() - 0.5) * 22;
          e.vy = -8 - Math.random() * 16;
          e.grav = 90;
          e.rot = Math.random() * TAU;
          e.color = C.pencil;
        }
        break;
      default:
        break;
    }
  }

  function update(dt) {
    dt = clamp(+dt || 0, 0, 0.1);
    fxTime += dt;
    cup.spin += (-cup.angle * 90 - cup.spin * 12) * dt;
    cup.angle = clamp(cup.angle + cup.spin * dt, -0.75, 0.75);
    cup.liftV += 340 * dt;
    cup.lift += cup.liftV * dt;
    if (cup.lift > 0) {
      cup.lift = 0;
      cup.liftV = cup.liftV > 40 ? -cup.liftV * 0.3 : 0;
    }
    squash.v += (-squash.q * 240 - squash.v * 13) * dt;
    squash.q = clamp(squash.q + squash.v * dt, -0.35, 0.5);

    if (mo.live && mo.zoom >= 0.3) {
      const sp = mo.speed;
      const s01 = smoothstep01((sp - 420) / 900);
      if (s01 > 0 && !calm) {
        mo.lineAcc += dt * 34 * s01;
        for (; mo.lineAcc >= 1; mo.lineAcc -= 1) spawnStreak();
      }
      if (mo.ground && sp > 180) {
        mo.dustAcc += dt * (6 + 40 * smoothstep01((sp - 180) / 1100));
        for (; mo.dustAcc >= 1; mo.dustAcc -= 1) spawnDust(false);
        if (mo.groundType === 1 && !calm) {
          mo.sparkAcc += dt * 22;
          for (; mo.sparkAcc >= 1; mo.sparkAcc -= 1) spawnDust(true);
        }
      }
    }

    let j = 0;
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      e.age += dt;
      if (e.age >= e.life) {
        pool.push(e);
        continue;
      }
      if (e.drag) {
        const f = Math.max(0, 1 - e.drag * dt);
        e.vx *= f;
        e.vy *= f;
      }
      e.vy += e.grav * dt;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.rot += e.vr * dt;
      e.size += e.grow * dt;
      if (e.kind === 'confetti' && !calm) e.sway += dt * 7;
      effects[j++] = e;
    }
    effects.length = j;
  }

  function drawEffects(cam, back) {
    if (!effects.length) return;
    const z = cam.zoom;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (let i = 0; i < effects.length; i++) {
      const e = effects[i];
      if (e.back !== back) continue;
      let px = camToScreenX(cam, e.x);
      let py = camToScreenY(cam, e.y);
      if (e.kind !== 'stamp' && (px < -90 || px > VIEW_W + 90 || py < -90 || py > VIEW_H + 90)) continue;
      const t = clamp(e.age / e.life, 0, 1);
      const fade = 1 - t;
      switch (e.kind) {
        case 'motion': {
          const l = e.len * z * (1 - t * 0.5);
          g.globalAlpha = fade * (e.color === C.ink ? 0.42 : 0.75);
          g.strokeStyle = e.color;
          g.lineWidth = e.color === C.ink ? 1.5 : 2.2;
          g.beginPath();
          g.moveTo(px, py);
          g.lineTo(px - e.dx * l, py - e.dy * l);
          g.stroke();
          break;
        }
        case 'dust': {
          const s = e.size;
          g.globalAlpha = Math.min(1, fade * 2) * 0.9;
          g.fillStyle = e.color;
          g.save();
          g.translate(px, py);
          g.rotate(e.rot);
          g.fillRect(-s, -s * 0.7, s * 2, s * 1.4);
          g.restore();
          break;
        }
        case 'puff': {
          g.globalAlpha = Math.min(1, fade * 1.6) * 0.5;
          g.beginPath();
          g.arc(px, py, Math.max(1.5, e.size), 0, TAU);
          g.fillStyle = C.dust;
          g.fill();
          break;
        }
        case 'drop': {
          g.globalAlpha = Math.min(1, fade * 2.2);
          g.fillStyle = C.ink;
          g.beginPath();
          g.arc(px, py, clamp(e.size * Math.max(0.8, z), 0.8, 5.5), 0, TAU);
          g.fill();
          break;
        }
        case 'splat': {
          const r = clamp(e.size * z, 0.9, 12);
          g.globalAlpha = Math.min(1, fade * 4) * 0.9;
          g.fillStyle = e.color;
          g.beginPath();
          g.arc(px, py, r, 0, TAU);
          g.moveTo(px + r * 1.55 + r * 0.32, py - r * 0.4);
          g.arc(px + r * 1.55, py - r * 0.4, r * 0.32, 0, TAU);
          g.fill();
          break;
        }
        case 'spark': {
          const s = e.size * (0.6 + fade * 0.4);
          g.globalAlpha = Math.min(1, fade * 2);
          g.save();
          g.translate(px, py);
          g.rotate(e.rot);
          g.fillStyle = e.color;
          g.beginPath();
          g.moveTo(0, -s);
          g.lineTo(s * 0.28, -s * 0.28);
          g.lineTo(s, 0);
          g.lineTo(s * 0.28, s * 0.28);
          g.lineTo(0, s);
          g.lineTo(-s * 0.28, s * 0.28);
          g.lineTo(-s, 0);
          g.lineTo(-s * 0.28, -s * 0.28);
          g.closePath();
          g.fill();
          g.restore();
          break;
        }
        case 'confetti': {
          const s = e.size;
          g.globalAlpha = Math.min(1, fade * 3.2);
          g.save();
          g.translate(px + Math.sin(e.sway) * s * 0.5, py);
          g.rotate(e.rot);
          g.fillStyle = e.color;
          if (e.shape === 1) {
            g.scale(1, 0.35 + 0.65 * Math.abs(Math.cos(e.sway)));
            g.beginPath();
            g.arc(0, 0, s * 0.45, 0, TAU);
            g.fill();
          } else if (e.shape === 2) {
            g.fillRect(-s * 0.9, -s * 0.16, s * 1.8, s * 0.32);
          } else {
            g.fillRect(-s / 2, -s * 0.3 * Math.abs(Math.cos(e.sway)) - 0.5, s, s * 0.6 * Math.abs(Math.cos(e.sway)) + 1);
          }
          g.restore();
          break;
        }
        case 'cup': {
          const cw = Math.max(6, e.size * z);
          g.globalAlpha = Math.min(1, fade * 2.5);
          g.save();
          g.translate(px, py);
          g.rotate(e.rot);
          drawCupGlyph(g, cw, cw * 1.35, 1.1, true);
          g.restore();
          break;
        }
        case 'ring': {
          const rBase = e.size;
          g.globalAlpha = fade;
          g.strokeStyle = C.ink;
          g.lineWidth = Math.max(1.2, 2.1 * Math.min(z, 1.5));
          g.beginPath();
          const turns = Math.PI * 3.2;
          for (let a = 0; a <= turns; a += 0.28) {
            const grow = 0.25 + (0.75 * a) / turns;
            const xx = px + Math.cos(a) * rBase * grow;
            const yy = py + Math.sin(a) * rBase * grow;
            if (a === 0) g.moveTo(xx, yy);
            else g.lineTo(xx, yy);
          }
          g.stroke();
          break;
        }
        case 'burst': {
          const r0 = e.size + t * 34;
          const r1 = r0 + 14 * fade;
          g.globalAlpha = Math.min(1, fade * 2);
          g.lineWidth = 2.6;
          for (let k = 0; k < 12; k++) {
            const a = (k / 12) * TAU + 0.13;
            const c = Math.cos(a);
            const s = Math.sin(a);
            g.strokeStyle = k % 2 ? C.ink : C.red;
            g.beginPath();
            g.moveTo(px + c * r0, py + s * r0);
            g.lineTo(px + c * r1, py + s * r1);
            g.stroke();
          }
          break;
        }
        case 'stamp': {
          // Rubber stamp: slams down oversized, settles, then lifts away. Under reduced motion it
          // fades in at rest size.
          const pop = calm || e.age >= 0.12 ? 1 : 1.7 - 0.7 * smoothstep01(e.age / 0.12);
          g.globalAlpha = t >= 0.72 ? (1 - t) / 0.28 : calm ? Math.min(1, e.age / 0.2) : 1;
          g.font = '800 ' + e.size + 'px "Trebuchet MS", Verdana, sans-serif';
          if (!e.w) e.w = g.measureText(e.text).width;
          const bw = e.w + 18;
          const bh = e.size + 10;
          // Keep the whole (rotated, popped) stamp on the stage, between the HUD and the ride bar.
          const rc = Math.abs(Math.cos(e.rot));
          const rs = Math.abs(Math.sin(e.rot));
          const hw = ((bw * rc + bh * rs) / 2) * pop + 4;
          const hh = ((bw * rs + bh * rc) / 2) * pop + 4;
          px = clamp(px, hw, VIEW_W - hw);
          py = clamp(py, BAND_TOP + hh, BAND_BOTTOM - hh);
          g.save();
          g.translate(px, py);
          g.rotate(e.rot);
          g.scale(pop, pop);
          roundRectPath(g, -bw / 2, -bh / 2, bw, bh, 6);
          g.fillStyle = 'rgba(255, 250, 240, 0.88)';
          g.fill();
          g.strokeStyle = e.color;
          g.lineWidth = 3;
          g.stroke();
          roundRectPath(g, -bw / 2 + 4, -bh / 2 + 4, bw - 8, bh - 8, 3);
          g.lineWidth = 1;
          g.stroke();
          g.fillStyle = e.color;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(e.text, 0, 1);
          g.restore();
          break;
        }
        case 'bubble': {
          g.globalAlpha = Math.min(1, fade * 2.4);
          const bw = 32;
          const bh = 16;
          roundRectPath(g, px - bw / 2, py - bh / 2, bw, bh, 8);
          g.fillStyle = C.white;
          g.fill();
          g.strokeStyle = C.ink;
          g.lineWidth = 1.3;
          g.stroke();
          g.beginPath();
          g.arc(px - 6, py + bh / 2 + 2, 2.6, 0, TAU);
          g.fillStyle = C.white;
          g.fill();
          g.strokeStyle = C.ink;
          g.lineWidth = 1.2;
          g.stroke();
          g.fillStyle = C.ink;
          for (let k = -1; k <= 1; k++) {
            g.beginPath();
            g.arc(px + k * 7, py, 1.5, 0, TAU);
            g.fill();
          }
          break;
        }
        default:
          break;
      }
    }
    g.globalAlpha = 1;
    g.restore();
  }

  function drawOverviewFrame(cam) {
    const x = camToScreenX(cam, 0);
    const y = camToScreenY(cam, 0);
    const w = SHEET_W * cam.zoom;
    const h = SHEET_H * cam.zoom;
    g.save();
    g.strokeStyle = 'rgba(29, 35, 64, 0.5)';
    g.lineWidth = 1.5;
    g.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
    g.restore();
  }

  // ---------- full scene ----------

  function drawScene(scene) {
    scene = scene || {};
    const cam = normaliseCam(scene.cam);
    const view = viewWindow(cam);
    const time = Number.isFinite(+scene.time) ? +scene.time : 0;
    const track = scene.track;
    const m = g.getTransform();
    const sc = Math.sqrt(m.a * m.a + m.b * m.b) || 1;
    trackMotion(scene, cam);

    g.save();
    // Zoomed in on the page, the sheet covers the whole view and the walnut desk under it is never seen.
    if (view.x0 < 0 || view.y0 < 0 || view.x1 > SHEET_W || view.y1 > SHEET_H) {
      g.fillStyle = C.desk;
      g.fillRect(0, 0, VIEW_W, VIEW_H);
      g.save();
      applyCamera(cam);
      drawDeskGrain(view, cam.zoom);
      g.restore();
    }

    drawSheet(cam, view);

    g.save();
    applyCamera(cam);
    if (track) drawTrack(track, view, cam.zoom);
    if (track) drawContactShadows(scene, cam.zoom);
    if (track && track.start) paintStart(g, track.start[0], track.start[1], cam.zoom, 1);
    if (track && track.flag) {
      const excite = scene.mode === 'edit' || calm ? 0 : 1 - smoothstep01((fxTime - mo.flagHitT) / 1.8);
      paintFlag(g, track.flag[0], track.flag[1], cam.zoom, time, 1, excite);
    }
    if (scene.mode === 'edit' && track && track.start) paintStartArrow(g, track.start, cam.zoom);
    if (scene.ghost && scene.ghost.trail) drawGhostTrail(scene.ghost.trail, cam.zoom);
    if (scene.trail) drawTrail(scene.trail, cam.zoom);
    g.restore();

    const impact = scene.impact && !calm ? scene.impact : null;
    if (impact) drawImpactWash(impact);
    if (scene.ghost && scene.ghost.pts && scene.ghost.pts.length >= 4) drawGhostRider(scene.ghost.pts, cam, sc, time);
    drawEffects(cam, true);
    if (impact) drawImpactLines(impact, cam);

    g.save();
    applyCamera(cam);
    if (scene.rider && scene.rider.pts) {
      riderOpts.zoom = cam.zoom;
      riderOpts.crashed = !!scene.rider.crashed;
      riderOpts.time = time;
      riderOpts.squash = scene.mode === 'edit' ? 0 : squash.q;
      riderOpts.cupAngle = cup.angle;
      riderOpts.cupLift = cup.lift;
      drawRider(g, scene.rider.pts, riderOpts);
    }
    if (scene.preview) drawPreview(scene.preview, cam.zoom);
    if (scene.hint && scene.mode === 'edit') drawHints(scene.hint, cam.zoom);
    if (scene.tool) drawToolWorld(scene.tool, cam.zoom, time);
    g.restore();

    drawVignette();
    if (scene.mode === 'overview') drawOverviewFrame(cam);
    drawEffects(cam, false);
    if (scene.rider && scene.rider.pts) drawLocator(scene.rider, cam);
    drawFlagBearing(scene, cam);
    if (scene.tool) drawToolScreen(scene.tool, cam);
    g.restore();
  }

  // ---------- thumbnail ----------

  function drawThumb(g2, track, w, h) {
    w = Math.max(1, +w || 1);
    h = Math.max(1, +h || 1);
    const ui = Math.min(w / 360, h / 200); // marks are sized for the 360x200 gallery card
    g2.save();
    g2.fillStyle = C.paper;
    g2.fillRect(0, 0, w, h);
    // Ruled-paper backing.
    g2.strokeStyle = 'rgba(185, 207, 233, 0.6)';
    g2.lineWidth = 1;
    g2.beginPath();
    for (let y = 14; y < h; y += 22) {
      g2.moveTo(0, y + 0.5);
      g2.lineTo(w, y + 0.5);
    }
    g2.stroke();
    g2.strokeStyle = 'rgba(229, 139, 134, 0.6)';
    g2.beginPath();
    g2.moveTo(13.5, 0);
    g2.lineTo(13.5, h);
    g2.stroke();

    const segs = track && track.segs ? track.segs : [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const take = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s) continue;
      take(+s[0], +s[1]);
      take(+s[2], +s[3]);
    }
    const start = track && track.start;
    const flag = track && track.flag;
    const sx0 = start ? +start[0] : NaN;
    const sy0 = start ? +start[1] : NaN;
    const fx0 = flag ? +flag[0] : NaN;
    const fy0 = flag ? +flag[1] : NaN;
    take(sx0, sy0);
    take(fx0, fy0);
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = SHEET_W;
      maxY = SHEET_H;
    }
    let bw = maxX - minX;
    let bh = maxY - minY;
    if (bw < 120) {
      const c = (minX + maxX) / 2;
      minX = c - 60;
      maxX = c + 60;
      bw = 120;
    }
    if (bh < 90) {
      const c = (minY + maxY) / 2;
      minY = c - 45;
      maxY = c + 45;
      bh = 90;
    }
    // Fit the track, then widen the padding until Pip at the start and the flag fit inside too.
    const pip = 1.05 * ui; // canvas px per Pip unit: about 38 px tall on a 360x200 card
    let padL = 20 * ui;
    let padR = 14 * ui;
    let padT = 12 * ui;
    let padB = 12 * ui;
    let scale = 1;
    let ox = 0;
    let oy = 0;
    for (let pass = 0; pass < 4; pass++) {
      scale = Math.min(Math.max(1, w - padL - padR) / bw, Math.max(1, h - padT - padB) / bh);
      ox = padL + (w - padL - padR - bw * scale) / 2 - minX * scale;
      oy = padT + (h - padT - padB - bh * scale) / 2 - minY * scale;
      let grew = false;
      const need = (v, lim) => {
        if (v < lim) {
          grew = true;
          return lim - v;
        }
        return 0;
      };
      if (Number.isFinite(sx0 + sy0)) {
        padT += need(oy + sy0 * scale - 34 * pip, 3 * ui);
        padL += need(ox + sx0 * scale - 26 * pip, 3 * ui);
        padR += need(w - (ox + sx0 * scale + 14 * pip), 3 * ui);
      }
      if (Number.isFinite(fx0 + fy0)) {
        padT += need(oy + fy0 * scale - 38 * ui, 3 * ui);
        padR += need(w - (ox + fx0 * scale + 24 * ui), 3 * ui);
      }
      if (!grew) break;
    }

    g2.save();
    g2.beginPath();
    g2.rect(1, 1, w - 2, h - 2);
    g2.clip();
    g2.save();
    g2.translate(ox, oy);
    g2.scale(scale, scale);
    g2.lineCap = 'round';
    g2.lineJoin = 'round';
    const inkPath = new Path2D();
    const speedPath = new Path2D();
    const pencilPath = new Path2D();
    let ix = NaN;
    let iy = NaN;
    let qx = NaN;
    let qy = NaN;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s) continue;
      const x1 = +s[0];
      const y1 = +s[1];
      const x2 = +s[2];
      const y2 = +s[3];
      if (!Number.isFinite(x1 + y1 + x2 + y2)) continue;
      if (s[4] === 2) {
        pencilPath.moveTo(x1, y1);
        pencilPath.lineTo(x2, y2);
      } else if (s[4] === 1) {
        if (x1 !== qx || y1 !== qy) speedPath.moveTo(x1, y1);
        speedPath.lineTo(x2, y2);
        qx = x2;
        qy = y2;
      } else {
        if (x1 !== ix || y1 !== iy) inkPath.moveTo(x1, y1);
        inkPath.lineTo(x2, y2);
        ix = x2;
        iy = y2;
      }
    }
    g2.strokeStyle = C.pencil;
    g2.lineWidth = (1.9 * ui) / scale;
    g2.stroke(pencilPath);
    g2.strokeStyle = C.ink;
    g2.lineWidth = (4.4 * ui) / scale;
    g2.stroke(inkPath);
    g2.strokeStyle = C.speed;
    g2.lineWidth = (4.6 * ui) / scale;
    g2.stroke(speedPath);
    g2.restore();

    // Screen-space flag and Pip on his tray at the start.
    if (Number.isFinite(fx0 + fy0)) {
      g2.save();
      g2.translate(ox + fx0 * scale, oy + fy0 * scale);
      g2.scale(0.8 * ui, 0.8 * ui);
      paintFlag(g2, 0, 0, 1, 0.6, 1, 0);
      g2.restore();
    }
    if (Number.isFinite(sx0 + sy0)) {
      const mx = ox + sx0 * scale;
      const my = oy + sy0 * scale;
      locPts[0][0] = mx - 12 * pip;
      locPts[0][1] = my;
      locPts[1][0] = mx + 12 * pip;
      locPts[1][1] = my;
      locPts[2][0] = mx;
      locPts[2][1] = my - 10 * pip;
      locPts[3][0] = mx;
      locPts[3][1] = my - 30 * pip;
      miniOpts.unit = pip;
      miniOpts.crashed = false;
      miniOpts.cupAngle = 0;
      drawRider(g2, locPts, miniOpts);
    }
    g2.restore();

    g2.strokeStyle = 'rgba(29, 35, 64, 0.3)';
    g2.lineWidth = 1;
    g2.strokeRect(0.5, 0.5, w - 1, h - 1);
    g2.restore();
  }

  // ---------- title backdrop ----------

  function buildTitleArt() {
    const samples = [];
    for (let x = -80; x <= 1040; x += 4) {
      const y = 408 + 30 * Math.sin(x * 0.0072 + 0.9) + 12 * Math.sin(x * 0.021 + 2.3) + 5 * Math.sin(x * 0.047 + 0.4);
      samples.push([x, y]);
    }
    const cum = [0];
    let total = 0;
    for (let i = 1; i < samples.length; i++) {
      total += Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1]);
      cum.push(total);
    }
    const wavePath = new Path2D();
    wavePath.moveTo(samples[0][0], samples[0][1]);
    for (let i = 1; i < samples.length; i++) wavePath.lineTo(samples[i][0], samples[i][1]);

    const doodleA = new Path2D();
    const doodleB = new Path2D();
    const sketch = (points, seed) => {
      if (points.length < 2) return;
      for (let pass = 0; pass < 2; pass++) {
        const path = pass ? doodleB : doodleA;
        path.moveTo(points[0][0] + (hash01(seed + pass * 31) - 0.5) * 2.6, points[0][1] + (hash01(seed + pass * 31 + 1) - 0.5) * 2.6);
        for (let i = 1; i < points.length; i++) {
          const jx = (hash01(seed + i * 57 + pass * 13) - 0.5) * 2.4;
          const jy = (hash01(seed + i * 89 + pass * 17 + 3) - 0.5) * 2.4;
          path.lineTo(points[i][0] + jx, points[i][1] + jy);
        }
      }
    };

    // Star doodle.
    const star = [];
    for (let i = 0; i <= 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 === 0 ? 14 : 6;
      star.push([652 + Math.cos(a) * r, 76 + Math.sin(a) * r]);
    }
    sketch(star, 101);

    // Spiral doodle.
    const spiral = [];
    for (let a = 0; a <= Math.PI * 4.4; a += 0.28) {
      const r = 2 + a * 2.3;
      spiral.push([874 + Math.cos(a) * r * 1.15, 118 + Math.sin(a) * r * 0.85]);
    }
    sketch(spiral, 203);

    // Fish doodle (otter snack).
    const fish = [];
    for (let a = 0; a <= TAU + 0.001; a += TAU / 18) {
      fish.push([742 + Math.cos(a) * 20, 500 + Math.sin(a) * 9]);
    }
    sketch(fish, 307);
    sketch([[722, 500], [708, 491], [710, 509], [722, 500]], 311);

    return { samples, cum, total, wavePath, doodleA, doodleB, pts: [[0, 0], [0, 0], [0, 0], [0, 0]] };
  }

  function drawTitle(time) {
    const t = Number.isFinite(+time) ? +time : 0;
    if (!titleArt) titleArt = buildTitleArt();
    const art = titleArt;

    g.save();
    g.fillStyle = C.paper;
    g.fillRect(0, 0, VIEW_W, VIEW_H);
    g.strokeStyle = C.rule;
    g.lineWidth = 1;
    g.beginPath();
    for (let y = 26; y < VIEW_H; y += 32) {
      g.moveTo(0, y + 0.5);
      g.lineTo(VIEW_W, y + 0.5);
    }
    g.stroke();
    g.strokeStyle = C.margin;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(111.5, 0);
    g.lineTo(111.5, VIEW_H);
    g.stroke();

    g.save();
    g.beginPath();
    g.rect(0, 0, VIEW_W, VIEW_H);
    g.clip();

    // Coffee ring stain, bottom right.
    g.strokeStyle = 'rgba(201, 133, 60, 0.12)';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(812, 508, 26, 0, TAU);
    g.stroke();
    g.strokeStyle = 'rgba(201, 133, 60, 0.1)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(814, 507, 21, 0, TAU);
    g.stroke();

    // Pencil doodles.
    g.save();
    g.globalAlpha = 0.72;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = C.pencil;
    g.lineWidth = 1.2;
    g.stroke(art.doodleA);
    g.globalAlpha = 0.5;
    g.lineWidth = 0.75;
    g.stroke(art.doodleB);
    g.restore();

    // The big wavy ink line.
    g.strokeStyle = C.ink;
    g.lineWidth = 3.4;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke(art.wavePath);
    g.save();
    g.translate(0, -1);
    g.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    g.lineWidth = 1.1;
    g.stroke(art.wavePath);
    g.restore();
    // A couple of ink specks near the line for hand-drawn texture.
    g.fillStyle = 'rgba(29, 35, 64, 0.65)';
    for (let i = 0; i < 4; i++) {
      const idx = 40 + i * 47;
      const p = art.samples[Math.min(idx, art.samples.length - 1)];
      g.beginPath();
      g.arc(p[0] + (i % 2 ? 5 : -6), p[1] + (i % 3 ? -4 : 5), 1.1 + (i % 2) * 0.7, 0, TAU);
      g.fill();
    }

    // Pip slides along the line, looping over time.
    if (art.total > 0) {
      const u = (art.total * 0.42 + t * 88) % art.total;
      let i = 1;
      while (i < art.cum.length - 1 && art.cum[i] < u) i++;
      const p0 = art.samples[i - 1];
      const p1 = art.samples[i];
      const segLen = art.cum[i] - art.cum[i - 1] || 1;
      const f = clamp((u - art.cum[i - 1]) / segLen, 0, 1);
      const px = p0[0] + (p1[0] - p0[0]) * f;
      const py = p0[1] + (p1[1] - p0[1]) * f;
      let tx = p1[0] - p0[0];
      let ty = p1[1] - p0[1];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl;
      ty /= tl;
      const ux = ty;
      const uy = -tx;
      const bob = Math.sin(t * 6.2) * 1.3;
      // Ink speed streaks trailing behind him.
      g.strokeStyle = 'rgba(29, 35, 64, 0.3)';
      g.lineWidth = 1.6;
      g.lineCap = 'round';
      for (let k = 0; k < 3; k++) {
        const hgt = 8 + k * 13;
        const back = 34 + k * 7 + Math.sin(t * 9 + k * 2.1) * 4;
        const len = 18 + ((k * 7) % 3) * 6;
        const bx = px + ux * hgt - tx * back;
        const by = py + uy * hgt - ty * back;
        g.beginPath();
        g.moveTo(bx, by);
        g.lineTo(bx - tx * len, by - ty * len);
        g.stroke();
      }
      const pts = art.pts;
      pts[0][0] = px - tx * 18;
      pts[0][1] = py - ty * 18;
      pts[1][0] = px + tx * 18;
      pts[1][1] = py + ty * 18;
      pts[2][0] = px + ux * 15 + tx * 2;
      pts[2][1] = py + uy * 15 + ty * 2 + bob;
      pts[3][0] = px + ux * 45 + tx * 2;
      pts[3][1] = py + uy * 45 + ty * 2 + bob * 1.3;
      riderOpts.zoom = 1;
      riderOpts.crashed = false;
      riderOpts.time = t;
      riderOpts.squash = 0;
      riderOpts.cupAngle = Math.sin(t * 5.3) * 0.08;
      riderOpts.cupLift = 0;
      drawRider(g, pts, riderOpts);
    }
    g.restore();
    g.restore();
  }

  return { drawScene, event, update, drawThumb, drawTitle };
}
