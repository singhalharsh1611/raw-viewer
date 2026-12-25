import { crc32, makeZip, makeBatches } from './zip.js';
const $ = (id) => document.getElementById(id);
const PHOTO = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|dng|raf|rw2|orf|pef|jpe?g|png|heic|tiff?)$/i;
const ITEM = 116, SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
let config = { ready: true, browserKey: '', base: '' };
let root = '', run = 0, all = [], paths = [], view = [], folder = null, at = 0;
let wanted = null, scanning = false; // photo to return to after a reload
let picks = new Set(), auto = true, bright = 1, stop = null;

const src = (kind, f) => `/api/${kind}?id=${f.id}${f.rk ? `&rk=${f.rk}` : ''}${kind === 'view' && !auto ? '&auto=0' : ''}`;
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
    info.textContent = [`${store.get(`picks:${r.id}`, []).length} picked${r.total ? ` of ${r.total}` : ''}`, r.time && new Date(r.time).toLocaleString()].filter(Boolean).join(', ');
    open.type = del.type = 'button';
    const title = document.createElement('span');
    title.textContent = names[r.id] || (needsSignIn() ? 'Sign in to see the folder name' : 'Loading folder name...');
    if (!names[r.id] && !needsSignIn()) { // sorted before names were stored, so look it up once
      const lookup = asked.has(r.id) ? Promise.reject() : getJson(`/api/info?id=${r.id}&rk=${r.rk || ''}`);
      asked.add(r.id);
      lookup.then((d) => { store.set('names', { ...store.get('names', {}), [r.id]: d.name }); title.textContent = d.name; })
        .catch(() => { title.textContent = `Unnamed folder (${r.id.slice(0, 8)})`; });
    }
    open.append(title, info);
    open.onclick = () => (needsSignIn() ? signIn().then(() => go(r), (e) => { $('startError').textContent = e.message; }) : go(r));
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
  const m = text.match(/\/folders\/([\w-]{10,})/) || text.match(/[?&]id=([\w-]{10,})/) || text.match(/^([\w-]{10,})$/);
  return m && { id: m[1], rk: (text.match(/resourcekey=([\w-]+)/i) || [])[1] || '' };
}

// ---- Google sign-in. The token stays in this tab only and lasts about an hour.
let token = null, tokenClient = null, signedIn = null;
try { token = JSON.parse(sessionStorage.getItem('token')); } catch {}
const tokenLeft = () => (token ? token.until - Date.now() : 0);
const authHeaders = () => (config.clientId && token ? { Authorization: `Bearer ${token.value}` } : {});
const needsSignIn = () => Boolean(config.clientId) && tokenLeft() < 5000;

async function setUpSignIn() {
  if (!window.google?.accounts) {
    await new Promise((ok, bad) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.onload = ok;
      s.onerror = () => bad(new Error('Google sign-in could not load. Check your connection or ad blocker.'));
      document.head.append(s);
    });
  }
  const finish = (error) => { const p = signedIn; signedIn = null; error ? p?.reject(new Error(error)) : p?.resolve(); };
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: config.clientId, scope: SCOPE,
    callback: (r) => {
      if (r.error) return finish('Google did not complete the sign-in.');
      if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return finish('Tick the box that lets the app see your Drive files, then try again.');
      token = { value: r.access_token, until: Date.now() + r.expires_in * 1000 };
      try { sessionStorage.setItem('token', JSON.stringify(token)); } catch {}
      finish();
    },
    error_callback: (e) => finish(e.type === 'popup_failed_to_open' ? 'Allow pop-ups for this site, then try again.' : 'The Google sign-in window was closed.'),
  });
}
function signIn() { // must be started by a click, because it opens a pop-up
  if (!tokenClient) return Promise.reject(new Error('Google sign-in is still loading. Try again in a moment.'));
  signedIn?.reject(new Error('Restarted'));
  return new Promise((resolve, reject) => { signedIn = { resolve, reject }; tokenClient.requestAccessToken({ prompt: '' }); });
}
function forgetToken() { token = null; try { sessionStorage.removeItem('token'); } catch {} }
function askToRenew() {
  if (!config.clientId || $('expired').open) return;
  forgetToken(); $('expiredError').textContent = ''; $('expired').showModal();
}
function showAccount() {
  $('account').hidden = !config.clientId; $('shareHint').hidden = Boolean(config.clientId);
  $('signIn').hidden = !needsSignIn(); $('signOut').hidden = needsSignIn();
  $('accountText').textContent = needsSignIn() ? 'The app can only view your Drive files, never change them.' : 'Signed in';
}

async function getJson(url) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await fetch(url, { headers: authHeaders() }); } catch (e) { if (i > 3) throw new Error('No connection to the server'); }
    if (res?.ok) return res.json();
    if (res?.status === 401) { askToRenew(); throw new Error('Sign in with Google first.'); }
    if (res && res.status !== 503 && res.status !== 429 || i > 3) throw new Error((await res?.json().catch(() => null))?.error || 'Server error');
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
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
  wanted = last.photo || null; folder = last.folder ?? null; auto = last.auto !== false; bright = 1; scanNote = ''; scanning = true;
  store.set('hidden', store.get('hidden', []).filter((x) => x !== root));
  $('start').hidden = true; $('app').hidden = false; $('onlyPicked').checked = false;
  refresh();
  const cached = await listCache.get(root);
  if (mine !== run) return;
  if (cached?.length) { setPhotos(cached); settle(); }
  getJson(`/api/info?id=${link.id}&rk=${link.rk || ''}`).then((d) => {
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
          const d = await getJson(`/api/list?id=${dir.id}&rk=${dir.rk || ''}&page=${encodeURIComponent(page)}`);
          if (mine !== run) return;
          page = d.next || '';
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
  else remember({ rk: link.rk || '', total: all.length });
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
  $('folders').classList.remove('open');
  document.activeElement?.blur();
  refresh(null);
}

function counts() {
  $('status').textContent = `${all.length} photos, ${picks.size} picked${scanNote}`;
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
  const everything = { path: null, name: 'All photos', depth: 0, total: all.length, picked: all.filter((f) => picks.has(f.id)).length };
  $('tree').replaceChildren(...(find ? [] : [row(everything)]), ...visible.map(row));
  if (find && !visible.length) $('tree').append(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No folder with that name.' }));
}

// Fetches a preview as the signed-in person and returns a local image address.
async function fetchImage(url, signal) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { headers: authHeaders(), signal }).catch(() => null);
    if (signal.aborted) throw new Error('skipped');
    if (res?.ok) return URL.createObjectURL(await res.blob());
    if (res?.status === 401) { askToRenew(); throw new Error('signed out'); }
    if ((res && res.status !== 503) || i >= 2) throw new Error('failed');
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
}

const ahead = new Map(); // preloaded images, so moving to the next photo is instant
function load(f) {
  const url = src('view', f);
  if (!ahead.has(url)) {
    const stopper = new AbortController(), p = fetchImage(url, stopper.signal);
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
const thumbs = new Map();
function loadThumb(f) {
  if (!thumbs.has(f.id)) {
    const stopper = new AbortController(), p = fetchImage(src('thumb', f), stopper.signal);
    p.stopper = stopper; p.then(() => { p.done = true; }, () => { if (thumbs.get(f.id) === p) thumbs.delete(f.id); });
    thumbs.set(f.id, p);
  }
  return thumbs.get(f.id);
}
function dropThumb(id) {
  const p = thumbs.get(id);
  if (p && !p.done) { thumbs.delete(id); p.stopper.abort(); }
}

async function show() {
  let f = view[at];
  if (wanted && f?.id !== wanted) f = null; // still looking for the photo to return to
  marks(); strip(true);
  $('photo').hidden = true;
  if (!f) { $('caption').textContent = ''; $('message').textContent = scanning ? 'Reading the folder...' : 'No photos here.'; return; }
  if (!wanted) remember({ photo: f.id, folder, auto });
  $('caption').textContent = `${at + 1} / ${view.length}  ${f.path ? f.path + '/' : ''}${f.name}${f.size ? '  ' + mb(f.size) : ''}`;
  $('message').textContent = 'Loading...';
  const key = src('view', f), next = [1, 2, 3, 4, -1].map((d) => view[at + d]).filter(Boolean);
  dropSkipped(new Set([f, ...next].map((x) => src('view', x))));
  const current = () => view[at] === f && src('view', f) === key;
  try {
    const image = await load(f);
    if (!current()) return;
    $('photo').src = image; $('photo').alt = f.name; $('photo').hidden = false; $('message').textContent = '';
    for (const x of next) load(x).catch(() => {});
  } catch {
    const { pausedUntil } = await getJson('/api/config').catch(() => ({}));
    if (!current()) return;
    $('message').textContent = pausedUntil
      ? `Google is temporarily limiting photo downloads. Your picks are saved. Try again after ${new Date(pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
      : 'This photo could not be previewed. You can still pick it.';
  }
}

function marks() {
  const on = Boolean(view[at] && picks.has(view[at].id));
  $('badge').hidden = !on;
  $('pickBtn').textContent = on ? 'Unpick (C)' : 'Pick (C)';
  const turn = view[at] ? turns[view[at].id] || 0 : 0;
  $('photo').className = turn % 180 ? 'sideways' : '';
  $('photo').style.setProperty('--turn', `${turn}deg`);
  $('photo').style.filter = bright === 1 ? '' : `brightness(${bright})`;
  $('autoBtn').textContent = `Auto exposure: ${auto ? 'on' : 'off'}`;
}

function strip(center) {
  const box = $('strip');
  $('stripInner').style.width = `${view.length * ITEM}px`;
  if (center) box.scrollLeft = at * ITEM - box.clientWidth / 2 + ITEM / 2;
  const from = Math.max(0, Math.floor(box.scrollLeft / ITEM) - 1), to = Math.min(view.length, from + Math.ceil(box.clientWidth / ITEM) + 3);
  const old = new Map([...$('stripInner').children].map((b) => [b.dataset.id, b]));
  const keep = [];
  for (let i = from; i < to; i++) {
    const f = view[i];
    let b = old.get(f.id);
    if (!b) {
      b = document.createElement('button');
      b.dataset.id = f.id; b.title = f.name; b.tabIndex = -1;
      const img = new Image(); img.alt = f.name;
      // Wait briefly so fast scrolling does not request every thumbnail on the way.
      setTimeout(() => { if (b.isConnected) loadThumb(f).then((u) => { img.src = u; }, () => {}); }, 150);
      b.append(img);
    }
    b.onclick = () => { wanted = null; at = i; b.blur(); show(); };
    b.style.left = `${i * ITEM}px`;
    const turn = turns[f.id] || 0;
    b.firstChild.style.transform = turn ? `rotate(${turn}deg) scale(${turn % 180 ? 0.68 : 1})` : '';
    b.className = `${picks.has(f.id) ? 'picked' : ''} ${i === at ? 'on' : ''}`;
    keep.push(b);
  }
  for (const b of old.values()) if (!keep.includes(b)) { b.remove(); dropThumb(b.dataset.id); }
  for (const b of keep) if (!b.isConnected) $('stripInner').append(b);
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
  left: () => turn(-90), right: () => turn(90),
  brighter() { bright = Math.min(3, +(bright + 0.15).toFixed(2)); marks(); },
  darker() { bright = Math.max(0.4, +(bright - 0.15).toFixed(2)); marks(); },
  auto() { auto = !auto; bright = 1; show(); },
  full() { document.fullscreenElement ? document.exitFullscreen() : $('app').requestFullscreen?.(); },
};
// Turns the photo on screen only. The raw file is never changed.
function turn(by) {
  const f = view[at];
  if (!f || (wanted && f.id !== wanted)) return;
  const deg = ((turns[f.id] || 0) + by + 360) % 360;
  if (deg) turns[f.id] = deg; else delete turns[f.id];
  store.set(`turns:${root}`, turns);
  marks(); strip(false);
}
const KEYS = { '[': 'left', ']': 'right', ArrowLeft: 'prev', ArrowRight: 'next', ' ': 'next', c: 'pick', a: 'auto', f: 'full', '+': 'brighter', '=': 'brighter', '-': 'darker', Home: 'first', End: 'last' };
addEventListener('keydown', (e) => {
  if (e.target.matches?.('input[type=text], input[type=search], select')) return;
  if ($('app').hidden || $('dl').open || $('expired').open || e.ctrlKey || e.metaKey || e.altKey) return;
  const name = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!name || (e.repeat && ['pick', 'auto', 'full'].includes(name))) return;
  e.preventDefault(); actions[name]();
});
document.querySelectorAll('[data-do]').forEach((b) => { b.onclick = () => { actions[b.dataset.do](); b.blur(); }; });
$('strip').addEventListener('scroll', () => strip(false), { passive: true });
addEventListener('resize', () => strip(true));
$('onlyPicked').onchange = (e) => { e.target.blur(); refresh(); };
$('findFolder').oninput = counts;
$('foldersBtn').onclick = () => $('folders').classList.toggle('open');
$('home').onclick = () => { location.hash = ''; };

// ---- Download: originals go straight from Google to the computer when a browser key is set.
async function fetchRaw(f, signal) {
  if (config.clientId) { // straight from Google to this computer, as the signed-in person
    const headers = { ...authHeaders(), ...(f.rk ? { 'X-Goog-Drive-Resource-Keys': `${f.id}/${f.rk}` } : {}) };
    const r = await fetch(`${config.base}/files/${f.id}?alt=media&supportsAllDrives=true`, { signal, headers });
    if (r.ok) return r;
    throw Object.assign(new Error('Google refused the download'), { expired: r.status === 401, blocked: r.status === 403 || r.status === 429 });
  }
  if (config.browserKey) {
    const headers = f.rk ? { 'X-Goog-Drive-Resource-Keys': `${f.id}/${f.rk}` } : {};
    const r = await fetch(`${config.base}/files/${f.id}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(config.browserKey)}`, { signal, headers });
    if (r.ok) return r;
    throw Object.assign(new Error('Google refused the download'), { blocked: r.status === 403 || r.status === 429 });
  }
  const r = await fetch(src('raw', f), { signal });
  if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => null))?.error || 'Download failed'), { blocked: r.status === 429 });
  return r;
}

async function saveInto(dir, f, signal) {
  for (const part of f.parts) dir = await dir.getDirectoryHandle(part, { create: true });
  if (f.size) {
    try { if ((await (await dir.getFileHandle(f.save)).getFile()).size === f.size) return; } catch {} // already saved
  }
  const res = await fetchRaw(f, signal);
  const out = await (await dir.getFileHandle(f.save, { create: true })).createWritable();
  await res.body.pipeTo(out, { signal });
}

function giveToBrowser(blob, name) {
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
}

// Runs one job per photo with retries, a progress bar and a Stop button.
async function each(files, verb, job) {
  if (config.clientId && tokenLeft() < 20 * 60000) await signIn().catch(() => {}); // start long downloads with a fresh hour
  stop = new AbortController();
  const failed = [], controls = $('dl').querySelectorAll('#dlBatches button, #dlDir, #dlFrom, #dlClose');
  let done = 0, blocked = false, expired = false;
  $('dlBar').value = 0; $('dlBar').hidden = $('dlStop').hidden = false;
  controls.forEach((b) => { b.disabled = true; });
  for (const f of files) {
    $('dlStatus').textContent = `${verb} ${done + failed.length + 1} of ${files.length}: ${f.name}`;
    for (let i = 0; i < 3; i++) {
      try { await job(f, stop.signal); done++; break; } catch (e) {
        blocked = Boolean(e.blocked); expired = Boolean(e.expired);
        if (stop.signal.aborted || blocked || expired) break;
        if (i === 2) failed.push(`${f.name} (${e.message})`); else await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      }
    }
    if (stop.signal.aborted || blocked || expired) break;
    $('dlBar').value = (done + failed.length) / files.length;
  }
  $('dlStop').hidden = true;
  controls.forEach((b) => { b.disabled = false; });
  if (expired) askToRenew();
  const why = expired ? 'Your Google sign-in ran out.' : blocked ? 'Google is limiting downloads right now.' : stop.signal.aborted ? 'Stopped.' : '';
  return { done, failed, why, failedText: failed.length ? ` ${failed.length} failed: ${failed.slice(0, 5).join(', ')}` : '' };
}

let ready = new Map(); // photos already fetched for an unfinished ZIP, kept until the page closes
async function downloadZip(files, name) {
  const ids = new Set(files.map((f) => f.id));
  ready = new Map([...ready].filter(([id]) => ids.has(id)));
  const r = await each(files, 'Getting', async (f, signal) => {
    if (ready.has(f.id)) return;
    const buf = await (await fetchRaw(f, signal)).arrayBuffer();
    if (f.size && buf.byteLength !== f.size) throw new Error('incomplete download');
    ready.set(f.id, { path: ['Selected', ...f.parts, f.save].join('/'), crc: crc32(new Uint8Array(buf)), blob: new Blob([buf]) });
  });
  if (r.why) { $('dlStatus').textContent = `${r.why} ${r.done} of ${files.length} are ready. Keep this page open and press the same button to continue.`; return; }
  const got = files.filter((f) => ready.has(f.id));
  if (!got.length) { $('dlStatus').textContent = `Nothing downloaded.${r.failedText}`; return; }
  try {
    if (files.length === 1) giveToBrowser(ready.get(got[0].id).blob, got[0].save);
    else giveToBrowser(makeZip(got.map((f) => ready.get(f.id))), name);
  } catch (e) { $('dlStatus').textContent = e.message; return; }
  ready = new Map();
  store.set(`got:${root}`, [...new Set([...store.get(`got:${root}`, []), ...got.map((f) => f.id)])]);
  showBatches();
  $('dlStatus').textContent = `${got.length} photo${got.length > 1 ? 's' : ''} sent to your browser's downloads.${r.failedText}`;
}

async function downloadToFolder(files) {
  let dir;
  try { dir = await (await showDirectoryPicker({ mode: 'readwrite' })).getDirectoryHandle('Selected', { create: true }); }
  catch (e) { if (e.name !== 'AbortError') $('dlStatus').textContent = 'That folder cannot be used. Choose another one.'; return; }
  const r = await each(files, 'Saving', (f, signal) => saveInto(dir, f, signal));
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

$('download').onclick = () => {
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

$('open').onsubmit = (e) => {
  e.preventDefault();
  const link = parseLink($('link').value);
  $('startError').textContent = !link ? 'That is not a Google Drive folder link.' : !config.ready ? 'The server has no Google API key yet.' : '';
  if (!link || !config.ready) return;
  if (needsSignIn()) signIn().then(() => { showAccount(); go(link); }, (err) => { $('startError').textContent = err.message; });
  else go(link);
};

// The open folder is kept in the address bar, so refresh, bookmarks and Back all work.
function go(link) { if (location.hash === hashOf(link)) route(); else location.hash = hashOf(link); }
function route() {
  const q = new URLSearchParams(location.hash.slice(1)), id = q.get('folder') || '';
  const link = /^[\w-]{10,}$/.test(id) ? { id, rk: q.get('resourcekey') || '' } : null;
  $('startError').textContent = '';
  if (link && config.ready && !needsSignIn()) return openFolder(link);
  run++; $('app').hidden = true; $('start').hidden = false; showAccount(); showRecent();
  if (link && needsSignIn()) $('accountText').textContent = 'Sign in to carry on where you left off.';
}
addEventListener('hashchange', route);
$('signIn').onclick = () => signIn().then(route, (e) => { $('startError').textContent = e.message; });
$('signOut').onclick = () => {
  if (token) window.google?.accounts?.oauth2.revoke(token.value, () => {});
  forgetToken(); ahead.clear(); thumbs.clear(); window.caches?.delete('lists'); location.hash = ''; route();
};
$('renew').onclick = () => signIn().then(() => {
  $('expired').close();
  if (!all.length || scanNote || scanning) route(); else show();
}, (e) => { $('expiredError').textContent = e.message; });
$('expired').addEventListener('cancel', (e) => e.preventDefault());
getJson('/api/config').then((c) => {
  config = c; route();
  if (c.clientId) return setUpSignIn();
}).catch((e) => { $('startError').textContent = e.message; });
