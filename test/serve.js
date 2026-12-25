// Serves public/ on this computer the way Cloudflare Pages does: npm start
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
export function serve({ port = Number(process.env.PORT) || 3000, config, connect = '' } = {}) {
  const headers = fs.readFileSync(path.join(DIR, '_headers'), 'utf8').split('\n').slice(1).filter((l) => l.trim()).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
  http.createServer((req, res) => {
    for (const [k, v] of headers) res.setHeader(k, v.replace("connect-src 'self'", `connect-src 'self' ${connect}`));
    let p = new URL(req.url, 'http://x').pathname;
    if (p === '/config.json' && config) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(config)); }
    if (p === '/') p = '/index.html'; else if (!path.extname(p)) p += '.html';
    const file = path.join(DIR, p);
    if (!file.startsWith(DIR + path.sep) || !fs.existsSync(file) || p === '/_headers') { res.writeHead(404); return res.end('Not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(p)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  }).listen(port, () => console.log(`RAW Viewer on http://localhost:${port}`));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) serve();
