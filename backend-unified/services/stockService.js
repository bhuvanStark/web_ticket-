// Stock Register (migrations 058–061). The store's physical stock, and
// documents that move it between states (store / out / client / faulty /
// gone). Items come from the item list shared with Quotations (061); new
// ones are asked for through itemRequestService.js. Customers and vendors
// are the module's own lists (stock_customers / stock_vendors). Besides the
// item list it reads tickets and technicians, and writes only stock_* tables.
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
// ITEMS: the store's side of the shared item list
// ============================================
// Brands, categories and items are the Quotation list (migration 061);
// stock_items holds one row per item the store has touched, with what only
// the store cares about. stock_item_names gives each row its brand / model
// no / name (from the request while a new item waits for approval).

// Brands the store holds, with their categories, for the side list.
export async function listBrands() {
  const { rows } = await query(`
    WITH held AS (
      SELECT n.brand_id, n.brand_name, n.category_id, n.category_name
        FROM stock_items i JOIN stock_item_names n ON n.id = i.id
       WHERE i.archived_at IS NULL AND n.catalog_status IN ('approved', 'pending') AND n.brand_id IS NOT NULL
    ), cats AS (
      SELECT brand_id, category_id, min(category_name) AS name, count(*)::int AS item_count
        FROM held WHERE category_id IS NOT NULL GROUP BY brand_id, category_id
    )
    SELECT h.brand_id AS id, min(h.brand_name) AS name, count(*)::int AS item_count,
           COALESCE((SELECT json_agg(json_build_object('id', c.category_id, 'name', c.name, 'item_count', c.item_count)
                                     ORDER BY lower(c.name))
                       FROM cats c WHERE c.brand_id = h.brand_id), '[]') AS categories
      FROM held h
     GROUP BY h.brand_id
     ORDER BY lower(min(h.brand_name))`);
  return rows;
}

// ---- items ----

// serials_in_store: units in the store that have their serial recorded.
// The rest of qty_store (no_serial) still needs one before it can leave.
const ITEM_SELECT = `
  SELECT i.id, i.quote_item_id, i.request_id, n.brand_id, n.brand_name, n.category_id, n.category_name, n.model_no, n.name,
         n.catalog_status, i.serialised, i.min_qty, i.qty_store, i.qty_out, i.qty_faulty, i.qty_client, i.avg_cost,
         (SELECT count(*)::int FROM stock_serials s WHERE s.item_id = i.id AND s.state = 'store') AS serials_in_store,
         (SELECT max(d.posted_at) FROM stock_movements m JOIN stock_documents d ON d.id = m.document_id
           WHERE m.item_id = i.id AND d.posted_at IS NOT NULL) AS last_movement_at,
         i.archived_at, i.archive_reason, ab.full_name AS archived_by_name,
         i.created_at, i.updated_at
    FROM stock_items i
    JOIN stock_item_names n ON n.id = i.id
    LEFT JOIN back_office ab ON ab.id = i.archived_by`;

// Technicians never see what the company paid.
const itemRow = (row, mode) => {
  toNum(row, ['avg_cost']);
  row.stock_status = row.qty_store === 0 ? 'out' : row.qty_store <= row.min_qty ? 'low' : 'in';
  row.no_serial = row.serialised ? Math.max(0, row.qty_store - row.serials_in_store) : 0;
  if (mode === 'tech') {
    delete row.avg_cost;
    return row;
  }
  row.value = Math.round(row.qty_store * row.avg_cost * 100) / 100;
  return row;
};

// What the store sets on an item; the item itself is edited in Quotations.
export function parseStockSettings(body) {
  return {
    serialised: body.serialised === true,
    min_qty: int(body.min_qty, 'Low-stock alert', { max: 100000, fallback: 0 })
  };
}

const STATUS_SQL = {
  in: 'i.qty_store > i.min_qty AND i.qty_store > 0',
  low: 'i.qty_store > 0 AND i.qty_store <= i.min_qty',
  out: 'i.qty_store = 0',
  with_techs: 'i.qty_out > 0',
  faulty: 'i.qty_faulty > 0',
  no_serial: "i.serialised AND i.qty_store > (SELECT count(*) FROM stock_serials s WHERE s.item_id = i.id AND s.state = 'store')"
};

// Archived items are left out unless archived=1, which lists only them. A
// new item waiting for approval is listed (marked); a rejected one is not.
export async function listItems({ search, brand_id, category_id, status, archived, page = 1, limit = 50 } = {}, mode) {
  const onlyArchived = archived === true || archived === '1' || archived === 'true';
  // Technicians see only items in the list; the office also sees new ones waiting.
  const where = [onlyArchived ? 'i.archived_at IS NOT NULL' : 'i.archived_at IS NULL',
    mode === 'tech' ? "n.catalog_status = 'approved'" : "n.catalog_status IN ('approved', 'pending')"];
  const values = [];
  if (brand_id) { values.push(uuid(brand_id, 'Brand')); where.push(`n.brand_id = $${values.length}`); }
  if (category_id) { values.push(uuid(category_id, 'Category')); where.push(`n.category_id = $${values.length}`); }
  if (status) {
    if (!STATUS_SQL[status]) throw fail(400, 'Unknown stock status filter');
    where.push(STATUS_SQL[status]);
  }
  const term = String(search || '').trim();
  if (term) {
    values.push(`%${term.replace(/[%_\\]/g, '\\$&')}%`);
    const p = `$${values.length}`;
    where.push(`(n.name ILIKE ${p} OR n.model_no ILIKE ${p} OR n.brand_name ILIKE ${p} OR n.category_name ILIKE ${p}
                 OR EXISTS (SELECT 1 FROM stock_serials s WHERE s.item_id = i.id AND s.serial ILIKE ${p}))`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const offset = (Math.max(Number.parseInt(page, 10) || 1, 1) - 1) * size;
  const order = onlyArchived ? 'i.archived_at DESC' : 'lower(n.brand_name), lower(n.category_name), lower(n.model_no)';
  const [{ rows }, { rows: countRows }] = await Promise.all([
    query(`${ITEM_SELECT} ${whereSql} ORDER BY ${order} LIMIT ${size} OFFSET ${offset}`, values),
    query(`SELECT count(*)::int AS n FROM stock_items i JOIN stock_item_names n ON n.id = i.id ${whereSql}`, values)
  ]);
  return { rows: rows.map((r) => itemRow(r, mode)), total: countRows[0].n, page: offset / size + 1, limit: size };
}

// Archived items are out of the counts and the value; units still out with
// a technician stay in "units out", matching the Out list.
export async function stockSummary(mode) {
  const active = "i.archived_at IS NULL AND n.catalog_status = 'approved'";
  const { rows } = await query(`
    SELECT count(*) FILTER (WHERE ${active})::int AS items,
           count(*) FILTER (WHERE ${active} AND ${STATUS_SQL.low})::int AS low,
           count(*) FILTER (WHERE ${active} AND ${STATUS_SQL.out})::int AS out_of_stock,
           COALESCE(sum(qty_out), 0)::int AS units_out,
           COALESCE(sum(qty_faulty) FILTER (WHERE ${active}), 0)::int AS units_faulty,
           COALESCE(sum(qty_store * avg_cost) FILTER (WHERE ${active}), 0)::numeric(16, 2) AS value,
           COALESCE(sum(i.qty_store - (SELECT count(*) FROM stock_serials s WHERE s.item_id = i.id AND s.state = 'store'))
                    FILTER (WHERE ${active} AND i.serialised), 0)::int AS units_no_serial,
           count(*) FILTER (WHERE i.archived_at IS NOT NULL)::int AS archived
      FROM stock_items i JOIN stock_item_names n ON n.id = i.id`);
  const { rows: waiting } = await query(`
    SELECT (SELECT count(*)::int FROM stock_documents WHERE status = 'pending') AS pending_approvals,
           (SELECT count(*)::int FROM stock_documents WHERE status = 'hold') AS on_hold,
           (SELECT count(*)::int FROM item_requests WHERE status = 'pending') AS pending_items`);
  const summary = { ...rows[0], value: Number(rows[0].value), ...waiting[0] };
  if (mode === 'tech') delete summary.value;
  return summary;
}

async function getItem(id, mode, db = { query }) {
  const { rows } = await db.query(`${ITEM_SELECT} WHERE i.id = $1`, [id]);
  if (!rows[0]) throw fail(404, 'Item not found');
  return itemRow(rows[0], mode);
}

// Documents on this item still waiting (approval, or an Inward on hold).
async function openDocsOn(client, itemId) {
  const { rows } = await client.query(
    `SELECT DISTINCT d.doc_no FROM stock_documents d JOIN stock_movements m ON m.document_id = d.id
      WHERE m.item_id = $1 AND d.status IN ('pending', 'hold') ORDER BY d.doc_no`,
    [itemId]
  );
  return rows.map((r) => r.doc_no);
}

// Serial tracking and the low-stock level. Tracking can be switched on
// later: units already in the store then count as "no serial yet", so it
// needs nothing out or faulty (those must be known by serial). It can be
// switched off only while no serial is recorded.
export async function updateStockSettings(id, body, userId) {
  const settings = parseStockSettings(body);
  await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT serialised, archived_at, qty_out, qty_faulty FROM stock_items WHERE id = $1 FOR UPDATE',
      [uuid(id, 'Item')]
    );
    const item = rows[0];
    if (!item) throw fail(404, 'Item not found');
    if (item.archived_at) throw fail(400, 'This item is archived. Restore it before editing.');
    if (item.serialised !== settings.serialised) {
      const open = await openDocsOn(client, id);
      if (open.length) throw fail(400, `${open.join(', ')} on this item is still waiting. Finish it before changing serial tracking.`);
      if (settings.serialised && (item.qty_out > 0 || item.qty_faulty > 0)) {
        throw fail(400, `Serial tracking can be turned on only when none of this item is out or faulty (now ${item.qty_out} out, ${item.qty_faulty} faulty).`);
      }
      if (!settings.serialised) {
        const { rowCount } = await client.query('SELECT 1 FROM stock_serials WHERE item_id = $1 LIMIT 1', [id]);
        if (rowCount) throw fail(400, 'This item already has serial numbers recorded, so serial tracking stays on.');
      }
    }
    await client.query('UPDATE stock_items SET serialised = $2, min_qty = $3, updated_by = $4 WHERE id = $1',
      [id, settings.serialised, settings.min_qty, userId]);
  });
  return getItem(id);
}

// Taking an item off the Stock list. It stays in the shared item list
// (Quotations). Never moved: its stock row is removed. With stock history:
// archived instead (body.archive must be true: the user saw the warning), so
// its ledger, serials and documents stay whole. Units it still holds are
// frozen until it is restored; parts out with technicians can still be
// returned or settled. Not while a document on it is still waiting.
export async function deleteItem(id, body, userId) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT archived_at, quote_item_id, qty_store, qty_out, qty_faulty, qty_client,
              EXISTS (SELECT 1 FROM stock_movements m WHERE m.item_id = stock_items.id) AS has_history
         FROM stock_items WHERE id = $1 FOR UPDATE`,
      [uuid(id, 'Item')]
    );
    const item = rows[0];
    if (!item) throw fail(404, 'Item not found');
    if (!item.quote_item_id) throw fail(400, 'This new item is waiting for approval. It can be removed once it is decided.');
    if (item.archived_at) throw fail(409, 'This item is already archived');
    if (!item.has_history && item.qty_store + item.qty_out + item.qty_faulty + item.qty_client === 0) {
      await client.query('DELETE FROM stock_items WHERE id = $1', [id]);
      return { deleted: true, archived: false };
    }
    if (body?.archive !== true) throw fail(409, 'This item has stock history, so it will be archived instead of removed. Confirm to archive it.');
    const open = await openDocsOn(client, id);
    if (open.length) {
      throw fail(400, `${open.join(', ')} on this item is still waiting (approval or on hold). Finish or withdraw it first.`);
    }
    await client.query(
      'UPDATE stock_items SET archived_at = now(), archived_by = $2, archive_reason = $3, updated_by = $2 WHERE id = $1',
      [id, userId, text(body.reason, 'Reason', 500)]
    );
    return { deleted: false, archived: true, item: await getItem(id, undefined, client) };
  });
}

export async function restoreItem(id, userId) {
  const { rowCount } = await query(
    `UPDATE stock_items SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, updated_by = $2
      WHERE id = $1 AND archived_at IS NOT NULL`,
    [uuid(id, 'Item'), userId]
  );
  if (!rowCount) {
    const { rowCount: exists } = await query('SELECT 1 FROM stock_items WHERE id = $1', [id]);
    throw exists ? fail(409, 'This item is not archived') : fail(404, 'Item not found');
  }
  return getItem(id);
}

// Inwards (and count corrections up) of a serial-tracked item that brought
// in units with no serial yet: where "add serial numbers later" files them.
async function serialSources(db, itemId) {
  const { rows } = await db.query(
    `SELECT d.id, d.doc_no, d.doc_date::text AS doc_date, d.doc_type, v.name AS vendor_name,
            (sum(m.qty) - (SELECT count(*) FROM stock_serials s WHERE s.item_id = $1 AND s.origin_document_id = d.id))::int AS without_serial
       FROM stock_movements m
       JOIN stock_documents d ON d.id = m.document_id
       LEFT JOIN stock_vendors v ON v.id = d.vendor_id
      WHERE m.item_id = $1 AND d.status = 'posted' AND m.to_state = 'store' AND (m.from_state IS NULL OR m.from_state = 'gone')
      GROUP BY d.id, v.name
     HAVING sum(m.qty) > (SELECT count(*) FROM stock_serials s WHERE s.item_id = $1 AND s.origin_document_id = d.id)
      ORDER BY d.posted_at`,
    [itemId]
  );
  return rows;
}

// Item page: the item, its serials, and its ledger.
export async function getItemDetail(id, mode) {
  const item = await getItem(uuid(id, 'Item'), mode);
  const [{ rows: serials }, { rows: ledger }, sources, { rows: edits }] = await Promise.all([
    query(`SELECT s.serial, s.state, d.doc_no, d.doc_type, o.doc_no AS origin_doc_no, s.updated_at
             FROM stock_serials s LEFT JOIN stock_documents d ON d.id = s.document_id
             LEFT JOIN stock_documents o ON o.id = s.origin_document_id
            WHERE s.item_id = $1 ORDER BY s.state, lower(s.serial)`, [id]),
    query(`SELECT m.qty, m.from_state, m.to_state, m.serials, m.store_after, m.unit_cost,
                  d.id AS document_id, d.doc_no, d.doc_type, d.doc_date::text AS doc_date, d.posted_at, d.returnable,
                  ${PARTY_SQL} AS party
             FROM stock_movements m JOIN stock_documents d ON d.id = m.document_id
             LEFT JOIN stock_vendors v ON v.id = d.vendor_id
             LEFT JOIN technicians t ON t.id = d.technician_id
            WHERE m.item_id = $1 AND d.posted_at IS NOT NULL
            ORDER BY d.posted_at DESC, m.line_no LIMIT 200`, [id]),
    item.serialised && item.no_serial > 0 ? serialSources({ query }, id) : [],
    query(`SELECT old_serial, new_serial, edited_by_name, edited_at FROM stock_serial_edits
            WHERE item_id = $1 ORDER BY edited_at DESC LIMIT 20`, [id])
  ]);
  if (mode === 'tech') ledger.forEach((l) => { delete l.unit_cost; });
  else ledger.forEach((l) => toNum(l, ['unit_cost']));
  return { item, serials, ledger, serial_sources: sources, serial_edits: edits };
}

const MAX_SERIALS = 500;

function parseSerialList(raw, label = 'Serial numbers') {
  const list = (Array.isArray(raw) ? raw : []).map((s) => String(s ?? '').trim()).filter(Boolean);
  if (!list.length) throw fail(400, `${label}: enter at least one`);
  if (list.length > MAX_SERIALS) throw fail(400, `${label}: at most ${MAX_SERIALS} at a time`);
  const seen = new Set();
  for (const s of list) {
    if (s.length > 80) throw fail(400, `Serial ${s.slice(0, 20)}… is too long`);
    const k = s.toLowerCase();
    if (seen.has(k)) throw fail(400, `Serial ${s} is listed twice`);
    seen.add(k);
  }
  return list;
}

// Serial numbers for units already in the store that came in without one.
// document_id (optional): the Inward they came in on.
export async function addSerials(id, body) {
  const serials = parseSerialList(body?.serials);
  const originId = body?.document_id ? uuid(body.document_id, 'Inward') : null;
  await withTransaction(async (client) => {
    const items = await lockItems(client, [uuid(id, 'Item')]);
    const item = items.get(id);
    if (!item.serialised) throw fail(400, 'This item is not serial-tracked. Turn serial tracking on first.');
    if (item.archived_at) throw fail(400, 'This item is archived. Restore it first.');
    const blank = item.qty_store - item.serials_in_store;
    if (serials.length > blank) {
      throw fail(400, blank > 0
        ? `Only ${blank} unit${blank === 1 ? '' : 's'} in the store ${blank === 1 ? 'has' : 'have'} no serial number, but ${serials.length} were entered.`
        : 'Every unit in the store already has a serial number.');
    }
    if (originId) {
      const source = (await serialSources(client, id)).find((s) => s.id === originId);
      if (!source) throw fail(400, 'That Inward has no units of this item without a serial number');
      if (serials.length > source.without_serial) {
        throw fail(400, `${source.doc_no} has only ${source.without_serial} unit${source.without_serial === 1 ? '' : 's'} of this item without a serial number`);
      }
    }
    const { rows: taken } = await client.query(
      `SELECT serial, state FROM stock_serials WHERE item_id = $1 AND lower(btrim(serial)) = ANY($2::text[]) AND state <> 'gone'`,
      [id, serials.map((s) => s.toLowerCase())]
    );
    if (taken[0]) throw fail(400, `${itemLabel(item)}: serial ${taken[0].serial} is already recorded (${STATE_LABEL[taken[0].state] || taken[0].state})`);
    for (const serial of serials) {
      await client.query(
        `INSERT INTO stock_serials (item_id, serial, state, document_id, origin_document_id) VALUES ($1, $2, 'store', $3, $3)
         ON CONFLICT (item_id, lower(btrim(serial))) DO UPDATE
           SET serial = EXCLUDED.serial, state = 'store', document_id = EXCLUDED.document_id, origin_document_id = EXCLUDED.origin_document_id`,
        [id, serial, originId]
      );
    }
  });
  return getItemDetail(id);
}

// Fixes a mistyped serial of a unit that is in the store. The documents
// that carried it show the corrected one; the change is logged.
export async function renameSerial(id, body, userId) {
  const from = text(body?.from, 'Serial number', 80, { required: true });
  const to = text(body?.to, 'New serial number', 80, { required: true });
  if (from === to) throw fail(400, 'The new serial number is the same as the old one');
  await withTransaction(async (client) => {
    const items = await lockItems(client, [uuid(id, 'Item')]);
    const item = items.get(id);
    const { rows } = await client.query(
      'SELECT id, serial, state FROM stock_serials WHERE item_id = $1 AND lower(btrim(serial)) = lower($2)',
      [id, from]
    );
    const row = rows[0];
    if (!row) throw fail(404, `Serial ${from} is not recorded for this item`);
    if (row.state !== 'store') throw fail(400, 'Only the serial number of a unit in the store can be corrected');
    const { rows: clash } = await client.query(
      'SELECT serial FROM stock_serials WHERE item_id = $1 AND lower(btrim(serial)) = lower($2) AND id <> $3',
      [id, to, row.id]
    );
    if (clash[0]) throw fail(400, `${itemLabel(item)}: serial ${clash[0].serial} is already recorded`);
    const { rows: me } = await client.query('SELECT full_name FROM back_office WHERE id = $1', [userId]);
    await client.query('UPDATE stock_serials SET serial = $2 WHERE id = $1', [row.id, to]);
    await client.query('UPDATE stock_movements SET serials = array_replace(serials, $2, $3) WHERE item_id = $1 AND $2 = ANY(serials)',
      [id, row.serial, to]);
    await client.query(
      'INSERT INTO stock_serial_edits (item_id, old_serial, new_serial, edited_by, edited_by_name) VALUES ($1, $2, $3, $4, $5)',
      [id, row.serial, to, userId, me[0]?.full_name || 'Store Manager']
    );
  });
  return getItemDetail(id);
}

// ============================================
// LOOKUPS: vendors, customers, tickets, technicians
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

// Stock customers: the challan's "Deliver to". A list of the module's own,
// separate from the main customer accounts.
const CUSTOMER_COLUMNS = 'id, name, gstin, address, city, contact_person, phone';

function parseCustomer(body) {
  const gstin = text(body.gstin, 'GSTIN', 20);
  return {
    name: text(body.name, 'Customer name', 160, { required: true }),
    gstin: gstin ? gstin.toUpperCase() : null,
    address: text(body.address, 'Address', 500),
    city: text(body.city, 'City', 80),
    contact_person: text(body.contact_person, 'Contact person', 120),
    phone: text(body.phone, 'Phone', 40)
  };
}

export async function listCustomers() {
  const { rows } = await query(`SELECT ${CUSTOMER_COLUMNS} FROM stock_customers ORDER BY lower(name)`);
  return rows;
}

export async function createCustomer(body, userId) {
  const c = parseCustomer(body);
  const { rows } = await query(
    `INSERT INTO stock_customers (name, gstin, address, city, contact_person, phone, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${CUSTOMER_COLUMNS}`,
    [c.name, c.gstin, c.address, c.city, c.contact_person, c.phone, userId]
  ).catch(nameTaken('customer'));
  return rows[0];
}

// Fixing an address shows on every challan of this customer, old ones too.
export async function updateCustomer(id, body) {
  const c = parseCustomer(body);
  const { rows } = await query(
    `UPDATE stock_customers SET name = $2, gstin = $3, address = $4, city = $5, contact_person = $6, phone = $7
      WHERE id = $1 RETURNING ${CUSTOMER_COLUMNS}`,
    [uuid(id, 'Customer'), c.name, c.gstin, c.address, c.city, c.contact_person, c.phone]
  ).catch(nameTaken('customer'));
  if (!rows[0]) throw fail(404, 'Customer not found');
  // Challans show the current name, as they do for vendors.
  await query("UPDATE stock_documents SET customer_name = $2 WHERE customer_id = $1 AND doc_type IN ('dc', 'return', 'consume')", [id, c.name]);
  return rows[0];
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
// An Inward may name a catalog item the store has never held instead:
// { quote_item_id, serialised? } (its stock row is made on save).
function parseLines(raw, { cost = false, catalog = false } = {}) {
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
    const fromCatalog = catalog && !line?.item_id && line?.quote_item_id;
    return {
      item_id: fromCatalog ? null : uuid(line?.item_id, `${label}: item`),
      quote_item_id: fromCatalog ? uuid(line.quote_item_id, `${label}: item`) : null,
      serialised: line?.serialised === true,
      qty: int(line?.qty, `${label}: quantity`, { min: 1, max: 100000, required: true }),
      // Optional: a line without a cost leaves the item's average cost as it is.
      unit_cost: cost ? money(line?.unit_cost, `${label}: unit cost`) : null,
      serials
    };
  });
}

// Inward lines that name a catalog item get its stock row (made now if the
// store never held it; the line's serial-tracking choice applies then).
async function resolveCatalogLines(client, lines, userId) {
  for (const line of lines) {
    if (line.item_id) continue;
    const { rows } = await client.query(
      'SELECT group_id, category_id, model_no, model_name FROM quote_items WHERE id = $1', [line.quote_item_id]);
    if (!rows[0]) throw fail(400, 'One of the items is no longer in the item list');
    if (!rows[0].group_id || !rows[0].category_id || !rows[0].model_no) {
      throw fail(400, `“${rows[0].model_name}” has no brand, category or model no yet. It has to be finished on the Quotations Items page first.`);
    }
    await client.query(
      `INSERT INTO stock_items (quote_item_id, serialised, created_by, updated_by) VALUES ($1, $2, $3, $3)
       ON CONFLICT (quote_item_id) WHERE quote_item_id IS NOT NULL DO NOTHING`,
      [line.quote_item_id, line.serialised, userId]
    );
    const { rows: stock } = await client.query('SELECT id FROM stock_items WHERE quote_item_id = $1', [line.quote_item_id]);
    line.item_id = stock[0].id;
  }
}

// Locks every item on the document in one consistent order (no deadlocks
// between two documents touching the same items).
async function lockItems(client, itemIds) {
  const ids = [...new Set(itemIds)].sort();
  const { rows } = await client.query(
    `SELECT i.id, i.quote_item_id, n.catalog_status, n.model_no, n.name, n.brand_name, i.serialised,
            i.qty_store, i.qty_out, i.qty_faulty, i.qty_client, i.avg_cost, i.archived_at,
            (SELECT count(*)::int FROM stock_serials s WHERE s.item_id = i.id AND s.state = 'store') AS serials_in_store
       FROM stock_items i JOIN stock_item_names n ON n.id = i.id
      WHERE i.id = ANY($1::uuid[]) ORDER BY i.id FOR UPDATE OF i`,
    [ids]
  );
  if (rows.length !== ids.length) throw fail(400, 'One of the items no longer exists');
  return new Map(rows.map((r) => [r.id, { ...r, avg_cost: Number(r.avg_cost) }]));
}

const itemLabel = (item) => [item.brand_name, item.model_no].filter(Boolean).join(' ') || 'An item';

// Checks the lines against what is available right now (quantity per state
// and, for serial-tracked items, the exact units). Also run again when the
// document posts (approval, or an Inward coming off hold).
//   * New units (an Inward, a count going up): serial numbers are optional,
//     up to one per unit; units without one are added later.
//   * Units leaving the store, or anything already out or faulty: one serial
//     per unit, each one where it should be.
//   * A count going down (blankOut) may take units that have no serial.
async function checkLines(client, lines, items, { from, parentId = null, blankOut = false }) {
  const need = new Map();
  const arriving = !from || from === 'gone';
  for (const line of lines) {
    const item = items.get(line.item_id);
    if (item.serialised) {
      if (arriving || blankOut) {
        if (line.serials.length > line.qty) {
          throw fail(400, `${itemLabel(item)}: ${line.serials.length} serial numbers for ${line.qty} unit${line.qty === 1 ? '' : 's'}`);
        }
      } else if (line.serials.length !== line.qty) {
        const blank = from === 'store' ? item.qty_store - item.serials_in_store : 0;
        throw fail(400, `${itemLabel(item)}: choose exactly ${line.qty} serial number${line.qty === 1 ? '' : 's'}${
          blank > 0 ? `. ${blank} unit${blank === 1 ? '' : 's'} in the store ${blank === 1 ? 'has' : 'have'} no serial number yet; add ${blank === 1 ? 'it' : 'them'} from the item page first` : ''}`);
      }
    } else if (line.serials.length) {
      throw fail(400, `${itemLabel(item)} is not serial-tracked; remove the serial numbers`);
    }
    need.set(line.item_id, (need.get(line.item_id) || 0) + line.qty);
  }
  if (!arriving) {
    for (const [itemId, qty] of need) {
      const item = items.get(itemId);
      if (item[QTY_COLUMN[from]] < qty) {
        throw fail(400, `${itemLabel(item)}: only ${item[QTY_COLUMN[from]]} ${STATE_LABEL[from]}, ${qty} needed`);
      }
    }
  }
  if (blankOut) {
    // Units taken without a serial must come from the ones that have none.
    const blankNeed = new Map();
    for (const line of lines) {
      if (items.get(line.item_id).serialised) blankNeed.set(line.item_id, (blankNeed.get(line.item_id) || 0) + line.qty - line.serials.length);
    }
    for (const [itemId, qty] of blankNeed) {
      const item = items.get(itemId);
      const blank = item.qty_store - item.serials_in_store;
      if (qty > blank) {
        throw fail(400, `${itemLabel(item)}: only ${blank} unit${blank === 1 ? '' : 's'} in the store ${blank === 1 ? 'has' : 'have'} no serial number; choose the serial numbers of the others`);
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
      if (arriving) {
        // New units: the serial must not already be in stock or out.
        if (row && row.state !== 'gone') throw fail(400, `${itemLabel(item)}: serial ${s} is already recorded (${STATE_LABEL[row.state]})`);
      } else {
        if (!row || row.state !== from) throw fail(400, `${itemLabel(item)}: serial ${s} is not ${STATE_LABEL[from]}`);
        if (parentId && row.document_id !== parentId) throw fail(400, `${itemLabel(item)}: serial ${s} was not issued on this document`);
      }
    }
  }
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
  const from = parsed[0].from_state;
  await checkLines(client, parsed, items, {
    from, parentId: docRows[0].parent_id, blankOut: docRows[0].doc_type === 'correction' && from === 'store'
  });

  for (const line of parsed) {
    const item = items.get(line.item_id);
    const arriving = !line.from_state || line.from_state === 'gone';
    if (line.to_state === 'store' && line.unit_cost != null) {
      // Weighted average over what the company still owns.
      const owned = item.qty_store + item.qty_out + item.qty_faulty;
      item.avg_cost = Math.round(((owned * item.avg_cost + line.qty * line.unit_cost) / (owned + line.qty)) * 100) / 100;
    }
    if (line.from_state && QTY_COLUMN[line.from_state]) item[QTY_COLUMN[line.from_state]] -= line.qty;
    if (line.to_state && QTY_COLUMN[line.to_state]) item[QTY_COLUMN[line.to_state]] += line.qty;
    // Serials counted in the store change with what moves in and out.
    if (line.from_state === 'store') item.serials_in_store -= line.serials.length;
    if (line.to_state === 'store') item.serials_in_store += line.serials.length;
    await client.query(
      `UPDATE stock_items SET qty_store = $2, qty_out = $3, qty_faulty = $4, qty_client = $5, avg_cost = $6 WHERE id = $1`,
      [item.id, item.qty_store, item.qty_out, item.qty_faulty, item.qty_client, item.avg_cost]
    );
    await client.query('UPDATE stock_movements SET store_after = $2 WHERE id = $1', [line.id, item.qty_store]);
    for (const serial of line.serials) {
      await client.query(
        `INSERT INTO stock_serials (item_id, serial, state, document_id, origin_document_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (item_id, lower(btrim(serial))) DO UPDATE
           SET state = EXCLUDED.state, document_id = EXCLUDED.document_id,
               origin_document_id = COALESCE(EXCLUDED.origin_document_id, stock_serials.origin_document_id)`,
        [line.item_id, serial, line.to_state, docId, arriving ? docId : null]
      );
    }
  }
  await client.query("UPDATE stock_documents SET status = 'posted', posted_at = now(), hold_note = NULL WHERE id = $1", [docId]);
}

// ---- Inwards on hold (a new item on them waits for approval) ----

// After a new item is approved (or pointed at an existing one): every Inward
// on hold for it whose items are now all in the list posts, in the order
// they were saved. One that can't (an item archived meanwhile, a serial
// recorded meanwhile) stays on hold with the reason. Returns the doc nos
// posted. Runs inside the decision's transaction.
export async function releaseHolds(client, stockItemIds) {
  const { rows: docs } = await client.query(
    `SELECT id, doc_no FROM stock_documents
      WHERE status = 'hold' AND id IN (SELECT document_id FROM stock_movements WHERE item_id = ANY($1::uuid[]))
      ORDER BY created_at FOR UPDATE`,
    [stockItemIds]
  );
  const posted = [];
  for (const doc of docs) {
    const { rows: waiting } = await client.query(
      `SELECT 1 FROM stock_movements m JOIN stock_items i ON i.id = m.item_id
        WHERE m.document_id = $1 AND i.quote_item_id IS NULL LIMIT 1`, [doc.id]);
    if (waiting.length) continue;
    const { rows: archived } = await client.query(
      `SELECT n.brand_name, n.model_no FROM stock_movements m JOIN stock_items i ON i.id = m.item_id
         JOIN stock_item_names n ON n.id = i.id WHERE m.document_id = $1 AND i.archived_at IS NOT NULL LIMIT 1`, [doc.id]);
    if (archived[0]) {
      await client.query('UPDATE stock_documents SET hold_note = $2 WHERE id = $1',
        [doc.id, `${itemLabel(archived[0])} is archived. Restore it, or edit this Inward and remove that line.`]);
      continue;
    }
    await client.query('SAVEPOINT release_hold');
    try {
      await postDocument(client, doc.id);
      await client.query('RELEASE SAVEPOINT release_hold');
      posted.push(doc.doc_no);
    } catch (error) {
      if (!error.status) throw error;
      await client.query('ROLLBACK TO SAVEPOINT release_hold');
      await client.query('UPDATE stock_documents SET hold_note = $2 WHERE id = $1',
        [doc.id, `It could not be posted: ${error.message}. Edit it to fix this.`]);
    }
  }
  return posted;
}

// Leaves a note on every Inward on hold for this item (e.g. it was rejected).
export async function noteHolds(client, stockItemId, note) {
  await client.query(
    `UPDATE stock_documents SET hold_note = $2
      WHERE status = 'hold' AND id IN (SELECT document_id FROM stock_movements WHERE item_id = $1)`,
    [stockItemId, note]
  );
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

// A vendor invoice no can be booked on only one Inward, whichever the
// vendor (case and spaces ignored); one on hold counts. The lock holds until
// the transaction ends, so two saves of the same number at once can't both
// pass. `selfId`: the Inward being edited.
async function assertInvoiceUnused(client, invoiceNo, selfId = null) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('stock-invoice:' || lower($1)))", [invoiceNo]);
  const { rows } = await client.query(
    `SELECT d.doc_no, v.name AS vendor_name FROM stock_documents d LEFT JOIN stock_vendors v ON v.id = d.vendor_id
      WHERE d.doc_type = 'inward' AND d.status <> 'withdrawn' AND lower(btrim(d.vendor_invoice_no)) = lower($1)
        AND d.id IS DISTINCT FROM $2
      ORDER BY d.created_at LIMIT 1`,
    [invoiceNo, selfId]
  );
  if (rows[0]) {
    throw fail(409, `Invoice no ${invoiceNo} is already entered on ${rows[0].doc_no}${rows[0].vendor_name ? ` (${rows[0].vendor_name})` : ''}. Check the number.`);
  }
}

// Builds the header and lines for each document type. Returns
// { header, lines, from, to }.
async function buildDocument(client, type, body, { selfId = null, userId = null } = {}) {
  const header = { notes: text(body.notes, 'Notes', 1000) };
  switch (type) {
    case 'inward': {
      if (!body.vendor_id) throw fail(400, 'Vendor is required');
      const vendorId = uuid(body.vendor_id, 'Vendor');
      const { rowCount } = await client.query('SELECT 1 FROM stock_vendors WHERE id = $1', [vendorId]);
      if (!rowCount) throw fail(400, 'Vendor not found');
      const invoiceNo = text(body.vendor_invoice_no, 'Vendor invoice no', 60, { required: true });
      const invoiceDate = date(body.vendor_invoice_date, 'Invoice date');
      if (invoiceDate && invoiceDate > istToday()) throw fail(400, 'The invoice date cannot be in the future');
      const lines = parseLines(body.lines, { cost: true, catalog: true });
      await assertInvoiceUnused(client, invoiceNo, selfId);
      await resolveCatalogLines(client, lines, userId);
      Object.assign(header, { vendor_id: vendorId, vendor_invoice_no: invoiceNo, vendor_invoice_date: invoiceDate });
      return { header, lines, from: null, to: 'store' };
    }
    case 'dc': {
      const returnable = body.returnable === true;
      if (!body.customer_id) throw fail(400, 'Customer is required');
      const customerId = uuid(body.customer_id, 'Customer');
      const { rows } = await client.query('SELECT name FROM stock_customers WHERE id = $1', [customerId]);
      if (!rows[0]) throw fail(400, 'Customer not found');
      Object.assign(header, {
        customer_id: customerId, customer_name: rows[0].name, site: text(body.site, 'Site', 200),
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
                customer_name, site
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
        site: parent.site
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
      return {
        header, lines: parseLines(body.lines), from: direction === 1 ? null : 'store', to: direction === 1 ? 'store' : 'gone',
        blankOut: direction === -1
      };
    }
    default:
      throw fail(400, 'Unknown document type');
  }
}

const HEADER_FIELDS = ['parent_id', 'vendor_id', 'vendor_invoice_no', 'vendor_invoice_date', 'customer_id', 'customer_name',
  'site', 'po_reference', 'returnable', 'return_by', 'service_request_id', 'ticket_number', 'technician_id',
  'direction', 'reason', 'notes'];

// New items waiting for approval may be on one Inward only (the one they
// were raised from), and nowhere else. Returns true when the document has
// any, i.e. it must wait on hold.
async function checkWaitingItems(client, type, items, selfId = null) {
  const waiting = [...items.values()].filter((i) => !i.quote_item_id);
  if (!waiting.length) return false;
  for (const item of waiting) {
    if (item.catalog_status === 'rejected') {
      throw fail(400, `${itemLabel(item)} was rejected as a new item. Remove that line and pick an item from the list.`);
    }
    if (type !== 'inward') {
      throw fail(400, `${itemLabel(item)} is a new item waiting for approval. It can be moved once it is approved and received.`);
    }
    const { rows } = await client.query(
      `SELECT d.doc_no FROM stock_movements m JOIN stock_documents d ON d.id = m.document_id
        WHERE m.item_id = $1 AND d.status <> 'withdrawn' AND d.id IS DISTINCT FROM $2 LIMIT 1`,
      [item.id, selfId]
    );
    if (rows[0]) throw fail(400, `${itemLabel(item)} is waiting for approval and is already on ${rows[0].doc_no}.`);
  }
  return true;
}

async function insertLines(client, docId, lines, from, to) {
  for (const [i, line] of lines.entries()) {
    await client.query(
      `INSERT INTO stock_movements (document_id, line_no, item_id, qty, from_state, to_state, unit_cost, serials)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [docId, i + 1, line.item_id, line.qty, from, to, line.unit_cost, line.serials]
    );
  }
}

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
      const { header, lines, from, to, parentId, blankOut } = await buildDocument(client, type, body, { userId });
      const items = await lockItems(client, lines.map((l) => l.item_id));
      // A twin submit with the same key waited on these locks; if it has
      // committed, return its document instead of posting again.
      if (requestKey) {
        const { rows: twin } = await client.query('SELECT id FROM stock_documents WHERE request_key = $1', [requestKey]);
        if (twin[0]) return twin[0].id;
      }
      // Archived items are frozen; only parts already out can come back or be settled.
      if (!parentId) {
        const archived = [...items.values()].find((i) => i.archived_at);
        if (archived) throw fail(400, `${itemLabel(archived)} is archived. Restore it from the Archived tab first.`);
      }
      const hold = await checkWaitingItems(client, type, items);
      await checkLines(client, lines, items, { from, parentId, blankOut });
      const status = hold ? 'hold' : NEEDS_APPROVAL.has(type) ? 'pending' : 'posted';
      const { rows: me } = await client.query('SELECT full_name FROM back_office WHERE id = $1', [userId]);
      const docNo = await nextDocNo(client, type, docDate);
      const cols = ['doc_type', 'doc_no', 'doc_date', 'status', 'created_by', 'created_by_name', 'request_key', ...HEADER_FIELDS];
      const vals = [type, docNo, docDate, status, userId, me[0]?.full_name || 'Store Manager', requestKey,
        ...HEADER_FIELDS.map((f) => (header[f] === undefined ? (f === 'returnable' ? false : null) : header[f]))];
      const { rows } = await client.query(
        `INSERT INTO stock_documents (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        vals
      );
      const docId = rows[0].id;
      await insertLines(client, docId, lines, from, to);
      if (status === 'posted') await postDocument(client, docId);
      return docId;
    });
    return getDocument(id);
  } catch (error) {
    // Two submits with the same key racing: the second returns the first
    // (an Inward twin trips the invoice check instead of the key).
    if (requestKey && ((error.code === '23505' && String(error.constraint || '').includes('request_key')) || error.status === 409)) {
      const { rows } = await query('SELECT id FROM stock_documents WHERE request_key = $1', [requestKey]);
      if (rows[0]) return getDocument(rows[0].id);
    }
    throw error;
  }
}

// An Inward on hold can be changed by any Store Manager: replace a rejected
// item, drop the waiting line to post the rest now, fix a serial. Same
// checks as a new Inward. It keeps its number and date. With no item left
// waiting it posts straight away.
export async function updateHeldInward(id, body, userId) {
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT doc_type, status FROM stock_documents WHERE id = $1 FOR UPDATE', [uuid(id, 'Document')]);
    if (!rows[0]) throw fail(404, 'Document not found');
    if (rows[0].doc_type !== 'inward' || rows[0].status !== 'hold') throw fail(409, 'Only an Inward on hold can be changed');
    const { header, lines, from, to } = await buildDocument(client, 'inward', body, { selfId: id, userId });
    const items = await lockItems(client, lines.map((l) => l.item_id));
    const archived = [...items.values()].find((i) => i.archived_at);
    if (archived) throw fail(400, `${itemLabel(archived)} is archived. Restore it from the Archived tab first.`);
    const hold = await checkWaitingItems(client, 'inward', items, id);
    await checkLines(client, lines, items, { from });
    await client.query(
      `UPDATE stock_documents SET vendor_id = $2, vendor_invoice_no = $3, vendor_invoice_date = $4, notes = $5, hold_note = NULL
        WHERE id = $1`,
      [id, header.vendor_id, header.vendor_invoice_no, header.vendor_invoice_date, header.notes]
    );
    await client.query('DELETE FROM stock_movements WHERE document_id = $1', [id]);
    await insertLines(client, id, lines, from, to);
    if (!hold) await postDocument(client, id);
  });
  return getDocument(id);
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

// The Store Manager who raised a pending request may withdraw it. An Inward
// on hold may be withdrawn by any Store Manager (it frees its invoice no).
export async function withdrawDocument(id, userId) {
  const { rows } = await query(
    `UPDATE stock_documents SET status = 'withdrawn', hold_note = NULL
      WHERE id = $1 AND ((status = 'pending' AND created_by = $2) OR (status = 'hold' AND doc_type = 'inward'))
     RETURNING id`,
    [uuid(id, 'Document'), userId]
  );
  if (!rows[0]) throw fail(400, 'Only your own pending requests, or an Inward on hold, can be withdrawn');
  return getDocument(id);
}

const DOC_SELECT = `
  SELECT d.id, d.doc_type, d.doc_no, d.doc_date::text AS doc_date, d.status, d.parent_id, d.vendor_id, v.name AS vendor_name,
         v.gstin AS vendor_gstin, d.vendor_invoice_no, d.vendor_invoice_date::text AS vendor_invoice_date, d.customer_id,
         d.customer_name, d.site, d.po_reference, d.returnable, d.return_by::text AS return_by, d.service_request_id, d.ticket_number, d.technician_id, t.full_name AS technician_name,
         d.direction, d.reason, d.notes, d.hold_note, d.created_by, COALESCE(bo.full_name, d.created_by_name) AS created_by_name, d.decided_by,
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
    `SELECT m.line_no, m.item_id, i.quote_item_id, n.model_no, n.name, i.serialised, n.brand_name, n.category_name, n.catalog_status,
            m.qty, m.from_state, m.to_state, m.unit_cost, m.serials, m.store_after
       FROM stock_movements m JOIN stock_items i ON i.id = m.item_id
       JOIN stock_item_names n ON n.id = i.id
      WHERE m.document_id = $1 ORDER BY m.line_no`,
    [id]
  );
  lines.forEach((l) => { if (mode === 'tech') delete l.unit_cost; else toNum(l, ['unit_cost']); });
  doc.lines = lines;
  // Delivery challan: the address it prints.
  if (doc.doc_type === 'dc') {
    const { rows: addr } = await query(
      `SELECT sc.address, sc.city, sc.phone, sc.contact_person, sc.gstin
         FROM stock_documents d JOIN stock_customers sc ON sc.id = d.customer_id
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
    if (!['posted', 'pending', 'hold', 'rejected', 'withdrawn'].includes(status)) throw fail(400, 'Unknown status');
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
          OR EXISTS (SELECT 1 FROM stock_movements m JOIN stock_item_names n ON n.id = m.item_id
                     WHERE m.document_id = d.id AND (n.name ILIKE $? OR n.model_no ILIKE $? OR n.brand_name ILIKE $?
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
            m.item_id, n.model_no, n.name AS item_name, n.brand_name, i.serialised,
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
       JOIN stock_item_names n ON n.id = i.id
       LEFT JOIN technicians t ON t.id = d.technician_id
       LEFT JOIN service_requests sr ON sr.id = d.service_request_id
      WHERE ${where.join(' AND ')}
      GROUP BY d.id, t.full_name, sr.status, sr.issue_title, m.item_id, n.model_no, n.name, n.brand_name, i.serialised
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
            n.model_no, n.name AS item_name, n.brand_name, m.qty, m.serials
       FROM stock_documents cd
       JOIN stock_documents p ON p.id = cd.parent_id
       JOIN stock_movements m ON m.document_id = cd.id
       JOIN stock_item_names n ON n.id = m.item_id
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
    `SELECT i.id, n.brand_name, n.category_name, n.model_no, n.name, i.avg_cost, i.qty_store,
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
       JOIN stock_item_names n ON n.id = i.id
       LEFT JOIN stock_movements m ON m.item_id = i.id
       LEFT JOIN stock_documents d ON d.id = m.document_id AND d.posted_at IS NOT NULL
      WHERE n.catalog_status = 'approved'
      GROUP BY i.id, n.brand_name, n.category_name, n.model_no, n.name
      ORDER BY lower(n.brand_name), lower(n.category_name), lower(n.model_no)`,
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
