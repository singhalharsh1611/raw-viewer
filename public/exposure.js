// Lookup table that lifts dark photos, or null when the photo is bright enough. px is RGBA.
export function exposureLut(px) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i + 3 < px.length; i += 28, n++) hist[(px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8]++;
  const pct = (p) => { let s = 0; for (let v = 0; v < 256; v++) if ((s += hist[v]) >= n * p) return v; return 255; };
  const median = Math.max(pct(0.5), 2) / 255, white = Math.max(pct(0.995), 64) / 255;
  if (median >= 0.38) return null;
  const gamma = Math.min(1, Math.max(0.45, Math.log(0.42) / Math.log(Math.min(median / white, 0.95))));
  const toe = 0.02, low = toe ** gamma, high = (1 + toe) ** gamma; // the toe keeps noise in near-black areas down
  return Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * ((Math.min(1, v / 255 / white) + toe) ** gamma - low) / (high - low)));
}

// Returns a blob to show: brightened when needed, turned upright, and no larger than `size`.
export async function develop({ blob, angle }, { auto, size }) {
  const bmp = await createImageBitmap(blob, { imageOrientation: angle === undefined ? 'from-image' : 'none' });
  try {
    const scale = Math.min(1, size / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale), side = (angle || 0) % 180;
    const c = Object.assign(document.createElement('canvas'), { width: side ? h : w, height: side ? w : h });
    const g = c.getContext('2d', { willReadFrequently: true });
    g.translate(c.width / 2, c.height / 2); g.rotate((angle || 0) * Math.PI / 180); g.drawImage(bmp, -w / 2, -h / 2, w, h);
    const lut = auto ? (() => {
      const img = g.getImageData(0, 0, c.width, c.height), px = img.data, table = exposureLut(px);
      if (table) { for (let i = 0; i < px.length; i += 4) { px[i] = table[px[i]]; px[i + 1] = table[px[i + 1]]; px[i + 2] = table[px[i + 2]]; } g.putImageData(img, 0, 0); }
      return table;
    })() : null;
    if (!lut && !angle && scale === 1) return blob; // nothing changed
    return await new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('Could not draw the photo'))), 'image/jpeg', 0.85));
  } finally { bmp.close(); }
}
