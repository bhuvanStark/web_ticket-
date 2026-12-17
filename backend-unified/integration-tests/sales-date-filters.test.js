// Date filters on the Sales employee's My Leads (date added, India time)
// and Daily Report (report date) lists, and the Super Admin's view-as of
// both. Real HTTP server, real PostgreSQL. Everything is named with this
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
const ids = {};
const tokens = {};

async function get(path, who = 'sales') {
  const response = await fetch(`${baseUrl}/api${path}`, { headers: { authorization: `Bearer ${tokens[who]}` } });
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}
const names = (json) => (json?.data || []).map((l) => l.company.replace(` ${suffix}`, '')).sort();
const mine = (qs, who) => get(`/sales-leads/mine?scope=all&limit=50&q=${encodeURIComponent(suffix)}${qs}`, who);

// createdAt is a UTC instant: 2026-12-10T19:00Z is 11 Dec, 00:30 in India.
async function lead(name, createdAt, status = 'new') {
  await pool.query(
    `INSERT INTO leads (company, phone, status, assigned_to, created_at, status_changed_at)
     VALUES ($1, '9000000000', $2, $3, $4, $4)`,
    [`DF ${name} ${suffix}`, status, ids.sales, createdAt]
  );
}

test.before(async () => {
  const { rows: [s] } = await pool.query(
    'INSERT INTO sales (full_name, email, phone) VALUES ($1, $2, $3) RETURNING id, token_version',
    [`DF Sales ${suffix}`, `df-${suffix}@example.com`, `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`]
  );
  ids.sales = s.id;
  tokens.sales = generateToken(s.id, 'sales', { tokenVersion: s.token_version });
  const { rows: [a] } = await pool.query(
    `INSERT INTO admins (email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', $2, true) RETURNING id, token_version`,
    [`df-admin-${suffix}@example.com`, `DF Admin ${suffix}`]
  );
  ids.admin = a.id;
  tokens.admin = generateToken(a.id, 'admin', { tokenVersion: a.token_version, isSuperAdmin: true });

  await lead('Dec01', '2026-12-01T06:00:00Z');
  await lead('Dec10Late', '2026-12-10T18:00:00Z'); // 23:30 on 10 Dec, India
  await lead('Dec11Early', '2026-12-10T19:00:00Z'); // 00:30 on 11 Dec, India
  await lead('Dec15', '2026-12-15T06:00:00Z');
  await lead('Dec15Won', '2026-12-15T07:00:00Z', 'won');

  for (const day of ['2026-12-01', '2026-12-10', '2026-12-15']) {
    await pool.query('INSERT INTO sales_daily_reports (sales_id, report_date) VALUES ($1, $2::date)', [ids.sales, day]);
  }

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM sales_daily_reports WHERE sales_id = $1', [ids.sales]);
  await pool.query('DELETE FROM lead_history WHERE lead_id IN (SELECT id FROM leads WHERE company LIKE $1)', [`DF %${suffix}`]);
  await pool.query('DELETE FROM leads WHERE company LIKE $1', [`DF %${suffix}`]);
  await pool.query('DELETE FROM sales WHERE id = $1', [ids.sales]);
  await pool.query('DELETE FROM admins WHERE id = $1', [ids.admin]);
});

test('My Leads: no dates lists everything, as before', async () => {
  const res = await mine('');
  assert.equal(res.status, 200);
  assert.deepEqual(names(res.json), ['DF Dec01', 'DF Dec10Late', 'DF Dec11Early', 'DF Dec15', 'DF Dec15Won']);
  assert.equal(res.json.pagination.total, 5);
});

test('My Leads: one day, a range, and open-ended ends, on India dates', async () => {
  assert.deepEqual(names((await mine('&from=2026-12-10&to=2026-12-10')).json), ['DF Dec10Late'],
    '23:30 IST on the 10th is the 10th; 00:30 IST on the 11th is not');
  assert.deepEqual(names((await mine('&from=2026-12-11&to=2026-12-11')).json), ['DF Dec11Early']);
  assert.deepEqual(names((await mine('&from=2026-12-10&to=2026-12-15')).json), ['DF Dec10Late', 'DF Dec11Early', 'DF Dec15', 'DF Dec15Won']);
  assert.deepEqual(names((await mine('&from=2026-12-11')).json), ['DF Dec11Early', 'DF Dec15', 'DF Dec15Won']);
  assert.deepEqual(names((await mine('&to=2026-12-01')).json), ['DF Dec01']);
  const range = await mine('&from=2026-12-01&to=2026-12-31&limit=2');
  assert.equal(range.json.pagination.total, 5, 'the total counts every match, not just the page');
});

test('My Leads: dates narrow the other filters instead of replacing them', async () => {
  const closed = await get(`/sales-leads/mine?scope=closed&q=${encodeURIComponent(suffix)}&from=2026-12-15&to=2026-12-15`);
  assert.deepEqual(names(closed.json), ['DF Dec15Won']);
  const active = await get(`/sales-leads/mine?scope=active&q=${encodeURIComponent(suffix)}&from=2026-12-15&to=2026-12-15`);
  assert.deepEqual(names(active.json), ['DF Dec15']);
  const searched = await get(`/sales-leads/mine?scope=all&q=${encodeURIComponent(`Dec01 ${suffix}`)}&from=2026-12-15`);
  assert.equal(searched.json.pagination.total, 0);
});

test('My Leads: a bad or reversed range is refused, not ignored', async () => {
  const reversed = await mine('&from=2026-12-15&to=2026-12-01');
  assert.equal(reversed.status, 400);
  assert.match(reversed.json.error, /on or before/);
  assert.equal((await mine('&from=2026-02-30')).status, 400);
});

test('Daily Report: own list by report date; today-style single day and ranges', async () => {
  const days = async (qs = '') => {
    const res = await get(`/sales-daily-reports/mine${qs}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    return res.json.data.map((r) => r.report_date);
  };
  assert.deepEqual(await days(), ['2026-12-15', '2026-12-10', '2026-12-01'], 'no dates: every report, newest first');
  assert.deepEqual(await days('?from=2026-12-10&to=2026-12-10'), ['2026-12-10']);
  assert.deepEqual(await days('?from=2026-12-02&to=2026-12-15'), ['2026-12-15', '2026-12-10']);
  assert.deepEqual(await days('?to=2026-12-09'), ['2026-12-01']);
  assert.deepEqual(await days('?from=2026-12-16'), []);
  assert.equal((await get('/sales-daily-reports/mine?from=2026-12-15&to=2026-12-01')).status, 400);
});

test('Super Admin view-as gets the same date filters on both lists', async () => {
  const reports = await get(`/sales-daily-reports/view-as/${ids.sales}?from=2026-12-15&to=2026-12-15`, 'admin');
  assert.equal(reports.status, 200);
  assert.deepEqual(reports.json.data.map((r) => r.report_date), ['2026-12-15']);
  const leads = await get(`/sales-leads/view-as/${ids.sales}/mine?scope=all&q=${encodeURIComponent(suffix)}&from=2026-12-01&to=2026-12-01`, 'admin');
  assert.equal(leads.status, 200, JSON.stringify(leads.json));
  assert.deepEqual(names(leads.json), ['DF Dec01']);
});
