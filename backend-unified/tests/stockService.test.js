import test from 'node:test';
import assert from 'node:assert/strict';
import { fyLabel, istToday, parseItem } from '../services/stockService.js';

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

test('an item needs brand, category, model no and name', () => {
  const ok = { brand_id: '6f9c8d1e-2b3a-4c5d-8e7f-0a1b2c3d4e5f', category_id: '7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d', model_no: ' 55UH5N ', name: 'Display' };
  assert.deepEqual(parseItem(ok), { ...ok, model_no: '55UH5N', serialised: false, min_qty: 0 });
  assert.throws(() => parseItem({ ...ok, model_no: '' }), /Model no is required/);
  assert.throws(() => parseItem({ ...ok, brand_id: 'nope' }), /Brand is invalid/);
  assert.throws(() => parseItem({ ...ok, min_qty: 1.5 }), /whole number/);
});
