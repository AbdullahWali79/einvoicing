import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { handle } from '../functions/_lib/app.js';

export async function makeEnv() {
  const pg = new PGlite();
  const stmts = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').split(/^--;;\s*$/m).map((s) => s.replace(/^--.*$/gm, '').trim()).filter(Boolean);
  for (const s of stmts) await pg.query(s);
  const db = { query: async (t, p = []) => (await pg.query(t, p)).rows };
  return { __db: db, __fast: true, ADMIN_SECRET: 'admin-secret-for-tests', ASP_WEBHOOK_SECRET: 'hook-secret' };
}

export function client(env) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await handle(new Request('https://app.test/api' + path, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }), env);
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  return { call, get: (p, h) => call('GET', p, null, h), post: (p, b, h) => call('POST', p, b, h), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p), setCookie: (c) => { cookie = c; } };
}
