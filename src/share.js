// Sharing: track text <-> link fragment, .txt download/upload, clipboard with a fallback.

const enc = new TextEncoder(), dec = new TextDecoder();

function toB64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
async function pipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

// A track is at most 131072 JS chars, which never exceeds 1 MiB in UTF-8. Decompress one chunk at a time and stop
// as soon as the stream passes that bound, so a small zip-bomb link cannot expand into hundreds of megabytes.
const MAX_TRACK_CHARS = 131072, MAX_LINK_BYTES = 1048576, MAX_B64_CHARS = 2097152;
async function inflateBounded(bytes) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
  const reader = res.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_LINK_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

// "#track=z<deflate-raw base64url>" when CompressionStream exists, else "#track=p<base64url>".
export async function trackToHash(text) {
  const bytes = enc.encode(text);
  if (typeof CompressionStream === 'function') {
    try { return '#track=z' + toB64url(await pipe(bytes, new CompressionStream('deflate-raw'))); } catch {}
  }
  return '#track=p' + toB64url(bytes);
}

export async function hashToTrack(hash) {
  const m = /[#&]track=([zp])([A-Za-z0-9_-]+)/.exec(hash || '');
  if (!m || m[2].length > MAX_B64_CHARS) return null;
  try {
    const bytes = fromB64url(m[2]);
    if (bytes.length > MAX_LINK_BYTES) return null;
    let raw = null;
    if (m[1] === 'p') raw = bytes;
    else if (typeof DecompressionStream === 'function') raw = await inflateBounded(bytes);
    if (!raw) return null;
    const text = dec.decode(raw);
    return text.length <= MAX_TRACK_CHARS ? text : null;
  } catch { return null; }
}

// Inside the Android app (window.InkslideHost) the page's own address means nothing to anyone else, so links name the
// public site the app gives. Its answer is untrusted text: only an https URL counts, cut to origin + path.
export const host = globalThis.InkslideHost || null;
function pageAddress() {
  if (typeof host?.publicUrl === 'function') {
    try { const u = new URL(String(host.publicUrl())); if (u.protocol === 'https:' && u.hostname) return u.origin + u.pathname; } catch {}
  }
  return location.href.split('#')[0];
}

export async function trackLink(text) {
  return pageAddress() + await trackToHash(text);
}

export function fileName(track) {
  const base = `${track.name || 'track'}-${track.author || 'anon'}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return (base || 'inkslide-track') + '.txt';
}

// True when the browser downloaded the file; false when the Android app's file picker took it over (the app
// then reports the outcome itself).
export function downloadText(name, text) {
  if (typeof host?.saveText === 'function') { host.saveText(name, text); return false; }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

// Files from any editor: a leading BOM goes, and Windows (CRLF) or old Mac (CR) line endings become LF.
export function readTextFile(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 1048576) return reject(new Error('That file is too big for a track (1 MB maximum).'));
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
    r.onerror = () => reject(r.error || new Error('Could not read the file.'));
    r.readAsText(file);
  });
}

// Resolves true when the text reached the clipboard.
export async function copyText(text) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch {}
  try {
    const ta = document.createElement('textarea'), was = document.activeElement;
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); was?.focus?.(); return ok;
  } catch { return false; }
}
