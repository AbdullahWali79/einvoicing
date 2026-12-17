// ASP adapter layer (R14/R15, module 7 "build as adapter so a 2nd ASP can be added").
// Each adapter: send({xml, idempotencyKey, invoice}) -> {ok, messageId, status?} | {ok:false, rejected?, code, message, httpStatus}
//               poll({messageId, invoice, state}) -> {status, reason?}
// No ASP is chosen yet, so "mock" simulates the sandbox. Use "http" once an ASP gives API documents.

export const FLOW = ['SUBMITTED', 'ASP_VALIDATED', 'PEPPOL_ROUTED', 'BUYER_DELIVERED', 'FTA_REPORTED', 'FTA_CLEARED'];

const mock = {
  name: 'Mock ASP (simulation, nothing is sent to the FTA)',
  async send({ xml, idempotencyKey, invoice }) {
    if (!xml || !xml.includes('CustomizationID')) return { ok: false, rejected: true, code: 'ASP-001', message: 'Not a PINT AE document', httpStatus: 422 };
    if (/REJECT|FAIL/i.test(invoice.notes || '')) return { ok: false, rejected: true, code: 'PINT-AE-TEST', message: 'Rejected by mock ASP because the notes contain REJECT (test case T09)', httpStatus: 422 };
    if (/TIMEOUT/i.test(invoice.notes || '')) return { ok: false, code: 'TIMEOUT', message: 'Mock ASP timeout (test case T10)', httpStatus: 504 };
    return { ok: true, messageId: 'MOCK-' + idempotencyKey.slice(0, 12), httpStatus: 202 };
  },
  // Every poll moves the invoice one step along the flow, like a real ASP would over minutes.
  async poll({ invoice }) {
    const i = FLOW.indexOf(invoice.status);
    if (i < 0 || i === FLOW.length - 1) return { status: invoice.status };
    if (invoice.status === 'FTA_REPORTED' && /FTAREJECT/i.test(invoice.notes || '')) return { status: 'FTA_REJECTED', reason: 'FTA rejected the tax data (mock, notes contain FTAREJECT)' };
    return { status: FLOW[i + 1] };
  },
};

// Generic REST adapter. Endpoints/fields are placeholders until the chosen ASP sends its API documents.
const http = {
  name: 'Generic HTTP ASP',
  async send({ xml, idempotencyKey }, env) {
    if (!env.ASP_API_URL || !env.ASP_API_KEY) return { ok: false, code: 'CONFIG', message: 'ASP_API_URL / ASP_API_KEY are not set', httpStatus: 500 };
    const r = await fetch(`${env.ASP_API_URL}/invoices`, {
      method: 'POST',
      headers: { 'content-type': 'application/xml', authorization: `Bearer ${env.ASP_API_KEY}`, 'idempotency-key': idempotencyKey },
      body: xml,
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, messageId: body.id || body.messageId, httpStatus: r.status };
    return { ok: false, rejected: r.status >= 400 && r.status < 500 && r.status !== 429, code: body.code || String(r.status), message: body.message || r.statusText, httpStatus: r.status };
  },
  async poll({ invoice }, env) {
    const r = await fetch(`${env.ASP_API_URL}/invoices/${invoice.asp_message_id}`, { headers: { authorization: `Bearer ${env.ASP_API_KEY}` } });
    if (!r.ok) return { status: invoice.status };
    const b = await r.json();
    return { status: b.status || invoice.status, reason: b.reason };
  },
};

export const ADAPTERS = { mock, http };
export const getAdapter = (name) => ADAPTERS[name] || mock;
