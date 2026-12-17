// Try the whole app on your PC with NO Neon account: npm run dev:local  ->  http://localhost:8788
// Uses an in-memory Postgres (PGlite), so data disappears when you stop it. Not for production.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { handle } from '../functions/_lib/app.js';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const pg = new PGlite();
for (const s of readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').split(/^--;;\s*$/m).map((x) => x.replace(/^--.*$/gm, '').trim()).filter(Boolean)) await pg.query(s);
const env = { __db: { query: async (t, p = []) => (await pg.query(t, p)).rows }, ADMIN_SECRET: 'admin', ASP_WEBHOOK_SECRET: 'hook' };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const port = Number(process.env.PORT) || 8788;

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname.startsWith('/api/')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = await handle(new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), env);
      const headers = {}; r.headers.forEach((v, k) => { headers[k] = v; });
      const sc = r.headers.getSetCookie?.(); if (sc?.length) headers['set-cookie'] = sc;
      res.writeHead(r.status, headers); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let file = normalize(join(root, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(root) || !existsSync(file)) file = join(root, 'index.html');
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }); res.end(readFileSync(file));
  } catch (e) { console.error(e); res.writeHead(500); res.end('error'); }
}).listen(port, () => console.log(`Local e-invoicing on http://localhost:${port}  (admin secret: admin)`));
