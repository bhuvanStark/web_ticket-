// Stock Register: deleting items (archive when they have history, migration
// 060), the optional unit cost on Goods In and the Excel import, and one
// Goods In per vendor invoice no. Real HTTP
// server, real PostgreSQL, no mocks. Everything is named with this run's
// suffix and removed after.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'integration-access-secret-change-me';
process.env.JWT_REFRESH_SECRET ||= 'integration-refresh-secret-change-me';

const { default: app } = await import('../server.js');
const { pool } = await import('../config/database.js');
const { generateToken } = await import('../middleware/auth.js');

let server;
let baseUrl;
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tag = (name) => `SA ${name} ${suffix}`;
let managerId;
let token;
let brand;
let category;
let vendor;
let customer;

async function call(method, path, body) {
  const response = await fetch(`${baseUrl}/api/stock${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json, data: json?.data };
}

const newItem = async (model) => (await call('POST', '/items', {
  brand_id: brand.id, category_id: category.id, model_no: `${model}-${suffix}`, name: tag(model)
})).data;
let invoiceSeq = 0;
const goodsIn = (itemId, qty, unitCost, invoiceNo = `INV-${suffix}-${++invoiceSeq}`, vendorId = vendor.id) => call('POST', '/documents', {
  doc_type: 'inward', vendor_id: vendorId, vendor_invoice_no: invoiceNo, lines: [{ item_id: itemId, qty, unit_cost: unitCost }]
});
const listed = async (params = '') => (await call('GET', `/items?search=${encodeURIComponent(suffix)}&limit=200${params}`)).data.rows;

test.before(async () => {
  const { rows } = await pool.query('INSERT INTO back_office(full_name, email) VALUES ($1, $2) RETURNING id',
    [`SA Manager ${suffix}`, `sa-${suffix}@example.com`]);
  managerId = rows[0].id;
  await pool.query('INSERT INTO stock_managers(back_office_id) VALUES ($1)', [managerId]);
  token = generateToken(managerId, 'back_office');
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  brand = (await call('POST', '/brands', { name: tag('Brand') })).data;
  category = (await call('POST', '/categories', { name: tag('Cat'), brand_id: brand.id })).data;
  vendor = (await call('POST', '/vendors', { name: tag('Vendor') })).data;
  customer = (await call('POST', '/customers', { name: tag('Customer') })).data;
});

test.after(async () => {
  const items = `SELECT id FROM stock_items WHERE brand_id = '${brand.id}'`;
  await pool.query(`DELETE FROM stock_serials WHERE item_id IN (${items})`);
  const { rows: docs } = await pool.query(
    `SELECT DISTINCT document_id AS id FROM stock_movements WHERE item_id IN (${items})`);
  const ids = docs.map((d) => d.id);
  await pool.query('UPDATE stock_documents SET parent_id = NULL WHERE id = ANY($1::uuid[])', [ids]);
  await pool.query('DELETE FROM stock_documents WHERE id = ANY($1::uuid[])', [ids]);
  await pool.query(`DELETE FROM stock_items WHERE brand_id = $1`, [brand.id]);
  await pool.query('DELETE FROM stock_brand_categories WHERE brand_id = $1', [brand.id]);
  await pool.query('DELETE FROM stock_brands WHERE id = $1', [brand.id]);
  await pool.query('DELETE FROM stock_categories WHERE name LIKE $1', [`%${suffix}`]);
  await pool.query('DELETE FROM stock_vendors WHERE name LIKE $1', [`%${suffix}`]);
  await pool.query('DELETE FROM stock_customers WHERE id = $1', [customer.id]);
  await pool.query('DELETE FROM stock_managers WHERE back_office_id = $1', [managerId]);
  await pool.query('DELETE FROM back_office WHERE id = $1', [managerId]);
  await new Promise((resolve) => server.close(resolve));
});

test('an item with no stock history is deleted outright', async () => {
  const item = await newItem('FRESH');
  const res = await call('DELETE', `/items/${item.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { deleted: true, archived: false });
  assert.equal((await pool.query('SELECT 1 FROM stock_items WHERE id = $1', [item.id])).rowCount, 0);
});

test('Goods In takes a line without a unit cost', async () => {
  const item = await newItem('NOCOST');
  const res = await goodsIn(item.id, 3);
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.data.lines[0].unit_cost, null);
  assert.equal((await listed()).find((r) => r.id === item.id).qty_store, 3);
  assert.equal((await goodsIn(item.id, 2, 500)).status, 201);
});

test('an item with history is archived after confirmation, frozen, and restored', async () => {
  const item = await newItem('HIST');
  assert.equal((await goodsIn(item.id, 10, 100)).status, 201);
  const demo = await call('POST', '/documents', {
    doc_type: 'dc', customer_id: customer.id, returnable: true, lines: [{ item_id: item.id, qty: 2 }]
  });
  assert.equal(demo.status, 201, JSON.stringify(demo.json));
  const before = (await call('GET', '/summary')).data;

  // A request waiting for approval blocks archiving.
  const faulty = await call('POST', '/documents', { doc_type: 'faulty', reason: 'Cracked', lines: [{ item_id: item.id, qty: 1 }] });
  assert.equal(faulty.data.status, 'pending');
  const blocked = await call('DELETE', `/items/${item.id}`, { archive: true });
  assert.equal(blocked.status, 400);
  assert.match(blocked.json.error, /waiting for approval/);
  assert.equal((await call('POST', `/documents/${faulty.data.id}/withdraw`)).status, 200);

  // Without the confirmation flag it is refused, not silently archived.
  const unconfirmed = await call('DELETE', `/items/${item.id}`);
  assert.equal(unconfirmed.status, 409);
  assert.match(unconfirmed.json.error, /archived instead of deleted/);

  const archived = await call('DELETE', `/items/${item.id}`, { archive: true, reason: 'Discontinued' });
  assert.equal(archived.status, 200, JSON.stringify(archived.json));
  assert.equal(archived.data.archived, true);
  assert.equal(archived.data.item.archive_reason, 'Discontinued');
  assert.equal(archived.data.item.archived_by_name, `SA Manager ${suffix}`);

  // Gone from the main list, the totals and the brand count; listed under Archived.
  assert.ok(!(await listed()).some((r) => r.id === item.id));
  assert.ok((await listed('&archived=1')).some((r) => r.id === item.id));
  const after = (await call('GET', '/summary')).data;
  assert.equal(after.items, before.items - 1);
  assert.equal(after.archived, before.archived + 1);
  assert.equal(after.units_out, before.units_out, 'parts out stay counted, matching the Out list');
  const brandRow = (await call('GET', '/brands')).data.find((b) => b.id === brand.id);
  assert.equal(brandRow.item_count, (await listed()).length);
  assert.equal((await call('GET', `/items/${item.id}`)).data.ledger.length, 2, 'history is kept');

  // Frozen: no new movements, no edits, no twin, no import onto it.
  const inward = await goodsIn(item.id, 1, 100);
  assert.equal(inward.status, 400);
  assert.match(inward.json.error, /archived/);
  const dc = await call('POST', '/documents', { doc_type: 'dc', customer_id: customer.id, lines: [{ item_id: item.id, qty: 1 }] });
  assert.equal(dc.status, 400);
  const edit = await call('PATCH', `/items/${item.id}`, { brand_id: brand.id, category_id: category.id, model_no: `HIST-${suffix}`, name: 'x' });
  assert.equal(edit.status, 400);
  assert.match(edit.json.error, /Restore it before editing/);
  const twin = await call('POST', '/items', { brand_id: brand.id, category_id: category.id, model_no: `hist-${suffix}`, name: 'twin' });
  assert.equal(twin.status, 400);
  assert.match(twin.json.error, /archived item has this brand and model no/);
  const plan = await call('POST', '/items/import', {
    dry_run: true, rows: [{ row: 2, brand: brand.name, category: category.name, model_no: `HIST-${suffix}`, name: 'x' }]
  });
  assert.match(plan.data.rows[0].errors.join(), /archived/);
  assert.equal((await call('DELETE', `/items/${item.id}`, { archive: true })).status, 409);

  // Parts already out can still come back.
  const back = await call('POST', '/documents', { doc_type: 'return', parent_id: demo.data.id, lines: [{ item_id: item.id, qty: 2 }] });
  assert.equal(back.status, 201, JSON.stringify(back.json));

  const restored = await call('POST', `/items/${item.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.archived_at, null);
  assert.equal(restored.data.qty_store, 10);
  assert.ok((await listed()).some((r) => r.id === item.id));
  assert.equal((await goodsIn(item.id, 1, 100)).status, 201);
  assert.equal((await call('POST', `/items/${item.id}/restore`)).status, 409);
});

test('import: Opening Qty no longer needs a Unit Cost', async () => {
  const rows = [{ row: 2, brand: brand.name, category: category.name, model_no: `IMP-${suffix}`, name: tag('Imported'), qty: 4 }];
  const plan = await call('POST', '/items/import', { dry_run: true, rows });
  assert.deepEqual(plan.data.rows[0].errors, []);
  assert.equal(plan.data.rows[0].qty_status, 'opening');
  const done = await call('POST', '/items/import', { rows });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.ok(done.data.document);
  assert.equal((await listed()).find((r) => r.model_no === `IMP-${suffix}`).qty_store, 4);
});

test('a vendor invoice no can be entered only once, whichever the vendor', async () => {
  const item = await newItem('INVDUP');
  const other = (await call('POST', '/vendors', { name: tag('Other Vendor') })).data;
  const invoice = `BILL-${suffix}`;
  const first = await goodsIn(item.id, 1, 10, invoice);
  assert.equal(first.status, 201);
  for (const [number, vendorId] of [[invoice, vendor.id], [` ${invoice.toLowerCase()} `, other.id]]) {
    const again = await goodsIn(item.id, 1, 10, number, vendorId);
    assert.equal(again.status, 409, `${number} should be refused`);
    assert.match(again.json.error, new RegExp(`already entered on ${first.data.doc_no.replaceAll('/', '\\/')}`));
  }
  assert.equal((await listed()).find((r) => r.id === item.id).qty_store, 1, 'the refused saves moved no stock');
  // A double-click (same request key) still returns the first document, not an error.
  const body = { doc_type: 'inward', vendor_id: vendor.id, vendor_invoice_no: `${invoice}-B`, request_key: `rk-${suffix}`, lines: [{ item_id: item.id, qty: 1 }] };
  const [a, b] = await Promise.all([call('POST', '/documents', body), call('POST', '/documents', body)]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(a.data.id, b.data.id);
});
