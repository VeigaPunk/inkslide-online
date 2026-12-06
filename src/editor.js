// Inkslide track editor: tools, line types, undo/redo. Works in world units; the client converts pointers.
// The editor's track object has the same shape as logic.js tracks, so serialisation is shared with the rules.

export const TOOLS = ['pencil', 'line', 'eraser', 'start', 'flag', 'pan'];
export const TYPES = ['ink', 'speed', 'pencil'];
const MAX_UNDO = 120;
const FLAG_GAP = 100;   // logic.js rejects a flag closer than this to the start
const MAX_SEG = 3000;   // logic.js segment length cap
const SNAP_PX = 10;     // endpoint magnet radius, screen px
const ERASER_PX = 14;   // eraser radius, screen px
const TOL_PX = 0.6;     // freehand simplification: max drift of the hand path from a committed line, screen px
const MIN_PX = 5;       // shortest freehand line, screen px
const r1 = v => Math.round(v * 10) / 10;

export function createEditor({ sheet, maxLines, onChange, onLimit }) {
  const ed = {
    tool: 'pencil', type: 0,
    track: blank(),
    undoStack: [], redoStack: [],
    stroke: null,          // active gesture
    cursor: null,          // { x, y } world
    zoom: 1,
    eraserRadius: ERASER_PX,
    reach: 1,              // 1 for a mouse or pen; larger for a finger, which covers what it aims at
  };

  function blank() { return { name: 'Untitled', author: '', start: [160, 300, 2, 0], flag: null, segs: [] }; }
  const fix = (x, y) => [r1(Math.min(sheet.w, Math.max(0, x))), r1(Math.min(sheet.h, Math.max(0, y)))];

  function snapshot() { const t = ed.track; return { start: t.start.slice(), flag: t.flag && t.flag.slice(), segs: t.segs.slice() }; }
  function restore(s) { ed.track.start = s.start; ed.track.flag = s.flag; ed.track.segs = s.segs; }
  function push(snap) { ed.undoStack.push(snap); if (ed.undoStack.length > MAX_UNDO) ed.undoStack.shift(); ed.redoStack.length = 0; }
  function changed() { onChange?.(ed.track); }
  // A gesture takes its undo snapshot up front but only spends it on its first real change,
  // so a click that does nothing neither adds an empty undo step nor wipes the redo stack.
  function touch(s) { if (!s.dirty) { s.dirty = true; push(s.before); } }

  // Nearest existing endpoint within the magnet radius, returned exactly as stored so joints have no seam.
  function snapPoint(x, y, zoom, skip = 0) {
    const segs = ed.track.segs, n = segs.length - skip;
    let best = null, bd = (SNAP_PX * ed.reach / zoom) ** 2;
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      for (let k = 0; k < 4; k += 2) { const d = (s[k] - x) ** 2 + (s[k + 1] - y) ** 2; if (d < bd) { bd = d; best = [s[k], s[k + 1]]; } }
    }
    return best;
  }

  // a, b: fixed points. Lines over the 3000 cap are split, never dropped.
  function addSeg(s, a, b) {
    const len = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
    if (len < 1) return false;
    if (len > MAX_SEG) { const m = fix((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); return addSeg(s, a, m) + addSeg(s, m, b) > 0; }
    if (ed.track.segs.length >= maxLines) { if (!s.limited) { s.limited = true; onLimit?.(); } return false; }
    touch(s);
    ed.track.segs.push([a[0], a[1], b[0], b[1], ed.type]);
    s.made++;
    return true;
  }

  function distToSeg(px, py, s) {
    const dx = s[2] - s[0], dy = s[3] - s[1], l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - s[0]) * dx + (py - s[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = s[0] + dx * t - px, cy = s[1] + dy * t - py;
    return Math.sqrt(cx * cx + cy * cy);
  }
  const under = (x, y, r) => ed.track.segs.filter(s => distToSeg(x, y, s) <= r);

  // Rub along the swept path, so a fast flick does not skip lines between pointer samples.
  function eraseTo(s, x, y, r) {
    const n = Math.max(1, Math.ceil(Math.sqrt((x - s.x) ** 2 + (y - s.y) ** 2) / (r * 0.7)));
    const before = ed.track.segs.length;
    let segs = ed.track.segs;
    for (let i = 1; i <= n; i++) { const px = s.x + (x - s.x) * i / n, py = s.y + (y - s.y) * i / n; segs = segs.filter(q => distToSeg(px, py, q) > r); }
    if (segs.length === before) return false;
    touch(s); ed.track.segs = segs; return true;
  }

  // How far the hand path strays from the line a-b (distance to the segment, so hairpins count too).
  const drift = (p, a, b) => distToSeg(p[0], p[1], [a[0], a[1], b[0], b[1]]);
  // Ramer-Douglas-Peucker over the unsent tail of a freehand stroke.
  function simplify(pts, tol) {
    const a = pts[0], b = pts[pts.length - 1];
    let worst = 0, at = 0;
    for (let i = 1; i < pts.length - 1; i++) { const d = drift(pts[i], a, b); if (d > worst) { worst = d; at = i; } }
    if (worst <= tol) return [a, b];
    return simplify(pts.slice(0, at + 1), tol).concat(simplify(pts.slice(at), tol).slice(1));
  }

  function placeStart(p) {
    if (ed.track.flag && (p[0] - ed.track.flag[0]) ** 2 + (p[1] - ed.track.flag[1]) ** 2 < FLAG_GAP * FLAG_GAP) return false;
    const s = ed.track.start; ed.track.start = [p[0], p[1], s[2] ?? 2, s[3] ?? 0]; return true;
  }
  function placeFlag(p) {
    if ((p[0] - ed.track.start[0]) ** 2 + (p[1] - ed.track.start[1]) ** 2 < FLAG_GAP * FLAG_GAP) return false;
    ed.track.flag = p; return true;
  }

  return {
    get tool() { return ed.tool; },
    get type() { return ed.type; },
    get track() { return ed.track; },
    get busy() { return !!ed.stroke; },
    canUndo: () => ed.undoStack.length > 0,
    canRedo: () => ed.redoStack.length > 0,
    setTool(t) { if (TOOLS.includes(t)) ed.tool = t; },
    setType(i) { if (i >= 0 && i <= 2) ed.type = i; },

    // How far the eraser and the endpoint magnet reach, as a multiple of their mouse sizes.
    setReach(k) { ed.reach = k; ed.eraserRadius = ERASER_PX * k; },
    // zoom: current camera zoom, so stroke sampling, magnets and eraser size stay constant on screen
    down(x, y, zoom) {
      ed.cursor = { x, y }; ed.zoom = zoom;
      const tool = ed.tool;
      if (tool === 'pan') return;
      const s = ed.stroke = { tool, before: snapshot(), dirty: false, made: 0, x, y, zoom };
      if (tool === 'start' || tool === 'flag') {
        const f = ed.track.flag;
        // grabbing the flag: a drag moves it, a click without moving removes it (decided in move and up)
        if (tool === 'flag' && f && Math.abs(f[0] - x) < 28 / zoom && Math.abs(f[1] - y) < 40 / zoom) { s.grab = [f[0] - x, f[1] - y]; return 'flag'; }
        if (!(tool === 'start' ? placeStart : placeFlag)(fix(x, y))) return 'blocked';
        touch(s); changed(); return tool;
      }
      if (tool === 'eraser') { if (eraseTo(s, x, y, ed.eraserRadius / zoom)) { changed(); return 'erase'; } return tool; }
      const a = snapPoint(x, y, zoom) || fix(x, y);
      s.a = a; s.x = a[0]; s.y = a[1];
      s.pts = [];            // pencil: smoothed hand path since the last committed point s.a
      s.sx = x; s.sy = y;    // pencil: smoothed pointer
      return tool;
    },
    move(x, y, zoom) {
      ed.cursor = { x, y }; ed.zoom = zoom;
      const s = ed.stroke; if (!s) return null;
      if (s.grab) {
        if (!s.moved && Math.abs(x - s.x) < 4 / zoom && Math.abs(y - s.y) < 4 / zoom) return null;
        s.moved = true;
        if (placeFlag(fix(x + s.grab[0], y + s.grab[1]))) { touch(s); changed(); }
        return null;
      }
      if (s.tool === 'start' || s.tool === 'flag') {
        if ((s.tool === 'start' ? placeStart : placeFlag)(fix(x, y))) { touch(s); changed(); }
        return null;
      }
      if (s.tool === 'eraser') { const hit = eraseTo(s, x, y, ed.eraserRadius / zoom); s.x = x; s.y = y; if (hit) { changed(); return 'erase'; } return null; }
      s.x = x; s.y = y; s.zoom = zoom;
      if (s.tool !== 'pencil') return null;
      // light smoothing takes the tremor out of the hand; simplification then keeps a line only where the path bends
      s.sx += (x - s.sx) * 0.55; s.sy += (y - s.sy) * 0.55;
      const p = [s.sx, s.sy], a = s.a, len = Math.sqrt((p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2);
      if (len < MIN_PX / zoom) return null;
      const tol = TOL_PX / zoom;
      let bent = len > Math.min(MAX_SEG, 900 / zoom);
      for (let i = 0; !bent && i < s.pts.length; i++) bent = drift(s.pts[i], a, p) > tol;
      let made = null;
      if (bent && s.pts.length) {
        const b = fix(...s.pts[s.pts.length - 1]);
        if (addSeg(s, a, b)) { s.a = b; s.pts = []; changed(); made = 'draw'; }
      }
      s.pts.push(p);
      return made;
    },
    up(x, y, zoom, snap) {
      const s = ed.stroke; ed.stroke = null; if (!s) return null;
      if (s.grab && !s.moved) { touch(s); ed.track.flag = null; changed(); return 'unflag'; }
      const before = s.made;
      if (s.tool === 'pencil') {
        const end = snapPoint(x, y, zoom, s.made) || fix(x, y);
        const pts = simplify([s.a, ...s.pts, end], TOL_PX / zoom);
        for (let i = 1; i < pts.length; i++) { const q = i === pts.length - 1 ? end : fix(...pts[i]); if (addSeg(s, s.a, q)) s.a = q; }
      } else if (s.tool === 'line') {
        const end = snap ? fix(...snapAngle(s.a[0], s.a[1], x, y)) : snapPoint(x, y, zoom) || fix(x, y);
        addSeg(s, s.a, end);
      }
      if (s.dirty) changed();
      return s.made > before ? 'draw' : null;
    },
    cancel() { const s = ed.stroke; ed.stroke = null; if (s?.dirty) { ed.undoStack.pop(); restore(s.before); changed(); } },
    hover(x, y, zoom) { ed.cursor = { x, y }; if (zoom) ed.zoom = zoom; },
    leave() { ed.cursor = null; },

    undo() { if (!ed.undoStack.length) return false; ed.redoStack.push(snapshot()); restore(ed.undoStack.pop()); changed(); return true; },
    redo() { if (!ed.redoStack.length) return false; ed.undoStack.push(snapshot()); restore(ed.redoStack.pop()); changed(); return true; },
    clear() { push(snapshot()); ed.track.segs = []; ed.track.flag = null; changed(); },
    load(track) { ed.track = { name: track.name || 'Untitled', author: track.author || '', start: track.start.slice(), flag: track.flag && track.flag.slice(), segs: track.segs.map(s => s.slice()) }; ed.undoStack.length = 0; ed.redoStack.length = 0; ed.stroke = null; changed(); },
    setMeta(name, author) { ed.track.name = name; ed.track.author = author; changed(); },

    // what the renderer needs: cursor and rubber band preview
    toolView(zoom) {
      if (!ed.cursor) return null;
      return { kind: ed.tool, x: ed.cursor.x, y: ed.cursor.y, r: ed.eraserRadius / zoom };
    },
    preview(snap) {
      const s = ed.stroke;
      if (!s || (s.tool !== 'line' && s.tool !== 'pencil')) return null;
      if (s.tool === 'pencil') return s.pts.length ? [s.a[0], s.a[1], s.sx, s.sy, ed.type] : null;
      const [ex, ey] = snap ? snapAngle(s.a[0], s.a[1], s.x, s.y) : snapPoint(s.x, s.y, s.zoom) || [s.x, s.y];
      return [s.a[0], s.a[1], ex, ey, ed.type];
    },
    // overlay hints for the renderer, in world units: the lines the eraser would take, or the endpoint a line would join
    hint(snap) {
      const c = ed.cursor, s = ed.stroke; if (!c) return null;
      if (ed.tool === 'eraser') { const erase = under(c.x, c.y, ed.eraserRadius / ed.zoom); return erase.length ? { erase } : null; }
      if (ed.tool !== 'pencil' && ed.tool !== 'line') return null;
      if (s && s.tool === 'line' && snap) return null;
      const joint = snapPoint(c.x, c.y, ed.zoom, s ? s.made : 0);
      return joint ? { joint } : null;
    },
  };
}

// Shift-snap to 15 degree steps (cosmetic input helper; trig is fine on the client side).
function snapAngle(x0, y0, x, y) {
  const dx = x - x0, dy = y - y0, len = Math.sqrt(dx * dx + dy * dy);
  const step = Math.PI / 12, a = Math.round(Math.atan2(dy, dx) / step) * step;
  return [x0 + Math.cos(a) * len, y0 + Math.sin(a) * len];
}
