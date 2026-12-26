// OneDrive folders shared with "Anyone with the link". No sign-in: the link itself gives access, and the app only ever reads.
// A folder is known by an id made from its link: onedrive!<company>!<personal|sites|teams>!<name>!<share code>.
const fail = (message, more) => Object.assign(new Error(message), more);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const FOLDER_ID = /^onedrive!([a-z0-9-]{1,80})!(personal|sites|teams)!([\w-]{1,120})!([\w-]{20,200})$/i;
export const isOneDrive = (id) => typeof id === 'string' && id.startsWith('onedrive!');

// Returns { id } for a link this app can open, { error } for other OneDrive links, and null for anything else.
export function parseOneDrive(text) {
  let u;
  try { u = new URL(text.trim()); } catch { return null; }
  if (/(^|\.)(1drv\.ms|onedrive\.live\.com)$/i.test(u.hostname)) return { error: 'Personal OneDrive links do not work yet. Work and college OneDrive links do.' };
  const tenant = /^([a-z0-9-]+)\.sharepoint\.com$/i.exec(u.hostname)?.[1];
  if (!tenant) return null;
  const make = (kind, name, share) => { const id = ['onedrive', tenant.toLowerCase(), kind, name, share].join('!'); return FOLDER_ID.test(id) ? { id, rk: '' } : null; };
  const short = /^\/:f:\/(?:[gr]\/(personal|sites|teams)|([st]))\/([^/]+)\/([^/]+)\/?$/i.exec(u.pathname);
  const long = /^(?:\/:f:\/r)?\/(personal|sites|teams)\/([^/]+)\//i.exec(u.pathname), share = u.searchParams.get('share');
  return (short && make(short[1]?.toLowerCase() || { s: 'sites', t: 'teams' }[short[2].toLowerCase()], short[3], short[4]))
    || (long && share && make(long[1].toLowerCase(), long[2], share))
    || { error: 'This OneDrive link does not include sharing. In OneDrive choose Share, "Anyone with the link", then Copy link.' };
}

// The visitor key lasts a few hours. It is fetched when needed and kept only while this page is open.
const keys = new Map();
function open(id, fresh) {
  const old = keys.get(id);
  if (old && !fresh && !(old.until < Date.now() + 60000)) return old.promise;
  const entry = { until: Infinity };
  entry.promise = fetch('/api/onedrive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    .catch(() => { throw fail('Could not open OneDrive. Check your connection.', { network: true }); })
    .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok || !d.key) throw fail(d.error || 'Could not open this OneDrive folder.'); entry.until = d.until; return d; });
  entry.promise.catch(() => { if (keys.get(id) === entry) keys.delete(id); });
  keys.set(id, entry);
  return entry.promise;
}

// When Microsoft asks for a break, stop asking until it is over.
let restUntil = 0;
export const restEnds = () => (restUntil > Date.now() ? restUntil : 0);
async function get(id, make, signal) {
  for (let i = 0, fresh = false; ; i++) {
    if (restEnds()) throw fail('OneDrive is limiting requests', { blocked: true });
    const s = await open(id, fresh), [url, headers] = make(s);
    let res;
    try { res = await fetch(url, { headers, signal }); } catch (e) {
      if (signal?.aborted || i >= 3) throw signal?.aborted ? e : fail('Could not reach OneDrive. Check your connection.', { network: true });
      await wait(1000 * 2 ** i); continue;
    }
    if (res.ok) return res;
    await res.body?.cancel();
    if (res.status === 401 && !fresh) { fresh = true; continue; }
    fresh = false;
    if (res.status === 429 || res.status === 503) {
      restUntil = Date.now() + Math.min(900, Math.max(30, Number(res.headers.get('retry-after')) || 120)) * 1000;
      throw fail('OneDrive is limiting requests', { blocked: true });
    }
    if (res.status >= 500 && i < 3) { await wait(1000 * 2 ** i); continue; }
    throw fail(res.status === 404 ? 'Not found in OneDrive. It may have been moved or deleted.' : `OneDrive refused the request (code ${res.status}).`, { status: res.status });
  }
}

const bearer = (s) => ({ Authorization: `Bearer ${s.key}` });
export async function listOneDrive(root, id, page) {
  const d = await (await get(root, (s) => [`${s.drive}/items/${id === root ? s.root : id}/children?$top=${page ? 1000 : 200}&$orderby=name&$select=id,name,size,file,folder,photo${page ? `&$skiptoken=${encodeURIComponent(page)}` : ''}`, bearer(s)])).json();
  const folders = [], files = [];
  for (const f of d.value || []) {
    if (f.folder) folders.push({ id: f.id, name: f.name, rk: root });
    else if (f.file) files.push({ id: f.id, name: f.name, rk: root, size: Number(f.size) || 0, turn: Number(f.photo?.orientation) || undefined });
  }
  const next = d['@odata.nextLink'] && [...new URL(d['@odata.nextLink']).searchParams].find(([k]) => /^\$skiptoken$/i.test(k))?.[1];
  if (d['@odata.nextLink'] && !next) throw fail('OneDrive sent an incomplete list.');
  return { folders, files, next: next || '' };
}
export const oneDriveInfo = async (root) => ({ id: root, name: (await open(root)).name });
export const openOneDrive = (f, signal, range) => get(f.rk, (s) => [`${s.drive}/items/${f.id}/content?access_token=${s.key}`, range ? { Range: range } : {}], signal);

// Reads the camera's rotation mark from the first bytes of a raw, for files where OneDrive does not say.
export function rotationMark(b) {
  if (b.length < 10) return 1;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), le = b[0] === 0x49, at = v.getUint32(4, le);
  if (v.getUint16(2, le) !== 42 || at + 2 > b.length) return 1;
  for (let i = 0, p = at + 2; i < v.getUint16(at, le) && p + 12 <= b.length; i++, p += 12) if (v.getUint16(p, le) === 0x112) return v.getUint16(p + 8, le);
  return 1;
}
const ANGLE = { 3: 180, 6: 90, 8: 270 }, TIFF_RAW = /\.(cr2|nef|nrw|arw|srf|sr2|dng|pef)$/i, marks = new Map();
const markOf = (f, signal) => {
  if (f.turn || !TIFF_RAW.test(f.name)) return f.turn || 1;
  if (!marks.has(f.id)) {
    const p = openOneDrive(f, signal, 'bytes=0-2047').then(async (r) => { if (r.status !== 206) { await r.body?.cancel(); return 1; } return rotationMark(new Uint8Array(await r.arrayBuffer())); });
    marks.set(f.id, p); p.catch(() => marks.delete(f.id));
  }
  return marks.get(f.id).catch((e) => { if (signal.aborted) throw e; return 1; });
};

// OneDrive's ready-made preview, or null when it has none. Raws shot upright come back sideways, so they are turned here.
export async function oneDrivePreview(f, size, signal) {
  const [res, mark] = await Promise.all([
    get(f.rk, (s) => [`${s.media}/transform/thumbnail?provider=spo&inputFormat=${encodeURIComponent(f.name.split('.').pop())}&docid=${encodeURIComponent(`${s.drive}/items/${f.id}`)}&access_token=${s.key}&width=${size}&height=${size}`, {}], signal)
      .catch((e) => { if (e.status) return null; throw e; }),
    markOf(f, signal),
  ]);
  if (!res) return null;
  const blob = await res.blob();
  let angle = ANGLE[mark];
  if (angle === 180 && !TIFF_RAW.test(f.name)) angle = undefined; // finished photos are already upright
  if (angle === 90 || angle === 270) {
    const b = await createImageBitmap(blob);
    if (b.height > b.width) angle = undefined; // already turned
    b.close();
  }
  return { blob, angle };
}
