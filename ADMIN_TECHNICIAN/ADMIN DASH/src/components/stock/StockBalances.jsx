// Stock balances: brands (with their categories) on the left, items and
// their quantities per state on the right. Store Managers add and edit
// items here; clicking a row opens its serials and full history.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Plus, Pencil, Package, Building2, FolderOpen, Folder, ChevronLeft, ChevronRight, Loader2, CheckCircle2, AlertTriangle, Download, X, Hash, Upload, Trash2, Archive, ArchiveRestore } from 'lucide-react';
import { Modal, NewNameField, CategoryOptions, CategoryPicker } from '../quotes/catalogShared';
import {
  fetchStockBrands, fetchStockCategories, fetchStockItems, fetchStockItem, createStockItem, updateStockItem, deleteStockItem, restoreStockItem,
  createStockBrand, createStockCategory, linkStockCategory, renameStockBrand
} from '../../services/stockApiService';
import { STATUS_PILL, TONES, STATE_LABEL, DOC_TYPES, formatINR, formatQty, formatDay, formatDateTime } from './stockShared';
import { downloadCsv } from '../../utils/stockExport';
import { StockImportModal } from './StockImportModal';

const PAGE_SIZE = 50;
const input = 'w-full px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10';
const Pill = ({ tone, children }) => <span className={`inline-flex items-center whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-full border ${TONES[tone]}`}>{children}</span>;

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// ---- add / edit item ----
const ItemForm = ({ item, brands: initialBrands, categories: initialCategories, defaultBrandId, defaultCategoryId, onClose, onSaved, onMetaChanged, showToast }) => {
  const isEdit = Boolean(item?.id);
  const [brands, setBrands] = useState(initialBrands);
  const [categories, setCategories] = useState(initialCategories);
  const [form, setForm] = useState(() => (isEdit
    ? { brand_id: item.brand_id, category_id: item.category_id, model_no: item.model_no, name: item.name, serialised: item.serialised, min_qty: String(item.min_qty) }
    : { brand_id: defaultBrandId || '', category_id: defaultCategoryId || '', model_no: '', name: '', serialised: false, min_qty: '0' }));
  const [creating, setCreating] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const brand = brands.find((b) => b.id === form.brand_id);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setError(''); };
  const hasHistory = isEdit && (item.qty_store + item.qty_out + item.qty_faulty + item.qty_client > 0 || Boolean(item.last_movement_at));

  const changeBrand = (id) => setForm((f) => {
    const next = brands.find((b) => b.id === id);
    return { ...f, brand_id: id, category_id: next?.categories.some((c) => c.id === f.category_id) ? f.category_id : '' };
  });
  const addToBrand = (c) => setBrands((list) => list.map((b) => (b.id === form.brand_id
    ? { ...b, categories: [...b.categories, { id: c.id, name: c.name, item_count: 0 }].sort((x, y) => x.name.localeCompare(y.name)) } : b)));

  const save = async (e) => {
    e.preventDefault();
    if (!form.brand_id) return setError('Choose a brand');
    if (!form.category_id) return setError('Choose a category');
    if (!form.model_no.trim()) return setError('Model no is required');
    if (!form.name.trim()) return setError('Item name is required');
    setBusy(true);
    try {
      const payload = { ...form, min_qty: Number(form.min_qty) || 0 };
      const saved = isEdit ? await updateStockItem(item.id, payload) : await createStockItem(payload);
      showToast(isEdit ? 'Item updated' : `${saved.brand_name} ${saved.model_no} added`, 'success');
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isEdit ? 'Edit Item' : 'Add Item'} icon={Package} onClose={onClose} busy={busy}>
      <form onSubmit={save} className="p-6 space-y-4 overflow-y-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="form-label">Brand *</label>
            {creating === 'brand' ? (
              <NewNameField kind="brand" existing={brands} onCancel={() => setCreating(null)}
                onPick={(b) => { changeBrand(b.id); setCreating(null); }}
                onCreate={async (name) => {
                  const b = await createStockBrand(name);
                  setBrands((list) => [...list, b].sort((x, y) => x.name.localeCompare(y.name)));
                  changeBrand(b.id); setCreating(null); onMetaChanged();
                  showToast(`Brand “${b.name}” created`, 'success');
                }} />
            ) : (
              <select value={form.brand_id} onChange={(e) => (e.target.value === '__new' ? setCreating('brand') : changeBrand(e.target.value))} className={`${input} font-semibold`} autoFocus={!isEdit}>
                <option value="">Choose a brand…</option>
                {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                <option value="__new">+ New brand…</option>
              </select>
            )}
          </div>
          <div>
            <label className="form-label">Category *</label>
            {creating === 'category' && brand ? (
              <CategoryPicker group={brand} groups={brands} categories={categories} onCancel={() => setCreating(null)}
                onPick={async (c) => { await linkStockCategory(brand.id, c.id); addToBrand(c); set('category_id', c.id); setCreating(null); onMetaChanged(); }}
                onCreate={async (name) => {
                  const c = await createStockCategory(name, brand.id);
                  setCategories((list) => [...list, c].sort((x, y) => x.name.localeCompare(y.name)));
                  addToBrand(c); set('category_id', c.id); setCreating(null); onMetaChanged();
                  showToast(`Category “${c.name}” created in ${brand.name}`, 'success');
                }} />
            ) : (
              <select value={form.category_id} disabled={!brand} onChange={(e) => (e.target.value === '__new' ? setCreating('category') : set('category_id', e.target.value))}
                className={`${input} font-semibold disabled:bg-[#F8FAFC] disabled:text-[#98A2B3]`}>
                <option value="">{brand ? (brand.categories.length ? 'Choose a category…' : `No categories in ${brand.name} yet`) : 'Choose a brand first'}</option>
                <CategoryOptions group={brand} categories={categories} current={form.category_id} />
              </select>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_2fr] gap-4">
          <div><label className="form-label">Model No *</label><input value={form.model_no} onChange={(e) => set('model_no', e.target.value)} className={`${input} font-mono font-bold`} placeholder="e.g. 55UH5N" /></div>
          <div><label className="form-label">Item name *</label><input value={form.name} onChange={(e) => set('name', e.target.value)} className={`${input} font-semibold`} placeholder="e.g. 55-inch UHD signage display" /></div>
        </div>
        <p className="text-[11px] text-[#667085] -mt-2">Brand + Model No identifies the item, so the same product can't be added twice.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
          <div><label className="form-label">Low-stock alert at</label><input type="number" min="0" value={form.min_qty} onChange={(e) => set('min_qty', e.target.value)} className={`${input} min-w-0 tabular-nums max-sm:text-base [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`} />
            <p className="text-[11px] text-[#667085] mt-1">Shows "Low stock" when the store holds this many or fewer.</p></div>
          <label className={`flex items-start gap-3 rounded-xl border p-3 ${hasHistory ? 'opacity-60' : 'cursor-pointer'} ${form.serialised ? 'border-[#B3D1F2] bg-[#F5F9FE]' : 'border-[#E4E7EC]'}`}>
            <input type="checkbox" checked={form.serialised} disabled={hasHistory} onChange={(e) => set('serialised', e.target.checked)} className="mt-0.5 accent-[#004898]" />
            <span className="text-xs text-[#344054]"><b>Track serial numbers</b> — every unit is recorded by serial on each move (displays, codecs, mics).
              {hasHistory && <span className="block text-[#98A2B3] mt-0.5">Can't be changed once the item has stock history.</span>}</span>
          </label>
        </div>
        {error && <p className="text-xs font-semibold text-[#DC2626] flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />{error}</p>}
        <div className="pt-3 border-t border-[#E4E7EC] flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
          <button type="submit" disabled={busy || Boolean(creating)} className="btn btn-primary disabled:opacity-70">
            <CheckCircle2 className="w-4 h-4" />{busy ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Item'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

// An item that never moved is deleted outright. One with stock history is
// archived instead (after a warning): it leaves this list, the totals and
// the pickers, its history stays, and the Archived tab can restore it.
const neverMoved = (item) => !item.last_movement_at && item.qty_store + item.qty_out + item.qty_faulty + item.qty_client === 0;

const DeleteItemDialog = ({ item, onClose, onDeleted, showToast }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const archive = !neverMoved(item);
  const held = [['in store', item.qty_store], ['out with technicians / on demo', item.qty_out], ['faulty', item.qty_faulty]].filter(([, n]) => n > 0);
  const remove = async () => {
    setBusy(true);
    try {
      const res = await deleteStockItem(item.id, archive ? { archive: true, reason } : undefined);
      showToast(`${item.brand_name} ${item.model_no} ${res?.archived ? 'moved to Archived' : 'deleted'}`, 'success');
      onDeleted();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={archive ? 'Delete Item: Archive' : 'Delete Item'} icon={archive ? Archive : Trash2} onClose={onClose} busy={busy}>
      <div className="p-6 space-y-4">
        <div className="rounded-xl border border-[#E4E7EC] p-3">
          <p className="text-[10px] font-bold uppercase tracking-wide text-[#98A2B3]">{item.brand_name} · {item.category_name}</p>
          <p className="font-extrabold text-[#172033] font-mono">{item.model_no}</p>
          <p className="text-xs text-[#667085]">{item.name}</p>
        </div>
        {!archive ? (
          <p className="text-sm text-[#475467]">This item has no stock history, so it is removed completely. This can't be undone.</p>
        ) : (
          <>
            <div className="rounded-xl border border-[#FEC84B] bg-[#FFFCF5] p-3 text-xs text-[#93370D] space-y-1.5">
              <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />This item has stock history, so it will be archived, not erased</p>
              <p>It leaves the Stock list, the totals and the item pickers. Its history, serial numbers and documents are kept, and it can be restored from the <b>Archived</b> tab at any time.</p>
              {held.length > 0 && (
                <p className="font-semibold text-[#B42318]">
                  It still holds {held.map(([label, n]) => `${formatQty(n)} ${label}`).join(', ')}. These units are frozen while archived
                  {item.qty_out > 0 ? ' (parts out with technicians can still be returned or marked used)' : ''}. Restore the item to move them.
                </p>
              )}
            </div>
            <div>
              <label className="form-label">Reason (optional)</label>
              <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className={input} placeholder="e.g. Discontinued model" />
            </div>
          </>
        )}
        {error && <p className="text-xs font-semibold text-[#DC2626] flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />{error}</p>}
        <div className="pt-3 border-t border-[#E4E7EC] flex justify-end gap-3">
          <button onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
          <button onClick={remove} disabled={busy} className="btn bg-[#D92D20] hover:bg-[#B42318] text-white disabled:opacity-70">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : archive ? <Archive className="w-4 h-4" /> : <Trash2 className="w-4 h-4" />}{archive ? 'Archive item' : 'Delete item'}
          </button>
        </div>
      </div>
    </Modal>
  );
};

// ---- item drawer: serials and ledger ----
const ItemDrawer = ({ itemId, office, onClose, onOpenDocument }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { fetchStockItem(itemId).then(setData).catch((e) => setError(e.message)); }, [itemId]);
  const groups = useMemo(() => {
    const g = {};
    (data?.serials || []).forEach((s) => { (g[s.state] ||= []).push(s); });
    return g;
  }, [data]);
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex justify-end" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-xl h-full bg-white shadow-2xl flex flex-col">
        <div className="p-5 border-b border-[#E4E7EC] flex items-start justify-between gap-3">
          {data ? (
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#667085]">{data.item.brand_name} · {data.item.category_name}</p>
              <h3 className="font-extrabold text-lg text-[#172033] font-mono">{data.item.model_no}</h3>
              <p className="text-sm text-[#475467]">{data.item.name}</p>
            </div>
          ) : <p className="text-sm text-[#667085]">{error || 'Loading…'}</p>}
          <button onClick={onClose} className="p-1.5 rounded-lg text-[#667085] hover:bg-[#F2F4F7]"><X className="w-5 h-5" /></button>
        </div>
        {data && (
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {data.item.archived_at && (
              <p className="rounded-xl border border-[#E4E7EC] bg-[#F8FAFC] p-3 text-xs text-[#475467] flex items-start gap-2">
                <Archive className="w-4 h-4 shrink-0 text-[#667085]" />
                <span>Archived {formatDateTime(data.item.archived_at)}{data.item.archived_by_name ? ` by ${data.item.archived_by_name}` : ''}{data.item.archive_reason ? `: ${data.item.archive_reason}` : ''}</span>
              </p>
            )}
            <div className="grid grid-cols-4 gap-2">
              {[['In store', data.item.qty_store], ['Out', data.item.qty_out], ['Faulty', data.item.qty_faulty], ['Sold / used', data.item.qty_client]].map(([l, v]) => (
                <div key={l} className="rounded-xl border border-[#E4E7EC] p-3"><p className="text-[10px] font-bold uppercase text-[#667085]">{l}</p><p className="text-lg font-extrabold text-[#172033] tabular-nums">{formatQty(v)}</p></div>
              ))}
            </div>
            {office && <p className="text-xs text-[#475467]">Average purchase cost <b className="text-[#172033]">{formatINR(data.item.avg_cost)}</b> · store value <b className="text-[#172033]">{formatINR(data.item.value)}</b></p>}
            {data.item.serialised && (
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#667085]">Serial numbers</p>
                {!data.serials.length ? <p className="text-xs text-[#98A2B3]">No units recorded yet.</p> : Object.entries(groups).map(([state, list]) => (
                  <div key={state}>
                    <p className="text-[11px] font-bold text-[#344054] mb-1">{STATE_LABEL[state]} · {list.length}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {list.map((s) => <span key={s.serial} title={s.doc_no || ''} className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-[#F8FAFC] border border-[#E4E7EC] text-[#344054]">{s.serial}</span>)}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#667085]">History</p>
              {!data.ledger.length ? <p className="text-xs text-[#98A2B3]">No movements yet.</p> : (
                <div className="divide-y divide-[#F2F4F7] border border-[#E4E7EC] rounded-xl">
                  {data.ledger.map((l, i) => {
                    const into = l.to_state === 'store';
                    const outOf = l.from_state === 'store';
                    return (
                      <button key={i} onClick={() => onOpenDocument(l.document_id)} className="w-full text-left px-3 py-2.5 hover:bg-[#F8FAFC] flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#172033]"><span className="font-mono">{l.doc_no}</span> · {DOC_TYPES[l.doc_type]?.label}{l.doc_type === 'dc' && l.returnable ? ' (demo)' : ''}</p>
                          <p className="text-[11px] text-[#667085] truncate">{[formatDay(l.doc_date), l.party].filter(Boolean).join(' · ')}</p>
                          {l.serials?.length > 0 && <p className="text-[10px] font-mono text-[#98A2B3] truncate">{l.serials.join(', ')}</p>}
                        </div>
                        <div className="text-right shrink-0">
                          <p className={`text-xs font-extrabold tabular-nums ${into ? 'text-[#027A48]' : outOf ? 'text-[#B42318]' : 'text-[#475467]'}`}>
                            {into ? '+' : outOf ? '−' : ''}{l.qty} <span className="font-semibold text-[#98A2B3]">{STATE_LABEL[l.from_state] ? `${STATE_LABEL[l.from_state]} → ` : ''}{STATE_LABEL[l.to_state]}</span>
                          </p>
                          <p className="text-[10px] text-[#98A2B3]">store {l.store_after ?? '—'}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const STATUS_FILTERS = [['', 'All'], ['in', 'In stock'], ['low', 'Low stock'], ['out', 'Out of stock'], ['with_techs', 'With technicians'], ['faulty', 'Faulty']];

export const StockBalances = ({ canWrite, office, refreshKey, onChanged, onOpenDocument, showToast }) => {
  const [brands, setBrands] = useState([]);
  const [categories, setCategories] = useState([]);
  const [brandId, setBrandId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const term = useDebounced(search);

  const loadMeta = useCallback(() => {
    if (!office) return;
    Promise.all([fetchStockBrands(), fetchStockCategories()]).then(([b, c]) => { setBrands(b); setCategories(c); }).catch(() => {});
  }, [office]);
  const loadItems = useCallback(() => {
    setLoading(true);
    fetchStockItems({ search: term, brand_id: brandId, category_id: categoryId, status, page, limit: PAGE_SIZE })
      .then(setData).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [term, brandId, categoryId, status, page, showToast]);
  useEffect(() => { loadMeta(); }, [loadMeta, refreshKey]);
  useEffect(() => { loadItems(); }, [loadItems, refreshKey]);
  useEffect(() => { setPage(1); }, [term, brandId, categoryId, status]);

  const brandRow = brands.find((b) => b.id === brandId);
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  const exportCsv = async () => {
    const all = await fetchStockItems({ search: term, brand_id: brandId, category_id: categoryId, status, limit: 200, page: 1 });
    const rows = [['Brand', 'Category', 'Model No', 'Item', 'Serial-tracked', 'In store', 'Out', 'Faulty', 'Sold / used', 'Low-stock at', 'Status', ...(office ? ['Avg cost', 'Store value'] : [])],
      ...all.rows.map((r) => [r.brand_name, r.category_name, r.model_no, r.name, r.serialised ? 'Yes' : 'No', r.qty_store, r.qty_out, r.qty_faulty, r.qty_client, r.min_qty,
        STATUS_PILL[r.stock_status].label, ...(office ? [r.avg_cost, r.value] : [])])];
    downloadCsv(rows, `Tasktel_Stock_Balances_${new Date().toISOString().slice(0, 10)}.csv`);
    if (all.total > all.rows.length) showToast(`Exported the first ${all.rows.length} of ${all.total} items — narrow the filters for the rest`, 'info');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-5 items-start">
      {office && (
        <div className="hidden lg:block card p-3 border border-[#E4E7EC] space-y-1 lg:sticky lg:top-0">
          <p className="px-2 pt-1 pb-2 text-[10px] font-bold uppercase tracking-wider text-[#667085]">Brands</p>
          <button onClick={() => { setBrandId(''); setCategoryId(''); }} className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-bold ${!brandId ? 'bg-[#004898] text-white' : 'text-[#344054] hover:bg-[#F2F4F7]'}`}>
            <span className="flex items-center gap-2"><Building2 className="w-3.5 h-3.5" />All brands</span>
          </button>
          <div className="max-h-[60vh] overflow-y-auto space-y-0.5">
            {brands.map((b) => (
              <div key={b.id}>
                {renaming?.id === b.id ? (
                  <form className="flex gap-1 px-1 py-1" onSubmit={async (e) => {
                    e.preventDefault();
                    try { await renameStockBrand(b.id, renaming.name); setRenaming(null); loadMeta(); loadItems(); showToast('Brand renamed', 'success'); } catch (err) { showToast(err.message, 'error'); }
                  }}>
                    <input autoFocus value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} className={`${input} !py-1 text-xs`} />
                    <button type="button" onClick={() => setRenaming(null)} className="p-1 text-[#667085]"><X className="w-3.5 h-3.5" /></button>
                  </form>
                ) : (
                  <div className={`group flex items-center rounded-lg ${brandId === b.id ? 'bg-[#EFF5FC]' : 'hover:bg-[#F8FAFC]'}`}>
                    <button onClick={() => { setBrandId(b.id); setCategoryId(''); }} className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 text-xs font-bold ${brandId === b.id ? 'text-[#004898]' : 'text-[#344054]'}`}>
                      <span className="truncate">{b.name}</span><span className="text-[10px] font-semibold text-[#98A2B3]">{b.item_count}</span>
                    </button>
                    {canWrite && <button onClick={() => setRenaming({ id: b.id, name: b.name })} className="opacity-0 group-hover:opacity-100 p-1 mr-1 text-[#98A2B3] hover:text-[#004898]" title="Rename brand"><Pencil className="w-3 h-3" /></button>}
                  </div>
                )}
                {brandId === b.id && b.categories.map((c) => (
                  <button key={c.id} onClick={() => setCategoryId(categoryId === c.id ? '' : c.id)}
                    className={`w-full flex items-center justify-between gap-2 pl-6 pr-2.5 py-1.5 rounded-lg text-[11px] font-semibold ${categoryId === c.id ? 'text-[#004898] bg-[#F5F9FE]' : 'text-[#475467] hover:bg-[#F8FAFC]'}`}>
                    <span className="flex items-center gap-1.5 truncate">{categoryId === c.id ? <FolderOpen className="w-3 h-3" /> : <Folder className="w-3 h-3" />}{c.name}</span>
                    <span className="text-[10px] text-[#98A2B3]">{c.item_count}</span>
                  </button>
                ))}
              </div>
            ))}
            {!brands.length && <p className="px-2.5 py-2 text-[11px] text-[#98A2B3]">No brands yet{canWrite ? ' — add an item to create one.' : '.'}</p>}
          </div>
        </div>
      )}

      <div className="card border border-[#E4E7EC] overflow-hidden min-w-0">
        <div className="p-4 border-b border-[#E4E7EC] flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search item, model no, brand or serial…" className={`${input} pl-9`} />
            </div>
            {/* Phones: brand and category as dropdowns instead of the side list. */}
            {office && (
              <div className="flex gap-2 w-full lg:hidden">
                <select value={brandId} onChange={(e) => { setBrandId(e.target.value); setCategoryId(''); }} className={`${input} text-xs font-semibold`} aria-label="Brand">
                  <option value="">All brands</option>
                  {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
                {brandRow && (
                  <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={`${input} text-xs font-semibold`} aria-label="Category">
                    <option value="">All categories</option>
                    {brandRow.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
              </div>
            )}
            <button onClick={exportCsv} className="btn btn-secondary text-xs"><Download className="w-4 h-4" />CSV</button>
            {canWrite && <button onClick={() => setModal({ type: 'import' })} className="btn btn-secondary text-xs"><Upload className="w-4 h-4" />Import Excel</button>}
            {canWrite && <button onClick={() => setModal({ type: 'item' })} className="btn btn-primary text-xs"><Plus className="w-4 h-4" />Add Item</button>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STATUS_FILTERS.map(([v, l]) => (
              <button key={v} onClick={() => setStatus(v)} className={`px-3 py-1 rounded-full text-[11px] font-bold border ${status === v ? 'bg-[#004898] text-white border-[#004898]' : 'bg-white text-[#475467] border-[#E4E7EC] hover:border-[#B3D1F2]'}`}>{l}</button>
            ))}
            {brandRow && <span className="ml-auto text-[11px] text-[#667085] self-center">{brandRow.name}{categoryId ? ` · ${brandRow.categories.find((c) => c.id === categoryId)?.name || ''}` : ''}</span>}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider border-b border-[#E4E7EC]">
              <tr>
                <th className="px-4 py-3 text-left">Item</th>
                <th className="px-3 py-3 text-right">In store</th>
                <th className="px-3 py-3 text-right">Out</th>
                <th className="px-3 py-3 text-right">Faulty</th>
                <th className="px-3 py-3 text-right">Sold / used</th>
                <th className="px-3 py-3 text-left">Status</th>
                {office && <th className="px-3 py-3 text-right">Value</th>}
                {canWrite && <th className="px-3 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {loading && !data.rows.length ? (
                <tr><td colSpan={8} className="p-10 text-center text-[#667085]"><Loader2 className="w-5 h-5 animate-spin inline" /></td></tr>
              ) : !data.rows.length ? (
                <tr><td colSpan={8} className="p-10 text-center text-[#667085]">
                  <Package className="w-9 h-9 text-[#D0D5DD] mx-auto mb-2" />
                  {search || brandId || status ? 'No items match these filters.' : canWrite ? 'No items yet. Add your first item, or import an Excel sheet with your opening stock.' : 'No items in stock yet.'}
                </td></tr>
              ) : data.rows.map((r) => (
                <tr key={r.id} onClick={() => setModal({ type: 'detail', id: r.id })} className="hover:bg-[#F8FAFC] cursor-pointer">
                  <td className="px-4 py-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-[#98A2B3]">{r.brand_name} · {r.category_name}</p>
                    <p className="font-extrabold text-[13px] text-[#172033] font-mono flex items-center gap-1.5">{r.model_no}{r.serialised && <Hash className="w-3 h-3 text-[#98A2B3]" title="Serial-tracked" />}</p>
                    <p className="text-[11px] text-[#667085]">{r.name}</p>
                  </td>
                  <td className="px-3 py-3 text-right text-sm font-extrabold tabular-nums text-[#172033]">{formatQty(r.qty_store)}</td>
                  <td className={`px-3 py-3 text-right tabular-nums font-semibold ${r.qty_out ? 'text-[#5925DC]' : 'text-[#D0D5DD]'}`}>{formatQty(r.qty_out)}</td>
                  <td className={`px-3 py-3 text-right tabular-nums font-semibold ${r.qty_faulty ? 'text-[#B54708]' : 'text-[#D0D5DD]'}`}>{formatQty(r.qty_faulty)}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[#475467]">{formatQty(r.qty_client)}</td>
                  <td className="px-3 py-3"><Pill tone={STATUS_PILL[r.stock_status].tone}>{STATUS_PILL[r.stock_status].label}</Pill>
                    {r.min_qty > 0 && <p className="text-[10px] text-[#98A2B3] mt-0.5">alert at {r.min_qty}</p>}</td>
                  {office && <td className="px-3 py-3 text-right tabular-nums text-[#344054]">{formatINR(r.value)}</td>}
                  {canWrite && (
                    <td className="px-3 py-3 text-right">
                      <div className="flex justify-end gap-0.5">
                        <button onClick={(e) => { e.stopPropagation(); setModal({ type: 'item', item: r }); }} className="p-1.5 rounded-lg text-[#475467] hover:bg-white hover:text-[#004898] border border-transparent hover:border-[#E4E7EC]" title="Edit item"><Pencil className="w-3.5 h-3.5" /></button>
                        <button onClick={(e) => { e.stopPropagation(); setModal({ type: 'delete', item: r }); }} className="p-1.5 rounded-lg text-[#475467] hover:bg-white hover:text-[#D92D20] border border-transparent hover:border-[#E4E7EC]"
                          title={neverMoved(r) ? 'Delete item' : 'Delete item (has stock history, so it is archived)'} aria-label="Delete item"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.total > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-[#E4E7EC] flex items-center justify-between text-xs text-[#667085]">
            <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} of {data.total}</span>
            <div className="flex gap-1">
              <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
              <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
            </div>
          </div>
        )}
      </div>

      {modal?.type === 'item' && (
        <ItemForm item={modal.item} brands={brands} categories={categories} defaultBrandId={brandId} defaultCategoryId={categoryId}
          onClose={() => setModal(null)} onSaved={() => { loadItems(); loadMeta(); onChanged(); }} onMetaChanged={loadMeta} showToast={showToast} />
      )}
      {modal?.type === 'import' && (
        <StockImportModal brands={brands} categories={categories} defaultBrand={brandRow}
          defaultCategory={brandRow?.categories.find((c) => c.id === categoryId)}
          onClose={() => setModal(null)} onDone={() => { loadItems(); loadMeta(); onChanged(); }}
          onOpenDocument={(id) => { setModal(null); onOpenDocument(id); }} showToast={showToast} />
      )}
      {modal?.type === 'delete' && (
        <DeleteItemDialog item={modal.item} onClose={() => setModal(null)} onDeleted={() => { loadItems(); loadMeta(); onChanged(); }} showToast={showToast} />
      )}
      {modal?.type === 'detail' && (
        <ItemDrawer itemId={modal.id} office={office} onClose={() => setModal(null)} onOpenDocument={(id) => { setModal(null); onOpenDocument(id); }} />
      )}
    </div>
  );
};

// ---- archived items ----
// Items deleted after they had stock history. Read-only here; Restore puts
// an item back in the Stock list with its quantities and history.
export const ArchivedItems = ({ canWrite, office, refreshKey, onChanged, onOpenDocument, showToast }) => {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(null);
  const [detail, setDetail] = useState(null);
  const term = useDebounced(search);

  const load = useCallback(() => {
    setLoading(true);
    fetchStockItems({ archived: 1, search: term, page, limit: PAGE_SIZE })
      .then(setData).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [term, page, showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => { setPage(1); }, [term]);
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  const restore = async (item) => {
    setRestoring(item.id);
    try {
      await restoreStockItem(item.id);
      showToast(`${item.brand_name} ${item.model_no} restored to Stock`, 'success');
      onChanged();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setRestoring(null);
    }
  };

  return (
    <div className="card border border-[#E4E7EC] overflow-hidden min-w-0">
      <div className="p-4 border-b border-[#E4E7EC] flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search archived items…" className={`${input} pl-9`} />
        </div>
        <p className="text-[11px] text-[#667085]">Archived items keep their history. Their units are frozen until restored.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider border-b border-[#E4E7EC]">
            <tr>
              <th className="px-4 py-3 text-left">Item</th>
              <th className="px-3 py-3 text-right">In store</th>
              <th className="px-3 py-3 text-right">Out</th>
              <th className="px-3 py-3 text-right">Faulty</th>
              <th className="px-3 py-3 text-right">Sold / used</th>
              <th className="px-3 py-3 text-left">Archived</th>
              {canWrite && <th className="px-3 py-3" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F2F4F7]">
            {loading && !data.rows.length ? (
              <tr><td colSpan={7} className="p-10 text-center text-[#667085]"><Loader2 className="w-5 h-5 animate-spin inline" /></td></tr>
            ) : !data.rows.length ? (
              <tr><td colSpan={7} className="p-10 text-center text-[#667085]">
                <Archive className="w-9 h-9 text-[#D0D5DD] mx-auto mb-2" />
                {search ? 'No archived items match.' : 'No archived items. Deleting an item that has stock history moves it here.'}
              </td></tr>
            ) : data.rows.map((r) => (
              <tr key={r.id} onClick={() => setDetail(r.id)} className="hover:bg-[#F8FAFC] cursor-pointer">
                <td className="px-4 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-[#98A2B3]">{r.brand_name} · {r.category_name}</p>
                  <p className="font-extrabold text-[13px] text-[#475467] font-mono flex items-center gap-1.5">{r.model_no}{r.serialised && <Hash className="w-3 h-3 text-[#98A2B3]" title="Serial-tracked" />}</p>
                  <p className="text-[11px] text-[#667085]">{r.name}</p>
                </td>
                <td className={`px-3 py-3 text-right tabular-nums font-bold ${r.qty_store ? 'text-[#B42318]' : 'text-[#D0D5DD]'}`}>{formatQty(r.qty_store)}</td>
                <td className={`px-3 py-3 text-right tabular-nums font-semibold ${r.qty_out ? 'text-[#5925DC]' : 'text-[#D0D5DD]'}`}>{formatQty(r.qty_out)}</td>
                <td className={`px-3 py-3 text-right tabular-nums font-semibold ${r.qty_faulty ? 'text-[#B54708]' : 'text-[#D0D5DD]'}`}>{formatQty(r.qty_faulty)}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[#475467]">{formatQty(r.qty_client)}</td>
                <td className="px-3 py-3 min-w-[180px]">
                  <p className="text-[#344054] font-semibold">{formatDateTime(r.archived_at)}</p>
                  {r.archived_by_name && <p className="text-[10px] text-[#98A2B3]">by {r.archived_by_name}</p>}
                  {r.archive_reason && <p className="text-[11px] text-[#667085] max-w-[260px] truncate" title={r.archive_reason}>{r.archive_reason}</p>}
                </td>
                {canWrite && (
                  <td className="px-3 py-3 text-right">
                    <button onClick={(e) => { e.stopPropagation(); restore(r); }} disabled={restoring === r.id} className="btn btn-secondary text-xs whitespace-nowrap disabled:opacity-60">
                      {restoring === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArchiveRestore className="w-3.5 h-3.5" />}Restore
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.total > PAGE_SIZE && (
        <div className="px-4 py-3 border-t border-[#E4E7EC] flex items-center justify-between text-xs text-[#667085]">
          <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} of {data.total}</span>
          <div className="flex gap-1">
            <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
            <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>
      )}
      {detail && <ItemDrawer itemId={detail} office={office} onClose={() => setDetail(null)} onOpenDocument={(id) => { setDetail(null); onOpenDocument(id); }} />}
    </div>
  );
};
