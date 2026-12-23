/*
 * ISO 15765-2: puts the frames of one sender back together.
 *
 * Returns the complete messages in order. One with a missing or repeated frame
 * is left out, not guessed.
 */
export function assemble(frames) {
  const out = [];
  let buffer = null;
  let have = 0;
  let next = 1;
  for (const { data: d } of frames) {
    if (d.length === 0) continue;
    const kind = d[0] >> 4;
    if (kind === 0) {
      const n = d[0] & 0x0f;
      if (n >= 1 && n <= 7 && d.length > n) out.push(d.slice(1, 1 + n));
    } else if (kind === 1) {
      if (d.length !== 8) continue;
      const total = ((d[0] & 0x0f) << 8) | d[1];
      if (total > 7) {
        buffer = new Uint8Array(total);
        buffer.set(d.slice(2, 8), 0);
        have = 6;
        next = 1;
      }
    } else if (kind === 2) {
      if (!buffer) continue;
      if ((d[0] & 0x0f) !== next) {
        buffer = null;
        continue;
      }
      next = (next + 1) & 0x0f;
      const n = Math.min(buffer.length - have, d.length - 1);
      buffer.set(d.slice(1, 1 + n), have);
      have += n;
      if (have >= buffer.length) {
        out.push(buffer);
        buffer = null;
      }
    }
  }
  return out;
}
