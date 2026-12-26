// Serves public/ on this computer with the headers from vercel.json: npm start
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POST } from '../api/onedrive.js';
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
export function serve({ port = Number(process.env.PORT) || 3000, config, connect = '' } = {}) {
  const headers = JSON.parse(fs.readFileSync(path.join(DIR, '../vercel.json'), 'utf8')).headers[0].headers.map((h) => [h.key, h.value]);
  http.createServer((req, res) => {
    for (const [k, v] of headers) res.setHeader(k, v.replace("connect-src 'self'", `connect-src 'self' ${connect}`));
    let p = new URL(req.url, 'http://x').pathname;
    if (p === '/config.json' && config) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(config)); }
    if (p === '/api/onedrive') { // on the live site Vercel runs this file
      let body = '';
      req.on('data', (d) => { if ((body += d).length > 5000) req.destroy(); });
      return req.on('end', async () => {
        const r = req.method === 'POST' ? await POST(new Request('http://x', { method: 'POST', body })) : new Response(null, { status: 405 });
        res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(await r.text());
      });
    }
    if (p === '/') p = '/index.html'; else if (!path.extname(p)) p += '.html';
    const file = path.join(DIR, p);
    if (!file.startsWith(DIR + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(p)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  }).listen(port, () => console.log(`RAW Viewer on http://localhost:${port}`));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) serve();
