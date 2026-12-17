// Small helpers shared by the app: escaping, money, calc (same rules as the server), CSV, ZIP.
export const e = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n, cur = '') => (Number(n || 0)).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? ' ' + cur : '');
export const round2 = (n) => { const s = Math.sign(n) || 1; return (s * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100; };
export const todayUAE = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);

export function price(lines, vatRate) {
  const out = lines.map((l) => {
    const qty = +l.qty || 0, p = +l.unit_price || 0, d = +l.discount || 0;
    const rate = l.vat_category === 'Standard' ? vatRate : 0;
    const net = round2(qty * p - d);
    return { ...l, rate, net, vat: round2((net * rate) / 100) };
  });
  const cats = {};
  out.forEach((l) => { const k = l.vat_category + '|' + l.rate; cats[k] = cats[k] || { cat: l.vat_category, rate: l.rate, taxable: 0 }; cats[k].taxable = round2(cats[k].taxable + l.net); });
  const breakdown = Object.values(cats).map((c) => ({ ...c, tax: round2((c.taxable * c.rate) / 100) }));
  const net = round2(out.reduce((a, l) => a + l.net, 0)), vat = round2(breakdown.reduce((a, c) => a + c.tax, 0));
  return { lines: out, breakdown, net, vat, total: round2(net + vat) };
}

export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === ';') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export const toCsv = (rows) => rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');

export function download(name, data, type = 'text/plain') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Minimal ZIP writer (store, no compression) for the XML archive
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
export function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const now = new Date(), dt = ((now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate()), tm = (now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1);
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.content), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x800, true);
    lh.setUint16(10, tm, true); lh.setUint16(12, dt, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
    parts.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x800, true);
    ch.setUint16(12, tm, true); ch.setUint16(14, dt, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    central.push(ch.buffer, name);
    off += 30 + name.length + data.length;
  }
  const csize = central.reduce((a, b) => a + (b.byteLength ?? b.length), 0);
  const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

export const STATUS = {
  DRAFT: ['Draft', ''], SUBMITTED: ['Submitted', 'b-blue'], ASP_VALIDATED: ['Validated by ASP', 'b-blue'], PEPPOL_ROUTED: ['Routed', 'b-blue'],
  BUYER_DELIVERED: ['Delivered to buyer', 'b-blue'], FTA_REPORTED: ['Reported to FTA', 'b-blue'], FTA_CLEARED: ['Cleared', 'b-ok'],
  ASP_REJECTED: ['Rejected by ASP', 'b-bad'], FTA_REJECTED: ['Rejected by FTA', 'b-bad'], CANCELLED: ['Cancelled', 'b-warn'],
};
export const FLOW = ['SUBMITTED', 'ASP_VALIDATED', 'PEPPOL_ROUTED', 'BUYER_DELIVERED', 'FTA_REPORTED', 'FTA_CLEARED'];
export const badge = (s) => `<span class="badge ${STATUS[s]?.[1] || ''}">${e(STATUS[s]?.[0] || s)}</span>`;
export const EMIRATES = { DXB: 'Dubai', AUH: 'Abu Dhabi', SHJ: 'Sharjah', AJM: 'Ajman', UAQ: 'Umm Al Quwain', RAK: 'Ras Al Khaimah', FUJ: 'Fujairah' };
export const VAT_CATS = ['Standard', 'Zero', 'Exempt', 'Out of scope'];
