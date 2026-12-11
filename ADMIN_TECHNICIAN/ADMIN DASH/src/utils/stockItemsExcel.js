// Stock items ⇄ Excel. Columns: Brand, Category, Model No, Item Name,
// Serial Tracked, Low-stock At, Opening Qty, Unit Cost, Serial Nos.
// Headers are matched by name (any order, case/spacing ignored), and Brand /
// Category may be left out when importing into a brand or category. ExcelJS
// is loaded only when used.
export const STOCK_ITEM_COLUMNS = [
  { key: 'brand', header: 'Brand', width: 18, aliases: ['brand', 'make', 'oem', 'group'] },
  { key: 'category', header: 'Category', width: 20, aliases: ['category', 'categoryname', 'type'] },
  { key: 'model_no', header: 'Model No', width: 20, aliases: ['modelno', 'modelnumber', 'model', 'partno', 'partnumber', 'sku'] },
  { key: 'name', header: 'Item Name', width: 40, aliases: ['itemname', 'item', 'name', 'description', 'product'] },
  { key: 'serialised', header: 'Serial Tracked', width: 14, aliases: ['serialtracked', 'serialised', 'serialized', 'serialtracking', 'trackserials'] },
  { key: 'min_qty', header: 'Low-stock At', width: 13, aliases: ['lowstockat', 'lowstock', 'minqty', 'minimumqty', 'reorderlevel', 'alertat'] },
  { key: 'qty', header: 'Opening Qty', width: 12, aliases: ['openingqty', 'openingstock', 'qty', 'quantity', 'stock', 'instock'] },
  { key: 'unit_cost', header: 'Unit Cost', width: 12, aliases: ['unitcost', 'cost', 'price', 'rate', 'purchaseprice', 'costprice'] },
  { key: 'serials', header: 'Serial Nos', width: 36, aliases: ['serialnos', 'serialnumbers', 'serialno', 'serialnumber', 'serials', 'sn'] }
];

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const aliasesOf = (key) => STOCK_ITEM_COLUMNS.find((c) => c.key === key).aliases;

function cellValue(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    if ('result' in value) return value.result ?? '';
    if (Array.isArray(value.richText)) return value.richText.map((t) => t.text).join('');
    if ('text' in value) return value.text;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
  }
  return value;
}

function download(buffer, filename) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

async function itemsSheet() {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Items', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = STOCK_ITEM_COLUMNS.map(({ header, key, width }) => ({ header, key, width }));
  const head = sheet.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF004898' } };
  head.alignment = { vertical: 'middle' };
  head.height = 22;
  sheet.getColumn('unit_cost').numFmt = '#,##0.00';
  sheet.getColumn('model_no').numFmt = '@';
  sheet.getColumn('serials').numFmt = '@';
  return { workbook, sheet };
}

// Returns [{ row, brand, category, model_no, name, serialised, min_qty, qty, unit_cost, serials }].
export async function parseStockItemsWorkbook(file) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('No sheet found in this file');

  // The header is the first row naming a Model No column (a title row may sit above it).
  let headerRowNo = 0;
  const colFor = {};
  for (let r = 1; r <= Math.min(sheet.rowCount, 10) && !headerRowNo; r += 1) {
    const names = {};
    sheet.getRow(r).eachCell((cell, col) => { names[norm(cellValue(cell.value))] ??= col; });
    if (aliasesOf('model_no').some((a) => names[a])) {
      headerRowNo = r;
      for (const column of STOCK_ITEM_COLUMNS) {
        const hit = column.aliases.find((a) => names[a]);
        if (hit) colFor[column.key] = names[hit];
      }
    }
  }
  if (!headerRowNo) throw new Error('Could not find the header row. Use the template: Brand, Category, Model No, Item Name, Serial Tracked, Low-stock At, Opening Qty, Unit Cost, Serial Nos.');
  if (!colFor.name) throw new Error('The "Item Name" column is missing.');

  const rows = [];
  for (let r = headerRowNo + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const record = { row: r };
    for (const column of STOCK_ITEM_COLUMNS) {
      const v = colFor[column.key] ? cellValue(row.getCell(colFor[column.key]).value) : '';
      record[column.key] = typeof v === 'string' ? v.trim() : v;
    }
    if (STOCK_ITEM_COLUMNS.every((c) => record[c.key] === '' || record[c.key] == null)) continue;
    rows.push(record);
  }
  if (!rows.length) throw new Error('No item rows found under the header.');
  return { rows, hasBrand: Boolean(colFor.brand), hasCategory: Boolean(colFor.category) };
}

export async function downloadStockItemsTemplate() {
  const { workbook, sheet } = await itemsSheet();
  sheet.addRow({ brand: 'Kramer', category: 'Cables', model_no: 'C-HM/HM-10', name: 'HDMI cable 3 m', serialised: 'No', min_qty: 5, qty: 40, unit_cost: 850 });
  sheet.addRow({ brand: 'LG', category: 'Display', model_no: '55UH5N', name: '55-inch UHD signage display', serialised: 'Yes', min_qty: 1, qty: 2, unit_cost: 52000, serials: 'SN1001, SN1002' });
  sheet.addRow({ brand: 'Generic', category: 'Accessories', model_no: 'WM-55', name: 'Wall mount for 55-inch display', serialised: 'No', min_qty: 2 });

  const help = workbook.addWorksheet('How to fill');
  help.getColumn(1).width = 110;
  [
    'One row per item. Required: Brand, Category, Model No, Item Name.',
    'Importing from inside a brand or category? Brand / Category can be left blank (or the columns removed); those rows go there.',
    'Serial Tracked: Yes or No. Left blank, an item becomes serial-tracked when Serial Nos are listed.',
    'Low-stock At: the store shows "Low stock" at this quantity or fewer. Blank = 0 (keeps the current value for an existing item).',
    'Opening Qty: the stock you hold today. Leave blank to only add / update the item. Unit Cost is optional.',
    'Serial Nos: for serial-tracked items, one per unit, separated by commas or new lines. The count must match Opening Qty.',
    'Opening Qty is only taken for items with no stock history yet, so uploading the same sheet twice never adds stock twice.',
    'A row updates the item with the same Brand + Model No; anything else is added as new.'
  ].forEach((line) => help.addRow([line]));
  help.getRow(1).font = { bold: true };

  download(await workbook.xlsx.writeBuffer(), 'stock-items-template.xlsx');
}

// The current items in the import layout: edit and upload back.
export async function exportStockItemsWorkbook(items, label) {
  const { workbook, sheet } = await itemsSheet();
  for (const item of items) {
    sheet.addRow({
      brand: item.brand_name, category: item.category_name, model_no: item.model_no, name: item.name,
      serialised: item.serialised ? 'Yes' : 'No', min_qty: item.min_qty
    });
  }
  const safe = String(label || 'all').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  download(await workbook.xlsx.writeBuffer(), `stock-items-${safe}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
