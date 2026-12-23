// SPDX-License-Identifier: AGPL-3.0-only
// A photo's inline preview (apps/agent/TRANSFER.md "The phone app"): what a chat shows at once while the full file
// comes by a transfer. Not sigelo-picture/0, which sets a contact's own picture. One contact message
// labelled PHOTO_LABEL (inside the pairing's end-to-end envelope, as any message), or the `photo` of a
// group's msg (group.mjs); either way the content is
//   { type: 'image/jpeg' | 'image/webp', data: base64 of at most 64 KB, w, h (1 to 4096 pixels),
//     sha256 (64 hex: the full file's, the manifest's), size (bytes of the full file), name }
// The full file is the transfer whose manifest has that sha256, from the same sender.
// caption (optional, 1 to CAPTION_MAX characters): the text sent with the picture, shown under it in its bubble. Sent only
// to a contact whose receipts said caption: 1 (carrier.mjs caption_peer): an app before captions checks the members
// exactly and drops a preview with one more. To such an app the page sends the preview without it and then the text as a
// reply to the picture (re label, carrier.mjs "Replies"): it shows the picture, then the text as a reply quoting it.
// album (optional, 16 lowercase hex): the photos and videos sent together in one send carry the same id, and the chat shows
// them as one album (apps/agent/UI-API.md "Albums"). Sent only to a contact whose receipts said album: 1 (album_peer), for the
// same reason as a caption: an older app drops a preview with a member it does not know. Without it: each its own bubble.
import { fail } from './kdf.mjs';

export const PHOTO_LABEL = 'sigelo-photo/0', PHOTO_MAX = 64 * 1024, PHOTO_SIDE = 4096, PHOTO_TYPES = new Set(['image/jpeg', 'image/webp']);
const KEYS = ['data', 'h', 'name', 'sha256', 'size', 'type', 'w'];
/** An album's id: 8 random bytes, lowercase hex. */
export const ALBUM = /^[0-9a-f]{16}$/;
/** An album id as sent or received, or throws check album. */
export function checkAlbum(a) {
  if (typeof a !== 'string' || !ALBUM.test(a)) fail('album', 'an album is 16 lowercase hex digits');
  return a;
}
/** A caption's longest (characters), and the characters it may not hold (control and bidi, newline and tab allowed). */
export const CAPTION_MAX = 1024;
const CAPTION_BAD = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// A preview's name as shown (the viewer's title, a save's name): the same marks out, and newline and tab too; none left: "photo".
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export const cleanName = (n) => n.replace(NAME_BAD, '').trim() || 'photo';
/** A caption as sent or received: trimmed text of 1 to CAPTION_MAX characters, or throws check caption. */
export function checkCaption(c) {
  if (typeof c !== 'string' || CAPTION_BAD.test(c)) fail('caption', `a caption is text of 1 to ${CAPTION_MAX} characters, no control characters`);
  const t = c.trim();
  if (t === '' || [...t].length > CAPTION_MAX) fail('caption', `a caption is text of 1 to ${CAPTION_MAX} characters`);
  return t;
}
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const int = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;

/** The image's kind by its first bytes: 'image/jpeg', 'image/webp', or null. */
export function imageType(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** A preview as it comes (a contact's message, a group's msg, the page's send): it, checked, or throws check photo. */
export function checkPhoto(x) {
  const bad = (why) => fail('photo', `not a ${PHOTO_LABEL} preview: ${why}`);
  if (typeof x !== 'object' || x === null || Array.isArray(x) || Object.keys(x).filter((k) => k !== 'caption' && k !== 'album').sort().join() !== KEYS.join()) bad(`{${KEYS.join(', ')}, caption?, album?}`);
  if (!PHOTO_TYPES.has(x.type)) bad('type: image/jpeg or image/webp');
  if (typeof x.data !== 'string' || x.data.length === 0 || x.data.length > Math.ceil(PHOTO_MAX / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(x.data)) bad(`data: base64 of at most ${PHOTO_MAX / 1024} KB`);
  const b = unb64(x.data);
  if (b.length > PHOTO_MAX) bad(`at most ${PHOTO_MAX / 1024} KB`);
  if (imageType(b) !== x.type) bad(`not a ${x.type === 'image/jpeg' ? 'JPEG' : 'WebP'} image`);
  if (!int(x.w, 1, PHOTO_SIDE) || !int(x.h, 1, PHOTO_SIDE)) bad(`w and h: 1 to ${PHOTO_SIDE} pixels`);
  if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256)) bad('sha256: 64 lowercase hex digits');
  if (!int(x.size, 0, 16 * 2 ** 30)) bad('size: bytes, at most 16 GiB');
  if (typeof x.name !== 'string' || x.name.length === 0 || x.name.length > 255) bad('name: 1 to 255 characters');
  let caption;
  if (Object.hasOwn(x, 'caption')) { try { caption = checkCaption(x.caption); } catch (e) { bad(e.message); } }
  if (Object.hasOwn(x, 'album') && (typeof x.album !== 'string' || !ALBUM.test(x.album))) bad('album: 16 lowercase hex digits');
  return { type: x.type, data: x.data, w: x.w, h: x.h, sha256: x.sha256, size: x.size, name: cleanName(x.name), ...(caption !== undefined && { caption }), ...(x.album !== undefined && { album: x.album }) };
}
