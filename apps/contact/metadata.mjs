// SPDX-License-Identifier: AGPL-3.0-only
// Metadata on send: what a photo, a video, an audio file or a document says about where, when and with what it was made,
// found and removed on this device before the file is encrypted and sent (never on the relay, which sees only ciphertext).
// Pure JavaScript, byte level, no dependency: the same module runs in the page (the phone app, over the shell's big-file
// bridge: apps/contact/page.mjs) and on Node (transfer-node.mjs, carrier.mjs sendFile).
//
//   inspect(reader, { name, max }) → { kind, state, found, partial }    what removal would take out (nothing written)
//   clean(reader, write, { name, max }) → the same, and when state is 'found' the cleaned file written in order to write(bytes)
//   cleanBytes(bytes, { name, max }) → { bytes, kind, state, found, partial }   bytes: the cleaned copy, or the same array
//   mayHave(name, type) → true for a type that may carry metadata (the attachment strip's line shows for it)
//   bytesReader(bytes), buffered(reader): a reader is { size, read(offset, length) → Promise<Uint8Array> } (shorter at the end)
//
// kind: jpeg, png, webp, heif, tiff, mp4, pdf, office, zip, mp3, flac, ogg, or null (not known here).
// state: 'found' (removable: found lists what), 'none' (nothing found), 'cannot' (a known kind this cannot clean safely, or
// damaged), 'encrypted' (an encrypted PDF: kept as is), 'too_large' (a kind read whole here over max), 'unknown' (not a
// kind known here: kept as is). found: CATS in that order. partial: something found could not be removed (a PDF's Info
// dictionary inside a compressed object stream: the state is cannot then).
//
// Per kind, what goes (and why the rest stays):
//   jpeg   APP1 (Exif with GPS, camera, dates and its thumbnail; XMP), APP12, APP13 (IPTC, Photoshop), COM, the MPF APP2 and
//          whatever follows the end of the picture (extra images, a motion photo's video). APP2 ICC_PROFILE stays: it tells
//          the viewer which colours the numbers mean; without it a wide-gamut (Display P3) photo shows washed out. A photo
//          turned by its Exif orientation gets a 34-byte Exif with that tag alone, so it still shows upright.
//   png    tEXt, iTXt, zTXt, eXIf, tIME and whatever follows IEND; iCCP stays (colours).
//   webp   EXIF and XMP chunks; the VP8X flags and the RIFF size rewritten; ICCP stays.
//   heif   (HEIC, AVIF) in place: the Exif item rewritten as an empty Exif (no tags) and the XMP item as an empty packet,
//          both padded to their length, so no offset in the file moves (a box rewrite would have to redo iloc for every
//          picture tile). No re-encoding.
//   tiff   in place: the metadata tags taken out of each IFD (the IFD rewritten shorter), their values and the Exif, GPS and
//          Interop IFDs zeroed; nothing moves. Read whole: at most max.
//   mp4    (MP4, MOV, 3GP, M4A) udta and meta boxes at the top level, in moov and in each trak (© tags, GPS ©xyz,
//          com.apple.quicktime.location.ISO6709, keys, ilst), the XMP uuid box; the creation and modification times of
//          mvhd, tkhd and mdhd set to 0 (unknown). mdat is never read or changed: box sizes are rewritten and every stco
//          and co64 chunk offset moved by what went before it. A fragmented file (moof) is not cleaned; what its
//          udta, meta and times hold is still named in found. A timed metadata track (GoPro gpmd, camm, a drone's
//          telemetry: samples in mdat, often GPS) is not cleaned either: location found, state cannot.
//   pdf    in place, same length, so the xref stays valid: the Info dictionaries emptied, every XMP Metadata stream blanked
//          and its filter dropped, every /Metadata reference blanked. Encrypted: kept as is. Read whole: at most max.
//   office (DOCX, XLSX, PPTX) docProps/core.xml and app.xml reduced to their empty valid form; docProps/custom.xml removed with
//          its entries in [Content_Types].xml and _rels/.rels; the archive comment dropped; other entries copied byte for
//          byte. ZIP64: not cleaned.
//   mp3    ID3v2 tags at the start, an APE tag and ID3v1 at the end.
//   flac   VORBIS_COMMENT and PICTURE blocks (and an ID3v2 before fLaC).
//   ogg    (Vorbis, Opus) the comment header emptied (its vendor kept); its pages rebuilt and the following pages
//          renumbered, each page's CRC computed again.
// Streaming: jpeg, png, webp, heif, mp4, office, mp3, flac and ogg are walked through the reader and written piece by piece
// (a file of any size); tiff and pdf are read whole and refused over max (too_large), as is an mp4 whose moov is over it.

export const BIG = 64 * 2 ** 20;
const WIN = 1 << 20;
/** What metadata says, in the order a line names it (the first ones matter most). */
export const CATS = ['location', 'camera', 'date', 'author', 'software', 'title', 'comment', 'thumbnail', 'cover', 'other'];

class Bad extends Error {}
const bad = (why) => { throw new Bad(why); };
const enc = new TextEncoder();
const ascii = (b, o = 0, n = b.length - o) => { let s = ''; for (let i = o; i < o + n && i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
const be16 = (b, o) => (b[o] << 8) | b[o + 1];
const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const le16 = (b, o) => b[o] | (b[o + 1] << 8);
const le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const cat = (parts) => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const put32 = (b, o, v) => { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; };
const putLe16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; };
const putLe32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };

/** A reader over bytes in memory. */
export const bytesReader = (b) => ({ size: b.length, read: async (o, n) => b.subarray(o, Math.min(b.length, o + n)) });
/** A reader whose small reads come from one window of win bytes (the app's bridge: one call a window, not a header). */
export function buffered(r, win = WIN) {
  let at = -1, buf = null;
  return {
    size: r.size,
    async read(o, n) {
      n = Math.max(0, Math.min(n, r.size - o));
      if (n === 0) return new Uint8Array(0);
      if (buf && o >= at && o + n <= at + buf.length) return buf.subarray(o - at, o - at + n);
      if (n > win) return r.read(o, n);
      buf = await r.read(o, Math.min(win, r.size - o)); at = o;
      return buf.subarray(0, n);
    },
  };
}
async function readExact(r, o, n) { const b = await r.read(o, n); if (b.length !== n) bad('cut short'); return b; }

// ---- plans: what the cleaned file is, as pieces: a Uint8Array (new bytes), [offset, length] (copied from the source) or
// [offset, length, map] (copied, map(bytes) → as many bytes). Edits on the source: { off, len (bytes taken), bytes (put) }.
function editPlan(size, edits) {
  const plan = [];
  let at = 0;
  for (const e of [...edits].sort((a, b) => a.off - b.off)) {
    if (e.off < at) bad('edits overlap');
    if (e.off > at) plan.push([at, e.off - at]);
    if (e.bytes?.length) plan.push(e.bytes);
    at = e.off + e.len;
  }
  if (at < size) plan.push([at, size - at]);
  return plan;
}
const planSize = (plan) => plan.reduce((a, p) => a + (p instanceof Uint8Array ? p.length : p[1]), 0);
async function emit(r, plan, write) {
  for (const p of plan) {
    if (p instanceof Uint8Array) { if (p.length) await write(p); continue; }
    const [off, len, map] = p;
    if (map) { await write(map(Uint8Array.from(await readExact(r, off, len)))); continue; }
    for (let o = 0; o < len; o += WIN) await write(await readExact(r, off + o, Math.min(WIN, len - o)));
  }
}

const sorted = (set) => CATS.filter((c) => set.has(c));

// ---- XMP and TIFF/Exif: shared by jpeg, png, webp, heif, tiff
/**
 * The kinds of detail an XMP packet holds (its text), for the line only: a packet is removed whatever this finds (a
 * property may be an element or an attribute of rdf:Description). Empty (nothing but the packet's frame): no kind.
 */
function xmpCats(text, out = new Set()) {
  const bare = text.replace(/<\?xpacket[^>]*\?>|xmlns:[\w.-]+\s*=\s*("[^"]*"|'[^']*')|(rdf:about|x:xmptk|rdf:parseType)\s*=\s*("[^"]*"|'[^']*')|<\/?(x:xmpmeta|rdf:RDF|rdf:Description)\b|\/?>/g, '');
  if (!/[A-Za-z][\w.-]*:[A-Za-z]/.test(bare)) return out;
  const has = (re) => re.test(text);
  if (has(/exif:GPS|GPSLatitude|GPSLongitude|Iptc4xmpCore:Location|photoshop:City|photoshop:Country|Iptc4xmpExt:LocationShown/)) out.add('location');
  if (has(/tiff:Make|tiff:Model|exifEX:Lens|aux:Lens|aux:SerialNumber|exifEX:BodySerialNumber/)) out.add('camera');
  if (has(/xmp:CreateDate|xmp:ModifyDate|xmp:MetadataDate|photoshop:DateCreated|exif:DateTimeOriginal/)) out.add('date');
  if (has(/dc:creator|dc:rights|photoshop:AuthorsPosition|xmpRights|pdf:Author/)) out.add('author');
  if (has(/xmp:CreatorTool|pdf:Producer|tiff:Software|xmpMM:History|stEvt:softwareAgent/)) out.add('software');
  if (has(/dc:title/)) out.add('title');
  if (has(/dc:description|dc:subject|pdf:Keywords|exif:UserComment/)) out.add('comment');
  if (has(/xmpGImg:image|xapGImg:image/)) out.add('thumbnail');
  out.add('other');
  return out;
}
/** A block that goes whatever it holds: its kinds, else 'other' (so the file is cleaned and the line says something). */
const xmpOr = (text, found) => { const n = found.size, c = xmpCats(text, found); if (c.size === n) found.add('other'); };
const TSZ = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
// TIFF/Exif tags and what they say (IFD0's; an Exif IFD's other tags are the camera's settings).
const TAG = { 0x010e: 'comment', 0x010f: 'camera', 0x0110: 'camera', 0x0131: 'software', 0x0132: 'date', 0x013b: 'author', 0x013c: 'software',
  0x8298: 'author', 0x9003: 'date', 0x9004: 'date', 0x9010: 'date', 0x9011: 'date', 0x9012: 'date', 0x9286: 'comment', 0x927c: 'camera',
  0xa420: 'other', 0xa430: 'author', 0xa431: 'camera', 0xa432: 'camera', 0xa433: 'camera', 0xa434: 'camera', 0xa435: 'camera',
  0x9c9b: 'title', 0x9c9c: 'comment', 0x9c9d: 'author', 0x9c9e: 'comment', 0x9c9f: 'comment', 0x02bc: 'other', 0x83bb: 'other', 0x8649: 'other' };
// IFD0 tags that only say how the picture is laid out (sizes, resolution, sampling): nothing about who, where or when.
const EXIF_LAYOUT = new Set([0x0100, 0x0101, 0x0102, 0x0103, 0x0106, 0x0112, 0x0115, 0x011a, 0x011b, 0x011c, 0x0128, 0x0201, 0x0202, 0x0211, 0x0212, 0x0213, 0x0214]);
const EXIF_IFD = 0x8769, GPS_IFD = 0x8825, INTEROP_IFD = 0xa005;
/** A TIFF structure (b, from t: 'II' or 'MM') → { le, u16, u32, ifd(off) → { n, entries: [{ tag, type, count, size, val, at }] } }. */
function tiffOf(b, t = 0) {
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) bad('not TIFF');
  const u16 = (o) => { if (t + o + 2 > b.length || o < 0) bad('outside'); return le ? le16(b, t + o) : be16(b, t + o); };
  const u32 = (o) => { if (t + o + 4 > b.length || o < 0) bad('outside'); return le ? le32(b, t + o) : be32(b, t + o); };
  if (u16(2) !== 42) bad('not TIFF (BigTIFF or other)');
  const ifd = (off) => {
    const n = u16(off), entries = [];
    if (off + 2 + n * 12 + 4 > b.length - t) bad('IFD outside');
    for (let k = 0; k < n; k++) {
      const at = off + 2 + k * 12, type = u16(at + 2), count = u32(at + 4), size = (TSZ[type] ?? 1) * count;
      entries.push({ tag: u16(at), type, count, size, val: size > 4 ? u32(at + 8) : at + 8, at });
    }
    return { n, entries, next: u32(off + 2 + n * 12) };
  };
  return { le, u16, u32, ifd, first: u32(4) };
}
/** What an Exif/TIFF block says (b from t: the TIFF header) → { cats: Set, orientation }. */
function exifInfo(b, t = 0) {
  const out = new Set();
  let orientation = 1;
  const T = tiffOf(b, t), seen = new Set();
  const walk = (off, depth, inExif) => {
    if (!off || seen.has(off) || depth > 4) return;
    seen.add(off);
    const d = T.ifd(off);
    for (const e of d.entries) {
      if (e.tag === 0x0112 && depth === 0) { orientation = T.u16(e.at + 8); continue; }
      if (e.tag === EXIF_IFD) { walk(T.u32(e.at + 8), depth + 1, true); continue; }
      if (e.tag === INTEROP_IFD) continue;
      if (e.tag === GPS_IFD) { const g = T.ifd(T.u32(e.at + 8)); out.add(g.entries.some((x) => x.tag >= 1 && x.tag <= 6 || x.tag === 0x1d) ? 'location' : 'other'); continue; }
      if (TAG[e.tag]) out.add(TAG[e.tag]);
      else if (inExif) out.add('camera');
      else if (!EXIF_LAYOUT.has(e.tag)) out.add('other');   // DocumentName, a camera's serial, anything not the layout
    }
    if (depth === 0 && d.next) { out.add('thumbnail'); }
  };
  walk(T.first, 0, false);
  return { cats: out, orientation: orientation >= 1 && orientation <= 8 ? orientation : 1 };
}
// IPTC (APP13 8BIM 0x0404): 1C 02 tag records.
function iptcCats(d, out) {
  const map = { 80: 'author', 122: 'author', 116: 'author', 55: 'date', 60: 'date', 62: 'date', 63: 'date', 90: 'location', 92: 'location', 95: 'location', 100: 'location', 101: 'location', 5: 'title', 105: 'title', 120: 'comment', 25: 'comment' };
  for (let i = 0; i + 4 < d.length; i++) if (d[i] === 0x1c && d[i + 1] === 2 && map[d[i + 2]]) out.add(map[d[i + 2]]);
  out.add('other');
}

// ---- JPEG
const ORIENT_APP1 = (o) => Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0);
const XMP_NS = 'http://ns.adobe.com/xap/1.0/\0', XMP_EXT = 'http://ns.adobe.com/xmp/extension/\0';
/** The markers a decoder needs: SOF0-15, DHT, DAC (C0-CF), DQT, DNL, DRI, DHP, EXP (DB-DF); SOS and EOI are the walk's. */
const JPEG_KEEP = (m) => (m >= 0xc0 && m <= 0xcf) || (m >= 0xdb && m <= 0xdf);
/** The position of the next marker after entropy-coded data from p (FF then not 00, not RSTn, not a fill FF), or -1. */
async function nextMarker(r, p) {
  for (;;) {
    const b = await r.read(p, WIN);
    if (b.length < 2) return -1;
    for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0xff) { const n = b[i + 1]; if (n !== 0 && n !== 0xff && !(n >= 0xd0 && n <= 0xd7)) return p + i; }
    p += b.length - 1;
  }
}
async function jpeg(r) {
  const found = new Set(), edits = [];
  let p = 2, orientation = 1, exifAt = -1, eoi = -1;
  while (p + 2 <= r.size) {
    const h = await r.read(p, 4);
    if (h[0] !== 0xff) bad('no marker');
    const m = h[1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    if (m === 0xd9) { eoi = p + 2; break; }
    if (h.length < 4) bad('cut short');
    const len = be16(h, 2);
    if (len < 2 || p + 2 + len > r.size) bad('segment outside');
    if (m === 0xda) { const q = await nextMarker(r, p + 2 + len); if (q < 0) break; p = q; continue; }
    const seg = { off: p, len: 2 + len, bytes: null };
    // Kept: what decoding needs (JPEG_KEEP), the ICC profile (colours), JFIF without its thumbnail and Adobe's APP14 (the
    // colour transform of a CMYK or YCCK picture). Everything else goes, whatever it is.
    if (JPEG_KEEP(m)) { p += 2 + len; continue; }
    const tag = ascii(await r.read(p + 4, Math.min(len - 2, 36)));
    if (m === 0xe2 && tag.startsWith('ICC_PROFILE\0')) { p += 2 + len; continue; }
    if (m === 0xee && tag.startsWith('Adobe')) { p += 2 + len; continue; }
    if (m === 0xe0 && tag.startsWith('JFIF\0')) {
      if (len > 16) { found.add('thumbnail'); const h = Uint8Array.from(await readExact(r, p, 18)); h[2] = 0; h[3] = 16; h[16] = 0; h[17] = 0; seg.bytes = h; edits.push(seg); }
      p += 2 + len; continue;
    }
    if (m === 0xe1) {
      const d = await r.read(p + 4, Math.min(len - 2, 65533));
      if (ascii(d, 0, 6) === 'Exif\0\0') {
        // An Exif of the picture's layout alone (orientation, resolution: one cleaned here before) says nothing more.
        try { const x = exifInfo(d, 6); x.cats.forEach((c) => found.add(c)); if (x.orientation !== 1 && orientation === 1) orientation = x.orientation; } catch (e) { if (!(e instanceof Bad)) throw e; found.add('other'); }
        if (exifAt < 0) exifAt = p;
      } else if (ascii(d, 0, XMP_NS.length) === XMP_NS || ascii(d, 0, XMP_EXT.length) === XMP_EXT) xmpOr(new TextDecoder().decode(d.subarray(XMP_NS.length)), found);
      else found.add('other');
    } else if (m === 0xed) { iptcCats(await r.read(p + 4, len - 2), found); }
    else if (m === 0xfe) { const d = await r.read(p + 4, len - 2); found.add(d.some((x) => x > 32) ? 'comment' : 'other'); }
    else if (m === 0xe0 && tag.startsWith('JFXX\0')) found.add('thumbnail');
    else found.add('other');   // APP11 (JUMBF, C2PA), APP2 FPXR and MPF, APP12, any other APPn or marker
    edits.push(seg);
    p += 2 + len;
  }
  if (eoi < 0) bad('no end of picture');
  if (eoi < r.size) { found.add('other'); edits.push({ off: eoi, len: r.size - eoi }); }
  // A sideways photo keeps the one tag that turns it upright (exifAt: where its Exif was).
  if (orientation !== 1 && found.size) { const e = edits.find((x) => x.off === exifAt); e.bytes = ORIENT_APP1(orientation); }
  return { found, plan: found.size ? editPlan(r.size, edits) : null };
}

// ---- PNG
// Kept: what decoding and its colours need (APNG's frames too; cICP, mDCV and cLLI: an HDR picture's colour space and
// light levels, as iCCP). Every other chunk goes (text, Exif, time, C2PA caBX, a private chunk), whatever it holds.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'IDAT', 'IEND', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCV', 'cLLI']);
const PNG_KEY = { Title: 'title', Author: 'author', Copyright: 'author', Description: 'comment', Comment: 'comment', 'Creation Time': 'date', Software: 'software', Source: 'camera' };
async function png(r) {
  const found = new Set(), edits = [];
  let p = 8, end = -1;
  while (p + 12 <= r.size) {
    const h = await readExact(r, p, 8), len = be32(h, 0), type = ascii(h, 4, 4), total = 12 + len;
    if (!/^[A-Za-z]{4}$/.test(type) || p + total > r.size) bad('chunk outside');
    if (!PNG_KEEP.has(type)) {
      if (type === 'tIME') found.add('date');
      else if (type === 'eXIf') { try { exifInfo(await r.read(p + 8, Math.min(len, 1 << 20))).cats.forEach((c) => found.add(c)); } catch (e) { if (!(e instanceof Bad)) throw e; found.add('other'); } }
      else if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        const d = await r.read(p + 8, Math.min(len, 1 << 20)), z = d.indexOf(0), key = ascii(d, 0, z < 0 ? Math.min(79, d.length) : z);
        if (key === 'XML:com.adobe.xmp' && type === 'iTXt' && d[z + 1] === 0) { let q = z + 3; for (let k = 0; k < 2; k++) q = d.indexOf(0, q) + 1; xmpOr(new TextDecoder().decode(d.subarray(q)), found); }
        else found.add(PNG_KEY[key] ?? 'other');
      } else found.add('other');
      edits.push({ off: p, len: total });
    }
    p += total;
    if (type === 'IEND') { end = p; break; }
  }
  if (end < 0) bad('no IEND');
  if (end < r.size) { found.add('other'); edits.push({ off: end, len: r.size - end }); }
  return { found, plan: found.size ? editPlan(r.size, edits) : null };
}

// ---- WebP: kept, the picture's chunks (and ICCP: colours); EXIF, XMP and any other chunk go.
const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
async function webp(r) {
  const found = new Set(), edits = [];
  const h = await readExact(r, 0, 12);
  if (le32(h, 4) + 8 > r.size) bad('RIFF size');
  let p = 12, vp8x = -1, dropped = 0, flags = 0;
  const end = le32(h, 4) + 8;
  while (p + 8 <= end) {
    const c = await readExact(r, p, 8), id = ascii(c, 0, 4), len = le32(c, 4), total = 8 + len + (len & 1);
    if (p + 8 + len > end) bad('chunk outside');
    if (id === 'VP8X') { vp8x = p; flags = (await readExact(r, p + 8, 1))[0]; }
    if (!WEBP_KEEP.has(id)) {
      const d = id === 'EXIF' || id === 'XMP ' ? await r.read(p + 8, Math.min(len, 1 << 20)) : null;
      if (id === 'XMP ') xmpOr(new TextDecoder().decode(d), found);
      else if (id === 'EXIF') { try { exifInfo(d, ascii(d, 0, 6) === 'Exif\0\0' ? 6 : 0).cats.forEach((x) => found.add(x)); } catch (e) { if (!(e instanceof Bad)) throw e; found.add('other'); } }
      else found.add('other');
      edits.push({ off: p, len: Math.min(total, end - p) }); dropped += Math.min(total, end - p);
    }
    p += total;
  }
  if (end < r.size) found.add('other');
  if (!found.size) return { found, plan: null };
  const size = new Uint8Array(4); putLe32(size, 0, end - 8 - dropped);
  edits.push({ off: 4, len: 4, bytes: size });
  if (vp8x >= 0) edits.push({ off: vp8x + 8, len: 1, bytes: Uint8Array.of(flags & ~0x0c) });
  if (end < r.size) edits.push({ off: end, len: r.size - end });
  return { found, plan: editPlan(r.size, edits) };
}

// ---- ISO boxes (HEIF, MP4)
/** The boxes of bytes b from o to end → [{ type, off, hdr, size }] (size 0: to the end). */
function boxesIn(b, o, end) {
  const out = [];
  while (o + 8 <= end) {
    let size = be32(b, o), hdr = 8;
    const type = ascii(b, o + 4, 4);
    if (size === 1) { if (o + 16 > end) bad('box cut'); size = be32(b, o + 8) * 2 ** 32 + be32(b, o + 12); hdr = 16; }
    else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) bad(`box ${type} outside`);
    out.push({ type, off: o, hdr, size });
    o += size;
  }
  if (o !== end) bad('boxes do not fill their parent');
  return out;
}
/** The top-level boxes through the reader (headers only). */
async function topBoxes(r) {
  const out = [];
  let o = 0;
  while (o < r.size) {
    const h = await r.read(o, 16);
    if (h.length < 8) bad('box cut');
    let size = be32(h, 0), hdr = 8;
    const type = ascii(h, 4, 4);
    if (size === 1) { if (h.length < 16) bad('box cut'); size = be32(h, 8) * 2 ** 32 + be32(h, 12); hdr = 16; }
    else if (size === 0) size = r.size - o;
    if (size < hdr || o + size > r.size) bad(`box ${type} outside`);
    out.push({ type, off: o, hdr, size });
    o += size;
  }
  return out;
}
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'avif', 'mif2']);

async function heif(r) {
  const found = new Set(), edits = [];
  const top = await topBoxes(r), mb = top.find((x) => x.type === 'meta');
  if (!mb) return { found, plan: null };
  if (mb.size > 16 * 2 ** 20) bad('meta too large');
  const m = await readExact(r, mb.off, mb.size), kids = boxesIn(m, mb.hdr + 4, mb.size);
  const items = new Map();
  const iinf = kids.find((x) => x.type === 'iinf'), iloc = kids.find((x) => x.type === 'iloc'), idat = kids.find((x) => x.type === 'idat');
  if (!iinf || !iloc) return { found, plan: null };
  { // iinf: the items' types
    const v = m[iinf.off + iinf.hdr], o = iinf.off + iinf.hdr + 4 + (v === 0 ? 2 : 4);
    for (const e of boxesIn(m, o, iinf.off + iinf.size)) {
      if (e.type !== 'infe') continue;
      const q = e.off + e.hdr, ev = m[q];
      if (ev < 2) continue;
      const id = ev === 2 ? be16(m, q + 4) : be32(m, q + 4), t0 = q + 4 + (ev === 2 ? 2 : 4) + 2, type = ascii(m, t0, 4);
      let s = t0 + 4; const nameEnd = m.indexOf(0, s); s = nameEnd + 1;
      const ct = type === 'mime' ? ascii(m, s, Math.max(0, m.indexOf(0, s) - s)) : '';
      items.set(id, { type, ct });
    }
  }
  { // iloc: where each item's bytes are
    let q = iloc.off + iloc.hdr;
    const v = m[q]; q += 4;
    const os = m[q] >> 4, ls = m[q] & 15, bs = m[q + 1] >> 4, is = v === 1 || v === 2 ? m[q + 1] & 15 : 0; q += 2;
    const rd = (n) => { let x = 0; for (let k = 0; k < n; k++) x = x * 256 + m[q + k]; q += n; return x; };
    const count = v < 2 ? rd(2) : rd(4);
    for (let k = 0; k < count; k++) {
      const id = v < 2 ? rd(2) : rd(4), method = v === 1 || v === 2 ? rd(2) & 15 : 0;
      rd(2); const base = rd(bs), n = rd(2), ext = [];
      for (let j = 0; j < n; j++) { if (is) rd(is); const off = rd(os), len = rd(ls); ext.push([base + off, len]); }
      const it = items.get(id);
      if (it) Object.assign(it, { method, ext });
    }
  }
  const idatAt = idat ? mb.off + idat.off + idat.hdr : 0;
  for (const it of items.values()) {
    const xmp = it.type === 'mime' && /rdf\+xml/.test(it.ct);
    if (it.type !== 'Exif' && !xmp) continue;
    if (!it.ext?.length || (it.method !== 0 && it.method !== 1) || (it.method === 1 && !idat)) bad('item stored another way');
    const ranges = it.ext.map(([o, n]) => [it.method === 1 ? idatAt + o : o, n]), total = ranges.reduce((a, x) => a + x[1], 0);
    if (total > 16 * 2 ** 20 || ranges.some(([o, n]) => o + n > r.size || n === 0)) bad('item outside');
    const d = cat(await Promise.all(ranges.map(([o, n]) => readExact(r, o, n))));
    // The same length, blank: an empty Exif (header, no tags) or an empty XMP packet, then padding. An item already that
    // blank (a file cleaned here before) stays; any other is blanked whatever the kinds found say (the line's only).
    const blank = new Uint8Array(total);
    if (xmp) { blank.fill(0x20); const s = enc.encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'); if (s.length <= total) blank.set(s); }
    else if (total >= 18) blank.set([0, 0, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]);
    if (d.every((x, i) => x === blank[i])) continue;
    let cats = new Set();
    if (xmp) cats = xmpCats(new TextDecoder().decode(d));
    else { try { if (d.length >= 4 + 8) cats = exifInfo(d, 4 + be32(d, 0)).cats; } catch (e) { if (!(e instanceof Bad)) throw e; } }
    if (!cats.size) cats.add('other');
    cats.forEach((c) => found.add(c));
    let at = 0;
    for (const [o, n] of ranges) { edits.push({ off: o, len: n, bytes: blank.subarray(at, at + n) }); at += n; }
  }
  return { found, plan: found.size ? editPlan(r.size, edits) : null };
}

// ---- TIFF and DNG (in place, read whole): an allow-list. Each IFD keeps only the tags a decoder needs (TIFF_KEEP); every
// other tag goes with its value (zeroed), the Exif, GPS and Interop IFDs too. SubIFDs (a DNG's raw image) are walked the same.
// TIFF 6.0 baseline and extensions: the image's structure, strips and tiles, colour and resolution.
const TIFF_KEEP = new Set([
  0x00fe, 0x00ff, 0x0100, 0x0101, 0x0102, 0x0103, 0x0106, 0x010a, 0x0111, 0x0112, 0x0115, 0x0116, 0x0117, 0x011a, 0x011b,
  0x011c, 0x0128, 0x012d, 0x013d, 0x013e, 0x013f, 0x0140, 0x0142, 0x0143, 0x0144, 0x0145, 0x014a, 0x0152, 0x0153, 0x0154,
  0x0155, 0x015b, 0x0200, 0x0201, 0x0202, 0x0211, 0x0212, 0x0213, 0x0214, 0x8773,
  // TIFF/EP, as DNG uses them: CFARepeatPatternDim, CFAPattern.
  0x828d, 0x828e,
  // DNG 1.5 (Adobe's specification), what rendering the raw data needs: DNGVersion, DNGBackwardVersion, CFAPlaneColor,
  // CFALayout, LinearizationTable, BlackLevelRepeatDim, BlackLevel, BlackLevelDeltaH/V, WhiteLevel, DefaultScale,
  // DefaultCropOrigin/Size, ColorMatrix1/2, CameraCalibration1/2, ReductionMatrix1/2, AnalogBalance, AsShotNeutral,
  // AsShotWhiteXY, BaselineExposure, BaselineNoise, BaselineSharpness, BayerGreenSplit, LinearResponseLimit,
  // ChromaBlurRadius, AntiAliasStrength, ShadowScale, CalibrationIlluminant1/2, BestQualityScale, ActiveArea, MaskedAreas,
  // AsShotICCProfile, AsShotPreProfileMatrix, CurrentICCProfile, CurrentPreProfileMatrix, ColorimetricReference,
  // NoiseReductionApplied, ProfileHueSatMapDims, ProfileHueSatMapData1/2, ProfileToneCurve, ProfileEmbedPolicy,
  // ForwardMatrix1/2, PreviewColorSpace, SubTileBlockSize, RowInterleaveFactor, ProfileLookTableDims, ProfileLookTableData,
  // OpcodeList1/2/3, NoiseProfile, OriginalDefaultFinalSize, OriginalBestQualitySize, OriginalDefaultCropSize,
  // ProfileHueSatMapEncoding, ProfileLookTableEncoding, BaselineExposureOffset, DefaultBlackRender, RawToPreviewGain,
  // DefaultUserCrop. Not kept (they say who, what camera, which file): UniqueCameraModel 0xC614, LocalizedCameraModel 0xC615,
  // CameraSerialNumber 0xC62F, LensInfo 0xC630, DNGPrivateData 0xC634, MakerNoteSafety 0xC635, RawDataUniqueID 0xC65D,
  // OriginalRawFileName 0xC68B, OriginalRawFileData 0xC68C, the profile's and preview's names, dates and digests.
  0xc612, 0xc613, 0xc616, 0xc617, 0xc618, 0xc619, 0xc61a, 0xc61b, 0xc61c, 0xc61d, 0xc61e, 0xc61f, 0xc620, 0xc621, 0xc622,
  0xc623, 0xc624, 0xc625, 0xc626, 0xc627, 0xc628, 0xc629, 0xc62a, 0xc62b, 0xc62c, 0xc62d, 0xc62e, 0xc631, 0xc632, 0xc633,
  0xc65a, 0xc65b, 0xc65c, 0xc68d, 0xc68e, 0xc68f, 0xc690, 0xc691, 0xc692, 0xc6bf, 0xc6f7, 0xc6f9, 0xc6fa, 0xc6fb, 0xc6fc,
  0xc6fd, 0xc714, 0xc715, 0xc71a, 0xc71e, 0xc71f, 0xc725, 0xc726, 0xc740, 0xc741, 0xc74e, 0xc761, 0xc791, 0xc792, 0xc793,
  0xc7a3, 0xc7a4, 0xc7a5, 0xc7a6, 0xc7a8, 0xc7b5,
]);
// What a dropped tag says, for the line (TAG's, then these; anything else: other).
const TIFF_CAT = { 0x010d: 'other', 0xc614: 'camera', 0xc615: 'camera', 0xc62f: 'camera', 0xc630: 'camera', 0xc634: 'camera', 0xc635: 'camera', 0xc68b: 'other', 0xc68c: 'other', 0xc71b: 'date' };
const SUB_IFDS = 0x014a;
async function tiff(r, max) {
  if (r.size > max) return { tooLarge: true };
  const b = Uint8Array.from(await readExact(r, 0, r.size)), found = new Set(), T = tiffOf(b);
  const w16 = (o, v) => { if (T.le) { b[o] = v & 255; b[o + 1] = v >> 8; } else { b[o] = v >> 8; b[o + 1] = v & 255; } };
  const w32 = (o, v) => { if (T.le) putLe32(b, o, v); else put32(b, o, v); };
  const zeros = [];   // ranges zeroed after the walk (values read first)
  const zeroIfd = (off, depth) => {   // a sub-IFD (Exif, GPS, Interop): it and its values
    if (!off || depth > 4) return;
    const d = T.ifd(off);
    for (const e of d.entries) {
      if (e.tag === INTEROP_IFD) zeroIfd(T.u32(e.at + 8), depth + 1);
      if (e.size > 4) zeros.push([e.val, e.size]);
    }
    zeros.push([off, 2 + d.n * 12 + 4]);
  };
  const seen = new Set(), todo = [[T.first, 0]];
  while (todo.length) {
    let [off, depth] = todo.pop();
    while (off && !seen.has(off)) {
      if (seen.size >= 256) bad('too many IFDs');
      seen.add(off);
      const d = T.ifd(off), keep = [];
      for (const e of d.entries) {
        if (TIFF_KEEP.has(e.tag)) {
          keep.push(e);
          if (e.tag === SUB_IFDS && depth < 4) for (let k = 0; k < e.count && k < 64; k++) todo.push([T.u32(e.size > 4 ? e.val + 4 * k : e.at + 8), depth + 1]);
          continue;
        }
        if (e.tag === EXIF_IFD || e.tag === GPS_IFD || e.tag === INTEROP_IFD) {
          try {
            const sub = T.u32(e.at + 8), g = T.ifd(sub);
            if (e.tag === GPS_IFD) found.add(g.entries.some((y) => (y.tag >= 1 && y.tag <= 6) || y.tag === 0x1d) ? 'location' : 'other');
            else for (const y of g.entries) found.add(TAG[y.tag] ?? 'camera');
            if (!g.n) found.add('other');
            zeroIfd(sub, 1);
          } catch (x) { if (!(x instanceof Bad)) throw x; found.add('other'); }
        } else {
          found.add(TAG[e.tag] ?? TIFF_CAT[e.tag] ?? 'other');
          if (e.size > 4) zeros.push([e.val, e.size]);
        }
      }
      if (keep.length !== d.n) {
        // The IFD rewritten shorter where it is: the kept entries, the next IFD's offset, then zeros.
        const ent = keep.map((e) => b.slice(e.at, e.at + 12)), next = d.next, len = 2 + d.n * 12 + 4;
        b.fill(0, off, off + len);
        w16(off, keep.length);
        ent.forEach((x, k) => b.set(x, off + 2 + k * 12));
        w32(off + 2 + keep.length * 12, next);
      }
      off = d.next;
    }
  }
  if (!found.size) return { found, plan: null };
  for (const [o, n] of zeros) if (o >= 8 && o + n <= b.length) b.fill(0, o, o + n);
  return { found, plan: [b] };
}

// ---- MP4, MOV, 3GP, M4A
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const hex = (b, o, n) => Array.from(b.subarray(o, o + n), (x) => x.toString(16).padStart(2, '0')).join('');
/** What a udta or meta box holds, by the tags and keys named in it. */
function boxCats(d, out = new Set()) {
  const s = ascii(d), before = out.size;
  const has = (re) => re.test(s);
  if (has(/\xa9xyz|location\.ISO6709|\bloci|com\.apple\.quicktime\.location/)) out.add('location');
  if (has(/\xa9mak|\xa9mod|quicktime\.make|quicktime\.model|camera\.(identifier|lens)/)) out.add('camera');
  if (has(/\xa9day|creationdate|\byrrc/)) out.add('date');
  if (has(/\xa9ART|\xa9aut|\xa9wrt|\bauth|aART|\bcprt|\xa9cpy|quicktime\.author|quicktime\.artist/)) out.add('author');
  if (has(/\xa9swr|\xa9too|\xa9enc|quicktime\.software|com\.android\.version|\bhdlr.{0,40}mdta/)) out.add('software');
  if (has(/\xa9nam|\btitl|\xa9alb|quicktime\.title/)) out.add('title');
  if (has(/\xa9cmt|\xa9des|\bdscp|\bdesc|quicktime\.(description|comment|keywords)/)) out.add('comment');
  if (has(/covr/)) out.add('cover');
  if (out.size === before) out.add('other');
  return out;
}
const TIMED = new Set(['mvhd', 'tkhd', 'mdhd']);
// Track handlers and sample entries of timed metadata (a track of data, not of picture or sound).
const META_HANDLERS = new Set(['meta', 'camm', 'gpmd']), META_ENTRIES = new Set(['gpmd', 'camm', 'mett', 'metx', 'mebx', 'djmd', 'dbgi', 'rtmd']);
/** Whether trak k (in b) is a timed metadata track: its mdia's hdlr names a metadata handler, or its stsd a metadata entry. */
function timedTrack(b, k) {
  const kid = (box, type) => boxesIn(b, box.off + box.hdr, box.off + box.size).find((x) => x.type === type) ?? null;
  const mdia = kid(k, 'mdia'), hdlr = mdia && kid(mdia, 'hdlr');
  if (hdlr && hdlr.size >= hdlr.hdr + 12 && META_HANDLERS.has(ascii(b, hdlr.off + hdlr.hdr + 8, 4))) return true;
  const stsd = mdia && kid(mdia, 'minf') && kid(kid(mdia, 'minf'), 'stbl') && kid(kid(kid(mdia, 'minf'), 'stbl'), 'stsd');
  if (stsd && stsd.size >= stsd.hdr + 16) return META_ENTRIES.has(ascii(b, stsd.off + stsd.hdr + 12, 4));
  return false;
}
/** moov (or trak, mdia, minf, stbl) rebuilt: udta, meta and the XMP uuid out, times zeroed. removed: [absolute offset, length]. */
function rebuild(b, box, abs, found, removed, depth = 0, notes = {}) {
  if (depth > 16) bad('boxes nested too deep');
  const parts = [], kids = boxesIn(b, box.off + box.hdr, box.off + box.size);
  for (const k of kids) {
    // A timed metadata track (handler meta, camm; GoPro gpmd, a drone's telemetry, a phone's timed location): its samples lie
    // in mdat, which is never changed here, and often carry GPS: the file is not called cleaned (T-6).
    if (k.type === 'trak' && timedTrack(b, k)) { found.add('location'); notes.timed = true; }
    const at = abs + (k.off - box.off);
    if (k.type === 'udta' || k.type === 'meta' || (k.type === 'uuid' && hex(b, k.off + k.hdr, 16) === XMP_UUID)) {
      const d = b.subarray(k.off + k.hdr, k.off + k.size);
      if (k.type === 'uuid') xmpCats(new TextDecoder().decode(d.subarray(16)), found); else boxCats(d, found);
      removed.push([at, k.size]);
      continue;
    }
    if (['trak', 'mdia', 'minf', 'stbl', 'edts'].includes(k.type)) { parts.push(rebuild(b, k, at, found, removed, depth + 1, notes)); continue; }
    const c = Uint8Array.from(b.subarray(k.off, k.off + k.size));
    if (TIMED.has(k.type)) {
      const v = c[k.hdr], n = v === 1 ? 16 : 8;
      if (c.subarray(k.hdr + 4, k.hdr + 4 + n).some((x) => x !== 0)) { found.add('date'); c.fill(0, k.hdr + 4, k.hdr + 4 + n); }
    }
    parts.push(c);
  }
  const body = cat(parts), out = new Uint8Array(box.hdr + body.length);
  out.set(b.subarray(box.off, box.off + box.hdr));
  if (box.hdr === 16) { put32(out, 0, 1); put32(out, 8, Math.floor(out.length / 2 ** 32)); put32(out, 12, out.length >>> 0); } else put32(out, 0, out.length);
  out.set(body, box.hdr);
  return out;
}
/** Every stco and co64 in a rebuilt moov: each chunk offset moved back by what was removed before it. */
function fixOffsets(m, box, shift, depth = 0) {
  if (depth > 16) bad('boxes nested too deep');
  for (const k of boxesIn(m, box.off + box.hdr, box.off + box.size)) {
    if (['trak', 'mdia', 'minf', 'stbl'].includes(k.type)) fixOffsets(m, k, shift, depth + 1);
    else if (k.type === 'stco' || k.type === 'co64') {
      const q = k.off + k.hdr + 4, n = be32(m, q), w = k.type === 'co64' ? 8 : 4;
      if (q + 4 + n * w > k.off + k.size) bad('chunk offsets outside');
      for (let i = 0; i < n; i++) {
        const o = q + 4 + i * w, x = w === 8 ? be32(m, o) * 2 ** 32 + be32(m, o + 4) : be32(m, o), y = x - shift(x);
        if (w === 8) { put32(m, o, Math.floor(y / 2 ** 32)); put32(m, o + 4, y >>> 0); } else put32(m, o, y);
      }
    }
  }
}
async function mp4(r, max) {
  const found = new Set(), removed = [], top = await topBoxes(r);
  if (top.some((x) => x.type === 'moof')) {
    // Fragmented: offsets in moof and mfra would move too. Not cleaned, but what it carries is said: the top-level udta
    // and meta, and those inside moov and its traks (a GPS ©xyz there names location), read through rebuild (output unused).
    for (const x of top) {
      if (x.type === 'udta' || x.type === 'meta') {
        if (x.size > 64 * 2 ** 20) { found.add('other'); continue; }
        boxCats(await readExact(r, x.off + x.hdr, x.size - x.hdr), found);
      } else if (x.type === 'moov') {
        if (x.size > max) { found.add('other'); continue; }
        const b = await readExact(r, x.off, x.size);
        rebuild(b, { type: 'moov', off: 0, hdr: x.hdr, size: x.size }, x.off, found, []);
      }
    }
    return { found, plan: null, cannot: true };
  }
  const edits = [];
  let moov = null;
  for (const x of top) {
    if (x.type === 'udta' || x.type === 'meta' || x.type === 'uuid') {
      if (x.size > 64 * 2 ** 20) bad('a metadata box over 64 MB');
      const d = await readExact(r, x.off + x.hdr, x.size - x.hdr);
      if (x.type === 'uuid') { if (hex(d, 0, 16) !== XMP_UUID) continue; xmpCats(new TextDecoder().decode(d.subarray(16)), found); }
      else boxCats(d, found);
      removed.push([x.off, x.size]); edits.push({ off: x.off, len: x.size });
    } else if (x.type === 'moov') {
      if (x.size > max) return { tooLarge: true };
      const b = await readExact(r, x.off, x.size), notes = {};
      moov = { x, bytes: rebuild(b, { type: 'moov', off: 0, hdr: x.hdr, size: x.size }, x.off, found, removed, 0, notes) };
      if (notes.timed) return { found, plan: null, cannot: true };
    }
  }
  if (!found.size) return { found, plan: null };
  if (moov) {
    const shift = (pos) => removed.reduce((a, [o, n]) => (o < pos ? a + n : a), 0);
    fixOffsets(moov.bytes, { off: 0, hdr: moov.x.hdr, size: moov.bytes.length }, shift);
    edits.push({ off: moov.x.off, len: moov.x.size, bytes: moov.bytes });
  }
  return { found, plan: editPlan(r.size, edits) };
}

// ---- PDF (in place, same length, read whole)
/** The end (after >>) of the dictionary opening at s[i] === '<<'; spend(n): the steps taken (a budget for the whole file). */
function dictEnd(s, i, spend = () => {}) {
  let depth = 0;
  const from = i;
  while (i < s.length) {
    const c = s[i];
    if (c === '(') { let n = 1; i++; while (i < s.length && n) { if (s[i] === '\\') i++; else if (s[i] === '(') n++; else if (s[i] === ')') n--; i++; } continue; }
    if (c === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '<' && s[i + 1] === '<') { depth++; i += 2; continue; }
    if (c === '>' && s[i + 1] === '>') { depth--; i += 2; if (depth === 0) { spend(i - from); return i; } continue; }
    if (c === '<') { while (i < s.length && s[i] !== '>') i++; i++; continue; }
    i++;
  }
  spend(s.length - from);
  bad('dictionary not closed');
}
const PDF_INFO = { Author: 'author', Creator: 'software', Producer: 'software', CreationDate: 'date', ModDate: 'date', Title: 'title', Subject: 'comment', Keywords: 'comment' };
async function inflate(bytes, fmt, cap = 8 * 2 ** 20) {
  if (typeof DecompressionStream !== 'function') return null;
  try {
    const rd = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(fmt)).getReader(), parts = [];
    let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > cap) { void rd.cancel(); return null; } parts.push(value); }
    return cat(parts);
  } catch { return null; }
}
/** The first value of sorted a that is at least x, or -1. */
const atLeast = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo < a.length ? a[lo] : -1; };
/**
 * Blanked in place: every Info dictionary (and the strings its entries point to), every XMP stream (one a /Metadata names,
 * one whose dictionary says /Type /Metadata or /Subtype /XML, one whose bytes hold an XMP packet) whatever its kinds, every
 * /Metadata reference and the trailer's /ID. The objects are indexed once, one scan; a budget of steps refuses a file built
 * to make the walk quadratic. What cannot be reached (inside a compressed object stream) is partial, never said removed.
 */
async function pdf(r, max) {
  if (r.size > max) return { tooLarge: true };
  const b = Uint8Array.from(await readExact(r, 0, r.size)), found = new Set();
  let s = '';
  for (let o = 0; o < b.length; o += 65536) s += String.fromCharCode.apply(null, b.subarray(o, o + 65536));
  if (!/%PDF-\d/.test(s.slice(0, 1024))) bad('not a PDF');
  if (/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(s)) return { found, plan: null, encrypted: true };
  let budget = 4 * s.length + (1 << 20);
  const spend = (n) => { budget -= n; if (budget < 0) bad('too complex to read here'); };
  const blank = (a, z) => { for (let i = a; i < z; i++) if (b[i] !== 0x0a && b[i] !== 0x0d) b[i] = 0x20; };
  const dictAt = (i) => { const j = s.slice(i, i + 64).search(/\S/); return j >= 0 && s.startsWith('<<', i + j) ? i + j : -1; };
  // The index: each object's start (after "obj") by "n g", in file order; every endstream and endobj.
  const objs = [], byKey = new Map(), ends = [], endobjs = [];
  for (const x of s.matchAll(/(?:^|[^0-9])(\d+)\s+(\d+)\s+obj\b/g)) {
    const key = `${+x[1]} ${+x[2]}`, at = x.index + x[0].length;
    objs.push({ key, at });
    (byKey.get(key) ?? byKey.set(key, []).get(key)).push(at);
  }
  for (let i = s.indexOf('endstream'); i >= 0; i = s.indexOf('endstream', i + 9)) ends.push(i);
  for (let i = s.indexOf('endobj'); i >= 0; i = s.indexOf('endobj', i + 6)) endobjs.push(i);
  let partial = false;
  const refsOf = (re) => new Set([...s.matchAll(re)].map((x) => `${+x[1]} ${+x[2]}`));
  // Info dictionaries (every trailer's and every xref stream's /Info), and the string objects their entries point to.
  const strings = new Set();
  for (const ref of refsOf(/\/Info\s+(\d+)\s+(\d+)\s+R/g)) {
    const at = byKey.get(ref);
    if (!at) { partial = true; continue; }   // inside a compressed object stream
    for (const i of at) {
      const a = dictAt(i);
      if (a < 0) continue;
      const z = dictEnd(s, a, spend), inner = s.slice(a + 2, z - 2);
      const keys = [...inner.matchAll(/\/([A-Za-z]+)/g)].map((x) => x[1]).filter((k) => k !== 'Type');
      if (!keys.length) continue;
      for (const k of keys) found.add(PDF_INFO[k] ?? 'other');
      for (const x of inner.matchAll(/\/[A-Za-z]+\s+(\d+)\s+(\d+)\s+R/g)) strings.add(`${+x[1]} ${+x[2]}`);
      blank(a + 2, z - 2);
    }
  }
  for (const ref of strings) {
    const at = byKey.get(ref);
    if (!at) { partial = true; continue; }
    for (const i of at) {
      const e = atLeast(endobjs, i);
      if (e < 0) continue;
      const body = s.slice(i, e), j = body.search(/\S/);
      if (j < 0 || !(body[j] === '(' || (body[j] === '<' && body[j + 1] !== '<'))) continue;
      blank(i, e); b[i + j] = 0x28; b[i + j + 1] = 0x29;   // () then spaces: an empty string, the same length
    }
  }
  // XMP streams.
  const named = refsOf(/\/Metadata\s+(\d+)\s+(\d+)\s+R/g);
  for (const { key, at } of objs) {
    const a = dictAt(at);
    if (a < 0) continue;
    const z = dictEnd(s, a, spend), d = s.slice(a, z);
    const st = /^\s*stream(\r\n|\n|\r)/.exec(s.slice(z, z + 32));
    if (!st) continue;
    const from = z + st[0].length, end = atLeast(ends, from);
    if (end < 0) continue;
    const filt = /\/Filter\s*(\/\w+|\[[^\]]*\])/.exec(d);
    const raw = filt ? null : s.slice(from, end);
    if (!(named.has(key) || /\/Type\s*\/Metadata\b|\/Subtype\s*\/XML\b/.test(d) || (raw !== null && /x:xmpmeta|<\?xpacket/.test(raw)))) continue;
    const data = b.subarray(from, end);
    if (!data.some((c) => c !== 0x20 && c !== 0x0a && c !== 0x0d)) continue;
    let text = raw;
    if (filt && /^\/FlateDecode$|^\[\s*\/FlateDecode\s*\]$/.test(filt[1])) { const x = await inflate(data, 'deflate'); text = x ? new TextDecoder().decode(x) : null; }
    if (text === null) found.add('other'); else xmpOr(text, found);
    blank(from, end);
    if (filt) blank(a + filt.index, a + filt.index + filt[0].length);
    const dp = /\/DecodeParms\s*<</.exec(d);
    if (dp) blank(a + dp.index, a + dictEnd(d, dp.index + dp[0].length - 2));
  }
  for (const x of s.matchAll(/\/Metadata\s+\d+\s+\d+\s+R/g)) { found.add('other'); blank(x.index, x.index + x[0].length); }
  // The trailer's /ID (the file's identifier, made from its path, time and size when it was written): zeros, the same length.
  for (const x of s.matchAll(/\/ID\s*\[\s*(<[0-9A-Fa-f\s]*>|\((?:\\.|[^\\)])*\))\s*(<[0-9A-Fa-f\s]*>|\((?:\\.|[^\\)])*\))\s*\]/g)) {
    let changed = false, from = 0;
    for (const m of [x[1], x[2]]) {
      const at = x.index + (from = x[0].indexOf(m, from)); from += m.length;
      if (m.startsWith('(')) { if (/[^ ]/.test(m.slice(1, -1))) { blank(at + 1, at + m.length - 1); changed = true; } continue; }
      for (let i = at + 1; i < at + m.length - 1; i++) if (/[1-9A-Fa-f]/.test(s[i])) { b[i] = 0x30; changed = true; }
    }
    if (changed) found.add('other');
  }
  // The Info dictionary (author, title, dates) or its strings out of reach (in a compressed object stream): never called
  // cleaned, whatever else was found (a trailer's /ID): not sent unless kept (T-8).
  if (partial) { found.add('other'); return { found, plan: null, partial, cannot: true }; }
  if (!found.size) return { found, plan: null, partial };
  return { found, plan: [b], partial };
}

// ---- ZIP: Office files (DOCX, XLSX, PPTX)
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const CORE_EMPTY = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>';
const APP_EMPTY = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>';
const CUSTOM_EMPTY = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>';
const filled = (xml, names) => names.some((n) => new RegExp(`<${n}(\\s[^>]*)?>\\s*[^<\\s]`).test(xml));
async function zip(r) {
  const tail = await r.read(Math.max(0, r.size - 65557), Math.min(r.size, 65557));
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6) { e = i; break; }
  if (e < 0) bad('no end of central directory');
  const eocd = tail.subarray(e), count = le16(eocd, 10), cdSize = le32(eocd, 12), cdOff = le32(eocd, 16), commentLen = le16(eocd, 20);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return { found: new Set(), plan: null, cannot: true };
  const cd = await readExact(r, cdOff, cdSize), ents = [];
  for (let o = 0, k = 0; k < count; k++) {
    if (o + 46 > cd.length || le32(cd, o) !== 0x02014b50) bad('central directory');
    const nl = le16(cd, o + 28), xl = le16(cd, o + 30), cl = le16(cd, o + 32), len = 46 + nl + xl + cl;
    if (o + len > cd.length) bad('central directory');
    if (le32(cd, o + 20) === 0xffffffff || le32(cd, o + 42) === 0xffffffff) return { found: new Set(), plan: null, cannot: true };
    if (le32(cd, o + 42) + 30 > cdOff) bad('entry outside');
    ents.push({ rec: cd.subarray(o, o + len), name: new TextDecoder().decode(cd.subarray(o + 46, o + 46 + nl)), flags: le16(cd, o + 8), method: le16(cd, o + 10), csize: le32(cd, o + 20), lho: le32(cd, o + 42) });
    o += len;
  }
  if (!ents.some((x) => x.name === '[Content_Types].xml')) return { found: new Set(), plan: null, notOffice: true };
  const found = new Set();
  const localOf = async (x) => { const h = await readExact(r, x.lho, 30); if (le32(h, 0) !== 0x04034b50) bad('local header'); return { h, dataAt: x.lho + 30 + le16(h, 26) + le16(h, 28) }; };
  const dataOf = async (x) => {
    if (x.csize > 4 * 2 ** 20) return null;
    const { dataAt } = await localOf(x), raw = await readExact(r, dataAt, x.csize);
    return x.method === 0 ? raw : x.method === 8 ? inflate(raw, 'deflate-raw') : null;
  };
  const text = async (x) => { const d = await dataOf(x); return d ? new TextDecoder().decode(d) : null; };
  const by = (n) => ents.find((x) => x.name === n);
  const repl = new Map();   // name → new bytes (stored); null: removed
  const core = by('docProps/core.xml'), app = by('docProps/app.xml'), custom = by('docProps/custom.xml');
  if (core) {
    const t = await text(core);
    if (t === null) found.add('other');
    else {
      if (filled(t, ['dc:creator', 'cp:lastModifiedBy', 'dc:rights'])) found.add('author');
      if (filled(t, ['dcterms:created', 'dcterms:modified', 'cp:lastPrinted'])) found.add('date');
      if (filled(t, ['dc:title'])) found.add('title');
      if (filled(t, ['dc:subject', 'dc:description', 'cp:keywords', 'cp:category', 'cp:contentStatus'])) found.add('comment');
      if (filled(t, ['cp:revision', 'dc:identifier', 'dc:language', 'cp:version'])) found.add('other');
    }
    if (t === null || found.size) repl.set(core.name, enc.encode(CORE_EMPTY));
  }
  if (app) {
    const t = await text(app), before = found.size;
    if (t === null) found.add('other');
    else {
      if (filled(t, ['Company', 'Manager'])) found.add('author');
      if (filled(t, ['Application', 'AppVersion'])) found.add('software');
      if (filled(t, ['TotalTime', 'Template', 'HyperlinkBase', 'Pages', 'Words', 'Characters', 'Lines', 'Paragraphs', 'Slides', 'Notes', 'DocSecurity', 'TitlesOfParts', 'HeadingPairs'])) found.add('other');
    }
    if (t === null || /<\w/.test((t ?? '').replace(/^[\s\S]*?<Properties[^>]*>/, '')) || found.size > before) repl.set(app.name, enc.encode(APP_EMPTY));
  }
  // Removed with their entries in [Content_Types].xml and _rels/.rels: docProps/custom.xml and the document's thumbnail.
  const drops = [];
  if (custom) { found.add('other'); drops.push(custom.name); }
  for (const x of ents) if (/^docProps\/thumbnail\.\w+$/i.test(x.name)) { found.add('thumbnail'); drops.push(x.name); }
  if (drops.length) {
    const ct = by('[Content_Types].xml'), rels = by('_rels/.rels');
    const [ctT, relsT] = [ct ? await text(ct) : null, rels ? await text(rels) : null];
    if (ctT !== null && (rels ? relsT !== null : true)) {
      let c = ctT, l = relsT;
      for (const n of drops) {
        const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        c = c.replace(new RegExp(`<Override[^>]*PartName="/${esc}"[^>]*/>`, 'gi'), '');
        if (l !== null) l = l.replace(new RegExp(`<Relationship[^>]*Target="/?${esc}"[^>]*/>`, 'gi'), '');
        repl.set(n, null);
      }
      repl.set(ct.name, enc.encode(c));
      if (rels) repl.set(rels.name, enc.encode(l));
    } else for (const n of drops) repl.set(n, n === custom?.name ? enc.encode(CUSTOM_EMPTY) : new Uint8Array(0));   // no inflate here: emptied in place of removed
  }
  // A workbook's x15ac:absPath: the folder it was saved in on its author's computer (a user name, often).
  const wb = by('xl/workbook.xml');
  if (wb) {
    const t = await text(wb);
    if (t !== null && /<x15ac:absPath\b/.test(t)) {
      found.add('other');
      repl.set(wb.name, enc.encode(t.replace(/<mc:AlternateContent\b[^>]*>\s*<mc:Choice\b[^>]*>\s*<x15ac:absPath\b[^>]*\/>\s*<\/mc:Choice>\s*<\/mc:AlternateContent>/g, '').replace(/<x15ac:absPath\b[^>]*\/>/g, '')));
    }
  }
  if (commentLen) found.add('other');
  if (!found.size) return { found, plan: null };
  // The archive again: each entry copied (or its replacement, stored), then the central directory and its end.
  const plan = [], cds = [];
  let at = 0;
  for (const x of [...ents].sort((a, b) => a.lho - b.lho)) {
    const nb = repl.get(x.name);
    if (nb === null) continue;
    const { h, dataAt } = await localOf(x), rec = Uint8Array.from(x.rec);
    putLe32(rec, 42, at);
    if (nb) {
      const crc = crc32(nb), nameB = await readExact(r, x.lho + 30, le16(h, 26)), lh = new Uint8Array(30 + nameB.length);
      lh.set(h.subarray(0, 30)); putLe16(lh, 6, le16(h, 6) & 0x0800); putLe16(lh, 8, 0); putLe32(lh, 14, crc); putLe32(lh, 18, nb.length); putLe32(lh, 22, nb.length); putLe16(lh, 28, 0);
      lh.set(nameB, 30);
      putLe16(rec, 8, x.flags & 0x0800); putLe16(rec, 10, 0); putLe32(rec, 16, crc); putLe32(rec, 20, nb.length); putLe32(rec, 24, nb.length);
      plan.push(lh, nb); at += lh.length + nb.length;
    } else {
      let dd = 0;
      if (x.flags & 8) { const s = await r.read(dataAt + x.csize, 4); dd = s.length === 4 && le32(s, 0) === 0x08074b50 ? 16 : 12; }
      const len = dataAt - x.lho + x.csize + dd;
      if (x.lho + len > cdOff) bad('entry outside');
      plan.push([x.lho, len]); at += len;
    }
    cds.push({ lho: x.lho, rec });
  }
  // The central directory in its first order.
  const order = new Map(ents.map((x, i) => [x.lho, i])), cdb = cat(cds.sort((a, b) => order.get(a.lho) - order.get(b.lho)).map((x) => x.rec));
  const end = new Uint8Array(22);
  end.set(eocd.subarray(0, 22)); putLe16(end, 8, cds.length); putLe16(end, 10, cds.length); putLe32(end, 12, cdb.length); putLe32(end, 16, at); putLe16(end, 20, 0);
  plan.push(cdb, end);
  return { found, plan };
}

// ---- audio: ID3, APE, FLAC, Ogg
const synch = (b, o) => ((b[o] & 127) << 21) | ((b[o + 1] & 127) << 14) | ((b[o + 2] & 127) << 7) | (b[o + 3] & 127);
const ID3_CAT = (id) => (/^(TIT2|TT2|TALB|TAL|TIT1|TT1|TIT3|TT3)$/.test(id) ? 'title' : /^(TPE\d|TP\d|TCOM|TCM|TEXT|TXT|TOLA|TOA|TCOP|TCR|TOWN|WOAR)$/.test(id) ? 'author'
  : /^(TYER|TYE|TDRC|TDAT|TDA|TIME|TIM|TDOR|TORY|TOR|TRDA|TRD|TDRL|TDEN|TDTG)$/.test(id) ? 'date' : /^(TSSE|TSS|TENC|TEN)$/.test(id) ? 'software'
    : /^(COMM|COM|USLT|ULT)$/.test(id) ? 'comment' : /^(APIC|PIC)$/.test(id) ? 'cover' : 'other');
/** The ID3v2 tags from p: { end, cats }. */
async function id3v2(r, p, found) {
  for (;;) {
    const h = await r.read(p, 10);
    if (h.length < 10 || ascii(h, 0, 3) !== 'ID3') return p;
    const v = h[3], size = synch(h, 6), end = p + 10 + size + (h[5] & 0x10 ? 10 : 0);
    if (end > r.size) bad('ID3 outside');
    const d = await r.read(p + 10, Math.min(size, 16 * 2 ** 20));
    let q = 0, any = false;
    if (v >= 3 && h[5] & 0x40) q += v === 4 ? synch(d, 0) : 4 + be32(d, 0);
    while (q + (v === 2 ? 6 : 10) <= d.length) {
      const idl = v === 2 ? 3 : 4, id = ascii(d, q, idl);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      const n = v === 2 ? (d[q + 3] << 16) | (d[q + 4] << 8) | d[q + 5] : v === 4 ? synch(d, q + 4) : be32(d, q + 4);
      found.add(ID3_CAT(id)); any = true;
      q += (v === 2 ? 6 : 10) + n;
    }
    if (!any) found.add('other');
    p = end;
  }
}
// How far from the end an ID3v2 tag appended without a footer is looked for (tailTags).
const TAIL_SCAN = 256 * 1024;
/** The end of an audio file less its trailing tags (ID3v1, an APE tag, an ID3v2 tag appended, with its footer or not, Lyrics3
 *  v1 and v2), in any order, each taken off until none is left; what they hold added to found. From start: the audio's. */
async function tailTags(r, start, found) {
  let end = r.size;
  for (let k = 0; k < 16; k++) {
    const was = end;
    if (end - start >= 128) {
      const t = await r.read(end - 128, 128);
      if (ascii(t, 0, 3) === 'TAG') {
        const f = (o, n) => t.subarray(o, o + n).some((x) => x > 32);
        if (f(3, 30) || f(63, 30)) found.add('title');
        if (f(33, 30)) found.add('author');
        if (f(93, 4)) found.add('date');
        if (f(97, 28)) found.add('comment');
        found.add('other');
        end -= 128;
      }
    }
    if (end - start >= 32) {
      const a = await r.read(end - 32, 32);
      if (ascii(a, 0, 8) === 'APETAGEX') { const n = le32(a, 12) + (le32(a, 20) & 0x80000000 ? 32 : 0); if (n <= end - start) { end -= n; found.add('other'); } }
    }
    if (end - start >= 20) {
      const a = await r.read(end - 10, 10);
      if (ascii(a, 0, 3) === '3DI') { const n = synch(a, 6) + 20; if (n <= end - start) { await id3v2(r, end - n, found); end -= n; } }
    }
    if (end - start >= 15) {
      const a = ascii(await r.read(end - 15, 15));
      // Its start: where the size says (v2), else the last LYRICSBEGIN within reach (v1: at most 5100 bytes; a v2 size wrong).
      if (a.endsWith('LYRICS200') || a.endsWith('LYRICSEND')) {
        const n = /^\d{6}LYRICS200$/.test(a) ? +a.slice(0, 6) + 15 : 0;
        if (n && n <= end - start && ascii(await r.read(end - n, 11)) === 'LYRICSBEGIN') { end -= n; found.add('other'); continue; }
        const w = Math.min(Math.max(n, 5100) + 1024, end - start), t = ascii(await r.read(end - w, w)), i = t.lastIndexOf('LYRICSBEGIN');
        if (i >= 0) { end -= w - i; found.add('other'); }
      }
    }
    // An ID3v2 tag appended without a footer (v2.3 has none): an "ID3" header within TAIL_SCAN of the end whose size ends
    // exactly there.
    if (end - start >= 20) {
      const w = Math.min(TAIL_SCAN, end - start), t = await r.read(end - w, w);
      for (let i = w - 10; i >= 0; i--) {
        if (t[i] !== 0x49 || t[i + 1] !== 0x44 || t[i + 2] !== 0x33 || t[i + 3] < 2 || t[i + 3] > 4 || [6, 7, 8, 9].some((k) => t[i + k] > 127)) continue;
        const at = end - w + i;
        if (at + 10 + synch(t, i + 6) + (t[i + 5] & 0x10 ? 10 : 0) !== end) continue;
        await id3v2(r, at, found); found.add('other'); end = at; break;
      }
    }
    if (end === was) break;
  }
  return end;
}
async function mp3(r) {
  const found = new Set(), edits = [];
  const start = await id3v2(r, 0, found);
  if (start > 0) edits.push({ off: 0, len: start });
  const end = await tailTags(r, start, found);
  if (end < r.size) edits.push({ off: end, len: r.size - end });
  return { found, plan: found.size ? editPlan(r.size, edits) : null };
}
const VC_CAT = (k) => (/^(TITLE|ALBUM|VERSION)$/.test(k) ? 'title' : /^(ARTIST|PERFORMER|COMPOSER|ALBUMARTIST|ALBUM ARTIST|COPYRIGHT|ORGANIZATION|LYRICIST|CONTACT)$/.test(k) ? 'author'
  : /^(DATE|YEAR|ORIGINALDATE|CREATION_TIME)$/.test(k) ? 'date' : k === 'LOCATION' ? 'location' : /^(ENCODER|ENCODED_BY|ENCODED-BY|ENCODING)$/.test(k) ? 'software'
    : /^(COMMENT|DESCRIPTION|LYRICS)$/.test(k) ? 'comment' : /^METADATA_BLOCK_PICTURE$|^COVERART$/.test(k) ? 'cover' : 'other');
/** A Vorbis comment block's (from o: the vendor length) kinds of detail; and its vendor. */
function vorbisComments(d, o, found) {
  const vl = le32(d, o), vendor = d.subarray(o + 4, o + 4 + vl);
  let q = o + 4 + vl;
  const n = le32(d, q); q += 4;
  for (let k = 0; k < n && q + 4 <= d.length; k++) { const l = le32(d, q), s = ascii(d, q + 4, Math.min(l, 64)), eq = s.indexOf('='); found.add(VC_CAT((eq < 0 ? s : s.slice(0, eq)).toUpperCase())); q += 4 + l; }
  return vendor;
}
// Kept: STREAMINFO, PADDING, SEEKTABLE, CUESHEET (what playing needs); VORBIS_COMMENT, PICTURE, APPLICATION and any other go.
const FLAC_KEEP = new Set([0, 1, 3, 5]);
async function flac(r) {
  const found = new Set();
  const p = await id3v2(r, 0, found);
  if (ascii(await readExact(r, p, 4)) !== 'fLaC') bad('no fLaC');
  const blocks = [];
  let q = p + 4;
  for (;;) {
    const h = await readExact(r, q, 4), type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
    if (q + 4 + len > r.size) bad('block outside');
    blocks.push({ type, off: q, len });
    if (type === 4) { const d = await r.read(q + 4, Math.min(len, 16 * 2 ** 20)); const b4 = found.size; vorbisComments(d, 0, found); if (found.size === b4 && le32(d, 4 + le32(d, 0)) > 0) found.add('other'); }
    if (type === 6) found.add('cover');
    if (!FLAC_KEEP.has(type) && type !== 4 && type !== 6) found.add('other');   // APPLICATION (a riff or bext chunk), any other
    q += 4 + len;
    if (h[0] & 0x80) break;
  }
  // Tags some tools append after the frames (ID3v1, APE, ID3v2): taken off as an MP3's are.
  const end = await tailTags(r, q, found);
  if (!found.size) return { found, plan: null };
  const keep = blocks.filter((x) => FLAC_KEEP.has(x.type)), plan = [enc.encode('fLaC')];
  keep.forEach((x, i) => { const h = Uint8Array.from(Uint8Array.of(x.type | (i === keep.length - 1 ? 0x80 : 0), (x.len >> 16) & 255, (x.len >> 8) & 255, x.len & 255)); plan.push(h, [x.off + 4, x.len]); });
  plan.push([q, end - q]);
  return { found, plan };
}
const OGG_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; t[n] = c >>> 0; } return t; })();
export function oggCrc(b) { let c = 0; for (let i = 0; i < b.length; i++) c = ((c << 8) ^ OGG_T[((c >>> 24) ^ b[i]) & 255]) >>> 0; return c >>> 0; }
/** The pages of an Ogg stream: [{ off, len, type, serial, seq, lacing, dataAt }] (headers only, through the reader). */
async function oggPages(r) {
  const out = [];
  for (let o = 0; o < r.size; ) {
    const h = await readExact(r, o, 27);
    if (ascii(h, 0, 4) !== 'OggS' || h[4] !== 0) bad('not an Ogg page');
    const ns = h[26], lac = await readExact(r, o + 27, ns), body = lac.reduce((a, x) => a + x, 0), len = 27 + ns + body;
    if (o + len > r.size) bad('page outside');
    out.push({ off: o, len, type: h[5], serial: le32(h, 14), seq: le32(h, 18), lacing: Uint8Array.from(lac), dataAt: o + 27 + ns });
    o += len;
  }
  return out;
}
function oggPage(type, granule, serial, seq, lacing, data) {
  const b = new Uint8Array(27 + lacing.length + data.length);
  b.set(enc.encode('OggS')); b[5] = type;
  if (granule < 0) b.fill(0xff, 6, 14);
  putLe32(b, 14, serial); putLe32(b, 18, seq); b[26] = lacing.length; b.set(lacing, 27); b.set(data, 27 + lacing.length);
  putLe32(b, 22, oggCrc(b));
  return b;
}
async function ogg(r) {
  const found = new Set(), pages = await oggPages(r);
  if (!pages.length || pages.some((p) => p.serial !== pages[0].serial)) return { found, plan: null, cannot: true };
  const first = await readExact(r, pages[0].dataAt, Math.min(8, pages[0].len - 27 - pages[0].lacing.length));
  const vorbis = ascii(first, 0, 7) === '\x01vorbis', opus = ascii(first, 0, 8) === 'OpusHead';
  if (!vorbis && !opus) return { found, plan: null, cannot: true };
  const want = vorbis ? 3 : 2, packets = [];
  let cur = [], k = 0, endsClean = false;
  for (; k < pages.length && packets.length < want; k++) {
    const p = pages[k], data = await readExact(r, p.dataAt, p.len - 27 - p.lacing.length);
    let at = 0;
    for (let i = 0; i < p.lacing.length; i++) {
      cur.push(data.subarray(at, at + p.lacing[i])); at += p.lacing[i];
      if (p.lacing[i] < 255) { packets.push(cat(cur)); cur = []; if (packets.length === want) { endsClean = i === p.lacing.length - 1; break; } }
    }
  }
  if (packets.length < want || !endsClean) bad('header packets');
  if (k === 1) bad('one page of headers');   // the comment shares page 0 with the identification header: not a valid stream
  const com = packets[1], off = vorbis ? 7 : 8;
  if (ascii(com, 0, off) !== (vorbis ? '\x03vorbis' : 'OpusTags')) bad('no comment header');
  if (le32(com, off + 4 + le32(com, off)) === 0 && (!opus || com.length === off + 8 + le32(com, off))) return { found, plan: null };
  const vendor = vorbisComments(com, off, found);
  if (!found.size) found.add('other');
  const vl = new Uint8Array(4); putLe32(vl, 0, vendor.length);
  const empty = cat([com.subarray(0, off), vl, vendor, new Uint8Array(4), vorbis ? Uint8Array.of(1) : new Uint8Array(0)]);
  // The header packets after the first laid out on new pages (granule 0 where a packet ends, -1 where none does).
  const segs = [];
  for (const pk of [empty, ...packets.slice(2)]) { let n = pk.length, at = 0; while (n >= 255) { segs.push([pk, at, 255, false]); at += 255; n -= 255; } segs.push([pk, at, n, true]); }
  const out = [];
  let seq = 1, cont = false;
  for (let i = 0; i < segs.length; i += 255) {
    const s = segs.slice(i, i + 255), lac = Uint8Array.from(s.map((x) => x[2])), data = cat(s.map(([pk, a, n]) => pk.subarray(a, a + n)));
    out.push(oggPage(cont ? 1 : 0, s.some((x) => x[3]) ? 0 : -1, pages[0].serial, seq++, lac, data));
    cont = !s.at(-1)[3];
  }
  const delta = seq - k;   // the pages after the headers: renumbered by this many
  const plan = [[0, pages[0].len], ...out];
  if (k < pages.length) {
    if (delta === 0) plan.push([pages[k].off, r.size - pages[k].off]);
    else for (const p of pages.slice(k)) plan.push([p.off, p.len, (b) => { putLe32(b, 18, (le32(b, 18) + delta) >>> 0); putLe32(b, 22, 0); putLe32(b, 22, oggCrc(b)); return b; }]);
  }
  return { found, plan };
}

// ---- the kinds
const EXT = /\.(jpe?g|jfif|png|webp|heic|heif|avif|tiff?|dng|mp4|m4v|mov|qt|3gp|3g2|m4a|aac|pdf|docx|xlsx|pptx|docm|xlsm|pptm|dotx|potx|xltx|mp3|flac|ogg|oga|opus)$/i;
const MIME = /^(image\/(jpeg|png|webp|heic|heif|avif|tiff)|video\/(mp4|quicktime|3gpp2?|x-m4v)|audio\/(mpeg|mp4|x-m4a|flac|x-flac|ogg|opus)|application\/(pdf|vnd\.openxmlformats-officedocument\.[\w.]+))$/i;
/** Might a file of this name (or MIME type) carry metadata this removes? (The strip's line shows for it.) */
export const mayHave = (name, type = '') => EXT.test(String(name ?? '')) || MIME.test(String(type ?? ''));
async function kindOf(r, name) {
  const h = await r.read(0, 64), a = ascii(h);
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'jpeg';
  if (a.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (a.startsWith('RIFF') && a.slice(8, 12) === 'WEBP') return 'webp';
  if (a.slice(4, 8) === 'ftyp') {
    const n = Math.min(be32(h, 0), 64), brands = [a.slice(8, 12)];
    for (let o = 16; o + 4 <= n; o += 4) brands.push(a.slice(o, o + 4));
    return HEIF_BRANDS.has(brands[0]) || (brands.some((x) => HEIF_BRANDS.has(x)) && !brands.some((x) => /^(isom|iso\d|mp4\d|qt  |M4A |M4V |3gp\d|3g2\w|avc1|dash)$/.test(x))) ? 'heif' : 'mp4';
  }
  if (/^(moov|mdat|wide|free|skip)$/.test(a.slice(4, 8)) && be32(h, 0) >= 8) return 'mp4';
  if (a.startsWith('II*\0') || a.startsWith('MM\0*')) return 'tiff';
  if (a.startsWith('II+\0') || a.startsWith('MM\0+')) return 'tiff';
  if (a.startsWith('%PDF-') || ascii(await r.read(0, 1024)).includes('%PDF-')) return 'pdf';
  if (a.startsWith('PK\x03\x04')) return 'zip';
  if (a.startsWith('fLaC')) return 'flac';
  if (a.startsWith('OggS')) return 'ogg';
  if (a.startsWith('ID3')) { const p = await id3v2(r, 0, new Set()); return ascii(await r.read(p, 4)) === 'fLaC' ? 'flac' : 'mp3'; }
  if (h[0] === 0xff && (h[1] & 0xe0) === 0xe0 && /\.mp3$/i.test(name ?? '')) return 'mp3';
  return null;
}
const RUN = { jpeg, png, webp, heif, tiff, mp4, pdf, zip, mp3, flac, ogg };

async function plan(reader, { name = '', max = BIG } = {}) {
  const r = buffered(reader);
  if (r.size === 0) return { kind: null, state: 'unknown', found: [], partial: false };
  let kind = null, x;
  try {
    kind = await kindOf(r, name);
    if (!kind) return { kind: null, state: 'unknown', found: [], partial: false };
    x = await RUN[kind](r, max);
    // Every range the cleaned file copies lies inside the file (a damaged length refused here, not while writing).
    if (x.plan) for (const p of x.plan) if (!(p instanceof Uint8Array) && !(Number.isSafeInteger(p[0]) && Number.isSafeInteger(p[1]) && p[0] >= 0 && p[1] >= 0 && p[0] + p[1] <= r.size)) bad('a range outside the file');
  } catch (e) { if (e instanceof Bad || e instanceof RangeError) return { kind, state: 'cannot', found: [], partial: false }; throw e; }
  if (kind === 'zip') { if (x.notOffice) return { kind, state: 'unknown', found: [], partial: false }; kind = 'office'; }
  const found = x.found ? sorted(x.found) : [];
  const state = x.tooLarge ? 'too_large' : x.encrypted ? 'encrypted' : x.cannot ? 'cannot' : x.plan ? 'found' : 'none';
  return { kind, state, found, partial: !!x.partial, plan: state === 'found' ? x.plan : null, r };
}
/**
 * Whether a send must stop here: removal was asked and this file is of a kind known here that could not be cleaned
 * (damaged or a form not cleaned here, as a fragmented MP4 or a ZIP64; too large; an encrypted PDF) → { why } | null. Such
 * a file goes only when the operator keeps its metadata for it (keep_metadata, --keep-metadata). A partial clean goes,
 * said (partial). A kind not known here (unknown: a text, an archive, AAC, MKV) carries nothing this knows how to remove
 * and goes as it is, its state in the answer.
 */
export function refusal(meta) {
  const st = meta?.state;
  const why = st === 'cannot' ? 'it is damaged, or of a form this cannot clean'
    : st === 'too_large' ? `it is over ${BIG / 2 ** 20} MiB, the most read whole here`
      : st === 'encrypted' ? 'it is an encrypted PDF' : null;
  return why ? { why } : null;
}
/** The line a refused send says (refusal), the way to keep given by keep ("pass --keep-metadata", "set keep_metadata: true"). */
export const refusalLine = (name, why, keep = 'pass --keep-metadata') => `metadata could not be removed from ${name}: ${why}; ${keep} to send it as it is`;
/** What removal would take out of the file the reader reads (nothing written). */
export async function inspect(reader, o = {}) { const { plan: _p, r: _r, ...x } = await plan(reader, o); return x; }
/** The file cleaned, written in order to write(bytes) when state is 'found' (else nothing is written) → inspect's answer and size. */
export async function clean(reader, write, o = {}) {
  const { plan: p, r, ...x } = await plan(reader, o);
  if (x.state !== 'found') return x;
  await emit(r, p, write);
  return { ...x, size: planSize(p) };
}
/** Bytes in memory cleaned → { bytes: the cleaned copy (or the same array when nothing goes), kind, state, found, partial }. */
export async function cleanBytes(bytes, o = {}) {
  const parts = [], x = await clean(bytesReader(bytes), (b) => { parts.push(Uint8Array.from(b)); }, o);
  return { ...x, bytes: x.state === 'found' ? cat(parts) : bytes };
}
