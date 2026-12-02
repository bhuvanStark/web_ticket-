// Integration tests for Salesperson Insights (Admin → Sales → Analytics →
// a person): leads ranked by how many of that person's daily reports
// mention them, the Moving / Stuck / closed tags, the period filter, the
// per-lead timeline and who may read it. Real HTTP server, real PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'integration-access-secret-change-me';
process.env.JWT_REFRESH_SECRET ||= 'integration-refresh-secret-change-me';

const { default: app } = await import('../server.js');
const { pool } = await import('../config/database.js');
const { generateToken } = await import('../middleware/auth.js');
const { progressTag } = await import('../services/salesDailyReportService.js');

let server;
let baseUrl;
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const ids = {};
const tokens = {};
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY);
// India-time date key, like the app.
const keyAgo = (days) => new Date(Date.now() - days * DAY + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function call(path, token) {
  const response = await fetch(`${baseUrl}/api/sales-daily-reports${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: response.status, json: await response.json().catch(() => null) };
}

async function lead(key, { status, changedDaysAgo, owner = 's1', createdDaysAgo = 60, value = null }) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO leads (company, phone, status, status_changed_at, created_at, assigned_to, value_estimate)
     VALUES ($1, '9000000000', $2, $3, $4, $5, $6) RETURNING id`,
    [`INS ${key} ${suffix}`, status, ago(changedDaysAgo), ago(createdDaysAgo), ids[owner], value]
  );
  ids[key] = row.id;
}
const history = (leadKey, from, to, daysAgo, extra = {}) => pool.query(
  `INSERT INTO lead_history (lead_id, event_type, actor_type, actor_name, details, created_at)
   VALUES ($1, 'status_changed', 'sales', 'INS Asha', $2, $3)`,
  [ids[leadKey], JSON.stringify({ from, to, ...extra }), ago(daysAgo)]
);
async function report(salesKey, daysAgo, lines) {
  const { rows: [r] } = await pool.query(
    'INSERT INTO sales_daily_reports (sales_id, report_date, updated_at) VALUES ($1, $2::date, $3) RETURNING id',
    [ids[salesKey], keyAgo(daysAgo), ago(daysAgo)]
  );
  for (const [i, line] of lines.entries()) {
    const potential = typeof line === 'object';
    await pool.query(
      `INSERT INTO sales_daily_report_items (report_id, position, is_potential, lead_id, company, comment)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [r.id, i, potential, potential ? null : ids[line], potential ? line.company : `INS ${line}`, `${salesKey} on ${line.company || line} ${daysAgo}d ago`]
    );
  }
}

test.before(async () => {
  for (const key of ['s1', 's2']) {
    const { rows: [row] } = await pool.query(
      'INSERT INTO sales (full_name, email, phone) VALUES ($1, $2, $3) RETURNING id, token_version',
      [`INS ${key}`, `ins-${key}-${suffix}@example.com`, `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`]
    );
    ids[key] = row.id;
    tokens[key] = generateToken(row.id, 'sales', { tokenVersion: row.token_version });
  }
  for (const [key, sup] of [['superAdmin', true], ['plainAdmin', false]]) {
    const { rows: [row] } = await pool.query(
      `INSERT INTO admins (email, password_hash, full_name, is_super_admin) VALUES ($1, 'x', $2, $3) RETURNING id, token_version`,
      [`ins-${key}-${suffix}@example.com`, `INS ${key}`, sup]
    );
    ids[key] = row.id;
    tokens[key] = generateToken(row.id, 'admin', { tokenVersion: row.token_version, isSuperAdmin: sup });
  }

  await lead('stuck', { status: 'meeting', changedDaysAgo: 30, value: 500000 });
  await history('stuck', 'new', 'meeting', 30);
  await lead('moving', { status: 'proposal', changedDaysAgo: 3 });
  await history('moving', 'new', 'meeting', 10);
  await history('moving', 'meeting', 'proposal', 3);
  await lead('won', { status: 'won', changedDaysAgo: 1 });
  await history('won', 'proposal', 'won', 1);
  // Reached Meeting 40 days ago, released back to New 5 days ago: the
  // release is not progress, so it is still stuck.
  await lead('released', { status: 'new', changedDaysAgo: 5, owner: 's1' });
  await history('released', 'new', 'meeting', 40);
  await history('released', 'meeting', 'new', 5, { reason: 'released' });
  await lead('handedOver', { status: 'meeting', changedDaysAgo: 2, owner: 's2' });
  await history('handedOver', 'new', 'meeting', 2);
  await lead('othersOnly', { status: 'meeting', changedDaysAgo: 2, owner: 's2' });

  await report('s1', 20, ['stuck', 'released', { company: 'Acme Corp' }]);
  await report('s1', 15, ['stuck', 'released', 'handedOver']);
  await report('s1', 10, ['stuck', 'moving', { company: '  acme   corp ' }]);
  await report('s1', 5, ['stuck', 'moving', 'released', { company: 'Zeta' }]);
  await report('s1', 2, ['moving', 'won']);
  await report('s1', 1, ['won']);
  await report('s2', 1, ['othersOnly', 'stuck']);

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.query('DELETE FROM sales_daily_reports WHERE sales_id = ANY($1)', [[ids.s1, ids.s2]]);
  await pool.query(`DELETE FROM lead_history WHERE lead_id IN (SELECT id FROM leads WHERE company LIKE 'INS %${suffix}')`);
  await pool.query(`DELETE FROM leads WHERE company LIKE 'INS %${suffix}'`);
  await pool.query('DELETE FROM sales WHERE id = ANY($1)', [[ids.s1, ids.s2]]);
  await pool.query('DELETE FROM admins WHERE id = ANY($1)', [[ids.superAdmin, ids.plainAdmin]]);
});

test('progressTag: closed beats everything; stuck needs both the reports and the idle days', () => {
  const now = Date.now();
  const base = { status: 'meeting', mentions: 3, stage_changes: 0, last_progress_at: ago(14).toISOString() };
  assert.deepEqual(progressTag({ ...base, status: 'won' }, now), { tag: 'won' });
  assert.deepEqual(progressTag(base, now), { tag: 'stuck', idle_days: 14 });
  assert.deepEqual(progressTag({ ...base, mentions: 2 }, now), { tag: 'steady' });
  assert.deepEqual(progressTag({ ...base, last_progress_at: ago(13).toISOString() }, now), { tag: 'steady' });
  assert.deepEqual(progressTag({ ...base, last_progress_at: ago(13).toISOString(), stage_changes: 1 }, now), { tag: 'moving' });
  assert.deepEqual(progressTag({ ...base, stage_changes: 2 }, now), { tag: 'stuck', idle_days: 14 }, 'long idle wins over an old move');
});

test('leads are ranked by how often this person reported them, with the right tags', async () => {
  const res = await call(`/insights/${ids.s1}?period=all`, tokens.superAdmin);
  assert.equal(res.status, 200);
  const { leads, summary, potentials, name } = res.json.data;
  assert.equal(name, 'INS s1');
  const rows = leads.map((l) => [l.lead_id, l.mentions, l.tag]);
  assert.deepEqual(rows, [
    [ids.stuck, 4, 'stuck'],
    [ids.moving, 3, 'moving'], // ties on 3 → most recently reported first
    [ids.released, 3, 'stuck'],
    [ids.won, 2, 'won'],
    [ids.handedOver, 1, 'moving']
  ]);
  const byId = Object.fromEntries(leads.map((l) => [l.lead_id, l]));
  assert.equal(byId[ids.stuck].idle_days, 30);
  assert.equal(byId[ids.stuck].stage_changes, 0);
  assert.equal(byId[ids.stuck].value_estimate, 500000);
  assert.equal(byId[ids.moving].stage_changes, 2);
  assert.equal(byId[ids.released].stage_changes, 0, 'going back to New is not progress');
  assert.equal(byId[ids.released].idle_days, 40);
  assert.equal(byId[ids.handedOver].with_someone_else, true);
  assert.equal(byId[ids.handedOver].assigned_name, 'INS s2');
  assert.equal(byId[ids.stuck].first_reported, keyAgo(20));
  assert.equal(byId[ids.stuck].last_reported, keyAgo(5));
  assert.ok(!leads.some((l) => l.lead_id === ids.othersOnly), "another person's reports don't count");

  assert.deepEqual(summary, { days_reported: 6, last_report: keyAgo(1), leads_worked: 5, potential_lines: 3 });
  assert.deepEqual(potentials.map((p) => [p.company.trim().toLowerCase().replace(/\s+/g, ' '), p.mentions]), [['acme corp', 2], ['zeta', 1]]);
});

test('the period filter counts only reports from that week / month (India time)', async () => {
  const today = keyAgo(0);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const monday = new Date(Date.parse(`${today}T00:00:00Z`) - ((weekday + 6) % 7) * DAY).toISOString().slice(0, 10);
  const reportDays = [20, 15, 10, 5, 2, 1].map(keyAgo);
  for (const [period, since] of [['week', monday], ['month', `${today.slice(0, 8)}01`]]) {
    const res = await call(`/insights/${ids.s1}?period=${period}`, tokens.superAdmin);
    assert.equal(res.status, 200, period);
    assert.equal(res.json.data.summary.days_reported, reportDays.filter((d) => d >= since).length, period);
    for (const l of res.json.data.leads) assert.ok(l.first_reported >= since, `${period} ${l.first_reported}`);
  }
  assert.equal((await call(`/insights/${ids.s1}?period=year`, tokens.superAdmin)).status, 400);
});

test("a lead's timeline: this person's comments with the stage changes in between, oldest first", async () => {
  const res = await call(`/insights/${ids.s1}/leads/${ids.moving}`, tokens.superAdmin);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.data.map((t) => [t.kind, t.date, t.to_status || t.comment]), [
    ['report', keyAgo(10), 's1 on moving 10d ago'],
    ['stage', keyAgo(10), 'meeting'],
    ['report', keyAgo(5), 's1 on moving 5d ago'],
    ['stage', keyAgo(3), 'proposal'],
    ['report', keyAgo(2), 's1 on moving 2d ago']
  ]);
  const stuck = (await call(`/insights/${ids.s1}/leads/${ids.stuck}`, tokens.superAdmin)).json.data;
  assert.ok(!stuck.some((t) => t.comment?.startsWith('s2')), "another person's comment is not in this person's story");
});

test('only admins with the Sales module get in; bad ids are refused', async () => {
  assert.equal((await call(`/insights/${ids.s1}`, tokens.s1)).status, 403, 'a salesperson');
  assert.equal((await call(`/insights/${ids.s1}/leads/${ids.stuck}`, tokens.s2)).status, 403);
  assert.equal((await call(`/insights/${ids.s1}`, tokens.plainAdmin)).status, 403, 'admin without Sales');
  assert.equal((await call(`/insights/${ids.s1}`)).status, 401);
  assert.equal((await call('/insights/not-a-uuid', tokens.superAdmin)).status, 400);
  assert.equal((await call('/insights/00000000-0000-4000-8000-000000000000', tokens.superAdmin)).status, 404);
  assert.equal((await call(`/insights/${ids.s1}/leads/nope`, tokens.superAdmin)).status, 400);
});
