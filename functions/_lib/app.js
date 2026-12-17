import { HttpError, json, makeDb, authenticate, ROLE_RANK, pgError } from './core.js';
import { masterRoutes } from './routes_master.js';
import { invoiceRoutes } from './routes_invoices.js';
import { reportRoutes } from './routes_reports.js';

const routes = [];
const add = (method) => (path, role, handler) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, role, handler });
};
const R = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE') };
masterRoutes(R); invoiceRoutes(R); reportRoutes(R);

const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' };

export async function handle(req, env) {
  try {
    const res = await dispatch(req, env);
    for (const [k, v] of Object.entries(SECURITY)) res.headers.set(k, v);
    return res;
  } catch (e) {
    const err = e instanceof HttpError ? e : pgError(e) || null;
    if (err) return json({ error: err.message, ...err.extra }, err.status, SECURITY);
    console.error('Unhandled error', e);
    return json({ error: 'Something went wrong on the server.' }, 500, SECURITY);
  }
}

async function dispatch(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  if (path === '/health') return json({ ok: true, time: new Date().toISOString() });
  let route, params = {};
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = path.match(r.re);
    if (m) { route = r; r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); break; }
  }
  if (!route) throw new HttpError(404, 'Not found');
  // CSRF: browsers send Origin on cross-site writes; refuse when it is not this site
  if (req.method !== 'GET') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-site request refused');
  }
  let body = {};
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const text = await req.text();
    if (text.length > 2_000_000) throw new HttpError(413, 'Request is too large');
    if (text) { try { body = JSON.parse(text); } catch { throw new HttpError(400, 'Body must be valid JSON'); } }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object');
  }
  const db = makeDb(env);
  const ctx = { req, env, db, url, params, body, user: null, company_id: null, role: null };
  if (route.role) {
    const u = await authenticate(db, req);
    if (!u) throw new HttpError(401, 'Please log in');
    if (ROLE_RANK[u.role] < ROLE_RANK[route.role]) throw new HttpError(403, 'Your role does not allow this action');
    Object.assign(ctx, { user: u, company_id: u.company_id, role: u.role });
  }
  return route.handler(ctx);
}
