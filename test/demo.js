// Runs the app against a fake Google Drive: node test/demo.js [folder with raws]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { serve } from './serve.js';
import { cr2, nef } from './fixtures.js';
import { findPreview, reader } from '../public/raw.js';
const dir = process.argv[2], PORT = 3999;
let firstThumb = 0; // set BLOCK_THUMBS=n to refuse ready-made previews for n seconds
let reads = 0; // set BLOCK_AFTER=n to imitate Google's automated-queries block after n reads
const raws = dir ? fs.readdirSync(dir).filter((f) => /\.arw$/i.test(f)).slice(0, 12) : [];
const FT = 'application/vnd.google-apps.folder';
const NEST = Number(process.env.NEST || 0); // extra parent folders, each with subfolders
const files = new Map(), tree = { rootfolder01: [], subfolder001: [], subfolder002: [] };
const add = (parent, id, name, body) => { files.set(id, body); tree[parent].push({ id, name, mimeType: 'image/x-raw', thumbnailLink: process.env.NO_THUMBS ? undefined : `http://localhost:${PORT}/thumb/${id}=s220`, size: String(typeof body === 'string' ? fs.statSync(body).size : body.length) }); };
tree.rootfolder01.push({ id: 'subfolder001', name: 'Day 1', mimeType: FT }, { id: 'subfolder002', name: 'Day 2: Night', mimeType: FT });
raws.forEach((f, i) => add(i < 6 ? 'subfolder001' : 'subfolder002', `arwfile_${String(i).padStart(4, '0')}`, f, path.join(dir, f)));
const extra = await cr2();
for (let i = 0; i < Number(process.env.EXTRA || 0); i++) add('subfolder001', `extrafile_${i}`, `EXTRA_${i}.CR2`, extra);
add('subfolder001', 'cr2file_0001', 'IMG_0001.CR2', await cr2());
add('subfolder002', 'neffile_0001', 'IMG_0001.NEF', await nef());
add('subfolder002', 'neffile_0002', 'IMG_0001.NEF', await nef());
add('subfolder002', 'badfile_0001', 'BROKEN.NEF', Buffer.from('not a photo at all'));
if (process.env.JPGS) { // dark finished photos, which must not be brightened by default
  const dark = sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 30, g: 30, b: 30 } } });
  for (const [i, ext] of ['JPG', 'jpeg', 'png'].entries()) add('subfolder001', `readyfile_${i}`, `EDITED_${i}.${ext}`, await dark.clone()[ext === 'png' ? 'png' : 'jpeg']().toBuffer());
}
async function makeReady(id, size) {
  const f = files.get(id), buf = typeof f === 'string' ? fs.readFileSync(f) : f;
  if (id.startsWith('readyfile_')) return sharp(buf).resize(size, size, { fit: 'inside' }).jpeg().toBuffer();
  const p = await findPreview(reader(async (o, l) => buf.subarray(o, o + l)));
  return sharp(buf.subarray(p.off, p.off + p.len)).rotate({ 3: 180, 6: 90, 8: 270 }[p.orientation] || 0).resize(size, size, { fit: 'inside' }).jpeg().toBuffer();
}
for (let p = 1; p <= NEST; p++) {
  tree.rootfolder01.push({ id: `parentfold_${p}`, name: `Event Day ${p}`, mimeType: FT }); tree[`parentfold_${p}`] = [];
  for (let c = 1; c <= 12; c++) {
    const id = `childfold_${p}_${c}`;
    tree[`parentfold_${p}`].push({ id, name: c === 12 ? 'sorted' : `Camera ${c}`, mimeType: FT }); tree[id] = [];
    for (let i = 0; i < 300; i++) add(id, `nested_${p}_${c}_${i}`, `P_${i}.CR2`, extra);
  }
  tree[`childfold_${p}_1`].push({ id: `deepfolder_${p}`, name: 'Selects', mimeType: FT }); tree[`deepfolder_${p}`] = [];
  add(`deepfolder_${p}`, `deepfile_${p}`, 'DEEP.CR2', extra);
}
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, range, x-goog-drive-resource-keys');
  if (req.method === 'OPTIONS') return res.end();
  if (process.env.PRIVATE && req.url.startsWith('/thumb/')) { res.removeHeader('Access-Control-Allow-Origin'); res.writeHead(403); return res.end(); } // ready-made previews refused
  if (req.url.startsWith('/auth?')) { // stands in for Google's sign-in page
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(302, { Location: `${q.get('redirect_uri')}#${new URLSearchParams({ state: q.get('state'), access_token: 'owner-redirect', token_type: 'Bearer', expires_in: 3599, scope: q.get('scope') })}` });
    return res.end();
  }
  const ready = /^\/thumb\/([\w-]+)=s(\d+)$/.exec(req.url);
  if (ready) {
    console.log('ready preview', ready[2]);
    if (Date.now() - (firstThumb ||= Date.now()) < 1000 * (process.env.BLOCK_THUMBS || 0)) { res.writeHead(429); return res.end('automated queries'); }
    return makeReady(ready[1], +ready[2]).then((b) => setTimeout(() => res.end(b), 300), () => { res.writeHead(404); res.end(); });
  }
  { // sign-in mode: "stranger" is signed in but has no access to these files
    const who = (req.headers.authorization || '').replace('Bearer ', '');
    if (!/^(owner|stranger)-/.test(who) || req.url.includes('key=')) { res.writeHead(401); return res.end('{}'); }
    if (who.startsWith('stranger')) { res.writeHead(404); return res.end('{}'); }
  }
  const u = new URL(req.url, 'http://x'), id = u.pathname.split('/')[2];
  const send = (s, b) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (!id) { const t = tree[u.searchParams.get('q').split("'")[1]]; const from = +u.searchParams.get('pageToken') || 0, size = +u.searchParams.get('pageSize');
    return t ? setTimeout(() => send(200, { files: t.slice(from, from + size), nextPageToken: from + size < t.length ? String(from + size) : undefined }), size > 100 ? 1500 : 300) : send(404, { error: {} }); }
  if (tree[id]) return send(200, { id, name: { rootfolder01: 'Demo event' }[id] || id });
  const f = files.get(id);
  if (!f) return send(404, { error: {} });
  if (u.searchParams.get('alt') !== 'media') return send(200, { id, thumbnailLink: Object.values(tree).flat().find((x) => x.id === id)?.thumbnailLink });
  console.log('media read', ++reads, req.headers.range || 'whole');
  if (process.env.BLOCK_AFTER && reads > Number(process.env.BLOCK_AFTER)) { res.writeHead(403, { 'Content-Type': 'text/html' }); return res.end('<p>your computer or network may be sending automated queries</p>'); }
  const size = typeof f === 'string' ? fs.statSync(f).size : f.length;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''), a = m ? +m[1] : 0;
  let b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (process.env.STALL && !m && size > 1e6) { // send a third, then go quiet, to test resuming
    res.writeHead(200, { 'Content-Length': size });
    return fs.createReadStream(f, { end: Math.floor(size / 3) }).on('data', (d) => res.write(d));
  }
  res.writeHead(m ? 206 : 200, { 'Content-Length': b - a + 1, ...(m && { 'Content-Range': `bytes ${a}-${b}/${size}` }) });
  typeof f === 'string' ? fs.createReadStream(f, { start: a, end: b }).pipe(res) : res.end(f.subarray(a, b + 1));
}).listen(PORT, '127.0.0.1');
serve({ config: { clientId: 'demo', base: `http://localhost:${PORT}`, auth: `http://localhost:${PORT}/auth` }, connect: `http://localhost:${PORT}` });
