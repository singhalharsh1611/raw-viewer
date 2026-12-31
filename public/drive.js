// Read-only Google Drive access straight from the browser, as the signed-in person. OneDrive items are passed on to onedrive.js.
import { isOneDrive, listOneDrive, oneDriveInfo, openOneDrive, oneDrivePreview } from './onedrive.js?v=eaa1766144';
import { findPreview, reader } from './raw.js?v=6eab40a6c2';
const FOLDER = 'application/vnd.google-apps.folder', SHORTCUT = 'application/vnd.google-apps.shortcut';
export const drive = { base: 'https://www.googleapis.com/drive/v3', token: () => '' };
const fail = (message, more) => Object.assign(new Error(message), more);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// When Google says there are too many requests, stop asking for photos: 30 seconds first, then twice as long each time
// it refuses again, up to 15 minutes. Google does not say how long its limit lasts. Its reply is kept, to show it.
const rest = () => { try { return JSON.parse(localStorage.getItem('googleRest')) || {}; } catch { return {}; } };
export function pauseEnds() { const t = Number(rest().until) || 0; return t > Date.now() ? t : 0; }
export const googleSaid = () => String(rest().said || '');
async function pause(res, text) {
  text ??= await res.text().catch(() => '');
  if (!pauseEnds()) { // several requests can be refused at once, which counts as one refusal
    const last = rest(), again = Date.now() - last.until < 600e3;
    const seconds = Math.min(900, Math.max(again ? last.seconds * 2 : 30, Number(res.headers.get('retry-after')) || 0));
    const words = text.replace(/<(style|script|title)[\s\S]*?<\/\1>|<[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    localStorage.setItem('googleRest', JSON.stringify({ until: Date.now() + seconds * 1000, seconds, said: `code ${res.status}${words ? `, "${words}"` : ''}` }));
  }
  return fail('Google is limiting requests', { blocked: true });
}

export async function call(path, params, { id, rk, signal, headers = {} } = {}) {
  const url = new URL(drive.base + path);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  headers = { ...headers, Authorization: `Bearer ${drive.token()}` };
  if (rk) headers['X-Goog-Drive-Resource-Keys'] = `${id}/${rk}`;
  for (let i = 0; ; i++) {
    let res;
    try { res = await fetch(url, { headers, signal }); } catch (e) {
      if (signal?.aborted || i >= 3) throw signal?.aborted ? e : fail('Could not reach Google. Check your connection.', { network: true });
      await wait(1000 * 2 ** i); continue;
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    let reason = '';
    try { reason = JSON.parse(text).error.errors[0].reason; } catch {}
    if (res.status === 401) throw fail('Your Google sign-in has expired.', { expired: true });
    if (/automated queries/i.test(text)) throw await pause(res, text);
    if ((res.status === 429 || res.status >= 500 || /rateLimitExceeded/i.test(reason)) && i < 3) { await wait(1000 * 2 ** i + Math.random() * 500); continue; }
    if (res.status === 404) throw fail('Not found. Check the link, and that your Google account can open this folder.', { missing: true });
    if (res.status === 429 || /LimitExceeded|QuotaExceeded/i.test(reason)) throw fail('Google is limiting downloads right now.', { blocked: true });
    throw fail(/accessNotConfigured|insufficient/i.test(reason) ? 'Google refused the request. Sign out, sign in again and allow access to your Drive files.' : `Google refused the request (code ${res.status}).`);
  }
}

// Links to Google's ready-made previews expire after a few hours, so they are kept in memory for one.
const links = new Map();
const keepLink = (id, url) => { if (url) links.set(id, { url, until: Date.now() + 3600e3 }); };

export async function listFolder(id, rk, pageToken) {
  if (isOneDrive(id) || isOneDrive(rk)) return listOneDrive(isOneDrive(id) ? id : rk, id, pageToken);
  const d = await (await call('/files', {
    q: `'${id}' in parents and trashed = false`, pageToken,
    pageSize: pageToken ? '1000' : '100', orderBy: 'folder,name_natural', // a small first page shows photos sooner
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    fields: 'nextPageToken,files(id,name,mimeType,size,resourceKey,shortcutDetails,thumbnailLink)',
  }, { id, rk })).json();
  const folders = [], files = [];
  for (const f of d.files || []) {
    const s = f.mimeType === SHORTCUT ? f.shortcutDetails : null;
    if (f.mimeType === SHORTCUT && !s?.targetId) continue;
    const item = { id: s?.targetId || f.id, name: f.name, rk: s ? s.targetResourceKey : f.resourceKey };
    if ((s?.targetMimeType || f.mimeType) === FOLDER) folders.push(item);
    else { files.push({ ...item, size: Number(f.size) || 0 }); if (!s) keepLink(f.id, f.thumbnailLink); }
  }
  return { folders, files, next: d.nextPageToken || '' };
}
export async function getInfo(id, rk, signal) {
  if (isOneDrive(id)) return oneDriveInfo(id);
  const d = await (await call(`/files/${id}`, { fields: 'id,name,thumbnailLink', supportsAllDrives: 'true' }, { id, rk, signal })).json();
  keepLink(id, d.thumbnailLink);
  return d;
}
export const openFile = (f, signal, range) => isOneDrive(f.rk) ? openOneDrive(f, signal, range) : call(`/files/${f.id}`, { alt: 'media', supportsAllDrives: 'true' },
  { id: f.id, rk: f.rk, signal, headers: range ? { Range: range } : {} });

// A few requests at a time: the photo on screen and the next ones first, then thumbnails, newest first.
let active = 0;
const views = [], thumbs = [];
async function inTurn(small, signal, fn) {
  if (active >= 6) await new Promise((r) => (small ? thumbs : views).push(r)); else active++;
  try { signal.throwIfAborted(); return await fn(); } finally {
    const next = views.shift() || thumbs.pop();
    if (next) next(); else active--;
  }
}

async function readyPreview(f, size, signal) {
  for (let fresh = false; ; fresh = true) {
    if (pauseEnds()) throw fail('paused', { blocked: true });
    let link = links.get(f.id);
    if (fresh || !link || link.until < Date.now()) { links.delete(f.id); await getInfo(f.id, f.rk, signal); link = links.get(f.id); }
    if (!link) return null;
    const res = await fetch(link.url.replace(/=s\d+.*$/, `=s${size}`), { signal }).catch((e) => { if (signal.aborted) throw e; });
    if (res?.ok) return res.blob();
    if (res?.status === 429) throw await pause(res);
    if (fresh) return null;
  }
}

// Reads the camera's own JPEG out of the raw, for files without a ready-made preview.
const ANGLE = { 3: 180, 6: 90, 8: 270 };
async function embeddedPreview(f, signal) {
  const range = async (off, len) => {
    const res = await openFile(f, signal, `bytes=${off}-${off + len - 1}`);
    if (res.status !== 206 && f.size > 30e6) { await res.body.cancel(); throw fail('No preview available'); }
    const b = new Uint8Array(await res.arrayBuffer());
    return res.status === 206 ? b : b.subarray(off, off + len);
  };
  const read = reader(range), head = await read(0, 8);
  if (head[0] === 0xff && head[1] === 0xd8) return { blob: await (await openFile(f, signal)).blob() };
  const p = await findPreview(read);
  if (!p) throw fail('No preview available');
  return { blob: new Blob([await range(p.off, p.len)]), angle: ANGLE[p.orientation] || 0 };
}

export function getPreview(f, small, signal) {
  return inTurn(small, signal, async () => {
    if (isOneDrive(f.rk)) return await oneDrivePreview(f, small ? 320 : 1600, signal) || embeddedPreview(f, signal);
    const blob = await readyPreview(f, small ? 320 : 1600, signal);
    return blob ? { blob } : embeddedPreview(f, signal);
  });
}
