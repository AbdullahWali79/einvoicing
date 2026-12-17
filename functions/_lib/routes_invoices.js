import { HttpError, json, str, numOr, reqUuid, reqDate, isDate, audit, sha256, timingSafeEqual } from './core.js';
import { priceDocument, today, VAT_CATEGORIES } from './calc.js';
import { validateInvoice, blocking } from './validate.js';
import { buildPintXml, checkXml, sha256Hex } from './pint.js';
import { getAdapter, FLOW } from './asp.js';

const NOT_ISSUED = `('DRAFT','CANCELLED','ASP_REJECTED','FTA_REJECTED')`;
const INV_COLS = `i.id, i.doc_type, i.number, i.customer_id, i.original_invoice_id, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.currency,
  i.fx_rate::float8 AS fx_rate, i.status, i.flag_free_zone, i.flag_deemed_supply, i.flag_margin_scheme, i.payment_means, i.notes,
  i.net::float8 AS net, i.vat::float8 AS vat, i.total::float8 AS total, i.net_aed::float8 AS net_aed, i.vat_aed::float8 AS vat_aed, i.total_aed::float8 AS total_aed,
  i.xml_sha256, (i.xml IS NOT NULL) AS has_xml, i.asp_message_id, i.status_reason, i.version, i.created_at, i.updated_at, i.submitted_at`;
const LINE_COLS = `id, line_no, item_code, description, qty::float8 AS qty, unit_code, unit_price::float8 AS unit_price, discount::float8 AS discount,
  vat_category, vat_rate::float8 AS vat_rate, net::float8 AS net, vat::float8 AS vat, total::float8 AS total`;
const LINES_INSERT = (ref) => `INSERT INTO invoice_lines (invoice_id, line_no, item_code, description, qty, unit_code, unit_price, discount, vat_category, vat_rate, net, vat, total)
  SELECT ${ref}.id, l.line_no, l.item_code, COALESCE(l.description,''), l.qty, COALESCE(l.unit_code,'C62'), l.unit_price, l.discount, l.vat_category, l.vat_rate, l.net, l.vat, l.total
  FROM ${ref}, jsonb_to_recordset($LINES$::jsonb) AS l(line_no int, item_code text, description text, qty numeric, unit_code text, unit_price numeric, discount numeric, vat_category text, vat_rate numeric, net numeric, vat numeric, total numeric)`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MEANS = ['bank_transfer', 'cash', 'cheque', 'card'];

async function getCompany(c) {
  return (await c.db.query(`SELECT id, name, trn, tin, legal_id, legal_id_type, address_line, city, emirate, country, email, phone, vat_rate::float8 AS vat_rate,
    invoice_prefix, credit_note_prefix, bank_details, asp_provider, asp_onboarded FROM companies WHERE id=$1`, [c.company_id]))[0];
}
async function getCustomer(c, id) {
  return (await c.db.query(`SELECT id, code, name, trn, tin, electronic_address, address_line, city, emirate, country, email, payment_terms_days FROM customers WHERE id=$1 AND company_id=$2`, [id, c.company_id]))[0];
}
async function loadInvoice(c, id, { xml = false } = {}) {
  const [inv] = await c.db.query(`SELECT ${INV_COLS}${xml ? ', i.xml' : ''} FROM invoices i WHERE i.id=$1 AND i.company_id=$2`, [reqUuid(id, 'Invoice id'), c.company_id]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  inv.lines = await c.db.query(`SELECT ${LINE_COLS} FROM invoice_lines WHERE invoice_id=$1 ORDER BY line_no`, [inv.id]);
  return inv;
}
const repriceFromStored = (inv, company) =>
  priceDocument(inv.lines.map((l) => ({ ...l })), { vatRate: company.vat_rate, currency: inv.currency, fxRate: inv.fx_rate });

/** Parse and price a posted draft. Drafts may be incomplete; full checks run on submit. */
async function parseDraft(c, b, company) {
  const doc_type = b.doc_type === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE';
  const customer = await getCustomer(c, reqUuid(b.customer_id, 'Customer'));
  if (!customer) throw new HttpError(400, 'Customer not found');
  const issue_date = isDate(b.issue_date) ? b.issue_date : reqDate(b.issue_date, 'Issue date');
  let due_date = b.due_date ? reqDate(b.due_date, 'Due date') : null;
  if (!due_date && doc_type === 'INVOICE') due_date = new Date(Date.parse(issue_date) + customer.payment_terms_days * 86400e3).toISOString().slice(0, 10);
  const currency = (str(b.currency, 3) || 'AED').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'Currency must be a 3-letter code');
  const fx_rate = currency === 'AED' ? 1 : numOr(b.fx_rate, 0);
  if (!Array.isArray(b.lines) || b.lines.length > 200) throw new HttpError(400, 'Lines must be a list of at most 200 lines');
  const lines = b.lines.map((l) => ({
    item_code: str(l.item_code, 30), description: str(l.description, 300) || '', qty: numOr(l.qty, 0), unit_code: str(l.unit_code, 5) || 'C62',
    unit_price: numOr(l.unit_price, 0), discount: numOr(l.discount, 0),
    vat_category: VAT_CATEGORIES.includes(l.vat_category) ? l.vat_category : 'Standard',
  }));
  const priced = priceDocument(lines, { vatRate: company.vat_rate, currency, fxRate: fx_rate });
  let original_invoice_id = null;
  if (doc_type === 'CREDIT_NOTE') {
    original_invoice_id = reqUuid(b.original_invoice_id, 'Original invoice');
    const [o] = await c.db.query('SELECT 1 FROM invoices WHERE id=$1 AND company_id=$2', [original_invoice_id, c.company_id]);
    if (!o) throw new HttpError(400, 'Original invoice not found');
  }
  const payment_means = MEANS.includes(b.payment_means) ? b.payment_means : 'bank_transfer';
  return { doc_type, customer, issue_date, due_date, currency, fx_rate, priced, original_invoice_id, payment_means,
    flags: [!!b.flag_free_zone, !!b.flag_deemed_supply, !!b.flag_margin_scheme], notes: str(b.notes, 1000) };
}

async function nextNumberAndValidate(c, inv, company) {
  const customer = await getCustomer(c, inv.customer_id);
  let original = null;
  if (inv.original_invoice_id) original = (await c.db.query(`SELECT id, number, status, doc_type, customer_id, issue_date::text AS issue_date, total::float8 AS total FROM invoices WHERE id=$1`, [inv.original_invoice_id]))[0];
  const priced = repriceFromStored(inv, company);
  const issues = validateInvoice({ doc: inv, company, customer, original, priced });
  if (original && original.doc_type === 'INVOICE') {
    const [{ s }] = await c.db.query(`SELECT COALESCE(sum(total),0)::float8 AS s FROM invoices WHERE original_invoice_id=$1 AND doc_type='CREDIT_NOTE' AND id<>$2 AND status NOT IN ${NOT_ISSUED}`, [original.id, inv.id]);
    if (s + priced.total > original.total + 0.005) issues.push({ id: 'V10', severity: 'block', message: `Credit notes (${(s + priced.total).toFixed(2)}) would be more than the original invoice (${original.total.toFixed(2)}).` });
  }
  return { issues, customer, original, priced };
}

export function invoiceRoutes(R) {
  // ---------- list / read ----------
  R.get('/invoices', 'viewer', async (c) => {
    const q = c.url.searchParams, where = ['i.company_id=$1'], p = [c.company_id];
    const add = (sql, v) => { p.push(v); where.push(sql.replace('?', '$' + p.length)); };
    if (q.get('status')) add('i.status=?', q.get('status'));
    if (q.get('doc_type')) add('i.doc_type=?', q.get('doc_type'));
    if (q.get('from')) add('i.issue_date>=?', reqDate(q.get('from'), 'from'));
    if (q.get('to')) add('i.issue_date<=?', reqDate(q.get('to'), 'to'));
    if (q.get('q')) add(`(i.number ILIKE ? OR cu.name ILIKE ?)`, '%' + q.get('q').slice(0, 60) + '%');
    const rows = await c.db.query(
      `SELECT i.id, i.doc_type, i.number, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.currency, i.status, i.total::float8 AS total, i.total_aed::float8 AS total_aed,
              cu.name AS customer_name, i.original_invoice_id,
              COALESCE((SELECT sum(amount) FROM payments pa WHERE pa.invoice_id=i.id),0)::float8 AS paid,
              COALESCE((SELECT sum(cn.total) FROM invoices cn WHERE cn.original_invoice_id=i.id AND cn.doc_type='CREDIT_NOTE' AND cn.status NOT IN ${NOT_ISSUED}),0)::float8 AS credited
         FROM invoices i JOIN customers cu ON cu.id=i.customer_id WHERE ${where.join(' AND ')} ORDER BY i.issue_date DESC, i.created_at DESC LIMIT 300`, p);
    return json(rows);
  });

  R.get('/invoices/:id', 'viewer', async (c) => {
    const inv = await loadInvoice(c, c.params.id);
    const company = await getCompany(c);
    const [customer, payments, submissions, history, original, credits] = await Promise.all([
      getCustomer(c, inv.customer_id),
      c.db.query(`SELECT id, paid_on::text AS paid_on, amount::float8 AS amount, method, reference FROM payments WHERE invoice_id=$1 ORDER BY paid_on, created_at`, [inv.id]),
      c.db.query(`SELECT attempt, outcome, http_status, asp_reference, error_code, error_message, created_at FROM submissions WHERE invoice_id=$1 ORDER BY created_at`, [inv.id]),
      c.db.query(`SELECT user_name, action, detail, at FROM audit_log WHERE entity='invoice' AND entity_id=$1 ORDER BY id`, [inv.id]),
      inv.original_invoice_id ? c.db.query('SELECT id, number FROM invoices WHERE id=$1', [inv.original_invoice_id]) : [],
      c.db.query(`SELECT id, number, status, total::float8 AS total FROM invoices WHERE original_invoice_id=$1 ORDER BY created_at`, [inv.id]),
    ]);
    const { issues } = await nextNumberAndValidate(c, inv, company);
    const priced = repriceFromStored(inv, company);
    return json({ ...inv, customer, company, payments, submissions, history, original: original[0] || null, credit_notes: credits, breakdown: priced.breakdown, issues });
  });

  R.get('/invoices/:id/xml', 'viewer', async (c) => {
    const inv = await loadInvoice(c, c.params.id, { xml: true });
    if (!inv.xml) throw new HttpError(404, 'No XML yet. The XML is created when the invoice is submitted.');
    return new Response(inv.xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'content-disposition': `attachment; filename="${(inv.number || inv.id).replace(/[^\w.-]/g, '_')}.xml"` } });
  });

  // ---------- create / edit / cancel ----------
  R.post('/invoices', 'accountant', async (c) => {
    const company = await getCompany(c);
    const d = await parseDraft(c, c.body, company);
    const [r] = await c.db.query(
      `WITH inv AS (INSERT INTO invoices (company_id, doc_type, customer_id, original_invoice_id, issue_date, due_date, currency, fx_rate, payment_means,
          flag_free_zone, flag_deemed_supply, flag_margin_scheme, notes, net, vat, total, net_aed, vat_aed, total_aed, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id),
        ins AS (${LINES_INSERT('inv').replace('$LINES$', '$21')}) SELECT id FROM inv`,
      [c.company_id, d.doc_type, d.customer.id, d.original_invoice_id, d.issue_date, d.due_date, d.currency, d.fx_rate, d.payment_means, ...d.flags, d.notes,
        d.priced.net, d.priced.vat, d.priced.total, d.priced.net_aed, d.priced.vat_aed, d.priced.total_aed, c.user.user_id, JSON.stringify(d.priced.lines)]);
    await audit(c.db, c, 'invoice', r.id, 'created', { doc_type: d.doc_type });
    return json({ id: r.id }, 201);
  });

  R.put('/invoices/:id', 'accountant', async (c) => {
    const id = reqUuid(c.params.id);
    const company = await getCompany(c);
    const d = await parseDraft(c, c.body, company);
    const rows = await c.db.query(
      `WITH upd AS (UPDATE invoices SET customer_id=$3, original_invoice_id=$4, issue_date=$5, due_date=$6, currency=$7, fx_rate=$8, payment_means=$9,
          flag_free_zone=$10, flag_deemed_supply=$11, flag_margin_scheme=$12, notes=$13, net=$14, vat=$15, total=$16, net_aed=$17, vat_aed=$18, total_aed=$19,
          doc_type=$20, version=version+1, updated_at=now()
        WHERE id=$1 AND company_id=$2 AND status='DRAFT' AND version=$21 RETURNING id),
        del AS (DELETE FROM invoice_lines WHERE invoice_id IN (SELECT id FROM upd)),
        ins AS (${LINES_INSERT('upd').replace('$LINES$', '$22')}) SELECT id FROM upd`,
      [id, c.company_id, d.customer.id, d.original_invoice_id, d.issue_date, d.due_date, d.currency, d.fx_rate, d.payment_means, ...d.flags, d.notes,
        d.priced.net, d.priced.vat, d.priced.total, d.priced.net_aed, d.priced.vat_aed, d.priced.total_aed, d.doc_type, Math.floor(numOr(c.body.version, -1)), JSON.stringify(d.priced.lines)]);
    if (!rows.length) {
      const [cur] = await c.db.query('SELECT status, version FROM invoices WHERE id=$1 AND company_id=$2', [id, c.company_id]);
      if (!cur) throw new HttpError(404, 'Invoice not found');
      if (cur.status !== 'DRAFT') throw new HttpError(409, 'This invoice is locked. After sending, correct it with a credit note (rule V12).');
      throw new HttpError(409, 'Someone else changed this draft. Reload the page to see the latest version, then apply your change again.', { code: 'STALE' });
    }
    await audit(c.db, c, 'invoice', id, 'edited');
    return json({ ok: true });
  });

  R.post('/invoices/:id/cancel', 'accountant', async (c) => {
    const rows = await c.db.query(`UPDATE invoices SET status='CANCELLED', version=version+1, updated_at=now() WHERE id=$1 AND company_id=$2 AND status='DRAFT' RETURNING id`, [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(409, 'Only a draft can be cancelled. Issued invoices are corrected with a credit note.');
    await audit(c.db, c, 'invoice', c.params.id, 'cancelled');
    return json({ ok: true });
  });

  R.post('/invoices/:id/reopen', 'accountant', async (c) => {
    const rows = await c.db.query(`UPDATE invoices SET status='DRAFT', version=version+1, updated_at=now() WHERE id=$1 AND company_id=$2 AND status='ASP_REJECTED' RETURNING id`, [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(409, 'Only an invoice rejected by the ASP can be reopened. If the FTA rejected it, follow the ASP guidance and issue a credit note.');
    await audit(c.db, c, 'invoice', c.params.id, 'reopened');
    return json({ ok: true });
  });

  R.post('/invoices/:id/credit-note', 'accountant', async (c) => {
    const o = await loadInvoice(c, c.params.id);
    if (o.doc_type !== 'INVOICE' || ['DRAFT', 'CANCELLED', 'ASP_REJECTED', 'FTA_REJECTED'].includes(o.status)) throw new HttpError(409, 'A credit note can only be made from an issued invoice.');
    const [r] = await c.db.query(
      `WITH inv AS (INSERT INTO invoices (company_id, doc_type, customer_id, original_invoice_id, issue_date, currency, fx_rate, payment_means, flag_free_zone, flag_deemed_supply, flag_margin_scheme,
          net, vat, total, net_aed, vat_aed, total_aed, created_by, notes)
        SELECT company_id,'CREDIT_NOTE',customer_id,id,$3::date,currency,fx_rate,payment_means,flag_free_zone,flag_deemed_supply,flag_margin_scheme,net,vat,total,net_aed,vat_aed,total_aed,$4::uuid,$5::text
        FROM invoices WHERE id=$1 AND company_id=$2 RETURNING id),
       ins AS (INSERT INTO invoice_lines (invoice_id, line_no, item_code, description, qty, unit_code, unit_price, discount, vat_category, vat_rate, net, vat, total)
         SELECT inv.id, l.line_no, l.item_code, l.description, l.qty, l.unit_code, l.unit_price, l.discount, l.vat_category, l.vat_rate, l.net, l.vat, l.total FROM inv, invoice_lines l WHERE l.invoice_id=$1)
       SELECT id FROM inv`, [o.id, c.company_id, today(), c.user.user_id, 'Credit note for ' + o.number]);
    await audit(c.db, c, 'invoice', r.id, 'created', { doc_type: 'CREDIT_NOTE', from: o.number });
    return json({ id: r.id }, 201);
  });

  // ---------- validate / submit ----------
  R.get('/invoices/:id/validate', 'viewer', async (c) => {
    const inv = await loadInvoice(c, c.params.id);
    return json((await nextNumberAndValidate(c, inv, await getCompany(c))).issues);
  });

  async function dispatch(c, inv, xml, company) {
    const adapter = getAdapter(company.asp_provider);
    const key = await sha256(`${inv.id}:${inv.xml_sha256}`);
    const [done] = await c.db.query(`SELECT asp_reference FROM submissions WHERE idempotency_key=$1 AND outcome='accepted'`, [key]);
    if (done) return { outcome: 'accepted', messageId: done.asp_reference };
    const [{ n }] = await c.db.query('SELECT count(*)::int AS n FROM submissions WHERE idempotency_key=$1', [key]);
    let attempt = n, res;
    for (let t = 0; t < 3; t++) {
      try { res = await adapter.send({ xml, idempotencyKey: key, invoice: inv }, c.env); }
      catch (e) { res = { ok: false, code: 'NETWORK', message: String(e.message || e), httpStatus: 0 }; }
      attempt++;
      await c.db.query(`INSERT INTO submissions (company_id, invoice_id, idempotency_key, attempt, outcome, http_status, asp_reference, error_code, error_message) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [c.company_id, inv.id, key, attempt, res.ok ? 'accepted' : res.rejected ? 'rejected' : 'error', res.httpStatus ?? null, res.messageId ?? null, res.code ?? null, res.message ?? null]);
      if (res.ok || res.rejected) break;
      if (t < 2) await sleep(c.env.__fast ? 1 : 400 * 2 ** t); // 0.4s, 0.8s; a longer back-off is the "Retry" button
    }
    if (res.ok) {
      await c.db.query(`UPDATE invoices SET asp_message_id=$2, status_reason=NULL, version=version+1, updated_at=now() WHERE id=$1`, [inv.id, res.messageId]);
      await audit(c.db, c, 'invoice', inv.id, 'sent_to_asp', { message_id: res.messageId });
      return { outcome: 'accepted', messageId: res.messageId };
    }
    if (res.rejected) {
      const reason = `[${res.code}] ${res.message}`;
      await c.db.query(`UPDATE invoices SET status='ASP_REJECTED', status_reason=$2, version=version+1, updated_at=now() WHERE id=$1 AND status='SUBMITTED'`, [inv.id, reason]);
      await audit(c.db, c, 'invoice', inv.id, 'asp_rejected', { reason });
      return { outcome: 'rejected', reason };
    }
    const reason = `ASP not reachable (${res.code}): ${res.message}. The invoice is saved. Press Retry.`;
    await c.db.query(`UPDATE invoices SET status_reason=$2, updated_at=now() WHERE id=$1`, [inv.id, reason]);
    await audit(c.db, c, 'invoice', inv.id, 'asp_unreachable', { reason });
    return { outcome: 'error', reason };
  }

  R.post('/invoices/:id/submit', 'accountant', async (c) => {
    const id = reqUuid(c.params.id);
    const company = await getCompany(c);
    let inv = await loadInvoice(c, id);
    if (inv.status !== 'DRAFT') throw new HttpError(409, 'This invoice was already submitted.');
    if (!company.asp_onboarded && company.asp_provider !== 'mock') throw new HttpError(409, 'The company is not onboarded with the ASP yet (Settings > ASP).');
    const check = await nextNumberAndValidate(c, inv, company);
    const blockers = blocking(check.issues);
    if (blockers.length) throw new HttpError(422, 'The invoice has errors and cannot be sent.', { issues: check.issues });

    // 1) allocate a gap-free number (only once per document; a reopened rejected invoice keeps its number)
    if (!inv.number) {
      const prefix = inv.doc_type === 'CREDIT_NOTE' ? company.credit_note_prefix : company.invoice_prefix;
      await c.db.query(
        `WITH t AS (SELECT id FROM invoices WHERE id=$1 AND company_id=$2 AND status='DRAFT' AND number IS NULL FOR UPDATE),
              seq AS (INSERT INTO doc_sequences (company_id, doc_type, next_no) SELECT $2, $3, 2 FROM t
                      ON CONFLICT (company_id, doc_type) DO UPDATE SET next_no = doc_sequences.next_no + 1 RETURNING next_no - 1 AS n)
         UPDATE invoices SET number = $4 || repeat('0', greatest(0, 4 - length(seq.n::text))) || seq.n::text FROM seq, t WHERE invoices.id = t.id`,
        [id, c.company_id, inv.doc_type, prefix]);
      inv = await loadInvoice(c, id);
      if (!inv.number) throw new HttpError(409, 'The invoice changed while it was being submitted. Reload and try again.');
    }
    // 2) build and check the legal XML, then lock the invoice
    const xml = buildPintXml({ inv: { ...inv, ...check.priced, lines: check.priced.lines }, company, customer: check.customer, original: check.original, breakdown: check.priced.breakdown });
    const problems = checkXml(xml);
    if (problems.length) throw new HttpError(422, 'The generated XML failed the structure check: ' + problems.join('; '));
    const hash = await sha256Hex(xml);
    const locked = await c.db.query(
      `UPDATE invoices SET status='SUBMITTED', xml=$3, xml_sha256=$4, submitted_at=now(), status_reason=NULL, asp_message_id=NULL, version=version+1, updated_at=now()
        WHERE id=$1 AND company_id=$2 AND status='DRAFT' RETURNING id`, [id, c.company_id, xml, hash]);
    if (!locked.length) throw new HttpError(409, 'This invoice was already submitted.');
    await audit(c.db, c, 'invoice', id, 'submitted', { number: inv.number, sha256: hash });
    // 3) send through the ASP with an idempotency key
    const result = await dispatch(c, { ...inv, xml_sha256: hash, status: 'SUBMITTED' }, xml, company);
    return json({ ok: result.outcome !== 'rejected', number: inv.number, result, warnings: check.issues.filter((i) => i.severity === 'warn') });
  });

  R.post('/invoices/:id/retry', 'accountant', async (c) => {
    const company = await getCompany(c);
    const inv = await loadInvoice(c, c.params.id, { xml: true });
    if (inv.status !== 'SUBMITTED' || inv.asp_message_id) throw new HttpError(409, 'Nothing to retry for this invoice.');
    return json({ result: await dispatch(c, inv, inv.xml, company) });
  });

  // ---------- status tracking ----------
  async function applyStatus(c, inv, status, reason, via) {
    if (status === inv.status) return false;
    const rows = await c.db.query(`UPDATE invoices SET status=$3, status_reason=$4, version=version+1, updated_at=now() WHERE id=$1 AND status=$2 RETURNING id`, [inv.id, inv.status, status, reason ?? null]);
    if (rows.length) await audit(c.db, c, 'invoice', inv.id, 'status_' + status.toLowerCase(), { from: inv.status, reason, via });
    return rows.length > 0;
  }
  const IN_FLIGHT = FLOW.slice(0, -1);
  R.post('/invoices/:id/refresh', 'accountant', async (c) => {
    const company = await getCompany(c);
    const inv = await loadInvoice(c, c.params.id);
    if (!inv.asp_message_id || !IN_FLIGHT.includes(inv.status)) return json({ status: inv.status, changed: false });
    const r = await getAdapter(company.asp_provider).poll({ invoice: inv }, c.env);
    const changed = await applyStatus(c, inv, r.status, r.reason, 'poll');
    return json({ status: r.status, changed });
  });
  R.post('/invoices/refresh-all', 'accountant', async (c) => {
    const company = await getCompany(c);
    const rows = await c.db.query(`SELECT id FROM invoices WHERE company_id=$1 AND asp_message_id IS NOT NULL AND status = ANY($2) ORDER BY submitted_at LIMIT 20`, [c.company_id, IN_FLIGHT]);
    let changed = 0;
    for (const { id } of rows) {
      const inv = await loadInvoice(c, id);
      const r = await getAdapter(company.asp_provider).poll({ invoice: inv }, c.env);
      if (await applyStatus(c, inv, r.status, r.reason, 'poll')) changed++;
    }
    return json({ checked: rows.length, changed });
  });

  // ASP callback (no login; shared secret). Public route registered in app.js.
  R.post('/webhooks/asp', null, async (c) => {
    const secret = c.env.ASP_WEBHOOK_SECRET;
    if (!secret || !timingSafeEqual(c.req.headers.get('x-webhook-secret') || '', secret)) throw new HttpError(401, 'Invalid webhook secret');
    const { message_id, status, reason } = c.body;
    const ALLOWED = [...FLOW, 'ASP_REJECTED', 'FTA_REJECTED'];
    if (!ALLOWED.includes(status) || !message_id) throw new HttpError(400, 'message_id and a valid status are required');
    const [inv] = await c.db.query(`SELECT id, company_id, status FROM invoices WHERE asp_message_id=$1`, [String(message_id)]);
    if (!inv) throw new HttpError(404, 'Unknown message_id');
    if (['FTA_CLEARED', 'CANCELLED'].includes(inv.status)) return json({ ok: true, ignored: true });
    await applyStatus({ ...c, company_id: inv.company_id, user: null }, inv, status, str(reason, 500), 'webhook');
    return json({ ok: true });
  });

  // ---------- payments ----------
  R.get('/payments', 'viewer', async (c) => json(await c.db.query(
    `SELECT p.id, p.paid_on::text AS paid_on, p.amount::float8 AS amount, p.method, p.reference, i.number AS invoice_number, i.id AS invoice_id, cu.name AS customer_name
       FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers cu ON cu.id=i.customer_id WHERE p.company_id=$1 ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 500`, [c.company_id])));

  R.post('/invoices/:id/payments', 'accountant', async (c) => {
    const inv = await loadInvoice(c, c.params.id);
    if (inv.doc_type !== 'INVOICE' || ['DRAFT', 'CANCELLED', 'ASP_REJECTED', 'FTA_REJECTED'].includes(inv.status)) throw new HttpError(409, 'Payments can only be recorded against an issued invoice.');
    const amount = numOr(c.body.amount, 0);
    if (!(amount > 0)) throw new HttpError(400, 'Amount must be more than 0');
    const paid_on = reqDate(c.body.paid_on, 'Payment date');
    const [{ paid, credited }] = await c.db.query(`SELECT COALESCE((SELECT sum(amount) FROM payments WHERE invoice_id=$1),0)::float8 AS paid,
      COALESCE((SELECT sum(total) FROM invoices WHERE original_invoice_id=$1 AND doc_type='CREDIT_NOTE' AND status NOT IN ${NOT_ISSUED}),0)::float8 AS credited`, [inv.id]);
    const balance = Math.round((inv.total - paid - credited) * 100) / 100;
    if (amount > balance + 0.005) throw new HttpError(409, `Amount is more than the balance (${balance.toFixed(2)} ${inv.currency}).`);
    const [r] = await c.db.query(`INSERT INTO payments (company_id, invoice_id, paid_on, amount, method, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [c.company_id, inv.id, paid_on, amount, str(c.body.method, 30) || 'bank_transfer', str(c.body.reference, 100), c.user.user_id]);
    await audit(c.db, c, 'invoice', inv.id, 'payment_recorded', { amount, paid_on });
    return json({ id: r.id }, 201);
  });

  R.delete('/payments/:id', 'admin', async (c) => {
    const rows = await c.db.query('DELETE FROM payments WHERE id=$1 AND company_id=$2 RETURNING invoice_id', [reqUuid(c.params.id), c.company_id]);
    if (!rows.length) throw new HttpError(404, 'Payment not found');
    await audit(c.db, c, 'invoice', rows[0].invoice_id, 'payment_deleted');
    return json({ ok: true });
  });
}
