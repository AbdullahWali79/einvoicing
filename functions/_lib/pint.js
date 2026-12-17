// Build UAE PINT AE (UBL 2.1) XML from an issued invoice. See README: element names and code lists
// must be checked against the official PINT AE data dictionary before go-live.
import { TAX_CODE } from './calc.js';

export const CUSTOMIZATION_ID = 'urn:peppol:pint:billing-1@ae-1';
export const PROFILE_ID = 'urn:peppol:bis:billing';
const NS_INVOICE = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const NS_CREDIT = 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2';
const NS_CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const NS_CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';

export const PAYMENT_MEANS_CODE = { bank_transfer: '30', cash: '10', cheque: '20', card: '48' };
export const EMIRATES = { DXB: 'Dubai', AUH: 'Abu Dhabi', SHJ: 'Sharjah', AJM: 'Ajman', UAQ: 'Umm Al Quwain', RAK: 'Ras Al Khaimah', FUJ: 'Fujairah' };
const EXEMPT_REASON = { Exempt: 'Exempt supply', 'Out of scope': 'Out of scope of VAT', Zero: 'Zero-rated supply' };

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const amt = (n) => Number(n).toFixed(2);
const qty = (n) => String(Number(Number(n).toFixed(4)));
const el = (name, text, attrs = {}) => {
  const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  return `<${name}${a}>${esc(text)}</${name}>`;
};

function party(tag, p) {
  const tinId = p.electronic_address || p.tin || '';
  return [
    `<cac:${tag}><cac:Party>`,
    tinId ? el('cbc:EndpointID', tinId, { schemeID: '0235' }) : '',
    `<cac:PartyName>${el('cbc:Name', p.name)}</cac:PartyName>`,
    '<cac:PostalAddress>',
    el('cbc:StreetName', p.address_line || ''),
    el('cbc:CityName', p.city || ''),
    el('cbc:CountrySubentity', p.emirate || ''),
    `<cac:Country>${el('cbc:IdentificationCode', p.country || 'AE')}</cac:Country>`,
    '</cac:PostalAddress>',
    p.trn ? `<cac:PartyTaxScheme>${el('cbc:CompanyID', p.trn)}<cac:TaxScheme>${el('cbc:ID', 'VAT')}</cac:TaxScheme></cac:PartyTaxScheme>` : '',
    '<cac:PartyLegalEntity>',
    el('cbc:RegistrationName', p.name),
    p.legal_id ? el('cbc:CompanyID', p.legal_id, { schemeID: p.legal_id_type || 'TL' }) : '',
    '</cac:PartyLegalEntity>',
    `</cac:Party></cac:${tag}>`,
  ].join('');
}

/** inv: invoice row (with .lines, .breakdown); company; customer; original (credit notes) */
export function buildPintXml({ inv, company, customer, original, breakdown }) {
  const credit = inv.doc_type === 'CREDIT_NOTE';
  const root = credit ? 'CreditNote' : 'Invoice';
  const cur = inv.currency;
  const c = { currencyID: cur };
  const flags = [inv.flag_free_zone, inv.flag_deemed_supply, inv.flag_margin_scheme].map((f) => (f ? '1' : '0')).join('');
  const x = [];
  x.push('<?xml version="1.0" encoding="UTF-8"?>');
  x.push(`<${root} xmlns="${credit ? NS_CREDIT : NS_INVOICE}" xmlns:cac="${NS_CAC}" xmlns:cbc="${NS_CBC}">`);
  x.push(el('cbc:CustomizationID', CUSTOMIZATION_ID), el('cbc:ProfileID', PROFILE_ID));
  x.push(el('cbc:ProfileExecutionID', flags.padEnd(8, '0'))); // transaction flags: free zone, deemed supply, margin scheme
  x.push(el('cbc:ID', inv.number), el('cbc:IssueDate', inv.issue_date));
  if (!credit && inv.due_date) x.push(el('cbc:DueDate', inv.due_date));
  x.push(el(credit ? 'cbc:CreditNoteTypeCode' : 'cbc:InvoiceTypeCode', credit ? '381' : '380'));
  if (inv.notes) x.push(el('cbc:Note', inv.notes));
  x.push(el('cbc:DocumentCurrencyCode', cur));
  if (cur !== 'AED') x.push(el('cbc:TaxCurrencyCode', 'AED'));
  if (credit && original) x.push(`<cac:BillingReference><cac:InvoiceDocumentReference>${el('cbc:ID', original.number)}${original.issue_date ? el('cbc:IssueDate', original.issue_date) : ''}</cac:InvoiceDocumentReference></cac:BillingReference>`);
  x.push(party('AccountingSupplierParty', { ...company }));
  x.push(party('AccountingCustomerParty', { ...customer, legal_id: null }));
  x.push(`<cac:PaymentMeans>${el('cbc:PaymentMeansCode', PAYMENT_MEANS_CODE[inv.payment_means] || '30')}${credit && inv.due_date ? el('cbc:PaymentDueDate', inv.due_date) : ''}</cac:PaymentMeans>`);

  // Tax totals: document currency, then AED when the currency differs
  x.push('<cac:TaxTotal>', el('cbc:TaxAmount', amt(inv.vat), c));
  for (const b of breakdown) {
    x.push('<cac:TaxSubtotal>', el('cbc:TaxableAmount', amt(b.taxable), c), el('cbc:TaxAmount', amt(b.tax), c),
      '<cac:TaxCategory>', el('cbc:ID', TAX_CODE[b.vat_category]), el('cbc:Percent', amt(b.vat_rate)),
      b.vat_category !== 'Standard' ? el('cbc:TaxExemptionReason', EXEMPT_REASON[b.vat_category]) : '',
      `<cac:TaxScheme>${el('cbc:ID', 'VAT')}</cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`);
  }
  x.push('</cac:TaxTotal>');
  if (cur !== 'AED') x.push(`<cac:TaxTotal>${el('cbc:TaxAmount', amt(inv.vat_aed), { currencyID: 'AED' })}</cac:TaxTotal>`);

  x.push('<cac:LegalMonetaryTotal>', el('cbc:LineExtensionAmount', amt(inv.net), c), el('cbc:TaxExclusiveAmount', amt(inv.net), c),
    el('cbc:TaxInclusiveAmount', amt(inv.total), c), el('cbc:PayableAmount', amt(inv.total), c), '</cac:LegalMonetaryTotal>');

  const lineTag = credit ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
  const qtyTag = credit ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity';
  for (const l of inv.lines) {
    x.push(`<${lineTag}>`, el('cbc:ID', l.line_no), el(qtyTag, qty(l.qty), { unitCode: l.unit_code || 'C62' }),
      el('cbc:LineExtensionAmount', amt(l.net), c),
      '<cac:Item>', el('cbc:Name', l.description),
      l.item_code ? `<cac:SellersItemIdentification>${el('cbc:ID', l.item_code)}</cac:SellersItemIdentification>` : '',
      '<cac:ClassifiedTaxCategory>', el('cbc:ID', TAX_CODE[l.vat_category]), el('cbc:Percent', amt(l.vat_rate)),
      `<cac:TaxScheme>${el('cbc:ID', 'VAT')}</cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>`,
      // Net unit price after line discount, as UBL requires qty x price = line amount
      `<cac:Price>${el('cbc:PriceAmount', (l.qty ? l.net / l.qty : 0).toFixed(4), c)}</cac:Price>`,
      `</${lineTag}>`);
  }
  x.push(`</${root}>`);
  return x.filter(Boolean).join('\n');
}

/** Light structural checks on the generated XML (real XSD/Schematron runs at the ASP; see README). */
export function checkXml(xml) {
  const problems = [];
  const need = ['cbc:CustomizationID', 'cbc:ProfileID', 'cbc:ID', 'cbc:IssueDate', 'cbc:DocumentCurrencyCode', 'cac:AccountingSupplierParty',
    'cac:AccountingCustomerParty', 'cac:TaxTotal', 'cac:LegalMonetaryTotal'];
  for (const t of need) if (!xml.includes(`<${t}`)) problems.push(`Missing ${t}`);
  if (!/<cbc:(Invoice|CreditNote)TypeCode>(380|381|383)</.test(xml)) problems.push('Missing or invalid type code');
  if (!/<cbc:IssueDate>\d{4}-\d{2}-\d{2}</.test(xml)) problems.push('Issue date is not ISO');
  // tag balance
  const stack = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (!m[1]) stack.push(m[2]);
    else if (stack.pop() !== m[2]) { problems.push('XML tags are not balanced'); break; }
  }
  if (stack.length) problems.push('XML tags are not balanced');
  return problems;
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
