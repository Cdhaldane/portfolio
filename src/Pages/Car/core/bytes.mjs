/* Bytes and hex. Messages are Uint8Arrays everywhere in this folder. */

export const hex2 = (v) => (v & 0xff).toString(16).toUpperCase().padStart(2, "0");
export const hex3 = (v) => (v & 0xfff).toString(16).toUpperCase().padStart(3, "0");
export const hex = (bytes, sep = "") => Array.from(bytes, (b) => hex2(b)).join(sep);

export const u16 = (d, i) => (d[i] << 8) | d[i + 1];
/** The same two bytes, signed. */
export const i16 = (d, i) => (u16(d, i) << 16) >> 16;

export const bytesOf = (...v) => Uint8Array.from(v);

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Plain text as bytes. The adapter speaks ASCII only. */
export const toAscii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** Parses "22 F1 90" or "22F190"; null when it is not whole bytes of hex. */
export function hexToBytes(text) {
  const s = text.replace(/\s/g, "");
  if (!s || s.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(s)) return null;
  return Uint8Array.from({ length: s.length / 2 }, (_, i) => parseInt(s.slice(i * 2, i * 2 + 2), 16));
}

/** The printable ASCII in a reply, trimmed. */
export const ascii = (d, from = 0) =>
  Array.from(d.slice(from))
    .filter((b) => b >= 0x20 && b <= 0x7e)
    .map((b) => String.fromCharCode(b))
    .join("")
    .trim();
