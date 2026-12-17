import { e, money, price, parseCsv, toCsv, download, makeZip, todayUAE, STATUS, FLOW, badge, EMIRATES, VAT_CATS } from './lib.js';

const S = { me: null };
const app = document.getElementById('app');
let H = {}; // click handlers of the page on screen

// ---------- plumbing ----------
export function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, bad ? 6000 : 2800);
}
async function api(method, path, body, headers = {}) {
  const r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    if (r.status === 401 && path !== '/me' && !path.startsWith('/auth') && !path.startsWith('/admin')) { S.me = null; location.hash = '#/login'; }
    throw Object.assign(new Error(data.error || 'Request failed'), { status: r.status, data });
  }
  return data;
}
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-act]'); if (!t) return;
  const fn = H[t.dataset.act]; if (!fn) return;
  ev.preventDefault();
  if (t.disabled) return;
  const isBtn = t.tagName === 'BUTTON'; if (isBtn) t.disabled = true;
  try { await fn({ ...t.dataset }, t); } catch (err) { toast(err.message, true); } finally { if (isBtn && t.isConnected) t.disabled = false; }
});
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

function modal(html, wide) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (x) => { if (x.target === bg) close(); });
  document.body.appendChild(bg);
  return { el: bg.firstElementChild, close };
}
function fieldHtml(f, v) {
  const val = v ?? f.default ?? '';
  const id = 'f_' + f.name;
  let input;
  if (f.type === 'select') input = `<select id="${id}" name="${f.name}">${f.options.map((o) => { const [ov, ol] = Array.isArray(o) ? o : [o, o]; return `<option value="${e(ov)}" ${String(ov) === String(val) ? 'selected' : ''}>${e(ol)}</option>`; }).join('')}</select>`;
  else if (f.type === 'textarea') input = `<textarea id="${id}" name="${f.name}" rows="3">${e(val)}</textarea>`;
  else if (f.type === 'checkbox') return `<div class="f"><label class="chk"><input type="checkbox" id="${id}" name="${f.name}" ${val ? 'checked' : ''}> ${e(f.label)}</label></div>`;
  else input = `<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${e(val)}" ${f.step ? `step="${f.step}"` : ''} ${f.maxlength ? `maxlength="${f.maxlength}"` : ''} ${f.required ? 'required' : ''} ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''}>`;
  return `<div class="f"><label for="${id}">${e(f.label)}${f.required ? ' *' : ''}</label>${input}${f.hint ? `<div class="hint">${e(f.hint)}</div>` : ''}</div>`;
}
function formModal({ title, fields, values = {}, submit = 'Save', onSubmit, wide }) {
  const m = modal(`<h2>${e(title)}</h2><form><div class="fg">${fields.map((f) => fieldHtml(f, values[f.name])).join('')}</div><div class="msg bad" hidden></div><div class="row" style="margin-top:12px"><button class="pri" type="submit">${e(submit)}</button><button type="button" data-close>Cancel</button></div></form>`, wide);
  const form = m.el.querySelector('form'), err = m.el.querySelector('.msg');
  m.el.querySelector('[data-close]').onclick = m.close;
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const out = {};
    for (const f of fields) { const el = form.elements[f.name]; out[f.name] = f.type === 'checkbox' ? el.checked : el.value; }
    const btn = form.querySelector('[type=submit]'); btn.disabled = true; err.hidden = true;
    try { await onSubmit(out); m.close(); } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
  });
  return m;
}
const confirmBox = (text, okLabel = 'Yes') => new Promise((res) => {
  const m = modal(`<p>${e(text)}</p><div class="row"><button class="pri" data-y>${e(okLabel)}</button><button data-n>Cancel</button></div>`);
  m.el.querySelector('[data-y]').onclick = () => { m.close(); res(true); };
  m.el.querySelector('[data-n]').onclick = () => { m.close(); res(false); };
});
const canWrite = () => S.me && S.me.role !== 'viewer';
const isAdmin = () => S.me && S.me.role === 'admin';
const NOT_ISSUED = ['DRAFT', 'CANCELLED', 'ASP_REJECTED', 'FTA_REJECTED'];
const issuesHtml = (issues) => {
  const b = issues.filter((i) => i.severity === 'block'), w = issues.filter((i) => i.severity === 'warn');
  return (b.length ? `<div class="msg bad"><b>Must fix before sending (${b.length})</b><ul>${b.map((i) => `<li><span class="mono">${e(i.id)}</span> ${e(i.message)}</li>`).join('')}</ul></div>` : '')
    + (w.length ? `<div class="msg warn"><b>Check (${w.length})</b><ul>${w.map((i) => `<li><span class="mono">${e(i.id)}</span> ${e(i.message)}</li>`).join('')}</ul></div>` : '');
};
const badge2 = (o) => `<span class="badge ${o === 'accepted' ? 'b-ok' : o === 'rejected' ? 'b-bad' : 'b-warn'}">${e(o)}</span>`;

// ---------- shell ----------
const NAV = [
  ['Overview', [['dashboard', 'Dashboard']]],
  ['Sales', [['invoices', 'Invoices'], ['customers', 'Customers'], ['items', 'Items & services'], ['payments', 'Payments']]],
  ['Accounts', [['expenses', 'Expenses'], ['vat', 'VAT summary']]],
  ['Control', [['audit', 'Audit & rejections'], ['settings', 'Settings']]],
];
function shell(active, inner) {
  const nav = NAV.map(([sec, items]) => `<div class="sec">${sec}</div>` + items.map(([k, l]) => `<a href="#/${k}" class="${active === k ? 'on' : ''}">${e(l)}</a>`).join('')).join('');
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand"><i>✓</i> E-Invoicing</div>${nav}</aside>
    <div class="main"><div class="top"><div><b>${e(S.me.company.name)}</b> <span class="badge">${e(S.me.role)}</span></div>
    <div class="who">${S.me.companies.length > 1 ? `<select id="swc" style="width:auto">${S.me.companies.map((c) => `<option value="${c.id}" ${c.id === S.me.company.id ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>` : ''}
    <span>${e(S.me.user.name)}</span><button class="sm" data-act="logout">Log out</button></div></div>
    <div class="content">${inner}</div></div></div>`;
  const sw = document.getElementById('swc');
  if (sw) sw.onchange = async () => { await api('POST', '/auth/switch', { company_id: sw.value }); S.me = null; route(); };
}
const logout = async () => { await api('POST', '/auth/logout'); S.me = null; go('#/login'); };

// ---------- router ----------
const pages = {};
async function route() {
  H = { logout };
  const hash = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, qs] = hash.split('?'); const parts = path.split('/').filter(Boolean);
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  if (parts[0] === 'admin') return pages.admin();
  if (!S.me) {
    try { S.me = await api('GET', '/me'); } catch { return authPage(parts[0] === 'register' ? 'register' : 'login'); }
  }
  if (parts[0] === 'login' || parts[0] === 'register') return go('#/dashboard');
  const fn = pages[parts[0]] || pages.dashboard;
  try { await fn(parts.slice(1), query); } catch (err) { shell(parts[0], `<div class="msg bad">${e(err.message)}</div>`); }
}
window.addEventListener('hashchange', route);

// ---------- auth ----------
function authPage(mode) {
  const reg = mode === 'register';
  app.innerHTML = `<div class="auth"><div class="brand" style="color:var(--ink);padding-bottom:14px"><i style="color:#fff">✓</i> Clever Edge E-Invoicing</div><div class="card">
    <h2>${reg ? 'Create your company account' : 'Log in'}</h2><form id="af">
    ${reg ? `<div class="f"><label>Company name *</label><input name="company_name" required></div><div class="f"><label>Your name *</label><input name="name" required></div>` : ''}
    <div class="f"><label>Email *</label><input name="email" type="email" required autocomplete="username"></div>
    <div class="f"><label>Password * ${reg ? '(at least 10 characters)' : ''}</label><div class="pw"><input name="password" type="password" required autocomplete="${reg ? 'new-password' : 'current-password'}"><button type="button" class="pwt" aria-label="Show password">Show</button></div></div>
    ${reg ? `<div class="fg"><div class="f"><label>VAT TRN (15 digits)</label><input name="trn" maxlength="15" inputmode="numeric"></div><div class="f"><label>TIN (10 digits)</label><input name="tin" maxlength="10" inputmode="numeric"></div></div><div class="hint">You can add or change these later in Settings.</div>` : ''}
    <div class="msg bad" hidden></div><button class="pri" style="width:100%;justify-content:center;margin-top:10px">${reg ? 'Create account' : 'Log in'}</button></form>
    <p class="small muted" style="margin-top:14px">${reg ? 'Already have an account? <a href="#/login">Log in</a>' : 'New company? <a href="#/register">Create an account</a>'}</p></div>
    <div class="credit">Developed by <a href="https://weconnectinnovativesolutions.com/" target="_blank" rel="noopener">We Connect Innovative Solutions</a> and <b>CleverEdge</b></div></div>`;
  const f = document.getElementById('af'), err = f.querySelector('.msg');
  const pwt = f.querySelector('.pwt'), pwi = f.elements.password;
  pwt.onclick = () => { const show = pwi.type === 'password'; pwi.type = show ? 'text' : 'password'; pwt.textContent = show ? 'Hide' : 'Show'; pwt.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); };
  f.onsubmit = async (ev) => {
    ev.preventDefault(); const b = Object.fromEntries(new FormData(f)); err.hidden = true;
    try { await api('POST', reg ? '/auth/register' : '/auth/login', b); S.me = null; go('#/dashboard'); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
  };
}

// ---------- dashboard ----------
pages.dashboard = async () => {
  const year = new Date().getFullYear();
  const d = await api('GET', '/dashboard?year=' + year);
  const k = (l, v, s = '') => `<div class="card kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  const todo = [];
  if (!d.setup.company_details) todo.push(['Complete company details (TRN, TIN, trade licence, address)', '#/settings']);
  if (d.setup.asp === 'not onboarded') todo.push(['Finish ASP onboarding in Settings > ASP connection', '#/settings']);
  shell('dashboard', `<div class="head"><h1>Dashboard ${year}</h1><div class="row">${canWrite() ? '<button data-act="refreshAll">Refresh e-invoice statuses</button><a class="btn pri" href="#/invoices/new">New invoice</a>' : ''}</div></div>
    ${todo.length ? `<div class="msg warn"><b>Setup needed</b><ul>${todo.map(([t, h]) => `<li><a href="${h}">${e(t)}</a></li>`).join('')}</ul></div>` : ''}
    ${d.setup.asp === 'mock' ? `<div class="msg info">ASP mode: <b>simulation</b>. Invoices are checked and the XML is created, but nothing is sent to a real accredited service provider or to the FTA. Connect a real ASP in Settings.</div>` : ''}
    <div class="grid g4">${k('Sales (net of VAT)', money(d.sales_net, 'AED'), 'issued invoices less credit notes')}${k('Output VAT', money(d.output_vat, 'AED'))}${k('Input VAT', money(d.input_vat, 'AED'), 'from expenses')}${k('Net VAT payable / (refundable)', money(d.net_vat, 'AED'))}</div>
    <div class="grid g4">${k('Profit before tax', money(d.profit, 'AED'), 'sales less expenses, net of VAT')}${k('Owed by customers', money(d.receivable, 'AED'))}${k('Overdue', `<span style="color:${d.overdue > 0 ? 'var(--bad)' : 'inherit'}">${money(d.overdue, 'AED')}</span>`)}${k('Expenses (net)', money(d.expenses_net, 'AED'))}</div>
    <div class="card"><h2>E-invoice status</h2><div class="row">
      <a class="btn" href="#/invoices?status=DRAFT">Drafts <b>${d.counts.draft}</b></a><a class="btn" href="#/invoices?status=SUBMITTED">In progress <b>${d.counts.in_progress}</b></a>
      <a class="btn" href="#/invoices?status=FTA_CLEARED">Cleared <b>${d.counts.cleared}</b></a><a class="btn" href="#/audit">Rejected <b style="color:${d.counts.rejected ? 'var(--bad)' : 'inherit'}">${d.counts.rejected}</b></a></div></div>`);
  H.refreshAll = async () => { const r = await api('POST', '/invoices/refresh-all'); toast(`${r.checked} checked, ${r.changed} updated`); route(); };
};

// ---------- invoices list ----------
const F = { status: '', q: '', doc_type: '' };
pages.invoices = async (parts, query) => {
  if (parts[0] === 'new') return invoiceEdit(null, query);
  if (parts[0] && parts[1] === 'edit') return invoiceEdit(parts[0], query);
  if (parts[0]) return invoiceView(parts[0]);
  if (query.status !== undefined) F.status = query.status;
  const qs = new URLSearchParams(Object.entries(F).filter(([, v]) => v)).toString();
  const rows = await api('GET', '/invoices' + (qs ? '?' + qs : ''));
  shell('invoices', `<div class="head"><h1>Invoices</h1>${canWrite() ? '<a class="btn pri" href="#/invoices/new">New invoice</a>' : ''}</div>
    <div class="card"><div class="row" style="margin-bottom:12px"><input id="q" placeholder="Search number or customer" value="${e(F.q)}" style="max-width:260px">
      <select id="st" style="width:auto"><option value="">All statuses</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${F.status === k ? 'selected' : ''}>${v[0]}</option>`).join('')}</select>
      <select id="dt" style="width:auto"><option value="">Invoices and credit notes</option><option value="INVOICE" ${F.doc_type === 'INVOICE' ? 'selected' : ''}>Invoices</option><option value="CREDIT_NOTE" ${F.doc_type === 'CREDIT_NOTE' ? 'selected' : ''}>Credit notes</option></select></div>
    <div class="scroll"><table><thead><tr><th>Number</th><th>Date</th><th>Customer</th><th>Status</th><th class="n">Total</th><th class="n">Balance</th></tr></thead><tbody>
    ${rows.map((r) => { const bal = r.doc_type === 'INVOICE' && !NOT_ISSUED.includes(r.status) ? r.total - r.paid - r.credited : null;
      return `<tr class="click" data-act="open" data-id="${r.id}"><td><b>${e(r.number || 'Draft')}</b> ${r.doc_type === 'CREDIT_NOTE' ? '<span class="badge b-warn">Credit note</span>' : ''}</td><td>${e(r.issue_date)}</td><td>${e(r.customer_name)}</td><td>${badge(r.status)}</td><td class="n">${money(r.total, r.currency)}</td><td class="n">${bal == null ? '' : money(bal, r.currency)}</td></tr>`; }).join('') || '<tr><td colspan="6" class="empty">No invoices yet</td></tr>'}
    </tbody></table></div></div>`);
  H.open = ({ id }) => go('#/invoices/' + id);
  let tm; const reload = () => { F.q = document.getElementById('q').value; F.status = document.getElementById('st').value; F.doc_type = document.getElementById('dt').value; route(); };
  document.getElementById('q').oninput = () => { clearTimeout(tm); tm = setTimeout(reload, 350); };
  document.getElementById('st').onchange = document.getElementById('dt').onchange = reload;
};

// ---------- invoice editor ----------
async function invoiceEdit(id, query) {
  if (!canWrite()) return go('#/invoices');
  const [customers, items, company] = await Promise.all([api('GET', '/customers'), api('GET', '/items'), api('GET', '/company')]);
  let inv = { doc_type: query.cn ? 'CREDIT_NOTE' : 'INVOICE', customer_id: '', issue_date: todayUAE(), due_date: '', currency: 'AED', fx_rate: 1, payment_means: 'bank_transfer',
    flag_free_zone: false, flag_deemed_supply: false, flag_margin_scheme: false, notes: '', original_invoice_id: query.cn || '', lines: [{ item_code: '', description: '', qty: 1, unit_price: 0, discount: 0, vat_category: 'Standard', unit_code: 'C62' }], version: 0 };
  if (id) {
    inv = await api('GET', '/invoices/' + id);
    if (inv.status !== 'DRAFT') { toast('This invoice is locked. Use a credit note to correct it.', true); return go('#/invoices/' + id); }
  }
  if (!customers.length) return shell('invoices', `<div class="msg warn">Add a customer first. <a href="#/customers">Go to customers</a></div>`);
  const issued = inv.doc_type === 'CREDIT_NOTE' ? (await api('GET', '/invoices?doc_type=INVOICE')).filter((x) => x.number && !NOT_ISSUED.includes(x.status)) : [];
  const cur = ['AED', 'USD', 'EUR', 'GBP', 'SAR', 'INR', 'PKR'];
  shell('invoices', `<div class="head"><h1>${id ? 'Edit draft' : 'New'} ${inv.doc_type === 'CREDIT_NOTE' ? 'credit note' : 'invoice'}</h1></div><div id="ierr"></div>
    <div class="card"><div class="fg">
      <div class="f"><label>Customer *</label><select id="customer">${customers.map((c) => `<option value="${c.id}" ${c.id === inv.customer_id ? 'selected' : ''}>${e(c.code)} - ${e(c.name)}</option>`).join('')}</select></div>
      <div class="f"><label>Issue date *</label><input id="issue" type="date" value="${e(inv.issue_date)}"></div>
      <div class="f"><label>Due date</label><input id="due" type="date" value="${e(inv.due_date || '')}"><div class="hint">Empty = customer payment terms</div></div>
      <div class="f"><label>Currency</label><select id="cur">${cur.map((c) => `<option ${c === inv.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="f" id="fxw"><label>Rate to AED *</label><input id="fx" type="number" step="0.000001" value="${e(inv.fx_rate)}"></div>
      <div class="f"><label>Payment method</label><select id="pm">${[['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['cheque', 'Cheque'], ['card', 'Card']].map(([v, l]) => `<option value="${v}" ${inv.payment_means === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${inv.doc_type === 'CREDIT_NOTE' ? `<div class="f"><label>Original invoice *</label><select id="orig"><option value="">Select...</option>${issued.map((o) => `<option value="${o.id}" ${o.id === inv.original_invoice_id ? 'selected' : ''}>${e(o.number)} - ${e(o.customer_name)} (${money(o.total, o.currency)})</option>`).join('')}</select></div>` : ''}
    </div>
    <div class="row" style="margin-top:6px"><label class="chk"><input type="checkbox" id="f1" ${inv.flag_free_zone ? 'checked' : ''}> Free zone supply</label><label class="chk"><input type="checkbox" id="f2" ${inv.flag_deemed_supply ? 'checked' : ''}> Deemed supply</label><label class="chk"><input type="checkbox" id="f3" ${inv.flag_margin_scheme ? 'checked' : ''}> Margin scheme</label></div></div>
    <div class="card"><h2>Lines</h2><div class="scroll"><table class="lines"><thead><tr><th style="width:150px">Item</th><th>Description *</th><th style="width:80px">Qty</th><th style="width:110px">Unit price</th><th style="width:100px">Discount</th><th style="width:130px">VAT</th><th class="n" style="width:110px">Net</th><th></th></tr></thead><tbody id="lines"></tbody></table></div>
      <button data-act="addLine" style="margin-top:8px">+ Add line</button>
      <div class="totals" id="tot" style="margin-top:12px"></div></div>
    <div class="card"><div class="f"><label>Notes (printed on the invoice)</label><textarea id="notes" rows="2">${e(inv.notes || '')}</textarea></div></div>
    <div class="row"><button class="pri" data-act="save">Save draft</button><a class="btn" href="#/invoices${id ? '/' + id : ''}">Cancel</a></div>`);
  const lines = inv.lines.map((l) => ({ ...l }));
  const rate = company.vat_rate;
  const draw = () => {
    const cuSel = document.getElementById('cur').value;
    document.getElementById('fxw').style.display = cuSel === 'AED' ? 'none' : '';
    document.getElementById('lines').innerHTML = lines.map((l, i) => `<tr data-i="${i}">
      <td><select data-k="item_code"><option value="">-</option>${items.map((it) => `<option value="${e(it.code)}" ${it.code === l.item_code ? 'selected' : ''}>${e(it.code)}</option>`).join('')}</select></td>
      <td><input data-k="description" value="${e(l.description)}"></td><td><input data-k="qty" type="number" step="any" value="${e(l.qty)}"></td>
      <td><input data-k="unit_price" type="number" step="any" value="${e(l.unit_price)}"></td><td><input data-k="discount" type="number" step="any" value="${e(l.discount || 0)}"></td>
      <td><select data-k="vat_category">${VAT_CATS.map((v) => `<option ${v === l.vat_category ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td class="n" data-net>0.00</td><td><button class="sm dan" data-act="delLine" data-i="${i}" title="Remove">✕</button></td></tr>`).join('');
    totals();
  };
  const totals = () => {
    const p = price(lines, rate), cu = document.getElementById('cur').value;
    document.querySelectorAll('#lines tr').forEach((tr, i) => { tr.querySelector('[data-net]').textContent = money(p.lines[i].net); });
    document.getElementById('tot').innerHTML = `<div><span>Net</span><span>${money(p.net, cu)}</span></div>${p.breakdown.map((b) => `<div class="muted small"><span>${e(b.cat)} ${b.rate}% on ${money(b.taxable)}</span><span>${money(b.tax)}</span></div>`).join('')}<div><span>VAT</span><span>${money(p.vat, cu)}</span></div><div class="big"><span>Total</span><span>${money(p.total, cu)}</span></div>`;
  };
  const onLineChange = (ev) => {
    const tr = ev.target.closest('tr'); if (!tr || !ev.target.dataset.k) return;
    const l = lines[+tr.dataset.i], k = ev.target.dataset.k; l[k] = ev.target.value;
    if (k === 'item_code') { const it = items.find((x) => x.code === ev.target.value); if (it) { Object.assign(l, { description: it.description, unit_price: it.unit_price, vat_category: it.vat_category, unit_code: it.unit_code }); draw(); return; } }
    totals();
  };
  document.getElementById('lines').addEventListener('input', onLineChange);
  document.getElementById('lines').addEventListener('change', onLineChange);
  document.getElementById('cur').onchange = draw;
  H.addLine = () => { lines.push({ item_code: '', description: '', qty: 1, unit_price: 0, discount: 0, vat_category: 'Standard', unit_code: 'C62' }); draw(); };
  H.delLine = ({ i }) => { lines.splice(+i, 1); draw(); };
  H.save = async () => {
    const g = (x) => document.getElementById(x);
    const body = { doc_type: inv.doc_type, customer_id: g('customer').value, issue_date: g('issue').value, due_date: g('due').value || null, currency: g('cur').value, fx_rate: g('fx').value,
      payment_means: g('pm').value, flag_free_zone: g('f1').checked, flag_deemed_supply: g('f2').checked, flag_margin_scheme: g('f3').checked, notes: g('notes').value,
      original_invoice_id: g('orig')?.value || null, lines, version: inv.version };
    try {
      const r = id ? await api('PUT', '/invoices/' + id, body) : await api('POST', '/invoices', body);
      toast('Draft saved'); go('#/invoices/' + (id || r.id));
    } catch (x) { document.getElementById('ierr').innerHTML = `<div class="msg bad">${e(x.message)}</div>`; window.scrollTo(0, 0); }
  };
  draw();
}

// ---------- invoice view ----------
async function invoiceView(id) {
  const inv = await api('GET', '/invoices/' + id);
  const cu = inv.currency, w = canWrite(), st = inv.status;
  const idx = FLOW.indexOf(st), rejected = st === 'ASP_REJECTED' || st === 'FTA_REJECTED';
  const issuedOk = !NOT_ISSUED.includes(st);
  const paid = inv.payments.reduce((a, p) => a + p.amount, 0), credited = inv.credit_notes.filter((c) => !NOT_ISSUED.includes(c.status)).reduce((a, c) => a + c.total, 0);
  const balance = Math.round((inv.total - paid - credited) * 100) / 100;
  const steps = FLOW.map((s, i) => `<div class="step ${rejected ? '' : i < idx ? 'done' : i === idx ? (s === 'FTA_CLEARED' ? 'done' : 'now') : ''}">${e(STATUS[s][0])}</div>`).join('');
  const inFlight = ['SUBMITTED', 'ASP_VALIDATED', 'PEPPOL_ROUTED', 'BUYER_DELIVERED', 'FTA_REPORTED'].includes(st);
  shell('invoices', `<div class="head"><div><a href="#/invoices" class="small">← Invoices</a><h1>${e(inv.number || (inv.doc_type === 'CREDIT_NOTE' ? 'New credit note' : 'New invoice'))} ${inv.doc_type === 'CREDIT_NOTE' ? '<span class="badge b-warn">Credit note</span>' : ''} ${badge(st)}</h1></div>
    <div class="row">
      ${w && st === 'DRAFT' ? `<a class="btn" href="#/invoices/${id}/edit">Edit</a><button class="pri" data-act="submit">Validate &amp; send</button><button class="dan" data-act="cancel">Cancel draft</button>` : ''}
      ${w && st === 'SUBMITTED' && !inv.asp_message_id ? '<button class="pri" data-act="retry">Retry sending</button>' : ''}
      ${w && inFlight && inv.asp_message_id ? '<button data-act="refresh">Check status</button>' : ''}
      ${w && st === 'ASP_REJECTED' ? '<button class="pri" data-act="reopen">Fix and resend</button>' : ''}
      ${w && issuedOk && inv.doc_type === 'INVOICE' ? '<button data-act="creditNote">Create credit note</button>' : ''}
      ${inv.number ? '<button data-act="print">Print / PDF copy</button>' : ''}${inv.has_xml ? `<button data-act="viewXml">View XML</button><a class="btn" href="/api/invoices/${id}/xml">Download XML</a>` : ''}</div></div>
    ${inv.status_reason ? `<div class="msg ${rejected ? 'bad' : 'warn'}"><b>${rejected ? 'Rejected' : 'Notice'}:</b> ${e(inv.status_reason)}</div>` : ''}
    ${st === 'DRAFT' ? issuesHtml(inv.issues) : ''}
    ${st !== 'DRAFT' && st !== 'CANCELLED' ? `<div class="card"><h3>Status</h3><div class="steps">${steps}</div>${rejected ? `<div class="steps"><div class="step bad">${e(STATUS[st][0])}</div></div>` : ''}<div class="small muted" style="margin-top:6px">ASP reference: <span class="mono">${e(inv.asp_message_id || 'not yet sent')}</span> · XML SHA-256: <span class="mono">${e((inv.xml_sha256 || '').slice(0, 16))}…</span></div>${st !== 'FTA_CLEARED' && issuedOk ? '<div class="small muted">Payments are best posted after the final status "Cleared".</div>' : ''}</div>` : ''}
    <div class="grid g2"><div class="card"><h3>Customer</h3><b>${e(inv.customer.name)}</b><div class="small muted">${e(inv.customer.address_line || '')} ${e(inv.customer.city || '')}<br>TRN ${e(inv.customer.trn || '-')} · e-address ${e(inv.customer.electronic_address || '-')}</div></div>
    <div class="card"><h3>Details</h3><div class="small">Issue date: <b>${e(inv.issue_date)}</b> · Due: <b>${e(inv.due_date || '-')}</b><br>Currency: <b>${e(cu)}</b>${cu !== 'AED' ? ` (rate ${inv.fx_rate})` : ''}${inv.original ? `<br>Original invoice: <a href="#/invoices/${inv.original.id}">${e(inv.original.number)}</a>` : ''}
    ${[inv.flag_free_zone && 'Free zone', inv.flag_deemed_supply && 'Deemed supply', inv.flag_margin_scheme && 'Margin scheme'].filter(Boolean).map((f) => `<br><span class="badge">${f}</span>`).join('')}</div></div></div>
    <div class="card"><div class="scroll"><table><thead><tr><th>#</th><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">Discount</th><th>VAT</th><th class="n">Net</th><th class="n">VAT</th><th class="n">Total</th></tr></thead><tbody>
    ${inv.lines.map((l) => `<tr><td>${l.line_no}</td><td>${e(l.description)}</td><td class="n">${l.qty}</td><td class="n">${money(l.unit_price)}</td><td class="n">${money(l.discount)}</td><td>${e(l.vat_category)} ${l.vat_rate}%</td><td class="n">${money(l.net)}</td><td class="n">${money(l.vat)}</td><td class="n">${money(l.total)}</td></tr>`).join('')}</tbody></table></div>
    <div class="totals" style="margin-top:12px"><div><span>Net</span><span>${money(inv.net, cu)}</span></div>${inv.breakdown.map((b) => `<div class="muted small"><span>${e(b.vat_category)} ${b.vat_rate}% on ${money(b.taxable)}</span><span>${money(b.tax)}</span></div>`).join('')}<div><span>VAT</span><span>${money(inv.vat, cu)}</span></div><div class="big"><span>Total</span><span>${money(inv.total, cu)}</span></div>
    ${cu !== 'AED' ? `<div class="muted small"><span>VAT in AED</span><span>${money(inv.vat_aed, 'AED')}</span></div><div class="muted small"><span>Total in AED</span><span>${money(inv.total_aed, 'AED')}</span></div>` : ''}</div>
    ${inv.notes ? `<div class="small muted" style="margin-top:10px">Notes: ${e(inv.notes)}</div>` : ''}</div>
    ${inv.doc_type === 'INVOICE' && issuedOk ? `<div class="card"><div class="head" style="margin:0 0 8px"><h2 style="margin:0">Payments</h2>${w && balance > 0.004 ? '<button class="sm" data-act="addPay">Record payment</button>' : ''}</div>
      <div class="small">Paid <b>${money(paid, cu)}</b> · Credited <b>${money(credited, cu)}</b> · Balance <b>${money(balance, cu)}</b></div>
      ${inv.payments.length ? `<table><tbody>${inv.payments.map((p) => `<tr><td>${e(p.paid_on)}</td><td>${e(p.method)}</td><td>${e(p.reference || '')}</td><td class="n">${money(p.amount, cu)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${inv.credit_notes.length ? `<div class="small" style="margin-top:8px">Credit notes: ${inv.credit_notes.map((c) => `<a href="#/invoices/${c.id}">${e(c.number || 'draft')}</a> (${money(c.total)})`).join(', ')}</div>` : ''}</div>` : ''}
    ${inv.submissions.length ? `<div class="card scroll"><h3>ASP submissions</h3><table><thead><tr><th>Time</th><th>Try</th><th>Result</th><th>HTTP</th><th>Reference / error</th></tr></thead><tbody>${inv.submissions.map((s) => `<tr><td>${new Date(s.created_at).toLocaleString()}</td><td>${s.attempt}</td><td>${badge2(s.outcome)}</td><td>${s.http_status ?? ''}</td><td class="small">${e(s.asp_reference || '')} ${e(s.error_code || '')} ${e(s.error_message || '')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="card scroll"><h3>History</h3><table><tbody>${inv.history.map((h) => `<tr><td class="small muted" style="width:170px">${new Date(h.at).toLocaleString()}</td><td style="width:140px">${e(h.user_name)}</td><td>${e(h.action.replace(/_/g, ' '))} <span class="small muted">${h.detail?.reason ? e(h.detail.reason) : h.detail?.number ? e(h.detail.number) : ''}</span></td></tr>`).join('')}</tbody></table></div>`);
  const reload = () => route();
  H.cancel = async () => { if (await confirmBox('Cancel this draft?', 'Cancel draft')) { await api('POST', `/invoices/${id}/cancel`); toast('Draft cancelled'); reload(); } };
  H.submit = async () => {
    if (!(await confirmBox('Validate and send this invoice? After sending it is locked. Corrections need a credit note.', 'Send'))) return;
    try {
      const r = await api('POST', `/invoices/${id}/submit`);
      toast(r.result.outcome === 'accepted' ? `Sent as ${r.number}` : r.result.outcome === 'rejected' ? 'Rejected: ' + r.result.reason : r.result.reason, r.result.outcome !== 'accepted');
    } catch (x) { if (x.data?.issues) toast('Fix the errors shown on this page', true); else throw x; }
    reload();
  };
  H.retry = async () => { const r = await api('POST', `/invoices/${id}/retry`); toast(r.result.outcome === 'accepted' ? 'Sent' : r.result.reason, r.result.outcome !== 'accepted'); reload(); };
  H.refresh = async () => { const r = await api('POST', `/invoices/${id}/refresh`); toast(r.changed ? 'Status: ' + STATUS[r.status][0] : 'No change yet'); reload(); };
  H.reopen = async () => { await api('POST', `/invoices/${id}/reopen`); go(`#/invoices/${id}/edit`); };
  H.creditNote = async () => { const r = await api('POST', `/invoices/${id}/credit-note`); toast('Credit note draft created. Reduce the lines if the credit is partial.'); go(`#/invoices/${r.id}/edit`); };
  H.viewXml = async () => { const x = await (await fetch(`/api/invoices/${id}/xml`)).text(); const m = modal(`<h2>${e(inv.number)} (PINT AE XML)</h2><pre class="xml">${e(x)}</pre><button data-c>Close</button>`, true); m.el.querySelector('[data-c]').onclick = m.close; };
  H.print = () => printInvoice(inv);
  H.addPay = () => formModal({ title: 'Record payment', fields: [
    { name: 'paid_on', label: 'Date', type: 'date', required: true, default: todayUAE() }, { name: 'amount', label: 'Amount (' + cu + ')', type: 'number', step: '0.01', required: true, default: balance.toFixed(2) },
    { name: 'method', label: 'Method', type: 'select', options: [['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['cheque', 'Cheque'], ['card', 'Card']] }, { name: 'reference', label: 'Reference' }],
    onSubmit: async (v) => { await api('POST', `/invoices/${id}/payments`, v); toast('Payment recorded'); reload(); } });
}

function printInvoice(inv) {
  const co = inv.company, cu = inv.customer, c = inv.currency, doc = inv.doc_type === 'CREDIT_NOTE' ? 'Credit Note' : 'Tax Invoice';
  const win = window.open('', '_blank'); if (!win) { toast('Allow pop-ups to print', true); return; }
  win.document.write(`<!doctype html><title>${e(inv.number)}</title><style>body{font:13px system-ui,Arial;margin:28px;color:#111}h1{margin:0;font-size:24px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{padding:6px 8px;border-bottom:1px solid #ddd;text-align:left}th{background:#f3f5f7;font-size:11px;text-transform:uppercase}.n{text-align:right}.two{display:flex;gap:40px;margin-top:18px}.two>div{flex:1}.tot{margin-left:auto;width:300px}.tot div{display:flex;justify-content:space-between;padding:3px 0}.tot .b{font-weight:700;border-top:2px solid #111;font-size:15px}.foot{margin-top:30px;color:#666;font-size:11px}</style>
  <div style="display:flex;justify-content:space-between"><div><h1>${doc}</h1><div>No. <b>${e(inv.number)}</b></div><div>Date ${e(inv.issue_date)}${inv.due_date ? ' · Due ' + e(inv.due_date) : ''}</div>${inv.original ? `<div>Against invoice ${e(inv.original.number)}</div>` : ''}</div>
  <div style="text-align:right"><b style="font-size:16px">${e(co.name)}</b><br>${e(co.address_line || '')}, ${e(co.city || '')}, ${e(EMIRATES[co.emirate] || co.emirate)}, UAE<br>TRN ${e(co.trn || '')}<br>${e(co.email || '')} ${e(co.phone || '')}</div></div>
  <div class="two"><div><b>Bill to</b><br>${e(cu.name)}<br>${e(cu.address_line || '')}, ${e(cu.city || '')}<br>TRN ${e(cu.trn || '-')}</div><div><b>Payment</b><br>${e(inv.payment_means.replace('_', ' '))}<br>${e(co.bank_details || '').replace(/\n/g, '<br>')}</div></div>
  <table><thead><tr><th>#</th><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">Discount</th><th class="n">VAT</th><th class="n">Net</th></tr></thead><tbody>${inv.lines.map((l) => `<tr><td>${l.line_no}</td><td>${e(l.description)}</td><td class="n">${l.qty}</td><td class="n">${money(l.unit_price)}</td><td class="n">${money(l.discount)}</td><td class="n">${l.vat_rate}%</td><td class="n">${money(l.net)}</td></tr>`).join('')}</tbody></table>
  <div class="tot"><div><span>Net</span><span>${money(inv.net, c)}</span></div>${inv.breakdown.map((b) => `<div style="color:#666"><span>${e(b.vat_category)} ${b.vat_rate}%</span><span>${money(b.tax)}</span></div>`).join('')}<div><span>VAT</span><span>${money(inv.vat, c)}</span></div><div class="b"><span>Total</span><span>${money(inv.total, c)}</span></div>${c !== 'AED' ? `<div style="color:#666"><span>VAT in AED</span><span>${money(inv.vat_aed, 'AED')}</span></div>` : ''}</div>
  ${inv.notes ? `<p>${e(inv.notes)}</p>` : ''}<div class="foot">Human-readable copy. The legal e-invoice is the structured XML record (SHA-256 ${e((inv.xml_sha256 || '').slice(0, 16))}).</div>`);
  win.document.close();
  setTimeout(() => win.print(), 400);
}

// ---------- customers & items ----------
const custFields = [
  { name: 'code', label: 'Customer ID', required: true }, { name: 'name', label: 'Legal name (as registered)', required: true },
  { name: 'trn', label: 'TRN (15 digits)', maxlength: 15 }, { name: 'tin', label: 'TIN (10 digits)', maxlength: 10, hint: 'First 10 digits of the corporate tax number' },
  { name: 'electronic_address', label: 'Electronic address', hint: 'Normally the TIN. Empty = TIN' }, { name: 'address_line', label: 'Street / address' }, { name: 'city', label: 'City' },
  { name: 'emirate', label: 'Emirate', type: 'select', options: [['', '-'], ...Object.entries(EMIRATES)] }, { name: 'country', label: 'Country (2 letters)', default: 'AE', maxlength: 2 },
  { name: 'email', label: 'Email', type: 'email' }, { name: 'payment_terms_days', label: 'Payment terms (days)', type: 'number', default: 30 }];
pages.customers = async () => {
  const rows = await api('GET', '/customers'), w = canWrite();
  shell('customers', `<div class="head"><h1>Customers</h1>${w ? '<div class="row"><button data-act="imp">Import CSV</button><button class="pri" data-act="add">Add customer</button></div>' : ''}</div>
    <div class="card scroll"><table><thead><tr><th>ID</th><th>Name</th><th>TRN</th><th>Electronic address</th><th>City</th><th class="n">Terms</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${e(r.code)}</td><td>${e(r.name)}</td><td>${e(r.trn || '')}</td><td>${e(r.electronic_address || '')}</td><td>${e(r.city || '')}</td><td class="n">${r.payment_terms_days}d</td><td class="right">${w ? `<button class="sm" data-act="edit" data-id="${r.id}">Edit</button> <button class="sm dan" data-act="del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No customers yet</td></tr>'}</tbody></table></div>`);
  const form = (title, values, fn) => formModal({ title, fields: custFields, values, wide: true, onSubmit: async (v) => { await fn(v); toast('Saved'); route(); } });
  H.add = () => form('Add customer', { code: 'C' + String(rows.length + 1).padStart(3, '0') }, (v) => api('POST', '/customers', v));
  H.edit = ({ id }) => form('Edit customer', rows.find((r) => r.id === id), (v) => api('PUT', '/customers/' + id, v));
  H.del = async ({ id }) => { if (await confirmBox('Delete this customer?', 'Delete')) { await api('DELETE', '/customers/' + id); route(); } };
  H.imp = () => importCsv('/customers/import', 'customer_id, name, trn, tin, electronic_address, address, city, emirate, country, email, payment_terms',
    (r) => ({ code: r.customer_id || r.code || r.id, name: r.name || r.customer_name, trn: r.trn || r.customer_trn, tin: r.tin, electronic_address: r.electronic_address, address_line: r.address || r.address_line, city: r.city, emirate: r.emirate, country: r.country || 'AE', email: r.email, payment_terms_days: r.payment_terms || r.payment_terms_days || 30 }));
};
pages.items = async () => {
  const rows = await api('GET', '/items'), w = canWrite();
  const fields = [{ name: 'code', label: 'Item code', required: true }, { name: 'description', label: 'Description', required: true }, { name: 'unit_price', label: 'Default unit price (AED)', type: 'number', step: '0.01', default: 0 },
    { name: 'vat_category', label: 'VAT category', type: 'select', options: VAT_CATS }, { name: 'unit_code', label: 'Unit code', default: 'C62', hint: 'C62 = piece, HUR = hour, DAY = day' }];
  shell('items', `<div class="head"><h1>Items &amp; services</h1>${w ? '<div class="row"><button data-act="imp">Import CSV</button><button class="pri" data-act="add">Add item</button></div>' : ''}</div>
    <div class="card scroll"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Price</th><th>VAT</th><th>Unit</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${e(r.code)}</td><td>${e(r.description)}</td><td class="n">${money(r.unit_price)}</td><td>${e(r.vat_category)}</td><td>${e(r.unit_code)}</td><td class="right">${w ? `<button class="sm" data-act="edit" data-id="${r.id}">Edit</button> <button class="sm dan" data-act="del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No items yet</td></tr>'}</tbody></table></div>`);
  const form = (title, values, fn) => formModal({ title, fields, values, onSubmit: async (v) => { await fn(v); toast('Saved'); route(); } });
  H.add = () => form('Add item', {}, (v) => api('POST', '/items', v));
  H.edit = ({ id }) => form('Edit item', rows.find((r) => r.id === id), (v) => api('PUT', '/items/' + id, v));
  H.del = async ({ id }) => { if (await confirmBox('Delete this item?', 'Delete')) { await api('DELETE', '/items/' + id); route(); } };
  H.imp = () => importCsv('/items/import', 'item_code, description, default_unit_price, vat_category',
    (r) => ({ code: r.item_code || r.code, description: r.description, unit_price: r.default_unit_price_aed || r.default_unit_price || r.unit_price || r.price || 0, vat_category: r.vat_category || 'Standard', unit_code: r.unit_code || 'C62' }));
};
function importCsv(path, cols, map) {
  const m = modal(`<h2>Import from CSV</h2><p class="small muted">First row must be column names: ${e(cols)}. You can export your Excel sheet as CSV.</p><input type="file" accept=".csv,text/csv"><div class="msg" hidden></div><div class="row" style="margin-top:12px"><button data-c>Close</button></div>`);
  m.el.querySelector('[data-c]').onclick = m.close;
  m.el.querySelector('input').onchange = async (ev) => {
    const out = m.el.querySelector('.msg'); out.hidden = false; out.className = 'msg info'; out.textContent = 'Importing…';
    try {
      const rows = parseCsv(await ev.target.files[0].text()).map(map);
      const r = await api('POST', path, { rows });
      out.className = 'msg ' + (r.errors.length ? 'warn' : 'ok'); out.innerHTML = `${r.imported} imported.` + (r.errors.length ? `<ul>${r.errors.slice(0, 8).map((x) => `<li>${e(x)}</li>`).join('')}</ul>` : '');
      route();
    } catch (x) { out.className = 'msg bad'; out.textContent = x.message; }
  };
}

// ---------- payments, expenses ----------
pages.payments = async () => {
  const rows = await api('GET', '/payments');
  shell('payments', `<div class="head"><h1>Payments received</h1></div><div class="card scroll"><div class="small muted" style="margin-bottom:8px">Record a payment from the invoice page.</div><table><thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>Method</th><th>Reference</th><th class="n">Amount</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${e(r.paid_on)}</td><td><a href="#/invoices/${r.invoice_id}">${e(r.invoice_number)}</a></td><td>${e(r.customer_name)}</td><td>${e(r.method)}</td><td>${e(r.reference || '')}</td><td class="n">${money(r.amount)}</td><td class="right">${isAdmin() ? `<button class="sm dan" data-act="del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No payments yet</td></tr>'}</tbody></table></div>`);
  H.del = async ({ id }) => { if (await confirmBox('Delete this payment?', 'Delete')) { await api('DELETE', '/payments/' + id); route(); } };
};
const EXP_CATS = ['Rent', 'Salaries', 'Utilities', 'Marketing', 'Software', 'Professional fees', 'Travel', 'Office supplies', 'Other'];
pages.expenses = async () => {
  const rows = await api('GET', '/expenses'), w = canWrite();
  const fields = [{ name: 'spent_on', label: 'Date', type: 'date', required: true, default: todayUAE() }, { name: 'supplier', label: 'Supplier', required: true }, { name: 'supplier_trn', label: 'Supplier TRN', maxlength: 15 },
    { name: 'category', label: 'Category', type: 'select', options: EXP_CATS }, { name: 'description', label: 'Description' }, { name: 'net', label: 'Amount before VAT', type: 'number', step: '0.01', required: true },
    { name: 'vat_category', label: 'VAT category', type: 'select', options: VAT_CATS }];
  shell('expenses', `<div class="head"><h1>Expenses &amp; input VAT</h1>${w ? '<button class="pri" data-act="add">Add expense</button>' : ''}</div><div class="card scroll"><table><thead><tr><th>Date</th><th>Supplier</th><th>Category</th><th class="n">Net</th><th class="n">VAT</th><th class="n">Total</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${e(r.spent_on)}</td><td>${e(r.supplier)}<div class="small muted">${e(r.description || '')}</div></td><td>${e(r.category)}</td><td class="n">${money(r.net)}</td><td class="n">${money(r.vat)}</td><td class="n">${money(r.total)}</td><td class="right">${w ? `<button class="sm" data-act="edit" data-id="${r.id}">Edit</button> <button class="sm dan" data-act="del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No expenses yet</td></tr>'}</tbody></table></div>`);
  const form = (title, values, fn) => formModal({ title, fields, values, onSubmit: async (v) => { await fn(v); toast('Saved'); route(); } });
  H.add = () => form('Add expense', {}, (v) => api('POST', '/expenses', v));
  H.edit = ({ id }) => form('Edit expense', rows.find((r) => r.id === id), (v) => api('PUT', '/expenses/' + id, v));
  H.del = async ({ id }) => { if (await confirmBox('Delete this expense?', 'Delete')) { await api('DELETE', '/expenses/' + id); route(); } };
};

// ---------- VAT summary ----------
let vatYear = new Date().getFullYear();
pages.vat = async () => {
  const v = await api('GET', '/vat-summary?year=' + vatYear);
  const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const row = (l, r, b) => `<tr ${b ? 'style="font-weight:600;background:#f8fafb"' : ''}><td>${l}</td><td class="n">${money(r.standard)}</td><td class="n">${money(r.output_vat)}</td><td class="n">${money(r.zero)}</td><td class="n">${money(r.exempt)}</td><td class="n">${money(r.out_of_scope)}</td><td class="n">${money(r.input_vat)}</td><td class="n">${money(r.net_vat)}</td></tr>`;
  shell('vat', `<div class="head"><h1>VAT summary</h1><div class="row"><input id="yr" type="number" value="${vatYear}" style="width:100px"><button data-act="csv">Export CSV</button></div></div>
    <div class="msg info">For review before preparing the VAT return. Amounts in AED, from issued invoices (credit notes deducted) and recorded expenses. This screen does not file anything with the FTA.</div>
    <div class="card scroll"><table><thead><tr><th>Period</th><th class="n">Standard sales</th><th class="n">Output VAT</th><th class="n">Zero-rated</th><th class="n">Exempt</th><th class="n">Out of scope</th><th class="n">Input VAT</th><th class="n">Net VAT</th></tr></thead><tbody>
    ${v.months.map((m, i) => row(MN[i], m)).join('')}${v.quarters.map((q) => row('Q' + q.quarter, q, true)).join('')}</tbody></table></div>`);
  document.getElementById('yr').onchange = (ev) => { vatYear = +ev.target.value; route(); };
  H.csv = () => download(`vat-summary-${v.year}.csv`, toCsv([['Period', 'Standard sales', 'Output VAT', 'Zero-rated', 'Exempt', 'Out of scope', 'Input VAT', 'Net VAT'],
    ...v.months.map((m, i) => [MN[i], m.standard, m.output_vat, m.zero, m.exempt, m.out_of_scope, m.input_vat, m.net_vat]), ...v.quarters.map((q) => ['Q' + q.quarter, q.standard, q.output_vat, q.zero, q.exempt, q.out_of_scope, q.input_vat, q.net_vat])]), 'text/csv');
};

// ---------- audit ----------
pages.audit = async () => {
  const [log, rej] = await Promise.all([api('GET', '/audit?limit=200'), api('GET', '/rejections')]);
  shell('audit', `<div class="head"><h1>Audit &amp; rejections</h1></div>
    <div class="card scroll"><h2>Rejection and error log</h2><table><thead><tr><th>Time</th><th>Invoice</th><th>Result</th><th>Code</th><th>Message</th><th>HTTP</th><th>ASP reference</th></tr></thead><tbody>
    ${rej.map((r) => `<tr><td>${new Date(r.created_at).toLocaleString()}</td><td><a href="#/invoices/${r.invoice_id}">${e(r.number)}</a></td><td>${badge2(r.outcome)}</td><td class="mono">${e(r.error_code || '')}</td><td>${e(r.error_message || '')}</td><td>${r.http_status ?? ''}</td><td class="mono">${e(r.asp_reference || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No rejections</td></tr>'}</tbody></table></div>
    <div class="card scroll"><h2>Audit trail</h2><table><thead><tr><th>Time</th><th>User</th><th>What</th><th>Record</th></tr></thead><tbody>
    ${log.map((l) => `<tr><td class="small">${new Date(l.at).toLocaleString()}</td><td>${e(l.user_name)}</td><td>${e(l.entity)} ${e(l.action.replace(/_/g, ' '))}</td><td>${l.invoice_number ? `<a href="#/invoices/${l.entity_id}">${e(l.invoice_number)}</a>` : ''}</td></tr>`).join('')}</tbody></table></div>`);
};

// ---------- settings ----------
let settingsTab = 'company';
pages.settings = async () => {
  const co = await api('GET', '/company'), admin = isAdmin();
  const users = admin ? await api('GET', '/users') : [];
  const tabs = [['company', 'Company'], ['asp', 'ASP connection'], ['users', 'Users'], ['archive', 'Archive'], ['account', 'My account']];
  let body = '';
  if (settingsTab === 'company') body = `<div class="card"><form id="cf"><div class="fg">
    <div class="f"><label>Legal name *</label><input name="name" value="${e(co.name)}" required></div><div class="f"><label>VAT TRN (15 digits)</label><input name="trn" value="${e(co.trn || '')}" maxlength="15"></div>
    <div class="f"><label>TIN (10 digits)</label><input name="tin" value="${e(co.tin || '')}" maxlength="10"><div class="hint">Your electronic address on the network, scheme 0235</div></div>
    <div class="f"><label>Legal registration ID</label><input name="legal_id" value="${e(co.legal_id || '')}"></div>
    <div class="f"><label>ID type</label><select name="legal_id_type">${[['TL', 'Trade licence'], ['EID', 'Emirates ID'], ['PAS', 'Passport'], ['CD', 'Other']].map(([v, l]) => `<option value="${v}" ${co.legal_id_type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="f"><label>Address</label><input name="address_line" value="${e(co.address_line || '')}"></div><div class="f"><label>City</label><input name="city" value="${e(co.city || '')}"></div>
    <div class="f"><label>Emirate</label><select name="emirate">${Object.entries(EMIRATES).map(([k, v]) => `<option value="${k}" ${co.emirate === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="f"><label>Email</label><input name="email" value="${e(co.email || '')}"></div><div class="f"><label>Phone</label><input name="phone" value="${e(co.phone || '')}"></div>
    <div class="f"><label>Standard VAT rate (%)</label><input name="vat_rate" type="number" step="0.01" value="${co.vat_rate}"></div>
    <div class="f"><label>Invoice prefix</label><input name="invoice_prefix" value="${e(co.invoice_prefix)}"></div><div class="f"><label>Credit note prefix</label><input name="credit_note_prefix" value="${e(co.credit_note_prefix)}"></div></div>
    <div class="f"><label>Bank details (printed on invoices)</label><textarea name="bank_details" rows="3">${e(co.bank_details || '')}</textarea></div>
    ${admin ? '<button class="pri">Save company</button>' : '<div class="muted small">Only an admin can change these.</div>'}</form></div>`;
  if (settingsTab === 'asp') body = `<div class="card"><h2>Accredited Service Provider (ASP)</h2><p class="small muted">Invoices must be sent through an ASP. Until you have a contract and API documents, use the simulation. It creates and checks the XML and walks the invoice through the status flow without sending anything.</p>
    <form id="af2"><div class="fg"><div class="f"><label>Mode</label><select name="asp_provider"><option value="mock" ${co.asp_provider === 'mock' ? 'selected' : ''}>Simulation (test)</option><option value="http" ${co.asp_provider === 'http' ? 'selected' : ''}>Live ASP via API</option></select></div>
    <div class="f"><label class="chk" style="margin-top:22px"><input type="checkbox" name="asp_onboarded" ${co.asp_onboarded ? 'checked' : ''}> Onboarding with the ASP finished (authorisation, electronic address, test invoice)</label></div></div>
    ${admin ? '<button class="pri">Save</button>' : ''}</form>
    <div class="msg info" style="margin-top:14px"><b>Simulation test notes:</b> put <span class="mono">REJECT</span> in an invoice's notes to simulate an ASP rejection, <span class="mono">TIMEOUT</span> to simulate an offline ASP, <span class="mono">FTAREJECT</span> to simulate an FTA rejection.</div></div>`;
  if (settingsTab === 'users') body = !admin ? '<div class="msg warn">Only an admin can manage users.</div>' : `<div class="card"><div class="head" style="margin:0 0 10px"><h2 style="margin:0">Users</h2><button class="pri sm" data-act="addUser">Add user</button></div><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr><td>${e(u.name)}</td><td>${e(u.email)}</td><td><select data-role="${u.id}" style="width:auto">${['admin', 'accountant', 'viewer'].map((r) => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td><td class="right">${u.id !== S.me.user.id ? `<button class="sm dan" data-act="rmUser" data-id="${u.id}">Remove</button>` : '<span class="muted small">you</span>'}</td></tr>`).join('')}</tbody></table>
    <p class="small muted">Admin: everything. Accountant: invoices, customers, items, payments, expenses. Viewer: read only.</p></div>`;
  if (settingsTab === 'archive') body = `<div class="card"><h2>Archive export</h2><p class="small muted">The XML is the legal record (keep it for the legal period, generally 5 years for VAT). Download all XML files of a period as one ZIP.</p>
    <div class="row"><div><label>From</label><input id="arf" type="date" value="${new Date().getFullYear()}-01-01"></div><div><label>To</label><input id="art" type="date" value="${todayUAE()}"></div></div><div class="row" style="margin-top:12px"><button class="pri" data-act="zip">Download XML archive (ZIP)</button></div><div id="arcmsg" class="small muted" style="margin-top:8px"></div></div>`;
  if (settingsTab === 'account') body = `<div class="card"><h2>Change password</h2><form id="pf"><div class="fg"><div class="f"><label>Current password</label><input name="current" type="password" required autocomplete="current-password"></div><div class="f"><label>New password (10+ characters)</label><input name="password" type="password" required autocomplete="new-password"></div></div><button class="pri">Change password</button></form></div>`;
  shell('settings', `<div class="head"><h1>Settings</h1></div><div class="tabs">${tabs.map(([k, l]) => `<button class="${settingsTab === k ? 'on' : ''}" data-act="tab" data-k="${k}">${l}</button>`).join('')}</div>${body}`);
  H.tab = ({ k }) => { settingsTab = k; route(); };
  const saveCompany = (extra) => async (ev) => {
    ev.preventDefault(); const b = Object.fromEntries(new FormData(ev.target));
    try { await api('PUT', '/company', { ...co, ...b, ...extra(ev.target) }); toast('Saved'); route(); } catch (x) { toast(x.message, true); }
  };
  const cf = document.getElementById('cf'); if (cf) cf.onsubmit = saveCompany(() => ({}));
  const af2 = document.getElementById('af2'); if (af2) af2.onsubmit = saveCompany((f) => ({ asp_onboarded: f.elements.asp_onboarded.checked, asp_provider: f.elements.asp_provider.value }));
  const pf = document.getElementById('pf'); if (pf) pf.onsubmit = async (ev) => { ev.preventDefault(); try { await api('POST', '/auth/password', Object.fromEntries(new FormData(pf))); toast('Password changed'); pf.reset(); } catch (x) { toast(x.message, true); } };
  document.querySelectorAll('[data-role]').forEach((s) => { s.onchange = async () => { try { await api('PATCH', '/users/' + s.dataset.role, { role: s.value }); toast('Role updated'); } catch (x) { toast(x.message, true); route(); } }; });
  H.addUser = () => formModal({ title: 'Add user', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'role', label: 'Role', type: 'select', options: ['accountant', 'viewer', 'admin'] },
    { name: 'password', label: 'Temporary password (10+ characters)', type: 'password', required: true, hint: 'Ignored if this email already has an account. Ask them to change it after login.', autocomplete: 'new-password' }], onSubmit: async (v) => { await api('POST', '/users', v); toast('User added'); route(); } });
  H.rmUser = async ({ id }) => { if (await confirmBox('Remove this user from the company?', 'Remove')) { await api('DELETE', '/users/' + id); route(); } };
  H.zip = async () => {
    const rows = await api('GET', `/archive?from=${document.getElementById('arf').value}&to=${document.getElementById('art').value}`);
    if (!rows.length) { document.getElementById('arcmsg').textContent = 'No submitted invoices in this period.'; return; }
    download('einvoice-archive.zip', makeZip([...rows.map((r) => ({ name: `${r.number}.xml`, content: r.xml })), { name: 'index.csv', content: toCsv([['number', 'type', 'status', 'issue_date', 'sha256'], ...rows.map((r) => [r.number, r.doc_type, r.status, r.issue_date, r.xml_sha256])]) }]));
    document.getElementById('arcmsg').textContent = `${rows.length} XML files downloaded.`;
  };
};

// ---------- our own admin panel ----------
pages.admin = async () => {
  const secret = sessionStorage.getItem('adm') || prompt('Admin secret');
  if (!secret) { app.innerHTML = '<div class="auth"><div class="msg bad">Access denied</div></div>'; return; }
  try {
    const d = await api('GET', '/admin/overview', null, { 'x-admin-secret': secret }); sessionStorage.setItem('adm', secret);
    app.innerHTML = `<div class="content"><div class="head"><h1>Admin panel</h1><a href="#/dashboard">Back to app</a></div><div class="card scroll"><h2>Client companies (${d.companies.length})</h2><table><thead><tr><th>Company</th><th>TRN</th><th>ASP</th><th class="n">Users</th><th class="n">Invoices</th><th class="n">This month</th><th class="n">Rejected</th><th>Created</th></tr></thead><tbody>
      ${d.companies.map((c) => `<tr><td>${e(c.name)}</td><td>${e(c.trn || '')}</td><td>${e(c.asp_provider)} ${c.asp_onboarded ? '✓' : ''}</td><td class="n">${c.users}</td><td class="n">${c.invoices}</td><td class="n">${c.invoices_this_month}</td><td class="n">${c.rejected}</td><td>${new Date(c.created_at).toLocaleDateString()}</td></tr>`).join('')}</tbody></table></div>
      <div class="card scroll"><h2>Recent errors</h2><table><thead><tr><th>Time</th><th>Company</th><th>Invoice</th><th>Code</th><th>Message</th></tr></thead><tbody>${d.errors.map((x) => `<tr><td>${new Date(x.created_at).toLocaleString()}</td><td>${e(x.company)}</td><td>${e(x.number)}</td><td>${e(x.error_code || '')}</td><td>${e(x.error_message || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">None</td></tr>'}</tbody></table></div></div>`;
  } catch (x) { sessionStorage.removeItem('adm'); app.innerHTML = `<div class="auth"><div class="msg bad">${e(x.message)}</div></div>`; }
};

route();
