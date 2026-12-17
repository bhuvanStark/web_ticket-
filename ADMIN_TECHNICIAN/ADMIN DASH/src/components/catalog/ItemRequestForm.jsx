// "Add Item" for the item list shared by Quotations and Stock, opened from
// Stock. Same fields and look as the Quotations item form, plus the store's
// own settings (serial tracking, low-stock level).
//   mode 'request': a Store Manager adds an item. It waits for a Quote
//     Manager or the Super Admin, unless this person is a Quote Manager too
//     (`direct`), in which case it goes straight into the list.
//   mode 'review': an approver checks a request, can change anything, and
//     approves it, points it at an item already in the list, or rejects it.
// A new brand or category is only named here; it is created on approval.
import React, { useEffect, useMemo, useState } from 'react';
import { Package, AlertTriangle, CheckCircle2, Loader2, Search, XCircle, Link2, Sparkles, Clock } from 'lucide-react';
import { Modal, NewNameField, CategoryOptions, CategoryPicker, similarNames } from '../quotes/catalogShared';
import { HSN_REQUIRED } from '../quotes/quoteShared';
import {
  fetchCatalogMeta, searchCatalog, createItemRequest, approveItemRequest, mergeItemRequest, rejectItemRequest
} from '../../services/itemRequestApiService';

const input = 'w-full px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10';
const num = `${input} min-w-0 tabular-nums max-sm:text-base [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;

function useDebounced(value, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const fromRequest = (r) => ({
  group: r.group_id ? { id: r.group_id, name: r.group_name } : { id: null, name: r.group_name, isNew: true },
  category: r.category_id ? { id: r.category_id, name: r.category_name } : { id: null, name: r.category_name, isNew: true },
  model_no: r.model_no || '', model_name: r.model_name || '', series: r.series || '', hsn_code: r.hsn_code || '',
  price: r.price == null ? '' : String(r.price), gst_rate: String(r.gst_rate ?? 18), remark: r.remark || '', product_link: r.product_link || '',
  serialised: Boolean(r.serialised), min_qty: String(r.min_qty ?? 0)
});

const BLANK = {
  group: null, category: null, model_no: '', model_name: '', series: '', hsn_code: '', price: '', gst_rate: '18', remark: '',
  product_link: '', serialised: false, min_qty: '0'
};

// The items "Already in the list" can point a request at.
const ExistingPicker = ({ initial, onPick, onCancel }) => {
  const [q, setQ] = useState(initial || '');
  const [rows, setRows] = useState(null);
  const term = useDebounced(q, 250);
  useEffect(() => {
    let alive = true;
    searchCatalog(term, 20).then((r) => { if (alive) setRows(r); }).catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [term]);
  return (
    <div className="rounded-xl border border-[#B3D1F2] bg-[#F5F9FE] p-3 space-y-2">
      <p className="text-[11px] text-[#344054]"><b>Already in the list?</b> Pick the item this request should become. An Inward waiting for it then uses that item.</p>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-[#98A2B3] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search brand, model no or description" className={`${input} pl-8`} />
      </div>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-[#E4E7EC] bg-white divide-y divide-[#F2F4F7]">
        {rows === null ? <p className="px-3 py-2 text-xs text-[#98A2B3]">Searching…</p>
          : !rows.length ? <p className="px-3 py-2 text-xs text-[#98A2B3]">No item matches.</p>
            : rows.map((it) => (
              <button key={it.quote_item_id} type="button" onClick={() => onPick(it)} className="w-full text-left px-3 py-2 hover:bg-[#EFF5FC]">
                <span className="block text-xs font-bold text-[#172033]">{it.brand_name} · <span className="font-mono">{it.model_no}</span></span>
                <span className="block text-[11px] text-[#667085] truncate">{it.name} · {it.category_name}</span>
              </button>
            ))}
      </div>
      <div className="flex justify-end"><button type="button" onClick={onCancel} className="btn btn-secondary text-xs">Back</button></div>
    </div>
  );
};

export const ItemRequestForm = ({ mode = 'request', request, direct = false, selfRequest = false, onClose, onSaved, onUseExisting, showToast }) => {
  const review = mode === 'review';
  const [meta, setMeta] = useState({ groups: [], categories: [] });
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [form, setForm] = useState(() => (review ? fromRequest(request) : BLANK));
  const [creating, setCreating] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState(null);
  const [similar, setSimilar] = useState([]);
  const [note, setNote] = useState('');
  const [step, setStep] = useState(null); // review: null | 'merge' | 'reject'
  const priceRequired = review || direct;

  useEffect(() => {
    fetchCatalogMeta().then((m) => { setMeta(m); setMetaLoaded(true); }).catch((e) => { setError(e.message); setMetaLoaded(true); });
  }, []);
  const set = (k) => (e) => { const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; setForm((f) => ({ ...f, [k]: v })); setError(''); setExisting(null); };

  // The brand as a row of the list (with its categories), or a new one.
  const group = useMemo(() => {
    if (!form.group) return null;
    if (form.group.isNew) return { id: '__new', name: form.group.name, categories: [] };
    return meta.groups.find((g) => g.id === form.group.id) || { ...form.group, categories: [] };
  }, [form.group, meta.groups]);
  const categoriesForPicker = useMemo(() => meta.categories, [meta.categories]);

  const pickGroup = (g) => {
    setForm((f) => {
      const keep = f.category && !f.category.isNew && (g.categories || []).some((c) => c.id === f.category.id);
      return { ...f, group: { id: g.id, name: g.name }, category: keep || f.category?.isNew ? f.category : null };
    });
    setCreating(null);
    setError('');
  };
  const newGroup = async (name) => {
    setForm((f) => ({ ...f, group: { id: null, name, isNew: true }, category: f.category?.isNew ? f.category : null }));
    setCreating(null);
  };
  const pickCategory = (c) => { setForm((f) => ({ ...f, category: { id: c.id, name: c.name } })); setCreating(null); setError(''); };
  const newCategory = async (name) => { setForm((f) => ({ ...f, category: { id: null, name, isNew: true } })); setCreating(null); };

  // Look-alikes as the model no / description is typed: the same product
  // may already be in the list under a slightly different entry.
  const lookFor = useDebounced(`${form.model_no.trim()}`, 400);
  useEffect(() => {
    if (lookFor.length < 3) { setSimilar([]); return undefined; }
    let alive = true;
    searchCatalog(lookFor, 8).then((rows) => {
      if (!alive) return;
      const n = lookFor.toLowerCase().replace(/[^a-z0-9]/g, '');
      setSimilar(rows.filter((r) => {
        const m = String(r.model_no || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return m === n || (m.length >= 3 && (m.includes(n) || n.includes(m))) || similarNames(lookFor, [{ name: r.model_no }]).length > 0;
      }).slice(0, 4));
    }).catch(() => {});
    return () => { alive = false; };
  }, [lookFor]);

  const payload = () => ({
    ...(form.group.isNew ? { group_name: form.group.name } : { group_id: form.group.id }),
    ...(form.category.isNew ? { category_name: form.category.name } : { category_id: form.category.id }),
    model_no: form.model_no, model_name: form.model_name, series: form.series, hsn_code: form.hsn_code,
    price: form.price === '' ? null : Number(form.price), gst_rate: form.gst_rate === '' ? 18 : Number(form.gst_rate),
    remark: form.remark, product_link: form.product_link
  });

  const validate = () => {
    if (!form.group) return 'Choose a brand';
    if (!form.category) return 'Choose a category';
    if (!form.model_no.trim()) return 'Model No is required';
    if (!form.model_name.trim()) return 'Description is required';
    if (priceRequired && HSN_REQUIRED && !form.hsn_code.trim()) return 'HSN/SAC code is required';
    if (priceRequired && (form.price === '' || !(Number(form.price) >= 0))) return 'Enter the price';
    if (form.price !== '' && !(Number(form.price) >= 0)) return 'Enter a valid price';
    return null;
  };

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (err) {
      setError(err.message);
      if (err.details?.existing) setExisting(err.details.existing);
    } finally { setBusy(false); }
  };

  const submitRequest = (e) => {
    e.preventDefault();
    const problem = validate();
    if (problem) return setError(problem);
    run(async () => {
      const res = await createItemRequest({ ...payload(), serialised: form.serialised, min_qty: Number(form.min_qty) || 0 });
      showToast(res.direct ? `${form.group.name} ${form.model_no.trim()} added to the item list`
        : `${form.group.name} ${form.model_no.trim()} sent for approval`, 'success');
      onSaved(res, { brand_name: form.group.name, model_no: form.model_no.trim(), name: form.model_name.trim(), category_name: form.category.name, serialised: form.serialised });
    });
  };
  const approve = () => {
    const problem = validate();
    if (problem) return setError(problem);
    run(async () => {
      const res = await approveItemRequest(request.id, { ...payload(), note });
      showToast(`${form.group.name} ${form.model_no.trim()} approved${res.posted?.length ? ` · ${res.posted.join(', ')} posted` : ''}`, 'success');
      onSaved(res);
    });
  };
  const merge = (item) => run(async () => {
    const res = await mergeItemRequest(request.id, item.quote_item_id, note);
    showToast(`Request now uses ${item.brand_name} ${item.model_no}${res.posted?.length ? ` · ${res.posted.join(', ')} posted` : ''}`, 'success');
    onSaved(res);
  });
  const reject = () => {
    if (!note.trim()) return setError('Say why, so the store knows what to do instead');
    run(async () => {
      const res = await rejectItemRequest(request.id, note);
      showToast(`${request.group_name} ${request.model_no} rejected`, 'success');
      onSaved(res);
    });
  };

  const pickerSelect = (value, onChange, children, placeholder, disabled, autoFocus) => (
    <select value={value} onChange={onChange} disabled={disabled} autoFocus={autoFocus} className={`${input} font-semibold disabled:bg-[#F8FAFC] disabled:text-[#98A2B3]`}>
      <option value="">{placeholder}</option>
      {children}
    </select>
  );
  const NewTag = ({ what }) => <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wide text-[#6941C6] bg-[#F4F3FF] border border-[#D9D6FE] rounded px-1.5 py-0.5">new {what}{review ? '' : ' · on approval'}</span>;
  const title = review ? 'Review New Item' : direct ? 'Add Item' : 'Add Item (needs approval)';

  return (
    <Modal title={title} icon={Package} onClose={onClose} busy={busy}>
      <form onSubmit={submitRequest} className="p-6 space-y-4 overflow-y-auto">
        {review ? (
          <div className="rounded-xl border border-[#E4E7EC] bg-[#F8FAFC] p-3 text-xs text-[#475467] space-y-1">
            <p><b className="text-[#172033]">{request.requested_by_name}</b> asked for this item · {new Date(request.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</p>
            {request.documents?.length > 0 && <p className="flex items-center gap-1.5 text-[#B54708]"><Clock className="w-3.5 h-3.5" />{request.documents.map((d) => d.doc_no).join(', ')} is on hold until this is decided.</p>}
            <p>Check it, change anything that is off, and add the price. Approving puts it in the item list for Quotations and Stock.</p>
          </div>
        ) : !direct && (
          <p className="rounded-xl border border-[#FEDF89] bg-[#FFFAEB] p-3 text-xs text-[#93370D] flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>The item list is shared with Quotations. A new item is checked by the Quotations team or the Super Admin before it joins the list. <b>Search the list first</b>; it may already be there.</span>
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="form-label">Brand *{form.group?.isNew && <NewTag what="brand" />}</label>
            {creating === 'brand' ? (
              <NewNameField kind="brand" existing={meta.groups} onCreate={newGroup} onPick={pickGroup} onCancel={() => setCreating(null)} />
            ) : pickerSelect(form.group?.isNew ? '__pending' : form.group?.id || '', (e) => {
              const v = e.target.value;
              if (v === '__new') setCreating('brand');
              else if (v && v !== '__pending') pickGroup(meta.groups.find((g) => g.id === v));
            }, (
              <>
                {form.group?.isNew && <option value="__pending">{form.group.name} (new)</option>}
                {meta.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                <option value="__new">+ New brand…</option>
              </>
            ), metaLoaded ? 'Choose a brand…' : 'Loading…', !metaLoaded, !review)}
          </div>
          <div>
            <label className="form-label">Category *{form.category?.isNew && <NewTag what="category" />}</label>
            {creating === 'category' && group ? (
              <CategoryPicker group={group} groups={meta.groups} categories={categoriesForPicker}
                onPick={async (c) => pickCategory(c)} onCreate={newCategory} onCancel={() => setCreating(null)} />
            ) : pickerSelect(form.category?.isNew ? '__pending' : form.category?.id || '', (e) => {
              const v = e.target.value;
              if (v === '__new') setCreating('category');
              else if (v && v !== '__pending') pickCategory(meta.categories.find((c) => c.id === v) || { id: v, name: '' });
            }, (
              <>
                {form.category?.isNew && <option value="__pending">{form.category.name} (new)</option>}
                <CategoryOptions group={group} categories={meta.categories} current={form.category?.isNew ? null : form.category?.id} />
              </>
            ), group ? (group.categories.length ? 'Choose a category…' : `No categories in ${group.name} yet`) : 'Choose a brand first', !group)}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_2fr] gap-4">
          <div>
            <label className="form-label">Model No *</label>
            <input value={form.model_no} onChange={set('model_no')} placeholder="e.g. 55UL5Q" className={`${input} font-mono font-bold`} />
          </div>
          <div>
            <label className="form-label">Description *</label>
            <input value={form.model_name} onChange={set('model_name')} placeholder="e.g. 55-inch 4K UHD Commercial Display" className={`${input} font-semibold`} />
          </div>
        </div>
        {similar.length > 0 && (
          <div className="rounded-xl border border-[#FEC84B] bg-[#FFFCF5] p-3 space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#B54708] flex items-center gap-1"><Sparkles className="w-3 h-3" />Already in the list? These look similar</p>
            {similar.map((it) => (
              <div key={it.quote_item_id} className="flex items-center justify-between gap-2">
                <span className="text-xs text-[#344054] min-w-0 truncate"><b>{it.brand_name} · <span className="font-mono">{it.model_no}</span></b> · {it.name}</span>
                {onUseExisting && !review && (
                  <button type="button" onClick={() => onUseExisting(it)} className="shrink-0 text-xs font-semibold bg-white border border-[#E4E7EC] hover:border-[#004898] rounded-lg px-2 py-1">Use this</button>
                )}
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px] text-[#667085] -mt-2">Brand + Model No identifies the item.</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="col-span-2 sm:col-span-1">
            <label className="form-label">Series</label>
            <input value={form.series} onChange={set('series')} placeholder="UL Series" className={input} />
          </div>
          <div>
            <label className="form-label">HSN / SAC{priceRequired && HSN_REQUIRED ? ' *' : ''}</label>
            <input value={form.hsn_code} onChange={set('hsn_code')} placeholder="85287219" className={`${input} font-mono`} />
          </div>
          <div>
            <label className="form-label">Price (OSP){priceRequired ? ' *' : ''}</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#98A2B3]">₹</span>
              <input type="number" min="0" step="0.01" value={form.price} onChange={set('price')} placeholder={priceRequired ? '0' : 'Optional'} className={`${num} pl-7 text-right font-semibold`} />
            </div>
          </div>
          <div>
            <label className="form-label">GST %</label>
            <input type="number" min="0" max="100" step="0.01" value={form.gst_rate} onChange={set('gst_rate')} className={`${num} text-right`} />
          </div>
        </div>
        {!priceRequired && <p className="text-[11px] text-[#667085] -mt-2">Price and HSN are optional here. The person who approves the item fills them in.</p>}
        <div>
          <label className="form-label">Model Name / Make <span className="font-normal text-[#98A2B3]">(prints on quotations)</span></label>
          <textarea value={form.remark} onChange={set('remark')} rows={2} placeholder="e.g. LG 55UL5Q" className={`${input} resize-none`} />
        </div>
        <div>
          <label className="form-label">Product Link</label>
          <input inputMode="url" value={form.product_link} onChange={set('product_link')} placeholder="https://… (optional)" className={input} />
        </div>

        {!review && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start pt-1 border-t border-dashed border-[#E4E7EC]">
            <label className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer mt-3 ${form.serialised ? 'border-[#B3D1F2] bg-[#F5F9FE]' : 'border-[#E4E7EC]'}`}>
              <input type="checkbox" checked={form.serialised} onChange={set('serialised')} className="mt-0.5 accent-[#004898]" />
              <span className="text-xs text-[#344054]"><b>Track serial numbers</b> in Stock (displays, codecs, mics). Each unit must be picked by serial when it goes out.</span>
            </label>
            <div className="mt-3">
              <label className="form-label">Low-stock alert at</label>
              <input type="number" min="0" value={form.min_qty} onChange={set('min_qty')} className={num} />
            </div>
          </div>
        )}

        {review && step === 'merge' && <ExistingPicker initial={form.model_no} onPick={merge} onCancel={() => setStep(null)} />}
        {review && (
          <div>
            <label className="form-label">{step === 'reject' ? 'Why is it rejected? *' : 'Note (optional)'}</label>
            <input value={note} onChange={(e) => { setNote(e.target.value); setError(''); }} maxLength={500} className={input}
              placeholder={step === 'reject' ? 'e.g. Not a product we sell; use the HDMI cable item instead' : 'e.g. Price checked with the distributor'} />
          </div>
        )}

        {error && <p className="text-xs font-semibold text-[#DC2626] flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
        {existing && onUseExisting && !review && (
          <div className="rounded-xl border border-[#B3D1F2] bg-[#F5F9FE] p-3 flex items-center gap-3">
            <p className="flex-1 min-w-0 text-xs text-[#475467] truncate"><b className="text-[#172033]">{existing.brand_name} · <span className="font-mono">{existing.model_no}</span></b> · {existing.model_name}</p>
            <button type="button" onClick={() => onUseExisting({ quote_item_id: existing.id, brand_name: existing.brand_name, model_no: existing.model_no, name: existing.model_name })}
              className="btn btn-primary text-xs !py-2 shrink-0"><Link2 className="w-4 h-4" />Use that one</button>
          </div>
        )}
        {review && selfRequest && (
          <p className="text-xs font-semibold text-[#B54708]">You asked for this item, so someone else has to decide it.</p>
        )}

        <div className="pt-3 border-t border-[#E4E7EC] flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
          {review ? (
            <>
              <button type="button" disabled={busy || selfRequest} onClick={() => (step === 'reject' ? reject() : (setStep('reject'), setError('')))}
                className="btn btn-secondary !text-[#B42318] disabled:opacity-50"><XCircle className="w-4 h-4" />{step === 'reject' ? 'Confirm reject' : 'Reject'}</button>
              <button type="button" disabled={busy || selfRequest} onClick={() => setStep('merge')} className="btn btn-secondary disabled:opacity-50"><Link2 className="w-4 h-4" />Already in the list</button>
              <button type="button" disabled={busy || selfRequest || Boolean(creating)} onClick={approve} className="btn btn-primary disabled:opacity-50">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}Approve
              </button>
            </>
          ) : (
            <button type="submit" disabled={busy || Boolean(creating) || !metaLoaded} className="btn btn-primary disabled:opacity-70">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}{busy ? 'Saving…' : direct ? 'Add Item' : 'Send for approval'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
};
