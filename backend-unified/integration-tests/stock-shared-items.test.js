// Stock on the item list shared with Quotations (migration 061): new-item
// requests and their approval, Inwards on hold, optional serial numbers on
// the way in, "no serial yet" units, serial fixes, serial tracking switched
// on later, and the archive / invoice rules carried over from 060. Real
// HTTP server, real PostgreSQL, no mocks. Everything is named with this
// run's suffix and removed after.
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
const tag = (name) => `SI ${name} ${suffix}`;
const model = (name) => `${name}-${suffix}`;
const ids = {};
const tokens = {};
let brand;
let category;
let vendor;
let customer;

async function api(who, method, path, body) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json, data: json?.data, error: json?.error || json?.message };
}
const stock = (who, method, path, body) => api(who, method, `/stock${path}`, body);
const requests = (who, method, path, body) => api(who, method, `/item-requests${path}`, body);

async function staff(key, { store = false, quote = false } = {}) {
  const { rows } = await pool.query('INSERT INTO back_office(full_name, email) VALUES ($1, $2) RETURNING id',
    [tag(key), `si-${key.toLowerCase()}-${suffix}@example.com`]);
  ids[key] = rows[0].id;
  if (store) await pool.query('INSERT INTO stock_managers(back_office_id) VALUES ($1)', [ids[key]]);
  if (quote) await pool.query('INSERT INTO quote_managers(back_office_id) VALUES ($1)', [ids[key]]);
  tokens[key] = generateToken(ids[key], 'back_office');
}

async function quoteItem(name, { modelNo = model(name), price = 1000 } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO quote_items (group_id, category_id, model_no, model_name, price) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [brand.id, category.id, modelNo, tag(name), price]);
  return rows[0].id;
}

let invoiceSeq = 0;
const nextInvoice = () => `INV-${suffix}-${++invoiceSeq}`;
const inward = (who, lines, extra = {}) => stock(who, 'POST', '/documents', {
  doc_type: 'inward', vendor_id: vendor.id, vendor_invoice_no: nextInvoice(), lines, ...extra
});
const item = async (stockItemId) => (await stock('store', 'GET', `/items/${stockItemId}`)).data;
const stockRowOf = async (quoteItemId) =>
  (await pool.query('SELECT id FROM stock_items WHERE quote_item_id = $1', [quoteItemId])).rows[0]?.id;

const newRequest = (name, extra = {}, who = 'store') => requests(who, 'POST', '/', {
  group_id: brand.id, category_id: category.id, model_no: model(name), model_name: tag(name), ...extra
});

test.before(async () => {
  await staff('store', { store: true });
  await staff('store2', { store: true });
  await staff('quote', { quote: true });
  await staff('both', { store: true, quote: true });
  const { rows } = await pool.query(
    `INSERT INTO admins(email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', $2, true) RETURNING id, token_version`,
    [`si-admin-${suffix}@example.com`, tag('Admin')]);
  ids.admin = rows[0].id;
  tokens.admin = generateToken(ids.admin, 'admin', { tokenVersion: rows[0].token_version, isSuperAdmin: true });
  const { rows: tech } = await pool.query(
    `INSERT INTO technicians(full_name, email, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [tag('Tech'), `si-tech-${suffix}@example.com`]);
  ids.tech = tech[0].id;
  tokens.tech = generateToken(ids.tech, 'technician');

  brand = (await pool.query('INSERT INTO quote_groups(name) VALUES ($1) RETURNING id, name', [tag('Brand')])).rows[0];
  category = (await pool.query('INSERT INTO quote_categories(name) VALUES ($1) RETURNING id, name', [tag('Cat')])).rows[0];
  await pool.query('INSERT INTO quote_group_categories(group_id, category_id) VALUES ($1, $2)', [brand.id, category.id]);

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  vendor = (await stock('store', 'POST', '/vendors', { name: tag('Vendor') })).data;
  customer = (await stock('store', 'POST', '/customers', { name: tag('Customer') })).data;
});

test.after(async () => {
  const qItems = (await pool.query(`SELECT id FROM quote_items WHERE model_name LIKE $1`, [`%${suffix}`])).rows.map((r) => r.id);
  const reqs = (await pool.query(`SELECT id FROM item_requests WHERE model_name LIKE $1`, [`%${suffix}`])).rows.map((r) => r.id);
  const sItems = (await pool.query('SELECT id FROM stock_items WHERE quote_item_id = ANY($1::uuid[]) OR request_id = ANY($2::uuid[])', [qItems, reqs])).rows.map((r) => r.id);
  const docs = (await pool.query(
    `SELECT DISTINCT document_id AS id FROM stock_movements WHERE item_id = ANY($1::uuid[])
     UNION SELECT id FROM stock_documents WHERE vendor_invoice_no LIKE $2`, [sItems, `%${suffix}%`])).rows.map((r) => r.id);
  await pool.query('DELETE FROM stock_serials WHERE item_id = ANY($1::uuid[])', [sItems]);
  await pool.query('UPDATE stock_documents SET parent_id = NULL WHERE id = ANY($1::uuid[])', [docs]);
  await pool.query('DELETE FROM stock_documents WHERE id = ANY($1::uuid[])', [docs]);
  await pool.query('DELETE FROM stock_items WHERE id = ANY($1::uuid[])', [sItems]);
  await pool.query('DELETE FROM item_requests WHERE id = ANY($1::uuid[])', [reqs]);
  await pool.query('DELETE FROM quote_items WHERE id = ANY($1::uuid[])', [qItems]);
  await pool.query('DELETE FROM quote_group_categories WHERE group_id IN (SELECT id FROM quote_groups WHERE name LIKE $1)', [`%${suffix}`]);
  await pool.query('DELETE FROM quote_groups WHERE name LIKE $1', [`%${suffix}`]);
  await pool.query('DELETE FROM quote_categories WHERE name LIKE $1', [`%${suffix}`]);
  await pool.query('DELETE FROM stock_vendors WHERE name LIKE $1', [`%${suffix}`]);
  await pool.query('DELETE FROM stock_customers WHERE name LIKE $1', [`%${suffix}`]);
  const staffIds = ['store', 'store2', 'quote', 'both'].map((k) => ids[k]);
  await pool.query('DELETE FROM stock_managers WHERE back_office_id = ANY($1::uuid[])', [staffIds]);
  await pool.query('DELETE FROM quote_managers WHERE back_office_id = ANY($1::uuid[])', [staffIds]);
  await pool.query('DELETE FROM back_office WHERE id = ANY($1::uuid[])', [staffIds]);
  await pool.query('DELETE FROM technicians WHERE id = $1', [ids.tech]);
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.admin]);
  await new Promise((resolve) => server.close(resolve));
});

test('who may ask for items and who may decide them', async () => {
  const access = async (who) => (await requests(who, 'GET', '/access')).data;
  assert.deepEqual(await access('store'), { canAccess: true, canRequest: true, direct: false, canDecide: false, userId: ids.store });
  assert.deepEqual(await access('quote'), { canAccess: true, canRequest: false, direct: false, canDecide: true, userId: ids.quote });
  assert.deepEqual(await access('both'), { canAccess: true, canRequest: true, direct: true, canDecide: true, userId: ids.both });
  assert.equal((await access('admin')).canDecide, true);
  assert.equal((await access('tech')).canAccess, false);
  assert.equal((await requests('tech', 'GET', '/')).status, 403, 'technicians never see the list');
  assert.equal((await requests('quote', 'POST', '/', { model_no: 'x' })).status, 403, 'only Store Managers ask for items');
});

test('Stock sees the shared item list without prices, and only finished items', async () => {
  const done = await quoteItem('VISIBLE', { price: 45678 });
  await pool.query(`INSERT INTO quote_items (group_id, category_id, model_no, model_name, price) VALUES ($1, NULL, $2, $3, 1)`,
    [brand.id, model('NOCAT'), tag('NOCAT')]);
  const rows = (await requests('store', 'GET', `/catalog?search=${encodeURIComponent(suffix)}&limit=50`)).data;
  const hit = rows.find((r) => r.quote_item_id === done);
  assert.ok(hit, 'a finished item is listed');
  assert.equal(hit.stock_item_id, null);
  assert.ok(!('price' in hit), 'no price reaches Stock');
  assert.ok(!JSON.stringify(rows).includes('45678'), 'the price appears nowhere in the response');
  assert.ok(!rows.some((r) => r.model_no === model('NOCAT')), 'an item without a category is left out');
});

test('Inward of a list item: serials optional, the rest counted as "no serial yet"', async () => {
  const q = await quoteItem('CODEC');
  const res = await inward('store', [{ quote_item_id: q, serialised: true, qty: 5, unit_cost: 100, serials: ['C-1', 'C-2'] }]);
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.data.status, 'posted');
  assert.match(res.data.doc_no, /^IN\//);
  const id = await stockRowOf(q);
  let detail = await item(id);
  assert.equal(detail.item.qty_store, 5);
  assert.equal(detail.item.serialised, true, 'the line chose serial tracking for an item new to the store');
  assert.equal(detail.item.no_serial, 3);
  assert.deepEqual(detail.serial_sources.map((s) => [s.doc_no, s.without_serial]), [[res.data.doc_no, 3]]);

  // More serials than units, or a serial already in stock, is refused.
  const tooMany = await inward('store', [{ item_id: id, qty: 1, serials: ['C-8', 'C-9'] }]);
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.error, /2 serial numbers for 1 unit/);
  const twin = await inward('store', [{ item_id: id, qty: 1, serials: ['c-1'] }]);
  assert.equal(twin.status, 400);
  assert.match(twin.error, /C-1 is already recorded/i);

  // Outward needs the exact units; units with no serial can't be picked.
  const noPick = await stock('store', 'POST', '/documents', { doc_type: 'dc', customer_id: customer.id, lines: [{ item_id: id, qty: 1 }] });
  assert.equal(noPick.status, 400);
  assert.match(noPick.error, /choose exactly 1 serial number.*3 units in the store have no serial number yet/);
  const out = await stock('store', 'POST', '/documents', { doc_type: 'dc', customer_id: customer.id, lines: [{ item_id: id, qty: 1, serials: ['C-1'] }] });
  assert.equal(out.status, 201, JSON.stringify(out.json));
  detail = await item(id);
  assert.equal(detail.item.qty_store, 4);
  assert.equal(detail.item.no_serial, 3, 'the unit that left had its serial; the blanks are untouched');

  // Serials added later: no more than the units without one.
  const over = await stock('store', 'POST', `/items/${id}/serials`, { serials: ['C-3', 'C-4', 'C-5', 'C-6'] });
  assert.equal(over.status, 400);
  assert.match(over.error, /Only 3 units in the store have no serial number/);
  const dupe = await stock('store', 'POST', `/items/${id}/serials`, { serials: ['C-2'] });
  assert.equal(dupe.status, 400);
  assert.match(dupe.error, /C-2 is already recorded/);
  const added = await stock('store', 'POST', `/items/${id}/serials`, { serials: ['C-3', 'C-4'], document_id: res.data.id });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.equal(added.data.item.no_serial, 1);
  assert.equal(added.data.serial_sources[0].without_serial, 1);
  assert.equal(added.data.serials.find((s) => s.serial === 'C-3').origin_doc_no, res.data.doc_no, 'filed under the Inward it came in on');
  assert.equal((await stock('store2', 'POST', `/items/${id}/serials`, { serials: ['C-5', 'C-6'] })).status, 400);

  // A typo fixed: the documents show the new serial, the change is logged.
  const fix = await stock('store', 'PATCH', `/items/${id}/serials`, { from: 'c-2', to: 'C-22' });
  assert.equal(fix.status, 200, JSON.stringify(fix.json));
  assert.deepEqual(fix.data.serial_edits.map((e) => [e.old_serial, e.new_serial]), [['C-2', 'C-22']]);
  const doc = (await stock('store', 'GET', `/documents/${res.data.id}`)).data;
  assert.deepEqual(doc.lines[0].serials, ['C-1', 'C-22']);
  const sold = await stock('store', 'PATCH', `/items/${id}/serials`, { from: 'C-1', to: 'C-11' });
  assert.equal(sold.status, 400);
  assert.match(sold.error, /Only the serial number of a unit in the store/);
  const clash = await stock('store', 'PATCH', `/items/${id}/serials`, { from: 'C-3', to: 'c-4' });
  assert.equal(clash.status, 400);
  assert.match(clash.error, /C-4 is already recorded/);
});

test('a count going down may take units without a serial; going up may bring them', async () => {
  const q = await quoteItem('MIC');
  await inward('store', [{ quote_item_id: q, serialised: true, qty: 3, serials: ['M-1'] }]);
  const id = await stockRowOf(q);
  const down = await stock('store', 'POST', '/documents', { doc_type: 'correction', direction: -1, reason: 'Count short', lines: [{ item_id: id, qty: 3 }] });
  assert.equal(down.status, 400, 'only 2 units have no serial');
  assert.match(down.error, /only 2 units in the store have no serial number/);
  const ok = await stock('store', 'POST', '/documents', { doc_type: 'correction', direction: -1, reason: 'Count short', lines: [{ item_id: id, qty: 2 }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.equal(ok.data.status, 'pending');
  const approved = await stock('admin', 'POST', `/documents/${ok.data.id}/decision`, { decision: 'approve' });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const detail = await item(id);
  assert.equal(detail.item.qty_store, 1);
  assert.equal(detail.item.no_serial, 0, 'M-1 is the one left');
});

test('serial tracking can be switched on later, but not with units out, and not off once serials exist', async () => {
  const q = await quoteItem('CABLE');
  await inward('store', [{ quote_item_id: q, qty: 4 }]);
  const id = await stockRowOf(q);
  assert.equal((await item(id)).item.serialised, false);
  const issue = await stock('store', 'POST', '/documents', { doc_type: 'dc', customer_id: customer.id, returnable: true, lines: [{ item_id: id, qty: 1 }] });
  assert.equal(issue.status, 201);
  const blocked = await stock('store', 'PATCH', `/items/${id}`, { serialised: true, min_qty: 1 });
  assert.equal(blocked.status, 400);
  assert.match(blocked.error, /now 1 out, 0 faulty/);
  const back = await stock('store', 'POST', '/documents', { doc_type: 'return', parent_id: issue.data.id, lines: [{ item_id: id, qty: 1 }] });
  assert.equal(back.status, 201, JSON.stringify(back.json));
  const on = await stock('store', 'PATCH', `/items/${id}`, { serialised: true, min_qty: 1 });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal(on.data.no_serial, 4, 'the units already in the store wait for their serials');
  assert.equal((await stock('store', 'PATCH', `/items/${id}`, { serialised: false })).status, 200, 'still off-able: no serial recorded');
  await stock('store', 'PATCH', `/items/${id}`, { serialised: true });
  await stock('store', 'POST', `/items/${id}/serials`, { serials: ['K-1'] });
  const off = await stock('store', 'PATCH', `/items/${id}`, { serialised: false });
  assert.equal(off.status, 400);
  assert.match(off.error, /serial tracking stays on/);
});

test('a new item asked for from Stock waits; its Inward is held, then posts on approval', async () => {
  const asked = await newRequest('NEWBAR', { serialised: true, min_qty: 2 });
  assert.equal(asked.status, 201, JSON.stringify(asked.json));
  assert.equal(asked.data.direct, false);
  assert.equal(asked.data.request.status, 'pending');
  assert.equal(asked.data.request.price, null, 'the price is left for the approver');
  const stockId = asked.data.stock_item_id;

  // Everyone sees it waiting; Stock lists it, marked.
  for (const who of ['store2', 'quote', 'admin']) {
    assert.ok((await requests(who, 'GET', '/')).data.some((r) => r.id === asked.data.request.id), `${who} sees the pending list`);
  }
  const listed = (await stock('store', 'GET', `/items?search=${encodeURIComponent(model('NEWBAR'))}`)).data.rows;
  assert.equal(listed[0].catalog_status, 'pending');

  // Saved on hold: nothing in stock, the invoice no is taken, no second document.
  const invoice = nextInvoice();
  const held = await stock('store', 'POST', '/documents', {
    doc_type: 'inward', vendor_id: vendor.id, vendor_invoice_no: invoice, lines: [{ item_id: stockId, qty: 3, unit_cost: 250, serials: ['NB-1'] }]
  });
  assert.equal(held.status, 201, JSON.stringify(held.json));
  assert.equal(held.data.status, 'hold');
  assert.equal(held.data.posted_at, null);
  assert.equal((await item(stockId)).item.qty_store, 0);
  const sameInvoice = await stock('store', 'POST', '/documents', {
    doc_type: 'inward', vendor_id: vendor.id, vendor_invoice_no: invoice.toLowerCase(), lines: [{ quote_item_id: await quoteItem('OTHER1'), qty: 1 }]
  });
  assert.equal(sameInvoice.status, 409);
  assert.match(sameInvoice.error, new RegExp(`already entered on ${held.data.doc_no.replaceAll('/', '\\/')}`));
  const twice = await inward('store', [{ item_id: stockId, qty: 1 }]);
  assert.equal(twice.status, 400);
  assert.match(twice.error, /already on IN\//);
  const outward = await stock('store', 'POST', '/documents', { doc_type: 'dc', customer_id: customer.id, lines: [{ item_id: stockId, qty: 1 }] });
  assert.equal(outward.status, 400);
  assert.match(outward.error, /waiting for approval/);
  assert.equal((await stock('store', 'GET', '/summary')).data.on_hold >= 1, true);

  // The approver adds the price; the item joins the list and the Inward posts.
  const noPrice = await requests('quote', 'POST', `/${asked.data.request.id}/approve`, { ...asked.data.request, group_id: brand.id, category_id: category.id, price: '' });
  assert.equal(noPrice.status, 400);
  assert.match(noPrice.error, /Price is required/);
  const approved = await requests('quote', 'POST', `/${asked.data.request.id}/approve`, {
    group_id: brand.id, category_id: category.id, model_no: model('NEWBAR'), model_name: tag('NEWBAR'), price: 9999, note: 'Checked'
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  assert.deepEqual(approved.data.posted, [held.data.doc_no]);
  assert.equal(approved.data.request.status, 'approved');
  assert.equal(approved.data.request.decided_by_name, tag('quote'));
  const detail = await item(stockId);
  assert.equal(detail.item.catalog_status, 'approved');
  assert.equal(detail.item.qty_store, 3);
  assert.equal(detail.item.no_serial, 2);
  assert.equal(detail.item.min_qty, 2, 'the store settings from the request are kept');
  assert.equal((await stock('store', 'GET', `/documents/${held.data.id}`)).data.status, 'posted');
  const inQuotes = (await api('quote', 'GET', `/quotes/items?search=${encodeURIComponent(model('NEWBAR'))}`)).data.rows;
  assert.equal(inQuotes.length, 1);
  assert.equal(inQuotes[0].price, 9999);
  assert.equal((await requests('quote', 'POST', `/${asked.data.request.id}/approve`, { group_id: brand.id })).status, 400, 'decided once only');
});

test('the person who asked can never approve their own item', async () => {
  const asked = await newRequest('SELFIE');
  assert.equal(asked.status, 201);
  await pool.query('INSERT INTO quote_managers(back_office_id) VALUES ($1)', [ids.store]);
  try {
    const self = await requests('store', 'POST', `/${asked.data.request.id}/reject`, { note: 'nope' });
    assert.equal(self.status, 403);
    assert.match(self.error, /someone else has to approve it/);
  } finally {
    await pool.query('DELETE FROM quote_managers WHERE back_office_id = $1', [ids.store]);
  }
  assert.equal((await requests('store2', 'POST', `/${asked.data.request.id}/reject`, { note: 'x' })).status, 403, 'a Store Manager cannot decide');
  assert.equal((await requests('admin', 'POST', `/${asked.data.request.id}/reject`, { note: 'Not stocked' })).status, 200);
});

test('the list never gets the same item twice', async () => {
  const existing = await quoteItem('DUPE');
  const byModel = await newRequest('DUPE', { model_name: tag('DUPE other words') });
  assert.equal(byModel.status, 409);
  assert.equal(byModel.json.details.existing.id, existing);
  const byName = await newRequest('DIFFERENT', { model_name: tag('DUPE') });
  assert.equal(byName.status, 409);
  assert.match(byName.error, /already has the description/);
  const lowerBrand = await requests('store', 'POST', '/', {
    group_name: brand.name.toUpperCase(), category_id: category.id, model_no: model('dupe'), model_name: tag('DUPE 3')
  });
  assert.equal(lowerBrand.status, 409, 'a "new" brand that matches one in the list is that brand');
  assert.equal((await newRequest('WAITING')).status, 201);
  const again = await newRequest('WAITING', { model_name: tag('WAITING again') });
  assert.equal(again.status, 409);
  assert.match(again.error, /already asked for by .* waiting for approval/);
});

test('a new brand and category are created only when the item is approved', async () => {
  const asked = await requests('store', 'POST', '/', {
    group_name: tag('NewBrand'), category_name: tag('NewCat'), model_no: model('NB'), model_name: tag('NB')
  });
  assert.equal(asked.status, 201, JSON.stringify(asked.json));
  assert.equal(asked.data.request.new_group, true);
  assert.equal((await pool.query('SELECT 1 FROM quote_groups WHERE name = $1', [tag('NewBrand')])).rowCount, 0);
  const approved = await requests('admin', 'POST', `/${asked.data.request.id}/approve`, {
    group_name: tag('NewBrand'), category_name: tag('NewCat'), model_no: model('NB'), model_name: tag('NB'), price: 10
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const { rows } = await pool.query(
    `SELECT g.name AS brand, c.name AS cat FROM quote_items q JOIN quote_groups g ON g.id = q.group_id
       JOIN quote_categories c ON c.id = q.category_id WHERE q.id = $1`, [approved.data.request.quote_item_id]);
  assert.deepEqual(rows[0], { brand: tag('NewBrand'), cat: tag('NewCat') });
  assert.equal(approved.data.request.decided_by_name, tag('Admin'));
});

test('"already in the list": the request becomes that item and its Inward moves onto it', async () => {
  const target = await quoteItem('TARGET');
  await inward('store', [{ quote_item_id: target, qty: 2, unit_cost: 100 }]);
  const targetStock = await stockRowOf(target);
  const asked = await newRequest('TARGETISH');
  const held = await inward('store', [{ item_id: asked.data.stock_item_id, qty: 3, unit_cost: 200 }]);
  assert.equal(held.data.status, 'hold');
  const merged = await requests('quote', 'POST', `/${asked.data.request.id}/merge`, { quote_item_id: target, note: 'Same product' });
  assert.equal(merged.status, 200, JSON.stringify(merged.json));
  assert.deepEqual(merged.data.posted, [held.data.doc_no]);
  assert.equal(merged.data.request.status, 'merged');
  assert.equal(merged.data.request.result_model_no, model('TARGET'));
  const detail = await item(targetStock);
  assert.equal(detail.item.qty_store, 5);
  assert.equal(detail.item.avg_cost, 160, 'weighted: (2×100 + 3×200) / 5');
  assert.equal((await pool.query('SELECT 1 FROM stock_items WHERE id = $1', [asked.data.stock_item_id])).rowCount, 0, 'the placeholder row is gone');
});

test('pointing a request at an archived item leaves its Inward on hold with the reason', async () => {
  const target = await quoteItem('OLDONE');
  await inward('store', [{ quote_item_id: target, qty: 1 }]);
  const targetStock = await stockRowOf(target);
  assert.equal((await stock('store', 'DELETE', `/items/${targetStock}`, { archive: true })).status, 200);
  const asked = await newRequest('OLDONE2');
  const held = await inward('store', [{ item_id: asked.data.stock_item_id, qty: 1 }]);
  const merged = await requests('quote', 'POST', `/${asked.data.request.id}/merge`, { quote_item_id: target });
  assert.equal(merged.status, 200);
  assert.deepEqual(merged.data.posted, []);
  const doc = (await stock('store', 'GET', `/documents/${held.data.id}`)).data;
  assert.equal(doc.status, 'hold');
  assert.match(doc.hold_note, /is archived/);
  assert.equal((await stock('store', 'POST', `/items/${targetStock}/restore`)).status, 200);
  // Editing it (as it is) posts it now that nothing waits.
  const edited = await stock('store2', 'PUT', `/documents/${held.data.id}`, {
    vendor_id: vendor.id, vendor_invoice_no: doc.vendor_invoice_no, lines: [{ item_id: targetStock, qty: 1 }]
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.data.status, 'posted');
  assert.equal(edited.data.doc_no, held.data.doc_no, 'it keeps its number');
});

test('a rejected item: its Inward is flagged, then fixed by editing or withdrawn', async () => {
  const keep = await quoteItem('KEEPER');
  const asked = await newRequest('REJECTME');
  const held = await inward('store', [{ quote_item_id: keep, qty: 2 }, { item_id: asked.data.stock_item_id, qty: 1 }]);
  assert.equal(held.data.status, 'hold');
  assert.equal(await stockRowOf(keep) && (await item(await stockRowOf(keep))).item.qty_store, 0, 'nothing posts while on hold');
  assert.equal((await requests('quote', 'POST', `/${asked.data.request.id}/reject`, {})).status, 400, 'a reason is required');
  const rejected = await requests('quote', 'POST', `/${asked.data.request.id}/reject`, { note: 'Use the KEEPER item' });
  assert.equal(rejected.status, 200);
  let doc = (await stock('store', 'GET', `/documents/${held.data.id}`)).data;
  assert.equal(doc.status, 'hold');
  assert.match(doc.hold_note, /was rejected by .*Use the KEEPER item/);
  assert.equal(doc.lines.find((l) => l.item_id === asked.data.stock_item_id).catalog_status, 'rejected');
  assert.ok(!(await stock('store', 'GET', `/items?search=${encodeURIComponent(model('REJECTME'))}`)).data.rows.length, 'a rejected item leaves the Stock list');

  // Keeping the rejected line is refused; dropping it posts the rest.
  const stillThere = await stock('store', 'PUT', `/documents/${held.data.id}`, {
    vendor_id: vendor.id, vendor_invoice_no: doc.vendor_invoice_no, lines: doc.lines.map((l) => ({ item_id: l.item_id, qty: l.qty }))
  });
  assert.equal(stillThere.status, 400);
  assert.match(stillThere.error, /was rejected/);
  const fixed = await stock('store', 'PUT', `/documents/${held.data.id}`, {
    vendor_id: vendor.id, vendor_invoice_no: doc.vendor_invoice_no, lines: [{ quote_item_id: keep, qty: 3 }]
  });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.json));
  assert.equal(fixed.data.status, 'posted');
  assert.equal((await item(await stockRowOf(keep))).item.qty_store, 3);
  assert.equal((await stock('store', 'PUT', `/documents/${held.data.id}`, { vendor_id: vendor.id, vendor_invoice_no: 'x', lines: [] })).status, 409,
    'a posted Inward cannot be edited');

  // Withdrawn by another Store Manager: its invoice no is free again.
  const asked2 = await newRequest('WITHDRAWN');
  const held2 = await inward('store', [{ item_id: asked2.data.stock_item_id, qty: 1 }]);
  const withdrawn = await stock('store2', 'POST', `/documents/${held2.data.id}/withdraw`);
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.json));
  const reuse = await stock('store', 'POST', '/documents', {
    doc_type: 'inward', vendor_id: vendor.id, vendor_invoice_no: held2.data.vendor_invoice_no, lines: [{ quote_item_id: keep, qty: 1 }]
  });
  assert.equal(reuse.status, 201, JSON.stringify(reuse.json));
});

test('a Store Manager who is also a Quote Manager adds straight to the list (with a price)', async () => {
  const missing = await requests('both', 'POST', '/', {
    group_id: brand.id, category_id: category.id, model_no: model('DIRECT2'), model_name: tag('DIRECT2')
  });
  assert.equal(missing.status, 400);
  assert.match(missing.error, /Price is required/);
  const direct = await requests('both', 'POST', '/', {
    group_id: brand.id, category_id: category.id, model_no: model('DIRECT2'), model_name: tag('DIRECT2'), price: 500, serialised: true
  });
  assert.equal(direct.status, 201, JSON.stringify(direct.json));
  assert.equal(direct.data.direct, true);
  const detail = await item(direct.data.stock_item_id);
  assert.equal(detail.item.catalog_status, 'approved');
  assert.equal(detail.item.serialised, true);
  const posted = await inward('both', [{ item_id: direct.data.stock_item_id, qty: 1 }]);
  assert.equal(posted.data.status, 'posted');
});

test('Quotations cannot delete an item the store has moved; an untouched stock row goes with it', async () => {
  const used = await quoteItem('USED');
  await inward('store', [{ quote_item_id: used, qty: 1 }]);
  const blocked = await api('quote', 'POST', '/quotes/items/delete', { ids: [used] });
  assert.equal(blocked.status, 400);
  assert.match(blocked.error, /used in Stock/);
  const idle = await quoteItem('IDLE');
  await pool.query('INSERT INTO stock_items (quote_item_id) VALUES ($1)', [idle]);
  const removed = await api('quote', 'POST', '/quotes/items/delete', { ids: [idle] });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.data.deleted, 1);
  assert.equal(await stockRowOf(idle), undefined);
});

test('archive, unit cost and invoice rules still hold', async () => {
  const q = await quoteItem('ARCH');
  const first = await inward('store', [{ quote_item_id: q, qty: 2 }]);
  assert.equal(first.data.lines[0].unit_cost, null, 'unit cost stays optional');
  const id = await stockRowOf(q);
  const unconfirmed = await stock('store', 'DELETE', `/items/${id}`);
  assert.equal(unconfirmed.status, 409);
  assert.equal((await stock('store', 'DELETE', `/items/${id}`, { archive: true, reason: 'Old' })).status, 200);
  const frozen = await inward('store', [{ item_id: id, qty: 1 }]);
  assert.equal(frozen.status, 400);
  assert.match(frozen.error, /archived/);
  const viaList = await inward('store', [{ quote_item_id: q, qty: 1 }]);
  assert.equal(viaList.status, 400, 'picking it from the list again does not get round the archive');
  assert.equal((await stock('store', 'POST', `/items/${id}/restore`)).status, 200);
  const future = await inward('store', [{ item_id: id, qty: 1 }], { vendor_invoice_date: '2999-01-01' });
  assert.equal(future.status, 400);
  assert.match(future.error, /invoice date cannot be in the future/);
  const noVendor = await stock('store', 'POST', '/documents', { doc_type: 'inward', vendor_invoice_no: nextInvoice(), lines: [{ item_id: id, qty: 1 }] });
  assert.equal(noVendor.status, 400);
  assert.match(noVendor.error, /Vendor is required/);
  // A never-moved stock row is just taken off the list.
  const idle = await quoteItem('IDLE2');
  const direct = await pool.query('INSERT INTO stock_items (quote_item_id) VALUES ($1) RETURNING id', [idle]);
  assert.deepEqual((await stock('store', 'DELETE', `/items/${direct.rows[0].id}`)).data, { deleted: true, archived: false });
  assert.equal((await pool.query('SELECT 1 FROM quote_items WHERE id = $1', [idle])).rowCount, 1, 'the item stays in the shared list');
});

test('the old Stock catalog and Excel import are gone', async () => {
  assert.equal((await stock('store', 'POST', '/items/import', { rows: [] })).status, 404);
  assert.equal((await stock('store', 'POST', '/brands', { name: 'x' })).status, 404);
  assert.equal((await stock('store', 'POST', '/items', { model_no: 'x' })).status, 404);
  const brands = (await stock('store', 'GET', '/brands')).data;
  assert.ok(brands.some((b) => b.id === brand.id), 'the side list shows shared brands the store holds');
});

test('technicians see store quantities of list items only, never a new item waiting', async () => {
  const asked = await newRequest('TECHHIDE');
  assert.equal(asked.status, 201);
  const office = (await stock('store', 'GET', `/items?search=${encodeURIComponent(model('TECHHIDE'))}`)).data.rows;
  assert.equal(office.length, 1);
  const tech = await stock('tech', 'GET', `/items?search=${encodeURIComponent(model('TECHHIDE'))}`);
  assert.equal(tech.status, 200);
  assert.equal(tech.data.rows.length, 0);
  const anyCost = await stock('tech', 'GET', `/items?search=${encodeURIComponent(suffix)}&limit=200`);
  assert.ok(anyCost.data.rows.length > 0 && anyCost.data.rows.every((r) => !('avg_cost' in r) && !('value' in r)), 'no costs for technicians');
});
