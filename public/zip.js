// Minimal ZIP writer. Raws are stored as they are, since they barely compress.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// entries: [{ path, blob, crc }]
export function makeZip(entries, now = new Date()) {
  const parts = [], central = [];
  let pos = 0, dirSize = 0;
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const { path, blob, crc } of entries) {
    const name = new TextEncoder().encode(path);
    const header = (isCentral) => {
      const b = new Uint8Array((isCentral ? 46 : 30) + name.length), v = new DataView(b.buffer);
      v.setUint32(0, isCentral ? 0x02014b50 : 0x04034b50, true);
      let o = 4;
      if (isCentral) { v.setUint16(o, 20, true); o += 2; }
      v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); // names are UTF-8
      v.setUint16(o + 6, time, true); v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, crc, true); v.setUint32(o + 14, blob.size, true); v.setUint32(o + 18, blob.size, true);
      v.setUint16(o + 22, name.length, true);
      if (isCentral) v.setUint32(42, pos, true);
      b.set(name, isCentral ? 46 : 30);
      return b;
    };
    const c = header(true);
    central.push(c); dirSize += c.length;
    parts.push(header(false), blob);
    pos += 30 + name.length + blob.size;
  }
  if (pos + dirSize > 0xfffffffe) throw new Error('This ZIP would be over 4 GB. Pick fewer photos.');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, dirSize, true); end.setUint32(16, pos, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

// Up to 50 photos per batch, and fewer when they are very large.
export function makeBatches(files, max = 50, maxBytes = 2.5e9) {
  const out = [];
  let size = 0;
  for (const f of files) {
    const s = f.size || 60e6;
    if (!out.length || out.at(-1).length >= max || size + s > maxBytes) { out.push([]); size = 0; }
    out.at(-1).push(f); size += s;
  }
  return out;
}
