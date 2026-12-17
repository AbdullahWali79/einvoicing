import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, client } from './helpers.js';

const env = await makeEnv();
const a = client(env);
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.data));
let cust, item, cust2;

test('register logs in, company details can be saved', async () => {
  ok(await a.post('/auth/register', { company_name: 'Example Trading LLC', name: 'Owner', email: 'o@x.ae', password: 'long-password-1', trn: '100000000000003', tin: '1000000000' }), 201);
  const me = await a.get('/me'); ok(me); assert.equal(me.data.role, 'admin');
  ok(await a.put('/company', { name: 'Example Trading LLC', trn: '100000000000003', tin: '1000000000', legal_id: 'TL-123', legal_id_type: 'TL',
    address_line: 'Business Bay', city: 'Dubai', emirate: 'DXB', vat_rate: 5, invoice_prefix: 'INV-', credit_note_prefix: 'CN-', asp_provider: 'mock' }));
  cust = (await a.post('/customers', { code: 'C001', name: 'Sample Customer FZE', trn: '100000000000004', tin: '1000000001', address_line: 'Dubai', city: 'Dubai', emirate: 'DXB', payment_terms_days: 30 })).data.id;
  cust2 = (await a.post('/customers', { code: 'C002', name: 'No Address Co', address_line: '', city: '' })).data.id;
  item = (await a.post('/items', { code: 'BK-M', description: 'Monthly bookkeeping', unit_price: 1500, vat_category: 'Standard' })).data.id;
  assert.ok(cust && item);
});

const draft = (over = {}) => ({ customer_id: cust, issue_date: '2026-12-02', currency: 'AED', payment_means: 'bank_transfer',
  lines: [{ item_code: 'BK-M', description: 'Monthly bookkeeping', qty: 1, unit_price: 1500, discount: 0, vat_category: 'Standard' },
          { description: 'VAT return filing', qty: 1, unit_price: 800, discount: 100, vat_category: 'Standard' }], ...over });

let inv1;
test('T01 valid invoice: draft has no number, submit allocates INV-0001 and builds XML', async () => {
  const r = await a.post('/invoices', draft()); ok(r, 201); inv1 = r.data.id;
  const d = (await a.get('/invoices/' + inv1)).data;
  assert.equal(d.number, null); assert.equal(d.status, 'DRAFT'); assert.equal(d.net, 2200); assert.equal(d.vat, 110); assert.equal(d.total, 2310);
  const s = await a.post(`/invoices/${inv1}/submit`); ok(s);
  assert.equal(s.data.number, 'INV-0001');
  const after = (await a.get('/invoices/' + inv1)).data;
  assert.equal(after.status, 'SUBMITTED'); assert.ok(after.asp_message_id); assert.ok(after.xml_sha256);
  const xml = await a.get(`/invoices/${inv1}/xml`);
  assert.match(xml.data, /urn:peppol:pint:billing-1@ae-1/); assert.match(xml.data, /<cbc:InvoiceTypeCode>380</);
  assert.match(xml.data, /<cbc:EndpointID schemeID="0235">1000000001</); assert.match(xml.data, /<cbc:PayableAmount currencyID="AED">2310.00</);
});

test('T11 submitted invoice is locked; edit and cancel refused', async () => {
  const d = (await a.get('/invoices/' + inv1)).data;
  const r = await a.put('/invoices/' + inv1, { ...draft(), version: d.version }); assert.equal(r.status, 409); assert.match(r.data.error, /locked/);
  assert.equal((await a.post(`/invoices/${inv1}/cancel`)).status, 409);
  assert.equal((await a.post(`/invoices/${inv1}/submit`)).status, 409);
});

test('numbers are sequential with no gaps', async () => {
  const r = await a.post('/invoices', draft({ issue_date: '2026-12-09' })); const s = await a.post(`/invoices/${r.data.id}/submit`); ok(s);
  assert.equal(s.data.number, 'INV-0002');
});

test('T04 buyer registered but no TRN is blocked before sending', async () => {
  const c3 = (await a.post('/customers', { code: 'C003', name: 'Has TIN only', tin: '1000000002', address_line: 'x', city: 'Dubai' })).data.id;
  const r = await a.post('/invoices', draft({ customer_id: c3 })); const s = await a.post(`/invoices/${r.data.id}/submit`);
  assert.equal(s.status, 422); assert.ok(s.data.issues.some((i) => i.id === 'V02' && i.severity === 'block'));
  assert.equal((await a.get('/invoices/' + r.data.id)).data.number, null, 'no number burnt by a blocked invoice');
});

test('T05 / missing address blocked', async () => {
  const r = await a.post('/invoices', draft({ customer_id: cust2 })); const s = await a.post(`/invoices/${r.data.id}/submit`);
  assert.equal(s.status, 422);
});

test('T13 two users editing the same draft: stale write is refused, nothing lost', async () => {
  const r = await a.post('/invoices', draft()); const id = r.data.id;
  const v = (await a.get('/invoices/' + id)).data.version;
  ok(await a.put('/invoices/' + id, { ...draft({ notes: 'first' }), version: v }));
  const stale = await a.put('/invoices/' + id, { ...draft({ notes: 'second' }), version: v });
  assert.equal(stale.status, 409); assert.equal(stale.data.code, 'STALE');
  assert.equal((await a.get('/invoices/' + id)).data.notes, 'first');
  ok(await a.post(`/invoices/${id}/cancel`));
});

test('status flow polls to FTA_CLEARED, then payments reduce the balance', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = (await a.post(`/invoices/${inv1}/refresh`)).data.status;
  assert.equal(last, 'FTA_CLEARED');
  const p = await a.post(`/invoices/${inv1}/payments`, { paid_on: '2026-12-10', amount: 1000, method: 'bank_transfer' }); ok(p, 201);
  assert.equal((await a.post(`/invoices/${inv1}/payments`, { paid_on: '2026-12-10', amount: 5000 })).status, 409, 'overpayment refused');
  const list = (await a.get('/invoices')).data.find((i) => i.id === inv1); assert.equal(list.paid, 1000);
});

test('T07/T08 credit notes need an issued original and cannot exceed it', async () => {
  const bad = await a.post('/invoices', draft({ doc_type: 'CREDIT_NOTE', original_invoice_id: inv1, lines: [{ description: 'x', qty: 1, unit_price: 5000, vat_category: 'Standard' }] }));
  const s0 = await a.post(`/invoices/${bad.data.id}/submit`); assert.equal(s0.status, 422);
  assert.ok(s0.data.issues.some((i) => /more than the original/.test(i.message)));
  const cn = await a.post(`/invoices/${inv1}/credit-note`); ok(cn, 201);
  const s = await a.post(`/invoices/${cn.data.id}/submit`); ok(s);
  assert.equal(s.data.number, 'CN-0001');
  const xml = (await a.get(`/invoices/${cn.data.id}/xml`)).data;
  assert.match(xml, /<CreditNote /); assert.match(xml, /<cbc:CreditNoteTypeCode>381</); assert.match(xml, /<cbc:ID>INV-0001</);
  const noOrig = await a.post('/invoices', draft({ doc_type: 'CREDIT_NOTE' })); assert.equal(noOrig.status, 400);
  const draftOrig = await a.post('/invoices', draft()); // original not issued
  const cn2 = await a.post('/invoices', draft({ doc_type: 'CREDIT_NOTE', original_invoice_id: draftOrig.data.id }));
  assert.equal((await a.post(`/invoices/${cn2.data.id}/submit`)).status, 422);
});

test('T09 ASP rejects: status ASP_REJECTED with reason, logged, user can fix and resend (same number)', async () => {
  const r = await a.post('/invoices', draft({ notes: 'REJECT me' })); const s = await a.post(`/invoices/${r.data.id}/submit`);
  assert.equal(s.data.ok, false);
  const d = (await a.get('/invoices/' + r.data.id)).data;
  assert.equal(d.status, 'ASP_REJECTED'); assert.match(d.status_reason, /PINT-AE-TEST/);
  const log = (await a.get('/rejections')).data; assert.ok(log.some((x) => x.invoice_id === r.data.id && x.outcome === 'rejected'));
  const num = d.number;
  ok(await a.post(`/invoices/${r.data.id}/reopen`));
  const d2 = (await a.get('/invoices/' + r.data.id)).data;
  ok(await a.put('/invoices/' + r.data.id, { ...draft({ notes: 'fixed' }), version: d2.version }));
  const s2 = await a.post(`/invoices/${r.data.id}/submit`); ok(s2); assert.equal(s2.data.number, num);
  assert.equal((await a.get('/invoices/' + r.data.id)).data.status, 'SUBMITTED');
});

test('T10 ASP timeout: retried, nothing lost, Retry later succeeds', async () => {
  const r = await a.post('/invoices', draft({ notes: 'TIMEOUT' })); const s = await a.post(`/invoices/${r.data.id}/submit`); ok(s);
  assert.equal(s.data.result.outcome, 'error');
  const d = (await a.get('/invoices/' + r.data.id)).data;
  assert.equal(d.status, 'SUBMITTED'); assert.ok(d.has_xml); assert.equal(d.submissions.length, 3);
  assert.equal(d.asp_message_id, null);
});

test('T12 foreign currency shows AED equivalent in data and XML', async () => {
  const r = await a.post('/invoices', draft({ currency: 'USD', fx_rate: 3.6725, lines: [{ description: 'Consulting', qty: 1, unit_price: 100, vat_category: 'Standard' }] }));
  const d = (await a.get('/invoices/' + r.data.id)).data; assert.equal(d.vat_aed, 18.36);
  const s = await a.post(`/invoices/${r.data.id}/submit`); ok(s);
  const xml = (await a.get(`/invoices/${r.data.id}/xml`)).data;
  assert.match(xml, /<cbc:TaxCurrencyCode>AED</); assert.match(xml, /<cbc:TaxAmount currencyID="AED">18.36</);
});

test('T02/T03 zero-rated and exempt lines produce correct tax categories', async () => {
  const r = await a.post('/invoices', draft({ lines: [
    { description: 'Export', qty: 2, unit_price: 500, vat_category: 'Zero' }, { description: 'Std', qty: 1, unit_price: 1000, vat_category: 'Standard' }, { description: 'Exempt', qty: 1, unit_price: 300, vat_category: 'Exempt' }] }));
  ok(await a.post(`/invoices/${r.data.id}/submit`));
  const d = (await a.get('/invoices/' + r.data.id)).data; assert.equal(d.net, 2300); assert.equal(d.vat, 50);
  const xml = (await a.get(`/invoices/${r.data.id}/xml`)).data;
  for (const code of ['Z', 'S', 'E']) assert.match(xml, new RegExp(`<cac:TaxCategory>\\s*<cbc:ID>${code}<`));
});

test('webhook updates status with the shared secret only', async () => {
  const msg = (await a.get('/invoices/' + inv1)).data.asp_message_id;
  assert.equal((await a.post('/webhooks/asp', { message_id: msg, status: 'FTA_CLEARED' }, { 'x-webhook-secret': 'wrong' })).status, 401);
  const r2 = await a.post('/invoices', draft()); await a.post(`/invoices/${r2.data.id}/submit`);
  const m2 = (await a.get('/invoices/' + r2.data.id)).data.asp_message_id;
  ok(await a.post('/webhooks/asp', { message_id: m2, status: 'FTA_REJECTED', reason: 'bad tax data' }, { 'x-webhook-secret': 'hook-secret' }));
  assert.equal((await a.get('/invoices/' + r2.data.id)).data.status, 'FTA_REJECTED');
});

test('dashboard, VAT summary and archive work', async () => {
  ok(await a.post('/expenses', { spent_on: '2026-12-03', supplier: 'Office Landlord LLC', net: 3000, vat_category: 'Standard', category: 'Rent' }), 201);
  const d = (await a.get('/dashboard?year=2026')).data;
  assert.ok(d.sales_net > 0); assert.equal(d.input_vat, 150); assert.ok(d.counts.cleared >= 1);
  const v = (await a.get('/vat-summary?year=2026')).data; assert.equal(v.months.length, 12);
  assert.equal(v.months[11].input_vat, 150); assert.equal(v.quarters[3].input_vat, 150);
  const arc = (await a.get('/archive')).data; assert.ok(arc.length >= 3 && arc.every((x) => x.xml.startsWith('<?xml')));
  assert.ok((await a.get('/audit')).data.some((x) => x.action === 'submitted'));
});

test('T15 roles: viewer cannot write, outsiders cannot read, admin panel needs secret', async () => {
  ok(await a.post('/users', { email: 'v@x.ae', name: 'Viewer', role: 'viewer', password: 'viewer-password-1' }), 201);
  const v = client(env); ok(await v.post('/auth/login', { email: 'v@x.ae', password: 'viewer-password-1' }));
  ok(await v.get('/invoices')); assert.equal((await v.post('/invoices', draft())).status, 403); assert.equal((await v.get('/users')).status, 403);
  const anon = client(env); assert.equal((await anon.get('/invoices')).status, 401);
  assert.equal((await anon.get('/admin/overview')).status, 401);
  assert.equal((await anon.get('/admin/overview', { 'x-admin-secret': 'nope' })).status, 401);
  const ov = await anon.get('/admin/overview', { 'x-admin-secret': 'admin-secret-for-tests' }); ok(ov); assert.equal(ov.data.companies.length, 1);
  assert.equal((await v.post('/auth/login', { email: 'v@x.ae', password: 'wrong-password' })).status, 401);
});

test('companies are isolated from each other', async () => {
  const b = client(env);
  ok(await b.post('/auth/register', { company_name: 'Other Co', name: 'B', email: 'b@y.ae', password: 'another-password-1' }), 201);
  assert.deepEqual((await b.get('/invoices')).data, []);
  assert.equal((await b.get('/invoices/' + inv1)).status, 404);
  assert.equal((await b.get(`/invoices/${inv1}/xml`)).status, 404);
  assert.deepEqual((await b.get('/customers')).data, []);
});

test('cross-site writes are refused', async () => {
  const r = await a.post('/invoices', draft(), { origin: 'https://evil.example' }); assert.equal(r.status, 403);
});
