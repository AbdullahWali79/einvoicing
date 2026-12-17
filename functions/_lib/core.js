import { neon } from '@neondatabase/serverless';

// ---------- database ----------
export function makeDb(env) {
  if (env.__db) return env.__db; // tests inject an in-memory Postgres
  if (!env.DATABASE_URL) throw new HttpError(500, 'DATABASE_URL is not configured');
  const sql = neon(env.DATABASE_URL);
  return { query: (text, params = []) => sql.query(text, params) };
}

// ---------- http ----------
export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
export const reqStr = (v, label, max = 200) => { const s = str(v, max); if (!s) throw new HttpError(400, `${label} is required`); return s; };
export const numOr = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
export const reqDate = (v, label) => { if (!isDate(v)) throw new HttpError(400, `${label} must be a date (YYYY-MM-DD)`); return v; };
export const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const reqUuid = (v, label = 'id') => { if (!uuidRe.test(String(v))) throw new HttpError(400, `${label} is invalid`); return String(v); };

// ---------- crypto ----------
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 100000; // Cloudflare Workers allows at most 100000 for PBKDF2
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(bits)}`;
}
export async function verifyPassword(password, stored) {
  const [scheme, it, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: Number(it) }, key, 256);
  return timingSafeEqual(b64(bits), hash);
}
export function timingSafeEqual(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export async function sha256(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- auth / sessions ----------
const SESSION_DAYS = 14;
export const ROLE_RANK = { viewer: 1, accountant: 2, admin: 3 };

export function cookieHeader(req, token, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
export const readCookie = (req, name) => (req.headers.get('cookie') || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];

export async function createSession(db, userId, companyId) {
  const token = randomToken();
  await db.query(`INSERT INTO sessions (token_hash, user_id, company_id, expires_at) VALUES ($1,$2,$3, now() + interval '${SESSION_DAYS} days')`,
    [await sha256(token), userId, companyId]);
  return token;
}

export async function authenticate(db, req) {
  const token = readCookie(req, 'session');
  if (!token) return null;
  const rows = await db.query(
    `SELECT u.id AS user_id, u.name, u.email, s.company_id, m.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       JOIN memberships m ON m.user_id = s.user_id AND m.company_id = s.company_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [await sha256(token)]);
  return rows[0] || null;
}

export async function audit(db, ctx, entity, entityId, action, detail = null) {
  await db.query(`INSERT INTO audit_log (company_id, user_id, user_name, entity, entity_id, action, detail) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [ctx.company_id ?? null, ctx.user?.user_id ?? null, ctx.user?.name ?? 'system', entity, entityId == null ? null : String(entityId), action,
      detail == null ? null : JSON.stringify(detail)]);
}

export function pgError(e) {
  if (e?.code === '23505') return new HttpError(409, 'This value already exists (duplicate).');
  if (e?.code === '23503') return new HttpError(409, 'This record is used by other records and cannot be removed.');
  if (e?.code === '23514' || e?.code === '22P02' || e?.code === '22007') return new HttpError(400, 'Invalid value: ' + (e.message || '').slice(0, 120));
  return null;
}
