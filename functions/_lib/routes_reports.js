import { HttpError, json, timingSafeEqual, str } from './core.js';
import { today } from './calc.js';

const NOT_ISSUED = `('DRAFT','CANCELLED','ASP_REJECTED','FTA_REJECTED')`;
const SIGN = `CASE WHEN i.doc_type='CREDIT_NOTE' THEN -1 ELSE 1 END`;

function yearOf(c) {
  const y = Number(c.url.searchParams.get('year') || today().slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new HttpError(400, 'year is not valid');
  return y;
}

export function reportRoutes(R) {
  R.get('/dashboard', 'viewer', async (c) => {
    const y = yearOf(c), from = `${y}-01-01`, to = `${y}-12-31`;
    const [sales] = await c.db.query(
      `SELECT COALESCE(sum(${SIGN} * i.net_aed),0)::float8 AS sales_net, COALESCE(sum(${SIGN} * i.vat_aed),0)::float8 AS output_vat
         FROM invoices i WHERE i.company_id=$1 AND i.status NOT IN ${NOT_ISSUED} AND i.issue_date BETWEEN $2 AND $3`, [c.company_id, from, to]);
    const [exp] = await c.db.query(`SELECT COALESCE(sum(net),0)::float8 AS expenses_net, COALESCE(sum(vat),0)::float8 AS input_vat FROM expenses WHERE company_id=$1 AND spent_on BETWEEN $2 AND $3`, [c.company_id, from, to]);
    const [ar] = await c.db.query(
      `SELECT COALESCE(sum(bal * fx),0)::float8 AS receivable, COALESCE(sum(CASE WHEN due_date < $2::date THEN bal * fx ELSE 0 END),0)::float8 AS overdue FROM (
         SELECT i.fx_rate AS fx, i.due_date,
           i.total - COALESCE((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id),0)
                   - COALESCE((SELECT sum(cn.total) FROM invoices cn WHERE cn.original_invoice_id=i.id AND cn.doc_type='CREDIT_NOTE' AND cn.status NOT IN ${NOT_ISSUED}),0) AS bal
         FROM invoices i WHERE i.company_id=$1 AND i.doc_type='INVOICE' AND i.status NOT IN ${NOT_ISSUED}) t WHERE bal > 0.005`, [c.company_id, today()]);
    const counts = Object.fromEntries((await c.db.query('SELECT status, count(*)::int AS n FROM invoices WHERE company_id=$1 GROUP BY status', [c.company_id])).map((r) => [r.status, r.n]));
    const [co] = await c.db.query('SELECT trn, tin, legal_id, address_line, asp_onboarded, asp_provider FROM companies WHERE id=$1', [c.company_id]);
    const n = (k) => counts[k] || 0;
    return json({
      year: y, ...sales, ...exp, net_vat: Math.round((sales.output_vat - exp.input_vat) * 100) / 100,
      profit: Math.round((sales.sales_net - exp.expenses_net) * 100) / 100, ...ar,
      counts: { draft: n('DRAFT'), in_progress: n('SUBMITTED') + n('ASP_VALIDATED') + n('PEPPOL_ROUTED') + n('BUYER_DELIVERED') + n('FTA_REPORTED'),
        cleared: n('FTA_CLEARED'), rejected: n('ASP_REJECTED') + n('FTA_REJECTED') },
      setup: { company_details: !!(co.trn && co.tin && co.legal_id && co.address_line), asp: co.asp_provider === 'mock' ? 'mock' : co.asp_onboarded ? 'ready' : 'not onboarded' },
    });
  });

  R.get('/vat-summary', 'viewer', async (c) => {
    const y = yearOf(c), from = `${y}-01-01`, to = `${y}-12-31`;
    const nets = await c.db.query(
      `SELECT EXTRACT(MONTH FROM i.issue_date)::int AS m, l.vat_category AS cat, COALESCE(sum(${SIGN} * l.net * i.fx_rate),0)::float8 AS net
         FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id
        WHERE i.company_id=$1 AND i.status NOT IN ${NOT_ISSUED} AND i.issue_date BETWEEN $2 AND $3 GROUP BY 1,2`, [c.company_id, from, to]);
    const outv = await c.db.query(
      `SELECT EXTRACT(MONTH FROM i.issue_date)::int AS m, COALESCE(sum(${SIGN} * i.vat_aed),0)::float8 AS v FROM invoices i
        WHERE i.company_id=$1 AND i.status NOT IN ${NOT_ISSUED} AND i.issue_date BETWEEN $2 AND $3 GROUP BY 1`, [c.company_id, from, to]);
    const inv = await c.db.query(`SELECT EXTRACT(MONTH FROM spent_on)::int AS m, COALESCE(sum(vat),0)::float8 AS v FROM expenses WHERE company_id=$1 AND spent_on BETWEEN $2 AND $3 GROUP BY 1`, [c.company_id, from, to]);
    const r2 = (n) => Math.round(n * 100) / 100;
    const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, standard: 0, zero: 0, exempt: 0, out_of_scope: 0, output_vat: 0, input_vat: 0, net_vat: 0 }));
    const key = { Standard: 'standard', Zero: 'zero', Exempt: 'exempt', 'Out of scope': 'out_of_scope' };
    nets.forEach((r) => { months[r.m - 1][key[r.cat]] = r2(r.net); });
    outv.forEach((r) => { months[r.m - 1].output_vat = r2(r.v); });
    inv.forEach((r) => { months[r.m - 1].input_vat = r2(r.v); });
    months.forEach((m) => { m.net_vat = r2(m.output_vat - m.input_vat); });
    const quarters = [0, 1, 2, 3].map((q) => {
      const ms = months.slice(q * 3, q * 3 + 3), s = (k) => r2(ms.reduce((a, m) => a + m[k], 0));
      return { quarter: q + 1, standard: s('standard'), zero: s('zero'), exempt: s('exempt'), out_of_scope: s('out_of_scope'), output_vat: s('output_vat'), input_vat: s('input_vat'), net_vat: s('net_vat') };
    });
    return json({ year: y, months, quarters });
  });

  R.get('/audit', 'viewer', async (c) => {
    const limit = Math.min(500, Number(c.url.searchParams.get('limit')) || 100);
    return json(await c.db.query(`SELECT a.id, a.user_name, a.entity, a.entity_id, a.action, a.detail, a.at, i.number AS invoice_number FROM audit_log a
      LEFT JOIN invoices i ON a.entity='invoice' AND i.id::text = a.entity_id WHERE a.company_id=$1 ORDER BY a.id DESC LIMIT $2`, [c.company_id, limit]));
  });

  // R26: every rejection logged with invoice number, time, error code, message, HTTP status and ASP reference
  R.get('/rejections', 'viewer', async (c) => json(await c.db.query(
    `SELECT s.created_at, i.id AS invoice_id, i.number, s.outcome, s.error_code, s.error_message, s.http_status, s.asp_reference, s.attempt
       FROM submissions s JOIN invoices i ON i.id=s.invoice_id WHERE s.company_id=$1 AND s.outcome <> 'accepted' ORDER BY s.created_at DESC LIMIT 200`, [c.company_id])));

  // R24/R25 archive: the XML is the legal record
  R.get('/archive', 'viewer', async (c) => {
    const q = c.url.searchParams, from = q.get('from') || '1970-01-01', to = q.get('to') || '2999-12-31';
    return json(await c.db.query(
      `SELECT number, doc_type, status, issue_date::text AS issue_date, xml_sha256, xml FROM invoices
        WHERE company_id=$1 AND xml IS NOT NULL AND issue_date BETWEEN $2 AND $3 ORDER BY number LIMIT 1000`, [c.company_id, from, to]));
  });

  // Our own admin panel (module 16), protected by ADMIN_SECRET
  R.get('/admin/overview', null, async (c) => {
    const secret = c.env.ADMIN_SECRET;
    if (!secret || !timingSafeEqual(c.req.headers.get('x-admin-secret') || '', secret)) throw new HttpError(401, 'Access denied');
    const companies = await c.db.query(
      `SELECT co.id, co.name, co.trn, co.asp_provider, co.asp_onboarded, co.created_at,
         (SELECT count(*)::int FROM memberships m WHERE m.company_id=co.id) AS users,
         (SELECT count(*)::int FROM invoices i WHERE i.company_id=co.id AND i.number IS NOT NULL) AS invoices,
         (SELECT count(*)::int FROM invoices i WHERE i.company_id=co.id AND i.number IS NOT NULL AND i.issue_date >= date_trunc('month', now())::date) AS invoices_this_month,
         (SELECT count(*)::int FROM invoices i WHERE i.company_id=co.id AND i.status IN ('ASP_REJECTED','FTA_REJECTED')) AS rejected
       FROM companies co ORDER BY co.created_at DESC LIMIT 500`);
    const errors = await c.db.query(`SELECT s.created_at, co.name AS company, i.number, s.error_code, s.error_message FROM submissions s JOIN companies co ON co.id=s.company_id JOIN invoices i ON i.id=s.invoice_id WHERE s.outcome<>'accepted' ORDER BY s.created_at DESC LIMIT 50`);
    return json({ companies, errors });
  });
}
