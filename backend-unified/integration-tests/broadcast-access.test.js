// Integration tests for Broadcasts access (migration 057): the Super Admin
// plus the admins and employees they add on the page's Access tab — and
// nobody else, on any route, with the grant checked live (revoke and
// deactivation take effect on the next call). Real HTTP server, real
// PostgreSQL, no mocks.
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
const ids = {};
const tokens = {};

async function call(method, path, token, body) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

const admin = async (key, superAdmin) => {
  const { rows: [row] } = await pool.query(
    `INSERT INTO admins(email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', $2, $3) RETURNING id, token_version`,
    [`bca-${key}-${suffix}@example.com`, `BCA ${key}`, superAdmin]
  );
  ids[key] = row.id;
  tokens[key] = generateToken(row.id, 'admin', { tokenVersion: row.token_version, isSuperAdmin: superAdmin });
};
const staff = async (key, table, role) => {
  const { rows: [row] } = await pool.query(
    `INSERT INTO ${table}(full_name, email${table === 'technicians' ? ', password_hash' : ''}) VALUES ($1, $2${table === 'technicians' ? ", 'x'" : ''}) RETURNING id, token_version`,
    [`BCA ${key}`, `bca-${key}-${suffix}@example.com`]
  );
  ids[key] = row.id;
  tokens[key] = generateToken(row.id, role, { tokenVersion: row.token_version });
};

test.before(async () => {
  await admin('superAdmin', true);
  await admin('adminYes', false);
  await admin('adminNo', false);
  await staff('boYes', 'back_office', 'back_office');
  await staff('boNo', 'back_office', 'back_office');
  await staff('techYes', 'technicians', 'technician');
  await staff('salesNo', 'sales', 'sales');
  tokens.customer = generateToken('00000000-0000-4000-8000-000000000001', 'customer');
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.query(`DELETE FROM broadcasts WHERE headline LIKE 'BCA %${suffix}'`);
  await pool.query('DELETE FROM admins WHERE id = ANY($1)', [[ids.superAdmin, ids.adminYes, ids.adminNo]]);
  await pool.query('DELETE FROM back_office WHERE id = ANY($1)', [[ids.boYes, ids.boNo]]);
  await pool.query('DELETE FROM technicians WHERE id = $1', [ids.techYes]);
  await pool.query('DELETE FROM sales WHERE id = $1', [ids.salesNo]);
});

const B = '/admin/broadcasts';
const broadcastBody = (who) => ({
  tone: 'info', emoji: '📢', headline: `BCA ${who} ${suffix}`, message: 'Test', audience: 'custom',
  recipients: [{ employee_type: 'sales', employee_id: ids.salesNo }]
});
const state = {};

// Every sender route, with a real broadcast id once one exists.
const senderRoutes = () => [
  ['GET', B], ['GET', `${B}/employees`], ['POST', B, broadcastBody('leak')],
  ['GET', `${B}/${state.broadcastId}/recipients`], ['POST', `${B}/${state.broadcastId}/end`],
  ['DELETE', `${B}/${state.broadcastId}/recipients/sales/${ids.salesNo}`], ['DELETE', `${B}/${state.broadcastId}`]
];
const managerRoutes = () => [
  ['GET', `${B}/senders`], ['GET', `${B}/senders/candidates`],
  ['POST', `${B}/senders`, { employee_type: 'back_office', employee_id: ids.boNo }],
  ['DELETE', `${B}/senders/back_office/${ids.boYes}`]
];
async function assertLocked(who, routes, expected = 403) {
  for (const [method, path, body] of routes) {
    const res = await call(method, path, tokens[who], body);
    assert.equal(res.status, expected, `${who} ${method} ${path} → ${res.status}`);
  }
}

test('before any grant only the Super Admin gets in', async () => {
  const sent = await call('POST', B, tokens.superAdmin, broadcastBody('owner'));
  assert.equal(sent.status, 201);
  state.broadcastId = sent.json.data.id;
  assert.equal((await call('GET', `${B}/access`, tokens.superAdmin)).json.data.mode, 'owner');

  for (const who of ['adminYes', 'adminNo', 'boYes', 'boNo', 'techYes', 'salesNo', 'customer']) {
    await assertLocked(who, senderRoutes());
    await assertLocked(who, managerRoutes());
    if (who !== 'customer') assert.equal((await call('GET', `${B}/access`, tokens[who])).json.data.canAccess, false, who);
  }
  assert.equal((await call('GET', B)).status, 401, 'no token');
  assert.equal((await call('GET', B, 'not-a-token')).status, 401, 'bad token');
  assert.equal((await call('GET', '/admin/me/permissions', tokens.adminYes)).json.data.canBroadcast, false);
  // Nothing was changed by all those attempts.
  const { rows } = await pool.query('SELECT ended_at FROM broadcasts WHERE id = $1', [state.broadcastId]);
  assert.equal(rows[0].ended_at, null);
});

test('the Super Admin adds people; only real, active non-super people can be added', async () => {
  for (const [type, key] of [['admin', 'adminYes'], ['back_office', 'boYes'], ['technician', 'techYes']]) {
    const res = await call('POST', `${B}/senders`, tokens.superAdmin, { employee_type: type, employee_id: ids[key] });
    assert.equal(res.status, 201, key);
  }
  // Again → no duplicate.
  await call('POST', `${B}/senders`, tokens.superAdmin, { employee_type: 'admin', employee_id: ids.adminYes });
  const list = (await call('GET', `${B}/senders`, tokens.superAdmin)).json.data;
  assert.equal(list.filter((s) => s.employee_id === ids.adminYes).length, 1);
  assert.equal(list.find((s) => s.employee_id === ids.boYes).granted_by_name, 'BCA superAdmin');

  assert.equal((await call('POST', `${B}/senders`, tokens.superAdmin, { employee_type: 'admin', employee_id: ids.superAdmin })).status, 400, 'a Super Admin already has it');
  assert.equal((await call('POST', `${B}/senders`, tokens.superAdmin, { employee_type: 'sales', employee_id: ids.boNo })).status, 400, 'id of the wrong type');
  assert.equal((await call('POST', `${B}/senders`, tokens.superAdmin, { employee_type: 'customer', employee_id: ids.boNo })).status, 400);
  const candidates = (await call('GET', `${B}/senders/candidates`, tokens.superAdmin)).json.data;
  assert.ok(!candidates.some((c) => c.id === ids.superAdmin), 'Super Admins are not offered');
  assert.equal(candidates.find((c) => c.id === ids.boYes).granted, true);
});

test('added people get the whole page but not the Access tab; everyone else stays out', async () => {
  for (const who of ['adminYes', 'boYes', 'techYes']) {
    assert.deepEqual((await call('GET', `${B}/access`, tokens[who])).json.data, { canAccess: true, mode: 'sender' }, who);
    assert.equal((await call('GET', B, tokens[who])).status, 200, who);
    assert.equal((await call('GET', `${B}/employees`, tokens[who])).status, 200, who);
    assert.equal((await call('GET', `${B}/${state.broadcastId}/recipients`, tokens[who])).status, 200, who);
    await assertLocked(who, managerRoutes());
  }
  assert.equal((await call('GET', '/admin/me/permissions', tokens.adminYes)).json.data.canBroadcast, true);
  assert.equal((await call('GET', '/admin/me/permissions', tokens.adminNo)).json.data.canBroadcast, false);
  for (const who of ['adminNo', 'boNo', 'salesNo', 'customer']) await assertLocked(who, senderRoutes());

  // A Back-Office sender sends, ends and deletes; their name is recorded.
  await call('POST', `${B}/${state.broadcastId}/end`, tokens.adminYes);
  const sent = await call('POST', B, tokens.boYes, broadcastBody('bo'));
  assert.equal(sent.status, 201);
  assert.equal(sent.json.data.created_by, null);
  assert.equal(sent.json.data.created_by_name, 'BCA boYes');
  assert.equal((await call('POST', `${B}/${sent.json.data.id}/end`, tokens.techYes)).status, 200);
  const { rows } = await pool.query('SELECT ended_by_name FROM broadcasts WHERE id = $1', [sent.json.data.id]);
  assert.equal(rows[0].ended_by_name, 'BCA techYes');
  assert.equal((await call('DELETE', `${B}/${sent.json.data.id}`, tokens.boYes)).status, 200);
});

test('removing access and deactivating an account both lock them out on the next call', async () => {
  assert.equal((await call('DELETE', `${B}/senders/back_office/${ids.boYes}`, tokens.superAdmin)).status, 200);
  assert.equal((await call('GET', B, tokens.boYes)).status, 403);
  assert.equal((await call('GET', `${B}/access`, tokens.boYes)).json.data.canAccess, false);
  assert.equal((await call('DELETE', `${B}/senders/back_office/${ids.boYes}`, tokens.superAdmin)).status, 404);

  // Still granted, but deactivated: refused (401) and shown as inactive in the list.
  await pool.query('UPDATE technicians SET is_active = false, token_version = token_version + 1 WHERE id = $1', [ids.techYes]);
  assert.equal((await call('GET', B, tokens.techYes)).status, 401);
  const list = (await call('GET', `${B}/senders`, tokens.superAdmin)).json.data;
  assert.equal(list.find((s) => s.employee_id === ids.techYes).is_active, false);

  // A demoted Super Admin loses the Access tab and, without a grant, the page.
  await pool.query('UPDATE admins SET is_super_admin = false WHERE id = $1', [ids.superAdmin]);
  assert.equal((await call('GET', `${B}/senders`, tokens.superAdmin)).status, 403);
  assert.equal((await call('GET', B, tokens.superAdmin)).status, 403);
  await pool.query('UPDATE admins SET is_super_admin = true WHERE id = $1', [ids.superAdmin]);
});

test('deleting a person deletes their access', async () => {
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.adminYes]);
  const list = (await call('GET', `${B}/senders`, tokens.superAdmin)).json.data;
  assert.ok(!list.some((s) => s.employee_id === ids.adminYes));
});

test('the employee popup routes are unchanged', async () => {
  assert.equal((await call('GET', '/broadcasts/mine', tokens.salesNo)).status, 200);
  assert.equal((await call('GET', '/broadcasts/mine', tokens.adminNo)).status, 403);
});
