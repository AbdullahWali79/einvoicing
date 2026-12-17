// Money maths. Mirrors the Excel model: line net = qty x price - discount, VAT = net x rate (Standard only).
export const VAT_CATEGORIES = ['Standard', 'Zero', 'Exempt', 'Out of scope'];
export const TAX_CODE = { Standard: 'S', Zero: 'Z', Exempt: 'E', 'Out of scope': 'O' };

export const round2 = (n) => {
  // Round half away from zero, avoiding binary float drift (1.005 -> 1.01)
  const s = Math.sign(n) || 1;
  return (s * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
};
const num = (v) => (v === '' || v == null ? 0 : Number(v));

export function rateFor(category, standardRate) {
  return category === 'Standard' ? Number(standardRate) : 0;
}

/** lines: [{qty, unit_price, discount, vat_category}] -> priced lines + totals */
export function priceDocument(lines, { vatRate = 5, currency = 'AED', fxRate = 1 } = {}) {
  const priced = lines.map((l, i) => {
    const qty = num(l.qty), price = num(l.unit_price), discount = num(l.discount);
    const rate = rateFor(l.vat_category, vatRate);
    const net = round2(qty * price - discount);
    const vat = round2((net * rate) / 100);
    return { ...l, line_no: i + 1, qty, unit_price: price, discount, vat_rate: rate, net, vat, total: round2(net + vat) };
  });
  // VAT breakdown per category. Document VAT = taxable x rate per category (UBL rule), rounded once.
  const byCat = new Map();
  for (const l of priced) {
    const key = `${l.vat_category}|${l.vat_rate}`;
    const c = byCat.get(key) || { vat_category: l.vat_category, vat_rate: l.vat_rate, taxable: 0, line_vat: 0 };
    c.taxable = round2(c.taxable + l.net);
    c.line_vat = round2(c.line_vat + l.vat);
    byCat.set(key, c);
  }
  const breakdown = [...byCat.values()].map((c) => ({ ...c, tax: round2((c.taxable * c.vat_rate) / 100) }));
  const net = round2(priced.reduce((a, l) => a + l.net, 0));
  const vat = round2(breakdown.reduce((a, c) => a + c.tax, 0));
  const total = round2(net + vat);
  const fx = currency === 'AED' ? 1 : num(fxRate) || 0;
  return {
    lines: priced, breakdown, net, vat, total,
    net_aed: round2(net * fx), vat_aed: round2(vat * fx), total_aed: round2(total * fx),
    line_vat_sum: round2(priced.reduce((a, l) => a + l.vat, 0)),
  };
}

export const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10); // UAE date (UTC+4)
