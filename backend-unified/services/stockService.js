// Stock Register (migration 058). The store's physical stock: a Brand >
// Category > Item catalog of its own, and documents that move stock between
// states (store / out / client / faulty / gone). Reads tickets, customers,
// locations and technicians; writes only stock_* tables.
import { query, withTransaction } from '../config/database.js';

const fail = (status, message, details) => Object.assign(new Error(message), { status, details });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A part out with a technician longer than this is flagged overdue.
export const OVERDUE_DAYS = 7;

// ---- field parsing ----

function text(value, label, max, { required = false } = {}) {
  const s = value == null ? '' : String(value).trim();
  if (!s) {
    if (required) throw fail(400, `${label} is required`);
    return null;
  }
  if (s.length > max) throw fail(400, `${label} must be ${max} characters or fewer`);
  return s;
}

function int(value, label, { min = 0, max = 1e6, required = false, fallback = null } = {}) {
  if (value === '' || value == null) {
    if (required) throw fail(400, `${label} is required`);
    return fallback;
  }
  const n = Number(value);
  if (!Number.isInteger(n)) throw fail(400, `${label} must be a whole number`);
  if (n < min || n > max) throw fail(400, `${label} must be between ${min} and ${max}`);
  return n;
}

function money(value, label, { required = false } = {}) {
  if (value === '' || value == null) {
    if (required) throw fail(400, `${label} is required`);
    return null;
  }
  const raw = typeof value === 'string' ? Number(value.replace(/[,₹\s]/g, '')) : Number(value);
  if (!Number.isFinite(raw) || raw < 0 || raw > 1e11) throw fail(400, `${label} must be a valid amount`);
  return Math.round((raw + Number.EPSILON) * 100) / 100;
}

function uuid(value, label) {
  if (!UUID.test(String(value || ''))) throw fail(400, `${label} is invalid`);
  return value;
}

function date(value, label, { required = false } = {}) {
  if (value === '' || value == null) {
    if (required) throw fail(400, `${label} is required`);
    return null;
  }
  const s = String(value);
  const parsed = DATE.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
    throw fail(400, `${label} must be a valid date`);
  }
  return s;
}

const toNum = (row, fields) => {
  for (const f of fields) if (row[f] != null) row[f] = Number(row[f]);
  return row;
};

// Dates are India dates: the store works in IST, so "today" and week cuts
// follow Indian midnight, not UTC.
export const istToday = (now = Date.now()) => new Date(now + 330 * 60000).toISOString().slice(0, 10);
const istStart = (day) => `${day}T00:00:00+05:30`;
const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

// Financial year label for a date: April–March, "26-27".
export function fyLabel(day) {
  const [y, m] = day.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

const nameTaken = (what) => (error) => {
  if (error.code === '23505') throw fail(400, `A ${what} with this name already exists`);
  throw error;
};

// ============================================
// STORE MANAGER TAG (Super Admin, from the Back-Office roster)
// ============================================

export async function listStockManagerIds() {
  const { rows } = await query('SELECT back_office_id FROM stock_managers');
  return rows.map((row) => row.back_office_id);
}

export async function setStockManager(backOfficeId, enabled, adminId) {
  uuid(backOfficeId, 'Back-Office employee');
  if (enabled) {
    const { rows } = await query('SELECT is_active FROM back_office WHERE id = $1', [backOfficeId]);
    if (!rows[0]) throw fail(404, 'Back-Office employee not found');
    if (!rows[0].is_active) throw fail(400, 'This employee is no longer active');
    await query(
      'INSERT INTO stock_managers (back_office_id, granted_by) VALUES ($1, $2) ON CONFLICT (back_office_id) DO NOTHING',
      [backOfficeId, adminId]
    );
  } else {
    await query('DELETE FROM stock_managers WHERE back_office_id = $1', [backOfficeId]);
  }
  return { back_office_id: backOfficeId, is_stock_manager: Boolean(enabled) };
}

// ============================================
// CATALOG: BRANDS > CATEGORIES > ITEMS
// ============================================
// Same rules as the quotation catalog, in stock_* tables of its own.

export async function listBrands() {
  const { rows } = await query(`
    SELECT b.id, b.name, b.created_at, b.updated_at,
           (SELECT count(*)::int FROM stock_items i WHERE i.brand_id = b.id) AS item_count,
           COALESCE((
             SELECT json_agg(json_build_object(
                      'id', c.id, 'name', c.name,
                      'item_count', (SELECT count(*) FROM stock_items i WHERE i.brand_id = b.id AND i.category_id = c.id)
                    ) ORDER BY lower(c.name))
               FROM stock_brand_categories bc JOIN stock_categories c ON c.id = bc.category_id
              WHERE bc.brand_id = b.id), '[]') AS categories
      FROM stock_brands b
     ORDER BY lower(b.name)`);
  return rows;
}

export async function createBrand(body, userId) {
  const name = text(body.name, 'Brand name', 120, { required: true });
  const { rows } = await query(
    'INSERT INTO stock_brands (name, created_by) VALUES ($1, $2) RETURNING id, name, created_at, updated_at',
    [name, userId]
  ).catch(nameTaken('brand'));
  return { ...rows[0], item_count: 0, categories: [] };
}

export async function renameBrand(id, body) {
  const name = text(body.name, 'Brand name', 120, { required: true });
  const { rows } = await query(
    'UPDATE stock_brands SET name = $2 WHERE id = $1 RETURNING id, name, created_at, updated_at',
    [uuid(id, 'Brand'), name]
  ).catch(nameTaken('brand'));
  if (!rows[0]) throw fail(404, 'Brand not found');
  return rows[0];
}

export async function deleteBrand(id) {
  const { rows } = await query('SELECT count(*)::int AS n FROM stock_items WHERE brand_id = $1', [uuid(id, 'Brand')]);
  if (rows[0].n > 0) throw fail(400, `This brand still has ${rows[0].n} item(s).`);
  const { rowCount } = await query('DELETE FROM stock_brands WHERE id = $1', [id]);
  if (!rowCount) throw fail(404, 'Brand not found');
}

export async function listCategories() {
  const { rows } = await query(`
    SELECT c.id, c.name,
           (SELECT count(*)::int FROM stock_items i WHERE i.category_id = c.id) AS item_count,
           (SELECT count(*)::int FROM stock_brand_categories bc WHERE bc.category_id = c.id) AS group_count
      FROM stock_categories c
     ORDER BY lower(c.name)`);
  return rows;
}

// Optionally linked straight into a brand (the usual way to add one).
export async function createCategory(body, userId) {
  const name = text(body.name, 'Category name', 120, { required: true });
  const brandId = body.brand_id ? uuid(body.brand_id, 'Brand') : null;
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      'INSERT INTO stock_categories (name, created_by) VALUES ($1, $2) RETURNING id, name',
      [name, userId]
    ).catch(nameTaken('category'));
    if (brandId) {
      await client.query('INSERT INTO stock_brand_categories (brand_id, category_id) VALUES ($1, $2)', [brandId, rows[0].id])
        .catch((error) => { if (error.code === '23503') throw fail(404, 'Brand not found'); throw error; });
    }
    return { ...rows[0], item_count: 0, group_count: brandId ? 1 : 0 };
  });
}

export async function renameCategory(id, body) {
  const name = text(body.name, 'Category name', 120, { required: true });
  const { rows } = await query(
    'UPDATE stock_categories SET name = $2 WHERE id = $1 RETURNING id, name',
    [uuid(id, 'Category'), name]
  ).catch(nameTaken('category'));
  if (!rows[0]) throw fail(404, 'Category not found');
  return rows[0];
}

export async function deleteCategory(id) {
  const { rows } = await query(
    `SELECT (SELECT count(*)::int FROM stock_items WHERE category_id = $1) AS items,
            (SELECT count(*)::int FROM stock_brand_categories WHERE category_id = $1) AS brands`,
    [uuid(id, 'Category')]
  );
  if (rows[0].items > 0) throw fail(400, `This category still has ${rows[0].items} item(s).`);
  if (rows[0].brands > 0) throw fail(400, `${rows[0].brands} brand(s) still use this category. Remove it from them first.`);
  const { rowCount } = await query('DELETE FROM stock_categories WHERE id = $1', [id]);
  if (!rowCount) throw fail(404, 'Category not found');
}

export async function linkCategory(brandId, categoryId) {
  await query(
    'INSERT INTO stock_brand_categories (brand_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [uuid(brandId, 'Brand'), uuid(categoryId, 'Category')]
  ).catch((error) => { if (error.code === '23503') throw fail(404, 'Brand or category not found'); throw error; });
}

export async function unlinkCategory(brandId, categoryId) {
  const { rows } = await query(
    'SELECT count(*)::int AS n FROM stock_items WHERE brand_id = $1 AND category_id = $2',
    [uuid(brandId, 'Brand'), uuid(categoryId, 'Category')]
  );
  if (rows[0].n > 0) throw fail(400, `${rows[0].n} item(s) of this brand are in this category. Move them first.`);
  await query('DELETE FROM stock_brand_categories WHERE brand_id = $1 AND category_id = $2', [brandId, categoryId]);
}

// ---- items ----

const ITEM_SELECT = `
  SELECT i.id, i.brand_id, b.name AS brand_name, i.category_id, c.name AS category_name, i.model_no, i.name,
         i.serialised, i.min_qty, i.qty_store, i.qty_out, i.qty_faulty, i.qty_client, i.avg_cost,
         (SELECT max(d.posted_at) FROM stock_movements m JOIN stock_documents d ON d.id = m.document_id
           WHERE m.item_id = i.id AND d.posted_at IS NOT NULL) AS last_movement_at,
         i.created_at, i.updated_at
    FROM stock_items i
    JOIN stock_brands b ON b.id = i.brand_id
    JOIN stock_categories c ON c.id = i.category_id`;

// Technicians never see what the company paid.
const itemRow = (row, mode) => {
  toNum(row, ['avg_cost']);
  row.stock_status = row.qty_store === 0 ? 'out' : row.qty_store <= row.min_qty ? 'low' : 'in';
  if (mode === 'tech') {
    delete row.avg_cost;
    return row;
  }
  row.value = Math.round(row.qty_store * row.avg_cost * 100) / 100;
  return row;
};

export function parseItem(body) {
  return {
    brand_id: uuid(body.brand_id, 'Brand'),
    category_id: uuid(body.category_id, 'Category'),
    model_no: text(body.model_no, 'Model no', 100, { required: true }),
    name: text(body.name, 'Item name', 200, { required: true }),
    serialised: body.serialised === true,
    min_qty: int(body.min_qty, 'Low-stock alert', { max: 100000, fallback: 0 })
  };
}

const itemTaken = (error) => {
  if (error.code === '23505') throw fail(400, 'This brand already has an item with this model no');
  if (error.code === '23503') throw fail(400, 'Brand or category not found');
  throw error;
};

const STATUS_SQL = {
  in: 'i.qty_store > i.min_qty AND i.qty_store > 0',
  low: 'i.qty_store > 0 AND i.qty_store <= i.min_qty',
  out: 'i.qty_store = 0',
  with_techs: 'i.qty_out > 0',
  faulty: 'i.qty_faulty > 0'
};

export async function listItems({ search, brand_id, category_id, status, page = 1, limit = 50 } = {}, mode) {
  const where = [];
  const values = [];
  if (brand_id) { values.push(uuid(brand_id, 'Brand')); where.push(`i.brand_id = $${values.length}`); }
  if (category_id) { values.push(uuid(category_id, 'Category')); where.push(`i.category_id = $${values.length}`); }
  if (status) {
    if (!STATUS_SQL[status]) throw fail(400, 'Unknown stock status filter');
    where.push(STATUS_SQL[status]);
  }
  const term = String(search || '').trim();
  if (term) {
    values.push(`%${term.replace(/[%_\\]/g, '\\$&')}%`);
    const p = `$${values.length}`;
    where.push(`(i.name ILIKE ${p} OR i.model_no ILIKE ${p} OR b.name ILIKE ${p} OR c.name ILIKE ${p}
                 OR EXISTS (SELECT 1 FROM stock_serials s WHERE s.item_id = i.id AND s.serial ILIKE ${p}))`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const offset = (Math.max(Number.parseInt(page, 10) || 1, 1) - 1) * size;
  const [{ rows }, { rows: countRows }] = await Promise.all([
    query(`${ITEM_SELECT} ${whereSql} ORDER BY lower(b.name), lower(c.name), lower(i.name) LIMIT ${size} OFFSET ${offset}`, values),
    query(`SELECT count(*)::int AS n FROM stock_items i
             JOIN stock_brands b ON b.id = i.brand_id JOIN stock_categories c ON c.id = i.category_id ${whereSql}`, values)
  ]);
  return { rows: rows.map((r) => itemRow(r, mode)), total: countRows[0].n, page: offset / size + 1, limit: size };
}

export async function stockSummary(mode) {
  const { rows } = await query(`
    SELECT count(*)::int AS items,
           count(*) FILTER (WHERE ${STATUS_SQL.low})::int AS low,
           count(*) FILTER (WHERE ${STATUS_SQL.out})::int AS out_of_stock,
           COALESCE(sum(qty_out), 0)::int AS units_out,
           COALESCE(sum(qty_faulty), 0)::int AS units_faulty,
           COALESCE(sum(qty_store * avg_cost), 0)::numeric(16, 2) AS value
      FROM stock_items i`);
  const { rows: pending } = await query("SELECT count(*)::int AS n FROM stock_documents WHERE status = 'pending'");
  const summary = { ...rows[0], value: Number(rows[0].value), pending_approvals: pending[0].n };
  if (mode === 'tech') delete summary.value;
  return summary;
}

async function getItem(id, mode, db = { query }) {
  const { rows } = await db.query(`${ITEM_SELECT} WHERE i.id = $1`, [id]);
  if (!rows[0]) throw fail(404, 'Item not found');
  return itemRow(rows[0], mode);
}

export async function createItem(body, userId) {
  const item = parseItem(body);
  const id = await withTransaction(async (client) => {
    await client.query('INSERT INTO stock_brand_categories (brand_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [item.brand_id, item.category_id]).catch(itemTaken);
    const { rows } = await client.query(
      `INSERT INTO stock_items (brand_id, category_id, model_no, name, serialised, min_qty, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [item.brand_id, item.category_id, item.model_no, item.name, item.serialised, item.min_qty, userId]
    ).catch(itemTaken);
    return rows[0].id;
  });
  return getItem(id);
}

export async function updateItem(id, body, userId) {
  const item = parseItem(body);
  await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT serialised, qty_store + qty_out + qty_faulty + qty_client AS moved FROM stock_items WHERE id = $1 FOR UPDATE',
      [uuid(id, 'Item')]
    );
    if (!rows[0]) throw fail(404, 'Item not found');
    // Serial tracking can't be switched once units exist: earlier moves have none.
    const used = rows[0].moved > 0 || (await client.query('SELECT 1 FROM stock_movements WHERE item_id = $1 LIMIT 1', [id])).rowCount > 0;
    if (used && rows[0].serialised !== item.serialised) {
      throw fail(400, 'Serial tracking can only be changed before the item has any stock movements');
    }
    await client.query('INSERT INTO stock_brand_categories (brand_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [item.brand_id, item.category_id]).catch(itemTaken);
    await client.query(
      `UPDATE stock_items SET brand_id = $2, category_id = $3, model_no = $4, name = $5, serialised = $6, min_qty = $7,
              updated_by = $8 WHERE id = $1`,
      [id, item.brand_id, item.category_id, item.model_no, item.name, item.serialised, item.min_qty, userId]
    ).catch(itemTaken);
  });
  return getItem(id);
}

export async function deleteItem(id) {
  const { rowCount: used } = await query('SELECT 1 FROM stock_movements WHERE item_id = $1 LIMIT 1', [uuid(id, 'Item')]);
  if (used) throw fail(400, 'This item has stock history and cannot be deleted');
  const { rowCount } = await query('DELETE FROM stock_items WHERE id = $1', [id]);
  if (!rowCount) throw fail(404, 'Item not found');
}

// Item page: the item, its serials, and its ledger.
export async function getItemDetail(id, mode) {
  const item = await getItem(uuid(id, 'Item'), mode);
  const [{ rows: serials }, { rows: ledger }] = await Promise.all([
    query(`SELECT s.serial, s.state, d.doc_no, d.doc_type, s.updated_at
             FROM stock_serials s LEFT JOIN stock_documents d ON d.id = s.document_id
            WHERE s.item_id = $1 ORDER BY s.state, lower(s.serial)`, [id]),
    query(`SELECT m.qty, m.from_state, m.to_state, m.serials, m.store_after, m.unit_cost,
                  d.id AS document_id, d.doc_no, d.doc_type, d.doc_date::text AS doc_date, d.posted_at, d.returnable,
                  ${PARTY_SQL} AS party
             FROM stock_movements m JOIN stock_documents d ON d.id = m.document_id
             LEFT JOIN stock_vendors v ON v.id = d.vendor_id
             LEFT JOIN technicians t ON t.id = d.technician_id
            WHERE m.item_id = $1 AND d.posted_at IS NOT NULL
            ORDER BY d.posted_at DESC, m.line_no LIMIT 200`, [id])
  ]);
  if (mode === 'tech') ledger.forEach((l) => { delete l.unit_cost; });
  else ledger.forEach((l) => toNum(l, ['unit_cost']));
  return { item, serials, ledger };
}

// ============================================
// LOOKUPS: vendors, customers, sites, tickets, technicians
// ============================================

const likeTerm = (s) => `%${String(s || '').trim().replace(/[%_\\]/g, '\\$&')}%`;

export async function listVendors() {
  const { rows } = await query('SELECT id, name, gstin FROM stock_vendors ORDER BY lower(name)');
  return rows;
}

export async function createVendor(body, userId) {
  const name = text(body.name, 'Vendor name', 160, { required: true });
  const gstin = text(body.gstin, 'GSTIN', 20);
  const { rows } = await query(
    'INSERT INTO stock_vendors (name, gstin, created_by) VALUES ($1, $2, $3) RETURNING id, name, gstin',
    [name, gstin ? gstin.toUpperCase() : null, userId]
  ).catch(nameTaken('vendor'));
  return rows[0];
}

const CUSTOMER_NAME = "COALESCE(NULLIF(btrim(c.company_name), ''), c.name)";

export async function listCustomers({ search } = {}) {
  const term = String(search || '').trim();
  const { rows } = await query(
    `SELECT c.id, ${CUSTOMER_NAME} AS name, c.city FROM customers c
      ${term ? `WHERE ${CUSTOMER_NAME} ILIKE $1 OR c.name ILIKE $1` : ''}
      ORDER BY lower(${CUSTOMER_NAME}) LIMIT 30`,
    term ? [likeTerm(term)] : []
  );
  return rows;
}

export async function listSites(customerId) {
  const { rows } = await query(
    'SELECT id, name, area, city FROM locations WHERE customer_id = $1 ORDER BY lower(name)',
    [uuid(customerId, 'Customer')]
  );
  return rows;
}

// Tickets parts can be issued against: everything not yet resolved.
export async function listTickets({ search } = {}) {
  const term = String(search || '').trim();
  const { rows } = await query(
    `SELECT sr.id, sr.ticket_number, sr.issue_title, sr.status, sr.customer_org, sr.facility_location, sr.room_name,
            COALESCE((
              SELECT json_agg(json_build_object('id', t.id, 'name', t.full_name, 'primary', t.id = sr.assigned_technician_id)
                              ORDER BY (t.id = sr.assigned_technician_id) DESC, t.full_name)
                FROM technicians t
               WHERE t.id = sr.assigned_technician_id
                  OR t.id IN (SELECT technician_id FROM service_request_technicians WHERE service_request_id = sr.id)
            ), '[]') AS technicians
       FROM service_requests sr
      WHERE COALESCE(sr.is_active, true) AND sr.status <> 'resolved'
        ${term ? 'AND (sr.ticket_number ILIKE $1 OR sr.issue_title ILIKE $1 OR sr.customer_org ILIKE $1)' : ''}
      ORDER BY sr.created_at DESC LIMIT 40`,
    term ? [likeTerm(term)] : []
  );
  return rows;
}

export async function listTechnicians() {
  const { rows } = await query(
    'SELECT id, full_name AS name FROM technicians WHERE is_active AND removed_at IS NULL ORDER BY lower(full_name)'
  );
  return rows;
}

// ============================================
// DOCUMENTS
// ============================================

const PREFIX = {
  inward: 'IN', dc: 'DC', issue: 'ISS', return: 'RET', consume: 'USE',
  faulty: 'FLT', repaired: 'RPR', write_off: 'WO', correction: 'ADJ'
};
const NEEDS_APPROVAL = new Set(['faulty', 'write_off', 'correction']);
const QTY_COLUMN = { store: 'qty_store', out: 'qty_out', faulty: 'qty_faulty', client: 'qty_client' };
const STATE_LABEL = { store: 'in the store', out: 'out', faulty: 'faulty', client: 'with clients' };

// Who / where a document concerns, for lists and the ledger.
const PARTY_SQL = `CASE
    WHEN d.doc_type = 'inward' THEN v.name
    WHEN d.doc_type IN ('dc') THEN d.customer_name
    WHEN d.doc_type IN ('issue', 'return', 'consume') AND d.ticket_number IS NOT NULL
      THEN d.ticket_number || COALESCE(' · ' || t.full_name, '')
    WHEN d.doc_type IN ('return', 'consume') THEN d.customer_name
    ELSE d.reason END`;

async function nextDocNo(client, type, day) {
  const fy = fyLabel(day);
  const { rows } = await client.query(
    `INSERT INTO stock_doc_counters (prefix, fy, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (prefix, fy) DO UPDATE SET last_no = stock_doc_counters.last_no + 1
     RETURNING last_no`,
    [PREFIX[type], fy]
  );
  return `${PREFIX[type]}/${fy}/${String(rows[0].last_no).padStart(4, '0')}`;
}

// Lines as sent by the form: [{ item_id, qty, unit_cost?, serials? }].
function parseLines(raw, { cost = false } = {}) {
  if (!Array.isArray(raw) || raw.length === 0) throw fail(400, 'Add at least one item');
  if (raw.length > 200) throw fail(400, 'A document can have at most 200 lines');
  return raw.map((line, i) => {
    const label = `Line ${i + 1}`;
    const serials = Array.isArray(line?.serials)
      ? line.serials.map((s) => String(s ?? '').trim()).filter(Boolean)
      : [];
    if (serials.some((s) => s.length > 80)) throw fail(400, `${label}: a serial number is too long`);
    const seen = new Set();
    for (const s of serials) {
      const k = s.toLowerCase();
      if (seen.has(k)) throw fail(400, `${label}: serial ${s} is listed twice`);
      seen.add(k);
    }
    return {
      item_id: uuid(line?.item_id, `${label}: item`),
      qty: int(line?.qty, `${label}: quantity`, { min: 1, max: 100000, required: true }),
      unit_cost: cost ? money(line?.unit_cost, `${label}: unit cost`, { required: true }) : null,
      serials
    };
  });
}

// Locks every item on the document in one consistent order (no deadlocks
// between two documents touching the same items).
async function lockItems(client, itemIds) {
  const ids = [...new Set(itemIds)].sort();
  const { rows } = await client.query(
    `SELECT i.id, i.model_no, i.name, i.serialised, i.qty_store, i.qty_out, i.qty_faulty, i.qty_client, i.avg_cost,
            b.name AS brand_name
       FROM stock_items i JOIN stock_brands b ON b.id = i.brand_id
      WHERE i.id = ANY($1::uuid[]) ORDER BY i.id FOR UPDATE OF i`,
    [ids]
  );
  if (rows.length !== ids.length) throw fail(400, 'One of the items no longer exists');
  return new Map(rows.map((r) => [r.id, { ...r, avg_cost: Number(r.avg_cost) }]));
}

const itemLabel = (item) => `${item.brand_name} ${item.model_no}`;

// Checks the lines against what is available right now (quantity per state
// and, for serialised items, the exact units). Also used again at approval.
async function checkLines(client, lines, items, { from, to, parentId = null }) {
  const need = new Map();
  for (const line of lines) {
    const item = items.get(line.item_id);
    if (item.serialised) {
      if (line.serials.length !== line.qty) {
        throw fail(400, `${itemLabel(item)}: enter exactly ${line.qty} serial number${line.qty === 1 ? '' : 's'}`);
      }
    } else if (line.serials.length) {
      throw fail(400, `${itemLabel(item)} is not serial-tracked; remove the serial numbers`);
    }
    need.set(line.item_id, (need.get(line.item_id) || 0) + line.qty);
  }
  if (from && from !== 'gone') {
    for (const [itemId, qty] of need) {
      const item = items.get(itemId);
      if (item[QTY_COLUMN[from]] < qty) {
        throw fail(400, `${itemLabel(item)}: only ${item[QTY_COLUMN[from]]} ${STATE_LABEL[from]}, ${qty} needed`);
      }
    }
  }
  const serialLines = lines.filter((l) => l.serials.length);
  if (!serialLines.length) return;
  const { rows } = await client.query(
    `SELECT item_id, lower(btrim(serial)) AS k, serial, state, document_id FROM stock_serials
      WHERE (item_id, lower(btrim(serial))) IN (SELECT * FROM unnest($1::uuid[], $2::text[]))`,
    [serialLines.flatMap((l) => l.serials.map(() => l.item_id)), serialLines.flatMap((l) => l.serials.map((s) => s.toLowerCase()))]
  );
  const found = new Map(rows.map((r) => [`${r.item_id}|${r.k}`, r]));
  for (const line of serialLines) {
    const item = items.get(line.item_id);
    for (const s of line.serials) {
      const row = found.get(`${line.item_id}|${s.toLowerCase()}`);
      if (!from || from === 'gone') {
        // New units: the serial must not already be in stock or out.
        if (row && row.state !== 'gone') throw fail(400, `${itemLabel(item)}: serial ${s} is already recorded (${row.state})`);
      } else {
        if (!row || row.state !== from) throw fail(400, `${itemLabel(item)}: serial ${s} is not ${STATE_LABEL[from]}`);
        if (parentId && row.document_id !== parentId) throw fail(400, `${itemLabel(item)}: serial ${s} was not issued on this document`);
      }
    }
  }
  void to;
}

// Moves the document's lines (already validated) and stamps it posted.
async function postDocument(client, docId) {
  const { rows: lines } = await client.query(
    'SELECT id, item_id, qty, from_state, to_state, unit_cost, serials FROM stock_movements WHERE document_id = $1 ORDER BY line_no',
    [docId]
  );
  const items = await lockItems(client, lines.map((l) => l.item_id));
  const { rows: docRows } = await client.query('SELECT doc_type, parent_id FROM stock_documents WHERE id = $1', [docId]);
  const parsed = lines.map((l) => ({ ...l, unit_cost: l.unit_cost == null ? null : Number(l.unit_cost) }));
  await checkLines(client, parsed, items, { from: parsed[0].from_state, to: parsed[0].to_state, parentId: docRows[0].parent_id });

  for (const line of parsed) {
    const item = items.get(line.item_id);
    if (line.to_state === 'store' && line.unit_cost != null) {
      // Weighted average over what the company still owns.
      const owned = item.qty_store + item.qty_out + item.qty_faulty;
      item.avg_cost = Math.round(((owned * item.avg_cost + line.qty * line.unit_cost) / (owned + line.qty)) * 100) / 100;
    }
    if (line.from_state && QTY_COLUMN[line.from_state]) item[QTY_COLUMN[line.from_state]] -= line.qty;
    if (line.to_state && QTY_COLUMN[line.to_state]) item[QTY_COLUMN[line.to_state]] += line.qty;
    await client.query(
      `UPDATE stock_items SET qty_store = $2, qty_out = $3, qty_faulty = $4, qty_client = $5, avg_cost = $6 WHERE id = $1`,
      [item.id, item.qty_store, item.qty_out, item.qty_faulty, item.qty_client, item.avg_cost]
    );
    await client.query('UPDATE stock_movements SET store_after = $2 WHERE id = $1', [line.id, item.qty_store]);
    for (const serial of line.serials) {
      await client.query(
        `INSERT INTO stock_serials (item_id, serial, state, document_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (item_id, lower(btrim(serial))) DO UPDATE SET state = EXCLUDED.state, document_id = EXCLUDED.document_id`,
        [line.item_id, serial, line.to_state, docId]
      );
    }
  }
  await client.query("UPDATE stock_documents SET status = 'posted', posted_at = now() WHERE id = $1", [docId]);
}

// What is still out on an issue / returnable DC, per item, with its serials.
async function outstandingOf(client, parentId) {
  const { rows } = await client.query(
    `SELECT m.item_id, sum(m.qty)::int AS issued,
            COALESCE((SELECT sum(c.qty) FROM stock_movements c JOIN stock_documents cd ON cd.id = c.document_id
                       WHERE cd.parent_id = $1 AND cd.status = 'posted' AND c.item_id = m.item_id), 0)::int AS settled,
            COALESCE((SELECT array_agg(s.serial ORDER BY s.serial) FROM stock_serials s
                       WHERE s.item_id = m.item_id AND s.document_id = $1 AND s.state = 'out'), '{}') AS serials
       FROM stock_movements m WHERE m.document_id = $1 GROUP BY m.item_id`,
    [parentId]
  );
  return new Map(rows.map((r) => [r.item_id, { ...r, outstanding: r.issued - r.settled }]));
}

// Builds the header and lines for each document type. Returns
// { header, lines, from, to }.
async function buildDocument(client, type, body) {
  const header = { notes: text(body.notes, 'Notes', 1000) };
  switch (type) {
    case 'inward': {
      const vendorId = uuid(body.vendor_id, 'Vendor');
      const { rowCount } = await client.query('SELECT 1 FROM stock_vendors WHERE id = $1', [vendorId]);
      if (!rowCount) throw fail(400, 'Vendor not found');
      Object.assign(header, {
        vendor_id: vendorId,
        vendor_invoice_no: text(body.vendor_invoice_no, 'Vendor invoice no', 60, { required: true }),
        vendor_invoice_date: date(body.vendor_invoice_date, 'Invoice date')
      });
      return { header, lines: parseLines(body.lines, { cost: true }), from: null, to: 'store' };
    }
    case 'dc': {
      const returnable = body.returnable === true;
      let customerName = text(body.customer_name, 'Customer', 200);
      let customerId = null;
      if (body.customer_id) {
        customerId = uuid(body.customer_id, 'Customer');
        const { rows } = await client.query(`SELECT ${CUSTOMER_NAME} AS name FROM customers c WHERE c.id = $1`, [customerId]);
        if (!rows[0]) throw fail(400, 'Customer not found');
        customerName = rows[0].name;
      }
      if (!customerName) throw fail(400, 'Customer is required');
      let site = text(body.site, 'Site', 200);
      let locationId = null;
      if (body.location_id) {
        locationId = uuid(body.location_id, 'Site');
        const { rows } = await client.query('SELECT name, customer_id FROM locations WHERE id = $1', [locationId]);
        if (!rows[0] || rows[0].customer_id !== customerId) throw fail(400, 'That site does not belong to this customer');
        site = rows[0].name;
      }
      Object.assign(header, {
        customer_id: customerId, customer_name: customerName, location_id: locationId, site,
        po_reference: text(body.po_reference, 'PO reference', 80),
        returnable, return_by: returnable ? date(body.return_by, 'Return by') : null
      });
      return { header, lines: parseLines(body.lines), from: 'store', to: returnable ? 'out' : 'client' };
    }
    case 'issue': {
      const ticketId = uuid(body.service_request_id, 'Ticket');
      const { rows } = await client.query(
        `SELECT sr.ticket_number, sr.status, sr.customer_org, sr.facility_location, sr.assigned_technician_id,
                ARRAY(SELECT technician_id::text FROM service_request_technicians WHERE service_request_id = sr.id) AS extra
           FROM service_requests sr WHERE sr.id = $1`,
        [ticketId]
      );
      if (!rows[0]) throw fail(400, 'Ticket not found');
      if (rows[0].status === 'resolved') throw fail(400, 'This ticket is already resolved');
      const technicianId = uuid(body.technician_id, 'Technician');
      if (technicianId !== rows[0].assigned_technician_id && !rows[0].extra.includes(technicianId)) {
        throw fail(400, 'That technician is not assigned to this ticket');
      }
      Object.assign(header, {
        service_request_id: ticketId, ticket_number: rows[0].ticket_number, technician_id: technicianId,
        customer_name: rows[0].customer_org, site: rows[0].facility_location
      });
      return { header, lines: parseLines(body.lines), from: 'store', to: 'out' };
    }
    case 'return':
    case 'consume': {
      const parentId = uuid(body.parent_id, 'Document');
      const { rows } = await client.query(
        `SELECT id, doc_type, status, returnable, service_request_id, ticket_number, technician_id, customer_id,
                customer_name, location_id, site
           FROM stock_documents WHERE id = $1 FOR UPDATE`,
        [parentId]
      );
      const parent = rows[0];
      if (!parent || parent.status !== 'posted' || !(parent.doc_type === 'issue' || (parent.doc_type === 'dc' && parent.returnable))) {
        throw fail(400, 'Only parts issued to a ticket or sent on a returnable DC can be returned or settled');
      }
      const lines = parseLines(body.lines);
      const outstanding = await outstandingOf(client, parentId);
      const asked = new Map();
      for (const l of lines) asked.set(l.item_id, (asked.get(l.item_id) || 0) + l.qty);
      for (const [itemId, qty] of asked) {
        const o = outstanding.get(itemId);
        if (!o) throw fail(400, 'One of the items was not on this document');
        if (qty > o.outstanding) throw fail(400, `Only ${o.outstanding} of that item is still out on this document`);
      }
      Object.assign(header, {
        parent_id: parentId, service_request_id: parent.service_request_id, ticket_number: parent.ticket_number,
        technician_id: parent.technician_id, customer_id: parent.customer_id, customer_name: parent.customer_name,
        location_id: parent.location_id, site: parent.site
      });
      return { header, lines, from: 'out', to: type === 'return' ? 'store' : 'client', parentId };
    }
    case 'faulty':
    case 'write_off':
    case 'repaired': {
      header.reason = text(body.reason, 'Reason', 500, { required: type !== 'repaired' });
      const from = type === 'faulty' ? 'store' : 'faulty';
      const to = type === 'faulty' ? 'faulty' : type === 'repaired' ? 'store' : 'gone';
      return { header, lines: parseLines(body.lines), from, to };
    }
    case 'correction': {
      const direction = Number(body.direction);
      if (direction !== 1 && direction !== -1) throw fail(400, 'Choose whether the count goes up or down');
      header.direction = direction;
      header.reason = text(body.reason, 'Reason', 500, { required: true });
      return { header, lines: parseLines(body.lines), from: direction === 1 ? null : 'store', to: direction === 1 ? 'store' : 'gone' };
    }
    default:
      throw fail(400, 'Unknown document type');
  }
}

const HEADER_FIELDS = ['parent_id', 'vendor_id', 'vendor_invoice_no', 'vendor_invoice_date', 'customer_id', 'customer_name',
  'location_id', 'site', 'po_reference', 'returnable', 'return_by', 'service_request_id', 'ticket_number', 'technician_id',
  'direction', 'reason', 'notes'];

export async function createDocument(body, userId) {
  const type = String(body?.doc_type || '');
  if (!PREFIX[type]) throw fail(400, 'Unknown document type');
  const requestKey = text(body.request_key, 'Request key', 100);
  if (requestKey) {
    const { rows } = await query('SELECT id FROM stock_documents WHERE request_key = $1', [requestKey]);
    if (rows[0]) return getDocument(rows[0].id);
  }
  const docDate = date(body.doc_date, 'Date') || istToday();
  if (docDate > istToday()) throw fail(400, 'The date cannot be in the future');
  try {
    const id = await withTransaction(async (client) => {
      const { header, lines, from, to, parentId } = await buildDocument(client, type, body);
      const items = await lockItems(client, lines.map((l) => l.item_id));
      // A twin submit with the same key waited on these locks; if it has
      // committed, return its document instead of posting again.
      if (requestKey) {
        const { rows: twin } = await client.query('SELECT id FROM stock_documents WHERE request_key = $1', [requestKey]);
        if (twin[0]) return twin[0].id;
      }
      await checkLines(client, lines, items, { from, to, parentId });
      const pending = NEEDS_APPROVAL.has(type);
      const { rows: me } = await client.query('SELECT full_name FROM back_office WHERE id = $1', [userId]);
      const docNo = await nextDocNo(client, type, docDate);
      const cols = ['doc_type', 'doc_no', 'doc_date', 'status', 'created_by', 'created_by_name', 'request_key', ...HEADER_FIELDS];
      const vals = [type, docNo, docDate, pending ? 'pending' : 'posted', userId, me[0]?.full_name || 'Store Manager', requestKey,
        ...HEADER_FIELDS.map((f) => (header[f] === undefined ? (f === 'returnable' ? false : null) : header[f]))];
      const { rows } = await client.query(
        `INSERT INTO stock_documents (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        vals
      );
      const docId = rows[0].id;
      for (const [i, line] of lines.entries()) {
        await client.query(
          `INSERT INTO stock_movements (document_id, line_no, item_id, qty, from_state, to_state, unit_cost, serials)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [docId, i + 1, line.item_id, line.qty, from, to, line.unit_cost, line.serials]
        );
      }
      if (!pending) await postDocument(client, docId);
      return docId;
    });
    return getDocument(id);
  } catch (error) {
    // Two submits with the same key racing: the second returns the first.
    if (error.code === '23505' && requestKey && String(error.constraint || '').includes('request_key')) {
      const { rows } = await query('SELECT id FROM stock_documents WHERE request_key = $1', [requestKey]);
      if (rows[0]) return getDocument(rows[0].id);
    }
    throw error;
  }
}

// Super Admin decision on a pending faulty / write-off / correction.
export async function decideDocument(id, body, adminId) {
  const decision = body?.decision;
  if (decision !== 'approve' && decision !== 'reject') throw fail(400, 'Decision must be approve or reject');
  const note = text(body.note, 'Note', 500);
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT status FROM stock_documents WHERE id = $1 FOR UPDATE', [uuid(id, 'Document')]);
    if (!rows[0]) throw fail(404, 'Document not found');
    if (rows[0].status !== 'pending') throw fail(409, 'This request has already been decided');
    await client.query(
      `UPDATE stock_documents SET decided_by = $2, decided_at = now(), decision_note = $3, status = $4,
              decided_by_name = (SELECT full_name FROM admins WHERE id = $2) WHERE id = $1`,
      [id, adminId, note, decision === 'approve' ? 'pending' : 'rejected']
    );
    if (decision === 'approve') await postDocument(client, id);
  });
  return getDocument(id);
}

// The Store Manager who raised a pending request may withdraw it.
export async function withdrawDocument(id, userId) {
  const { rows } = await query(
    `UPDATE stock_documents SET status = 'withdrawn' WHERE id = $1 AND status = 'pending' AND created_by = $2
     RETURNING id`,
    [uuid(id, 'Document'), userId]
  );
  if (!rows[0]) throw fail(400, 'Only your own pending requests can be withdrawn');
  return getDocument(id);
}

const DOC_SELECT = `
  SELECT d.id, d.doc_type, d.doc_no, d.doc_date::text AS doc_date, d.status, d.parent_id, d.vendor_id, v.name AS vendor_name,
         v.gstin AS vendor_gstin, d.vendor_invoice_no, d.vendor_invoice_date::text AS vendor_invoice_date, d.customer_id,
         d.customer_name, d.location_id, d.site, d.po_reference, d.returnable, d.return_by::text AS return_by, d.service_request_id, d.ticket_number, d.technician_id, t.full_name AS technician_name,
         d.direction, d.reason, d.notes, d.created_by, COALESCE(bo.full_name, d.created_by_name) AS created_by_name, d.decided_by,
         COALESCE(a.full_name, d.decided_by_name) AS decided_by_name, d.decided_at, d.decision_note, d.created_at, d.posted_at,
         p.doc_no AS parent_doc_no, ${PARTY_SQL} AS party,
         (SELECT count(*)::int FROM stock_movements m WHERE m.document_id = d.id) AS line_count,
         (SELECT COALESCE(sum(m.qty), 0)::int FROM stock_movements m WHERE m.document_id = d.id) AS total_qty
    FROM stock_documents d
    LEFT JOIN stock_vendors v ON v.id = d.vendor_id
    LEFT JOIN technicians t ON t.id = d.technician_id
    LEFT JOIN back_office bo ON bo.id = d.created_by
    LEFT JOIN admins a ON a.id = d.decided_by
    LEFT JOIN stock_documents p ON p.id = d.parent_id`;

export async function getDocument(id, mode) {
  const { rows } = await query(`${DOC_SELECT} WHERE d.id = $1`, [uuid(id, 'Document')]);
  if (!rows[0]) throw fail(404, 'Document not found');
  const doc = rows[0];
  const { rows: lines } = await query(
    `SELECT m.line_no, m.item_id, i.model_no, i.name, i.serialised, b.name AS brand_name, c.name AS category_name,
            m.qty, m.from_state, m.to_state, m.unit_cost, m.serials, m.store_after
       FROM stock_movements m JOIN stock_items i ON i.id = m.item_id
       JOIN stock_brands b ON b.id = i.brand_id JOIN stock_categories c ON c.id = i.category_id
      WHERE m.document_id = $1 ORDER BY m.line_no`,
    [id]
  );
  lines.forEach((l) => { if (mode === 'tech') delete l.unit_cost; else toNum(l, ['unit_cost']); });
  doc.lines = lines;
  // Delivery challan: the address it prints.
  if (doc.doc_type === 'dc') {
    const { rows: addr } = await query(
      `SELECT COALESCE(l.address, c.address) AS address, COALESCE(l.city, c.city) AS city, c.phone, c.contact_person
         FROM stock_documents d LEFT JOIN customers c ON c.id = d.customer_id LEFT JOIN locations l ON l.id = d.location_id
        WHERE d.id = $1`,
      [id]
    );
    doc.address = addr[0] || null;
  }
  return doc;
}

const DOC_TYPES = Object.keys(PREFIX);

export async function listDocuments({ type, status, search, from, to, technician_id, item_id, page = 1, limit = 50 } = {}) {
  const where = [];
  const values = [];
  const add = (sql, value) => { values.push(value); where.push(sql.replaceAll('$?', `$${values.length}`)); };
  if (type) {
    const types = String(type).split(',').filter(Boolean);
    if (!types.every((t) => DOC_TYPES.includes(t))) throw fail(400, 'Unknown document type');
    add('d.doc_type = ANY($?::text[])', types);
  }
  if (status) {
    if (!['posted', 'pending', 'rejected', 'withdrawn'].includes(status)) throw fail(400, 'Unknown status');
    add('d.status = $?', status);
  }
  if (from) add('d.doc_date >= $?', date(from, 'From date'));
  if (to) add('d.doc_date <= $?', date(to, 'To date'));
  if (technician_id) add('d.technician_id = $?', uuid(technician_id, 'Technician'));
  if (item_id) add('EXISTS (SELECT 1 FROM stock_movements m WHERE m.document_id = d.id AND m.item_id = $?)', uuid(item_id, 'Item'));
  const term = String(search || '').trim();
  if (term) {
    add(`(d.doc_no ILIKE $? OR d.vendor_invoice_no ILIKE $? OR v.name ILIKE $? OR d.customer_name ILIKE $?
          OR d.ticket_number ILIKE $? OR d.po_reference ILIKE $? OR d.reason ILIKE $? OR t.full_name ILIKE $?
          OR EXISTS (SELECT 1 FROM stock_movements m JOIN stock_items i ON i.id = m.item_id
                      JOIN stock_brands b ON b.id = i.brand_id
                     WHERE m.document_id = d.id AND (i.name ILIKE $? OR i.model_no ILIKE $? OR b.name ILIKE $?
                       OR array_to_string(m.serials, ' ') ILIKE $?)))`, likeTerm(term));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const offset = (Math.max(Number.parseInt(page, 10) || 1, 1) - 1) * size;
  const [{ rows }, { rows: countRows }] = await Promise.all([
    query(`${DOC_SELECT} ${whereSql} ORDER BY d.created_at DESC LIMIT ${size} OFFSET ${offset}`, values),
    query(`SELECT count(*)::int AS n FROM stock_documents d
             LEFT JOIN stock_vendors v ON v.id = d.vendor_id LEFT JOIN technicians t ON t.id = d.technician_id ${whereSql}`, values)
  ]);
  return { rows, total: countRows[0].n, page: offset / size + 1, limit: size };
}

// ============================================
// OUT: parts with technicians and demo units
// ============================================

// Every issue / returnable DC with something still out, line by line:
// left the store, last settled, how long held, and whether it needs chasing.
export async function listOut({ technician_id, kind, search } = {}, mode, userId) {
  const where = ["d.status = 'posted'", "(d.doc_type = 'issue' OR (d.doc_type = 'dc' AND d.returnable))"];
  const values = [];
  const add = (sql, value) => { values.push(value); where.push(sql.replaceAll('$?', `$${values.length}`)); };
  if (mode === 'tech') add('d.technician_id = $?', userId);
  else if (technician_id) add('d.technician_id = $?', uuid(technician_id, 'Technician'));
  if (kind === 'ticket') where.push("d.doc_type = 'issue'");
  else if (kind === 'demo') where.push("d.doc_type = 'dc'");
  const term = String(search || '').trim();
  if (term) add('(d.doc_no ILIKE $? OR d.ticket_number ILIKE $? OR d.customer_name ILIKE $? OR t.full_name ILIKE $?)', likeTerm(term));
  const { rows } = await query(
    `SELECT d.id, d.doc_type, d.doc_no, d.doc_date::text AS doc_date, d.posted_at, d.returnable, d.return_by::text AS return_by,
            d.service_request_id,
            d.ticket_number, d.technician_id, t.full_name AS technician_name, d.customer_name, d.site,
            sr.status AS ticket_status, sr.issue_title,
            m.item_id, i.model_no, i.name AS item_name, b.name AS brand_name, i.serialised,
            sum(m.qty)::int AS issued,
            COALESCE((SELECT sum(c.qty) FROM stock_movements c JOIN stock_documents cd ON cd.id = c.document_id
                       WHERE cd.parent_id = d.id AND cd.status = 'posted' AND cd.doc_type = 'return' AND c.item_id = m.item_id), 0)::int AS returned,
            COALESCE((SELECT sum(c.qty) FROM stock_movements c JOIN stock_documents cd ON cd.id = c.document_id
                       WHERE cd.parent_id = d.id AND cd.status = 'posted' AND cd.doc_type = 'consume' AND c.item_id = m.item_id), 0)::int AS used,
            (SELECT max(cd.posted_at) FROM stock_documents cd WHERE cd.parent_id = d.id AND cd.status = 'posted') AS last_settled_at,
            COALESCE((SELECT array_agg(s.serial ORDER BY s.serial) FROM stock_serials s
                       WHERE s.item_id = m.item_id AND s.document_id = d.id AND s.state = 'out'), '{}') AS serials_out
       FROM stock_documents d
       JOIN stock_movements m ON m.document_id = d.id
       JOIN stock_items i ON i.id = m.item_id
       JOIN stock_brands b ON b.id = i.brand_id
       LEFT JOIN technicians t ON t.id = d.technician_id
       LEFT JOIN service_requests sr ON sr.id = d.service_request_id
      WHERE ${where.join(' AND ')}
      GROUP BY d.id, t.full_name, sr.status, sr.issue_title, m.item_id, i.model_no, i.name, b.name, i.serialised
      ORDER BY d.posted_at ASC`,
    values
  );
  const now = Date.now();
  const today = istToday(now);
  return rows
    .map((r) => {
      const outstanding = r.issued - r.returned - r.used;
      const heldHours = Math.round((now - new Date(r.posted_at).getTime()) / 36e5);
      const ticketClosed = ['completed', 'resolved'].includes(r.ticket_status);
      const overdue = r.doc_type === 'dc'
        ? Boolean(r.return_by && r.return_by < today)
        : heldHours > OVERDUE_DAYS * 24;
      return { ...r, outstanding, held_hours: heldHours, ticket_closed: ticketClosed, overdue };
    })
    .filter((r) => r.outstanding > 0);
}

// Technician: what they hold now, and what they settled in the last 30 days.
export async function myParts(technicianId) {
  const out = await listOut({}, 'tech', technicianId);
  const { rows: settled } = await query(
    `SELECT cd.doc_type, cd.doc_no, cd.posted_at, p.doc_no AS parent_doc_no, p.posted_at AS left_at, cd.ticket_number,
            i.model_no, i.name AS item_name, b.name AS brand_name, m.qty, m.serials
       FROM stock_documents cd
       JOIN stock_documents p ON p.id = cd.parent_id
       JOIN stock_movements m ON m.document_id = cd.id
       JOIN stock_items i ON i.id = m.item_id
       JOIN stock_brands b ON b.id = i.brand_id
      WHERE cd.technician_id = $1 AND cd.status = 'posted' AND cd.doc_type IN ('return', 'consume')
        AND cd.posted_at > now() - interval '30 days'
      ORDER BY cd.posted_at DESC LIMIT 100`,
    [technicianId]
  );
  return { out, settled };
}

// ============================================
// WEEKLY / PERIOD REPORT (IST days, both ends inclusive)
// ============================================

export async function periodReport({ from, to } = {}, mode) {
  const fromDay = date(from, 'From date', { required: true });
  const toDay = date(to, 'To date', { required: true });
  if (fromDay > toDay) throw fail(400, 'From date must be on or before To date');
  const start = istStart(fromDay);
  const end = istStart(nextDay(toDay));
  // store delta of a posted line: +qty into the store, -qty out of it.
  const delta = "(CASE WHEN m.to_state = 'store' THEN m.qty ELSE 0 END - CASE WHEN m.from_state = 'store' THEN m.qty ELSE 0 END)";
  const inPeriod = 'd.posted_at >= $1 AND d.posted_at < $2';
  const sumIf = (cond) => `COALESCE(sum(m.qty) FILTER (WHERE ${inPeriod} AND ${cond}), 0)::int`;
  const { rows } = await query(
    `SELECT i.id, b.name AS brand_name, c.name AS category_name, i.model_no, i.name, i.avg_cost, i.qty_store,
            COALESCE(sum(${delta}) FILTER (WHERE d.posted_at >= $1), 0)::int AS since_start,
            COALESCE(sum(${delta}) FILTER (WHERE d.posted_at >= $2), 0)::int AS since_end,
            ${sumIf("d.doc_type = 'inward'")} AS goods_in,
            ${sumIf("d.doc_type = 'dc' AND NOT d.returnable")} AS sold,
            ${sumIf("d.doc_type = 'consume'")} AS used,
            ${sumIf("d.doc_type IN ('issue', 'dc') AND m.to_state = 'out'")} AS issued,
            ${sumIf("d.doc_type = 'return'")} AS returned,
            ${sumIf("d.doc_type = 'faulty'")} AS faulty,
            ${sumIf("d.doc_type = 'repaired'")} AS repaired,
            COALESCE(sum(CASE WHEN d.doc_type = 'correction' THEN d.direction * m.qty ELSE 0 END)
                     FILTER (WHERE ${inPeriod}), 0)::int AS adjusted
       FROM stock_items i
       JOIN stock_brands b ON b.id = i.brand_id
       JOIN stock_categories c ON c.id = i.category_id
       LEFT JOIN stock_movements m ON m.item_id = i.id
       LEFT JOIN stock_documents d ON d.id = m.document_id AND d.posted_at IS NOT NULL
      GROUP BY i.id, b.name, c.name
      ORDER BY lower(b.name), lower(c.name), lower(i.name)`,
    [start, end]
  );
  const items = rows.map((r) => {
    const opening = r.qty_store - r.since_start;
    const closing = r.qty_store - r.since_end;
    const row = {
      id: r.id, brand_name: r.brand_name, category_name: r.category_name, model_no: r.model_no, name: r.name,
      opening, goods_in: r.goods_in, sold: r.sold, used: r.used, issued: r.issued, returned: r.returned,
      faulty: r.faulty, repaired: r.repaired, adjusted: r.adjusted, closing
    };
    if (mode !== 'tech') row.value = Math.round(closing * Number(r.avg_cost) * 100) / 100;
    return row;
  });
  const brands = new Map();
  const NUM = ['opening', 'goods_in', 'sold', 'used', 'issued', 'returned', 'faulty', 'repaired', 'adjusted', 'closing', 'value'];
  for (const it of items) {
    if (!brands.has(it.brand_name)) brands.set(it.brand_name, { brand_name: it.brand_name, items: 0, ...Object.fromEntries(NUM.map((k) => [k, 0])) });
    const b = brands.get(it.brand_name);
    b.items += 1;
    for (const k of NUM) if (it[k] != null) b[k] = Math.round((b[k] + it[k]) * 100) / 100;
  }
  return { from: fromDay, to: toDay, brands: [...brands.values()], items };
}
