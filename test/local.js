// Runs the preview code on local raws: node test/local.js <outDir> <files...>
import fs from 'node:fs/promises';
import path from 'node:path';
import { reader, findPreview } from '../lib/raw.js';
import { render } from '../lib/preview.js';
const [out, ...files] = process.argv.slice(2);
await Promise.all(files.map(async (f) => {
  const fh = await fs.open(f, 'r');
  let bytes = 0;
  const get = async (off, len) => { const r = await fh.read(Buffer.alloc(len), 0, len, off); bytes += r.bytesRead; return r.buffer.subarray(0, r.bytesRead); };
  const p = await findPreview(reader(get));
  if (!p) { console.log(path.basename(f), 'NO PREVIEW'); return fh.close(); }
  const src = await get(p.off, p.len);
  const angle = { 3: 180, 6: 90, 8: 270 }[p.orientation] || 0;
  const t = performance.now();
  for (const auto of [false, true]) {
    const buf = await render(src, { angle, auto });
    await fs.writeFile(path.join(out, `${path.parse(f).name}-${auto ? 'auto' : 'orig'}.jpg`), buf);
    if (auto) console.log(path.basename(f), `${p.w}x${p.h}`, 'orient', p.orientation, 'raw MB', ((await fh.stat()).size / 1e6).toFixed(1), 'read MB', (bytes / 1e6).toFixed(2), 'out KB', Math.round(buf.length / 1024), 'ms for 2', Math.round(performance.now() - t));
  }
  await fh.close();
}));
