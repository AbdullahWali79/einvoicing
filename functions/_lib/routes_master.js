import { HttpError, str, reqStr, numOr, reqUuid, hashPassword, verifyPassword, createSession, cookieHeader, sha256, readCookie, audit, json, timingSafeEqual } from './core.js';
import { VAT_CATEGORIES } from './calc.js';

const EMIRATE_CODES = ['DXB', 'AUH', 'SHJ', 'AJM', 'UAQ', 'RAK', 'FUJ'];
const digits = (v, n, label) => { const s = str(v, 30); if (s && !new RegExp(`^\\d{${n}}$`).test(s)) throw new HttpError(400, `${label} must be ${n} digits`); return s; };
const emailOf = (v) => { const e = reqStr(v, 'Email', 200).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new HttpError(400, 'Email is not valid'); return e; };
const pwOf = (v) => { if (typeof v !== 'string' || v.length < 10) throw new HttpError(400, 'Password must be at least 10 characters'); return v; };

export function masterRoutes(R) {
  // ---------- auth ----------
  R.post('/auth/register', null, async (c) => {
    const b = c.body;
    const email = emailOf(b.email), pw = pwOf(b.password);
    const hash = await hashPassword(pw);
    const rows = await c.db.query(
      `WITH co AS (INSERT INTO companies (name, trn, tin) VALUES ($1,$2,$3) RETURNING id),
            us AS (INSERT INTO users (email, name, password_hash) VALUES ($4,$5,$6) RETURNING id),
            mm AS (INSERT INTO memberships (user_id, company_id, role) SELECT us.id, co.id, 'admin' FROM us, co)
       SELECT us.id AS user_id, co.id AS company_id FROM us, co`,
      [reqStr(b.company_name, 'Company name'), digits(b.trn, 15, 'TRN'), digits(b.tin, 10, 'TIN'), email, reqStr(b.name, 'Your name'), hash]);
    const { user_id, company_id } = rows[0];
    const token = await createSession(c.db, user_id, company_id);
    await audit(c.db, { company_id, user: { user_id, name: b.name } }, 'company', company_id, 'register');
    return json({ ok: true }, 201, { 'set-cookie': cookieHeader(c.req, token, 14 * 86400) });
  });

  R.post('/auth/login', null, async (c) => {
    const email = emailOf(c.body.email);
    const [u] = await c.db.query('SELECT id, name, password_hash FROM users WHERE email = $1', [email]);
    // Always run a hash comparison so timing does not reveal whether the email exists
    const ok = await verifyPassword(String(c.body.password || ''), u?.password_hash || 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    if (!u || !ok) throw new HttpError(401, 'Email or password is wrong');
    const [m] = await c.db.query('SELECT company_id FROM memberships WHERE user_id = $1 ORDER BY role DESC LIMIT 1', [u.id]);
    if (!m) throw new HttpError(403, 'This user has no company');
    const token = await createSession(c.db, u.id, m.company_id);
    await audit(c.db, { company_id: m.company_id, user: { user_id: u.id, name: u.name } }, 'user', u.id, 'login');
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(c.req, token, 14 * 86400) });
  });

  R.post('/auth/logout', null, async (c) => {
    const t = readCookie(c.req, 'session');
    if (t) await c.db.query('DELETE FROM sessions WHERE token_hash = $1', [await sha256(t)]);
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(c.req, '', 0) });
  });

  R.get('/me', 'viewer', async (c) => {
    const [co] = await c.db.query('SELECT id, name FROM companies WHERE id = $1', [c.company_id]);
    const companies = await c.db.query(`SELECT co.id, co.name, m.role FROM memberships m JOIN companies co ON co.id = m.company_id WHERE m.user_id = $1 ORDER BY co.name`, [c.user.user_id]);
    return json({ user: { id: c.user.user_id, name: c.user.name, email: c.user.email }, role: c.role, company: co, companies });
  });

  R.post('/auth/switch', 'viewer', async (c) => {
    const id = reqUuid(c.body.company_id, 'company_id');
    const [m] = await c.db.query('SELECT 1 FROM memberships WHERE user_id = $1 AND company_id = $2', [c.user.user_id, id]);
    if (!m) throw new HttpError(403, 'You do not belong to this company');
    const token = await createSession(c.db, c.user.user_id, id);
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(c.req, token, 14 * 86400) });
  });

  R.post('/auth/password', 'viewer', async (c) => {
    const [u] = await c.db.query('SELECT password_hash FROM users WHERE id = $1', [c.user.user_id]);
    if (!(await verifyPassword(String(c.body.current || ''), u.password_hash))) throw new HttpError(401, 'Current password is wrong');
    await c.db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(pwOf(c.body.password)), c.user.user_id]);
    await audit(c.db, c, 'user', c.user.user_id, 'password_changed');
    return json({ ok: true });
  });

  // ---------- company ----------
  const COMPANY_COLS = `id, name, trn, tin, legal_id, legal_id_type, address_line, city, emirate, country, email, phone, vat_rate::float8 AS vat_rate,
     invoice_prefix, credit_note_prefix, bank_details, asp_provider, asp_onboarded`;
  R.get('/company', 'viewer', async (c) => json((await c.db.query(`SELECT ${COMPANY_COLS} FROM companies WHERE id = $1`, [c.company_id]))[0]));
  R.put('/company', 'admin', async (c) => {
    const b = c.body;
    const emirate = str(b.emirate, 3) || 'DXB';
    if (!EMIRATE_CODES.includes(emirate)) throw new HttpError(400, 'Emirate must be one of ' + EMIRATE_CODES.join(', '));
    const type = str(b.legal_id_type, 3) || 'TL';
    if (!['TL', 'EID', 'PAS', 'CD'].includes(type)) throw new HttpError(400, 'Legal ID type must be TL, EID, PAS or CD');
    const rate = numOr(b.vat_rate, 5);
    if (rate < 0 || rate > 100) throw new HttpError(400, 'VAT rate is not valid');
    await c.db.query(
      `UPDATE companies SET name=$2, trn=$3, tin=$4, legal_id=$5, legal_id_type=$6, address_line=$7, city=$8, emirate=$9, email=$10, phone=$11,
         vat_rate=$12, invoice_prefix=$13, credit_note_prefix=$14, bank_details=$15, asp_provider=$16, asp_onboarded=$17 WHERE id=$1`,
      [c.company_id, reqStr(b.name, 'Company name'), digits(b.trn, 15, 'TRN'), digits(b.tin, 10, 'TIN'), str(b.legal_id, 50), type, str(b.address_line, 200), str(b.city, 80), emirate,
        str(b.email, 200), str(b.phone, 40), rate, str(b.invoice_prefix, 12) || 'INV-', str(b.credit_note_prefix, 12) || 'CN-', str(b.bank_details, 500),
        ['mock', 'http'].includes(b.asp_provider) ? b.asp_provider : 'mock', !!b.asp_onboarded]);
    await audit(c.db, c, 'company', c.company_id, 'updated');
    return json({ ok: true });
  });

  // ---------- users ----------
  R.get('/users', 'admin', async (c) => json(await c.db.query(
    `SELECT u.id, u.name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 ORDER BY u.name`, [c.company_id])));
  R.post('/users', 'admin', async (c) => {
    const email = emailOf(c.body.email), role = c.body.role;
    if (!['admin', 'accountant', 'viewer'].includes(role)) throw new HttpError(400, 'Role must be admin, accountant or viewer');
    let [u] = await c.db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (!u) [u] = await c.db.query('INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id',
      [email, reqStr(c.body.name, 'Name'), await hashPassword(pwOf(c.body.password))]);
    await c.db.query(`INSERT INTO memberships (user_id, company_id, role) VALUES ($1,$2,$3) ON CONFLICT (user_id, company_id) DO UPDATE SET role = EXCLUDED.role`, [u.id, c.company_id, role]);
    await audit(c.db, c, 'user', u.id, 'added', { email, role });
    return json({ ok: true, id: u.id }, 201);
  });
  const guardAdmins = async (c, id, removing) => {
    const [t] = await c.db.query('SELECT role FROM memberships WHERE user_id=$1 AND company_id=$2', [id, c.company_id]);
    if (!t) throw new HttpError(404, 'User not found');
    if (t.role === 'admin' && removing) {
      const [n] = await c.db.query(`SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND role='admin'`, [c.company_id]);
      if (n.n <= 1) throw new HttpError(409, 'The company needs at least one admin');
    }
  };
  R.patch('/users/:id', 'admin', async (c) => {
    const role = c.body.role;
    if (!['admin', 'accountant', 'viewer'].includes(role)) throw new HttpError(400, 'Invalid role');
    await guardAdmins(c, reqUuid(c.params.id), role !== 'admin');
    await c.db.query('UPDATE memberships SET role=$3 WHERE user_id=$1 AND company_id=$2', [c.params.id, c.company_id, role]);
    await audit(c.db, c, 'user', c.params.id, 'role_changed', { role });
    return json({ ok: true });
  });
  R.delete('/users/:id', 'admin', async (c) => {
    await guardAdmins(c, reqUuid(c.params.id), true);
    await c.db.query('DELETE FROM memberships WHERE user_id=$1 AND company_id=$2', [c.params.id, c.company_id]);
    await c.db.query('DELETE FROM sessions WHERE user_id=$1 AND company_id=$2', [c.params.id, c.company_id]);
    await audit(c.db, c, 'user', c.params.id, 'removed');
    return json({ ok: true });
  });

  // ---------- customers ----------
  const custVals = (b) => {
    const trn = digits(b.trn, 15, 'Customer TRN'), tin = digits(b.tin, 10, 'Customer TIN');
    return [reqStr(b.code, 'Customer code', 30), reqStr(b.name, 'Customer name'), trn, tin, str(b.electronic_address, 30) || tin, str(b.address_line, 200), str(b.city, 80),
      str(b.emirate, 3), str(b.country, 2)?.toUpperCase() || 'AE', str(b.email, 200), Math.max(0, Math.floor(numOr(b.payment_terms_days, 30)))];
  };
  const CUST_COLS = 'id, code, name, trn, tin, electronic_address, address_line, city, emirate, country, email, payment_terms_days';
  R.get('/customers', 'viewer', async (c) => json(await c.db.query(`SELECT ${CUST_COLS} FROM customers WHERE company_id=$1 ORDER BY code`, [c.company_id])));
  R.post('/customers', 'accountant', async (c) => {
    const [r] = await c.db.query(`INSERT INTO customers (company_id, code, name, trn, tin, electronic_address, address_line, city, emirate, country, email, payment_terms_days)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [c.company_id, ...custVals(c.body)]);
    await audit(c.db, c, 'customer', r.id, 'created');
    return json({ id: r.id }, 201);
  });
  R.put('/customers/:id', 'accountant', async (c) => {
    const rows = await c.db.query(`UPDATE customers SET code=$3, name=$4, trn=$5, tin=$6, electronic_address=$7, address_line=$8, city=$9, emirate=$10, country=$11, email=$12, payment_terms_days=$13
      WHERE id=$1 AND company_id=$2 RETURNING id`, [reqUuid(c.params.id), c.company_id, ...custVals(c.body)]);
    if (!rows.length) throw new HttpError(404, 'Customer not found');
    await audit(c.db, c, 'customer', c.params.id, 'updated');
    return json({ ok: true });
  });
  R.delete('/customers/:id', 'accountant', async (c) => {
    const rows = await c.db.query('DELETE FROM customers WHERE id=$1 AND company_id=$2 RETURNING id', [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(404, 'Customer not found');
    await audit(c.db, c, 'customer', c.params.id, 'deleted');
    return json({ ok: true });
  });
  R.post('/customers/import', 'accountant', async (c) => {
    const rows = Array.isArray(c.body.rows) ? c.body.rows.slice(0, 500) : [];
    let n = 0; const errors = [];
    for (const [i, r] of rows.entries()) {
      try {
        await c.db.query(`INSERT INTO customers (company_id, code, name, trn, tin, electronic_address, address_line, city, emirate, country, email, payment_terms_days)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (company_id, code) DO UPDATE SET name=EXCLUDED.name, trn=EXCLUDED.trn, tin=EXCLUDED.tin,
          electronic_address=EXCLUDED.electronic_address, address_line=EXCLUDED.address_line, city=EXCLUDED.city, emirate=EXCLUDED.emirate, country=EXCLUDED.country,
          email=EXCLUDED.email, payment_terms_days=EXCLUDED.payment_terms_days`, [c.company_id, ...custVals(r)]);
        n++;
      } catch (e) { errors.push(`Row ${i + 1}: ${e.message}`); }
    }
    await audit(c.db, c, 'customer', null, 'imported', { count: n });
    return json({ imported: n, errors });
  });

  // ---------- items ----------
  const itemVals = (b) => {
    const cat = str(b.vat_category, 20) || 'Standard';
    if (!VAT_CATEGORIES.includes(cat)) throw new HttpError(400, 'VAT category must be ' + VAT_CATEGORIES.join(' / '));
    return [reqStr(b.code, 'Item code', 30), reqStr(b.description, 'Description', 300), Math.max(0, numOr(b.unit_price, 0)), cat, str(b.unit_code, 5) || 'C62'];
  };
  const ITEM_COLS = 'id, code, description, unit_price::float8 AS unit_price, vat_category, unit_code';
  R.get('/items', 'viewer', async (c) => json(await c.db.query(`SELECT ${ITEM_COLS} FROM items WHERE company_id=$1 ORDER BY code`, [c.company_id])));
  R.post('/items', 'accountant', async (c) => {
    const [r] = await c.db.query('INSERT INTO items (company_id, code, description, unit_price, vat_category, unit_code) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [c.company_id, ...itemVals(c.body)]);
    await audit(c.db, c, 'item', r.id, 'created');
    return json({ id: r.id }, 201);
  });
  R.put('/items/:id', 'accountant', async (c) => {
    const rows = await c.db.query('UPDATE items SET code=$3, description=$4, unit_price=$5, vat_category=$6, unit_code=$7 WHERE id=$1 AND company_id=$2 RETURNING id', [reqUuid(c.params.id), c.company_id, ...itemVals(c.body)]);
    if (!rows.length) throw new HttpError(404, 'Item not found');
    return json({ ok: true });
  });
  R.delete('/items/:id', 'accountant', async (c) => {
    const rows = await c.db.query('DELETE FROM items WHERE id=$1 AND company_id=$2 RETURNING id', [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(404, 'Item not found');
    return json({ ok: true });
  });
  R.post('/items/import', 'accountant', async (c) => {
    const rows = Array.isArray(c.body.rows) ? c.body.rows.slice(0, 500) : [];
    let n = 0; const errors = [];
    for (const [i, r] of rows.entries()) {
      try {
        await c.db.query(`INSERT INTO items (company_id, code, description, unit_price, vat_category, unit_code) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (company_id, code) DO UPDATE SET description=EXCLUDED.description, unit_price=EXCLUDED.unit_price, vat_category=EXCLUDED.vat_category, unit_code=EXCLUDED.unit_code`,
          [c.company_id, ...itemVals(r)]);
        n++;
      } catch (e) { errors.push(`Row ${i + 1}: ${e.message}`); }
    }
    return json({ imported: n, errors });
  });

  // ---------- expenses ----------
  const expVals = (b, rate) => {
    const net = numOr(b.net, NaN);
    if (!(net >= 0)) throw new HttpError(400, 'Net amount is required');
    const cat = str(b.vat_category, 20) || 'Standard';
    if (!VAT_CATEGORIES.includes(cat)) throw new HttpError(400, 'Invalid VAT category');
    const vat = cat === 'Standard' ? Math.round((net * rate) / 100 * 100 + Number.EPSILON) / 100 : 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.spent_on || '')) throw new HttpError(400, 'Date is required (YYYY-MM-DD)');
    return [b.spent_on, reqStr(b.supplier, 'Supplier'), digits(b.supplier_trn, 15, 'Supplier TRN'), str(b.category, 40) || 'Other', str(b.description, 300), net, cat, vat, Math.round((net + vat) * 100) / 100];
  };
  const rateOf = async (c) => Number((await c.db.query('SELECT vat_rate::float8 AS r FROM companies WHERE id=$1', [c.company_id]))[0].r);
  const EXP_COLS = `id, spent_on::text AS spent_on, supplier, supplier_trn, category, description, net::float8 AS net, vat_category, vat::float8 AS vat, total::float8 AS total`;
  R.get('/expenses', 'viewer', async (c) => json(await c.db.query(`SELECT ${EXP_COLS} FROM expenses WHERE company_id=$1 ORDER BY spent_on DESC, created_at DESC LIMIT 500`, [c.company_id])));
  R.post('/expenses', 'accountant', async (c) => {
    const [r] = await c.db.query(`INSERT INTO expenses (company_id, spent_on, supplier, supplier_trn, category, description, net, vat_category, vat, total) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [c.company_id, ...expVals(c.body, await rateOf(c))]);
    await audit(c.db, c, 'expense', r.id, 'created');
    return json({ id: r.id }, 201);
  });
  R.put('/expenses/:id', 'accountant', async (c) => {
    const rows = await c.db.query(`UPDATE expenses SET spent_on=$3, supplier=$4, supplier_trn=$5, category=$6, description=$7, net=$8, vat_category=$9, vat=$10, total=$11 WHERE id=$1 AND company_id=$2 RETURNING id`,
      [reqUuid(c.params.id), c.company_id, ...expVals(c.body, await rateOf(c))]);
    if (!rows.length) throw new HttpError(404, 'Expense not found');
    return json({ ok: true });
  });
  R.delete('/expenses/:id', 'accountant', async (c) => {
    const rows = await c.db.query('DELETE FROM expenses WHERE id=$1 AND company_id=$2 RETURNING id', [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(404, 'Expense not found');
    await audit(c.db, c, 'expense', c.params.id, 'deleted');
    return json({ ok: true });
  });
}
