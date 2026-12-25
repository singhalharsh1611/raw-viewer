import { createHash } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { visitor, validToken, pauseEnds, listFolder, getMeta, media, validId, validKey, DriveError } from './lib/drive.js';
import { makePreview, makeThumb } from './lib/preview.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const CONTACT = /^[\w.+-]+@[\w.-]+$/.test(process.env.CONTACT_EMAIL || '') ? process.env.CONTACT_EMAIL : '';
const STATIC = { '/privacy': ['privacy.html', 'text/html'], '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/zip.js': ['zip.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const CACHE_MAX = 300 * 1024 * 1024, WORKERS = 6, QUEUE_MAX = 150;
const cacheDir = process.env.CACHE_DIR || path.join(os.tmpdir(), 'raw-viewer-cache');
await fs.mkdir(cacheDir, { recursive: true });

// Small on-disk cache, least recently used entries dropped first.
const cache = new Map();
let cacheBytes = 0;
// Reuse previews from before a restart, so Google is not asked for them again.
const kept = await Promise.all((await fs.readdir(cacheDir)).filter((n) => /^[\w-]+\.[aot]$/.test(n))
  .map(async (name) => ({ name, ...(({ size, mtimeMs }) => ({ size, mtimeMs }))(await fs.stat(path.join(cacheDir, name))) })));
for (const f of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) { cache.set(f.name, f.size); cacheBytes += f.size; }
async function cacheGet(key) {
  const size = cache.get(key);
  if (size === undefined) return null;
  cache.delete(key); cache.set(key, size);
  return fs.readFile(path.join(cacheDir, key)).catch(() => null);
}
async function cachePut(key, buf) {
  await fs.writeFile(path.join(cacheDir, `${key}.tmp`), buf);
  await fs.rename(path.join(cacheDir, `${key}.tmp`), path.join(cacheDir, key));
  cacheBytes += buf.length - (cache.get(key) || 0);
  cache.delete(key); cache.set(key, buf.length);
  for (const [old, size] of cache) {
    if (cacheBytes <= CACHE_MAX) break;
    cache.delete(old); cacheBytes -= size;
    fs.unlink(path.join(cacheDir, old)).catch(() => {});
  }
}

let active = 0;
const waiting = [];
const thumbsWaiting = [];
async function limited(fn, { small, wanted }) { // full previews go before thumbnails
  const line = small ? thumbsWaiting : waiting;
  if (active >= WORKERS) {
    if (line.length >= QUEUE_MAX) throw new DriveError(503, 'Server is busy');
    await new Promise((r) => line.push(r));
  } else active++;
  try {
    if (!wanted()) throw new DriveError(503, 'No longer needed'); // the visitor has moved on
    return await fn();
  } finally {
    const next = waiting.shift() || thumbsWaiting.pop();
    if (next) next(); else active--;
  }
}

const inflight = new Map();
function once(key, make) {
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      const hit = await cacheGet(key);
      if (hit) return hit;
      const buf = await make();
      await cachePut(key, buf);
      return buf;
    })().finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}
const preview = (id, rk, auto, wanted) => once(`${id}.${auto ? 'a' : 'o'}`, () => limited(() => makePreview(id, rk, auto), { wanted }));
const thumbnail = (id, rk, wanted) => once(`${id}.t`, async () => {
  const big = await cacheGet(`${id}.a`);
  return big ? makeThumb(id, rk, big) : limited(() => makeThumb(id, rk), { small: true, wanted });
});

// Cached previews are shared, so a signed-in visitor must first be shown to have access to the file.
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const access = new Map(); // hashed token -> { ids, until }
function allowedIds(token) {
  const now = Date.now(), key = createHash('sha256').update(token).digest('hex');
  for (const [k, v] of access) if (v.until < now) access.delete(k);
  if (!access.has(key)) access.set(key, { ids: new Set(), until: now + 3600e3 });
  return access.get(key).ids;
}
async function checkAccess(token, id, rk) {
  if (!token) return;
  const ids = allowedIds(token);
  if (ids.has(id)) return;
  await getMeta(id, rk); // throws when this person cannot open the file
  ids.add(id);
}

const DRIVE_ORIGIN = new URL(process.env.DRIVE_API_BASE || 'https://www.googleapis.com').origin;
const CSP = ["default-src 'self'", "script-src 'self' https://accounts.google.com/gsi/client", 'frame-src https://accounts.google.com/gsi/',
  `connect-src 'self' https://accounts.google.com/gsi/ ${DRIVE_ORIGIN}`, "img-src 'self' blob: data:",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style", "frame-ancestors 'none'", "base-uri 'none'"].join('; ');

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  const token = CLIENT_ID ? (req.headers.authorization || '').replace(/^Bearer /, '') : '';
  await visitor.run(token, async () => { try {
    if (req.method !== 'GET') return json(res, 405, { error: 'Read only' });
    const url = new URL(req.url, 'http://x'), q = url.searchParams;
    if (STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
      const body = await fs.readFile(path.join(PUBLIC, file));
      return res.end(file === 'privacy.html' ? body.toString().replace('{{CONTACT}}', CONTACT ? `Email ${CONTACT}` : 'Contact the person who runs this site.') : body);
    }
    if (url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (url.pathname === '/api/config') {
      return json(res, 200, {
        pausedUntil: pauseEnds(),
        clientId: CLIENT_ID,
        ready: Boolean(CLIENT_ID || process.env.DRIVE_API_KEY),
        browserKey: process.env.BROWSER_API_KEY || '',
        base: process.env.DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3',
      });
    }
    const id = q.get('id'), rk = q.get('rk') || '';
    if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
    if (CLIENT_ID && !validToken(token)) return json(res, 401, { error: 'Sign in with Google first.' });
    if (!validId(id) || !validKey(rk)) return json(res, 400, { error: 'Invalid Drive ID' });

    if (url.pathname === '/api/list') {
      const found = await listFolder(id, q.get('page') || '', rk);
      if (token) { const ids = allowedIds(token); for (const f of found.files) ids.add(f.id); }
      return json(res, 200, found);
    }
    if (url.pathname === '/api/info') return json(res, 200, { name: (await getMeta(id, rk)).name });
    if (url.pathname === '/api/view' || url.pathname === '/api/thumb') {
      const auto = q.get('auto') !== '0', wanted = () => !res.destroyed;
      await checkAccess(token, id, rk);
      const buf = url.pathname === '/api/view' ? await preview(id, rk, auto, wanted) : await thumbnail(id, rk, wanted);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=604800', Vary: 'Authorization' });
      return res.end(buf);
    }
    if (url.pathname === '/api/raw') {
      const stop = new AbortController();
      res.on('close', () => stop.abort());
      const range = /^bytes=\d+-$/.test(req.headers.range || '') ? req.headers.range : null; // lets a stalled download resume
      const src = await media(id, rk, range, stop.signal);
      const headers = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' };
      if (src.headers.get('content-length')) headers['Content-Length'] = src.headers.get('content-length');
      if (src.headers.get('content-range')) headers['Content-Range'] = src.headers.get('content-range');
      res.writeHead(src.status, headers);
      return await pipeline(Readable.fromWeb(src.body), res);
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!(e instanceof DriveError)) console.error(e);
    json(res, e.status || 500, { error: e instanceof DriveError ? e.message : 'Could not process this photo' });
  } });
});
const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`RAW viewer on http://localhost:${port}`));
