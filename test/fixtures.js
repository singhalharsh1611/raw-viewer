// Builds tiny files with the same internal layout as CR2 and NEF raws.
import sharp from 'sharp';
export const jpeg = (w, h, color = { r: 40, g: 30, b: 25 }) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();

// ifds: [{tags: {tag: value | {blob} | {sub: [ifdIndex]}}, next: ifdIndex}]
export function tiff(ifds, le = true) {
  const parts = [], u = (n, s) => { const b = Buffer.alloc(s); s === 2 ? (le ? b.writeUInt16LE(n) : b.writeUInt16BE(n)) : (le ? b.writeUInt32LE(n) : b.writeUInt32BE(n)); return b; };
  let pos = 8;
  const offs = ifds.map((d) => { const o = pos; pos += 2 + Object.keys(d.tags).length * 12 + 4; return o; });
  const tail = [];
  const put = (b) => { const o = pos; tail.push(b); pos += b.length; return o; };
  for (const d of ifds) {
    const keys = Object.keys(d.tags).map(Number).sort((a, b) => a - b);
    parts.push(u(keys.length, 2));
    for (const k of keys) {
      let v = d.tags[k], count = 1;
      if (v.blob) v = put(v.blob);
      else if (v.sub) { count = v.sub.length; const l = v.sub.map((i) => u(offs[i], 4)); v = count === 1 ? offs[v.sub[0]] : put(Buffer.concat(l)); }
      parts.push(u(k, 2), u(4, 2), u(count, 4), u(v, 4));
    }
    parts.push(u(d.next === undefined ? 0 : offs[d.next], 4));
  }
  return Buffer.concat([Buffer.from(le ? 'II' : 'MM'), u(42, 2), u(8, 4), ...parts, ...tail]);
}
const lossless = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc3, 0, 11, 14, 0x10, 0, 0x18, 0, 1, 1, 0x11, 0, 0xff, 0xd9]), Buffer.alloc(300000)]);

export async function cr2() {
  const big = await jpeg(3000, 2000), small = await jpeg(160, 120);
  return tiff([
    { tags: { 0x103: 6, 0x111: { blob: big }, 0x112: 6, 0x117: big.length }, next: 1 },
    { tags: { 0x201: { blob: small }, 0x202: small.length }, next: 2 },
    { tags: { 0x103: 6, 0x111: { blob: lossless }, 0x117: lossless.length } },
  ]);
}
export async function nef() {
  const big = await jpeg(3000, 2000);
  return tiff([
    { tags: { 0x103: 1, 0x112: 8, 0x14a: { sub: [1, 2] } } },
    { tags: { 0x103: 6, 0x201: { blob: big }, 0x202: big.length } },
    { tags: { 0x103: 34713, 0x111: { blob: Buffer.alloc(300000) }, 0x117: 300000 } },
  ], false);
}
