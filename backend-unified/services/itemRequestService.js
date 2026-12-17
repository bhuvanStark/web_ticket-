// New-item requests from Stock, and the shared item list as Stock sees it
// (migration 061). Quotations and Stock use one Brand > Category > Item list
// (quote_groups / quote_categories / quote_items).
//
//   * A Store Manager who is also a Quote Manager adds items straight to the
//     list, as on the Quotations Items page.
//   * Any other Store Manager's new item waits in item_requests. Everyone
//     who can open Stock or Quotations sees the pending list; a Quote Manager
//     or the Super Admin decides it, never the person who asked:
//       approve (optionally edited) → a new quote_items row
//       merge   → "already in the list": it becomes that existing item
//       reject  → with a reason
//   * Each request has a stock row from the start (stock_items.request_id),
//     so the Inward it was raised from can carry it; that Inward stays "on
//     hold" (stockService.js) until the decision, then posts by itself.
//
// Prices are Quotations-only: nothing here returns a catalog item's price.
import { query, withTransaction } from '../config/database.js';
import { parseItemFields } from './quoteService.js';
import { releaseHolds, noteHolds } from './stockService.js';

const fail = (status, message, details) => Object.assign(new Error(message), { status, details });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value, label) {
  if (!UUID.test(String(value || ''))) throw fail(400, `${label} is invalid`);
  return value;
}

function name(value, label) {
  const s = value == null ? '' : String(value).trim().replace(/\s+/g, ' ');
  if (!s) throw fail(400, `${label} is required`);
  if (s.length > 120) throw fail(400, `${label} must be 120 characters or fewer`);
  return s;
}

function minQty(value) {
  if (value === '' || value == null) return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw fail(400, 'Low-stock alert must be a whole number between 0 and 100000');
  return n;
}

// `who` is req.catalogUser (middleware/itemRequestAuth.js):
// { kind, id, name, store, quote, superAdmin }.
export const canDecide = (who) => Boolean(who?.quote || who?.superAdmin);

// ============================================
// THE LIST, AS STOCK AND APPROVERS SEE IT
// ============================================

// Brands with their categories, and every category, for the request form.
export async function catalogMeta() {
  const [{ rows: groups }, { rows: categories }] = await Promise.all([
    query(`SELECT g.id, g.name,
                  COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY lower(c.name))
                              FROM quote_group_categories gc JOIN quote_categories c ON c.id = gc.category_id
                             WHERE gc.group_id = g.id), '[]') AS categories
             FROM quote_groups g ORDER BY lower(g.name)`),
    query(`SELECT c.id, c.name, (SELECT count(*)::int FROM quote_group_categories gc WHERE gc.category_id = c.id) AS group_count
             FROM quote_categories c ORDER BY lower(c.name)`)
  ]);
  return { groups, categories };
}

// Items Stock can use: brand, category and model no filled in. Each comes
// with its stock row (if the store has one) so pickers can show what is
// held. No prices.
export async function searchCatalog({ search, limit = 15 } = {}) {
  const term = String(search || '').trim();
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 15, 1), 50);
  const values = [];
  let where = 'q.group_id IS NOT NULL AND q.category_id IS NOT NULL AND q.model_no IS NOT NULL';
  if (term) {
    values.push(`%${term.replace(/[%_\\]/g, '\\$&')}%`);
    where += ` AND (q.model_no ILIKE $1 OR q.model_name ILIKE $1 OR g.name ILIKE $1 OR c.name ILIKE $1 OR q.series ILIKE $1)`;
  }
  const { rows } = await query(
    `SELECT q.id AS quote_item_id, s.id AS stock_item_id, g.name AS brand_name, c.name AS category_name, q.model_no, q.model_name AS name,
            COALESCE(s.serialised, false) AS serialised, COALESCE(s.qty_store, 0) AS qty_store, COALESCE(s.qty_faulty, 0) AS qty_faulty,
            s.archived_at IS NOT NULL AS archived
       FROM quote_items q
       JOIN quote_groups g ON g.id = q.group_id
       JOIN quote_categories c ON c.id = q.category_id
       LEFT JOIN stock_items s ON s.quote_item_id = q.id
      WHERE ${where}
      ORDER BY lower(g.name), lower(q.model_no)
      LIMIT ${size}`,
    values
  );
  return rows;
}

// ============================================
// REQUESTS
// ============================================

const REQUEST_SELECT = `
  SELECT r.id, r.status, r.group_id, COALESCE(g.name, r.group_name) AS group_name, (r.group_id IS NULL) AS new_group,
         r.category_id, COALESCE(c.name, r.category_name) AS category_name, (r.category_id IS NULL) AS new_category,
         r.model_no, r.model_name, r.series, r.hsn_code, r.price, r.gst_rate, r.remark, r.product_link,
         r.requested_by, r.requested_by_name, r.created_at, r.decided_by_name, r.decided_at, r.decision_note,
         r.quote_item_id, qg.name AS result_brand, q.model_no AS result_model_no, q.model_name AS result_name,
         s.id AS stock_item_id, s.serialised, s.min_qty,
         COALESCE((SELECT json_agg(json_build_object('id', d.id, 'doc_no', d.doc_no, 'status', d.status) ORDER BY d.created_at)
                     FROM stock_documents d
                    WHERE d.status IN ('hold', 'posted') AND d.id IN (SELECT document_id FROM stock_movements m WHERE m.item_id = s.id)
                  ), '[]') AS documents
    FROM item_requests r
    LEFT JOIN quote_groups g ON g.id = r.group_id
    LEFT JOIN quote_categories c ON c.id = r.category_id
    LEFT JOIN quote_items q ON q.id = r.quote_item_id
    LEFT JOIN quote_groups qg ON qg.id = q.group_id
    LEFT JOIN stock_items s ON s.request_id = r.id`;

const requestRow = (row) => {
  for (const f of ['price', 'gst_rate']) if (row[f] != null) row[f] = Number(row[f]);
  return row;
};

// status: pending (default) | decided | all.
export async function listRequests({ status = 'pending' } = {}) {
  const where = status === 'all' ? '' : status === 'decided' ? "WHERE r.status <> 'pending'" : "WHERE r.status = 'pending'";
  const order = status === 'pending' ? 'r.created_at' : 'COALESCE(r.decided_at, r.created_at) DESC';
  const { rows } = await query(`${REQUEST_SELECT} ${where} ORDER BY ${order} LIMIT 200`);
  return rows.map(requestRow);
}

export async function pendingCount() {
  const { rows } = await query("SELECT count(*)::int AS n FROM item_requests WHERE status = 'pending'");
  return rows[0].n;
}

async function getRequest(id, db = { query }) {
  const { rows } = await db.query(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  if (!rows[0]) throw fail(404, 'Request not found');
  return requestRow(rows[0]);
}

// Brand / category as the form sends them: an id from the list, or a new
// name. A "new" name that matches an existing one (any case) is that one.
async function resolveGroup(db, body) {
  if (body.group_id) {
    const { rows } = await db.query('SELECT id, name FROM quote_groups WHERE id = $1', [uuid(body.group_id, 'Brand')]);
    if (!rows[0]) throw fail(400, 'Brand not found');
    return rows[0];
  }
  const wanted = name(body.group_name, 'Brand');
  const { rows } = await db.query('SELECT id, name FROM quote_groups WHERE lower(btrim(name)) = lower($1)', [wanted]);
  return rows[0] || { id: null, name: wanted };
}

async function resolveCategory(db, body) {
  if (body.category_id) {
    const { rows } = await db.query('SELECT id, name FROM quote_categories WHERE id = $1', [uuid(body.category_id, 'Category')]);
    if (!rows[0]) throw fail(400, 'Category not found');
    return rows[0];
  }
  const wanted = name(body.category_name, 'Category');
  const { rows } = await db.query('SELECT id, name FROM quote_categories WHERE lower(btrim(name)) = lower($1)', [wanted]);
  return rows[0] || { id: null, name: wanted };
}

// The list must not get the same product twice: not the same brand + model
// no, not the same description (quote_items has a unique index on it), and
// not something already waiting. `skipRequestId`: the request being decided.
async function assertNotListed(db, group, item, skipRequestId = null) {
  const { rows: byModel } = await db.query(
    `SELECT q.id, g.name AS brand_name, q.model_no, q.model_name FROM quote_items q JOIN quote_groups g ON g.id = q.group_id
      WHERE lower(btrim(g.name)) = lower($1) AND lower(btrim(q.model_no)) = lower($2) LIMIT 1`,
    [group.name, item.model_no]
  );
  if (byModel[0]) {
    throw fail(409, `${byModel[0].brand_name} ${byModel[0].model_no} is already in the item list. Pick it instead of adding it again.`,
      { existing: byModel[0] });
  }
  const { rows: byName } = await db.query(
    `SELECT q.id, g.name AS brand_name, q.model_no, q.model_name FROM quote_items q LEFT JOIN quote_groups g ON g.id = q.group_id
      WHERE lower(btrim(q.model_name)) = lower($1) LIMIT 1`,
    [item.model_name]
  );
  if (byName[0]) {
    throw fail(409, `Another item already has the description “${byName[0].model_name}” (${[byName[0].brand_name, byName[0].model_no].filter(Boolean).join(' ') || 'no brand yet'}). Use that item, or make the description more specific.`,
      { existing: byName[0] });
  }
  const { rows: waiting } = await db.query(
    `SELECT r.requested_by_name, r.created_at FROM item_requests r LEFT JOIN quote_groups g ON g.id = r.group_id
      WHERE r.status = 'pending' AND r.id IS DISTINCT FROM $3
        AND lower(btrim(COALESCE(g.name, r.group_name))) = lower($1) AND lower(btrim(r.model_no)) = lower($2) LIMIT 1`,
    [group.name, item.model_no, skipRequestId]
  );
  if (waiting[0]) {
    throw fail(409, `${group.name} ${item.model_no} was already asked for by ${waiting[0].requested_by_name} and is waiting for approval.`);
  }
}

const listTaken = (error) => {
  if (error.code === '23505') {
    if (error.constraint === 'quote_items_group_model_no_unique') throw fail(409, 'This brand already has an item with this model no');
    if (error.constraint === 'quote_items_model_lower_unique') throw fail(409, 'An item with this description already exists');
  }
  throw error;
};

// Creates the brand / category if new, links them, and adds the item.
async function addToList(client, group, category, fields, userId) {
  let groupId = group.id;
  if (!groupId) {
    const { rows } = await client.query(
      `INSERT INTO quote_groups (name, created_by) VALUES ($1, $2)
       ON CONFLICT ((lower(btrim(name)))) DO UPDATE SET name = quote_groups.name RETURNING id`,
      [group.name, userId]
    );
    groupId = rows[0].id;
  }
  let categoryId = category.id;
  if (!categoryId) {
    const { rows } = await client.query(
      `INSERT INTO quote_categories (name, created_by) VALUES ($1, $2)
       ON CONFLICT ((lower(btrim(name)))) DO UPDATE SET name = quote_categories.name RETURNING id`,
      [category.name, userId]
    );
    categoryId = rows[0].id;
  }
  await client.query('INSERT INTO quote_group_categories (group_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [groupId, categoryId]);
  const { rows } = await client.query(
    `INSERT INTO quote_items (group_id, category_id, model_no, series, model_name, hsn_code, price, gst_rate, remark,
                              product_link, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING id`,
    [groupId, categoryId, fields.model_no, fields.series, fields.model_name, fields.hsn_code, fields.price ?? 0,
      fields.gst_rate, fields.remark, fields.product_link, userId]
  ).catch(listTaken);
  return rows[0].id;
}

// One request at a time, so two people asking for the same model at once
// can't both get through the duplicate check.
const lockList = (client) => client.query("SELECT pg_advisory_xact_lock(hashtext('item-list'))");

// From the Stock page or an Inward. Returns { direct, request?, stock_item_id }.
export async function createRequest(body, who) {
  if (!who?.store) throw fail(403, 'Only Store Managers can add items from Stock');
  const direct = who.quote;
  const fields = parseItemFields(body, { priceRequired: direct });
  const settings = { serialised: body.serialised === true, min_qty: minQty(body.min_qty) };
  return withTransaction(async (client) => {
    await lockList(client);
    const group = await resolveGroup(client, body);
    const category = await resolveCategory(client, body);
    await assertNotListed(client, group, fields);
    if (direct) {
      const quoteItemId = await addToList(client, group, category, fields, who.id);
      const { rows } = await client.query(
        `INSERT INTO stock_items (quote_item_id, serialised, min_qty, created_by, updated_by) VALUES ($1, $2, $3, $4, $4) RETURNING id`,
        [quoteItemId, settings.serialised, settings.min_qty, who.id]
      );
      return { direct: true, quote_item_id: quoteItemId, stock_item_id: rows[0].id };
    }
    const { rows } = await client.query(
      `INSERT INTO item_requests (group_id, group_name, category_id, category_name, model_no, model_name, series, hsn_code,
                                  price, gst_rate, remark, product_link, requested_by, requested_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
      [group.id, group.name, category.id, category.name, fields.model_no, fields.model_name, fields.series, fields.hsn_code,
        fields.price, fields.gst_rate, fields.remark, fields.product_link, who.id, who.name]
    );
    const { rows: stock } = await client.query(
      `INSERT INTO stock_items (request_id, serialised, min_qty, created_by, updated_by) VALUES ($1, $2, $3, $4, $4) RETURNING id`,
      [rows[0].id, settings.serialised, settings.min_qty, who.id]
    );
    return { direct: false, request: await getRequest(rows[0].id, client), stock_item_id: stock[0].id };
  });
}

// Locks a pending request the approver may decide.
async function lockPending(client, id, who) {
  if (!canDecide(who)) throw fail(403, 'Only a Quote Manager or the Super Admin can decide new items');
  const { rows } = await client.query('SELECT * FROM item_requests WHERE id = $1 FOR UPDATE', [uuid(id, 'Request')]);
  const request = rows[0];
  if (!request) throw fail(404, 'Request not found');
  if (request.status !== 'pending') throw fail(409, 'This request has already been decided');
  if (who.kind === 'back_office' && request.requested_by === who.id) {
    throw fail(403, 'You asked for this item, so someone else has to approve it');
  }
  return request;
}

const decidedBy = (who) => (who.kind === 'admin' ? [who.id, null] : [null, who.id]);

async function stampDecision(client, id, who, status, note, quoteItemId = null) {
  const [admin, staff] = decidedBy(who);
  await client.query(
    `UPDATE item_requests SET status = $2, decision_note = $3, quote_item_id = $4, decided_by_admin = $5, decided_by_staff = $6,
            decided_by_name = $7, decided_at = now() WHERE id = $1`,
    [id, status, note, quoteItemId, admin, staff, who.name]
  );
}

const noteText = (value) => {
  const s = value == null ? '' : String(value).trim();
  if (s.length > 500) throw fail(400, 'Note must be 500 characters or fewer');
  return s || null;
};

// Approve, as asked or with the approver's changes (the body is the final
// item; the price is required now, as for any item in the list).
export async function approveRequest(id, body, who) {
  const fields = parseItemFields(body, { priceRequired: true });
  const note = noteText(body.note);
  return withTransaction(async (client) => {
    await lockList(client);
    const request = await lockPending(client, id, who);
    const group = await resolveGroup(client, body);
    const category = await resolveCategory(client, body);
    await assertNotListed(client, group, fields, request.id);
    const quoteItemId = await addToList(client, group, category, fields, who.kind === 'back_office' ? who.id : null);
    await stampDecision(client, request.id, who, 'approved', note, quoteItemId);
    const { rows } = await client.query('UPDATE stock_items SET quote_item_id = $2 WHERE request_id = $1 RETURNING id', [request.id, quoteItemId]);
    const posted = rows[0] ? await releaseHolds(client, [rows[0].id]) : [];
    return { request: await getRequest(request.id, client), posted };
  });
}

// "Already in the list": the request becomes an existing item. An Inward on
// hold for it moves to that item's stock row.
export async function mergeRequest(id, body, who) {
  const target = uuid(body.quote_item_id, 'Item');
  const note = noteText(body.note);
  return withTransaction(async (client) => {
    await lockList(client);
    const request = await lockPending(client, id, who);
    const { rows: found } = await client.query(
      'SELECT id, group_id, category_id, model_no FROM quote_items WHERE id = $1 FOR SHARE', [target]);
    if (!found[0]) throw fail(400, 'That item is no longer in the list');
    if (!found[0].group_id || !found[0].category_id || !found[0].model_no) {
      throw fail(400, 'That item has no brand, category or model no yet. Finish it on the Items page first.');
    }
    const { rows: own } = await client.query('SELECT id FROM stock_items WHERE request_id = $1 FOR UPDATE', [request.id]);
    const { rows: theirs } = await client.query('SELECT id FROM stock_items WHERE quote_item_id = $1 FOR UPDATE', [target]);
    let stockId = theirs[0]?.id || null;
    if (own[0]) {
      if (stockId) {
        // A request's stock row never holds stock (its Inward is on hold),
        // so its lines can simply point at the existing row.
        await client.query('UPDATE stock_movements SET item_id = $2 WHERE item_id = $1', [own[0].id, stockId]);
        await client.query('DELETE FROM stock_items WHERE id = $1', [own[0].id]);
      } else {
        await client.query('UPDATE stock_items SET quote_item_id = $2 WHERE id = $1', [own[0].id, target]);
        stockId = own[0].id;
      }
    }
    await stampDecision(client, request.id, who, 'merged', note, target);
    const posted = stockId ? await releaseHolds(client, [stockId]) : [];
    return { request: await getRequest(request.id, client), posted };
  });
}

export async function rejectRequest(id, body, who) {
  const note = noteText(body.note);
  if (!note) throw fail(400, 'Say why it is rejected, so the store knows what to do instead');
  return withTransaction(async (client) => {
    const request = await lockPending(client, id, who);
    await stampDecision(client, request.id, who, 'rejected', note);
    const { rows } = await client.query('SELECT id FROM stock_items WHERE request_id = $1', [request.id]);
    if (rows[0]) {
      await noteHolds(client, rows[0].id,
        `${request.group_name} ${request.model_no} was rejected by ${who.name}: ${note}. Replace or remove that line.`);
    }
    return { request: await getRequest(request.id, client) };
  });
}
