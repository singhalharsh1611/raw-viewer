// Puts a fingerprint of each file in its address, so a browser never mixes a new page with an old style or script.
// Run "npm run stamp" after changing public/style.css or public/*.js. "npm test" fails if it was forgotten.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const dir = new URL('../public/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8').replaceAll('\r', '');
const mark = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);
const LINK = /(["'])(\.?\/)([\w-]+\.(?:js|css))(?:\?v=\w+)?\1/g;
// Returns the files whose links need updating. Imported files come first, because their links are part of app.js.
export function stamp(write) {
  const stale = [], text = {};
  const fix = (f) => text[f] ??= read(f).replace(LINK, (all, q, at, name) => (fs.existsSync(new URL(name, dir)) ? `${q}${at}${name}?v=${mark(fix(name))}${q}` : all));
  for (const f of ['index.html', 'privacy.html']) fix(f);
  for (const f of Object.keys(text)) if (text[f] !== read(f)) { stale.push(f); if (write) fs.writeFileSync(new URL(f, dir), text[f]); }
  return stale;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('updated:', stamp(true).join(', ') || 'nothing');
