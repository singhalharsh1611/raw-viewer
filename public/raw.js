// Finds the camera's own JPEG inside TIFF-based raws (CR2, NEF, ARW, DNG) using small range reads.
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const HEAD = 256 * 1024, CHUNK = 64 * 1024;

export function reader(fetchRange) {
  const chunks = [];
  return async function read(off, len) {
    const hit = chunks.find((c) => off >= c.off && off + len <= c.off + c.buf.length);
    if (hit) return hit.buf.subarray(off - hit.off, off - hit.off + len);
    const buf = await fetchRange(off, Math.max(len, off === 0 ? HEAD : CHUNK));
    chunks.push({ off, buf });
    return buf.subarray(0, len);
  };
}

export function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const v = view(b);
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      if (m > 0xc2) return null; // lossless JPEG = the sensor data itself
      return { h: v.getUint16(p + 5), w: v.getUint16(p + 7) };
    }
    p += 2 + v.getUint16(p + 2);
  }
  return null;
}

const SIZES = { 1: 1, 3: 2, 4: 4, 13: 4 };

export async function findPreview(read) {
  const h = await read(0, 8);
  if (h.length < 8) return null;
  const order = String.fromCharCode(h[0], h[1]), le = order === 'II';
  if (!le && order !== 'MM') return null;
  const u16 = (b, o) => view(b).getUint16(o, le);
  const u32 = (b, o) => view(b).getUint32(o, le);
  if (u16(h, 2) !== 42) return null;

  const queue = [u32(h, 4)], seen = new Set(), found = [];
  let orientation = 1, first = true;
  while (queue.length && seen.size < 16) {
    const off = queue.shift();
    if (!off || seen.has(off)) continue;
    seen.add(off);
    const cb = await read(off, 2);
    if (cb.length < 2) continue;
    const n = u16(cb, 0);
    if (n > 512) continue;
    const b = await read(off + 2, n * 12 + 4);
    if (b.length < n * 12) continue;
    const tags = {};
    for (let i = 0; i < n; i++) {
      const e = i * 12, tag = u16(b, e);
      if (![0x103, 0x111, 0x112, 0x117, 0x14a, 0x201, 0x202].includes(tag)) continue;
      const size = SIZES[u16(b, e + 2)], count = u32(b, e + 4);
      if (!size || count > 64) continue;
      const src = size * count <= 4 ? b.subarray(e + 8, e + 12) : await read(u32(b, e + 8), size * count);
      if (src.length < size * count) continue;
      tags[tag] = Array.from({ length: count }, (_, k) => (size === 1 ? src[k] : size === 2 ? u16(src, k * 2) : u32(src, k * 4)));
    }
    if (first) { orientation = tags[0x112]?.[0] || 1; first = false; }
    if (tags[0x201] && tags[0x202]) found.push({ off: tags[0x201][0], len: tags[0x202][0] });
    if ([6, 7].includes(tags[0x103]?.[0]) && tags[0x111]?.length === 1 && tags[0x117]) found.push({ off: tags[0x111][0], len: tags[0x117][0] });
    if (tags[0x14a]) queue.push(...tags[0x14a]);
    if (b.length >= n * 12 + 4) queue.push(u32(b, n * 12));
  }

  const ok = [];
  for (const c of found) {
    if (c.len < 100) continue;
    const size = jpegSize(await read(c.off, Math.min(c.len, CHUNK)));
    if (size) ok.push({ ...c, ...size, long: Math.max(size.w, size.h) });
  }
  if (!ok.length) return null;
  const enough = ok.filter((c) => c.long >= 1500).sort((a, b) => a.len - b.len);
  const best = enough[0] || ok.sort((a, b) => b.long - a.long)[0];
  return { ...best, orientation };
}
