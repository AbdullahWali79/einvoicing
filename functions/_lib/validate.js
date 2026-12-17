// Pre-send validation (sheet "Validation Rules" V01-V13 plus PINT AE identifier checks).
import { round2, rateFor, today } from './calc.js';

const isDigits = (s, n) => typeof s === 'string' && new RegExp(`^\\d{${n}}$`).test(s);
const blank = (s) => s == null || String(s).trim() === '';

/**
 * ctx: { doc, company, customer, original, priced }
 * returns [{ id, severity: 'block'|'warn', message }]
 */
export function validateInvoice({ doc, company, customer, original, priced }) {
  const out = [];
  const add = (id, severity, message) => out.push({ id, severity, message });

  // V01 seller identity
  if (!isDigits(company.trn, 15)) add('V01', 'block', 'Seller TRN must be exactly 15 digits (Settings > Company).');
  if (!isDigits(company.tin, 10)) add('R10', 'block', 'Seller TIN (electronic address, scheme 0235) must be 10 digits.');
  if (blank(company.name)) add('R06', 'block', 'Seller legal name is missing.');
  if (blank(company.legal_id)) add('R11', 'block', 'Seller legal registration ID (trade licence etc.) is missing.');
  if (blank(company.address_line) || blank(company.city)) add('R06', 'block', 'Seller address (street and city) is missing.');

  // Buyer
  if (!customer) { add('R06', 'block', 'Customer not found.'); }
  else {
    if (blank(customer.name)) add('R06', 'block', 'Buyer name is missing.');
    if (customer.country === 'AE' || !customer.country) {
      // V02: UAE buyer who is VAT registered needs TRN. Having a TIN but no TRN is treated as "registered".
      if (blank(customer.trn) && !blank(customer.tin)) add('V02', 'block', 'Buyer TRN is required when the buyer is VAT registered.');
      if (blank(customer.trn) && blank(customer.tin)) add('V02', 'warn', 'Buyer has no TRN. Allowed only if the buyer is not VAT registered (check scope: B2B/B2G only).');
      if (!blank(customer.trn) && !isDigits(customer.trn, 15)) add('V02', 'block', 'Buyer TRN must be 15 digits.');
    }
    if (blank(customer.address_line) && blank(customer.city)) add('R06', 'block', 'Buyer address is missing.');
    // V11 buyer electronic address
    if (blank(customer.electronic_address)) add('V11', 'warn', 'Buyer electronic address is missing. The invoice cannot be delivered on the network until it is set (R13).');
    else if (!isDigits(customer.electronic_address, 10)) add('V11', 'warn', 'Buyer electronic address should be the 10 digit TIN (scheme 0235).');
  }

  // Header
  if (blank(doc.issue_date)) add('R05', 'block', 'Issue date is missing.');
  else if (doc.issue_date > today()) add('V04', 'block', 'Issue date cannot be in the future.');
  if (doc.due_date && doc.issue_date && doc.due_date < doc.issue_date) add('R05', 'block', 'Due date is before the issue date.');
  if (!/^[A-Z]{3}$/.test(doc.currency || '')) add('R05', 'block', 'Currency must be a 3-letter ISO code.');
  if (doc.currency && doc.currency !== 'AED') {
    if (!(Number(doc.fx_rate) > 0)) add('V13', 'block', 'Foreign currency invoice needs an exchange rate to AED.');
    else add('V13', 'warn', `AED equivalents will be shown at rate ${doc.fx_rate}.`);
  }

  // V10 credit note must refer to an issued invoice
  if (doc.doc_type === 'CREDIT_NOTE') {
    if (!original) add('V10', 'block', 'A credit note must refer to an existing issued invoice.');
    else if (!original.number || ['DRAFT', 'CANCELLED', 'ASP_REJECTED', 'FTA_REJECTED'].includes(original.status))
      add('V10', 'block', 'The original invoice has not been issued (status ' + original.status + ').');
    else if (original.doc_type !== 'INVOICE') add('V10', 'block', 'A credit note can only refer to an invoice.');
    else if (original.customer_id !== doc.customer_id) add('V10', 'block', 'Credit note customer must be the same as the original invoice.');
  }

  // V05 lines
  if (!priced.lines.length) add('V05', 'block', 'The invoice has no lines.');
  priced.lines.forEach((l) => {
    const n = `Line ${l.line_no}`;
    if (blank(l.description)) add('V05', 'block', `${n}: description is missing.`);
    if (!(l.qty > 0)) add('V05', 'block', `${n}: quantity must be more than 0.`);
    if (!(l.unit_price >= 0) || String(l.unit_price) === '') add('V05', 'block', `${n}: unit price is missing.`);
    if (!['Standard', 'Zero', 'Exempt', 'Out of scope'].includes(l.vat_category)) add('V05', 'block', `${n}: VAT category is missing.`);
    if (l.discount < 0 || l.discount > l.qty * l.unit_price) add('V06', 'block', `${n}: discount is invalid.`);
    // V06 / V07 / V09: recompute and compare (tolerance 0.01)
    const net = round2(l.qty * l.unit_price - l.discount);
    if (Math.abs(net - l.net) > 0.01) add('V06', 'block', `${n}: net amount does not equal qty x price - discount.`);
    const rate = rateFor(l.vat_category, company.vat_rate);
    if (Math.abs(round2((l.net * rate) / 100) - l.vat) > 0.01) add('V07', 'block', `${n}: VAT does not equal net x rate.`);
    if (l.vat_rate !== rate) add('V09', 'block', `${n}: VAT rate ${l.vat_rate}% does not match category ${l.vat_category}.`);
  });

  // V08 totals
  if (Math.abs(round2(priced.net + priced.vat) - priced.total) > 0.01) add('V08', 'block', 'Total does not equal net + VAT.');
  const tol = 0.01 * Math.max(1, priced.lines.length);
  if (Math.abs(priced.vat - priced.line_vat_sum) > tol) add('V08', 'block', 'Total VAT differs from the sum of line VAT by more than rounding.');
  if (priced.total <= 0 && priced.lines.length) add('V08', 'block', 'The invoice total must be more than 0.');

  return out;
}

export const blocking = (issues) => issues.filter((i) => i.severity === 'block');
