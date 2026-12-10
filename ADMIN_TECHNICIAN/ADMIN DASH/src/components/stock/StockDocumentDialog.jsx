// The forms that move stock. One dialog per document type, sharing a line
// editor: pick an item, then a quantity (or, for serial-tracked items, the
// exact units). The server re-checks everything; this only guides.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PackagePlus, Truck, Wrench, AlertTriangle, RotateCcw, Trash2, Scale, Search, Plus, X, Loader2, CheckCircle2, Undo2 } from 'lucide-react';
import { Modal } from '../quotes/catalogShared';
import { similarNames, exactMatch } from '../quotes/catalogShared';
import {
  fetchStockItems, fetchStockItem, fetchStockVendors, createStockVendor, fetchStockCustomers, fetchStockSites,
  fetchStockTickets, createStockDocument
} from '../../services/stockApiService';
import { istToday, newRequestKey, parseSerials, formatQty } from './stockShared';

// Where each document takes stock from (null = new units arriving).
export const DOC_FORMS = {
  inward: { title: 'Goods In', icon: PackagePlus, from: null, action: 'Record goods in' },
  dc: { title: 'Delivery Challan', icon: Truck, from: 'store', action: 'Create challan' },
  issue: { title: 'Issue Parts to a Ticket', icon: Wrench, from: 'store', action: 'Issue parts' },
  faulty: { title: 'Mark as Faulty', icon: AlertTriangle, from: 'store', action: 'Send for approval' },
  repaired: { title: 'Repaired — Back to Store', icon: RotateCcw, from: 'faulty', action: 'Put back in store' },
  write_off: { title: 'Write Off Faulty Stock', icon: Trash2, from: 'faulty', action: 'Send for approval' },
  correction: { title: 'Count Correction', icon: Scale, from: 'store', action: 'Send for approval' }
};
const AVAILABLE = { store: 'qty_store', faulty: 'qty_faulty' };
const STATE_WORD = { store: 'in store', faulty: 'faulty' };

const input = 'w-full px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10';
const Field = ({ label, children, hint }) => (
  <div className="min-w-0">
    <label className="form-label">{label}</label>
    {children}
    {hint && <p className="text-[11px] text-[#667085] mt-1">{hint}</p>}
  </div>
);

function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// ---- vendor picker with the look-alike check ----
const VendorField = ({ value, onChange }) => {
  const [vendors, setVendors] = useState([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { fetchStockVendors().then(setVendors).catch(() => {}); }, []);
  const matches = useMemo(() => similarNames(name, vendors).slice(0, 5), [name, vendors]);
  const exact = exactMatch(name, vendors);

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const v = await createStockVendor({ name: name.trim(), gstin });
      setVendors((list) => [...list, v].sort((a, b) => a.name.localeCompare(b.name)));
      onChange(v.id);
      setCreating(false);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  if (creating) {
    return (
      <div className="rounded-xl border border-[#FEC84B] bg-[#FFFCF5] p-3 space-y-2">
        <p className="text-[11px] text-[#93370D]"><b>Check the list first.</b> Only add a vendor that isn't there under a slightly different spelling.</p>
        <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr] gap-2">
          <input autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(''); }} placeholder="Vendor name, e.g. Redington India" className={input} />
          <input value={gstin} onChange={(e) => setGstin(e.target.value)} placeholder="GSTIN (optional)" className={`${input} font-mono`} />
        </div>
        {matches.length > 0 && (
          <div className="flex flex-wrap gap-1.5 items-center">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#B54708]">{exact ? 'Already exists' : 'Looks similar'}</span>
            {matches.map((m) => (
              <button key={m.id} type="button" onClick={() => { onChange(m.id); setCreating(false); }}
                className="text-xs font-semibold bg-white border border-[#E4E7EC] hover:border-[#004898] rounded-lg px-2 py-1">Use “{m.name}”</button>
            ))}
          </div>
        )}
        {error && <p className="text-[11px] font-semibold text-[#B42318]">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={() => setCreating(false)} className="btn btn-secondary text-xs">Cancel</button>
          <button type="button" onClick={create} disabled={busy || !name.trim() || Boolean(exact)} className="btn btn-primary text-xs disabled:opacity-50">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}Add vendor
          </button>
        </div>
      </div>
    );
  }
  return (
    <select value={value} onChange={(e) => (e.target.value === '__new' ? (setCreating(true), setName('')) : onChange(e.target.value))} className={`${input} font-semibold`}>
      <option value="">Choose a vendor…</option>
      {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}{v.gstin ? ` · ${v.gstin}` : ''}</option>)}
      <option value="__new">+ New vendor…</option>
    </select>
  );
};

// ---- customer (master or one-off) and site ----
const CustomerField = ({ customer, onChange }) => {
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  const term = useDebounced(q);
  useEffect(() => {
    if (customer) return;
    let alive = true;
    fetchStockCustomers(term).then((rows) => { if (alive) setList(rows); }).catch(() => {});
    return () => { alive = false; };
  }, [term, customer]);
  if (customer) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-[#B3D1F2] bg-[#F5F9FE]">
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#172033] truncate">{customer.name}</p>
          <p className="text-[11px] text-[#667085]">{customer.id ? 'From the customer list' : 'One-off customer (not in the customer list)'}</p>
        </div>
        <button type="button" onClick={() => { onChange(null); setQ(''); }} className="p-1 rounded text-[#667085] hover:text-[#B42318]" title="Change customer"><X className="w-4 h-4" /></button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the customer list, or type a name" className={input} />
      <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E4E7EC] divide-y divide-[#F2F4F7] bg-white">
        {list.map((c) => (
          <button key={c.id} type="button" onClick={() => onChange({ id: c.id, name: c.name })}
            className="w-full text-left px-3 py-2 text-xs hover:bg-[#EFF5FC] flex justify-between gap-2">
            <span className="font-semibold text-[#172033] truncate">{c.name}</span><span className="text-[#98A2B3] shrink-0">{c.city || ''}</span>
          </button>
        ))}
        {q.trim() && (
          <button type="button" onClick={() => onChange({ id: null, name: q.trim() })}
            className="w-full text-left px-3 py-2 text-xs font-bold text-[#004898] hover:bg-[#EFF5FC]">
            Use “{q.trim()}” as a one-off customer
          </button>
        )}
        {!list.length && !q.trim() && <p className="px-3 py-2 text-xs text-[#98A2B3]">No customers found.</p>}
      </div>
    </div>
  );
};

// ---- ticket and its technician ----
const TicketField = ({ ticket, technicianId, onTicket, onTechnician }) => {
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const term = useDebounced(q);
  useEffect(() => {
    if (ticket) return;
    let alive = true;
    setLoading(true);
    fetchStockTickets(term).then((rows) => { if (alive) setList(rows); }).catch(() => {}).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [term, ticket]);
  if (ticket) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="flex items-start justify-between gap-2 px-3 py-2 rounded-lg border border-[#D9D6FE] bg-[#F9F8FF]">
          <div className="min-w-0">
            <p className="text-sm font-bold text-[#172033] font-mono">{ticket.ticket_number || 'Ticket'}</p>
            <p className="text-[11px] text-[#475467] truncate">{ticket.issue_title}</p>
            <p className="text-[11px] text-[#98A2B3] truncate">{[ticket.customer_org, ticket.facility_location].filter(Boolean).join(' · ')}</p>
          </div>
          <button type="button" onClick={() => onTicket(null)} className="p-1 rounded text-[#667085] hover:text-[#B42318]" title="Change ticket"><X className="w-4 h-4" /></button>
        </div>
        <Field label="Give to technician *">
          {ticket.technicians.length ? (
            <select value={technicianId} onChange={(e) => onTechnician(e.target.value)} className={`${input} font-semibold`}>
              {ticket.technicians.map((t) => <option key={t.id} value={t.id}>{t.name}{t.primary ? ' (primary)' : ''}</option>)}
            </select>
          ) : <p className="text-xs font-semibold text-[#B42318] py-2">No technician is assigned to this ticket yet. Assign one first.</p>}
        </Field>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ticket no, title or customer" className={input} />
      <div className="max-h-48 overflow-y-auto rounded-lg border border-[#E4E7EC] divide-y divide-[#F2F4F7] bg-white">
        {loading && !list.length ? <p className="px-3 py-2 text-xs text-[#98A2B3]">Loading tickets…</p>
          : !list.length ? <p className="px-3 py-2 text-xs text-[#98A2B3]">No open tickets match.</p>
            : list.map((t) => (
              <button key={t.id} type="button" onClick={() => { onTicket(t); onTechnician(t.technicians[0]?.id || ''); }}
                className="w-full text-left px-3 py-2 hover:bg-[#F4F3FF]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold font-mono text-[#172033]">{t.ticket_number || '—'}</span>
                  <span className="text-[10px] font-bold uppercase text-[#667085]">{String(t.status || '').replace(/_/g, ' ')}</span>
                </div>
                <p className="text-[11px] text-[#475467] truncate">{t.issue_title}</p>
                <p className="text-[11px] text-[#98A2B3] truncate">{[t.customer_org, t.technicians.map((x) => x.name).join(', ') || 'No technician yet'].filter(Boolean).join(' · ')}</p>
              </button>
            ))}
      </div>
    </div>
  );
};

// ---- lines ----
const ItemSearch = ({ from, onPick, exclude }) => {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef(null);
  const term = useDebounced(q);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    fetchStockItems({ search: term, status: from === 'faulty' ? 'faulty' : undefined, limit: 10 })
      .then((d) => { if (alive) setRows(d.rows); }).catch(() => {});
    return () => { alive = false; };
  }, [term, open, from]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  // The list closes a moment after blur (so a click on it still lands);
  // coming back before then must cancel that close.
  const show = () => { clearTimeout(closeTimer.current); setOpen(true); };
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input value={q} onFocus={show} onBlur={() => { closeTimer.current = setTimeout(() => setOpen(false), 150); }}
        onChange={(e) => { setQ(e.target.value); show(); }}
        placeholder="Add an item: search brand, model no or name" className={`${input} pl-9`} />
      {open && (
        <div className="absolute z-10 left-0 right-0 mt-1 max-h-64 overflow-y-auto rounded-xl border border-[#E4E7EC] bg-white shadow-lg divide-y divide-[#F2F4F7]">
          {rows.length === 0 ? <p className="px-3 py-3 text-xs text-[#98A2B3]">No items match.</p> : rows.map((it) => {
            const avail = from ? it[AVAILABLE[from]] : null;
            const used = exclude.has(it.id);
            return (
              <button key={it.id} type="button" disabled={used || (from && avail === 0)} onMouseDown={(e) => e.preventDefault()}
                onClick={() => { onPick(it); setQ(''); setOpen(false); }}
                className="w-full text-left px-3 py-2 hover:bg-[#EFF5FC] disabled:opacity-40 disabled:hover:bg-white flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-[#172033] truncate">{it.brand_name} · {it.model_no}</span>
                  <span className="block text-[11px] text-[#667085] truncate">{it.name}{it.serialised ? ' · serial-tracked' : ''}</span>
                </span>
                <span className="text-[11px] font-semibold text-[#475467] shrink-0">{used ? 'Added' : from ? `${formatQty(avail)} ${STATE_WORD[from]}` : `${formatQty(it.qty_store)} in store`}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

// Serial chips for units that already exist (pick which ones move).
const SerialPicker = ({ itemId, from, selected, onChange }) => {
  const [serials, setSerials] = useState(null);
  useEffect(() => {
    let alive = true;
    fetchStockItem(itemId).then((d) => { if (alive) setSerials(d.serials.filter((s) => s.state === from).map((s) => s.serial)); }).catch(() => setSerials([]));
    return () => { alive = false; };
  }, [itemId, from]);
  if (!serials) return <p className="text-[11px] text-[#98A2B3]">Loading serial numbers…</p>;
  if (!serials.length) return <p className="text-[11px] text-[#B42318]">No units {STATE_WORD[from]}.</p>;
  const set = new Set(selected);
  return (
    <div className="flex flex-wrap gap-1.5">
      {serials.map((s) => (
        <button key={s} type="button" onClick={() => onChange(set.has(s) ? selected.filter((x) => x !== s) : [...selected, s])}
          className={`font-mono text-[11px] px-2 py-1 rounded-md border ${set.has(s) ? 'bg-[#004898] text-white border-[#004898]' : 'bg-white text-[#344054] border-[#E4E7EC] hover:border-[#004898]'}`}>
          {s}
        </button>
      ))}
    </div>
  );
};

const LineRow = ({ line, from, isNew, withCost, onChange, onRemove }) => {
  const it = line.item;
  const avail = from ? it[AVAILABLE[from]] : null;
  const typed = parseSerials(line.serialText);
  return (
    <div className="rounded-xl border border-[#E4E7EC] p-3 space-y-2.5 bg-white">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#172033] truncate">{it.brand_name} · {it.model_no}</p>
          <p className="text-[11px] text-[#667085] truncate">{it.name}{from ? ` · ${formatQty(avail)} ${STATE_WORD[from]}` : ''}</p>
        </div>
        <button type="button" onClick={onRemove} className="p-1 rounded text-[#98A2B3] hover:text-[#B42318]" title="Remove line"><X className="w-4 h-4" /></button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
        <Field label="Qty">
          {it.serialised
            ? <div className={`${input} bg-[#F8FAFC] font-bold`}>{isNew ? typed.length : line.serials.length}</div>
            : <input type="number" min="1" max={avail ?? undefined} value={line.qty} onChange={(e) => onChange({ qty: e.target.value })} className={`${input} font-bold`} />}
        </Field>
        {withCost && (
          <Field label="Unit cost (₹) *">
            <input type="number" min="0" step="0.01" value={line.unit_cost} onChange={(e) => onChange({ unit_cost: e.target.value })} className={`${input} text-right`} placeholder="0" />
          </Field>
        )}
      </div>
      {it.serialised && (isNew ? (
        <Field label="Serial numbers *" hint="One per line, or separated by commas. The quantity follows the count.">
          <textarea rows={Math.min(6, Math.max(2, typed.length + 1))} value={line.serialText} onChange={(e) => onChange({ serialText: e.target.value })}
            className={`${input} font-mono text-xs`} placeholder={'SN0001\nSN0002'} />
        </Field>
      ) : (
        <Field label="Which units? *">
          <SerialPicker itemId={it.id} from={from} selected={line.serials} onChange={(serials) => onChange({ serials })} />
        </Field>
      ))}
    </div>
  );
};

let keySeq = 0;

export const StockDocumentDialog = ({ type, onClose, onSaved, showToast }) => {
  const form = DOC_FORMS[type];
  const requestKey = useRef(newRequestKey());
  const [docDate, setDocDate] = useState(istToday());
  const [vendorId, setVendorId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [customer, setCustomer] = useState(null);
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState('');
  const [siteText, setSiteText] = useState('');
  const [po, setPo] = useState('');
  const [returnable, setReturnable] = useState(false);
  const [returnBy, setReturnBy] = useState('');
  const [ticket, setTicket] = useState(null);
  const [technicianId, setTechnicianId] = useState('');
  const [direction, setDirection] = useState(-1);
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const from = type === 'correction' ? (direction === 1 ? null : 'store') : form.from;
  const isNew = from === null;
  const withCost = type === 'inward';

  useEffect(() => {
    setSites([]); setSiteId('');
    if (!customer?.id) return;
    fetchStockSites(customer.id).then(setSites).catch(() => {});
  }, [customer]);
  // Changing a correction's direction changes which units are valid.
  useEffect(() => { setLines([]); }, [direction]);

  const addItem = (item) => setLines((ls) => [...ls, { key: ++keySeq, item, qty: 1, unit_cost: '', serialText: '', serials: [] }]);
  const exclude = useMemo(() => new Set(lines.map((l) => l.item.id)), [lines]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!lines.length) return setError('Add at least one item');
    const body = { doc_type: type, request_key: requestKey.current, doc_date: docDate, notes };
    if (type === 'inward') Object.assign(body, { vendor_id: vendorId, vendor_invoice_no: invoiceNo, vendor_invoice_date: invoiceDate || null });
    if (type === 'dc') {
      if (!customer) return setError('Choose or type a customer');
      Object.assign(body, {
        customer_id: customer.id, customer_name: customer.name, location_id: siteId || null, site: siteId ? null : siteText,
        po_reference: po, returnable, return_by: returnable ? returnBy || null : null
      });
    }
    if (type === 'issue') {
      if (!ticket) return setError('Choose the ticket');
      Object.assign(body, { service_request_id: ticket.id, technician_id: technicianId });
    }
    if (['faulty', 'write_off', 'correction', 'repaired'].includes(type)) body.reason = reason;
    if (type === 'correction') body.direction = direction;
    body.lines = lines.map((l) => {
      const serials = l.item.serialised ? (isNew ? parseSerials(l.serialText) : l.serials) : [];
      return { item_id: l.item.id, qty: l.item.serialised ? serials.length : Number(l.qty), unit_cost: withCost ? l.unit_cost : undefined, serials };
    });
    setBusy(true);
    try {
      const doc = await createStockDocument(body);
      showToast(doc.status === 'pending' ? `${doc.doc_no} sent to the Super Admin for approval` : `${doc.doc_no} saved`, 'success');
      onSaved(doc);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={form.title} icon={form.icon} onClose={onClose} busy={busy} wide>
      <form onSubmit={submit} className="p-6 space-y-5 overflow-y-auto">
        {type === 'inward' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2"><Field label="Vendor *"><VendorField value={vendorId} onChange={setVendorId} /></Field></div>
            <Field label="Vendor invoice no *"><input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} className={`${input} font-mono`} placeholder="RIL/BLR/88213" /></Field>
            <Field label="Invoice date"><input type="date" value={invoiceDate} max={istToday()} onChange={(e) => setInvoiceDate(e.target.value)} className={input} /></Field>
          </div>
        )}
        {type === 'dc' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Customer *"><CustomerField customer={customer} onChange={setCustomer} /></Field>
              <div className="space-y-3">
                <Field label="Site">
                  {sites.length ? (
                    <select value={siteId} onChange={(e) => setSiteId(e.target.value)} className={input}>
                      <option value="">No specific site</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.area || s.city ? ` · ${[s.area, s.city].filter(Boolean).join(', ')}` : ''}</option>)}
                    </select>
                  ) : <input value={siteText} onChange={(e) => setSiteText(e.target.value)} className={input} placeholder="e.g. Whitefield, Tower B" />}
                </Field>
                <Field label="Client PO"><input value={po} onChange={(e) => setPo(e.target.value)} className={`${input} font-mono`} placeholder="Optional" /></Field>
              </div>
            </div>
            <label className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${returnable ? 'border-[#FEDF89] bg-[#FFFAEB]' : 'border-[#E4E7EC]'}`}>
              <input type="checkbox" checked={returnable} onChange={(e) => setReturnable(e.target.checked)} className="mt-0.5 accent-[#B54708]" />
              <span className="text-xs text-[#344054]"><b>Returnable (demo)</b> — the goods go out and are expected back. They count as <b>Out</b>, not sold, until returned or kept.</span>
            </label>
            {returnable && <div className="max-w-xs"><Field label="Expected back by"><input type="date" value={returnBy} min={istToday()} onChange={(e) => setReturnBy(e.target.value)} className={input} /></Field></div>}
          </div>
        )}
        {type === 'issue' && <Field label="Ticket *"><TicketField ticket={ticket} technicianId={technicianId} onTicket={setTicket} onTechnician={setTechnicianId} /></Field>}
        {type === 'correction' && (
          <div className="flex gap-2">
            {[[-1, 'Fewer than recorded', 'Remove from stock'], [1, 'More than recorded', 'Add to stock']].map(([d, title, sub]) => (
              <button key={d} type="button" onClick={() => setDirection(d)}
                className={`flex-1 text-left rounded-xl border p-3 ${direction === d ? 'border-[#004898] bg-[#EFF5FC]' : 'border-[#E4E7EC] hover:border-[#B3D1F2]'}`}>
                <p className="text-sm font-bold text-[#172033]">{title}</p><p className="text-[11px] text-[#667085]">{sub}</p>
              </button>
            ))}
          </div>
        )}
        {['faulty', 'write_off', 'correction', 'repaired'].includes(type) && (
          <Field label={type === 'repaired' ? 'What was done' : 'Reason *'}>
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={input}
              placeholder={type === 'faulty' ? 'e.g. Casing cracked in transit' : type === 'repaired' ? 'Optional, e.g. Replaced by vendor under RMA' : 'e.g. Monthly count found one short'} />
          </Field>
        )}
        {['faulty', 'write_off', 'correction'].includes(type) && (
          <p className="flex items-start gap-2 text-[11px] text-[#93370D] bg-[#FFFAEB] border border-[#FEDF89] rounded-lg px-3 py-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />Nothing moves until the Super Admin approves this request.
          </p>
        )}

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#667085]">Items</p>
            <p className="text-[11px] text-[#98A2B3]">{lines.length} line{lines.length === 1 ? '' : 's'}</p>
          </div>
          {lines.map((l) => (
            <LineRow key={l.key} line={l} from={from} isNew={isNew} withCost={withCost}
              onChange={(patch) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, ...patch } : x)))}
              onRemove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
          ))}
          <ItemSearch from={from} onPick={addItem} exclude={exclude} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_200px] gap-3">
          <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} className={input} placeholder="Optional" /></Field>
          <Field label="Date"><input type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} className={input} /></Field>
        </div>

        {error && <p className="text-xs font-semibold text-[#DC2626] flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
        <div className="pt-3 border-t border-[#E4E7EC] flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
          <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-70">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}{busy ? 'Saving…' : form.action}
          </button>
        </div>
      </form>
    </Modal>
  );
};

// ---- settle parts that are out: back to the store, or used / kept ----
// `group` is one issue or returnable DC with its outstanding lines (from /out).
export const SettleDialog = ({ group, onClose, onSaved, showToast }) => {
  const keys = useRef({ return: newRequestKey(), consume: newRequestKey() });
  const demo = group.doc_type === 'dc';
  const usedWord = demo ? 'Kept (sold)' : 'Used at site';
  const [plan, setPlan] = useState(() => Object.fromEntries(group.lines.map((l) => [l.item_id,
    l.serialised ? { serials: Object.fromEntries(l.serials_out.map((s) => [s, 'out'])) } : { ret: '', used: '' }])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const linesFor = (what) => group.lines.map((l) => {
    const p = plan[l.item_id];
    if (l.serialised) {
      const serials = Object.entries(p.serials).filter(([, v]) => v === what).map(([s]) => s);
      return serials.length ? { item_id: l.item_id, qty: serials.length, serials } : null;
    }
    const qty = Number(what === 'return' ? p.ret : p.used) || 0;
    return qty > 0 ? { item_id: l.item_id, qty } : null;
  }).filter(Boolean);

  const submit = async () => {
    setError('');
    const ret = linesFor('return');
    const used = linesFor('used');
    for (const l of group.lines) {
      if (!l.serialised) {
        const p = plan[l.item_id];
        if ((Number(p.ret) || 0) + (Number(p.used) || 0) > l.outstanding) return setError(`${l.brand_name} ${l.model_no}: only ${l.outstanding} still out`);
      }
    }
    if (!ret.length && !used.length) return setError('Nothing chosen yet');
    setBusy(true);
    try {
      const done = [];
      if (ret.length) done.push((await createStockDocument({ doc_type: 'return', parent_id: group.id, request_key: keys.current.return, lines: ret })).doc_no);
      if (used.length) done.push((await createStockDocument({ doc_type: 'consume', parent_id: group.id, request_key: keys.current.consume, lines: used.map((l) => ({ ...l, serials: l.serials || [] })) })).doc_no);
      showToast(`${done.join(' and ')} saved`, 'success');
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const seg = (on, tone) => `px-2 py-1 text-[11px] font-bold rounded-md border ${on ? tone : 'bg-white text-[#667085] border-[#E4E7EC] hover:border-[#98A2B3]'}`;
  return (
    <Modal title={demo ? 'Demo goods: back or kept' : 'Parts back from the technician'} icon={Undo2} onClose={onClose} busy={busy} wide>
      <div className="p-6 space-y-4 overflow-y-auto">
        <div className="text-xs text-[#475467] rounded-lg bg-[#F8FAFC] border border-[#E4E7EC] px-3 py-2">
          <b className="font-mono text-[#172033]">{group.doc_no}</b>
          {demo ? ` · ${group.customer_name}` : ` · ${group.ticket_number || 'Ticket'} · ${group.technician_name || ''}`}
        </div>
        {group.lines.map((l) => {
          const p = plan[l.item_id];
          return (
            <div key={l.item_id} className="rounded-xl border border-[#E4E7EC] p-3 space-y-2.5">
              <div className="flex justify-between gap-3">
                <div className="min-w-0"><p className="text-sm font-bold text-[#172033] truncate">{l.brand_name} · {l.model_no}</p><p className="text-[11px] text-[#667085] truncate">{l.item_name}</p></div>
                <span className="text-xs font-bold text-[#5925DC] shrink-0">{l.outstanding} still out</span>
              </div>
              {l.serialised ? (
                <div className="space-y-1.5">
                  {Object.keys(p.serials).map((s) => (
                    <div key={s} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-[#344054]">{s}</span>
                      <div className="flex gap-1">
                        {[['out', 'Still out', 'bg-[#F2F4F7] text-[#344054] border-[#D0D5DD]'], ['return', 'Back to store', 'bg-[#ECFDF3] text-[#027A48] border-[#A6F4C5]'], ['used', usedWord, 'bg-[#EFF5FC] text-[#004898] border-[#B3D1F2]']].map(([v, label, tone]) => (
                          <button key={v} type="button" onClick={() => setPlan((pl) => ({ ...pl, [l.item_id]: { serials: { ...pl[l.item_id].serials, [s]: v } } }))} className={seg(p.serials[s] === v, tone)}>{label}</button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 max-w-sm">
                  <Field label="Back to store"><input type="number" min="0" max={l.outstanding} value={p.ret} onChange={(e) => setPlan((pl) => ({ ...pl, [l.item_id]: { ...pl[l.item_id], ret: e.target.value } }))} className={input} placeholder="0" /></Field>
                  <Field label={usedWord}><input type="number" min="0" max={l.outstanding} value={p.used} onChange={(e) => setPlan((pl) => ({ ...pl, [l.item_id]: { ...pl[l.item_id], used: e.target.value } }))} className={input} placeholder="0" /></Field>
                </div>
              )}
            </div>
          );
        })}
        <p className="text-[11px] text-[#667085]">{demo ? '"Kept" counts the goods as sold to this customer.' : '"Used at site" counts the part as delivered to the ticket\'s customer.'} Anything left as "still out" stays with them.</p>
        {error && <p className="text-xs font-semibold text-[#DC2626] flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" />{error}</p>}
        <div className="pt-3 border-t border-[#E4E7EC] flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
          <button type="button" onClick={submit} disabled={busy} className="btn btn-primary disabled:opacity-70">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}Save
          </button>
        </div>
      </div>
    </Modal>
  );
};
