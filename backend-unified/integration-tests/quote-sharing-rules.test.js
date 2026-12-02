// Quotation sharing rules (migration 049): unique customer + project leads,
// one first quotation per lead (more are scopes, quote-scopes.test.js), one
// editor at a time, manual versions (a new version locks the old one),
// Super Admin approved deletes and the activity log. Real HTTP server, real
// PostgreSQL, no mocks — same pattern as project-workspace.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HSN_REQUIRED } from '../services/quoteService.js';

process.env.JWT_SECRET ||= 'integration-access-secret-change-me';
process.env.JWT_REFRESH_SECRET ||= 'integration-refresh-secret-change-me';

const { default: app } = await import('../server.js');
const { pool } = await import('../config/database.js');
const { generateToken } = await import('../middleware/auth.js');

let server;
let baseUrl;
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const ids = {};
const tokens = {};
const quoteIds = new Set();

async function call(method, path, token, body) {
  const response = await fetch(`${baseUrl}/api/quotes${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

const payload = (base, description = 'Install') => ({
  sm: 0.85, rounding_step: 100, quote_date: '2026-11-11', notes: 'n', project_ref: 'REF-1', base_updated_at: base,
  sections: [{ kind: 'solution', name: 'Room', lines: [{ line_type: 'service', description, hsn_code: '998739', qty: 1, osp_unit: 850 }] }]
});

test.before(async () => {
  const bo = async (name, manager) => {
    const { rows } = await pool.query('INSERT INTO back_office(full_name, email) VALUES ($1, $2) RETURNING id',
      [`QS ${name}`, `qs-${name}-${suffix}@example.com`]);
    if (manager) await pool.query('INSERT INTO quote_managers(back_office_id) VALUES ($1)', [rows[0].id]);
    return rows[0].id;
  };
  ids.a = await bo('Asha', true);
  ids.b = await bo('Bala', true);
  ids.plain = await bo('Plain', false);
  const { rows } = await pool.query(
    `INSERT INTO admins(email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', 'QS Super', true) RETURNING id, token_version`,
    [`qs-super-${suffix}@example.com`]
  );
  ids.superAdmin = rows[0];
  tokens.a = generateToken(ids.a, 'back_office');
  tokens.b = generateToken(ids.b, 'back_office');
  tokens.plain = generateToken(ids.plain, 'back_office');
  tokens.superAdmin = generateToken(ids.superAdmin.id, 'admin', { tokenVersion: ids.superAdmin.token_version, isSuperAdmin: true });

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM quote_events WHERE quote_id = ANY($1)', [[...quoteIds]]);
  await pool.query(`DELETE FROM quotes WHERE lead_id IN (SELECT id FROM quote_leads WHERE customer LIKE 'QS %${suffix}')`);
  await pool.query(`DELETE FROM quote_leads WHERE customer LIKE 'QS %${suffix}'`);
  await pool.query('DELETE FROM back_office WHERE id = ANY($1)', [[ids.a, ids.b, ids.plain]]);
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.superAdmin.id]);
  if (ids.sales) await pool.query('DELETE FROM sales WHERE id = $1', [ids.sales]);
  // The pool is shared by every file under --test-isolation=none (see
  // api.test.js); ending it here crashed whichever file ran next.
});

const customer = `QS Acme ${suffix}`;
const state = {};

test('a lead is unique on customer + project, ignoring case and spacing; project is required', async () => {
  const created = await call('POST', '/leads', tokens.a, { customer, project: 'Board Room', site_location: 'BLR' });
  assert.equal(created.status, 201);
  state.leadId = created.json.data.id;

  const dup = await call('POST', '/leads', tokens.b, { customer: `  ${customer.toUpperCase()} `, project: 'board   room' });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.details.code, 'DUPLICATE_LEAD');
  assert.equal(dup.json.details.lead_id, state.leadId);

  assert.equal((await call('POST', '/leads', tokens.a, { customer })).status, 400);

  const other = await call('POST', '/leads', tokens.b, { customer, project: 'Lobby' });
  assert.equal(other.status, 201);
  state.otherLeadId = other.json.data.id;
  const renameToDup = await call('PATCH', `/leads/${state.otherLeadId}`, tokens.b, { customer, project: 'BOARD ROOM' });
  assert.equal(renameToDup.status, 409);
});

test('a lead\'s first quotation is shared by every Quote Manager; more come only as scopes', async () => {
  const first = await call('POST', '/', tokens.a, { lead_id: state.leadId });
  assert.equal(first.status, 201);
  state.quoteId = first.json.data.id;
  state.v1 = first.json.data.version_id;
  quoteIds.add(state.quoteId);

  const second = await call('POST', '/', tokens.b, { lead_id: state.leadId });
  assert.equal(second.status, 409);
  assert.equal(second.json.details.quote_id, state.quoteId);

  const leads = await call('GET', `/leads?search=${encodeURIComponent(customer)}`, tokens.b);
  assert.deepEqual(leads.json.data.find((l) => l.id === state.leadId).quotes.map((q) => q.id), [state.quoteId]);
  assert.equal((await call('GET', `/${state.quoteId}`, tokens.b)).status, 200);
  assert.equal((await call('GET', `/${state.quoteId}`, tokens.plain)).status, 403);
});

test('one editor at a time: the lease blocks others until it is taken over', async () => {
  const lockA = await call('POST', `/${state.quoteId}/lock`, tokens.a, {});
  assert.equal(lockA.json.data.mine, true);

  const lockB = await call('POST', `/${state.quoteId}/lock`, tokens.b, {});
  assert.equal(lockB.json.data.mine, false);
  assert.equal(lockB.json.data.editing.name, 'QS Asha');

  const version = (await call('GET', `/${state.quoteId}/versions/${state.v1}`, tokens.a)).json.data.version;
  const blocked = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.b, payload(version.updated_at));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.details.code, 'LOCKED');

  const missingBase = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.a, payload(null));
  assert.equal(missingBase.status, 409);

  const saved = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.a, payload(version.updated_at));
  assert.equal(saved.status, 200);
  const again = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.a, payload(saved.json.data.version.updated_at, 'Install v2'));
  assert.equal(again.status, 200);
  state.v1UpdatedAt = again.json.data.version.updated_at;

  const takeover = await call('POST', `/${state.quoteId}/lock`, tokens.b, { takeover: true });
  assert.equal(takeover.json.data.mine, true);
  const lostLease = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.a, payload(state.v1UpdatedAt));
  assert.equal(lostLease.json.details?.code, 'LOCKED');
});

test('a new version locks the previous one and keeps the lead it was made for', async () => {
  const next = await call('POST', `/${state.quoteId}/versions`, tokens.b);
  assert.equal(next.status, 201);
  state.v2 = next.json.data.version_id;

  const old = (await call('GET', `/${state.quoteId}/versions/${state.v1}`, tokens.b)).json.data.version;
  assert.equal(old.issued_at, null);
  assert.equal(old.issued_customer, customer);
  const edit = await call('PUT', `/${state.quoteId}/versions/${state.v1}`, tokens.b, payload(old.updated_at));
  assert.equal(edit.status, 409);
  assert.match(edit.json.error, /Older versions are read-only/);

  await call('PATCH', `/leads/${state.leadId}`, tokens.b, { customer: `QS Renamed ${suffix}`, project: 'Board Room' });
  const reread = (await call('GET', `/${state.quoteId}/versions/${state.v1}`, tokens.b)).json.data;
  assert.equal(reread.version.issued_customer, customer);
  assert.equal(reread.quote.customer, `QS Renamed ${suffix}`);
});

test('SM basis: new versions take supply only, an older version keeps the old rule', async () => {
  // v1 stands in for a version made before migration 055.
  await pool.query("UPDATE quote_versions SET margin_basis = 'all' WHERE id = $1", [state.v1]);
  const versions = (await call('GET', `/${state.quoteId}`, tokens.b)).json.data.versions;
  assert.deepEqual(versions.map((v) => [v.id, v.margin_basis]), [[state.v2, 'supply'], [state.v1, 'all']]);

  assert.equal((await call('GET', `/${state.quoteId}/versions/${state.v2}`, tokens.b)).json.data.version.margin_basis, 'supply');
  const listed = (await call('GET', `?search=${encodeURIComponent(suffix)}`, tokens.b)).json.data.find((q) => q.id === state.quoteId);
  assert.equal(listed.margin_basis, 'supply');
});

test('Under Process and Won never freeze a version; Won / Lost lock the quotation', async () => {
  const sent = await call('PATCH', `/${state.quoteId}/status`, tokens.b, { status: 'sent' });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.data.versions[0].issued_at, null);
  const v2 = (await call('GET', `/${state.quoteId}/versions/${state.v2}`, tokens.b)).json.data.version;
  const saved = await call('PUT', `/${state.quoteId}/versions/${state.v2}`, tokens.b, payload(v2.updated_at));
  assert.equal(saved.status, 200, 'still editable while Under Process');
  assert.equal(saved.json.data.version.margin_basis, 'supply', 'saving never changes the SM basis');

  const won = await call('PATCH', `/${state.quoteId}/status`, tokens.b, { status: 'won', po_number: 'PO-9', po_date: '2026-11-11' });
  assert.equal(won.status, 200);
  assert.equal(won.json.data.won_version_id, state.v2);
  assert.equal(won.json.data.versions[0].issued_at, null);
  const blocked = await call('PUT', `/${state.quoteId}/versions/${state.v2}`, tokens.b, payload(saved.json.data.version.updated_at));
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.error, /marked WON/);

  const reopened = await call('PATCH', `/${state.quoteId}/status`, tokens.b, { status: 'sent' });
  assert.equal(reopened.json.data.won_version_id, null);
  assert.equal((await call('POST', `/${state.quoteId}/versions/${state.v2}/issue`, tokens.b, { format: 'pdf' })).status, 404,
    'exporting no longer has an issue step');
});

test('deleting needs Super Admin approval; the trail outlives the quotation', async () => {
  assert.equal((await call('POST', `/${state.quoteId}/delete-request`, tokens.a, { reason: 'dup' })).json.details?.code, 'LOCKED');
  await call('DELETE', `/${state.quoteId}/lock`, tokens.b);

  assert.equal((await call('POST', `/${state.quoteId}/delete-request`, tokens.a, {})).status, 400);
  const asked = await call('POST', `/${state.quoteId}/delete-request`, tokens.a, { reason: 'Client cancelled the tender' });
  assert.equal(asked.status, 200);
  assert.ok(asked.json.data.delete_requested_at);

  assert.equal((await call('POST', `/${state.quoteId}/versions`, tokens.b)).status, 409);
  assert.equal((await call('POST', `/${state.quoteId}/delete-request/approve`, tokens.b)).status, 403);
  assert.equal((await call('DELETE', `/${state.quoteId}`, tokens.a)).status, 404);

  const rejected = await call('POST', `/${state.quoteId}/delete-request/reject`, tokens.superAdmin, { note: 'Keep it' });
  assert.equal(rejected.json.data.delete_requested_at, null);

  await call('POST', `/${state.quoteId}/delete-request`, tokens.a, { reason: 'Really cancelled' });
  assert.equal((await call('POST', `/${state.quoteId}/delete-request/approve`, tokens.superAdmin)).status, 200);
  assert.equal((await call('GET', `/${state.quoteId}`, tokens.a)).status, 404);

  const { rows } = await pool.query('SELECT action, actor_name FROM quote_events WHERE quote_id = $1 ORDER BY id', [state.quoteId]);
  const actions = rows.map((r) => r.action);
  assert.deepEqual(actions.filter((a) => a === 'saved').length, 2, 'consecutive saves by one person collapse');
  for (const a of ['created', 'lock_taken_over', 'version_created', 'status_won', 'delete_requested', 'delete_rejected', 'deleted']) {
    assert.ok(actions.includes(a), `missing ${a}`);
  }
  assert.equal(rows.at(-1).actor_name, 'QS Super');

  const fresh = await call('POST', '/', tokens.b, { lead_id: state.leadId });
  assert.equal(fresh.status, 201, 'the lead can start a new quotation after an approved delete');
  quoteIds.add(fresh.json.data.id);
});

test('the Super Admin stays read-only for quotation content', async () => {
  assert.equal((await call('POST', '/leads', tokens.superAdmin, { customer, project: 'X' })).status, 403);
  assert.equal((await call('POST', `/${[...quoteIds].at(-1)}/lock`, tokens.superAdmin, {})).status, 403);
});

test('contact person, account manager and Terms & Conditions stay with a superseded version', async () => {
  const { rows } = await pool.query(
    'INSERT INTO sales(full_name, email, phone) VALUES ($1, $2, $3) RETURNING id', ['QS Ravi', `qs-sales-${suffix}@example.com`, '9876543210']
  );
  ids.sales = rows[0].id;
  const managers = await call('GET', '/account-managers', tokens.a);
  assert.ok(managers.json.data.some((m) => m.id === ids.sales && m.phone === '9876543210'));

  const lead = await call('POST', '/leads', tokens.a, {
    customer, project: 'Terms Room', contact_person: 'Meena', account_manager_id: ids.sales
  });
  assert.equal(lead.status, 201);
  const created = (await call('POST', '/', tokens.a, { lead_id: lead.json.data.id })).json.data;
  quoteIds.add(created.id);
  state.termsQuote = created;

  const v1 = (await call('GET', `/${created.id}/versions/${created.version_id}`, tokens.a)).json.data.version;
  assert.match(v1.terms, /^I\. Commercial Terms & Conditions/);
  assert.match(v1.terms, /valid for 15 days/);
  assert.match(v1.delivery_timeline, /^4 – 6 weeks/);
  assert.match(v1.notes, /DTH connectivity/);
  await call('POST', `/${created.id}/lock`, tokens.a, {});
  const saved = await call('PUT', `/${created.id}/versions/${created.version_id}`, tokens.a,
    { ...payload(v1.updated_at), terms: 'Custom terms', delivery_timeline: '3 weeks from PO' });
  assert.equal(saved.json.data.version.delivery_timeline, '3 weeks from PO');

  const next = (await call('POST', `/${created.id}/versions`, tokens.a)).json.data;
  const old = (await call('GET', `/${created.id}/versions/${created.version_id}`, tokens.a)).json.data.version;
  assert.equal(old.issued_contact_person, 'Meena');
  assert.equal(old.issued_account_manager, 'QS Ravi');
  assert.equal(old.issued_account_manager_phone, '9876543210');

  const v2 = (await call('GET', `/${created.id}/versions/${next.version_id}`, tokens.a)).json.data.version;
  assert.equal(v2.terms, 'Custom terms');
  assert.equal(v2.delivery_timeline, '3 weeks from PO');
  state.termsV2 = v2;
});

test('line comment and product link save, copy to the next version, and links must be web addresses', async () => {
  const { id } = state.termsQuote;
  const v2 = state.termsV2;
  const withLine = (base, line) => ({
    ...payload(base),
    sections: [{ kind: 'solution', name: 'Room', lines: [{ line_type: 'supply', model_name: 'Display', qty: 0, osp_unit: 850, ...line }] }]
  });
  const bad = await call('PUT', `/${id}/versions/${v2.id}`, tokens.a, withLine(v2.updated_at, { product_link: 'javascript:alert(1)' }));
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /product link/);

  const saved = await call('PUT', `/${id}/versions/${v2.id}`, tokens.a,
    withLine(v2.updated_at, { comment: 'Already with the client', product_link: 'www.lg.com/display' }));
  assert.equal(saved.status, 200);
  const line = saved.json.data.version.sections[0].lines[0];
  assert.equal(line.comment, 'Already with the client');
  assert.equal(line.product_link, 'https://www.lg.com/display');
  assert.equal(saved.json.data.version.grand_total, 0, 'a qty 0 (client scope) line adds nothing');

  const next = (await call('POST', `/${id}/versions`, tokens.a)).json.data;
  const v3 = (await call('GET', `/${id}/versions/${next.version_id}`, tokens.a)).json.data.version;
  assert.equal(v3.sections[0].lines[0].comment, 'Already with the client');
  assert.equal(v3.sections[0].lines[0].product_link, 'https://www.lg.com/display');
  state.termsV3 = v3;
});

test('a draft saves without HSN/SAC; while required, it cannot go Under Process or Won until every line has one', async () => {
  const { id } = state.termsQuote;
  const v3 = state.termsV3;
  const sent = await call('PATCH', `/${id}/status`, tokens.a, { status: 'sent' });
  if (!HSN_REQUIRED) {
    assert.equal(sent.status, 200, 'not blocked while HSN/SAC is optional');
    return;
  }
  assert.equal(sent.status, 400);
  assert.match(sent.json.error, /1 line\(s\) have no HSN\/SAC/);
  const won = await call('PATCH', `/${id}/status`, tokens.a, { status: 'won', po_number: 'PO-1', po_date: '2026-11-11' });
  assert.equal(won.status, 400);

  const fixed = await call('PUT', `/${id}/versions/${v3.id}`, tokens.a, {
    ...payload(v3.updated_at),
    sections: [{ kind: 'solution', name: 'Room', lines: [{ line_type: 'supply', model_name: 'Display', hsn_code: '85287219', qty: 0, osp_unit: 850 }] }]
  });
  assert.equal(fixed.status, 200);
  assert.equal((await call('PATCH', `/${id}/status`, tokens.a, { status: 'sent' })).status, 200);
});
