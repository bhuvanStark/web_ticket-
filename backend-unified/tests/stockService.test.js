import test from 'node:test';
import assert from 'node:assert/strict';
import { fyLabel, istToday, parseStockSettings } from '../services/stockService.js';
import { parseItemFields } from '../services/quoteService.js';

test('financial year runs April to March', () => {
  assert.equal(fyLabel('2026-04-01'), '26-27');
  assert.equal(fyLabel('2027-03-31'), '26-27');
  assert.equal(fyLabel('2026-03-31'), '25-26');
  assert.equal(fyLabel('2099-12-01'), '99-00');
});

test('istToday follows Indian midnight, not UTC', () => {
  // 19:00 UTC on 31 Mar is already 1 Apr 00:30 in India.
  assert.equal(istToday(Date.parse('2026-03-31T19:00:00Z')), '2026-04-01');
  assert.equal(istToday(Date.parse('2026-03-31T18:00:00Z')), '2026-03-31');
});

test('the store sets only serial tracking and the low-stock level', () => {
  assert.deepEqual(parseStockSettings({}), { serialised: false, min_qty: 0 });
  assert.deepEqual(parseStockSettings({ serialised: true, min_qty: '3' }), { serialised: true, min_qty: 3 });
  assert.deepEqual(parseStockSettings({ serialised: 'yes' }).serialised, false, 'only a real true turns tracking on');
  assert.throws(() => parseStockSettings({ min_qty: 1.5 }), /whole number/);
  assert.throws(() => parseStockSettings({ min_qty: -1 }), /between 0 and 100000/);
});

test('a new-item request may leave the price for the approver; the list itself may not', () => {
  const body = { model_no: ' X50 ', model_name: 'Video bar' };
  assert.equal(parseItemFields(body, { priceRequired: false }).price, null);
  assert.equal(parseItemFields(body, { priceRequired: false }).model_no, 'X50');
  assert.equal(parseItemFields({ ...body, price: '1,200' }, { priceRequired: false }).price, 1200);
  assert.throws(() => parseItemFields(body), /Price is required/);
  assert.throws(() => parseItemFields({ model_name: 'x' }, { priceRequired: false }), /Model no is required/);
});
