// Read-only Google Drive access, as the signed-in visitor or with an API key for public files.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Holds the visitor's Google access token for the length of one request. It is never stored or logged.
export const visitor = new AsyncLocalStorage();
export const validToken = (s) => /^[\w.~+/=-]{20,4096}$/.test(s);

const BASE = process.env.DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
export const validId = (s) => typeof s === 'string' && /^[\w-]{10,200}$/.test(s);
export const validKey = (s) => !s || /^[\w-]{1,100}$/.test(s);

export class DriveError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// When Google says "automated queries", stop asking for photo data for a while instead of pushing on.
const PAUSE = 15 * 60 * 1000;
const PAUSE_FILE = path.join(process.env.CACHE_DIR || path.join(os.tmpdir(), 'raw-viewer-cache'), 'paused-until');
let pausedUntil = 0; // kept on disk, so a restart does not cut the pause short
try { pausedUntil = Number(fs.readFileSync(PAUSE_FILE, 'utf8')) || 0; } catch {}
export const pauseEnds = () => (pausedUntil > Date.now() ? pausedUntil : 0);
function pause() {
  if (!pauseEnds()) console.error('Google is blocking automated queries; pausing photo reads for 15 minutes');
  pausedUntil = Date.now() + PAUSE;
  try { fs.writeFileSync(PAUSE_FILE, String(pausedUntil)); } catch {}
}
const blocked = () => new DriveError(429, 'Google is temporarily limiting photo downloads. Your picks are saved. Try again later.');

async function call(path, params, { headers = {}, id, rk, signal } = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  const token = visitor.getStore();
  if (token) headers = { ...headers, Authorization: `Bearer ${token}` };
  else url.searchParams.set('key', process.env.DRIVE_API_KEY || '');
  if (id && rk) headers = { ...headers, 'X-Goog-Drive-Resource-Keys': `${id}/${rk}` };
  for (let attempt = 0; ; attempt++) {
    if (params.alt === 'media' && pauseEnds()) throw blocked();
    const res = await fetch(url, { headers, signal });
    if (res.ok) return res;
    const text = await res.text();
    if (res.status === 403 && /automated queries/i.test(text)) {
      pause();
      throw blocked();
    }
    if (res.status === 401) throw new DriveError(401, 'Your Google sign-in has expired.');
    let reason = '';
    try { reason = JSON.parse(text).error.errors[0].reason; } catch {}
    const retry = res.status === 429 || res.status >= 500 || /rateLimitExceeded/i.test(reason);
    if (retry && attempt < 3) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 300));
      continue;
    }
    console.error('Drive error', res.status, reason);
    if (res.status === 404) throw new DriveError(404, 'Not found. Check the link, and that your Google account can open this folder.');
    if (/downloadQuotaExceeded/i.test(reason)) throw new DriveError(429, 'Google has temporarily limited downloads of this file. Try again later.');
    if (retry) throw new DriveError(503, 'Google Drive is busy. Try again shortly.');
    throw new DriveError(502, 'Google Drive refused the request. Check that the Drive API is enabled and that you allowed Drive access when signing in.');
  }
}

// Google's own ready-made previews. Links last a few hours, so they are kept for one.
const links = new Map();
function keepLink(id, url) {
  if (!url) return;
  links.delete(id); links.set(id, { url, until: Date.now() + 3600e3 });
  if (links.size > 50000) links.delete(links.keys().next().value);
}
export async function readyPreview(id, rk, size) {
  for (let fresh = false; ; fresh = true) {
    if (pauseEnds()) throw blocked();
    let link = links.get(id);
    if (fresh || !link || link.until < Date.now()) { await getMeta(id, rk); link = links.get(id); }
    if (!link) return null;
    const token = visitor.getStore(), google = /\.(googleusercontent|google)\.com$/.test(new URL(link.url).hostname);
    const res = await fetch(link.url.replace(/=s\d+.*$/, `=s${size}`), {
      signal: AbortSignal.timeout(20000), headers: token && google ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    if (res.status === 429 || /automated queries/i.test(text)) { pause(); throw blocked(); }
    links.delete(id);
    if (fresh) return null;
  }
}

export async function listFolder(id, pageToken, rk) {
  const res = await call('/files', {
    q: `'${id}' in parents and trashed = false`,
    pageSize: pageToken ? '1000' : '100', pageToken, orderBy: 'folder,name_natural', // a small first page shows photos sooner
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    fields: 'nextPageToken,files(id,name,mimeType,size,resourceKey,shortcutDetails,thumbnailLink)',
  }, { id, rk });
  const data = await res.json();
  const folders = [], files = [];
  for (const f of data.files || []) {
    const s = f.mimeType === SHORTCUT ? f.shortcutDetails : null;
    if (f.mimeType === SHORTCUT && !s?.targetId) continue;
    const item = { id: s?.targetId || f.id, name: f.name, rk: s ? s.targetResourceKey : f.resourceKey };
    if ((s?.targetMimeType || f.mimeType) === FOLDER) folders.push(item);
    else { files.push({ ...item, size: Number(f.size) || 0 }); if (!s) keepLink(f.id, f.thumbnailLink); }
  }
  return { folders, files, next: data.nextPageToken };
}

export async function getMeta(id, rk) {
  const res = await call(`/files/${id}`, { fields: 'id,name,size,thumbnailLink', supportsAllDrives: 'true' }, { id, rk });
  const meta = await res.json();
  keepLink(id, meta.thumbnailLink);
  return meta;
}

export const media = (id, rk, range, signal) => call(`/files/${id}`, { alt: 'media', supportsAllDrives: 'true' },
  { id, rk, signal, headers: range ? { Range: range } : {} });

const MAX = 80 * 1024 * 1024;
export async function readRange(id, rk, start, length) {
  const res = await media(id, rk, `bytes=${start}-${start + length - 1}`, AbortSignal.timeout(60000));
  if (Number(res.headers.get('content-length')) > MAX) {
    await res.body.cancel();
    throw new DriveError(413, 'Photo is too large to preview');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return res.status === 206 ? buf : buf.subarray(start, start + length);
}
