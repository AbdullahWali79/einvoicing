import test from 'node:test';
import assert from 'node:assert/strict';
import { priceDocument, round2 } from '../functions/_lib/calc.js';
import { validateInvoice, blocking } from '../functions/_lib/validate.js';

test('rounding is half-up and float safe', () => {
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(2.675), 2.68);
  assert.equal(round2(-1.005), -1.01);
});

test('Excel example INV-0001: 1500 + (800-100) at 5% = 2200 net, 110 VAT', () => {
  const p = priceDocument([
    { qty: 1, unit_price: 1500, discount: 0, vat_category: 'Standard' },
    { qty: 1, unit_price: 800, discount: 100, vat_category: 'Standard' }], { vatRate: 5 });
  assert.equal(p.net, 2200); assert.equal(p.vat, 110); assert.equal(p.total, 2310);
});

test('zero rated line has 0 VAT; mixed categories give a breakdown', () => {
  const p = priceDocument([
    { qty: 2, unit_price: 500, discount: 0, vat_category: 'Zero' },
    { qty: 1, unit_price: 1000, discount: 0, vat_category: 'Standard' },
    { qty: 1, unit_price: 300, discount: 0, vat_category: 'Exempt' }], { vatRate: 5 });
  assert.equal(p.net, 2300); assert.equal(p.vat, 50); assert.equal(p.breakdown.length, 3);
});

test('foreign currency gets AED equivalents', () => {
  const p = priceDocument([{ qty: 1, unit_price: 100, discount: 0, vat_category: 'Standard' }], { vatRate: 5, currency: 'USD', fxRate: 3.6725 });
  assert.equal(p.vat_aed, 18.36); assert.equal(p.total_aed, 385.61);
});

const company = { name: 'A', trn: '100000000000003', tin: '1000000000', legal_id: 'TL1', address_line: 'x', city: 'Dubai', vat_rate: 5 };
const customer = { name: 'B', trn: '100000000000004', tin: '1000000001', electronic_address: '1000000001', address_line: 'y', city: 'Dubai', country: 'AE' };
const line = { description: 'x', qty: 1, unit_price: 100, discount: 0, vat_category: 'Standard' };
const run = (over = {}) => {
  const priced = priceDocument(over.lines || [line], { vatRate: 5 });
  return validateInvoice({ doc: { doc_type: 'INVOICE', issue_date: '2026-01-01', currency: 'AED', ...over.doc }, company: { ...company, ...over.company }, customer: over.customer === null ? null : { ...customer, ...over.customer }, original: over.original, priced });
};

test('valid invoice has no blockers', () => assert.deepEqual(blocking(run()), []));
test('V01 seller TRN wrong length blocks', () => assert.ok(blocking(run({ company: { trn: '123' } })).some((i) => i.id === 'V01')));
test('V02 registered buyer without TRN blocks', () => assert.ok(blocking(run({ customer: { trn: '' } })).some((i) => i.id === 'V02')));
test('V04 future date blocks', () => assert.ok(blocking(run({ doc: { issue_date: '2999-01-01' } })).some((i) => i.id === 'V04')));
test('V05 empty invoice blocks', () => assert.ok(blocking(run({ lines: [] })).some((i) => i.id === 'V05')));
test('V10 credit note without original blocks', () => assert.ok(blocking(run({ doc: { doc_type: 'CREDIT_NOTE' } })).some((i) => i.id === 'V10')));
test('V11 missing buyer electronic address warns', () => assert.ok(run({ customer: { electronic_address: '' } }).some((i) => i.id === 'V11' && i.severity === 'warn')));
test('V13 foreign currency without rate blocks', () => assert.ok(blocking(run({ doc: { currency: 'USD' } })).some((i) => i.id === 'V13')));
