import { TASKTEL_LOGO_DATA_URI } from './reportLogo';

// Calendar-style attendance export for multi-day ranges (Week / Month /
// Custom): one row per employee, one column per day, each cell just the
// day's tag as a colored code, plus Present / Holiday / Absent / Total Days.
// Takes the same rows the detailed export uses (the range export endpoint's
// one-row-per-employee-per-day shape, see attendanceService.listForAdminRange)
// and only reshapes them; the one rule applied here is Earned Leave (below).
// The detailed per-day log stays in attendanceExport.js, unchanged.

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// bucket -> base code. Came in (even if not checked out yet) is Present; a
// past day with no record is Absent, same as the page's Absent card, except
// on the employee's Sunday/holiday (H). L is a full-day leave; it becomes
// EL or A once Earned Leave is applied (applyEarnedLeave).
const CELL = {
  checked_out: 'P',
  admin_present: 'P',
  checked_in: 'P',
  absent: 'A',
  unmarked: 'A',
  emergency_holiday: 'EH',
  leave: 'L',
  half_day_leave: 'HL',
  holiday: 'H'
};
const todayKey = () => new Date().toLocaleDateString('en-CA');
// A half-day leave with a check-in for the other half is still HL. A future
// day nobody has marked yet has no tag (no data).
const cellFor = (r, today) => {
  if (r.bucket === 'unmarked' && r.date > today) return null;
  if (r.record?.half_day && (r.bucket === 'checked_in' || r.bucket === 'checked_out')) return 'HL';
  return CELL[r.bucket] || 'A';
};

// Earned Leave: one per employee per calendar month, no carry forward. The
// month's first day off (absent, unmarked, full or half-day leave) is EL;
// later full days off are A, later half days HL. A cancelled leave has no
// record, so the next day off in the month takes the EL. `cells` must hold
// the whole month up to the export's end, not just the exported days.
const OFF = new Set(['A', 'L', 'HL']);
const applyEarnedLeave = (cells) => {
  const used = new Set();
  const out = {};
  for (const key of Object.keys(cells).sort()) {
    const code = cells[key];
    const month = key.slice(0, 7);
    if (OFF.has(code) && !used.has(month)) { used.add(month); out[key] = 'EL'; } else out[key] = code === 'L' ? 'A' : code;
  }
  return out;
};

const TONE = {
  P: { bg: '#DCFCE7', fg: '#166534' },
  H: { bg: '#DBEAFE', fg: '#1D4ED8' },
  EL: { bg: '#EDE9FE', fg: '#6D28D9' },
  A: { bg: '#FEE2E2', fg: '#B91C1C' },
  none: { bg: '#F8FAFC', fg: '#98A2B3' }
};
const toneFor = (code) => {
  if (code === 'P' || code === 'EL') return TONE[code];
  if (code === 'H' || code === 'EH') return TONE.H;
  if (code === 'A' || code === 'HL') return TONE.A;
  return TONE.none;
};
const NO_DATA = '–';

const LEGEND = [
  { code: 'P', label: 'Present' },
  { code: 'H', label: 'Sunday / holiday' },
  { code: 'EH', label: 'Emergency holiday' },
  { code: 'EL', label: 'Earned Leave (first day off of the month, paid)' },
  { code: 'HL', label: 'Half-day leave' },
  { code: 'A', label: 'Absent / leave' },
  { code: NO_DATA, label: 'No data yet', none: true }
];

// How each total is worked out — printed under the legend and as the
// totals' header subtitles, so nobody has to guess.
const FORMULA = {
  present: 'P + ½ HL',
  holiday: 'H + EH',
  absent: 'A + ½ HL',
  total: 'Present + Holiday + Absent + EL'
};
const FORMULA_LINE = `Present = ${FORMULA.present} · Holiday = ${FORMULA.holiday} · Absent = ${FORMULA.absent} (EL is paid, so it is not counted here) · Total Days = ${FORMULA.total} · Days after today are not counted yet`;

// Per-employee totals over `days`. A half-day leave is half a day present
// and half a day absent. Total Days counts every tagged day once, so for a
// past month it is the number of days in the month. Days after today still
// show what is known (Sundays, leave applied ahead) but aren't counted yet.
const totalsFor = (cells, days) => {
  const today = todayKey();
  const codes = days.filter((d) => d.key <= today).map((d) => cells[d.key]).filter(Boolean);
  const count = (code) => codes.filter((c) => c === code).length;
  const half = count('HL') / 2;
  const present = count('P') + half;
  const holiday = count('H') + count('EH');
  const absent = count('A') + half;
  const el = count('EL');
  return { present, holiday, absent, el, total: present + holiday + absent + el };
};
const num = (n) => String(n);
// The Absent cell shows the EL used next to the unpaid count: "2 +EL".
const absentText = (t) => `${num(t.absent)}${t.el ? ` +${t.el > 1 ? `${t.el} ` : ''}EL` : ''}`;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Calendar-date-key arithmetic in UTC, like AttendancePage's range helpers,
// so a column never shifts a day with the browser's timezone.
const parseKey = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const toKey = (dt) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
const fmtKey = (key) => { const dt = parseKey(key); return `${String(dt.getUTCDate()).padStart(2, '0')} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`; };

const daysBetween = (start, end) => {
  const days = [];
  for (let dt = parseKey(start); toKey(dt) <= end; dt = new Date(dt.getTime() + 86400000)) {
    days.push({ key: toKey(dt), day: dt.getUTCDate(), weekday: WEEKDAYS[dt.getUTCDay()], isSunday: dt.getUTCDay() === 0, month: `${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}` });
  }
  return days;
};

// rows -> [{ name, cells: { dateKey: code }, ...totals }], by name. `rows`
// may start before the first exported day (the start of its month) so
// Earned Leave sees the whole month; only `days` are shown and totalled.
const buildMatrix = (rows, days) => {
  const last = days[days.length - 1]?.key;
  const today = todayKey();
  const people = new Map();
  for (const r of rows) {
    if (!r.employee || !r.date || r.date > last) continue;
    const id = `${r.employee.employee_type}:${r.employee.id}`;
    if (!people.has(id)) people.set(id, { name: r.employee.full_name || '—', cells: {} });
    const code = cellFor(r, today);
    if (code) people.get(id).cells[r.date] = code;
  }
  return [...people.values()]
    .map((p) => {
      const cells = applyEarnedLeave(p.cells);
      return { ...p, cells, ...totalsFor(cells, days) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};

// PDF/DOC: one table per calendar month, so a long custom range stays
// readable on a landscape page instead of squeezing 60+ columns together.
const chunkByMonth = (days) => {
  const chunks = [];
  for (const d of days) {
    if (!chunks.length || chunks[chunks.length - 1].month !== d.month) chunks.push({ month: d.month, days: [] });
    chunks[chunks.length - 1].days.push(d);
  }
  return chunks;
};

const rangeLabel = (start, end) => (start === end ? fmtKey(start) : `${fmtKey(start)} – ${fmtKey(end)}`);

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// ---- shared HTML table (PDF, DOC, Excel) ---------------------------------

const cellStyle = (code) => { const t = toneFor(code); return `background:${t.bg};color:${t.fg};`; };

const tableHtml = (people, days, { showTotals = true } = {}) => {
  const head = `<tr>
      <th class="name">Employee</th>
      ${days.map((d) => `<th class="day${d.isSunday ? ' sun' : ''}">${String(d.day).padStart(2, '0')}<br><span>${d.weekday.slice(0, 2)}</span></th>`).join('')}
      ${showTotals ? [['Present', FORMULA.present], ['Holiday', FORMULA.holiday], ['Absent', FORMULA.absent], ['Total Days', 'P + H + A + EL']]
    .map(([label, f]) => `<th class="tot">${label}<br><span>${esc(f)}</span></th>`).join('') : ''}
    </tr>`;
  const body = people.map((p) => {
    const t = totalsFor(p.cells, days);
    return `<tr>
      <td class="name">${esc(p.name)}</td>
      ${days.map((d) => { const code = p.cells[d.key]; return `<td class="c" style="${cellStyle(code)}">${code || NO_DATA}</td>`; }).join('')}
      ${showTotals ? `<td class="tot p">${num(t.present)}</td><td class="tot h">${num(t.holiday)}</td><td class="tot a">${num(t.absent)}${t.el ? `<span class="el">+${t.el > 1 ? t.el : ''}EL</span>` : ''}</td><td class="tot t">${num(t.total)}</td>` : ''}
    </tr>`;
  }).join('');
  return `<table class="grid"><thead>${head}</thead><tbody>${body}</tbody></table>`;
};

const legendHtml = () => `<div class="legend">${LEGEND.map((l) => {
  const t = l.none ? TONE.none : toneFor(l.code);
  return `<span class="lg"><span class="chip" style="background:${t.bg};color:${t.fg};">${esc(l.code)}</span>${esc(l.label)}</span>`;
}).join('')}</div><div class="formula">${esc(FORMULA_LINE)}</div>`;

const GRID_CSS = `
  .grid { border-collapse: collapse; width: 100%; table-layout: fixed; font-size: 9px; }
  .grid th, .grid td { border: 1px solid #E2E8F0; text-align: center; padding: 3px 0; }
  .grid th { background: #F8FAFC; color: #475569; font-weight: 700; line-height: 1.15; }
  .grid th span { font-weight: 500; color: #94A3B8; font-size: 8px; }
  .grid th.sun { background: #EEF2F6; }
  .grid .name { text-align: left; padding: 3px 6px; width: 130px; font-weight: 600; color: #0F172A; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .grid th.name { color: #475569; }
  .grid td.c { font-weight: 700; }
  .grid .tot { width: 52px; font-weight: 800; background: #F8FAFC; }
  .grid th.tot span { font-size: 7px; white-space: nowrap; }
  .grid td.p { color: #166534; } .grid td.a { color: #B91C1C; } .grid td.h { color: #1D4ED8; } .grid td.t { color: #0F172A; }
  .grid td.a .el { margin-left: 3px; font-size: 7px; color: #6D28D9; background: #EDE9FE; border-radius: 3px; padding: 0 2px; }
  .formula { font-size: 9px; color: #64748B; margin: -4px 0 10px; }
  .grid tr { page-break-inside: avoid; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 10px; color: #475569; margin: 0 0 10px; }
  .lg { display: inline-flex; align-items: center; gap: 5px; }
  .chip { display: inline-block; min-width: 18px; padding: 1px 4px; border-radius: 3px; font-weight: 700; text-align: center; font-size: 9px; }
  .month { font-size: 12px; font-weight: 800; color: #0F172A; margin: 14px 0 6px; }
`;

// ---- formats -------------------------------------------------------------

function exportPdf(people, days, start, end) {
  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    alert('Please allow popups to export the PDF.');
    return;
  }
  const chunks = chunkByMonth(days);
  const sections = chunks.map((c, i) => `
      <section${i > 0 ? ' class="break"' : ''}>
        ${chunks.length > 1 ? `<div class="month">${esc(c.month)}</div>` : ''}
        ${tableHtml(people, c.days)}
      </section>`).join('');
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Attendance ${esc(rangeLabel(start, end))}</title>
      <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        body { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; color: #0F172A; margin: 0; padding: 24px; background: #FFF; }
        .report-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; border-bottom: 3px solid #004898; padding-bottom: 12px; margin-bottom: 12px; }
        .logo-img { height: 28px; width: auto; display: block; margin-bottom: 6px; }
        .title { font-size: 16px; font-weight: 800; }
        .meta { font-size: 11px; color: #64748B; text-align: right; }
        .print-bar { display: flex; justify-content: flex-end; margin-bottom: 16px; }
        .btn { background: #004898; color: #FFF; border: none; padding: 10px 18px; border-radius: 8px; font-weight: 700; cursor: pointer; }
        .break { page-break-before: always; }
        ${GRID_CSS}
        @media print { .print-bar { display: none; } body { padding: 0; } }
      </style>
    </head>
    <body>
      <div class="print-bar"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div>
      <div class="report-header">
        <div>
          <img class="logo-img" src="${TASKTEL_LOGO_DATA_URI}" alt="TaskTel" />
          <div class="title">Attendance · ${esc(rangeLabel(start, end))}</div>
        </div>
        <div class="meta">${people.length} employee${people.length === 1 ? '' : 's'} · ${days.length} day${days.length === 1 ? '' : 's'}<br>Exported ${esc(new Date().toLocaleString('en-GB'))}</div>
      </div>
      ${legendHtml()}
      ${people.length ? sections : '<p style="font-size:12px;color:#64748B;">No attendance for this range and filter.</p>'}
      <script>window.onload = function () { setTimeout(function () { window.print(); }, 400); };</script>
    </body>
    </html>`;
  printWindow.document.write(html);
  printWindow.document.close();
}

function exportDoc(people, days, start, end, filename) {
  const sections = chunkByMonth(days).map((c, i, all) => `
      ${i > 0 ? '<br style="page-break-before:always" clear="all">' : ''}
      ${all.length > 1 ? `<p class="month">${esc(c.month)}</p>` : ''}
      ${tableHtml(people, c.days)}`).join('');
  const html = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
    <head><meta charset="UTF-8"><title>Attendance</title>
      <style>
        @page Section1 { size: 841.9pt 595.3pt; mso-page-orientation: landscape; margin: 28pt; }
        div.Section1 { page: Section1; }
        body { font-family: Calibri, Arial, sans-serif; }
        h2 { margin: 0 0 2px; font-size: 16pt; }
        .sub { color: #64748B; font-size: 9pt; margin: 0 0 8pt; }
        ${GRID_CSS}
      </style>
    </head>
    <body><div class="Section1">
      <h2>Attendance · ${esc(rangeLabel(start, end))}</h2>
      <p class="sub">${people.length} employee${people.length === 1 ? '' : 's'} · Exported ${esc(new Date().toLocaleString('en-GB'))}</p>
      <p class="sub">${LEGEND.map((l) => `${esc(l.code)} = ${esc(l.label)}`).join(' &nbsp;·&nbsp; ')}</p>
      <p class="sub">${esc(FORMULA_LINE)}</p>
      ${sections}
    </div></body>
    </html>`;
  downloadBlob(new Blob([html], { type: 'application/msword;charset=utf-8;' }), `${filename}.doc`);
}

// Same HTML-table .xls the detailed export produces; Excel keeps the inline
// cell colors. One wide sheet for the whole range.
function exportExcel(people, days, start, end, filename) {
  const span = days.length + 5;
  const th = (v, extra = '') => `<th style="background:#F1F5F9;color:#334155;border:1px solid #CBD5E1;font-weight:bold;text-align:center;${extra}">${v}</th>`;
  const sub = (v) => `<td style="background:#F8FAFC;color:#64748B;border:1px solid #CBD5E1;text-align:center;font-size:8pt;">${esc(v)}</td>`;
  const head = `<tr>${th('Employee', 'text-align:left;width:180px;')}${days.map((d) => th(`${String(d.day).padStart(2, '0')} ${d.weekday}`, d.isSunday ? 'background:#E2E8F0;' : '')).join('')}${th('Present')}${th('Holiday')}${th('Absent')}${th('Total Days')}</tr>
    <tr>${sub('')}${days.map(() => sub('')).join('')}${sub(FORMULA.present)}${sub(FORMULA.holiday)}${sub(FORMULA.absent)}${sub('P + H + A + EL')}</tr>`;
  const tot = (v, color) => `<td style="border:1px solid #CBD5E1;text-align:center;font-weight:bold;color:${color};">${esc(v)}</td>`;
  const body = people.map((p) => `<tr>
      <td style="border:1px solid #CBD5E1;font-weight:bold;">${esc(p.name)}</td>
      ${days.map((d) => { const code = p.cells[d.key]; return `<td style="border:1px solid #CBD5E1;text-align:center;font-weight:bold;${cellStyle(code)}">${code || NO_DATA}</td>`; }).join('')}
      ${tot(num(p.present), '#166534')}${tot(num(p.holiday), '#1D4ED8')}${tot(absentText(p), '#B91C1C')}${tot(num(p.total), '#0F172A')}
    </tr>`).join('');
  const html = `
    <html xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head><meta charset="UTF-8"></head>
    <body><table>
      <tr><td colspan="${span}" style="font-size:14pt;font-weight:bold;">Attendance · ${esc(rangeLabel(start, end))}</td></tr>
      <tr><td colspan="${span}" style="color:#64748B;">${LEGEND.map((l) => `${esc(l.code)} = ${esc(l.label)}`).join('   ·   ')}</td></tr>
      <tr><td colspan="${span}" style="color:#64748B;">${esc(FORMULA_LINE)}</td></tr>
      <tr><td colspan="${span}"></td></tr>
      ${head}${body}
    </table></body>
    </html>`;
  downloadBlob(new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' }), `${filename}.xls`);
}

// CSV has no colors — just the codes, same grid, machine-friendly. The
// numbers stay numeric, so the EL used gets its own last column.
function exportCsv(people, days, filename) {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [
    ['Employee', ...days.map((d) => `${d.key} ${d.weekday}`), 'Present', 'Holiday', 'Absent', 'Total Days', 'EL used (paid)'].map(q).join(','),
    ...people.map((p) => [p.name, ...days.map((d) => p.cells[d.key] || ''), p.present, p.holiday, p.absent, p.total, p.el].map(q).join(','))
  ];
  downloadBlob(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' }), `${filename}.csv`);
}

// `start`/`end` are the selected range's date keys (inclusive) — every day
// in between gets a column, even one nobody has a row for. `rows` should
// start on the 1st of start's month (exportStartFor) so Earned Leave is right.
export const exportStartFor = (start) => `${start.slice(0, 8)}01`;
export function exportAttendanceCalendar(rows, { start, end }, format) {
  const days = daysBetween(start, end);
  const people = buildMatrix(rows, days);
  const filename = `attendance_${start}_to_${end}`;
  switch (format) {
    case 'pdf': return exportPdf(people, days, start, end);
    case 'excel': return exportExcel(people, days, start, end, filename);
    case 'doc': return exportDoc(people, days, start, end, filename);
    case 'csv':
    default: return exportCsv(people, days, filename);
  }
}
