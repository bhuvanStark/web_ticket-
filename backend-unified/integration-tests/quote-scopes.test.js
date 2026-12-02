// Integration tests for quote scopes (migration 056): several quotations per
// lead, titled and unique within the lead, won independently, capped,
// movable only while they have never gone out, and the title snapshotted on
// superseded versions. Real HTTP server, real PostgreSQL, no mocks — same
// pattern as quote-sharing-rules.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'integration-access-secret-change-me';
process.env.JWT_REFRESH_SECRET ||= 'integration-refresh-secret-change-me';

const { default: app } = await import('../server.js');
const { pool } = await import('../config/database.js');
const { generateToken } = await import('../middleware/auth.js');
const { MAX_SCOPES } = await import('../services/quoteService.js');

let server;
let baseUrl;
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const ids = {};
const tokens = {};

async function call(method, path, token, body) {
  const response = await fetch(`${baseUrl}/api/quotes${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

test.before(async () => {
  const bo = async (name) => {
    const { rows } = await pool.query('INSERT INTO back_office(full_name, email) VALUES ($1, $2) RETURNING id',
      [`QSC ${name}`, `qsc-${name}-${suffix}@example.com`]);
    await pool.query('INSERT INTO quote_managers(back_office_id) VALUES ($1)', [rows[0].id]);
    return rows[0].id;
  };
  ids.a = await bo('Asha');
  ids.b = await bo('Bala');
  tokens.a = generateToken(ids.a, 'back_office');
  tokens.b = generateToken(ids.b, 'back_office');
  const { rows } = await pool.query(
    `INSERT INTO admins(email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', 'QSC Super', true) RETURNING id, token_version`,
    [`qsc-super-${suffix}@example.com`]
  );
  ids.superAdmin = rows[0];
  tokens.superAdmin = generateToken(ids.superAdmin.id, 'admin', { tokenVersion: ids.superAdmin.token_version, isSuperAdmin: true });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  const leads = `SELECT id FROM quote_leads WHERE customer LIKE 'QSC %${suffix}'`;
  await pool.query(`DELETE FROM quote_events WHERE quote_id IN (SELECT id FROM quotes WHERE lead_id IN (${leads}))`);
  await pool.query(`DELETE FROM quotes WHERE lead_id IN (${leads})`);
  await pool.query(`DELETE FROM quote_leads WHERE customer LIKE 'QSC %${suffix}'`);
  await pool.query('DELETE FROM back_office WHERE id = ANY($1)', [[ids.a, ids.b]]);
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.superAdmin.id]);
});

const customer = `QSC Apollo ${suffix}`;
const state = {};
const scopesOf = async (quoteId) => (await call('GET', `/${quoteId}`, tokens.a)).json.data.scopes;

test('the first quotation comes from the lead; more come only as scopes', async () => {
  state.leadId = (await call('POST', '/leads', tokens.a, { customer, project: 'Board Room' })).json.data.id;
  const first = await call('POST', '/', tokens.a, { lead_id: state.leadId });
  assert.equal(first.status, 201);
  state.main = first.json.data.id;
  const again = await call('POST', '/', tokens.b, { lead_id: state.leadId });
  assert.equal(again.status, 409);
  assert.equal(again.json.details.quote_id, state.main);

  // A single scope needs no title — it looks exactly as before.
  const quote = (await call('GET', `/${state.main}`, tokens.a)).json.data;
  assert.equal(quote.scope_title, null);
  assert.deepEqual(quote.scopes.map((q) => q.id), [state.main]);
});

test('adding a scope names the untitled one first; titles are real, different and unique', async () => {
  const add = (body, token = tokens.b) => call('POST', `/${state.main}/scopes`, token, body);
  assert.match((await add({ title: 'Phase 2 – Training Room' })).json.error, /Title of the current scope is required/);
  assert.match((await add({ title: 'Scope 2', current_title: 'Supply & Installation' })).json.error, /doesn't say what the scope is/);
  assert.equal((await add({ title: 'Supply', current_title: ' supply ' })).status, 400);
  assert.equal((await add({ title: 'x'.repeat(61), current_title: 'Supply & Installation' })).status, 400);

  const added = await add({ title: 'Phase 2 – Training Room', current_title: 'Supply & Installation' });
  assert.equal(added.status, 201);
  state.phase2 = added.json.data.id;
  const scopes = await scopesOf(state.main);
  assert.deepEqual(scopes.map((q) => [q.id, q.scope_title]), [[state.main, 'Supply & Installation'], [state.phase2, 'Phase 2 – Training Room']]);

  // Unique within the lead, ignoring case and spacing — from either scope.
  assert.equal((await call('POST', `/${state.phase2}/scopes`, tokens.a, { title: '  phase 2 –  TRAINING room ' })).status, 409);
  const { rows } = await pool.query('SELECT action FROM quote_events WHERE quote_id = $1 ORDER BY id', [state.main]);
  assert.deepEqual(rows.map((r) => r.action), ['created', 'scope_renamed', 'scope_added']);
});

test('renaming: required once there are two scopes, unique, and frozen on a Won scope', async () => {
  const rename = (id, title) => call('PATCH', `/${id}/scope`, tokens.a, { title });
  assert.equal((await rename(state.phase2, '')).status, 400);
  assert.equal((await rename(state.phase2, 'SUPPLY & installation')).status, 409);
  const ok = await rename(state.phase2, 'Phase 2 – Training Rooms');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.scope_title, 'Phase 2 – Training Rooms');

  const won = await call('PATCH', `/${state.phase2}/status`, tokens.a, { status: 'won', po_number: 'PO-2', po_date: '2026-12-01' });
  assert.equal(won.status, 200);
  assert.equal((await rename(state.phase2, 'Phase 2')).status, 409);
  assert.match((await call('POST', `/${state.phase2}/delete-request`, tokens.a, { reason: 'oops' })).json.error, /Won quotation can't be deleted/);
});

test('each scope is won on its own and counted per scope', async () => {
  const main = (await call('GET', `/${state.main}`, tokens.a)).json.data;
  assert.equal(main.status, 'draft', 'the other scope is untouched');
  const lead = (await call('GET', '/leads', tokens.a)).json.data.find((l) => l.id === state.leadId);
  assert.equal(lead.quote_count, 2);
  assert.equal(lead.won_count, 1);
  assert.deepEqual(lead.quotes.map((q) => [q.scope_title, q.status]), [['Supply & Installation', 'draft'], ['Phase 2 – Training Rooms', 'won']]);
  assert.equal(lead.created_by, ids.a);

  const listed = (await call('GET', `?search=${encodeURIComponent('training rooms')}`, tokens.a)).json.data;
  assert.deepEqual(listed.map((q) => q.id), [state.phase2]);
  assert.equal(listed[0].lead_created_by, ids.a);
  assert.equal(listed[0].created_by, ids.b);
});

test('a version that is superseded keeps the scope title it was printed with', async () => {
  const next = await call('POST', `/${state.main}/versions`, tokens.a);
  assert.equal(next.status, 201);
  assert.equal((await call('PATCH', `/${state.main}/scope`, tokens.a, { title: 'Supply, Installation & Training' })).status, 200);
  const versions = (await call('GET', `/${state.main}`, tokens.a)).json.data.versions;
  const v1 = (await call('GET', `/${state.main}/versions/${versions.at(-1).id}`, tokens.a)).json.data.version;
  assert.equal(v1.issued_scope_title, 'Supply & Installation');
});

test('only a draft that has never gone out can move to another lead', async () => {
  const otherLead = (await call('POST', '/leads', tokens.a, { customer, project: 'Auditorium' })).json.data.id;
  const stray = (await call('POST', `/${state.phase2}/scopes`, tokens.a, { title: 'Auditorium Speakers' })).json.data.id;
  assert.equal((await call('GET', `/${stray}`, tokens.a)).json.data.movable, true);

  // Won, or revised (V2), never moves.
  assert.equal((await call('PATCH', `/${state.phase2}/lead`, tokens.a, { lead_id: otherLead })).status, 409);
  assert.equal((await call('GET', `/${state.main}`, tokens.a)).json.data.movable, false);

  const moved = await call('PATCH', `/${stray}/lead`, tokens.a, { lead_id: otherLead });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.data.lead_id, otherLead);
  assert.equal(moved.json.data.project, 'Auditorium');
  assert.deepEqual(moved.json.data.scopes.map((q) => q.id), [stray]);

  // An export counts as gone out.
  const versionId = moved.json.data.versions[0].id;
  await call('POST', `/${stray}/versions/${versionId}/exported`, tokens.a, { format: 'pdf' });
  assert.equal((await call('GET', `/${stray}`, tokens.a)).json.data.movable, false);
  assert.equal((await call('PATCH', `/${stray}/lead`, tokens.a, { lead_id: state.leadId })).status, 409);
});

test(`a lead holds at most ${MAX_SCOPES} scopes`, async () => {
  const lead = (await call('POST', '/leads', tokens.a, { customer, project: 'Campus' })).json.data.id;
  const first = (await call('POST', '/', tokens.a, { lead_id: lead })).json.data.id;
  const added = await call('POST', `/${first}/scopes`, tokens.a, { title: 'Block 2', current_title: 'Block 1' });
  assert.equal(added.status, 201);
  for (let n = 3; n <= MAX_SCOPES; n += 1) {
    assert.equal((await call('POST', `/${first}/scopes`, tokens.a, { title: `Block ${n}` })).status, 201);
  }
  const over = await call('POST', `/${first}/scopes`, tokens.a, { title: 'Block 11' });
  assert.equal(over.status, 400);
  assert.match(over.json.error, /at most 10 scopes/);
});

test('two people adding the same scope at the same moment: exactly one wins', async () => {
  const lead = (await call('POST', '/leads', tokens.a, { customer, project: 'Race Room' })).json.data.id;
  const first = (await call('POST', '/', tokens.a, { lead_id: lead })).json.data.id;
  await call('PATCH', `/${first}/scope`, tokens.a, { title: 'Supply' });
  const results = await Promise.all([tokens.a, tokens.b, tokens.a, tokens.b].map((t) =>
    call('POST', `/${first}/scopes`, t, { title: 'AMC' })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409]);
  assert.deepEqual((await scopesOf(first)).map((q) => q.scope_title), ['Supply', 'AMC']);
});

test('naming an untitled scope respects its edit lease; a titled one does not need it', async () => {
  const lead = (await call('POST', '/leads', tokens.a, { customer, project: 'Lease Room' })).json.data.id;
  const first = (await call('POST', '/', tokens.a, { lead_id: lead })).json.data.id;
  assert.equal((await call('POST', `/${first}/lock`, tokens.a, {})).json.data.mine, true);
  const blocked = await call('POST', `/${first}/scopes`, tokens.b, { title: 'AMC', current_title: 'Supply' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.details.code, 'LOCKED');
  assert.equal((await scopesOf(first)).length, 1, 'nothing half-done');

  assert.equal((await call('POST', `/${first}/scopes`, tokens.a, { title: 'AMC', current_title: 'Supply' })).status, 201);
  // Asha still edits "Supply"; Bala can add next to it without taking over.
  assert.equal((await call('POST', `/${first}/scopes`, tokens.b, { title: 'Phase 2' })).status, 201);
});

test('the Super Admin can read scopes but not add, rename or move them', async () => {
  assert.equal((await call('GET', `/${state.main}`, tokens.superAdmin)).json.data.scopes.length, 2);
  assert.equal((await call('POST', `/${state.main}/scopes`, tokens.superAdmin, { title: 'AMC' })).status, 403);
  assert.equal((await call('PATCH', `/${state.main}/scope`, tokens.superAdmin, { title: 'X Room' })).status, 403);
  assert.equal((await call('PATCH', `/${state.main}/lead`, tokens.superAdmin, { lead_id: state.leadId })).status, 403);
});

test('moving: into a lead whose quotation has no title, untitled into a busy lead, same lead', async () => {
  const busy = (await call('POST', '/leads', tokens.a, { customer, project: 'Busy Room' })).json.data.id;
  await call('POST', '/', tokens.a, { lead_id: busy });
  const home = (await call('POST', '/leads', tokens.a, { customer, project: 'Home Room' })).json.data.id;
  const loner = (await call('POST', '/', tokens.a, { lead_id: home })).json.data.id;
  assert.match((await call('PATCH', `/${loner}/lead`, tokens.a, { lead_id: home })).json.error, /already under that lead/);
  assert.match((await call('PATCH', `/${loner}/lead`, tokens.a, { lead_id: busy })).json.error, /has no scope title yet/);

  const titled = (await call('POST', '/leads', tokens.a, { customer, project: 'Titled Room' })).json.data.id;
  const t1 = (await call('POST', '/', tokens.a, { lead_id: titled })).json.data.id;
  await call('PATCH', `/${t1}/scope`, tokens.a, { title: 'Supply' });
  assert.match((await call('PATCH', `/${loner}/lead`, tokens.a, { lead_id: titled })).json.error, /Give this scope a title first/);
  await call('PATCH', `/${loner}/scope`, tokens.a, { title: 'supply' });
  assert.equal((await call('PATCH', `/${loner}/lead`, tokens.a, { lead_id: titled })).status, 409, 'title taken there');
  await call('PATCH', `/${loner}/scope`, tokens.a, { title: 'Cabling' });
  assert.equal((await call('PATCH', `/${loner}/lead`, tokens.a, { lead_id: titled })).status, 200);
  // The lead it left is empty again and can start a fresh quotation.
  assert.equal((await call('POST', '/', tokens.a, { lead_id: home })).status, 201);
});

test('deleting one scope leaves the others; new scopes use the supply-only SM', async () => {
  const lead = (await call('POST', '/leads', tokens.a, { customer, project: 'Delete Room' })).json.data.id;
  const first = (await call('POST', '/', tokens.a, { lead_id: lead })).json.data.id;
  const second = (await call('POST', `/${first}/scopes`, tokens.a, { title: 'AMC', current_title: 'Supply' })).json.data;
  const v = (await call('GET', `/${second.id}/versions/${second.version_id}`, tokens.a)).json.data.version;
  assert.equal(v.margin_basis, 'supply');

  assert.equal((await call('POST', `/${second.id}/delete-request`, tokens.a, { reason: 'not needed' })).status, 200);
  assert.equal((await call('POST', `/${second.id}/delete-request/approve`, tokens.superAdmin)).status, 200);
  const remaining = await scopesOf(first);
  assert.deepEqual(remaining.map((q) => q.scope_title), ['Supply']);
  // One scope left: its title may now be cleared again.
  assert.equal((await call('PATCH', `/${first}/scope`, tokens.a, { title: '' })).json.data.scope_title, null);
});
