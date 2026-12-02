import { TASKTEL_LOGO_DATA_URI } from './reportLogo';
import { STATUS_LABEL, stageTimer, reportLeadFields } from '../components/sales/leadPipeline';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 'YYYY-MM-DD' → '03 Oct 2026' without any timezone shift.
export function formatReportDate(dateKey) {
  const [y, m, d] = String(dateKey || '').split('-').map(Number);
  return y && m && d ? `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}` : '—';
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const stamp = (value) => new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// One report's entries table — shared by the single report and the bulk
// export so both read the same. Lead status and stage timer are frozen as
// of the report's last save.
function itemsTableHtml(report) {
  const rows = (report.items || []).map((item, i) => {
    let status = '—';
    let timer = '';
    if (item.is_potential) {
      status = '<span class="tag potential">Potential lead</span>';
    } else if (item.lead) {
      status = `<span class="tag">${esc(STATUS_LABEL[item.lead.status] || item.lead.status)}</span>`;
      const t = stageTimer(item.lead, Date.parse(item.lead.as_of));
      if (t) {
        const cells = t.overdue ? 0 : Math.max(1, Math.ceil(t.fraction * 4));
        const battery = [0, 1, 2, 3].map((c) => `<i class="${c < cells ? t.level : ''}"></i>`).join('');
        timer = `<span class="battery ${t.level}">${battery}</span> <span class="${t.level}-text">${esc(t.label)}</span>`;
      } else {
        timer = '<span class="muted">Final</span>';
      }
    } else {
      status = '<span class="muted">Lead removed</span>';
    }
    return `<tr>
      <td class="num">${i + 1}</td>
      <td><strong>${esc(item.company)}</strong>${item.lead?.in_funnel ? ' <span class="tag funnel">Funnel</span>' : ''}${reportLeadFields(item.lead)
        .map(([label, value]) => `<div class="detail"><span class="muted">${esc(label)}:</span> ${esc(value)}</div>`).join('')}</td>
      <td>${status}</td>
      <td>${timer}</td>
      <td class="comment">${esc(item.comment)}</td>
    </tr>`;
  }).join('');
  return `<table class="items">
        <thead><tr><th>#</th><th>Company</th><th>Status</th><th>Stage Timer</th><th>Comment</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No entries</td></tr>'}</tbody>
      </table>`;
}

const REPORT_CSS = `
        body { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; color: #0F172A; margin: 0; padding: 40px; background: #FFF; }
        .report-header { border-bottom: 3px solid #004898; padding-bottom: 16px; margin-bottom: 24px; }
        .logo-img { height: 34px; width: auto; display: block; margin-bottom: 6px; }
        .logo-sub { font-size: 12px; color: #64748B; }
        .meta { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 13px; }
        .meta th, .meta td { text-align: left; padding: 8px 10px; border: 1px solid #E2E8F0; }
        .meta th { background: #F8FAFC; color: #475569; width: 160px; }
        .section-title { font-size: 13px; font-weight: 800; color: #004898; text-transform: uppercase; letter-spacing: .04em; margin: 22px 0 8px; }
        .items { width: 100%; border-collapse: collapse; font-size: 12px; }
        .items th { background: #F8FAFC; color: #475569; text-align: left; padding: 8px; border: 1px solid #E2E8F0; font-size: 11px; text-transform: uppercase; }
        .items td { padding: 8px; border: 1px solid #E2E8F0; vertical-align: top; }
        .num { width: 24px; color: #64748B; }
        .comment { white-space: pre-wrap; line-height: 1.5; }
        .tag { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #EFF5FC; color: #004898; font-weight: 700; font-size: 11px; }
        .tag.potential { background: #F4F3FF; color: #5925DC; }
        .tag.funnel { background: #FFFAEB; color: #B54708; }
        .detail { font-size: 11px; margin-top: 2px; }
        .muted { color: #94A3B8; }
        .battery { display: inline-flex; gap: 2px; padding: 2px; border: 2px solid #CBD5E1; border-radius: 4px; vertical-align: middle; }
        .battery i { display: block; width: 5px; height: 9px; border-radius: 1px; background: #F1F5F9; }
        .battery i.ok { background: #12B76A; } .battery.ok { border-color: #6CE9A6; }
        .battery i.soon { background: #F79009; } .battery.soon { border-color: #FEC84B; }
        .battery.overdue { border-color: #F04438; background: #FEF3F2; }
        .ok-text { color: #027A48; font-weight: 700; } .soon-text { color: #B54708; font-weight: 700; }
        .overdue-text { color: #B42318; font-weight: 700; }
        .print-bar { display: flex; justify-content: flex-end; margin-bottom: 16px; }
        .btn { background: #004898; color: #FFF; border: none; padding: 10px 18px; border-radius: 8px; font-weight: 700; cursor: pointer; }
        * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        @media print { .print-bar { display: none; } body { padding: 0; } }`;

const openPrintWindow = () => {
  const printWindow = window.open('', '_blank');
  if (!printWindow) alert('Please allow popups to view & download the PDF report.');
  return printWindow;
};

// Sales Daily Report as a printable page (same print-window approach as
// pdfReportGenerator.js). Lead status and stage timer are frozen as of
// the report's last save.
export function generateSalesDailyReportPDF(report, salesName) {
  const printWindow = openPrintWindow();
  if (!printWindow) return;

  const name = esc(salesName || report.sales_name || '—');
  const date = formatReportDate(report.report_date);
  const generated = stamp(Date.now());

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Sales Daily Report - ${name} - ${date}</title>
      <style>${REPORT_CSS}
      </style>
    </head>
    <body>
      <div class="print-bar"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div>
      <div class="report-header">
        <img class="logo-img" src="${TASKTEL_LOGO_DATA_URI}" alt="TaskTel" />
        <div class="logo-sub">Sales Daily Report</div>
      </div>
      <table class="meta">
        <tr><th>Salesperson</th><td>${name}</td></tr>
        <tr><th>Report Date</th><td>${date}</td></tr>
        <tr><th>Entries</th><td>${(report.items || []).length}</td></tr>
      </table>
      <div class="section-title">Today's Work</div>
      ${itemsTableHtml(report)}
      <div style="margin-top: 36px; text-align: center; font-size: 11px; color: #94A3B8; border-top: 1px solid #E2E8F0; padding-top: 14px;">
        TaskTel Sales · Status and timers as submitted (${esc(stamp(report.updated_at))}) · Generated ${esc(generated)}
      </div>
      <script>
        window.onload = function () { setTimeout(function () { window.print(); }, 500); };
      </script>
    </body>
    </html>
  `;

  printWindow.document.write(html);
  printWindow.document.close();
}

// Every report the Daily Reports filters show, in one printable file:
// grouped by date (as listed, newest first), one block per salesperson, each
// block the same table as the single report. `filters` only labels the
// header: { salespersonName, from, to }.
export function generateSalesDailyReportsBundlePDF(reports, { salespersonName = '', from = '', to = '' } = {}) {
  const printWindow = openPrintWindow();
  if (!printWindow) return;

  const people = new Set(reports.map((r) => r.sales_name || r.sales_id));
  const lines = reports.reduce((n, r) => n + (r.items || []).length, 0);
  const dates = reports.map((r) => r.report_date).sort();
  const first = from || dates[0];
  const last = to || dates[dates.length - 1];
  const span = first === last ? formatReportDate(first) : `${formatReportDate(first)} – ${formatReportDate(last)}`;
  const who = salespersonName || (people.size === 1 ? [...people][0] : `All salespeople (${people.size})`);

  const byDate = [];
  for (const r of reports) {
    if (!byDate.length || byDate[byDate.length - 1].date !== r.report_date) byDate.push({ date: r.report_date, reports: [] });
    byDate[byDate.length - 1].reports.push(r);
  }
  const sections = byDate.map((group) => `
      <section class="day">
        <div class="day-title">${esc(formatReportDate(group.date))} <span>${group.reports.length} report${group.reports.length === 1 ? '' : 's'}</span></div>
        ${group.reports.map((r) => `
        <div class="block">
          <div class="block-title"><strong>${esc(r.sales_name || '—')}</strong> <span class="muted">· ${(r.items || []).length} entr${(r.items || []).length === 1 ? 'y' : 'ies'} · submitted ${esc(stamp(r.updated_at))}</span></div>
          ${itemsTableHtml(r)}
        </div>`).join('')}
      </section>`).join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Sales Daily Reports - ${esc(who)} - ${esc(span)}</title>
      <style>${REPORT_CSS}
        .day { margin-top: 26px; }
        .day-title { font-size: 15px; font-weight: 800; color: #004898; border-bottom: 2px solid #D7E6F7; padding-bottom: 6px; margin-bottom: 12px; }
        .day-title span { font-size: 11px; font-weight: 700; color: #64748B; margin-left: 6px; }
        .block { margin-bottom: 18px; }
        .block-title { font-size: 13px; margin-bottom: 6px; }
        .items tr { page-break-inside: avoid; }
      </style>
    </head>
    <body>
      <div class="print-bar"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div>
      <div class="report-header">
        <img class="logo-img" src="${TASKTEL_LOGO_DATA_URI}" alt="TaskTel" />
        <div class="logo-sub">Sales Daily Reports</div>
      </div>
      <table class="meta">
        <tr><th>Salesperson</th><td>${esc(who)}</td></tr>
        <tr><th>Dates</th><td>${esc(span)}</td></tr>
        <tr><th>Reports</th><td>${reports.length} report${reports.length === 1 ? '' : 's'} · ${lines} entr${lines === 1 ? 'y' : 'ies'}</td></tr>
      </table>
      ${sections || '<p class="muted">No reports.</p>'}
      <div style="margin-top: 36px; text-align: center; font-size: 11px; color: #94A3B8; border-top: 1px solid #E2E8F0; padding-top: 14px;">
        TaskTel Sales · Status and timers as submitted · Generated ${esc(stamp(Date.now()))}
      </div>
      <script>
        window.onload = function () { setTimeout(function () { window.print(); }, 500); };
      </script>
    </body>
    </html>
  `;

  printWindow.document.write(html);
  printWindow.document.close();
}
