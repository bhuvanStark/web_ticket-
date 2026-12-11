// Excel import of stock items, with opening stock. Opened from a brand or
// category, rows that leave Brand / Category blank go there. The server
// previews every row (new / update / unchanged, opening qty taken or
// skipped) before anything is saved; opening quantities post as one Goods In.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { Modal, similarNames, exactMatch } from '../quotes/catalogShared';
import { fetchStockItems, fetchStockVendors, importStockItems } from '../../services/stockApiService';
import { parseStockItemsWorkbook, downloadStockItemsTemplate, exportStockItemsWorkbook } from '../../utils/stockItemsExcel';
import { TONES, formatINR, formatQty, istToday } from './stockShared';

const input = 'w-full px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10';
const Pill = ({ tone, children }) => <span className={`inline-flex items-center whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-full border ${TONES[tone]}`}>{children}</span>;
const ACTION = { new: ['New', 'green'], update: ['Update', 'blue'], unchanged: ['No change', 'gray'] };
const PREVIEW_LIMIT = 300;

// New names, each with the existing names it looks like ("Krammer" → Kramer).
const lookAlikes = (names, existing) => names.map((name) => ({
  name, like: similarNames(name, existing).filter((e) => !exactMatch(name, [e])).map((e) => e.name)
}));

export const StockImportModal = ({ brands, categories, defaultBrand, defaultCategory, onClose, onDone, onOpenDocument, showToast }) => {
  const [step, setStep] = useState('upload');
  const [rows, setRows] = useState([]);
  const [preview, setPreview] = useState(null);
  const [settings, setSettings] = useState({ doc_date: istToday(), vendor_id: '', vendor_invoice_no: 'OPENING' });
  const [vendors, setVendors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [serverErrors, setServerErrors] = useState([]);
  const [result, setResult] = useState(null);
  const fileRef = useRef(null);
  const scope = [defaultBrand?.name, defaultCategory?.name].filter(Boolean).join(' · ');

  const runPreview = async (list) => {
    setBusy(true);
    try {
      setPreview(await importStockItems(list, { dry_run: true }));
      setRows(list);
      setServerErrors([]);
      setStep('preview');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const parsed = await parseStockItemsWorkbook(file);
      const missing = [!parsed.hasBrand && !defaultBrand && 'Brand', !parsed.hasCategory && !defaultCategory && 'Category'].filter(Boolean);
      if (missing.length) {
        throw new Error(`This sheet has no ${missing.join(' or ')} column. Choose the ${missing.join(' and ').toLowerCase()} in the list first, then import, or add the column${missing.length > 1 ? 's' : ''} to the sheet.`);
      }
      const blank = (v) => !String(v ?? '').trim();
      await runPreview(parsed.rows.map((r) => ({
        ...r,
        brand: defaultBrand && blank(r.brand) ? defaultBrand.name : r.brand,
        category: defaultCategory && blank(r.category) ? defaultCategory.name : r.category
      })));
    } catch (err) {
      showToast(err.message || 'Could not read this file', 'error');
      setBusy(false);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const hasOpening = Boolean(preview?.summary.opening_items);
  useEffect(() => {
    if (hasOpening && !vendors.length) fetchStockVendors().then(setVendors).catch(() => {});
  }, [hasOpening, vendors.length]);

  const sorted = useMemo(() => {
    const list = preview?.rows || [];
    const rank = (r) => (r.errors.length ? 0 : r.warnings.length ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b) || a.row - b.row);
  }, [preview]);
  const errorRows = new Set((preview?.rows || []).filter((r) => r.errors.length).map((r) => r.row));
  const newBrands = useMemo(() => lookAlikes(preview?.new_brands || [], brands), [preview, brands]);
  const newCats = useMemo(() => lookAlikes(preview?.new_categories || [], categories), [preview, categories]);

  const downloadCurrent = async () => {
    setBusy(true);
    try {
      const all = [];
      for (let page = 1; page <= 50; page += 1) {
        const data = await fetchStockItems({ brand_id: defaultBrand?.id, category_id: defaultCategory?.id, limit: 200, page });
        all.push(...data.rows);
        if (all.length >= data.total || !data.rows.length) break;
      }
      if (!all.length) return showToast('No items here yet. Download the template instead.', 'info');
      await exportStockItemsWorkbook(all, scope || 'all');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const outcome = await importStockItems(rows, { ...settings, vendor_id: settings.vendor_id || undefined });
      setResult(outcome);
      setStep('done');
      onDone();
    } catch (err) {
      setServerErrors(err.details || []);
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const s = preview?.summary;
  return (
    <Modal title="Import Items from Excel" icon={FileSpreadsheet} onClose={onClose} wide busy={busy}>
      <div className="p-6 overflow-y-auto space-y-4">
        {step === 'upload' && (
          <>
            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files?.[0]); }}
              className="flex flex-col items-center justify-center gap-3 border-2 border-dashed border-[#B3D1F2] bg-[#F5F9FE] rounded-2xl py-12 cursor-pointer hover:bg-[#EFF5FC] transition-colors"
            >
              {busy ? <Loader2 className="w-10 h-10 text-[#004898] animate-spin" /> : <Upload className="w-10 h-10 text-[#004898]" />}
              <div className="text-center px-4">
                <p className="font-bold text-[#172033]">Drop your .xlsx here or click to browse</p>
                <p className="text-xs text-[#667085] mt-1">Columns: Brand, Category, Model No, Item Name, Serial Tracked, Low-stock At, Opening Qty, Unit Cost, Serial Nos</p>
              </div>
              <input ref={fileRef} type="file" accept=".xlsx" className="hidden" disabled={busy} onChange={(e) => handleFile(e.target.files?.[0])} />
            </label>
            {scope && (
              <p className="rounded-xl border border-[#B3D1F2] bg-[#F5F9FE] p-3 text-xs text-[#004898]">
                Rows that leave {[defaultBrand && 'Brand', defaultCategory && 'Category'].filter(Boolean).join(' or ')} blank go into <b>{scope}</b>.
                {defaultCategory && ' A sheet with just Model No, Item Name and Opening Qty is enough.'}
              </p>
            )}
            <div className="rounded-xl bg-[#F8FAFC] border border-[#E4E7EC] p-4 text-xs text-[#475467] space-y-1.5">
              <p className="font-bold text-[#172033]">How the import works</p>
              <p>• A row updates the item with the same <b>Brand + Model No</b>; anything else is added as new. Missing brands and categories are created (the preview lists them for a spelling check).</p>
              <p>• <b>Opening Qty</b> loads the stock you hold today, posted together as one Goods In. <b>Unit Cost</b> is optional. Leave the qty blank to only add or update items.</p>
              <p>• Opening Qty is only taken for items with <b>no stock history yet</b>, so uploading the same sheet again never adds stock twice. Later purchases go through Goods In.</p>
              <p>• Serial-tracked items list one serial per unit in <b>Serial Nos</b> (comma or new line), matching the qty.</p>
              <p>• Nothing is saved until you confirm the preview, and if any row has an error, nothing is saved at all.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={downloadStockItemsTemplate} disabled={busy} className="btn btn-secondary text-xs"><Download className="w-4 h-4" />Download template</button>
              <button onClick={downloadCurrent} disabled={busy} className="btn btn-secondary text-xs"><Download className="w-4 h-4" />Current items{scope ? ` (${scope})` : ''}</button>
            </div>
          </>
        )}

        {step === 'preview' && s && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {[
                ['Rows', s.rows, 'text-[#172033]'],
                ['New items', s.new_items, s.new_items ? 'text-[#027A48]' : 'text-[#98A2B3]'],
                ['Updated', s.updated, s.updated ? 'text-[#004898]' : 'text-[#98A2B3]'],
                ['Opening units', s.opening_units, s.opening_units ? 'text-[#027A48]' : 'text-[#98A2B3]'],
                ['With errors', s.with_errors, s.with_errors ? 'text-[#B42318]' : 'text-[#98A2B3]']
              ].map(([label, value, tone]) => (
                <div key={label} className="rounded-xl border border-[#E4E7EC] p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#667085]">{label}</p>
                  <p className={`text-2xl font-extrabold tabular-nums ${tone}`}>{formatQty(value)}</p>
                </div>
              ))}
            </div>
            {(s.unchanged > 0 || s.qty_skipped > 0) && (
              <p className="text-xs text-[#667085]">
                {[s.unchanged > 0 && `${s.unchanged} row(s) match the current item exactly`,
                  s.qty_skipped > 0 && `${s.qty_skipped} row(s) have a qty for items that already have stock history, so the qty is ignored`].filter(Boolean).join(' · ')}.
              </p>
            )}

            {(newBrands.length > 0 || newCats.length > 0) && (
              <div className="rounded-xl border border-[#FEC84B] bg-[#FFFCF5] p-3 text-xs text-[#93370D] space-y-1">
                <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />Will create: check these aren't misspellings of existing ones</p>
                {[['Brands', newBrands], ['Categories', newCats]].filter(([, list]) => list.length).map(([label, list]) => (
                  <p key={label}><b>{label}:</b> {list.map((n, i) => (
                    <span key={n.name}>{i > 0 && ', '}{n.name}{n.like.length > 0 && <b className="text-[#B42318]"> (looks like {n.like.join(' / ')})</b>}</span>
                  ))}</p>
                ))}
              </div>
            )}

            {hasOpening && (
              <div className="rounded-xl border border-[#A6F4C5] bg-[#F6FEF9] p-4 space-y-3">
                <p className="text-xs text-[#027A48]">
                  <b>Opening stock:</b> {formatQty(s.opening_units)} unit(s) of {s.opening_items} item(s){s.opening_value > 0 ? `, worth ${formatINR(s.opening_value)},` : ''} go in as one Goods In.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div><label className="form-label">Stock as on</label>
                    <input type="date" value={settings.doc_date} max={istToday()} onChange={(e) => setSettings((v) => ({ ...v, doc_date: e.target.value }))} className={input} /></div>
                  <div><label className="form-label">Vendor</label>
                    <select value={settings.vendor_id} onChange={(e) => setSettings((v) => ({ ...v, vendor_id: e.target.value }))} className={input}>
                      <option value="">Opening Stock</option>
                      {vendors.filter((v) => v.name.toLowerCase() !== 'opening stock').map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select></div>
                  <div><label className="form-label">Reference</label>
                    <input value={settings.vendor_invoice_no} maxLength={60} onChange={(e) => setSettings((v) => ({ ...v, vendor_invoice_no: e.target.value }))} className={input} placeholder="OPENING" /></div>
                </div>
              </div>
            )}

            {serverErrors.length > 0 && (
              <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3 text-xs text-[#B42318] max-h-32 overflow-y-auto">
                {serverErrors.map((e) => <p key={e.row}>Row {e.row}: {e.error}</p>)}
              </div>
            )}

            <div className="border border-[#E4E7EC] rounded-xl overflow-hidden">
              <div className="max-h-80 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left">Row</th><th className="px-3 py-2 text-left">Item</th>
                      <th className="px-3 py-2 text-left">Serial</th><th className="px-3 py-2 text-right">Low at</th>
                      <th className="px-3 py-2 text-right">Opening</th><th className="px-3 py-2 text-right">Unit cost</th>
                      <th className="px-3 py-2 text-left">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F2F4F7]">
                    {sorted.slice(0, PREVIEW_LIMIT).map((r) => (
                      <tr key={r.row} className={r.errors.length ? 'bg-[#FEF3F2]' : r.warnings.length ? 'bg-[#FFFCF5]' : ''}>
                        <td className="px-3 py-1.5 text-[#98A2B3] tabular-nums align-top">{r.row}</td>
                        <td className="px-3 py-1.5 align-top min-w-[200px]">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-[#98A2B3]">{r.brand || '—'} · {r.category || '—'}</p>
                          <p className="font-mono font-bold text-[#172033]">{r.model_no || '—'}</p>
                          <p className="text-[#667085] max-w-[260px] truncate">{r.name}</p>
                          {r.errors.length > 0 && <p className="sm:hidden text-[#B42318] font-semibold whitespace-normal">{r.errors.join('; ')}</p>}
                        </td>
                        <td className="px-3 py-1.5 align-top">{r.serialised ? `Yes${r.serial_count ? ` · ${r.serial_count}` : ''}` : 'No'}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums align-top">{r.min_qty}</td>
                        <td className={`px-3 py-1.5 text-right tabular-nums font-bold align-top ${r.qty_status === 'skipped' ? 'text-[#98A2B3] line-through' : 'text-[#172033]'}`}>{r.qty || ''}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums align-top">{r.qty ? (r.unit_cost != null ? formatINR(r.unit_cost) : '—') : ''}</td>
                        <td className="px-3 py-1.5 align-top min-w-[180px]">
                          {r.errors.length ? <span className="text-[#B42318] font-semibold">{r.errors.join('; ')}</span> : (
                            <div className="space-y-0.5">
                              <span className="flex flex-wrap gap-1">
                                <Pill tone={ACTION[r.action][1]}>{ACTION[r.action][0]}</Pill>
                                {r.qty_status === 'opening' && <Pill tone="green">+{r.qty} in store</Pill>}
                              </span>
                              {r.warnings.map((w) => <p key={w} className="text-[11px] text-[#B54708]">{w}</p>)}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {sorted.length > PREVIEW_LIMIT && <p className="text-[11px] text-[#667085] px-3 py-2 border-t border-[#F2F4F7]">Showing {PREVIEW_LIMIT} of {sorted.length} rows (errors first).</p>}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setStep('upload')} disabled={busy} className="btn btn-secondary">Choose another file</button>
                {errorRows.size > 0 && errorRows.size < rows.length && (
                  <button onClick={() => runPreview(rows.filter((r) => !errorRows.has(r.row)))} disabled={busy} className="btn btn-secondary">
                    Leave out {errorRows.size} row(s) with errors
                  </button>
                )}
              </div>
              <button onClick={confirm} disabled={busy || errorRows.size > 0} className="btn btn-primary disabled:opacity-60">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {errorRows.size ? `Fix ${errorRows.size} row(s) to import` : `Import ${s.rows} row(s)${s.opening_units ? ` · ${formatQty(s.opening_units)} units in` : ''}`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && result && (
          <div className="text-center py-8 space-y-4">
            <div className="w-16 h-16 mx-auto rounded-full bg-[#ECFDF3] flex items-center justify-center"><CheckCircle2 className="w-9 h-9 text-[#12B76A]" /></div>
            <div>
              <p className="text-lg font-extrabold text-[#172033]">Import complete</p>
              <p className="text-sm text-[#667085] mt-1">
                {result.summary.new_items} added · {result.summary.updated} updated
                {result.new_brands.length > 0 && ` · ${result.new_brands.length} new brand(s)`}
                {result.new_categories.length > 0 && ` · ${result.new_categories.length} new categor${result.new_categories.length === 1 ? 'y' : 'ies'}`}
              </p>
              {result.document && (
                <p className="text-sm text-[#027A48] mt-2 flex items-center justify-center gap-1.5">
                  <Check className="w-4 h-4" />{formatQty(result.summary.opening_units)} unit(s) in store on <b className="font-mono">{result.document.doc_no}</b>
                </p>
              )}
            </div>
            <div className="flex justify-center gap-2">
              {result.document && <button onClick={() => onOpenDocument(result.document.id)} className="btn btn-secondary">View Goods In</button>}
              <button onClick={onClose} className="btn btn-primary">Done</button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
