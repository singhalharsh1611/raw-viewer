import { crc32, makeZip, makeBatches } from './zip.js?v=436ee4ae2f';
import { drive, listFolder, getInfo, getPreview, openFile, pauseEnds, googleSaid } from './drive.js?v=6928f82070';
import { FOLDER_ID, isOneDrive, parseOneDrive, restEnds } from './onedrive.js?v=eaa1766144';
import { develop } from './exposure.js?v=1e18fbd615';
const $ = (id) => document.getElementById(id);
const PHOTO = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|dng|raf|rw2|orf|pef|jpe?g|png|heic|tiff?)$/i;
const ITEM = 116, SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
let config = { clientId: '' };
let root = '', run = 0, all = [], paths = [], view = [], folder = null, at = 0;
let wanted = null, scanning = false; // photo to return to after a reload
let picks = new Set(), auto = true, autoReady = false, bright = 1, stop = null;

// JPG and PNG are often edited already, so they have their own auto exposure setting, off by default.
const isReady = (f) => /\.(jpe?g|png)$/i.test(f?.name || '');
const autoFor = (f) => (isReady(f) ? autoReady : auto);
const keyOf = (f) => `${f.id}.${autoFor(f) ? 'a' : 'o'}`;
const mb = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const label = (p) => p || 'Main folder';
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } },
};
function save() {
  if (!store.set(`picks:${root}`, [...picks])) $('status').textContent = 'Picks cannot be saved in this browser. Do not close this page.';
}
const hashOf = (link) => `#folder=${link.id}${link.rk ? `&resourcekey=${link.rk}` : ''}`;

// Remembers the folder, photo and settings for each link, newest first.
function remember(change) {
  const list = store.get('recent', []), old = list.find((r) => r.id === root) || { id: root };
  store.set('recent', [{ ...old, ...change, time: Date.now() }, ...list.filter((r) => r.id !== root)].slice(0, 30));
}

const asked = new Set();
function showRecent() {
  const names = store.get('names', {}), list = store.get('recent', []), known = new Set(list.map((r) => r.id));
  for (const key of Object.keys(localStorage)) { // folders sorted before this list existed
    const id = key.startsWith('picks:') && key.slice(6);
    if (id && !known.has(id) && store.get(key, []).length && !store.get('hidden', []).includes(id)) list.push({ id });
  }
  $('recent').hidden = !list.length;
  $('recentList').replaceChildren(...list.map((r) => {
    const row = document.createElement('div'), open = document.createElement('button'), del = document.createElement('button'), info = document.createElement('small');
    info.textContent = [`${Math.max(0, store.get(`picks:${r.id}`, []).length - (r.gone || 0))} picked${r.total ? ` of ${r.total}` : ''}`, r.time && new Date(r.time).toLocaleString()].filter(Boolean).join(', ');
    open.type = del.type = 'button';
    const title = document.createElement('span');
    title.textContent = names[r.id] || (needsSignIn(r) ? 'Sign in to see the folder name' : 'Loading folder name...');
    if (!names[r.id] && !needsSignIn(r)) { // sorted before names were stored, so look it up once
      const lookup = asked.has(r.id) ? Promise.reject() : getInfo(r.id, r.rk);
      asked.add(r.id);
      lookup.then((d) => { store.set('names', { ...store.get('names', {}), [r.id]: d.name }); title.textContent = d.name; })
        .catch(() => { title.textContent = `Unnamed folder (${r.id.slice(0, 8)})`; });
    }
    open.append(title, info);
    open.onclick = () => (needsSignIn(r) ? signIn().then(() => go(r), (e) => { if (e.blocked) signInOnThisTab(hashOf(r)); else $('startError').textContent = e.message; }) : go(r));
    del.textContent = 'Hide'; del.title = 'Remove from this list. Picks are kept.';
    del.onclick = () => {
      store.set('recent', store.get('recent', []).filter((x) => x.id !== r.id));
      store.set('hidden', [...new Set([...store.get('hidden', []), r.id])]);
      showRecent();
    };
    row.append(open, del); return row;
  }));
}

function parseLink(text) {
  text = text.trim();
  const one = parseOneDrive(text);
  if (one) return one;
  const m = text.match(/\/folders\/([\w-]{10,})/) || text.match(/[?&]id=([\w-]{10,})/) || text.match(/^([\w-]{10,})$/);
  return m && { id: m[1], rk: (text.match(/resourcekey=([\w-]+)/i) || [])[1] || '' };
}

// ---- Google sign-in. It is kept in this browser until it runs out (about an hour) or the person signs out.
let token = null, tokenClient = null, signedIn = null;
const loadToken = () => { token = store.get('token', null); if (token && !(token.until > Date.now())) forgetToken(); };
loadToken();
addEventListener('storage', (e) => { if (e.key === 'token') loadToken(); }); // signed in, renewed or signed out in another tab
const tokenLeft = () => (token ? token.until - Date.now() : 0);
drive.token = () => token?.value || '';
const needsSignIn = (link) => !isOneDrive(link?.id) && tokenLeft() < 5000; // OneDrive links open without signing in
const service = () => (isOneDrive(root) ? 'OneDrive' : 'Google');

// When the browser blocks Google's pop-up, sign in on this tab instead: go to Google and come back to the same folder.
const blocked = () => Object.assign(new Error('Your browser blocked the Google sign-in window. Click "Sign in with Google" on the start page, then try again.'), { blocked: true });
function signInOnThisTab(hash = location.hash) {
  const state = crypto.randomUUID();
  sessionStorage.setItem('signIn', JSON.stringify({ state, hash }));
  location.assign(`${config.auth || 'https://accounts.google.com/o/oauth2/v2/auth'}?${new URLSearchParams({ client_id: config.clientId, redirect_uri: `${location.origin}/`, response_type: 'token', scope: SCOPE, state })}`);
}
// Returns a message when the person came back from Google without finishing the sign-in.
function comeBack() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (!q.has('state')) return '';
  let sent = null;
  try { sent = JSON.parse(sessionStorage.getItem('signIn')); } catch {}
  sessionStorage.removeItem('signIn');
  const ours = sent?.state === q.get('state'); // anything else did not start here, so its token is not used
  history.replaceState(null, '', `/${ours ? sent.hash : ''}`); // takes the token out of the address bar
  if (!ours) return 'The sign-in could not be checked. Please try again.';
  if (!q.get('access_token')) return 'Google did not complete the sign-in.';
  if (!(q.get('scope') || '').split(' ').includes(SCOPE)) return 'Tick the box that lets the app see your Drive files, then try again.';
  token = { value: q.get('access_token'), until: Date.now() + Number(q.get('expires_in')) * 1000 };
  store.set('token', token);
  return '';
}

let noPopup = false; // Google's pop-up script could not load
async function setUpSignIn() {
  if (!window.google?.accounts) {
    await new Promise((ok, bad) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.onload = ok;
      s.onerror = () => { noPopup = true; bad(blocked()); };
      document.head.append(s);
    });
  }
  const finish = (error) => { const p = signedIn; signedIn = null; error ? p?.reject(error instanceof Error ? error : new Error(error)) : p?.resolve(); };
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: config.clientId, scope: SCOPE,
    callback: (r) => {
      if (r.error) return finish('Google did not complete the sign-in.');
      if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return finish('Tick the box that lets the app see your Drive files, then try again.');
      token = { value: r.access_token, until: Date.now() + r.expires_in * 1000 };
      store.set('token', token);
      finish();
    },
    error_callback: (e) => finish(e.type === 'popup_failed_to_open' ? blocked() : 'The Google sign-in window was closed.'),
  });
}
function signIn() { // must be started by a click, because it opens a pop-up
  if (noPopup) return Promise.reject(blocked());
  if (!tokenClient) return Promise.reject(new Error('Google sign-in is still loading. Try again in a moment.'));
  signedIn?.reject(new Error('Restarted'));
  return new Promise((resolve, reject) => { signedIn = { resolve, reject }; tokenClient.requestAccessToken({ prompt: '' }); });
}
function forgetToken() { token = null; localStorage.removeItem('token'); }
function askToRenew() {
  if ($('expired').open) return;
  forgetToken(); $('expiredError').textContent = ''; $('expired').showModal();
}
function showAccount() {
  $('signIn').hidden = !needsSignIn(); $('signOut').hidden = needsSignIn();
  $('accountText').textContent = needsSignIn() ? 'The app can only view your Drive files, never change them.' : 'Signed in';
}

// Runs a Drive request and asks for a new sign-in when the old one has run out.
async function asMe(request) {
  try { return await request; } catch (e) { if (e.expired) askToRenew(); throw e; }
}

// Windows does not allow some characters, and Drive allows two files with one name.
const clean = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '_';
function uniqueNames(items, used) {
  for (const f of items) {
    const name = clean(f.name), dot = name.lastIndexOf('.');
    let out = name;
    for (let i = 2; used.has(out.toLowerCase()); i++) out = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
    used.add(out.toLowerCase());
    f.save = out;
  }
}

// The list of photos is remembered, so a big folder reopens at once and is checked in the background.
const listCache = {
  async get(id) { try { return await (await (await caches.open('lists')).match(`/list/${id}`))?.json(); } catch { return null; } },
  async set(id, files) { try { await (await caches.open('lists')).put(`/list/${id}`, new Response(JSON.stringify(files))); } catch {} },
};
const natural = new Intl.Collator(undefined, { numeric: true });
function setPhotos(files) {
  paths = [...new Set(files.map((f) => f.path))].sort(byPath);
  const rank = new Map(paths.map((p, i) => [p, i]));
  all = files.sort((a, b) => rank.get(a.path) - rank.get(b.path)); // keeps Drive's order inside each folder
}

async function openFolder(link) {
  const mine = ++run;
  root = link.id; all = []; paths = []; folder = null; at = 0; view = [];
  picks = new Set(store.get(`picks:${root}`, [])); turns = store.get(`turns:${root}`, {});
  opened = new Set(store.get(`open:${root}`, [])); $('findFolder').value = '';
  const last = store.get('recent', []).find((r) => r.id === root) || {};
  wanted = last.photo || null; folder = last.folder ?? null; auto = last.auto !== false; autoReady = last.autoReady === true; bright = 1; scanNote = ''; scanning = true;
  store.set('hidden', store.get('hidden', []).filter((x) => x !== root));
  $('start').hidden = true; $('app').hidden = false; $('onlyPicked').checked = false;
  refresh();
  const cached = await listCache.get(root);
  if (mine !== run) return;
  if (cached?.length) { setPhotos(cached); settle(); }
  getInfo(link.id, link.rk).then((d) => {
    store.set('names', { ...store.get('names', {}), [link.id]: d.name });
  }).catch(() => {});

  const queue = [{ ...link, parts: [] }], seen = new Set([link.id]), errors = [], found = [];
  let busy = 0;
  await new Promise((done) => {
    const pump = () => {
      if (mine !== run || (!queue.length && !busy)) return done();
      while (busy < 4 && queue.length) { busy++; scan(queue.shift()).finally(() => { busy--; pump(); }); }
    };
    const scan = async (dir) => {
      const path = dir.parts.join('/'), fileNames = new Set(), folderNames = new Set();
      try {
        let page = '';
        do {
          const d = await asMe(listFolder(dir.id, dir.rk, page));
          if (mine !== run) return;
          page = d.next;
          const files = d.files.filter((f) => PHOTO.test(f.name));
          uniqueNames(files, fileNames); uniqueNames(d.folders, folderNames);
          for (const f of files) { f.parts = dir.parts; f.path = path; found.push(f); }
          for (const f of d.folders) if (!seen.has(f.id)) { seen.add(f.id); queue.push({ id: f.id, rk: f.rk, parts: [...dir.parts, f.save] }); }
          if (files.length && !cached?.length) { const current = view[at]; setPhotos([...found]); refresh(current); }
          scanNote = `. Reading folder: ${found.length} found so far`; counts();
          pump();
        } while (page);
      } catch (e) { errors.push(`${label(path)}: ${e.message}`); }
    };
    pump();
  });
  if (mine !== run) return;
  if (!all.length && errors.length) { $('app').hidden = true; $('start').hidden = false; $('startError').textContent = errors[0]; showRecent(); return; }
  if (!errors.length) { // the full list is known, so replace the remembered one if anything changed
    const now = JSON.stringify(found.map((f) => [f.id, f.name, f.path, f.size])), before = JSON.stringify((cached || []).map((f) => [f.id, f.name, f.path, f.size]));
    setPhotos(found);
    if (now !== before) listCache.set(root, all);
  }
  scanNote = errors.length ? `. ${errors.length} folder(s) could not be read` : '';
  settle();
  if (!all.length) $('message').textContent = 'No photos found in this folder.';
  else remember({ rk: link.rk || '', total: all.length, gone: errors.length ? 0 : picks.size - all.reduce((n, f) => n + picks.has(f.id), 0) });
}
function settle() { // stop looking for the photo to return to, and show where we are
  scanning = false;
  if (folder !== null && !paths.some((p) => inFolder(p, folder))) folder = null;
  const back = wanted, current = view[at];
  wanted = null;
  refresh(all.find((f) => f.id === back) || current);
}
let scanNote = '', turns = {}; // turns: photo id -> degrees it was rotated

function refresh(keep = view[at]) {
  view = all.filter((f) => (folder === null || inFolder(f.path, folder)) && (!$('onlyPicked').checked || picks.has(f.id)));
  if (wanted) { const f = view.find((x) => x.id === wanted); if (f) keep = f; }
  const i = keep ? view.findIndex((x) => x.id === keep.id) : 0;
  at = i >= 0 ? i : Math.min(at, Math.max(0, view.length - 1));
  counts(); show();
}

// ---- Folder tree
const inFolder = (path, parent) => path === parent || (parent !== '' && path.startsWith(`${parent}/`));
const byPath = (a, b) => {
  const x = a.split('/'), y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) { const d = natural.compare(x[i], y[i]); if (d) return d; }
  return x.length - y.length;
};
// Every folder and parent folder in display order, with totals that include subfolders.
function folderTree() {
  const nodes = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    parts.forEach((name, i) => {
      const key = parts.slice(0, i + 1).join('/');
      if (!nodes.has(key)) nodes.set(key, { path: key, name: name || 'Main folder', depth: i, total: 0, picked: 0, parent: false });
      if (i < parts.length - 1) nodes.get(key).parent = true;
    });
  }
  for (const f of all) {
    const picked = picks.has(f.id);
    for (let key = f.path; ; key = key.slice(0, key.lastIndexOf('/'))) {
      const n = nodes.get(key);
      n.total++; if (picked) n.picked++;
      if (!key.includes('/')) break;
    }
  }
  return [...nodes.values()];
}

let opened = new Set(); // folders shown with their subfolders
function toggleFolder(path, open = !opened.has(path)) {
  open ? opened.add(path) : opened.delete(path);
  store.set(`open:${root}`, [...opened]);
  counts();
}
function chooseFolder(path) {
  wanted = null; folder = path; at = 0;
  $('folders').classList.remove('open'); showFolders();
  document.activeElement?.blur();
  refresh(null);
}

function counts() {
  const pickedHere = all.reduce((n, f) => n + picks.has(f.id), 0); // photos removed from Drive are not counted
  $('status').textContent = `${all.length} photos, ${pickedHere} picked${scanNote}`;
  const nodes = folderTree(), find = $('findFolder').value.trim().toLowerCase();
  $('findFolder').hidden = nodes.length < 8;
  const row = (n) => {
    const line = document.createElement('div'), b = document.createElement('button'), a = document.createElement('span'), c = document.createElement('span');
    line.className = `line${n.path === folder ? ' on' : ''}`;
    line.style.paddingLeft = `${find ? 0 : n.depth * 14}px`;
    if (n.parent && !find) {
      const arrow = document.createElement('button'), isOpen = opened.has(n.path);
      arrow.className = `arrow${isOpen ? ' down' : ''}`; arrow.setAttribute('aria-expanded', isOpen);
      arrow.setAttribute('aria-label', `${isOpen ? 'Close' : 'Open'} ${n.name}`);
      arrow.onclick = () => { toggleFolder(n.path); };
      line.append(arrow);
    } else line.append(Object.assign(document.createElement('span'), { className: 'arrow' }));
    a.textContent = n.name; c.textContent = `${n.picked} / ${n.total}`;
    if (find && n.path?.includes('/')) a.append(Object.assign(document.createElement('small'), { textContent: n.path.slice(0, n.path.lastIndexOf('/')).replaceAll('/', ' > ') }));
    b.append(a, c); b.title = n.path || n.name;
    b.onclick = () => { if (n.parent) { opened.add(n.path); store.set(`open:${root}`, [...opened]); } chooseFolder(n.path); };
    line.append(b);
    return line;
  };
  const visible = nodes.filter((n) => {
    if (find) return n.name.toLowerCase().includes(find);
    const parts = n.path.split('/');
    return parts.slice(1).every((_, i) => opened.has(parts.slice(0, i + 1).join('/')));
  });
  const everything = { path: null, name: 'All photos', depth: 0, total: all.length, picked: pickedHere };
  $('tree').replaceChildren(...(find ? [] : [row(everything)]), ...visible.map(row));
  if (find && !visible.length) $('tree').append(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No folder with that name.' }));
}

// Previews and thumbnails are kept in this browser, so photos already seen open without asking Google again.
const KEEP = 40000;
const saved = (box) => ({
  async get(id) {
    try {
      const r = await (await caches.open(box)).match(`/preview/${id}`);
      return r && { blob: await r.blob(), angle: r.headers.has('x-angle') ? Number(r.headers.get('x-angle')) : undefined };
    } catch { return null; }
  },
  async set(id, { blob, angle }) {
    try { await (await caches.open(box)).put(`/preview/${id}`, new Response(blob, { headers: angle === undefined ? {} : { 'x-angle': String(angle) } })); } catch {}
  },
  async trim() {
    try {
      const c = await caches.open(box), keys = await c.keys(), { usage, quota } = await navigator.storage.estimate();
      const keep = Math.min(KEEP, usage > quota / 2 ? Math.floor(keys.length * 0.7) : KEEP); // oldest go first when the browser's space runs low
      for (const k of keys.slice(0, Math.max(0, keys.length - keep))) await c.delete(k);
    } catch {}
  },
});
const seen = saved('previews'), seenSmall = saved('thumbs');
async function fetchImage(f, small, signal) {
  const useAuto = autoFor(f), kept = (small && (sources.get(f.id) || await seenSmall.get(f.id))) || await seen.get(f.id);
  signal.throwIfAborted();
  const photo = kept || await asMe(getPreview(f, small, signal));
  if (!kept && !small) seen.set(f.id, photo);
  if (!kept && small && photo.blob.size < 200e3) seenSmall.set(f.id, photo); // a camera's own full-size JPEG is too big to keep as a thumbnail
  if (small && !sources.has(f.id) && (!kept || photo.blob.size < 200e3)) { sources.set(f.id, photo); if (sources.size > 3000) sources.delete(sources.keys().next().value); }
  return URL.createObjectURL(await develop(photo, { auto: useAuto, size: small ? 320 : 1600 }));
}

const ahead = new Map(); // preloaded images, so moving to the next photo is instant
function load(f) {
  const url = keyOf(f);
  if (!ahead.has(url)) {
    const stopper = new AbortController(), p = fetchImage(f, false, stopper.signal);
    p.stopper = stopper; p.then(() => { p.done = true; }, () => { if (ahead.get(url) === p) ahead.delete(url); });
    ahead.set(url, p);
    if (ahead.size > 40) {
      const [oldest, image] = ahead.entries().next().value;
      ahead.delete(oldest);
      image.then((u) => { if ($('photo').src !== u) URL.revokeObjectURL(u); }, () => {});
    }
  }
  return ahead.get(url);
}
// Moving quickly must not leave a queue of photos nobody is looking at any more.
function dropSkipped(near) {
  for (const [url, p] of ahead) if (!p.done && !near.has(url)) { ahead.delete(url); p.stopper.abort(); }
}
const thumbs = new Map(), sources = new Map(); // sources: thumbnails as they arrived, so auto exposure can change without a new download
function loadThumb(f) {
  const key = keyOf(f);
  if (!thumbs.has(key)) {
    const stopper = new AbortController(), p = fetchImage(f, true, stopper.signal);
    p.stopper = stopper; p.then(() => { p.done = true; }, () => { if (thumbs.get(key) === p) thumbs.delete(key); });
    thumbs.set(key, p);
    if (thumbs.size > 3000) { // the grid can pass thousands of photos, so the oldest thumbnails are let go
      const [old, oldest] = thumbs.entries().next().value;
      thumbs.delete(old); if (!oldest.done) oldest.stopper.abort();
      oldest.then((u) => URL.revokeObjectURL(u), () => {});
    }
  }
  return thumbs.get(key);
}
function dropThumb(id) {
  for (const key of [`${id}.a`, `${id}.o`]) {
    const p = thumbs.get(key);
    if (p && !p.done) { thumbs.delete(key); p.stopper.abort(); }
  }
}

// While Google or OneDrive limits photos: says until when, and carries on by itself after that.
let carryOn = 0;
function limited() {
  const until = isOneDrive(root) ? restEnds() : pauseEnds();
  if (!until) return '';
  clearTimeout(carryOn);
  carryOn = setTimeout(() => {
    if (document.hidden) { document.addEventListener('visibilitychange', retry, { once: true }); return; } // nobody is looking
    retry();
  }, until - Date.now() + 200);
  return `${service()} is limiting photos. Trying again by itself at ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}. Your picks are saved.`;
}
const reply = () => (isOneDrive(root) || !googleSaid() ? '' : `\nGoogle's reply: ${googleSaid()}`);
function retry() {
  if ($('app').hidden || !view.length) return;
  if (!gridOn && $('photo').hidden) show(); else strip(false);
}

async function show() {
  let f = view[at];
  if (wanted && f?.id !== wanted) f = null; // still looking for the photo to return to
  marks(); strip(true);
  $('photo').hidden = true;
  if (!f) { $('caption').textContent = ''; $('message').textContent = scanning ? 'Reading the folder...' : 'No photos here.'; return; }
  if (!wanted) remember({ photo: f.id, folder, auto, autoReady });
  $('caption').textContent = `${at + 1} / ${view.length}  ${f.path ? f.path + '/' : ''}${f.name}${f.size ? '  ' + mb(f.size) : ''}`;
  if (gridOn) { dropSkipped(new Set()); return; } // the grid needs thumbnails only
  $('message').textContent = 'Loading...';
  const key = keyOf(f), next = [1, 2, 3, 4, -1].map((d) => view[at + d]).filter(Boolean);
  dropSkipped(new Set([f, ...next].map(keyOf)));
  const current = () => view[at] === f && keyOf(f) === key;
  try {
    const image = await load(f);
    if (!current()) return;
    $('photo').src = image; $('photo').alt = f.name; $('photo').hidden = false; $('message').textContent = '';
    $('photo').decode().then(place, () => {});
    for (const x of next) load(x).catch(() => {});
  } catch {
    if (!current()) return;
    const why = limited();
    $('message').textContent = why ? why + reply() : 'This photo could not be previewed. You can still pick it.';
  }
}

// In the grid, auto exposure covers every photo in it. Raws and JPG/PNG can differ, which shows as "mixed".
let kinds = { of: null };
function kindsHere() {
  if (kinds.of !== view) kinds = { of: view, ready: view.some(isReady), raw: view.some((f) => !isReady(f)) };
  return kinds;
}
function autoAll() {
  const { ready, raw } = kindsHere();
  return ready && raw && auto !== autoReady ? 'mixed' : (ready && !raw ? autoReady : auto) ? 'on' : 'off';
}
function marks() {
  const on = Boolean(view[at] && picks.has(view[at].id));
  $('badge').hidden = !on;
  $('pickBtn').firstChild.textContent = on ? 'Unpick' : 'Pick';
  const turn = view[at] ? turns[view[at].id] || 0 : 0;
  $('photo').className = turn % 180 ? 'sideways' : '';
  $('photo').style.setProperty('--turn', `${turn}deg`);
  if (zoomedId !== view[at]?.id) { zoomedId = view[at]?.id; zoom = 1; panX = panY = 0; } // each photo starts at full frame
  place();
  $('photo').style.filter = bright === 1 ? '' : `brightness(${bright})`;
  const state = gridOn ? autoAll() : autoFor(view[at]) ? 'on' : 'off';
  if ($('autoState').textContent !== state) { $('autoState').textContent = state; fitTools(); }
}

// ---- Zoom. Works on the preview that is already loaded, so it needs no extra download.
let zoom = 1, panX = 0, panY = 0, zoomedId = '';
function place() {
  const p = $('photo'), box = $('stage'), side = p.className === 'sideways';
  const w = (side ? p.naturalHeight : p.naturalWidth) || 1, h = (side ? p.naturalWidth : p.naturalHeight) || 1, fit = Math.min(box.clientWidth / w, box.clientHeight / h) * zoom;
  const spareX = Math.max(0, (w * fit - box.clientWidth) / 2), spareY = Math.max(0, (h * fit - box.clientHeight) / 2);
  panX = Math.max(-spareX, Math.min(spareX, panX)); panY = Math.max(-spareY, Math.min(spareY, panY)); // never drag the photo off the screen
  p.style.setProperty('--zoom', zoom); p.style.setProperty('--x', `${panX}px`); p.style.setProperty('--y', `${panY}px`);
  box.classList.toggle('zoomed', zoom > 1);
  $('zoomLevel').hidden = zoom === 1; $('zoomLevel').textContent = `Zoom ${zoom.toFixed(1)}x`;
}
// x and y: the point that stays still, measured from the middle of the stage.
function zoomTo(to, x = 0, y = 0) {
  if ($('photo').hidden) return;
  to = Math.max(1, Math.min(8, to));
  if (to < 1.05) to = 1;
  panX = x - (x - panX) * to / zoom; panY = y - (y - panY) * to / zoom; zoom = to;
  place();
}
const fromMiddle = (e) => { const r = $('stage').getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
$('stage').addEventListener('wheel', (e) => { e.preventDefault(); zoomTo(zoom * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) / 400), ...fromMiddle(e)); }, { passive: false });
$('stage').addEventListener('dblclick', (e) => zoomTo(zoom > 1 ? 1 : 2.5, ...fromMiddle(e)));
let grab = null; // where the drag started, relative to the photo's position
$('stage').addEventListener('pointerdown', (e) => { if (zoom > 1 && e.button === 0) { $('stage').setPointerCapture(e.pointerId); grab = [e.clientX - panX, e.clientY - panY]; } });
$('stage').addEventListener('pointermove', (e) => { if ($('stage').hasPointerCapture(e.pointerId)) { panX = e.clientX - grab[0]; panY = e.clientY - grab[1]; place(); } });

// One thumbnail with its file name. Long names are cut in the middle, so the number and the extension stay visible.
function tile(f) {
  const b = document.createElement('button'), pic = document.createElement('span'), name = document.createElement('span'), img = new Image();
  const cut = Math.max(0, f.name.lastIndexOf('.') - 4), start = document.createElement('span'), end = document.createElement('span');
  b.className = 'tile'; b.dataset.id = f.id; b.title = f.path ? `${f.path}/${f.name}` : f.name; b.tabIndex = -1;
  img.alt = ''; img.draggable = false; pic.className = 'pic'; name.className = 'name';
  start.textContent = f.name.slice(0, cut); end.textContent = f.name.slice(cut);
  pic.append(img); name.append(start, end); b.append(pic, name);
  return b;
}
// Loads the picture for a new tile, or again after auto exposure changed.
function fillTile(b, f) {
  const key = keyOf(f), current = () => b.isConnected && b.dataset.key === key;
  if (b.dataset.key === key) return;
  b.dataset.key = key;
  // Wait briefly so fast scrolling does not request every thumbnail on the way.
  setTimeout(() => { if (current()) loadThumb(f).then((u) => { if (current()) b.querySelector('img').src = u; }, (e) => {
    if (e.blocked && current()) delete b.dataset.key; // ask again once the limit is over
    if (gridOn) gridInfo(); else if (e.blocked) limited();
  }); }, sources.has(f.id) ? 0 : 150);
}
// Shows only the tiles from..to-1 inside a box, reusing the ones already there.
function drawTiles(inner, from, to, put) {
  const old = new Map([...inner.children].map((b) => [b.dataset.id, b])), keep = new Set();
  for (let i = from; i < to; i++) {
    const f = view[i], b = old.get(f.id) || tile(f), turn = turns[f.id] || 0;
    put(b, i); fillTile(b, f);
    b.querySelector('img').style.transform = turn ? `rotate(${turn}deg) scale(${turn % 180 ? 0.68 : 1})` : '';
    b.classList.toggle('picked', picks.has(f.id)); b.classList.toggle('on', i === at);
    keep.add(b);
  }
  for (const b of old.values()) if (!keep.has(b)) { b.remove(); dropThumb(b.dataset.id); }
  for (const b of keep) if (!b.isConnected) inner.append(b);
}
function strip(center) {
  if (gridOn) return drawGrid();
  const box = $('strip');
  $('stripInner').style.width = `${view.length * ITEM}px`;
  if (center) box.scrollLeft = at * ITEM - box.clientWidth / 2 + ITEM / 2;
  const from = Math.max(0, Math.floor(box.scrollLeft / ITEM) - 1), to = Math.min(view.length, from + Math.ceil(box.clientWidth / ITEM) + 3);
  drawTiles($('stripInner'), from, to, (b, i) => {
    b.onclick = () => { wanted = null; at = i; b.blur(); show(); };
    b.style.left = `${i * ITEM}px`;
  });
}

// ---- Grid: many thumbnails at once, to find a photo quickly.
const SIZE = { min: 100, max: 320, start: 190 }, EDGE = 26;
let gridOn = store.get('grid', false) === true, gridSize = Math.max(SIZE.min, Math.min(SIZE.max, Number(store.get('gridSize', SIZE.start)) || SIZE.start));
let cols = 1, rowHeight = 1, gridAt = ''; // gridAt: the selected photo the grid last scrolled to
function gridInfo() {
  const f = view[at], why = limited();
  $('gridInfo').title = why && why + reply();
  $('gridInfo').textContent = why ? why + reply() : f ? `${at + 1} / ${view.length}  ${f.path ? f.path + '/' : ''}${f.name}` : '';
}
function drawGrid(center) {
  $('grid').hidden = !view.length; // the message behind it says why there are no photos
  if (!view.length) { $('gridInner').replaceChildren(); return; }
  const box = $('gridBox'), room = Math.max(1, box.clientWidth - EDGE - 6);
  cols = Math.max(1, Math.floor(room / gridSize));
  const width = room / cols, row = Math.floor(at / cols), id = view[at]?.id;
  rowHeight = Math.round(width * 0.7) + 24;
  $('gridInner').style.height = `${Math.ceil(view.length / cols) * rowHeight}px`;
  if (center) box.scrollTop = (row + 0.5) * rowHeight - box.clientHeight / 2;
  else if (id !== gridAt) box.scrollTop = Math.max((row + 1) * rowHeight - box.clientHeight, Math.min(row * rowHeight, box.scrollTop));
  gridAt = id;
  const first = Math.max(0, Math.floor(box.scrollTop / rowHeight) - 1), from = Math.min(view.length, first * cols);
  drawTiles($('gridInner'), from, Math.min(view.length, from + (Math.ceil(box.clientHeight / rowHeight) + 3) * cols), (b, i) => {
    b.onclick = (e) => { b.blur(); if (e.pointerType === 'touch' && i === at) actions.open(); else { wanted = null; at = i; show(); } };
    b.ondblclick = () => { at = i; actions.open(); };
    b.style.cssText = `left:${EDGE + (i % cols) * width}px;top:${Math.floor(i / cols) * rowHeight}px;width:${width - 6}px;height:${rowHeight - 6}px`;
  });
  gridInfo();
}
// Keeps the selected photo in place while resizing, or the top row when the selected one is out of sight.
function sizeGrid(to) {
  const box = $('gridBox'), y = Math.floor(at / cols) * rowHeight - box.scrollTop, seen = y > -rowHeight && y < box.clientHeight;
  const top = Math.floor(box.scrollTop / rowHeight) * cols;
  gridSize = Math.round(Math.max(SIZE.min, Math.min(SIZE.max, to)));
  store.set('gridSize', gridSize); $('gridSize').value = gridSize;
  drawGrid(seen);
  if (!seen) { box.scrollTop = Math.floor(top / cols) * rowHeight; drawGrid(); }
}
function showGrid(on) {
  gridOn = on; store.set('grid', on);
  $('app').classList.toggle('gridOn', on); $('grid').hidden = !on;
  $('gridBtn').setAttribute('aria-pressed', on);
  for (const name of ['darker', 'brighter']) document.querySelector(`[data-do=${name}]`).disabled = on; // these change the big photo only
  for (const b of $(on ? 'stripInner' : 'gridInner').children) dropThumb(b.dataset.id);
  $(on ? 'stripInner' : 'gridInner').replaceChildren();
}

const move = (i) => { wanted = null; i = Math.max(0, Math.min(view.length - 1, i)); if (i !== at) { at = i; show(); } };
const actions = {
  prev: () => move(at - 1), next: () => move(at + 1), first: () => move(0), last: () => move(view.length - 1),
  pick() {
    const f = view[at];
    if (!f || (wanted && f.id !== wanted)) return; // never pick a photo that is not on screen
    picks.has(f.id) ? picks.delete(f.id) : picks.add(f.id);
    save();
    if ($('onlyPicked').checked) refresh(); else { counts(); marks(); strip(false); }
  },
  save: () => downloadCurrent(), left: () => turn(-90), right: () => turn(90),
  brighter() { bright = Math.min(3, +(bright + 0.15).toFixed(2)); marks(); },
  darker() { bright = Math.max(0.4, +(bright - 0.15).toFixed(2)); marks(); },
  zoomIn: () => (gridOn ? sizeGrid(gridSize * 1.25) : zoomTo(zoom * 1.4)), zoomOut: () => (gridOn ? sizeGrid(gridSize / 1.25) : zoomTo(zoom / 1.4)),
  fit: () => (gridOn ? sizeGrid(SIZE.start) : zoomTo(1)),
  grid() { showGrid(!gridOn); show(); if (gridOn) drawGrid(true); },
  open() { if (gridOn && view.length) { wanted = null; actions.grid(); } },
  up() { if (gridOn && at >= cols) move(at - cols); },
  down() { if (gridOn && Math.floor(at / cols) < Math.floor((view.length - 1) / cols)) move(at + cols); },
  pageUp() { if (gridOn) move(at - cols * Math.max(1, Math.floor($('gridBox').clientHeight / rowHeight))); },
  pageDown() { if (gridOn) move(at + cols * Math.max(1, Math.floor($('gridBox').clientHeight / rowHeight))); },
  auto() {
    if (gridOn) { const on = autoAll() !== 'on', { ready, raw } = kindsHere(); if (ready) autoReady = on; if (raw) auto = on; }
    else if (isReady(view[at])) autoReady = !autoReady; else auto = !auto;
    bright = 1; show();
  },
  folders: toggleFolders,
  full() { document.fullscreenElement ? document.exitFullscreen() : $('app').requestFullscreen?.(); },
};
// The folder list can be hidden for a bigger photo. On a narrow window it opens over the photo instead.
const narrow = matchMedia('(max-width: 760px)');
function showFolders() {
  const hide = store.get('hideFolders', false), open = narrow.matches ? $('folders').classList.contains('open') : !hide;
  $('app').classList.toggle('nofolders', hide);
  $('foldersBtn').title = `${open ? 'Hide' : 'Show'} folders (S)`;
  $('foldersBtn').setAttribute('aria-label', `${open ? 'Hide' : 'Show'} folders`);
  $('foldersBtn').setAttribute('aria-expanded', open);
}
function toggleFolders() {
  if (narrow.matches) $('folders').classList.toggle('open');
  else store.set('hideFolders', !store.get('hideFolders', false));
  showFolders();
}
narrow.onchange = showFolders;
// Turns the photo on screen only. The raw file is never changed.
function turn(by) {
  const f = view[at];
  if (!f || (wanted && f.id !== wanted)) return;
  const deg = ((turns[f.id] || 0) + by + 360) % 360;
  if (deg) turns[f.id] = deg; else delete turns[f.id];
  store.set(`turns:${root}`, turns);
  marks(); strip(false);
}
const KEYS = { g: 'grid', Enter: 'open', ArrowUp: 'up', ArrowDown: 'down', PageUp: 'pageUp', PageDown: 'pageDown', s: 'folders', z: 'zoomIn', x: 'zoomOut', 0: 'fit', d: 'save', '[': 'left', ']': 'right', ArrowLeft: 'prev', ArrowRight: 'next', ' ': 'next', c: 'pick', a: 'auto', f: 'full', '+': 'brighter', '=': 'brighter', '-': 'darker', Home: 'first', End: 'last' };
addEventListener('keydown', (e) => {
  if (e.target.matches?.('input[type=text], input[type=search], input[type=range], select') || (e.key === 'Enter' && e.target.closest?.('button, a'))) return;
  if ($('app').hidden || $('dl').open || $('expired').open || $('importBox').open || e.ctrlKey || e.metaKey || e.altKey) return;
  const name = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!name || (e.repeat && ['pick', 'auto', 'full', 'save', 'folders', 'grid', 'open'].includes(name)) || (gridOn && ['brighter', 'darker'].includes(name))) return;
  e.preventDefault(); actions[name]();
});
document.querySelectorAll('[data-do]').forEach((b) => { b.onclick = () => { actions[b.dataset.do](); b.blur(); }; });
$('strip').addEventListener('scroll', () => strip(false), { passive: true });
addEventListener('resize', () => strip(true));
new ResizeObserver(place).observe($('stage'));
$('gridBox').addEventListener('scroll', () => { if (gridOn) drawGrid(); }, { passive: true });
$('gridBox').addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); sizeGrid(gridSize * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) / 500)); } }, { passive: false });
new ResizeObserver(() => { if (gridOn) drawGrid(); }).observe($('gridBox'));
Object.assign($('gridSize'), { min: SIZE.min, max: SIZE.max, value: gridSize });
$('gridSize').oninput = (e) => sizeGrid(Number(e.target.value));
$('gridSize').onchange = (e) => e.target.blur();
showGrid(gridOn);
// Keeps the buttons on one row: shorter labels first, then smaller ones. Only very narrow windows wrap.
const tools = document.querySelector('.tools');
function fitTools() {
  for (const size of ['', 'compact', 'compact tiny', 'compact wrap']) {
    tools.className = `tools ${size}`;
    if (tools.lastElementChild.getBoundingClientRect().right - tools.firstElementChild.getBoundingClientRect().left <= tools.clientWidth - 14) break;
  }
}
new ResizeObserver(fitTools).observe(tools);
$('onlyPicked').onchange = (e) => { e.target.blur(); refresh(); };
$('findFolder').oninput = counts;
$('foldersBtn').onclick = (e) => { toggleFolders(); e.currentTarget.blur(); };
showFolders();
$('home').onclick = () => { location.hash = ''; };

// ---- Download: originals go straight from Google to the computer when a browser key is set.
// Reads one raw. A quiet connection is dropped after 30 seconds, and the next try carries on from the same byte.
const QUIET = 30000;
const partial = new Map();
async function fetchBytes(f, signal, report) {
  const have = partial.get(f.id) || { chunks: [], size: 0 }, start = have.size, quiet = new AbortController();
  partial.set(f.id, have);
  let timer;
  const listen = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), QUIET); };
  report(have.size);
  try {
    listen();
    if (!f.size || have.size < f.size) {
      const res = await openFile(f, AbortSignal.any([signal, quiet.signal]), have.size ? `bytes=${have.size}-` : '');
      if (have.size && res.status !== 206) { have.chunks = []; have.size = 0; }
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        have.chunks.push(value); have.size += value.length;
        listen(); report(have.size);
      }
    }
    if (f.size && have.size !== f.size) {
      if (have.size > f.size) { have.chunks = []; have.size = 0; }
      throw new Error('incomplete download');
    }
    partial.delete(f.id);
    return new Uint8Array(await new Blob(have.chunks).arrayBuffer());
  } catch (e) {
    if (quiet.signal.aborted && !signal.aborted) e = new Error('the connection went quiet');
    else if (e instanceof TypeError) e = new Error(`could not reach ${service()}`);
    throw Object.assign(e, { progressed: have.size > start });
  } finally { clearTimeout(timer); }
}

async function saveInto(dir, f, signal, report) {
  for (const part of f.parts) dir = await dir.getDirectoryHandle(part, { create: true });
  if (f.size) {
    try { if ((await (await dir.getFileHandle(f.save)).getFile()).size === f.size) return; } catch {} // already saved
  }
  const bytes = await fetchBytes(f, signal, report);
  const out = await (await dir.getFileHandle(f.save, { create: true })).createWritable();
  await out.write(bytes); await out.close();
}

function giveToBrowser(blob, name) {
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
}

const setBusy = (busy) => {
  $('dl').querySelectorAll('#dlBatches button, #dlDir, #dlFrom, #dlClose').forEach((b) => { b.disabled = busy; });
  $('dlStop').hidden = !busy;
};
const short = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`);
const AT_ONCE = 3; // Google often limits each connection, so a few together are faster

// Runs one job per photo, three at a time, with retries, live progress and a Stop button.
async function each(files, verb, job) {
  if (!isOneDrive(root) && tokenLeft() < 20 * 60000) await signIn().catch(() => {}); // start long downloads with a fresh hour
  stop = new AbortController();
  const { signal } = stop, failed = [], sum = files.reduce((n, f) => n + f.size, 0) || 1, marks = [];
  const got = new Map(), notes = new Map(); // bytes so far, and any reconnecting message, per photo
  let done = 0, moved = 0, blocked = false, expired = false;
  const ended = () => signal.aborted || blocked || expired;
  const draw = () => {
    marks.push([Date.now(), moved]);
    while (marks.length > 2 && marks[0][0] < Date.now() - 20000) marks.shift(); // speed over the last 20 seconds
    const speed = (moved - marks[0][1]) / Math.max(1, (Date.now() - marks[0][0]) / 1000);
    const at = Math.min(sum, [...got.values()].reduce((a, b) => a + b, 0)), minutes = Math.ceil((sum - at) / speed / 60);
    const left = speed > 1000 && marks.length > 4 ? `, ${(speed / 1e6).toFixed(speed < 1e6 ? 2 : 1)} MB/s, about ${minutes >= 60 ? `${(minutes / 60).toFixed(1)} hours` : `${minutes} min`} left` : '';
    $('dlBar').value = at / sum;
    $('dlStatus').textContent = `${verb}: ${done} of ${files.length} done, ${short(at)} of ${short(sum)}${left}${notes.size ? `. Reconnecting ${[...notes.values()][0]}` : ''}`;
  };
  $('dlBar').value = 0; $('dlBar').hidden = false;
  setBusy(true); draw();
  const ticker = setInterval(draw, 500), queue = [...files];
  const one = async (f) => {
    const report = (n) => { const old = got.get(f.id) ?? n; if (n > old) moved += n - old; got.set(f.id, n); };
    for (let i = 0; ; i++) {
      try { await job(f, signal, report); done++; got.set(f.id, f.size); return; } catch (e) {
        blocked ||= Boolean(e.blocked); expired ||= Boolean(e.expired);
        if (ended()) return;
        if (e.progressed) i = 0; // it got further, so keep going
        if (i >= 2) { failed.push(`${f.name} (${e.message})`); return; }
        notes.set(f.id, `${f.name}: ${e.message}`);
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
        notes.delete(f.id);
        if (ended()) return;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length && !ended()) await one(queue.shift()); }));
  clearInterval(ticker);
  setBusy(false);
  if (expired) askToRenew();
  const why = expired ? 'Your Google sign-in ran out.' : blocked ? `${service()} is limiting downloads right now.` : signal.aborted ? 'Stopped.' : '';
  if (!why && !failed.length) $('dlBar').value = 1;
  return { done, failed, why, failedText: failed.length ? ` ${failed.length} failed: ${failed.slice(0, 5).join(', ')}` : '' };
}

let ready = new Map(); // photos already fetched for an unfinished ZIP, kept until the page closes
async function downloadZip(files, name) {
  const ids = new Set(files.map((f) => f.id));
  if (files.length > 1) ready = new Map([...ready].filter(([id]) => ids.has(id))); // a single photo leaves an unfinished ZIP alone
  const r = await each(files, files.length > 1 ? 'Step 1 of 2, getting photos' : 'Getting photo', async (f, signal, report) => {
    if (ready.has(f.id)) return;
    const buf = await fetchBytes(f, signal, report);
    ready.set(f.id, { path: ['Selected', ...f.parts, f.save].join('/'), blob: new Blob([buf]) });
  });
  if (r.why) { $('dlStatus').textContent = `${r.why} ${r.done} of ${files.length} are ready. Keep this page open and press the same button to continue.`; return; }
  const got = files.filter((f) => ready.has(f.id));
  if (!got.length) { $('dlStatus').textContent = `Nothing downloaded.${r.failedText}`; return; }
  let size = got.reduce((n, f) => n + ready.get(f.id).blob.size, 0);
  try {
    if (files.length === 1) giveToBrowser(ready.get(got[0].id).blob, got[0].save);
    else { // the ZIP is built here on this computer, without compressing, because raws barely shrink
      setBusy(true);
      for (const [i, f] of got.entries()) {
        if (stop.signal.aborted) { $('dlStatus').textContent = 'Stopped. All photos are ready. Press the same button to make the ZIP.'; return; }
        $('dlStatus').textContent = `Step 2 of 2, making the ZIP: ${i + 1} of ${got.length} photos added`;
        $('dlBar').value = i / got.length;
        const item = ready.get(f.id);
        item.crc ??= crc32(new Uint8Array(await item.blob.arrayBuffer()));
        await new Promise((r) => setTimeout(r)); // let the page redraw
      }
      const zip = makeZip(got.map((f) => ready.get(f.id)));
      size = zip.size;
      giveToBrowser(zip, name);
    }
  } catch (e) { $('dlStatus').textContent = e.message; return; } finally { setBusy(false); }
  $('dlBar').value = 1;
  for (const f of got) ready.delete(f.id);
  store.set(`got:${root}`, [...new Set([...store.get(`got:${root}`, []), ...got.map((f) => f.id)])]);
  if (!$('dlBatches').hidden) showBatches();
  $('dlStatus').textContent = `${files.length === 1 ? 'Photo' : `ZIP with ${got.length} photo${got.length > 1 ? 's' : ''}`} (${short(size)}) sent to your browser's downloads.${r.failedText}`;
  return true;
}

async function downloadToFolder(files) {
  let dir;
  try { dir = await (await showDirectoryPicker({ mode: 'readwrite' })).getDirectoryHandle('Selected', { create: true }); }
  catch (e) { if (e.name !== 'AbortError') $('dlStatus').textContent = 'That folder cannot be used. Choose another one.'; return; }
  const r = await each(files, 'Saving', (f, signal, report) => saveInto(dir, f, signal, report));
  $('dlStatus').textContent = `${r.why} ${r.done} of ${files.length} saved.${r.why ? ' Choose the same folder again to continue.' : ''}${r.failedText}`.trim();
}

const total = (l) => `${l.length} photo${l.length > 1 ? 's' : ''}, ${mb(l.reduce((s, f) => s + f.size, 0))}`;
const chosen = () => all.filter((f) => picks.has(f.id) && ($('dlFrom').value === '' || inFolder(f.path, $('dlFrom').value.slice(1))));
function showBatches() {
  const files = chosen(), batches = makeBatches(files), had = new Set(store.get(`got:${root}`, []));
  const title = (store.get('names', {})[root] || 'Photos') + ($('dlFrom').value === '' ? '' : ` - ${label($('dlFrom').value.slice(1))}`);
  let from = 1;
  $('dlBatches').replaceChildren(...batches.map((list, i) => {
    const d = document.createElement('div'), s = document.createElement('span'), b = document.createElement('button');
    const many = batches.length > 1, range = many ? `Batch ${i + 1} (${from}-${from + list.length - 1}): ` : '';
    from += list.length;
    s.textContent = `${range}${total(list)}${list.every((f) => had.has(f.id)) ? ', downloaded' : ''}`;
    b.className = 'primary';
    b.textContent = files.length === 1 ? 'Download' : 'Download ZIP';
    b.onclick = () => downloadZip(list, `${clean(title.replaceAll('/', ' - '))}${many ? ` - batch ${i + 1}` : ''}.zip`);
    d.append(s, b); return d;
  }));
}

// Downloads the original of the photo on screen, picked or not.
async function downloadCurrent() {
  const f = view[at];
  if (!f || (wanted && f.id !== wanted) || $('dl').open) return;
  $('dlTitle').textContent = 'Download this photo'; $('dlInfo').textContent = `${f.name}${f.size ? `, ${short(f.size)}` : ''}`;
  $('dlBatches').hidden = $('dlFromRow').hidden = $('dlDir').hidden = true;
  $('dlStatus').textContent = ''; $('dl').showModal();
  if (await downloadZip([f])) setTimeout(() => { if ($('dlBatches').hidden) $('dl').close(); }, 1500);
}

$('download').onclick = () => {
  $('dlTitle').textContent = 'Download picked raws'; $('dlBatches').hidden = false;
  const files = all.filter((f) => picks.has(f.id));
  $('dlInfo').textContent = !files.length ? 'Nothing picked yet. Press C on the photos you want.' : `${total(files)} picked. ZIPs keep your subfolders and file names.`;
  const option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text });
  $('dlFrom').replaceChildren(option('', 'All folders'), ...folderTree().filter((n) => n.picked).map((n) => option(`/${n.path}`, `${'\u00a0\u00a0\u00a0'.repeat(n.depth)}${n.name} (${n.picked})`)));
  $('dlFromRow').hidden = !files.length;
  $('dlDir').hidden = !files.length || !window.showDirectoryPicker;
  $('dlStatus').textContent = ''; $('dlBar').hidden = true;
  showBatches(); $('dl').showModal();
};
$('dlFrom').onchange = showBatches;
$('dlDir').onclick = () => downloadToFolder(chosen());
$('dlStop').onclick = () => stop?.abort();
$('dlClose').onclick = () => $('dl').close();
$('dl').addEventListener('cancel', (e) => { if ($('dlClose').disabled) e.preventDefault(); });

// ---- Sharing picks: a small file that lists the picked photos, for teammates who can open the same folder.
$('exportPicks').onclick = () => {
  const files = all.filter((f) => picks.has(f.id));
  if (!files.length) { $('status').textContent = 'Nothing to export yet. Press C on the photos you want.'; return; }
  const name = store.get('names', {})[root] || 'Photos', recent = store.get('recent', []).find((r) => r.id === root);
  const data = { app: 'raw-viewer', version: 1, folder: { id: root, rk: recent?.rk || '', name }, picks: files.map((f) => ({ id: f.id, file: f.path ? `${f.path}/${f.name}` : f.name, turn: turns[f.id] })) };
  giveToBrowser(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `${clean(name)} - ${files.length} picks.json`);
  $('status').textContent = `Exported ${files.length} picks. Send the file to a teammate.`;
};
const idOk = (s) => typeof s === 'string' && /^[\w-]{10,200}$/.test(s);
const folderOk = (s) => idOk(s) || (typeof s === 'string' && FOLDER_ID.test(s));
async function readPicks(file) {
  const bad = new Error('This is not a picks file from RAW Viewer.');
  if (file.size > 20e6) throw bad;
  let d;
  try { d = JSON.parse(await file.text()); } catch { throw bad; }
  if (d?.app !== 'raw-viewer' || !folderOk(d.folder?.id) || !Array.isArray(d.picks)) throw bad;
  const list = d.picks.filter((p) => idOk(p?.id));
  if (!list.length) throw new Error('This file has no picks in it.');
  return { id: d.folder.id, rk: /^[\w-]{1,100}$/.test(d.folder.rk) ? d.folder.rk : '', name: String(d.folder.name || 'Photos').slice(0, 200), list };
}
let incoming = null;
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    incoming = await readPicks(file);
    const mine = store.get(`picks:${incoming.id}`, []), fresh = incoming.list.filter((p) => !mine.includes(p.id)).length;
    $('importInfo').textContent = `${incoming.list.length} picks for "${incoming.name}".` + (mine.length ? ` You have ${mine.length} picks there, and ${fresh} of these are new.` : '');
    $('importReplace').hidden = !mine.length;
    $('importAdd').textContent = mine.length ? 'Add to my picks' : 'Import and open the folder';
    $('importError').textContent = '';
    $('importBox').showModal();
  } catch (err) { ($('app').hidden ? $('startError') : $('status')).textContent = err.message; }
};
async function applyPicks(replace) {
  const { id, rk, name, list } = incoming;
  if (needsSignIn({ id })) { try { await signIn(); } catch (e) { $('importError').textContent = e.message; return; } }
  const ids = [...new Set([...(replace ? [] : store.get(`picks:${id}`, [])), ...list.map((p) => p.id)])], rotated = store.get(`turns:${id}`, {});
  for (const p of list) if ([90, 180, 270].includes(p.turn)) rotated[p.id] ??= p.turn;
  if (!store.set(`picks:${id}`, ids)) { $('importError').textContent = 'This browser could not save the picks.'; return; }
  store.set(`turns:${id}`, rotated); store.set('names', { [id]: name, ...store.get('names', {}) });
  $('importBox').close();
  go({ id, rk });
}
$('importAdd').onclick = () => applyPicks(false);
$('importReplace').onclick = () => applyPicks(true);
$('importCancel').onclick = () => $('importBox').close();
document.querySelectorAll('.importPicks').forEach((b) => { b.onclick = () => { b.blur(); $('importFile').click(); }; });

$('open').onsubmit = (e) => {
  e.preventDefault();
  const link = parseLink($('link').value);
  $('startError').textContent = !link ? 'That is not a Google Drive or OneDrive folder link.' : link.error || '';
  if (!link || link.error) return;
  if (needsSignIn(link)) signIn().then(() => { showAccount(); go(link); }, (err) => { if (err.blocked) signInOnThisTab(hashOf(link)); else $('startError').textContent = err.message; });
  else go(link);
};

// The open folder is kept in the address bar, so refresh, bookmarks and Back all work.
function go(link) { if (location.hash === hashOf(link)) route(); else location.hash = hashOf(link); }
function route() {
  const q = new URLSearchParams(location.hash.slice(1)), id = q.get('folder') || '';
  const link = /^[\w-]{10,}$/.test(id) || FOLDER_ID.test(id) ? { id, rk: q.get('resourcekey') || '' } : null;
  $('startError').textContent = '';
  if (link && !needsSignIn(link)) return openFolder(link);
  run++; $('app').hidden = true; $('start').hidden = false; showAccount(); showRecent();
  if (link && needsSignIn(link)) $('accountText').textContent = 'Sign in to carry on where you left off.';
}
addEventListener('hashchange', route);
$('signIn').onclick = () => signIn().then(route, (e) => { if (e.blocked) signInOnThisTab(); else $('startError').textContent = e.message; });
$('signOut').onclick = () => {
  if (token) window.google?.accounts?.oauth2.revoke(token.value, () => {});
  forgetToken(); ahead.clear(); thumbs.clear(); sources.clear(); window.caches?.delete('lists'); window.caches?.delete('previews'); window.caches?.delete('thumbs'); location.hash = ''; route();
};
$('renew').onclick = () => signIn().then(() => {
  $('expired').close();
  if (!all.length || scanNote || scanning) route(); else show();
}, (e) => { if (e.blocked) signInOnThisTab(); else $('expiredError').textContent = e.message; });
$('expired').addEventListener('cancel', (e) => e.preventDefault());
fetch('/config.json').then((r) => r.json()).then((c) => {
  config = c; if (c.base) drive.base = c.base;
  const problem = comeBack();
  route(); seen.trim(); seenSmall.trim(); $('startError').textContent = problem;
  return setUpSignIn().catch((e) => { if (!e.blocked) throw e; });
}).catch((e) => { $('startError').textContent = e.message; });
