// DOM builders for the overlays: toast, modals, stat card, challenge list, gallery.
import { CHALLENGES, evaluate } from './challenges.js';

export const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = id => `<svg class="ico" aria-hidden="true"><use href="#i-${id}"/></svg>`;

let toastTimer = 0;
export function toast(msg, bad = false, ms = 2800) {
  const t = $('toast');
  t.textContent = msg; t.classList.toggle('bad', bad);
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// One modal at a time. Tab stays inside the open modal; on close, focus goes back to the control that opened it when
// that was a keyboard choice (a clicked opener stays unfocused, so Enter and Space still reach the shortcuts).
let openModal = null, onModalClose = null, opener = null;
export function showModal(id, onClose) {
  if (openModal && openModal !== id) closeModal();
  if (openModal !== id) { const a = document.activeElement; opener = a && a !== document.body && !a.closest('.modal') && a.matches(':focus-visible') ? a : null; }
  openModal = id; onModalClose = onClose || null;
  const el = $(id); el.hidden = false;
  el.querySelector('input,.big,button')?.focus({ preventScroll: true });
}
export function closeModal() {
  if (!openModal) return;
  $(openModal).hidden = true; openModal = null;
  const cb = onModalClose, back = opener; onModalClose = null; opener = null; cb?.();
  // A close handler may have opened the next modal (for example back to Gallery): never pull focus out of it.
  if (!openModal && back?.isConnected && back.checkVisibility?.() && !back.disabled) back.focus({ preventScroll: true });
}
export const modalOpen = () => openModal;
document.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || !openModal) return;
  const f = [...$(openModal).querySelectorAll('button,input,textarea,[tabindex="0"]')].filter(n => !n.disabled && n.checkVisibility());
  if (!f.length) return;
  const i = f.indexOf(document.activeElement), last = f.length - 1;
  if (i < 0 || (e.shiftKey && i === 0) || (!e.shiftKey && i === last)) { e.preventDefault(); f[e.shiftKey ? last : 0].focus(); }
});

export const REASONS = {
  flag: ['Flag reached!', 'Pip made it to the flag.'],
  timeup: ['Survived the full ride!', 'Two and a half minutes on the page without a spill.'],
  crash: ['Crashed!', ''],
  stall: ['Stalled', 'Pip ran out of momentum and sat still.'],
  offpage: ['Off the page', 'Pip slid right off the sheet.'],
  invalid: ['Track has errors', 'Fix the lines below and try again.'],
};
const RANKS = ['Blot', 'Doodler', 'Sketcher', 'Draftsman', 'Calligrapher'];
// The order the card suggests the stamps in, from the one a first page can reach to the long one.
const NEXT_ORDER = ['pencil-gallery', 'fifty-flag', 'loop-and-leap', 'long-haul'];
// The crash detail in words for the player; the raw detail (with coordinates) is for the agent feedback.
const CRASH = [['head hit', 'Pip hit his head on a line.'], ['hard landing', 'A hard landing: Pip came down too fast.'], ['tray flipped', 'The tray flipped over.']];
const crashWords = d => (CRASH.find(([k]) => d?.startsWith(k)) || [0, 'Pip fell off the tray.'])[1];

const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '–');

// summary: logic summarize(); best: { time, distance, loops } before this ride; stamps: Set of ids earned before.
export function fillCard(summary, best, stamps) {
  const end = summary.end || { reason: 'invalid', detail: '' };
  const [title, sub] = REASONS[end.reason] || ['Ride over', ''];
  const card = $('card');
  card.dataset.end = end.reason; card.dataset.win = summary.result === 'win' ? '1' : '0';
  $('card-title').textContent = title;
  const t = summary.track, name = `“${t.name || 'Untitled'}”${t.author ? ` by ${t.author}` : ''}`;
  $('card-sub').innerHTML = `<span class="why">${esc(end.reason === 'crash' ? crashWords(end.detail) : sub)}</span><span title="${esc(name)}">${esc(name)}</span>`;
  const s = summary.stats;
  const isBest = (k, v) => Number.isFinite(v) && v > 0 && v > (best[k] || 0);
  const cells = [
    ['Time', `${fmt(s.time, 2)}<small> s</small>`, isBest('time', s.time)],
    ['Distance', `${Math.round(s.distance)}<small> u</small>`, isBest('distance', s.distance)],
    ['Top speed', `${Math.round(s.topSpeed)}<small> u/s</small>`, false],
    ['Airtime', `${fmt(s.airtime, 2)}<small> s</small>`, false],
    ['Loops', s.loops, isBest('loops', s.loops)],
    ['Gaps', s.gaps, false],
    ['Lines', s.lines, false],
    ['Pencil passed', s.pencilPassed, false],
  ];
  $('card-stats').innerHTML = cells.map(([k, v, b]) => `<div${b ? ' class="best"' : ''}><dt>${k}${b ? '<span class="best-flag">BEST</span>' : ''}</dt><dd>${v}</dd></div>`).join('');
  const errs = $('card-errors');
  errs.hidden = !summary.errors?.length;
  errs.innerHTML = (summary.errors || []).map(e => `<li title="${esc(e.msg)}">line ${e.line}: ${esc(e.msg)}</li>`).join('');
  const results = evaluate(summary);
  const passed = results.filter(r => r.pass).length;
  const rank = $('card-rank');
  rank.innerHTML = `<small>Rank</small>${RANKS[passed]}`; rank.dataset.tier = passed;
  // the collection after this ride, and the next stamp to go for
  const have = new Set(CHALLENGES.filter((c, i) => stamps.has(c.id) || results[i].pass).map(c => c.id));
  const next = NEXT_ORDER.find(id => !have.has(id)), nextCard = CHALLENGES.find(c => c.id === next);
  $('card-tally').textContent = `${have.size} of ${CHALLENGES.length} stamps collected` + (nextCard ? ` · next up: ${nextCard.title}` : ' · the full set!');
  $('card-challenges').innerHTML = CHALLENGES.map((c, i) => {
    const r = results[i], fresh = r.pass && !stamps.has(c.id);
    return `<li title="${esc(c.rule)}"${c.id === next ? ' class="next"' : ''}><b>${esc(c.title)}</b><span>${esc(r.detail)}</span><i class="stamp ${r.pass ? 'pass' : ''} ${fresh ? 'new' : ''}" style="animation-delay:${0.25 + i * 0.12}s">${r.pass ? 'PASS' : 'MISS'}</i></li>`;
  }).join('');
}

export function fillBriefList(onPick) {
  const ul = $('brief-list');
  ul.innerHTML = CHALLENGES.map(c => `<li data-id="${c.id}" tabindex="0" role="button" aria-pressed="false"><b>${esc(c.title)}</b><span>${esc(c.rule)}</span></li>`).join('');
  const pick = id => {
    for (const li of ul.children) {
      const on = li.dataset.id === id;
      li.classList.toggle('picked', on);
      li.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  ul.onclick = e => { const li = e.target.closest('li'); if (li) { pick(li.dataset.id); onPick(li.dataset.id); } };
  ul.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('li'); if (li) { e.preventDefault(); pick(li.dataset.id); onPick(li.dataset.id); } } };
  return pick;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// What the paste dialog found. raw: the pasted text; text: the track picked out of it ('' for none);
// res: parseTrack(text); lint: D.lint(text).lint, or null until it is ready; capped: raw was cut for extraction.
export function fillPaste({ raw, text, res, lint, capped }) {
  const box = $('paste-found');
  const note = capped ? '<p class="note">That text is very long, so only its first 256 KB were checked.</p>' : '';
  if (!raw.trim()) { box.innerHTML = note; return; }
  if (!text) { box.innerHTML = '<p class="bad"><i>no track</i>No track found in this text. A track needs a start line, like <code>start 160 300</code>.</p>' + note; return; }
  const t = res.track, n = text.split('\n').filter(l => (l = l.trim()) && l[0] !== '#').length;
  const rows = [...res.errors.map(e => ['error', e.line, e.msg]), ...(lint || []).map(l => [l.level, l.line, l.msg])];
  box.innerHTML = `<p class="${res.ok ? 'ok' : 'bad'}"><i>${res.ok ? 'ready' : 'fix first'}</i>${text.trim() === raw.trim() ? '' : 'Found in the reply: '}<b>“${esc(t.name || 'Untitled')}”</b> by ${esc(t.author || 'unknown')} · ${plural(n, 'statement')} · ${res.ok ? plural(t.segs.length, 'segment') : plural(res.errors.length, 'error')}</p>`
    + (rows.length ? `<ul>${rows.map(([k, line, msg]) => `<li class="${k}"><i>${k}</i>${line ? `line ${line}: ` : ''}${esc(msg)}</li>`).join('')}</ul>` : '') + note;
}

// Thumbnails are drawn once per entry and reused while its text is unchanged.
let thumbs = new Map();
function thumb(e, drawThumb) {
  let t = thumbs.get(e.key);
  if (!t || t.text !== e.text) {
    const cv = document.createElement('canvas');
    cv.width = 360; cv.height = 200;
    try { drawThumb(cv, e.track); } catch {}
    t = { text: e.text, cv };
  }
  return t;
}

// entries: [{ key, kind: 'bundled'|'saved', track, text, rec?: { f: reached the flag, c: cards passed }, start?: the
// starter page }]; drawThumb(canvas, track)
export function fillGallery(entries, drawThumb, handlers) {
  const list = $('gallery-list'), top = list.scrollTop, next = new Map();
  list.innerHTML = '';
  const card = e => {
    const div = document.createElement('div'), t = thumb(e, drawThumb), name = esc(e.track.name || 'Untitled'), mine = e.kind === 'saved';
    next.set(e.key, t);
    div.className = mine ? 'gal saved' : 'gal'; div.dataset.key = e.key;
    div.append(t.cv);
    div.insertAdjacentHTML('beforeend',
      `<span class="tag${e.start && !e.rec ? ' start' : ''}">${mine ? 'yours' : e.start && !e.rec ? 'start here' : 'example'}</span>${e.rec ? `<i class="mark${e.rec.f ? ' flag' : ''}" title="Ridden${e.rec.f ? ' to the flag' : ''}${e.rec.c ? `, ${e.rec.c} challenge card${e.rec.c === 1 ? '' : 's'} passed` : ''}">${e.rec.f ? 'Flag ✓' : 'Ridden'}</i>` : ''}<b title="${name}">${name}</b><small title="by ${esc(e.track.author || 'unknown')}">by ${esc(e.track.author || 'unknown')} · ${e.track.segs.length} lines</small>
       <div class="acts"><button class="load" aria-label="Load ${name}">Load</button><button class="txt" title="Download .txt" aria-label="Download ${name} as .txt">${icon('save')}</button><button class="link" title="Copy link" aria-label="Copy a link to ${name}">${icon('link')}</button>${mine ? `<button class="del" title="Delete" aria-label="Delete ${name}">${icon('trash')}</button>` : ''}</div>`);
    div.querySelector('.load').onclick = () => handlers.load(e);
    div.querySelector('.txt').onclick = () => handlers.txt(e);
    div.querySelector('.link').onclick = () => handlers.link(e);
    div.querySelector('.del')?.addEventListener('click', () => handlers.del(e));
    list.append(div);
  };
  const head = (title, n) => list.insertAdjacentHTML('beforeend', `<h3 class="gal-head">${title}<small>${n}</small></h3>`);
  const mine = entries.filter(e => e.kind === 'saved'), ex = entries.filter(e => e.kind !== 'saved').sort((a, b) => (b.start ? 1 : 0) - (a.start ? 1 : 0));
  if (mine.length) { head('Your tracks', mine.length); mine.forEach(card); }
  if (ex.length) { head('Examples', `${ex.length} · ${ex.filter(e => e.rec).length} ridden`); ex.forEach(card); }
  if (!mine.length) list.insertAdjacentHTML('beforeend', `<h3 class="gal-head">Your tracks</h3><p class="gal-empty">Nothing saved yet. Finish a ride and press <b>Save to gallery</b> on its card to keep the track here.</p>`);
  thumbs = next;
  list.scrollTop = top;
  const g = list.parentElement, edges = () => {
    g.classList.toggle('more-above', list.scrollTop > 2);
    g.classList.toggle('more-below', list.scrollTop + list.clientHeight < list.scrollHeight - 2);
  };
  list.onscroll = edges; requestAnimationFrame(edges);
}
