// Stock Register exports: CSV lists, the Delivery Challan PDF printed for an
// Outward (the paper keeps its legal name; browser print,
// like the quotation PDF) and the period report workbook.
const COMPANY = 'Tasktel Technologees Pvt. Ltd.';
const ADDRESS_LINES = [
  '\'Tasktel House\', 169, 9th Cross, 5th Main, Indiranagar 1st Stage,',
  'Bengaluru – 560 038, Karnataka, India',
  'Tel: 41126243 / 41267725 | www.taskteltechnologees.com',
  'GST: 29AACCT8707G1Z3 | CIN: U72200KA2008PTC045083'
];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}` : '';
};
const safeName = (s) => String(s || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// rows: array of arrays (first row = headers). Excel opens UTF-8 with the BOM.
// Text starting with = + - @ would run as a formula in Excel, so it gets a
// leading apostrophe (shown as plain text). Numbers are left as numbers.
export function downloadCsv(rows, filename) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = rows.map((r) => r.map(cell).join(',')).join('\r\n');
  saveBlob(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }), filename);
}

// Delivery Challan: opens a print window; "Save as PDF" names it from <title>.
export function printDeliveryChallan(doc) {
  const win = window.open('', '_blank');
  if (!win) {
    alert('Please allow popups to view & download the Delivery Challan.');
    return;
  }
  const logo = `${window.location.origin}${import.meta.env.BASE_URL}tasktel-logo.png`;
  const address = [doc.address?.address, doc.address?.city].filter(Boolean).join(', ');
  const title = doc.returnable ? 'Returnable Delivery Challan' : 'Delivery Challan';
  const rows = doc.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td><b>${esc(l.brand_name)} ${esc(l.model_no)}</b><div class="sub">${esc(l.name)}</div>
        ${l.serials?.length ? `<div class="sn">S/N: ${l.serials.map(esc).join(', ')}</div>` : ''}</td>
      <td class="c">Nos</td>
      <td class="r">${l.qty}</td>
    </tr>`).join('');
  const total = doc.lines.reduce((s, l) => s + Number(l.qty || 0), 0);
  win.document.write(`<!doctype html><html><head><meta charset="utf-8">
  <title>Tasktel_${esc(doc.doc_no.replace(/\//g, '-'))}_${esc(safeName(doc.customer_name))}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; color: #0F172A; margin: 0; font-size: 11px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #004898; padding-bottom: 10px; }
    .head img { height: 38px; }
    .company { font-weight: 800; font-size: 12px; margin-top: 4px; }
    .addr { color: #64748B; font-size: 9.5px; line-height: 1.45; }
    .doc { text-align: right; }
    .doc h1 { margin: 0; font-size: 16px; letter-spacing: .08em; text-transform: uppercase; color: #004898; }
    .doc .no { font-family: ui-monospace, Menlo, monospace; font-size: 14px; font-weight: 700; margin-top: 4px; }
    .doc .badge { display: inline-block; margin-top: 4px; font-size: 9px; font-weight: 800; color: #B54708; background: #FFFAEB; border: 1px solid #FEDF89; padding: 2px 8px; border-radius: 999px; }
    .grid { display: grid; grid-template-columns: 1.4fr 1fr; gap: 14px; margin: 14px 0; }
    .box { border: 1px solid #E2E8F0; border-radius: 6px; padding: 9px 11px; }
    .label { font-size: 9px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; color: #64748B; margin-bottom: 4px; }
    .kv { display: grid; grid-template-columns: 90px 1fr; row-gap: 3px; }
    .kv span:nth-child(odd) { color: #64748B; }
    table { width: 100%; border-collapse: collapse; }
    th { background: #1E293B; color: #fff; font-size: 9px; text-transform: uppercase; letter-spacing: .05em; padding: 7px 8px; text-align: left; }
    td { border-bottom: 1px solid #E2E8F0; padding: 7px 8px; vertical-align: top; }
    tr { page-break-inside: avoid; }
    .c { text-align: center; } .r { text-align: right; font-variant-numeric: tabular-nums; }
    .sub { color: #64748B; font-size: 10px; margin-top: 1px; }
    .sn { font-family: ui-monospace, Menlo, monospace; font-size: 9.5px; color: #475569; margin-top: 2px; }
    .tot td { font-weight: 800; background: #F1F5F9; }
    .note { margin-top: 10px; color: #475569; }
    .sign { display: flex; justify-content: space-between; margin-top: 48px; gap: 24px; }
    .sign div { flex: 1; border-top: 1px solid #94A3B8; padding-top: 6px; text-align: center; color: #475569; font-size: 10px; }
  </style></head><body>
  <div class="head">
    <div><img src="${esc(logo)}" alt="TaskTel"><div class="company">${esc(COMPANY)}</div>
      <div class="addr">${ADDRESS_LINES.map(esc).join('<br>')}</div></div>
    <div class="doc"><h1>${title}</h1><div class="no">${esc(doc.doc_no)}</div><div>${esc(day(doc.doc_date))}</div>
      ${doc.returnable ? `<div class="badge">RETURNABLE${doc.return_by ? ` · BY ${esc(day(doc.return_by))}` : ''}</div>` : ''}</div>
  </div>
  <div class="grid">
    <div class="box"><div class="label">Deliver to</div>
      <div style="font-weight:800;font-size:12px">${esc(doc.customer_name)}</div>
      ${doc.site ? `<div>${esc(doc.site)}</div>` : ''}
      ${address ? `<div class="addr">${esc(address)}</div>` : ''}
      ${doc.address?.contact_person || doc.address?.phone ? `<div class="addr">${esc([doc.address.contact_person, doc.address.phone].filter(Boolean).join(' · '))}</div>` : ''}
      ${doc.address?.gstin ? `<div class="addr">GSTIN: ${esc(doc.address.gstin)}</div>` : ''}
    </div>
    <div class="box"><div class="label">Reference</div><div class="kv">
      <span>Client PO</span><span>${esc(doc.po_reference || '—')}</span>
      <span>Prepared by</span><span>${esc(doc.created_by_name || '—')}</span>
    </div></div>
  </div>
  <table>
    <thead><tr><th class="c" style="width:28px">Sl</th><th>Description of goods</th><th class="c" style="width:50px">Unit</th><th class="r" style="width:60px">Qty</th></tr></thead>
    <tbody>${rows}<tr class="tot"><td></td><td class="r">Total</td><td></td><td class="r">${total}</td></tr></tbody>
  </table>
  ${doc.notes ? `<div class="note"><b>Notes:</b> ${esc(doc.notes)}</div>` : ''}
  <div class="note">Goods sent ${doc.returnable ? 'on returnable basis for demonstration and to be returned in the same condition.' : 'as per the order above.'} Received in good condition.</div>
  <div class="sign"><div>Receiver's signature &amp; seal</div><div>For ${esc(COMPANY)}</div></div>
  <script>window.onload = () => setTimeout(() => window.print(), 250);</script>
  </body></html>`);
  win.document.close();
}

// Period report: Brand Summary + Item Register sheets.
export async function exportStockReportXlsx(report, { withValue }) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const head = (sheet, cols) => {
    sheet.columns = cols.map(([header, width]) => ({ header, width }));
    const row = sheet.getRow(1);
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    row.height = 22;
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const NUMS = [['Opening', 'opening'], ['Inward', 'goods_in'], ['Sold (Outward)', 'sold'], ['Used at site', 'used'],
    ['Issued / demo out', 'issued'], ['Returned', 'returned'], ['Faulty', 'faulty'], ['Repaired', 'repaired'],
    ['Corrections', 'adjusted'], ['Closing', 'closing'], ...(withValue ? [['Closing value (₹)', 'value']] : [])];

  const brands = workbook.addWorksheet('Brand Summary');
  head(brands, [['Brand', 24], ['Items', 8], ...NUMS.map(([h]) => [h, 13])]);
  report.brands.forEach((b) => brands.addRow([b.brand_name, b.items, ...NUMS.map(([, k]) => b[k])]));

  const items = workbook.addWorksheet('Item Register');
  head(items, [['Brand', 18], ['Category', 18], ['Model No', 18], ['Item', 32], ...NUMS.map(([h]) => [h, 13])]);
  report.items.forEach((it) => items.addRow([it.brand_name, it.category_name, it.model_no, it.name, ...NUMS.map(([, k]) => it[k])]));

  [brands, items].forEach((sheet) => {
    sheet.eachRow((row, i) => { if (i > 1) row.font = { name: 'Calibri', size: 11 }; });
    if (withValue) sheet.getColumn(sheet.columnCount).numFmt = '#,##,##0.00';
  });
  const buffer = await workbook.xlsx.writeBuffer();
  saveBlob(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `Tasktel_Stock_Report_${report.from}_to_${report.to}.xlsx`);
}
