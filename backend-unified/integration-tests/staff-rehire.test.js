// Staff rehire (migration 062). Adding a removed employee's email again in
// the same role creates nothing and answers 409 REMOVED_EMPLOYEE; the form
// then calls /:id/rehire, which switches the old account back on with the
// typed details, clears their access tags and logs the gap. Real HTTP
// server, real PostgreSQL; everything is named with this run's suffix.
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
const ids = { tech: [], sales: [], back_office: [] };
const tokens = {};
const mail = (name) => `rehire-${name}-${suffix}@example.com`;
const PATHS = { technician: 'technicians', sales: 'sales', back_office: 'back-office' };
const TABLES = { technician: 'tech', sales: 'sales', back_office: 'back_office' };

async function call(method, path, token, body) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}
const one = async (sql, values) => (await pool.query(sql, values)).rows[0];

// Create through the API (as the Add form does) and remember the id.
async function hire(role, body) {
  const res = await call('POST', `/${PATHS[role]}`, tokens.admin, body);
  assert.equal(res.status, 201, JSON.stringify(res.json));
  ids[TABLES[role]].push(res.json.data.id);
  return res.json.data.id;
}
async function fire(role, id) {
  const res = await call('POST', `/${PATHS[role]}/${id}/remove`, tokens.admin);
  assert.equal(res.status, 200, JSON.stringify(res.json));
}

test.before(async () => {
  ids.admin = await one(
    `INSERT INTO admins (email, password_hash, full_name, is_active, is_super_admin)
     VALUES ($1, 'x', 'Rehire Admin', true, true) RETURNING id, token_version`,
    [mail('admin')]
  );
  tokens.admin = generateToken(ids.admin.id, 'admin', { tokenVersion: ids.admin.token_version, isSuperAdmin: true });
  ids.project = (await one(
    'INSERT INTO projects (name, customer, location) VALUES ($1, $2, $3) RETURNING id',
    [`Rehire Project ${suffix}`, 'Rehire Co', 'Chennai']
  )).id;

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  const all = [...ids.tech, ...ids.sales, ...ids.back_office];
  await pool.query('DELETE FROM staff_rehires WHERE person_id = ANY($1)', [all]);
  await pool.query('DELETE FROM projects WHERE id = $1', [ids.project]);
  await pool.query('DELETE FROM technicians WHERE id = ANY($1)', [ids.tech]);
  await pool.query('DELETE FROM sales WHERE id = ANY($1)', [ids.sales]);
  await pool.query('DELETE FROM back_office WHERE id = ANY($1)', [ids.back_office]);
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.admin.id]);
});

test('technician: re-adding a removed email offers a rehire, and rehire brings the old account back', async () => {
  const email = mail('tech');
  const id = await hire('technician', { full_name: 'Ravi Old', email, phone: '9000000001', location: 'Chennai' });
  await pool.query(`INSERT INTO project_members (project_id, technician_id, role) VALUES ($1, $2, 'manager')`, [ids.project, id]);
  await pool.query('INSERT INTO broadcast_senders (technician_id) VALUES ($1)', [id]);
  const before = await one('SELECT token_version FROM technicians WHERE id = $1', [id]);
  const oldToken = generateToken(id, 'technician', { tokenVersion: before.token_version });
  await fire('technician', id);

  // Same email, different case: nothing is created, the old account is offered.
  const offer = await call('POST', '/technicians', tokens.admin, { full_name: 'Ravi New', email: email.toUpperCase() });
  assert.equal(offer.status, 409);
  assert.equal(offer.json.code, 'REMOVED_EMPLOYEE');
  assert.deepEqual(
    { id: offer.json.data.id, name: offer.json.data.full_name, hasDate: Boolean(offer.json.data.removed_at) },
    { id, name: 'Ravi Old', hasDate: true }
  );
  assert.equal((await one('SELECT count(*)::int AS n FROM technicians WHERE lower(email) = lower($1)', [email])).n, 1);

  const rehired = await call('POST', `/technicians/${id}/rehire`, tokens.admin, {
    full_name: 'Ravi New', email: email.toUpperCase(), phone: '9000000002', location: 'Bangalore',
    specialization: 'Crestron', role_title: 'Senior Engineer'
  });
  assert.equal(rehired.status, 200, JSON.stringify(rehired.json));
  assert.equal(rehired.json.data.id, id);
  assert.ok(rehired.json.data.previously_removed_at);
  assert.equal(rehired.json.data.password_hash, undefined, 'no secrets in the response');

  const row = await one('SELECT * FROM technicians WHERE id = $1', [id]);
  assert.deepEqual(
    [row.full_name, row.phone, row.location, row.specialization, row.role_title, row.is_active, row.removed_at, row.status],
    ['Ravi New', '9000000002', 'Bangalore', 'Crestron', 'Senior Engineer', true, null, 'available']
  );
  assert.equal(row.email, email, 'the stored email is kept as it was');
  assert.ok(row.password_hash, 'a password is set again for "view as technician"');

  // Access starts empty; the gap is logged; old tokens stay dead.
  assert.equal((await one('SELECT count(*)::int AS n FROM project_members WHERE technician_id = $1', [id])).n, 0);
  assert.equal((await one('SELECT count(*)::int AS n FROM broadcast_senders WHERE technician_id = $1', [id])).n, 0);
  const log = await one('SELECT * FROM staff_rehires WHERE person_id = $1', [id]);
  assert.equal(log.role, 'technician');
  assert.equal(log.removed_by, ids.admin.id);
  assert.equal(log.rehired_by, ids.admin.id);
  assert.equal((await call('GET', '/technician/dashboard', oldToken)).status, 401);

  // Back in the roster, and the email is an active one again.
  const roster = await call('GET', '/technicians', tokens.admin);
  assert.ok(roster.json.data.some((t) => t.id === id));
  const again = await call('POST', '/technicians', tokens.admin, { full_name: 'Third', email });
  assert.equal(again.status, 400);
  assert.match(again.json.error, /already exists/);
});

test('back office: tags start empty after a rehire; removing and rehiring again logs both gaps', async () => {
  const email = mail('bo');
  const id = await hire('back_office', { full_name: 'Anjali', email, phone: '9000000003' });
  for (const table of ['quote_managers', 'stock_managers', 'tally_makers']) {
    await pool.query(`INSERT INTO ${table} (back_office_id) VALUES ($1)`, [id]);
  }
  await pool.query('INSERT INTO broadcast_senders (back_office_id) VALUES ($1)', [id]);
  await fire('back_office', id);

  const offer = await call('POST', '/back-office', tokens.admin, { full_name: 'Anjali', email });
  assert.equal(offer.status, 409);
  const res = await call('POST', `/back-office/${id}/rehire`, tokens.admin, { full_name: 'Anjali R', email, phone: '9000000004', location: 'Chennai' });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  for (const table of ['quote_managers', 'stock_managers', 'tally_makers', 'broadcast_senders']) {
    assert.equal((await one(`SELECT count(*)::int AS n FROM ${table} WHERE back_office_id = $1`, [id])).n, 0, table);
  }

  await fire('back_office', id);
  assert.equal((await call('POST', `/back-office/${id}/rehire`, tokens.admin, { full_name: 'Anjali', email })).status, 200);
  assert.equal((await one('SELECT count(*)::int AS n FROM staff_rehires WHERE person_id = $1', [id])).n, 2);
});

test('sales: rehire is refused for the wrong email, an active person, or a non-admin', async () => {
  const email = mail('sales');
  const id = await hire('sales', { full_name: 'Priya', email, phone: '9000000005' });

  const active = await call('POST', `/sales/${id}/rehire`, tokens.admin, { full_name: 'Priya', email });
  assert.equal(active.status, 409);
  assert.match(active.json.error, /not removed/);

  await fire('sales', id);
  const wrong = await call('POST', `/sales/${id}/rehire`, tokens.admin, { full_name: 'Priya', email: mail('someone-else') });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /does not match/);
  assert.equal((await call('POST', `/sales/${id}/rehire`, tokens.admin, { email })).status, 400, 'name is required');

  const salesToken = generateToken(id, 'sales', { tokenVersion: 0 });
  assert.ok([401, 403].includes((await call('POST', `/sales/${id}/rehire`, salesToken, { full_name: 'Priya', email })).status));
  assert.equal((await one('SELECT removed_at IS NOT NULL AS removed FROM sales WHERE id = $1', [id])).removed, true);

  // A different role is a fresh account, as before (allowed for now).
  const otherRole = await call('POST', '/back-office', tokens.admin, { full_name: 'Priya', email, phone: '9000000006' });
  assert.equal(otherRole.status, 201, JSON.stringify(otherRole.json));
  ids.back_office.push(otherRole.json.data.id);
});

test('an email with "_" is matched exactly, never as a wildcard', async () => {
  const id = await hire('sales', { full_name: 'Under Score', email: mail('a_b') });
  await fire('sales', id);
  // 'axb' would match 'a_b' under ILIKE; it must be a brand-new person.
  const lookalike = await call('POST', '/sales', tokens.admin, { full_name: 'Look Alike', email: mail('axb') });
  assert.equal(lookalike.status, 201, JSON.stringify(lookalike.json));
  ids.sales.push(lookalike.json.data.id);
});
