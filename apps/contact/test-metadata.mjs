// SPDX-License-Identifier: AGPL-3.0-only
// Metadata on send (metadata.mjs): fixtures made here, one per kind (a JPEG with Exif, GPS, XMP, IPTC, a comment and ICC; a
// PNG with tEXt, eXIf and tIME; a WebP with EXIF and XMP; an MP4 with moov/udta, a ©xyz GPS tag and a meta box; a PDF with
// Info and XMP; a DOCX with core, app and custom properties; an MP3 with ID3v2 and ID3v1; a FLAC, an Ogg Vorbis file, a TIFF
// and a HEIC). Each is cleaned and the result parsed again by walkers written here, apart from the module (JPEG markers, PNG
// chunks with their CRCs, RIFF chunks, MP4 boxes with sizes summing to the file and chunk offsets still on their bytes, the
// PDF's xref, the ZIP's entries and CRCs, Ogg pages and CRCs); the list of what was removed is checked, a second clean finds
// nothing, keep leaves the bytes as they are. Then the setting's default, the host's flag (transfer-node prepare, carrier
// sendFile) and a file over the reading limit.
//   node apps/contact/test-metadata.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { deflateRawSync, deflateSync, inflateRawSync, crc32 as zcrc } from 'node:zlib';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as M from './metadata.mjs';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const enc = new TextEncoder(), dec = new TextDecoder();
const u8 = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
const s8 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const b16 = (v) => Uint8Array.of(v >> 8, v & 255), b32 = (v) => Uint8Array.of(v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const l16 = (v) => Uint8Array.of(v & 255, v >> 8), l32 = (v) => Uint8Array.of(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24);
const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3], le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const asc = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
const has = (b, s) => Buffer.from(b).includes(Buffer.from(s, 'latin1'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- a TIFF (big-endian) with IFD0 tags, an Exif IFD and a GPS IFD: { bytes } from offset 0 (its own header).
function tiffBlock({ orientation = 6, thumb = false } = {}) {
  // Layout: header 8 | IFD0 at 8 (n entries) | Exif IFD | GPS IFD | values
  const ifd0 = [], exif = [], gps = [], vals = [];
  const str = (s) => s8(`${s}\0`);
  // Entries as [tag, type, count, value or bytes]
  ifd0.push([0x010f, 2, 'Pixelcam\0'], [0x0110, 2, 'PX-9 Pro\0'], [0x0112, 3, orientation], [0x0131, 2, 'Firmware 1.2\0'], [0x0132, 2, '2026:05:01 10:20:30\0'], [0x8769, 4, 'EXIF'], [0x8825, 4, 'GPS']);
  exif.push([0x9003, 2, '2026:05:01 10:20:30\0'], [0x829a, 5, [1, 125]], [0xa431, 2, 'SN123456\0']);
  gps.push([0x0001, 2, 'N\0'], [0x0002, 5, [48, 1, 51, 1, 2932, 100]], [0x0003, 2, 'E\0'], [0x0004, 5, [2, 1, 17, 1, 4000, 100]]);
  const size = (n) => 2 + n * 12 + 4;
  const o0 = 8, oe = o0 + size(ifd0.length), og = oe + size(exif.length);
  let ov = og + size(gps.length);
  const out = [];
  const ifd = (list, next) => {
    const parts = [b16(list.length)];
    for (const [tag, type, v] of list) {
      let count, field;
      if (v === 'EXIF') { count = 1; field = b32(oe); }
      else if (v === 'GPS') { count = 1; field = b32(og); }
      else if (type === 3) { count = 1; field = u8(b16(v), b16(0)); }
      else if (type === 5) { count = v.length / 2; const d = u8(...v.map((x) => b32(x))); field = b32(ov); vals.push(d); ov += d.length; }
      else { const d = s8(v); count = d.length; if (d.length <= 4) field = u8(d, new Uint8Array(4 - d.length)); else { field = b32(ov); vals.push(d); ov += d.length; } }
      parts.push(b16(tag), b16(type), b32(count), field);
    }
    parts.push(b32(next));
    return u8(...parts);
  };
  out.push(s8('MM\0*'), b32(8));
  const thumbAt = thumb ? 1 : 0;
  out.push(ifd(ifd0, 0), ifd(exif, 0), ifd(gps, 0));
  void thumbAt; void str;
  return u8(...out, ...vals);
}
const app = (m, payload) => u8(Uint8Array.of(0xff, m), b16(payload.length + 2), payload);
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="PhotoApp 3" xmp:CreateDate="2026-05-01"><dc:creator><rdf:Seq><rdf:li>Ann Example</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>';

// ---- independent walkers
function walkJpeg(b) {
  const segs = [];
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let p = 2;
  for (;;) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xd9) { segs.push({ m, off: p }); return p + 2 === b.length ? segs : null; }
    const len = (b[p + 2] << 8) | b[p + 3];
    segs.push({ m, off: p, len, data: b.subarray(p + 4, p + 2 + len) });
    p += 2 + len;
    if (m === 0xda) { while (p < b.length - 1 && !(b[p] === 0xff && b[p + 1] !== 0 && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++; }
  }
}
function walkPng(b) {
  if (asc(b, 0, 8) !== '\x89PNG\r\n\x1a\n') return null;
  const out = [];
  for (let p = 8; p < b.length;) {
    const len = be32(b, p), type = asc(b, p + 4, 4), crc = be32(b, p + 8 + len);
    if (crc !== zcrc(b.subarray(p + 4, p + 8 + len))) return null;
    out.push(type); p += 12 + len;
    if (type === 'IEND') return p === b.length ? out : null;
  }
  return null;
}
function walkRiff(b) {
  if (asc(b, 0, 4) !== 'RIFF' || le32(b, 4) + 8 !== b.length || asc(b, 8, 4) !== 'WEBP') return null;
  const out = [];
  for (let p = 12; p < b.length;) { const len = le32(b, p + 4); out.push(asc(b, p, 4)); p += 8 + len + (len & 1); if (p > b.length) return null; }
  return out;
}
function walkBoxes(b, o, end, path = '', out = []) {
  while (o < end) {
    const size = be32(b, o), type = asc(b, o + 4, 4);
    if (size < 8 || o + size > end) return null;
    out.push({ path: `${path}/${type}`, off: o, size });
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts'].includes(type) && !walkBoxes(b, o + 8, o + size, `${path}/${type}`, out)) return null;
    o += size;
  }
  return o === end ? out : null;
}

// ================================================================ JPEG
const PROBE = Buffer.from('/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAgAEAMBEgACEgADEgD/2gAMAwEAAhEDEQA/AJ/ABf4AP//Z', 'base64');
const probeRest = (() => { const b = new Uint8Array(PROBE); return b.subarray(2 + 2 + ((b[4] << 8) | b[5])); })();   // after SOI and its APP1
const ICC = app(0xe2, u8(s8('ICC_PROFILE\0'), Uint8Array.of(1, 1), s8('fake-icc-profile-bytes')));
const JPEG = u8(Uint8Array.of(0xff, 0xd8), app(0xe0, s8('JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00')), app(0xe1, u8(s8('Exif\0\0'), tiffBlock())), ICC,
  app(0xe1, u8(s8('http://ns.adobe.com/xap/1.0/\0'), enc.encode(XMP))), app(0xed, u8(s8('Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\x10'), Uint8Array.of(0x1c, 2, 80, 0, 3), s8('Ann'), Uint8Array.of(0x1c, 2, 90, 0, 5), s8('Paris'))),
  app(0xfe, s8('taken on holiday')), probeRest, s8('MOTIONPHOTO-TRAILER'));
{
  const i = await M.inspect(M.bytesReader(JPEG));
  ok(i.kind === 'jpeg' && i.state === 'found' && i.found.join() === 'location,camera,date,author,software,comment,other', `jpeg: found location, camera, date, author, software, comment, other (${i.found})`);
  const c = await M.cleanBytes(JPEG), w = walkJpeg(c.bytes);
  ok(w !== null, 'jpeg: the cleaned file walks marker by marker to EOI at its end');
  const app1 = w?.filter((x) => x.m === 0xe1) ?? [];
  ok(app1.length === 1 && app1[0].len === 34 && asc(app1[0].data, 0, 6) === 'Exif\0\0' && app1[0].data[6 + 8 + 2 + 9] === 6, 'jpeg: one APP1 left: the 34-byte Exif with orientation 6 alone (the photo stays upright)');
  ok(w?.some((x) => x.m === 0xe2 && asc(x.data, 0, 11) === 'ICC_PROFILE') && !w?.some((x) => x.m === 0xed || x.m === 0xfe), 'jpeg: ICC kept; IPTC (APP13) and the comment gone');
  ok(!has(c.bytes, 'Pixelcam') && !has(c.bytes, 'Ann') && !has(c.bytes, 'Paris') && !has(c.bytes, 'MOTIONPHOTO') && !has(c.bytes, 'xmpmeta'), 'jpeg: no camera name, author, place, XMP or trailer left');
  ok(same(c.bytes.subarray(c.bytes.length - probeRest.length), probeRest), 'jpeg: the picture (tables, frame, scan) byte for byte');
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none', 'jpeg: cleaned again → nothing found');
  // Upright already: no Exif left at all.
  const up = u8(Uint8Array.of(0xff, 0xd8), app(0xe1, u8(s8('Exif\0\0'), tiffBlock({ orientation: 1 }))), probeRest), cu = await M.cleanBytes(up);
  ok(cu.state === 'found' && !walkJpeg(cu.bytes)?.some((x) => x.m === 0xe1), 'jpeg: orientation 1 → no APP1 left');
}

// ================================================================ PNG
const chunk = (type, data) => u8(b32(data.length), s8(type), data, b32(zcrc(u8(s8(type), data))));
const IHDR = chunk('IHDR', u8(b32(1), b32(1), Uint8Array.of(8, 2, 0, 0, 0))), IDAT = chunk('IDAT', deflateSync(Uint8Array.of(0, 255, 0, 0))), IEND = chunk('IEND', new Uint8Array(0));
const PNG = u8(s8('\x89PNG\r\n\x1a\n'), IHDR, chunk('iCCP', u8(s8('icc\0\0'), deflateSync(s8('profile')))), chunk('tEXt', s8('Author\0Ann Example')), chunk('eXIf', tiffBlock()), chunk('tIME', Uint8Array.of(7, 234, 5, 1, 10, 20, 30)), IDAT, IEND);
{
  const c = await M.cleanBytes(PNG), w = walkPng(c.bytes);
  ok(c.kind === 'png' && c.found.join() === 'location,camera,date,author,software', `png: found location, camera, date, author, software (${c.found})`);
  ok(w?.join() === 'IHDR,iCCP,IDAT,IEND', `png: chunks with valid CRCs IHDR, iCCP, IDAT, IEND (${w})`);
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none' && M.crc32(s8('IEND')) === zcrc(s8('IEND')), 'png: cleaned again → nothing; crc32 as zlib\'s');
}

// ================================================================ WebP
const rchunk = (id, d) => u8(s8(id), l32(d.length), d, d.length & 1 ? new Uint8Array(1) : new Uint8Array(0));
const riff = (...ch) => { const body = u8(s8('WEBP'), ...ch); return u8(s8('RIFF'), l32(body.length), body); };
const WEBP = riff(rchunk('VP8X', Uint8Array.of(0x2c, 0, 0, 0, 0, 0, 0, 0, 0, 0)), rchunk('ICCP', s8('icc-bytes')), rchunk('VP8L', Uint8Array.of(0x2f, 0, 0, 0, 0)), rchunk('EXIF', tiffBlock()), rchunk('XMP ', enc.encode(XMP)));
{
  const c = await M.cleanBytes(WEBP), w = walkRiff(c.bytes);
  ok(c.kind === 'webp' && c.found.includes('location') && c.found.includes('author') && c.found.includes('software'), `webp: found location, author, software (${c.found})`);
  ok(w?.join() === 'VP8X,ICCP,VP8L' && c.bytes[20] === 0x20, `webp: RIFF size right, chunks VP8X, ICCP, VP8L; VP8X flags: ICC only (${w}, ${c.bytes[20]})`);
}

// ================================================================ MP4
const box = (type, ...kids) => { const body = u8(...kids); return u8(b32(8 + body.length), s8(type), body); };
const full = (type, v, ...kids) => box(type, Uint8Array.of(v, 0, 0, 0), ...kids);
function mp4({ moovFirst = true } = {}) {
  const payload = s8('FRAME-ONE...FRAME-TWO..');   // two chunks: at 0 and at 12 in mdat
  const build = (mdatAt) => {
    const stco = full('stco', 0, b32(2), b32(mdatAt + 8), b32(mdatAt + 8 + 12));
    const trak = box('trak', full('tkhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(72)),
      box('mdia', full('mdhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(12)), full('hdlr', 0, new Uint8Array(4), s8('vide'), new Uint8Array(13)),
        box('minf', box('stbl', full('stsd', 0, b32(0)), stco))), box('udta', box('name', s8('Track'))));
    const udta = box('udta', box('\xa9xyz', b16(18), b16(0), s8('+48.8577+002.2950/')), box('\xa9mak', b16(5), b16(0), s8('Phone')));
    const meta = full('meta', 0, full('hdlr', 0, new Uint8Array(4), s8('mdta'), new Uint8Array(13)), box('keys', b32(0), b32(1), b32(44), s8('mdta'), s8('com.apple.quicktime.location.ISO6709')), box('ilst', s8('xx')));
    return box('moov', full('mvhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(88)), trak, udta, meta);
  };
  const ftyp = box('ftyp', s8('isom'), b32(512), s8('isommp41')), topMeta = full('meta', 0, box('hdlr', s8('x'))), mdat = box('mdat', payload);
  if (moovFirst) { const len = build(0).length, at = ftyp.length + len + topMeta.length; return u8(ftyp, build(at), topMeta, mdat); }
  const at = ftyp.length + topMeta.length; return u8(ftyp, topMeta, mdat, build(at));
}
for (const moovFirst of [true, false]) {
  const src = mp4({ moovFirst }), c = await M.cleanBytes(src), w = walkBoxes(c.bytes, 0, c.bytes.length);
  const lab = moovFirst ? 'moov before mdat' : 'moov after mdat';
  ok(c.kind === 'mp4' && c.found.join() === 'location,camera,date,software,other', `mp4 (${lab}): found location (©xyz, ISO6709), camera, date, software, other (${c.found})`);
  ok(w !== null && !w.some((x) => /udta|meta/.test(x.path)), `mp4 (${lab}): boxes sum to the file; no udta or meta anywhere`);
  const stco = w?.find((x) => x.path.endsWith('/stco')), mdat = w?.find((x) => x.path === '/mdat');
  const o1 = stco && be32(c.bytes, stco.off + 16), o2 = stco && be32(c.bytes, stco.off + 20);
  ok(stco && asc(c.bytes, o1, 9) === 'FRAME-ONE' && asc(c.bytes, o2, 9) === 'FRAME-TWO' && mdat && Buffer.from(src).includes(Buffer.from(c.bytes.subarray(mdat.off, mdat.off + mdat.size))),
    `mp4 (${lab}): every chunk offset still points at its frame`);
  const mvhd = w?.find((x) => x.path === '/moov/mvhd');
  ok(mvhd && be32(c.bytes, mvhd.off + 12) === 0 && be32(c.bytes, mvhd.off + 16) === 0 && !has(c.bytes, '+48.8577'), `mp4 (${lab}): creation and modification times 0; the place gone`);
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none', `mp4 (${lab}): cleaned again → nothing`);
}
{
  // Through a reader, written piece by piece.
  const src = mp4(), out = [];
  await M.clean({ size: src.length, read: async (o, n) => src.subarray(o, Math.min(src.length, o + n)) }, (b) => { out.push(Uint8Array.from(b)); });
  const all = u8(...out);
  ok(walkBoxes(all, 0, all.length) !== null && all.length < src.length, 'mp4: cleaned through a reader, written piece by piece');
  const frag = u8(box('ftyp', s8('iso6'), b32(0)), box('moov', box('udta', box('\xa9xyz', s8('+1+2/')))), box('moof', s8('x')), box('mdat', s8('y')));
  const fi = await M.inspect(M.bytesReader(frag));
  ok(fi.state === 'cannot', `mp4: a fragmented file → cannot (${fi.state})`);
  ok(fi.found.includes('location'), `mp4: a fragmented file's GPS in moov/udta is named in found (${fi.found})`);
  // In a trak's meta and with set times: location and date named, still not cleaned.
  const frag2 = u8(box('ftyp', s8('iso6'), b32(0)), box('moov', full('mvhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(88)),
    box('trak', full('meta', 0, box('keys', s8('com.apple.quicktime.location.ISO6709'))))), box('moof', s8('x')), box('mdat', s8('y')));
  const f2 = await M.inspect(M.bytesReader(frag2));
  ok(f2.state === 'cannot' && f2.found.join() === 'location,date', `mp4: a fragmented file's trak meta and mvhd times → location, date (${f2.state} ${f2.found})`);
}

// ================================================================ PDF
function pdfOf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    null,
    '<< /Author (Ann \\(the\\) Example) /Producer (WriterApp 7) /CreationDate (D:20260501102030Z) /Title <48656c6c6f> >>',
  ];
  let s = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(s.length);
    if (o === null) s += `${i + 1} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${XMP.length} >>\nstream\n${XMP}\nendstream\nendobj\n`;
    else s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return s8(s);
}
function xrefOk(b) {
  const s = Buffer.from(b).toString('latin1'), sx = Number(/startxref\s+(\d+)/.exec(s.slice(-64))?.[1]);
  if (!s.startsWith('xref', sx)) return false;
  const lines = s.slice(sx).split('\n'), n = Number(lines[1].split(' ')[1]);
  for (let i = 1; i < n; i++) { const off = Number(lines[2 + i].slice(0, 10)); if (!s.startsWith(`${i} 0 obj`, off)) return false; }
  return true;
}
{
  const src = pdfOf(), c = await M.cleanBytes(src), s = Buffer.from(c.bytes).toString('latin1');
  ok(c.kind === 'pdf' && c.found.join() === 'date,author,software,title,other' && !c.partial, `pdf: found date, author, software, title, other (${c.found})`);
  ok(c.bytes.length === src.length && xrefOk(c.bytes) && xrefOk(src), 'pdf: the same length; every xref entry still on its object');
  ok(!/Ann|WriterApp|D:2026|xmpmeta|\/Metadata\s+\d/.test(s) && /5 0 obj\n<<\s+>>/.test(s) && /\/Type \/Catalog \/Pages 2 0 R\s+>>/.test(s), 'pdf: Info emptied, the XMP stream blanked, the /Metadata reference gone; the catalog still a dictionary');
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none', 'pdf: cleaned again → nothing');
  const encd = s8(Buffer.from(src).toString('latin1').replace('/Info 5 0 R', '/Info 5 0 R /Encrypt 9 0 R'));
  const ei = await M.cleanBytes(encd);
  ok(ei.state === 'encrypted' && ei.bytes === encd, 'pdf: encrypted → kept as is ("cannot remove")');
  const big = await M.inspect(M.bytesReader(src), { max: 100 });
  ok(big.state === 'too_large', 'pdf: over the reading limit → too_large (the choice stays, nothing removed)');
}

// ================================================================ DOCX
function zipOf(entries, { comment = '' } = {}) {
  const locals = [], cds = [];
  let at = 0;
  for (const [name, text, deflate] of entries) {
    const data = enc.encode(text), comp = deflate ? deflateRawSync(data) : data, nb = enc.encode(name), crc = zcrc(data);
    const lh = u8(l32(0x04034b50), l16(20), l16(0), l16(deflate ? 8 : 0), l16(0), l16(0x21), l32(crc), l32(comp.length), l32(data.length), l16(nb.length), l16(0), nb);
    cds.push(u8(l32(0x02014b50), l16(20), l16(20), l16(0), l16(deflate ? 8 : 0), l16(0), l16(0x21), l32(crc), l32(comp.length), l32(data.length), l16(nb.length), l16(0), l16(0), l16(0), l16(0), l32(0), l32(at), nb));
    locals.push(lh, comp); at += lh.length + comp.length;
  }
  const cd = u8(...cds), cm = enc.encode(comment);
  return u8(...locals, cd, l32(0x06054b50), l16(0), l16(0), l16(entries.length), l16(entries.length), l32(cd.length), l32(at), l16(cm.length), cm);
}
function readZip(b) {
  let e = -1;
  for (let i = b.length - 22; i >= 0; i--) if (le32(b, i) === 0x06054b50) { e = i; break; }
  if (e < 0) return null;
  const n = b[e + 10] | (b[e + 11] << 8), cdSize = le32(b, e + 12), cdOff = le32(b, e + 16);
  if (cdOff + cdSize !== e) return null;
  const out = new Map();
  for (let o = cdOff, k = 0; k < n; k++) {
    if (le32(b, o) !== 0x02014b50) return null;
    const method = b[o + 10], crc = le32(b, o + 16), cs = le32(b, o + 20), nl = b[o + 28] | (b[o + 29] << 8), xl = b[o + 30] | (b[o + 31] << 8), cl = b[o + 32] | (b[o + 33] << 8), lho = le32(b, o + 42);
    const name = dec.decode(b.subarray(o + 46, o + 46 + nl));
    if (le32(b, lho) !== 0x04034b50 || dec.decode(b.subarray(lho + 30, lho + 30 + (b[lho + 26] | (b[lho + 27] << 8)))) !== name) return null;
    const at = lho + 30 + (b[lho + 26] | (b[lho + 27] << 8)) + (b[lho + 28] | (b[lho + 29] << 8)), raw = b.subarray(at, at + cs), data = method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw;
    if (zcrc(data) !== crc) return null;
    out.set(name, dec.decode(data));
    o += 46 + nl + xl + cl;
  }
  return out;
}
const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="x"/><Override PartName="/docProps/core.xml" ContentType="c"/><Override PartName="/docProps/app.xml" ContentType="a"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="d" Target="word/document.xml"/><Relationship Id="rId2" Type="c" Target="docProps/core.xml"/><Relationship Id="rId3" Type="a" Target="docProps/app.xml"/><Relationship Id="rId4" Type="u" Target="docProps/custom.xml"/></Relationships>';
const CORE = '<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:title>Plan</dc:title><dc:creator>Ann Example</dc:creator><cp:lastModifiedBy>Bo</cp:lastModifiedBy><dcterms:created>2026-05-01T10:20:30Z</dcterms:created></cp:coreProperties>';
const APPX = '<?xml version="1.0"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>WordApp</Application><Company>Example Ltd</Company><TotalTime>42</TotalTime></Properties>';
const DOC = '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>';
{
  const src = zipOf([['[Content_Types].xml', CT, true], ['_rels/.rels', RELS, true], ['word/document.xml', DOC, true], ['docProps/core.xml', CORE, true], ['docProps/app.xml', APPX, false], ['docProps/custom.xml', '<Properties><property name="Client">X</property></Properties>', true]], { comment: 'made by me' });
  const c = await M.cleanBytes(src, { name: 'plan.docx' }), z = readZip(c.bytes);
  ok(c.kind === 'office' && c.found.join() === 'date,author,software,title,other', `docx: found date, author, software, title, other (${c.found})`);
  ok(z !== null && [...z.keys()].join() === '[Content_Types].xml,_rels/.rels,word/document.xml,docProps/core.xml,docProps/app.xml', `docx: every entry intact (local headers, CRCs), custom.xml gone (${z && [...z.keys()]})`);
  ok(z?.get('word/document.xml') === DOC && !/Ann|Bo<|Example Ltd|WordApp|2026/.test(`${z?.get('docProps/core.xml')}${z?.get('docProps/app.xml')}`) && /<cp:coreProperties [^>]*\/>$/.test(z?.get('docProps/core.xml') ?? ''), 'docx: the document as it was; core.xml and app.xml their empty valid form');
  ok(!/custom\.xml/.test(z?.get('[Content_Types].xml') ?? 'custom.xml') && !/custom\.xml/.test(z?.get('_rels/.rels') ?? 'custom.xml') && /document\.xml/.test(z?.get('_rels/.rels') ?? ''), 'docx: custom.xml\'s content type and relationship removed, the others kept');
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none', 'docx: cleaned again → nothing');
  const plainZip = zipOf([['a.txt', 'hi', false]]);
  ok((await M.inspect(M.bytesReader(plainZip))).state === 'unknown', 'zip: not an Office file → unknown (kept as is, "cannot check")');
}

// ================================================================ MP3
const syncsafe = (n) => Uint8Array.of((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127);
const frame = (id, d) => u8(s8(id), b32(d.length), Uint8Array.of(0, 0), d);
const id3body = u8(frame('TIT2', s8('\0Song')), frame('TPE1', s8('\0Ann')), frame('APIC', s8('\0image/jpeg\0\x03\0JPEGDATA')), new Uint8Array(20));
const AUDIO = u8(Uint8Array.of(0xff, 0xfb, 0x90, 0x64), new Uint8Array(413));
const v1 = u8(s8('TAG'), s8('Song'.padEnd(30, '\0')), s8('Ann'.padEnd(30, '\0')), new Uint8Array(30), s8('2026'), new Uint8Array(30), Uint8Array.of(0));
const MP3 = u8(s8('ID3'), Uint8Array.of(3, 0, 0), syncsafe(id3body.length), id3body, AUDIO, v1);
{
  const c = await M.cleanBytes(MP3, { name: 'song.mp3' });
  ok(c.kind === 'mp3' && c.found.join() === 'date,author,title,cover,other', `mp3: found date, author, title, cover, other (${c.found})`);
  ok(same(c.bytes, AUDIO), 'mp3: ID3v2 and ID3v1 gone, the audio frames byte for byte');
}

// ================================================================ FLAC, Ogg, TIFF, HEIC
{
  const vc = u8(l32(6), s8('vendor'), l32(2), l32(10), s8('ARTIST=Ann'), l32(14), s8('LOCATION=Oslo'));
  const blk = (type, d, last) => u8(Uint8Array.of(type | (last ? 0x80 : 0), d.length >> 16, (d.length >> 8) & 255, d.length & 255), d);
  const FL = u8(s8('fLaC'), blk(0, new Uint8Array(34), false), blk(4, vc, false), blk(6, s8('picture'), false), blk(1, new Uint8Array(8), true), s8('FRAMES'));
  const c = await M.cleanBytes(FL);
  ok(c.kind === 'flac' && c.found.join() === 'location,author,cover' && same(c.bytes, u8(s8('fLaC'), blk(0, new Uint8Array(34), false), blk(1, new Uint8Array(8), true), s8('FRAMES'))), `flac: comments and picture gone, the last block flagged (${c.found})`);
}
function oggPage(type, granule, seq, packets) {
  const lac = [], data = [];
  for (const p of packets) { let n = p.length; while (n >= 255) { lac.push(255); n -= 255; } lac.push(n); data.push(p); }
  const b = u8(s8('OggS'), Uint8Array.of(0, type), granule < 0 ? new Uint8Array(8).fill(255) : u8(l32(granule), l32(0)), l32(77), l32(seq), l32(0), Uint8Array.of(lac.length), Uint8Array.from(lac), ...data);
  const c = M.oggCrc(b); b.set(l32(c), 22);
  return b;
}
function walkOgg(b) {
  const out = [];
  for (let o = 0; o < b.length;) {
    if (asc(b, o, 4) !== 'OggS') return null;
    const ns = b[o + 26], len = 27 + ns + b.subarray(o + 27, o + 27 + ns).reduce((a, x) => a + x, 0), p = Uint8Array.from(b.subarray(o, o + len)), crc = le32(p, 22);
    p.set(l32(0), 22);
    if (M.oggCrc(p) !== crc) return null;
    out.push(le32(b, o + 18)); o += len;
  }
  return out;
}
{
  const id = u8(s8('\x01vorbis'), new Uint8Array(23)), com = u8(s8('\x03vorbis'), l32(4), s8('Xiph'), l32(1), l32(12), s8('TITLE=Hello!'), Uint8Array.of(1)), setup = u8(s8('\x05vorbis'), new Uint8Array(600).fill(7));
  const OGG = u8(oggPage(2, 0, 0, [id]), oggPage(0, 0, 1, [com, setup]), oggPage(0, 1000, 2, [s8('audio-1')]), oggPage(4, 2000, 3, [s8('audio-2')]));
  const c = await M.cleanBytes(OGG), w = walkOgg(c.bytes);
  ok(c.kind === 'ogg' && c.found.join() === 'title' && w?.join() === '0,1,2,3' && !has(c.bytes, 'Hello!') && has(c.bytes, 'Xiph') && has(c.bytes, 'audio-2'), `ogg: the comment emptied (vendor kept), every page's CRC valid, pages in order (${c.found}; ${w})`);
  ok((await M.inspect(M.bytesReader(c.bytes))).state === 'none', 'ogg: cleaned again → nothing');
}
{
  const T = tiffBlock(), c = await M.cleanBytes(u8(T, s8('PIXELS')));
  ok(c.kind === 'tiff' && c.found.join() === 'location,camera,date,software' && c.bytes.length === T.length + 6 && !has(c.bytes, 'Pixelcam') && !has(c.bytes, '2026:05'), `tiff: in place, the same length; camera, date and GPS gone (${c.found})`);
  const n0 = (c.bytes[8] << 8) | c.bytes[9];
  ok(n0 === 1 && ((c.bytes[10] << 8) | c.bytes[11]) === 0x0112 && (await M.inspect(M.bytesReader(c.bytes))).state === 'none', `tiff: IFD0 keeps the orientation alone (${n0} entries); cleaned again → nothing`);
}
{
  // A HEIC: ftyp, meta { hdlr, iinf { infe Exif, infe mime XMP }, iloc (both in the file, after meta) }, mdat
  const ex = u8(b32(0), tiffBlock()), xm = enc.encode(XMP);
  const infe = (id, type, extra = new Uint8Array(0)) => full('infe', 2, b16(id), b16(0), s8(type), s8('\0'), extra);
  const build = (at1, at2) => full('meta', 0, full('hdlr', 0, b32(0), s8('pict'), new Uint8Array(13)), full('iinf', 0, b16(2), infe(1, 'Exif'), infe(2, 'mime', s8('application/rdf+xml\0'))),
    full('iloc', 0, Uint8Array.of(0x44, 0x00), b16(2), b16(1), b16(0), b16(1), b32(at1), b32(ex.length), b16(2), b16(0), b16(1), b32(at2), b32(xm.length)));
  const ftyp = box('ftyp', s8('heic'), b32(0), s8('mif1heic')), ml = build(0, 0).length, at1 = ftyp.length + ml + 8, at2 = at1 + ex.length;
  const H = u8(ftyp, build(at1, at2), box('mdat', ex, xm, s8('HEVC-TILES')));
  const c = await M.cleanBytes(H);
  ok(c.kind === 'heif' && c.found.includes('location') && c.found.includes('author') && c.bytes.length === H.length && walkBoxes(c.bytes, 0, c.bytes.length) !== null, `heic: in place, the same length, boxes intact (${c.found})`);
  ok(!has(c.bytes, 'Pixelcam') && !has(c.bytes, 'Ann Example') && has(c.bytes, 'HEVC-TILES') && (await M.inspect(M.bytesReader(c.bytes))).state === 'none', 'heic: the Exif and XMP items blank, the picture untouched; cleaned again → nothing');
}

// ================================================================ unknown, keep, mayHave, a reader in pieces
{
  const txt = enc.encode('just text');
  const u = await M.cleanBytes(txt);
  ok(u.state === 'unknown' && u.bytes === txt, 'a text file → unknown, the same bytes');
  const broken = u8(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff));
  ok((await M.inspect(M.bytesReader(broken))).state === 'cannot', 'a damaged JPEG → cannot (nothing written)');
  ok(M.mayHave('IMG_1.JPG') && M.mayHave('clip.mov') && M.mayHave('x', 'application/pdf') && M.mayHave('a.docx') && M.mayHave('s.opus') && !M.mayHave('notes.txt') && !M.mayHave('a.gif'), 'mayHave: photos, videos, PDF, Office, audio by name or type; not text or GIF');
  // A reader that gives at most 7 bytes a call still works (the bridge may cut a read short only at the end; buffered asks again).
  let calls = 0;
  const r = { size: JPEG.length, read: async (o, n) => { calls++; return JPEG.subarray(o, Math.min(JPEG.length, o + n)); } };
  const parts = [];
  const x = await M.clean(r, (b) => { parts.push(Uint8Array.from(b)); });
  ok(x.state === 'found' && x.size === u8(...parts).length && walkJpeg(u8(...parts)) !== null && calls <= 4, `clean through a reader: written in pieces, few reads through the window (${calls})`);
}

// ================================================================ the host: settings, transfer-node prepare, carrier sendFile
{
  const T = await import('./transfer-node.mjs');
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'sigelo-meta-')), identity = join(dir, 'me.json'), cwd = process.cwd();
  process.chdir(dir);   // the work folder (platform-node.mjs sendable): the files sent are made in it
  try {
    writeFileSync(identity, '{}');
    ok(T.settings({ identity }).keep_metadata === false, 'settings: keep_metadata off by default (metadata removed)');
    const photo = join(dir, 'photo.jpg');
    writeFileSync(photo, JPEG);
    const f1 = await T.prepare({ identity, path: photo });
    ok(f1.file !== photo && f1.name === 'photo.jpg' && f1.size < JPEG.length && f1.meta?.state === 'found' && f1.whole === sha(readFileSync(f1.file)) && !has(readFileSync(f1.file), 'Pixelcam'), 'host: a file sent follows the default: a cleaned copy is hashed and sent, under its own name');
    const f2 = await T.prepare({ identity, path: photo, keepMetadata: true });
    ok(f2.file === photo && f2.whole === sha(JPEG) && f2.meta === undefined, 'host: keep_metadata → the file itself, bytes identical');
    ok(T.settings({ identity, patch: { keep_metadata: true } }).keep_metadata === true && (await T.prepare({ identity, path: photo })).whole === sha(JPEG), 'settings: keep_metadata on → files go as they are');
    T.settings({ identity, patch: { keep_metadata: false } });
    let e = null;
    try { T.settings({ identity, patch: { keep_metadata: 'yes' } }); } catch (x) { e = x; }
    ok(e?.check === 'usage', 'settings: keep_metadata must be true or false');
    // The cleaned copies in <files>/.sent/: gone once every record sending one is over for good; a resumable failure keeps it;
    // the start's sweep takes what is older than 24 h and no record sends; the operator's file is never touched.
    {
      const rec = (id, file, st, reason) => T.state(identity, Math.floor(Date.now() / 1000), (s) => { s.out[id] = { id, to: 'did:sigelo:zBob', contact: 'bob', file, name: 'photo.jpg', size: 1, state: st, ...(reason && { reason }), at: Math.floor(Date.now() / 1000) }; });
      const set = (id, st, reason) => T.state(identity, Math.floor(Date.now() / 1000), (s) => { Object.assign(s.out[id], { state: st }, reason ? { reason } : {}); });
      const a = (await T.prepare({ identity, path: photo })).file, b = (await T.prepare({ identity, path: photo })).file;
      ok(existsSync(a) && existsSync(b) && a !== b && a.includes('/me.files/.sent/'), 'two cleaned copies in <files>/.sent/');
      rec('a1', a, 'active'); rec('a2', a, 'offered'); rec('b1', b, 'active');
      set('a1', 'done');
      ok(existsSync(a), 'a copy two records send: kept while one still goes (a group\'s fan-out)');
      set('a2', 'done');
      ok(!existsSync(a), 'a cleaned copy gone once its transfers completed');
      set('b1', 'failed', 'ice_timeout');
      ok(existsSync(b), 'a failure that can resume (ice_timeout): the copy kept');
      set('b1', 'failed', 'file_changed');
      ok(!existsSync(b), 'a cleaned copy gone after a final failure');
      const c = (await T.prepare({ identity, path: photo })).file, d = (await T.prepare({ identity, path: photo })).file, e2 = (await T.prepare({ identity, path: photo })).file;
      rec('d1', d, 'active');
      const old = (Date.now() - 25 * 3600 * 1000) / 1000;
      utimesSync(c, old, old); utimesSync(d, old, old);
      const n = T.sweepSent({ identity });
      ok(n === 1 && !existsSync(c) && existsSync(d) && existsSync(e2), `the start's sweep: older than 24 h and sent by no record deleted; one still sending and a new one kept (${n})`);
      ok(existsSync(photo) && same(new Uint8Array(readFileSync(photo)), JPEG), 'the operator\'s file untouched throughout');
      // A file removal could not clean: refused (check metadata, the line says how to keep it); kept, it goes as it is.
      const dmg = join(dir, 'damaged.jpg');
      writeFileSync(dmg, u8(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff), s8('GPS-IN-HERE')));
      let no = null;
      try { await T.prepare({ identity, path: dmg }); } catch (x) { no = x; }
      ok(no?.check === 'metadata' && /could not be removed from damaged\.jpg: .*--keep-metadata/.test(no.message) && no.metadata?.state === 'cannot', `host: a damaged JPEG refused unless kept (${no?.message})`);
      const kf = await T.prepare({ identity, path: dmg, keepMetadata: true });
      ok(kf.file === dmg && kf.kept === true, 'host: kept → the file itself, marked kept (a retry keeps it so)');
      ok((await T.inspectMeta({ identity, path: photo })).state === 'found', 'host: inspectMeta reads a file on this computer (POST /api/transfers/metadata on the computer)');
      // A retry of a record that sent the file itself (nothing found then): the file changed since → refused; else cleaned again.
      {
        const E = await import('./transfer-engine.mjs'), io = T.nodeIo(identity), did = 'did:sigelo:zBobRetry', sent = [];
        const carrier = { contacts: () => ({ contacts: [{ did, name: 'bob', tier: 'own' }] }), send: async (to, m) => { sent.push(m); return { status: 'sent' }; } };
        const plain = join(dir, 'plain.jpg');
        writeFileSync(plain, PROBE);
        const f0 = await T.prepare({ identity, path: plain, keepMetadata: true }), st0 = statSync(plain);
        E.state(io, Math.floor(Date.now() / 1000), (s) => { s.out.r1 = { id: 'r1', to: did, contact: 'bob', file: plain, name: 'plain.jpg', size: st0.size, mtimeMs: st0.mtimeMs, sha256: f0.whole, state: 'failed', reason: 'ice_timeout', at: Math.floor(Date.now() / 1000) }; });
        writeFileSync(plain, JPEG);
        let ch = null;
        try { await E.retry({ carrier, io, id: 'r1' }); } catch (x) { ch = x; }
        ok(ch?.check === 'file_changed', `retry: the file changed since it was offered → refused, not sent with what it holds now (${ch?.check})`);
        const st1 = statSync(plain);
        E.state(io, Math.floor(Date.now() / 1000), (s) => { Object.assign(s.out.r1, { size: st1.size, mtimeMs: st1.mtimeMs, state: 'failed' }); });
        const nr = await E.retry({ carrier, io, id: 'r1' });
        ok(nr.file !== plain && nr.orig === plain && !has(readFileSync(nr.file), 'Pixelcam'), 'retry: a record without a cleaned copy is cleaned again');
      }
      const r = await T.nodeIo(identity).prepare({ path: d, doc: d });   // as a resume calls it
      ok(r.file === d && r.whole === sha(readFileSync(d)), 'a resume reads its cleaned copy again (not refused as one of the identity\'s files)');
    }
  } finally { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); }
}
{
  // carrier.sendFile's own cleaning (a file of at most 8 MiB, in memory): the module's cleanBytes, the flag keeps.
  const C = await import('./carrier.mjs');
  ok(typeof C.fileBytesFor === 'function', 'carrier: fileBytesFor exported');
  const a = await C.fileBytesFor(JPEG, 'p.jpg', false), b = await C.fileBytesFor(JPEG, 'p.jpg', true);
  ok(a.length < JPEG.length && !has(a, 'Pixelcam') && b === JPEG, 'carrier: sendFile cleans by default; keepMetadata sends the bytes as they are');
}

// ================================================================ what a cleaned file keeps: only what decoding needs
// (an audit's repros: XMP as attributes, PDF strings and IDs, DNG tags, blocks the category scan did not know, files built
// to hang or crash the walk, a fuzz of every kind).
const jpegOf = (...segs) => u8(Uint8Array.of(0xff, 0xd8), ...segs, Uint8Array.of(0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0xff, 0xd9));
const XMP_ATTR = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" exif:GPSLatitude="48,51.5N" xmp:CreatorTool="Phone 9 Pro"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
{
  // XMP whose properties are attributes of rdf:Description: found, and removed whatever the kinds found say.
  const j = await M.cleanBytes(jpegOf(app(0xe1, u8(s8('http://ns.adobe.com/xap/1.0/\0'), enc.encode(XMP_ATTR)))));
  ok(j.state === 'found' && j.found.includes('location') && !has(j.bytes, 'GPSLatitude') && !has(j.bytes, 'Phone 9'), `jpeg: XMP as attributes found and removed (${j.found})`);
  const empty = await M.cleanBytes(jpegOf(app(0xe1, u8(s8('http://ns.adobe.com/xap/1.0/\0'), s8('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about="" pdf:Producer="P"/></rdf:RDF></x:xmpmeta>')))));
  ok(empty.state === 'found' && !has(empty.bytes, 'Producer'), 'jpeg: any XMP packet goes, whatever it names');
  const w = await M.cleanBytes(riff(rchunk('VP8X', Uint8Array.of(0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0)), rchunk('VP8L', Uint8Array.of(0x2f, 0, 0, 0, 0)), rchunk('XMP ', enc.encode(XMP_ATTR))));
  ok(w.state === 'found' && !has(w.bytes, 'GPSLatitude') && walkRiff(w.bytes) !== null, 'webp: XMP as attributes removed, the RIFF sound');
  const p = await M.cleanBytes(u8(s8('\x89PNG\r\n\x1a\n'), IHDR, chunk('iTXt', u8(s8('XML:com.adobe.xmp\0\0\0\0\0'), enc.encode(XMP_ATTR))), IDAT, IEND));
  ok(p.state === 'found' && !has(p.bytes, 'GPSLatitude'), 'png: XMP as attributes removed');
}
{
  // JPEG: kept SOI, SOF, DHT, DQT, DRI, SOS…EOI, ICC, JFIF (its thumbnail dropped), Adobe APP14; everything else goes.
  const jfxx = app(0xe0, s8('JFXX\0\x10thumbJaneThumb')), fpxr = app(0xe2, s8('FPXR\0secretFPXR')), c2pa = app(0xeb, s8('JP\0\0\0\0\0\x01jumbc2pa claim_generator; author Jane C2PA'));
  const jfif = app(0xe0, u8(s8('JFIF\0\x01\x02\x00\x00\x48\x00\x48'), Uint8Array.of(1, 1), Uint8Array.of(1, 2, 3))), adobe = app(0xee, s8('Adobe\0\x64\0\0\0\0\x02')), dqt = app(0xdb, new Uint8Array(65));
  const c = await M.cleanBytes(u8(jpegOf(jfif, ICC, adobe, dqt, jfxx, fpxr, c2pa, app(0xe5, s8('private'))), s8('TRAILER-AFTER-EOI')));
  const segs = walkJpeg(c.bytes);
  ok(c.state === 'found' && segs !== null && !['JaneThumb', 'secretFPXR', 'Jane C2PA', 'private', 'TRAILER'].some((x) => has(c.bytes, x)), `jpeg: APP11 C2PA, JFXX, FPXR, any other APPn and the tail removed (${c.found})`);
  ok(segs?.some((x) => x.m === 0xe2 && asc(x.data, 0, 11) === 'ICC_PROFILE') && segs.some((x) => x.m === 0xee) && segs.some((x) => x.m === 0xdb) && segs.some((x) => x.m === 0xe0 && x.len === 16), 'jpeg: ICC, Adobe APP14 and DQT kept; JFIF kept without its thumbnail');
  // PNG: only the decoding chunks stay (caBX, a private chunk go).
  const pc = await M.cleanBytes(u8(s8('\x89PNG\r\n\x1a\n'), IHDR, chunk('caBX', s8('c2pa Jane PNG')), chunk('prVt', s8('Jane priv')), chunk('pHYs', new Uint8Array(9)), IDAT, IEND));
  ok(pc.state === 'found' && !has(pc.bytes, 'Jane') && has(pc.bytes, 'pHYs') && walkPng(pc.bytes) !== null, 'png: caBX and a private chunk removed, pHYs kept, the chunks sound');
}
{
  // MP3: an ID3v2 tag appended (its 3DI footer) and Lyrics3 at the end; FLAC: an APPLICATION block (riff, bext).
  const tag = (fr, footer) => { const h = u8(s8('ID3'), Uint8Array.of(4, 0, footer ? 0x10 : 0), syncsafe(fr.length)); return footer ? u8(h, fr, s8('3DI'), Uint8Array.of(4, 0, 0x10), syncsafe(fr.length)) : u8(h, fr); };
  const f4 = (id, t) => { const d = u8(Uint8Array.of(3), s8(t)); return u8(s8(id), Uint8Array.of(0, 0, 0, d.length, 0, 0), d); };
  const lyr = u8(s8('LYRICSBEGIN'), s8('IND0000210AUT00010Jane Lyric'), s8('000043LYRICS200'));
  const m = await M.cleanBytes(u8(tag(f4('TIT2', 'Song'), false), AUDIO, lyr, tag(f4('TPE1', 'Jane Appended'), true)), { name: 'a.mp3' });
  ok(m.state === 'found' && !['Song', 'Jane Appended', 'Jane Lyric', '3DI', 'LYRICS'].some((x) => has(m.bytes, x)) && same(m.bytes, AUDIO), `mp3: the appended ID3v2 and Lyrics3 removed, the audio alone left (${m.found})`);
  const blk = (t, d, last) => u8(Uint8Array.of(t | (last ? 0x80 : 0), (d.length >> 16) & 255, (d.length >> 8) & 255, d.length & 255), d);
  const fl = await M.cleanBytes(u8(s8('fLaC'), blk(0, new Uint8Array(34), false), blk(2, s8('riffLIST....INFOIART Jane Riff bext JaneLaptop'), true), s8('FRAMES')));
  ok(fl.state === 'found' && !has(fl.bytes, 'Jane') && has(fl.bytes, 'FRAMES') && fl.bytes[4] === 0x80, 'flac: an APPLICATION block removed, STREAMINFO the last block');
}
{
  // Office: the document's thumbnail (with its relationship) and a workbook's x15ac:absPath removed.
  const ct = CT.replace('</Types>', '<Default Extension="jpeg" ContentType="image/jpeg"/></Types>'), rels = RELS.replace('</Relationships>', '<Relationship Id="rId9" Type="t" Target="docProps/thumbnail.jpeg"/></Relationships>');
  const wb = '<workbook xmlns:mc="m"><mc:AlternateContent xmlns:mc="m"><mc:Choice Requires="x15"><x15ac:absPath url="C:\\Users\\jane\\Docs\\" xmlns:x15ac="x"/></mc:Choice></mc:AlternateContent><sheets/></workbook>';
  const src = zipOf([['[Content_Types].xml', ct, true], ['_rels/.rels', rels, true], ['xl/workbook.xml', wb, true], ['docProps/thumbnail.jpeg', 'JPEG-THUMB-Jane', false]]);
  const c = await M.cleanBytes(src, { name: 'b.xlsx' }), z = readZip(c.bytes);
  ok(c.state === 'found' && c.found.includes('thumbnail') && z !== null && !z.has('docProps/thumbnail.jpeg') && !/thumbnail/.test(z.get('_rels/.rels') ?? 'thumbnail'), `office: docProps/thumbnail.jpeg and its relationship removed (${c.found})`);
  ok(z !== null && !/absPath|jane/.test(z.get('xl/workbook.xml') ?? 'absPath') && /<sheets\/>/.test(z.get('xl/workbook.xml') ?? ''), 'office: x15ac:absPath removed, the workbook kept');
}
{
  // TIFF and DNG: an allow-list; the camera's serial, the raw file's name, the unique model, private data, a document name go.
  const strs = { 0x0100: null, 0x010d: 'C:\\Users\\jane\\shoot\\x.tif\0', 0x010f: 'Canon\0', 0xc614: 'Canon EOS R5 uniq\0', 0xc62f: 'SERIAL-0042137\0', 0xc634: 'PRIVATE-BLOB\0', 0xc68b: 'IMG_JANE_0001.CR3\0' };
  const tags = Object.keys(strs).map(Number), n = tags.length, ifdAt = 8, dataAt = ifdAt + 2 + n * 12 + 4, b = new Uint8Array(dataAt + 200), dv = new DataView(b.buffer);
  b.set(s8('MM')); dv.setUint16(2, 42); dv.setUint32(4, ifdAt); dv.setUint16(ifdAt, n);
  let d = dataAt;
  tags.forEach((t, k) => { const at = ifdAt + 2 + k * 12; dv.setUint16(at, t); if (strs[t] === null) { dv.setUint16(at + 2, 3); dv.setUint32(at + 4, 1); dv.setUint16(at + 8, 640); return; } const s = s8(strs[t]); dv.setUint16(at + 2, 2); dv.setUint32(at + 4, s.length); dv.setUint32(at + 8, d); b.set(s, d); d += s.length; });
  const c = await M.cleanBytes(b.subarray(0, d), { name: 'x.dng' });
  ok(c.state === 'found' && !['Canon', 'SERIAL', 'PRIVATE', 'IMG_JANE', 'jane\\shoot', 'EOS R5'].some((x) => has(c.bytes, x)), `tiff/dng: only the image-structure tags left (${c.found})`);
  ok(((c.bytes[8] << 8) | c.bytes[9]) === 1 && ((c.bytes[10] << 8) | c.bytes[11]) === 0x0100, 'tiff/dng: ImageWidth kept, alone');
}
{
  // PDF: an XMP stream (attributes, no /Type, a /Metadata reference), the Info's strings by reference, the trailer's /ID.
  const xa = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about="" pdf:Author="Jane Secret" pdf:Producer="Acme Writer 3"/></rdf:RDF></x:xmpmeta>';
  const objs = ['<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', '<< /Title 4 0 R /Author (Bob Smith) >>', '(Secret merger plan)', `<< /Subtype /XML /Length ${xa.length} >>\nstream\n${xa}\nendstream`];
  let s = '%PDF-1.7\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = s.length;
  s += `xref\n0 6\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R /Info 3 0 R /ID [<00A1B2C3D4E5F6> <00A1B2C3D4E5F6>] >>\nstartxref\n${x}\n%%EOF\n`;
  const c = await M.cleanBytes(s8(s), { name: 'a.pdf' }), out = asc(c.bytes, 0, c.bytes.length);
  ok(c.state === 'found' && c.bytes.length === s.length && !/Jane|Acme|Bob|Secret merger|A1B2/.test(out) && xrefOk(c.bytes), `pdf: XMP without /Type, the Info's referenced string, the /ID blanked; the same length, xref valid (${c.found})`);
  ok(/4 0 obj\n\(\) +\nendobj/.test(out) && /\/ID \[<00000000000000> <00000000000000>\]/.test(out), 'pdf: the string object left as () and spaces, the /ID zeros');
  // Built to make the walk quadratic: refused (cannot) in well under a second or two, not minutes.
  const t0 = Date.now();
  let p1 = '%PDF-1.4\n';
  for (let i = 0; i < 30000; i++) p1 += `/Info ${i + 10} 0 R\n`;
  const r1 = await M.inspect(M.bytesReader(s8(`${p1}1 0 obj\n<< /Type /Catalog >>\nendobj\n${' '.repeat(2e6)}`)));
  const t1 = Date.now();
  let p2 = '%PDF-1.4\n';
  for (let i = 0; i < 30000; i++) p2 += `${i + 1} 0 obj <<\n`;
  const r2 = await M.inspect(M.bytesReader(s8(p2 + '>>'.repeat(30000))));
  const t2 = Date.now();
  ok(r1.state !== 'found' && t1 - t0 < 2000 && r2.state === 'cannot' && t2 - t1 < 1000, `pdf: 30,000 /Info references and 30,000 nested dictionaries end fast (${t1 - t0} ms, ${t2 - t1} ms)`);
}
{
  // MP4: trak boxes nested 20,000 deep → cannot, no stack overflow.
  let inner = box('udta');
  for (let i = 0; i < 20000; i++) inner = box('trak', inner);
  const x = await M.inspect(M.bytesReader(u8(box('ftyp', s8('isom'), b32(0), s8('isom')), box('moov', inner))));
  ok(x.state === 'cannot', `mp4: boxes nested 20,000 deep → cannot (${x.state})`);
}
{
  // A fuzz: 4,000 mutations of each kind's fixture; nothing escapes (every answer a state), none slow.
  let rnd = 12345;
  const R = (n) => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return rnd % n; };
  const seeds = { jpeg: JPEG, png: PNG, webp: WEBP, mp3: MP3, tiff: tiffBlock(), pdf: s8('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Metadata 3 0 R >>\nendobj\n2 0 obj\n<< /Author (me) >>\nendobj\n3 0 obj\n<< /Type /Metadata /Length 30 >>\nstream\n<dc:creator>me</dc:creator>   \nendstream\nendobj\ntrailer\n<< /Info 2 0 R /Root 1 0 R >>\n'),
    zip: zipOf([['[Content_Types].xml', CT, false], ['docProps/core.xml', CORE, false]]) };
  const escapes = [];
  let slow = 0;
  for (const [k, s] of Object.entries(seeds)) {
    for (let i = 0; i < 4000; i++) {
      const b = Uint8Array.from(s);
      for (let j = 1 + R(4); j > 0; j--) b[R(b.length)] = R(3) ? [0, 1, 2, 0x7f, 0x80, 0xff][R(6)] : R(256);
      const t = Date.now();
      try { await M.cleanBytes(b); } catch (e) { escapes.push(`${k}: ${e.constructor.name} ${e.message}`); }
      if (Date.now() - t > 1000) slow++;
    }
  }
  ok(escapes.length === 0 && slow === 0, `fuzz: 4,000 mutations of each of ${Object.keys(seeds).length} kinds, nothing thrown, none slow (${escapes.length}: ${escapes.slice(0, 2).join('; ')}; slow ${slow})`);
}
{
  // T-6: a timed metadata track (GoPro gpmd: its samples in mdat, often GPS) is never called cleaned.
  {
    const gp = box('trak', full('tkhd', 0, new Uint8Array(80)), box('mdia', full('hdlr', 0, new Uint8Array(4), s8('meta'), new Uint8Array(13)),
      box('minf', box('stbl', full('stsd', 0, b32(1), box('gpmd', new Uint8Array(8)))))));
    const moov = box('moov', full('mvhd', 0, new Uint8Array(96)), gp), v = u8(box('ftyp', s8('isom'), b32(512), s8('isommp41')), moov, box('mdat', s8('GPS5 48.8577 2.2950')));
    const x = await M.inspect(M.bytesReader(v));
    ok(x.kind === 'mp4' && x.state === 'cannot' && x.found.includes('location') && M.refusal(x), `mp4: a gpmd telemetry track → location found, cannot (not sent unless kept) (${x.state} ${x.found})`);
  }
  // T-7: tags appended after the audio: an ID3v1 on a FLAC, an ID3v2.3 (no footer) at an MP3's end; both taken off.
  {
    const si = new Uint8Array(34); si[0] = 0x10;
    const id3v1 = new Uint8Array(128); id3v1.set(s8('TAG')); id3v1.set(s8('Secret Title'), 3); id3v1.set(s8('Alice Artist'), 33);
    const fl = await M.cleanBytes(u8(s8('fLaC'), Uint8Array.of(0x80, 0, 0, 34), si, new Uint8Array(100).fill(0xaa), id3v1));
    ok(fl.kind === 'flac' && fl.state === 'found' && fl.found.includes('author') && !has(fl.bytes, 'Alice Artist') && fl.bytes.length === 4 + 4 + 34 + 100, `flac: an ID3v1 after the frames taken off (${fl.state} ${fl.found})`);
    const id3 = (body) => { const n = body.length; return u8(s8('ID3'), Uint8Array.of(3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127), body); };
    const frame = (id, t) => { const d = u8(Uint8Array.of(0), s8(t)); return u8(s8(id), b32(d.length), Uint8Array.of(0, 0), d); };
    const mp = await M.cleanBytes(u8(id3(frame('TIT2', 'Front')), Uint8Array.of(0xff, 0xfb, 0x90, 0), new Uint8Array(400), id3(frame('TPE1', 'Alice Appended'))), { name: 'a.mp3' });
    ok(mp.state === 'found' && mp.found.includes('author') && !has(mp.bytes, 'Alice Appended') && !has(mp.bytes, 'Front'), `mp3: an ID3v2.3 appended without a footer taken off (${mp.found})`);
  }
  // T-8: a PDF whose Info lies in a compressed object stream: never called cleaned, even with a trailer /ID found beside it.
  {
    const { deflateSync } = await import('node:zlib');
    const comp = deflateSync(Buffer.from('5 0 << /Author (Alice Secret) /Title (Plan) >>', 'latin1'));
    const pdf = u8(s8('%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'),
      s8(`4 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${comp.length} >>\nstream\n`), new Uint8Array(comp), s8('\nendstream\nendobj\n'),
      s8('trailer\n<< /Root 1 0 R /Info 5 0 R /ID [<0123456789abcdef0123456789abcdef> <0123456789abcdef0123456789abcdef>] >>\n%%EOF\n'));
    const x = await M.inspect(M.bytesReader(pdf));
    ok(x.kind === 'pdf' && x.state === 'cannot' && x.partial === true && M.refusal(x), `pdf: Info in an object stream → cannot, refused unless kept (${x.state}, partial ${x.partial})`);
  }
  // The refusal: a kind known here that could not be cleaned goes only kept; a kind not known goes as it is.
  ok(M.refusal({ state: 'cannot' }) && M.refusal({ state: 'too_large' }) && M.refusal({ state: 'encrypted' }) && !M.refusal({ state: 'unknown' }) && !M.refusal({ state: 'found', partial: true }) && !M.refusal({ state: 'none' }),
    'refusal: cannot, too_large, encrypted refused; unknown, none and a partial clean go');
  const C = await import('./carrier.mjs'), broken = u8(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff));
  let e = null;
  try { await C.fileCleanFor(broken, 'b.jpg', false); } catch (x) { e = x; }
  ok(e?.check === 'metadata' && /metadata could not be removed from b\.jpg: .*; pass --keep-metadata to send it as it is/.test(e.message) && e.metadata?.state === 'cannot', `carrier: a damaged JPEG refused, the line says how to keep (${e?.message})`);
  const kept = await C.fileCleanFor(broken, 'b.jpg', true), clean = await C.fileCleanFor(JPEG, 'p.jpg', false);
  ok(kept.bytes === broken && kept.meta === null && clean.meta?.state === 'found' && !has(clean.bytes, 'Pixelcam'), 'carrier: kept → the bytes as they are; cleaned → its metadata said');
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
