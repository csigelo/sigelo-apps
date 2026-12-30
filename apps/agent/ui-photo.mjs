// SPDX-License-Identifier: AGPL-3.0-only
// The photo editor of the compose screen (ui.js composeEdit): before a photo goes, crop it (handles, a pinch, Rotate, Free,
// Square, Original) and draw on it (a pen in 5 colours and 3 widths, an arrow, text, an eraser that takes a mark away, Undo,
// Redo). A canvas, no dependency. The picture is read once, turned upright by its EXIF orientation where the engine did
// not, and brought down to MAX_SIDE first, so a 50 MP photo never sits whole in the page; the marks are kept as a list and
// burnt into the pixels at Done only. Done → { bytes (a JPEG), w, h }, or null when nothing changed or at Cancel: the
// original file is never written to. A picture over MAX_PIXELS is refused before it is decoded (its header's size), so a
// 20000 × 20000 file never takes 1.5 GB; a transparent one is laid on white (a JPEG has no transparency).
//
//   editPhoto({ src, name, h, t, mount, under, canvas?, decode?, alive?, square? }) → Promise<{ bytes, w, h, type } | null>
//
// square ({ round, side? }): the picture's crop (ui.js pictureSheet): the crop locked to a square, from the middle square; drag
// it, pinch it (or Zoom in, Zoom out, the arrow keys), Rotate; no drawing. The final picture shown as it will appear (round:
// a circle, a person's or a group's; else an agent's rounded square), over the photo and beside the controls. Use → the
// square (at most side pixels, 1024 by default); Skip → { skip: true } (the middle square, as it was); Cancel, Back → null.
// Use with nothing moved is Skip.
//
// h and t are ui.js's (elements, words); mount the element the editor goes into; under the screen made inert meanwhile
// (left inert at the end if it was before: its host's). alive() is asked once the picture is read, before anything is shown:
// false (the host left that screen, or locked, meanwhile) → null, nothing mounted.
// canvas(w, h) and decode(src) are the tests' (a canvas of that size; → { img, bytes }); css: does drawImage turn a picture
// by its EXIF (default: drawOrients(), a probe). onOpen({ el, st, close, finish }) once it is up: the system's Back is the
// host's (ui.js closes it through close as it closes a sheet; the editor itself takes no history entry).
// The pure parts (exifOrientation, imageSize, orientSize, orientMatrix, fitWithin, rotateRect, rotatePoint, aspectRect,
// dragHandle, pinchRect, needsOrient) are exported for the tests.

// MAX_PIXELS: 64 MP, 256 MB decoded (4 bytes a pixel): the largest picture read at all; a phone's 50 MP photo fits.
export const MAX_SIDE = 4096, MIN_CROP = 32, JPEG_Q = [0.9, 0.8, 0.7], SIZE_MAX = 16 * 2 ** 20, MAX_PIXELS = 64e6;
// The pen's colours (their names said, not shown) and widths (a share of the picture's longer side).
export const COLOURS = [['#ffffff', 'White'], ['#1d1d1b', 'Black'], ['#e53935', 'Red'], ['#fdd835', 'Yellow'], ['#1e88e5', 'Blue']];
export const WIDTHS = [['Thin', 0.006], ['Medium', 0.012], ['Thick', 0.024]];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// The arrow keys' step on the square's crop: a twentieth of its side.
const ARROWS = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] };

// ---- EXIF orientation
/** A JPEG's EXIF orientation (1 to 8), 1 where it has none or is not a JPEG. */
export function exifOrientation(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m === 0xda || m === 0xd9) break;
    if (m === 0xe1 && len >= 16 && String.fromCharCode(...b.subarray(i + 4, i + 10)) === 'Exif\0\0') {
      const t = i + 10, le = b[t] === 0x49 && b[t + 1] === 0x49;
      if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return 1;
      const u16 = (o) => (t + o + 2 <= b.length ? (le ? b[t + o] | (b[t + o + 1] << 8) : (b[t + o] << 8) | b[t + o + 1]) : 0);
      const u32 = (o) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
      const ifd = u32(4), n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (u16(e) === 0x0112) { const o = u16(e + 8); return o >= 1 && o <= 8 ? o : 1; }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}
/** A JPEG's stored size (its frame header) → { w, h }, or null. */
export function jpegSize(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 <= b.length && b[i] === 0xff) {
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: (b[i + 7] << 8) | b[i + 8], h: (b[i + 5] << 8) | b[i + 6] };
    if (m === 0xda) break;
    i += 2 + len;
  }
  return null;
}
/** A JPEG's, PNG's, GIF's or WebP's stored size from its header → { w, h }, or null (another format, or cut short). */
export function imageSize(b) {
  if (!b || b.length < 30) return jpegSize(b);
  const u32 = (o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3], le24 = (o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  const ascii = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (b[0] === 0x89 && ascii(1, 3) === 'PNG' && ascii(12, 4) === 'IHDR') return { w: u32(16), h: u32(20) };
  if (ascii(0, 4) === 'GIF8') return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const k = ascii(12, 4);
    if (k === 'VP8X') return { w: le24(24) + 1, h: le24(27) + 1 };
    if (k === 'VP8 ') return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
    if (k === 'VP8L') { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
    return null;
  }
  return jpegSize(b);
}
/** Too many pixels to read here (MAX_PIXELS)? */
export const tooBig = (s) => !!s && s.w * s.h > MAX_PIXELS;
const fail = (code) => Object.assign(new Error(code), { code });
/** The size upright: orientations 5 to 8 swap width and height. */
export const orientSize = (o, w, h) => (o >= 5 ? { w: h, h: w } : { w, h });
/** The transform [a, b, c, d, e, f] that draws the stored w × h picture upright (EXIF orientation o). */
export function orientMatrix(o, w, h) {
  return ({ 1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w] })[o] ?? [1, 0, 0, 1, 0, 0];
}
/**
 * Must the editor turn the picture itself? Engines that read EXIF (image-orientation: from-image, every current one) hand
 * it over upright already. o: the orientation; stored: the file's frame size (jpegSize); got: the decoded size; css: the
 * probe's word, does drawImage turn by EXIF (true, false), or null where it could not run. The probe's word decides: an
 * engine may report the upright size (naturalWidth) and still draw unturned, so the sizes say nothing of drawImage. Without
 * it, a swap (5 to 8) shows in the sizes; else turned by the engine, as every current one does.
 */
export function needsOrient(o, stored, got, css) {
  if (o === 1) return false;
  if (typeof css === 'boolean') return !css;
  if (o >= 5 && stored && stored.w !== stored.h) return got.w === stored.w && got.h === stored.h;
  return false;
}

// ---- Sizes, rotation, the crop rectangle
/** w × h brought down to at most max on its longer side → { w, h, k }. */
export function fitWithin(w, h, max = MAX_SIDE) {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), k };
}
/** A point of a W × H picture after a quarter turn clockwise (the picture then H × W). */
export const rotatePoint = ([x, y], W, H) => [H - y, x];
/** A rectangle of a W × H picture after a quarter turn clockwise. */
export const rotateRect = (r, W, H) => ({ x: H - (r.y + r.h), y: r.x, w: r.h, h: r.w });
/** The largest rectangle of this ratio (w / h) in a W × H picture, centred. */
export function aspectRect(W, H, ratio) {
  const w = W / H > ratio ? H * ratio : W, h = w / ratio;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
/** A rectangle that keeps a ratio, sized from an anchor corner (ax, ay; dirs: which way it grows), inside W × H. */
function fromAnchor(w, h, ratio, ax, ay, gx, gy, W, H, min) {
  const room = { w: gx > 0 ? W - ax : ax, h: gy > 0 ? H - ay : ay };
  let nw = Math.max(w, h * ratio);
  nw = Math.min(nw, room.w, room.h * ratio);
  // At least min on its shorter side (the height, past a ratio of 1), as far as the room allows.
  nw = Math.max(nw, Math.min(min * Math.max(1, ratio), room.w, room.h * ratio));
  const nh = nw / ratio;
  return { x: gx > 0 ? ax : ax - nw, y: gy > 0 ? ay : ay - nh, w: nw, h: nh };
}
/**
 * The crop rectangle r dragged by one of its handles ('nw', 'ne', 'sw', 'se', or 'move' inside it) by dx, dy picture pixels,
 * kept inside W × H, at least min a side, at the ratio when there is one.
 */
export function dragHandle(r, hd, dx, dy, W, H, ratio = null, min = MIN_CROP) {
  min = Math.min(min, W, H);
  if (hd === 'move') return { x: clamp(r.x + dx, 0, W - r.w), y: clamp(r.y + dy, 0, H - r.h), w: r.w, h: r.h };
  let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  const west = hd.includes('w'), north = hd.includes('n');
  if (west) x0 = clamp(x0 + dx, 0, x1 - min); else x1 = clamp(x1 + dx, x0 + min, W);
  if (north) y0 = clamp(y0 + dy, 0, y1 - min); else y1 = clamp(y1 + dy, y0 + min, H);
  if (!ratio) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const ax = west ? r.x + r.w : r.x, ay = north ? r.y + r.h : r.y;
  // At a ratio, the larger of the two changes (in width's units) sizes it: a drag along one side alone shrinks it too (the
  // larger side kept, it could only grow).
  const dw = x1 - x0 - r.w, dh = (y1 - y0 - r.h) * ratio, nw = r.w + (Math.abs(dw) >= Math.abs(dh) ? dw : dh);
  return fromAnchor(nw, nw / ratio, ratio, ax, ay, west ? -1 : 1, north ? -1 : 1, W, H, min);
}
/** The crop rectangle at a pinch: f times its size about its centre (fingers apart: f < 1, a closer crop), inside W × H. */
export function pinchRect(r, f, W, H, ratio = null, min = MIN_CROP) {
  min = Math.min(min, W, H);
  let w = clamp(r.w * f, min, W), h = clamp(r.h * f, min, H);
  if (ratio) {
    w = Math.min(w, h * ratio, H * ratio); h = w / ratio; if (h > H) { h = H; w = h * ratio; }
    // The short side at least min after the ratio too (a wide ratio pinched to min on its width only left a sliver).
    const short = Math.min(w, h);
    if (short < min) { w *= min / short; h *= min / short; if (w > W) { w = W; h = w / ratio; } if (h > H) { h = H; w = h * ratio; } }
  }
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  return { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
}
const whole = (r) => { const x = Math.round(r.x), y = Math.round(r.y); return { x, y, w: Math.max(1, Math.round(r.x + r.w) - x), h: Math.max(1, Math.round(r.y + r.h) - y) }; };

// ---- The marks: [{ k: 'pen' | 'arrow' | 'text', c, w, pts, text? } | { k: 'del', of: [index] }]
/** The marks still shown: every pen, arrow and text not taken away by a later eraser. → [[index, mark]] */
export function shown(ops) {
  const gone = new Set(ops.flatMap((o) => (o.k === 'del' ? o.of : [])));
  return ops.map((o, i) => [i, o]).filter(([i, o]) => o.k !== 'del' && !gone.has(i));
}
// A quarter turn clockwise, k times: the transform's a, b, c, d (exact: no sine's rounding).
const TURNS = [[1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]];
function drawMark(g, o) {
  g.strokeStyle = o.c; g.fillStyle = o.c; g.lineWidth = o.w; g.lineCap = 'round'; g.lineJoin = 'round';
  if (o.k === 'text') {
    const light = /^#(f|e|d)/i.test(o.c);
    g.font = `600 ${Math.round(o.w * 6)}px sans-serif`; g.textBaseline = 'middle';
    g.lineWidth = Math.max(1, o.w * 0.6); g.strokeStyle = light ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.55)';
    // Turned with the picture (Rotate: o.turns quarter turns): its letters about its anchor, not only the anchor moved.
    const k = (o.turns ?? 0) % 4;
    if (k) { g.save(); g.transform(...TURNS[k], o.pts[0][0], o.pts[0][1]); g.strokeText?.(o.text, 0, 0); g.fillText(o.text, 0, 0); g.restore(); return; }
    g.strokeText?.(o.text, o.pts[0][0], o.pts[0][1]);
    g.fillText(o.text, o.pts[0][0], o.pts[0][1]);
    return;
  }
  const p = o.pts;
  if (p.length === 1 || (o.k === 'arrow' && p.length < 2)) { g.beginPath(); g.arc(p[0][0], p[0][1], o.w / 2, 0, Math.PI * 2); g.fill(); return; }
  g.beginPath(); g.moveTo(p[0][0], p[0][1]);
  const end = o.k === 'arrow' ? [p[0], p.at(-1)] : p;
  for (const q of end.slice(1)) g.lineTo(q[0], q[1]);
  if (o.k === 'arrow') {
    const [a, b] = [p[0], p.at(-1)], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), len = Math.max(o.w * 4, 12);
    for (const s of [-1, 1]) { g.moveTo(b[0], b[1]); g.lineTo(b[0] - len * Math.cos(ang + s * 0.45), b[1] - len * Math.sin(ang + s * 0.45)); }
  }
  g.stroke();
}
export const drawMarks = (g, ops) => { for (const [, o] of shown(ops)) drawMark(g, o); };
/** The marks under a point (picture pixels, a reach of r): their indices. */
export function hitMarks(ops, [x, y], r) {
  const near = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l, 0, 1) : 0; return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)); };
  return shown(ops).filter(([, o]) => {
    if (o.k === 'text') {
      // In the text's own frame (its turns undone about its anchor).
      const s = o.w * 6, [tx, ty] = o.pts[0], [a, b, c, d] = TURNS[(o.turns ?? 0) % 4], dx = x - tx, dy = y - ty, lx = a * dx + b * dy, ly = c * dx + d * dy;
      return lx >= -r && lx <= s * 0.6 * o.text.length + r && Math.abs(ly) <= s / 2 + r;
    }
    const p = o.k === 'arrow' ? [o.pts[0], o.pts.at(-1)] : o.pts;
    if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= r + o.w / 2;
    for (let i = 1; i < p.length; i++) if (near(p[i - 1], p[i]) <= r + o.w / 2) return true;
    return false;
  }).map(([i]) => i);
}

// ---- The picture: read, upright, down to MAX_SIDE; turned; burnt in
const defaultCanvas = (h) => (w, ht) => h('canvas', { width: w, height: ht });
async function defaultDecode(src) {
  let bytes = null;
  try { const r = await fetch(src, { credentials: 'omit' }); if (r.ok) bytes = new Uint8Array(await r.arrayBuffer()); } catch {}
  if (tooBig(imageSize(bytes))) throw fail('big');   // before the engine decodes it whole
  const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('unreadable')); i.decoding = 'async'; i.src = src; });
  return { img, bytes };
}
// The probe: 16 × 8 stored, its left half black, EXIF 6 (a quarter turn clockwise): upright 8 × 16, black on top.
export const PROBE = 'data:image/jpeg;base64,/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAgAEAMBEgACEgADEgD/2gAMAwEAAhEDEQA/AJ/ABf4AP//Z';
let orients = null;
/**
 * Does this engine's drawImage turn a picture by its EXIF? Asked of the engine once (the probe drawn into 8 × 16: its top
 * right black only when turned), since image-orientation in CSS.supports says nothing of drawImage (WebKitGTK). Where
 * the probe cannot run: null, no word (needsOrient then reads the sizes). mkImg and mk are the tests'. → Promise<boolean | null>
 */
export async function probeOrients(mkImg = () => new Image(), mk = (w, ht) => Object.assign(globalThis.document.createElement('canvas'), { width: w, height: ht })) {
  try {
    const img = mkImg(); img.src = PROBE; await img.decode();
    const g = mk(8, 16).getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 8, 16);
    return g.getImageData(6, 2, 1, 1).data[0] < 128;
  } catch { return null; }
}
/** probeOrients, asked once a page. */
export const drawOrients = () => (orients ??= probeOrients());
/**
 * The working picture: upright, at most MAX_SIDE on its longer side → a canvas. css: the probe's word (needsOrient). Turned
 * here, it is drawn at the file's stored size (its frame header): an engine that reports the upright size but draws unturned
 * would otherwise squash it into the swapped sides.
 */
export function prepare(img, bytes, mk, css = null) {
  const got = { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  if (!got.w || !got.h) throw fail('unreadable');
  if (tooBig(got)) throw fail('big');
  const o = exifOrientation(bytes), stored = jpegSize(bytes), turn = needsOrient(o, stored, got, css);
  const src = turn && stored?.w && stored?.h ? stored : got;
  if (tooBig(src)) throw fail('big');
  const up = turn ? orientSize(o, src.w, src.h) : got, f = fitWithin(up.w, up.h);
  const cv = mk(f.w, f.h), g = cv.getContext('2d');
  if (!g) throw fail('unreadable');
  const m = turn ? orientMatrix(o, src.w, src.h) : [1, 0, 0, 1, 0, 0];
  g.setTransform(...m.map((v) => v * f.k));
  g.drawImage(img, 0, 0, src.w, src.h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}
/** The picture a quarter turn clockwise → a new canvas. */
export function turned(base, mk) {
  const W = base.width, H = base.height, cv = mk(H, W), g = cv.getContext('2d');
  g.setTransform(0, 1, -1, 0, H, 0); g.drawImage(base, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}
/** The edit burnt in: the crop of the picture with every mark → a canvas of the crop's size (at most max a side), on white (a JPEG's). */
export function bake(st, mk, max = Infinity) {
  const c = whole(st.crop), f = fitWithin(c.w, c.h, max), cv = mk(f.w, f.h), g = cv.getContext('2d'), k = f.w / c.w;
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#ffffff'; g.fillRect(0, 0, f.w, f.h);   // else a transparent PNG goes black
  g.setTransform(k, 0, 0, k, -c.x * k, -c.y * k); g.drawImage(st.base, 0, 0); drawMarks(g, st.ops); g.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}
/** The square crop moved by a step (dx, dy: shares of its side; the arrow keys) inside W × H. */
export const nudgeRect = (r, dx, dy, W, H) => dragHandle(r, 'move', dx * r.w, dy * r.h, W, H);
/** Whether the crop is the middle square of W × H still (Use then is Skip: the picture as it was). */
export const isMiddle = (r, W, H) => { const m = aspectRect(W, H, 1); return Math.abs(r.x - m.x) < 1 && Math.abs(r.y - m.y) < 1 && Math.abs(r.w - m.w) < 1; };
async function jpegOf(cv) {
  for (const q of JPEG_Q) {
    const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    if (b && b.size && b.size <= SIZE_MAX) return new Uint8Array(await b.arrayBuffer());
  }
  throw new Error('too large');
}

// ---- The screen
export async function editPhoto(o) {
  const { h, t, mount } = o, mk = o.canvas ?? defaultCanvas(h), doc = globalThis.document;
  // Every failure of the reading said in the person's words (ui.js shows the message as it is).
  let base;
  try {
    const pic = await (o.decode ?? defaultDecode)(o.src);
    base = prepare(pic.img, pic.bytes, mk, o.css ?? await drawOrients());
  } catch (e) { throw new Error(e?.code === 'big' ? t('This photo is too large to edit here.') : t('This photo can\'t be read here.')); }
  // The host gone from under it while the picture was read (Back, Send, the lock): nothing opens over another screen.
  if (o.alive && !o.alive()) { base.width = 0; base.height = 0; return null; }
  const sq = o.square ?? null, round = sq?.round !== false;
  const st = { base, crop: null, ops: [], redo: [], ratio: null, aspect: sq ? 'square' : 'free', mode: 'crop', tool: 'pen', colour: 2, width: 1, live: null, turns: 0 };
  st.crop = sq ? aspectRect(st.base.width, st.base.height, 1) : { x: 0, y: 0, w: st.base.width, h: st.base.height };
  const W = () => st.base.width, H = () => st.base.height;
  const changed = () => st.turns % 4 !== 0 || st.ops.length > 0 || whole(st.crop).w !== W() || whole(st.crop).h !== H();

  return new Promise((resolve) => {
    let done = false, view = { s: 1, ox: 0, oy: 0, R: null, dpr: 1, cw: 0, ch: 0 };
    const opener = doc?.activeElement;
    const pressed = (b, on) => { b.setAttribute('aria-pressed', on ? 'true' : 'false'); };
    const cv = h('canvas', { class: 'pe-canvas', role: 'img', 'aria-label': o.square ? t('The photo: drag the square, or use the arrow keys; plus and minus zoom') : t('The photo being edited'), 'data-pe-canvas': '', ...(o.square && { tabindex: '0' }) });
    const stage = h('div', { class: 'pe-stage' }, cv);
    const say = h('p', { class: 'pe-say', role: 'status', 'aria-live': 'polite', 'data-pe-size': '' });
    const textIn = h('input', { type: 'text', class: 'pe-text', maxlength: '80', 'aria-label': t('Text to add'), placeholder: t('Type, then tap the photo') });
    const bt = (label, fn, cls = 'pe-b', extra = {}) => h('button', { type: 'button', class: cls, onclick: fn, ...extra }, label);
    const undoB = bt(t('Undo'), () => undo(), 'pe-b'), redoB = bt(t('Redo'), () => redo(), 'pe-b');
    const doneB = bt(sq ? t('Use') : t('Done'), () => finish(), 'btn pri auto pe-done', sq ? { 'data-pe-use': '' } : {}), cancelB = bt(t('Cancel'), () => close(null), 'tb');
    // The square's (a picture): Skip keeps the middle square; Zoom in and out, a pinch's visible twin; the final picture's preview.
    const skipB = sq ? bt(t('Skip'), () => close({ skip: true }), 'tb', { 'data-pe-skip': '' }) : null;
    const zoomB = sq ? [[t('Zoom out'), 1.25, 'out'], [t('Zoom in'), 0.8, 'in']].map(([l, f, k]) => bt(l, () => zoom(f), 'pe-b', { 'data-pe-zoom': k })) : [];
    const prev = sq ? h('canvas', { class: `pe-prev${round ? ' round' : ''}`, width: 72, height: 72, role: 'img', 'aria-label': round ? t('The picture as it will show: a circle') : t('The picture as it will show: a rounded square'), 'data-pe-preview': round ? 'circle' : 'square' }) : null;
    const aspects = [['free', t('Free')], ['square', t('Square')], ['orig', t('Original')]].map(([k, l]) => { const b = bt(l, () => setAspect(k), 'pe-b', { 'data-pe-aspect': k }); return [k, b]; });
    const cropRow = h('div', { class: 'pe-row', role: 'group', 'aria-label': t('Crop') }, prev, bt(t('Rotate'), () => rotate(), 'pe-b', { 'aria-label': t('Rotate a quarter turn'), 'data-pe-rotate': '' }), sq ? zoomB : aspects.map(([, b]) => b));
    const tools = [['pen', t('Pen')], ['arrow', t('Arrow')], ['text', t('Text')], ['erase', t('Eraser')]].map(([k, l]) => [k, bt(l, () => { st.tool = k; draw(); }, 'pe-b', { 'data-pe-tool': k })]);
    const NAMES = [t('White'), t('Black'), t('Red'), t('Yellow'), t('Blue')], SIZES = [t('Thin'), t('Medium'), t('Thick')];
    const colours = COLOURS.map((_, i) => [i, h('button', { type: 'button', class: `pe-sw pe-c${i}`, 'aria-label': NAMES[i], onclick: () => { st.colour = i; if (st.tool === 'erase') st.tool = 'pen'; draw(); } })]);
    const widths = WIDTHS.map((_, i) => [i, h('button', { type: 'button', class: `pe-w pe-w${i}`, 'aria-label': SIZES[i], onclick: () => { st.width = i; if (st.tool === 'erase') st.tool = 'pen'; draw(); } }, h('span', { class: 'pe-dot' }))]);
    const drawRows = h('div', { class: 'pe-rows' },
      h('div', { class: 'pe-row', role: 'group', 'aria-label': t('Colour and width') }, colours.map(([, b]) => b), widths.map(([, b]) => b)),
      h('div', { class: 'pe-row', role: 'group', 'aria-label': t('Tools') }, tools.map(([, b]) => b)),
      h('div', { class: 'pe-row pe-textrow' }, textIn));
    const modes = [['crop', t('Crop')], ['draw', t('Draw')]].map(([k, l]) => [k, bt(l, () => { st.mode = k; draw(); }, 'pe-mode', { 'data-pe-mode': k })]);
    const panel = h('div', { class: 'pe-panel' }, cropRow, drawRows);
    const title = sq ? t('Crop your picture') : t('Edit photo');
    const el = h('div', { class: sq ? 'pe pe-sq' : 'pe', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', 'data-photo-edit': '', ...(sq && { 'data-pe-square': round ? 'circle' : 'square' }), onkeydown: (ev) => key(ev) },
      h('div', { class: 'pe-top' }, cancelB, h('h1', { class: 'sr' }, title), h('span', { class: 'pe-sp' }), ...(sq ? [skipB] : [undoB, redoB]), doneB),
      stage, say, panel, sq ? null : h('div', { class: 'pe-modes', role: 'group', 'aria-label': t('Edit photo') }, modes.map(([, b]) => b)));

    // ---- drawing the screen: the controls' state, then the picture
    function draw() {
      for (const [k, b] of modes) pressed(b, st.mode === k);
      for (const [k, b] of aspects) pressed(b, st.aspect === k);
      for (const [k, b] of tools) pressed(b, st.tool === k);
      for (const [i, b] of colours) pressed(b, st.tool !== 'erase' && st.colour === i);
      for (const [i, b] of widths) pressed(b, st.tool !== 'erase' && st.width === i);
      cropRow.hidden = st.mode !== 'crop'; drawRows.hidden = st.mode !== 'draw';
      textIn.parentNode.hidden = st.mode !== 'draw' || st.tool !== 'text';
      undoB.disabled = !st.ops.length; redoB.disabled = !st.redo.length;
      if (sq) preview();
      const c = whole(st.crop);
      say.textContent = sq ? t('Drag or pinch to choose what shows.') : st.mode === 'crop' ? t('Crop: {w} × {h}', { w: c.w, h: c.h }) : st.tool === 'text' ? t('Type the text, then tap where it goes.') : st.tool === 'erase' ? t('Touch a mark to take it away.') : t('Draw: {w} × {h}', { w: c.w, h: c.h });
      paint();
    }
    function paint() {
      // Where the picture sits on the screen (CSS pixels; the touches are read against it), then drawn where there is a canvas.
      const dpr = globalThis.devicePixelRatio || 1, cw = stage.clientWidth || 360, ch = stage.clientHeight || 420;
      const R = st.mode === 'crop' ? { x: 0, y: 0, w: W(), h: H() } : st.crop, pad = 16, s = Math.min((cw - 2 * pad) / R.w, (ch - 2 * pad) / R.h);
      view = { s, ox: (cw - R.w * s) / 2, oy: (ch - R.h * s) / 2, R, dpr, cw, ch };
      const g = cv.getContext?.('2d');
      if (!g) return;
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#111'; g.fillRect(0, 0, cv.width, cv.height);
      g.save?.();
      g.setTransform(s * dpr, 0, 0, s * dpr, (view.ox - R.x * s) * dpr, (view.oy - R.y * s) * dpr);
      if (st.mode === 'draw') { g.beginPath(); g.rect(R.x, R.y, R.w, R.h); g.clip?.(); }
      g.drawImage(st.base, 0, 0);
      drawMarks(g, st.live ? [...st.ops, st.live] : st.ops);
      g.restore?.();
      if (st.mode !== 'crop') return;
      // The crop: outside it dimmed, its frame, a grid of thirds, four corner handles.
      const c = st.crop, X = (x) => (view.ox + x * s) * dpr, Y = (y) => (view.oy + y * s) * dpr;
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = 'rgba(0,0,0,.55)';
      const [l, tp, r, b] = [X(c.x), Y(c.y), X(c.x + c.w), Y(c.y + c.h)], [L, T, Rr, B] = [X(0), Y(0), X(W()), Y(H())];
      g.fillRect(L, T, Rr - L, tp - T); g.fillRect(L, b, Rr - L, B - b); g.fillRect(L, tp, l - L, b - tp); g.fillRect(r, tp, Rr - r, b - tp);
      g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 1.5 * dpr; g.strokeRect?.(l, tp, r - l, b - tp);
      g.lineWidth = 0.75 * dpr; g.beginPath();
      for (const k of [1, 2]) { g.moveTo(l + ((r - l) * k) / 3, tp); g.lineTo(l + ((r - l) * k) / 3, b); g.moveTo(l, tp + ((b - tp) * k) / 3); g.lineTo(r, tp + ((b - tp) * k) / 3); }
      g.stroke();
      g.fillStyle = '#fff';
      const hs = 18 * dpr, th = 4 * dpr;
      for (const [x, y, sx, sy] of [[l, tp, 1, 1], [r, tp, -1, 1], [l, b, 1, -1], [r, b, -1, -1]]) { g.fillRect(sx > 0 ? x : x - hs, sy > 0 ? y : y - th, hs, th); g.fillRect(sx > 0 ? x : x - th, sy > 0 ? y : y - hs, th, hs); }
      if (sq) shapeOver(g, l, tp, r - l);
    }
    // The picture as it will show: inside the square, what the circle (or the agent's rounded square) leaves out dimmed, its edge
    // drawn; and the small preview beside the controls, at the size a page's head shows it.
    function shapeOver(g, x, y, side) {
      const rr = round ? side / 2 : side * 0.28;
      g.save?.(); g.beginPath();
      g.rect(x, y, side, side);
      if (g.roundRect) g.roundRect(x, y, side, side, rr); else if (round && g.arc) { g.moveTo(x + side, y + side / 2); g.arc(x + side / 2, y + side / 2, side / 2, 0, Math.PI * 2, true); }
      g.fillStyle = 'rgba(0,0,0,.45)'; g.fill?.('evenodd');
      g.beginPath(); if (g.roundRect) g.roundRect(x, y, side, side, rr); else if (round && g.arc) g.arc(x + side / 2, y + side / 2, side / 2, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2 * (view.dpr || 1); g.stroke?.();
      g.restore?.();
    }
    function preview() {
      const pg = prev?.getContext?.('2d');
      if (!pg) return;
      const c = st.crop, n = prev.width;
      pg.setTransform(1, 0, 0, 1, 0, 0); pg.fillStyle = '#ffffff'; pg.fillRect(0, 0, n, n);
      pg.drawImage(st.base, c.x, c.y, c.w, c.h, 0, 0, n, n);
    }

    // ---- what the buttons do
    function zoom(f) { st.crop = pinchRect(st.crop, f, W(), H(), 1); draw(); }
    const ratioNow = () => (st.aspect === 'square' ? 1 : st.aspect === 'orig' ? W() / H() : null);
    function setAspect(k) { st.aspect = k; const r = ratioNow(); if (r) st.crop = aspectRect(W(), H(), r); draw(); }
    function rotate() {
      const w0 = W(), h0 = H(), old = st.base;
      st.base = turned(old, mk); st.turns++;
      old.width = 0; old.height = 0;   // its pixels let go now (up to 64 MB), not at the next collection
      st.crop = rotateRect(st.crop, w0, h0);
      const mv = (op) => (op.pts ? { ...op, pts: op.pts.map((p) => rotatePoint(p, w0, h0)), ...(op.k === 'text' && { turns: ((op.turns ?? 0) + 1) % 4 }) } : op);
      st.ops = st.ops.map(mv); st.redo = st.redo.map(mv);
      draw();
    }
    const push = (op) => { st.ops.push(op); st.redo = []; };
    function undo() { if (st.ops.length) { st.redo.push(st.ops.pop()); draw(); } }
    function redo() { if (st.redo.length) { st.ops.push(st.redo.pop()); draw(); } }
    const unit = () => Math.max(W(), H());
    const mark = (k, pts) => ({ k, c: COLOURS[st.colour][0], w: Math.max(2, unit() * WIDTHS[st.width][1]), pts });

    // ---- touch, pen and mouse: one finger drags (a handle, the crop, a line); two pinch the crop
    const ptrs = new Map();
    let gest = null;
    const at = (ev) => { const x = ev.offsetX ?? 0, y = ev.offsetY ?? 0; return [view.R.x + (x - view.ox) / view.s, view.R.y + (y - view.oy) / view.s]; };
    function handleAt([px, py]) {
      const c = st.crop, reach = 28 / view.s;
      for (const [k, x, y] of [['nw', c.x, c.y], ['ne', c.x + c.w, c.y], ['sw', c.x, c.y + c.h], ['se', c.x + c.w, c.y + c.h]]) if (Math.abs(px - x) <= reach && Math.abs(py - y) <= reach) return k;
      return px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h ? 'move' : null;
    }
    function down(ev) {
      if (!view.R) return;
      ev.preventDefault?.();
      try { cv.setPointerCapture?.(ev.pointerId); } catch {}
      const p = at(ev);
      ptrs.set(ev.pointerId, p);
      if (st.mode === 'crop') {
        if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; gest = { k: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, c0: st.crop }; return; }
        const hd = handleAt(p);
        // The square's: a drag anywhere moves it (a pan), its corners still size it.
        gest = hd ? { k: 'crop', hd, p0: p, c0: st.crop } : sq ? { k: 'crop', hd: 'move', p0: p, c0: st.crop } : null;
        return;
      }
      if (ptrs.size > 1) { st.live = null; gest = null; return; }
      if (st.tool === 'text') {
        const text = textIn.value.trim();
        if (!text) { textIn.focus?.(); return; }
        push({ ...mark('text', [p]), w: Math.max(3, unit() * WIDTHS[st.width][1]), text }); textIn.value = ''; draw(); return;
      }
      if (st.tool === 'erase') { gest = { k: 'erase', hit: new Set(hitMarks(st.ops, p, unit() * 0.02)) }; return; }
      st.live = mark(st.tool, [p]); gest = { k: 'line' }; paint();
    }
    function move(ev) {
      if (!ptrs.has(ev.pointerId) || !gest) return;
      const p = at(ev);
      ptrs.set(ev.pointerId, p);
      if (gest.k === 'pinch') { const [a, b] = [...ptrs.values()]; st.crop = pinchRect(gest.c0, gest.d0 / (Math.hypot(a[0] - b[0], a[1] - b[1]) || 1), W(), H(), ratioNow()); draw(); return; }
      if (gest.k === 'crop') { st.crop = dragHandle(gest.c0, gest.hd, p[0] - gest.p0[0], p[1] - gest.p0[1], W(), H(), ratioNow()); draw(); return; }
      if (gest.k === 'erase') { for (const i of hitMarks(st.ops, p, unit() * 0.02)) gest.hit.add(i); return; }
      if (gest.k === 'line') { if (st.live.k === 'arrow') st.live.pts = [st.live.pts[0], p]; else st.live.pts.push(p); paint(); }
    }
    function up(ev) {
      if (!ptrs.delete(ev.pointerId)) return;
      if (gest?.k === 'line' && st.live) { push(st.live); st.live = null; }
      if (gest?.k === 'erase' && gest.hit.size) push({ k: 'del', of: [...gest.hit] });
      if (ptrs.size === 0 || gest?.k === 'pinch') gest = null;
      draw();
    }
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    for (const e of ['pointerup', 'pointercancel']) cv.addEventListener(e, up);
    textIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault?.(); });

    function key(ev) {
      const mod = ev.ctrlKey || ev.metaKey, k = String(ev.key ?? '').toLowerCase();
      if (ev.key === 'Escape') { if (ev.target === textIn) return; ev.preventDefault?.(); close(null); }   // typing: a keyboard's Escape never throws the marks away
      else if (mod && k === 'z' && !ev.shiftKey && ev.target !== textIn) { ev.preventDefault?.(); undo(); }
      else if (mod && ((k === 'z' && ev.shiftKey) || k === 'y') && ev.target !== textIn) { ev.preventDefault?.(); redo(); }
      // The square's crop by the keyboard (on the photo): the arrows move it, + and - zoom.
      else if (sq && ev.target === cv && ARROWS[ev.key]) { ev.preventDefault?.(); st.crop = nudgeRect(st.crop, ...ARROWS[ev.key], W(), H()); draw(); }
      else if (sq && ev.target === cv && (ev.key === '+' || ev.key === '=' || ev.key === '-')) { ev.preventDefault?.(); zoom(ev.key === '-' ? 1.25 : 0.8); }
    }
    const onResize = () => paint();
    function close(v) {
      if (done) return;
      done = true;
      globalThis.removeEventListener?.('resize', onResize);
      el.remove();
      if (inertHere) o.under?.removeAttribute?.('inert');   // only what this editor set: the host's own lock stays
      // The working picture let go now (up to 64 MB at MAX_SIDE), not at the next collection.
      st.base.width = 0; st.base.height = 0;
      try { opener?.focus?.(); } catch {}
      resolve(v);
    }
    async function finish() {
      if (done) return;
      // The square untouched (the middle one, upright): Skip's, the picture as it was.
      if (sq && st.turns % 4 === 0 && isMiddle(st.crop, W(), H())) { close({ skip: true }); return; }
      if (!sq && !changed()) { close(null); return; }
      doneB.disabled = true; doneB.textContent = t('Saving…');
      let out = null;
      try {
        out = bake(st, mk, sq ? sq.side ?? 1024 : Infinity);
        const bytes = await jpegOf(out), w = out.width, ht = out.height;
        out.width = 0; out.height = 0;   // the baked canvas let go as well
        close({ bytes, w, h: ht, type: 'image/jpeg' });
      } catch {
        if (out) { out.width = 0; out.height = 0; }
        doneB.disabled = false; doneB.textContent = sq ? t('Use') : t('Done');
        say.textContent = t('This edit could not be saved. Try a smaller crop.');
      }
    }
    const inertHere = !!o.under && o.under.getAttribute?.('inert') == null;
    if (inertHere) o.under.setAttribute?.('inert', '');
    mount.append(el);
    globalThis.addEventListener?.('resize', onResize);
    draw();
    el.focus?.();
    o.onOpen?.({ el, st, close, finish });
  });
}
