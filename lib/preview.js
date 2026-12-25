import sharp from 'sharp';
import { DriveError, readRange, readyPreview } from './drive.js';
import { reader, findPreview } from './raw.js';
sharp.cache(false);
sharp.concurrency(1);

const ANGLE = { 3: 180, 6: 90, 8: 270 };

// Lookup table that lifts dark photos. Bright photos are left as they are.
export function exposureLut(px, channels) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i + 2 < px.length; i += channels * 7, n++) {
    hist[(px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8]++;
  }
  const pct = (p) => { let s = 0; for (let v = 0; v < 256; v++) if ((s += hist[v]) >= n * p) return v; return 255; };
  const median = Math.max(pct(0.5), 2) / 255, white = Math.max(pct(0.995), 64) / 255;
  if (median >= 0.38) return null;
  const mid = Math.min(median / white, 0.95);
  const gamma = Math.min(1, Math.max(0.45, Math.log(0.42) / Math.log(mid)));
  const toe = 0.02, low = toe ** gamma, high = (1 + toe) ** gamma; // the toe keeps noise in near-black areas down
  return Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * ((Math.min(1, v / 255 / white) + toe) ** gamma - low) / (high - low)));
}

export async function render(jpeg, { angle, auto, size = 1600, quality = 74 }) {
  let img = sharp(jpeg, { failOn: 'none', limitInputPixels: 120e6 });
  img = angle === undefined ? img.rotate() : img.rotate(angle);
  const { data, info } = await img.resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const lut = auto && info.channels >= 3 ? exposureLut(data, info.channels) : null;
  if (lut) for (let i = 0; i < data.length; i++) data[i] = lut[data[i]];
  return sharp(data, { raw: info }).jpeg({ quality }).toBuffer();
}

export async function makeThumb(id, rk, cachedPreview) {
  const source = cachedPreview || await readyPreview(id, rk, 320) || await makePreview(id, rk, true);
  return render(source, { auto: !cachedPreview, size: 240, quality: 62 });
}

export async function makePreview(id, rk, auto) {
  const ready = await readyPreview(id, rk, 1600);
  if (ready) return render(ready, { auto });
  // No ready-made preview: read the camera's own JPEG out of the raw file.
  const read = reader((off, len) => readRange(id, rk, off, len));
  const head = await read(0, 8);
  let source = null, angle;
  if (head[0] === 0xff && head[1] === 0xd8) {
    source = await readRange(id, rk, 0, 80 * 1024 * 1024); // an ordinary JPG
  } else {
    const p = await findPreview(read);
    if (p) { source = await readRange(id, rk, p.off, p.len); angle = ANGLE[p.orientation] || 0; }
  }
  if (source) {
    try { return await render(source, { angle, auto }); } catch (e) { console.error('Embedded preview failed:', e.message); }
  }
  throw new DriveError(415, 'No preview available for this file');
}
