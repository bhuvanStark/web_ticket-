// Stock Register tabs other than balances: parts out (technicians and demo
// units), outward entries, full history, approvals, Inwards on hold and the
// period report, plus the document view they all open.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search, Loader2, Download, FileText, ChevronLeft, ChevronRight, Undo2, AlertTriangle, CheckCircle2, XCircle, Clock,
  Wrench, Truck, FileSpreadsheet, Printer, X, Pencil, PauseCircle
} from 'lucide-react';
import { Modal } from '../quotes/catalogShared';
import {
  fetchStockOut, fetchStockDocuments, fetchStockDocument, fetchStockTechnicians, decideStockDocument, withdrawStockDocument,
  fetchStockReport
} from '../../services/stockApiService';
import { DOC_TYPES, TONES, STATE_LABEL, docLabel, formatINR, formatQty, formatDay, formatDateTime, formatHeld, istToday } from './stockShared';
import { SettleDialog } from './StockDocumentDialog';
import { downloadCsv, printDeliveryChallan, exportStockReportXlsx } from '../../utils/stockExport';

const input = 'px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10';
const Pill = ({ tone, children, title }) => <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-full border ${TONES[tone]}`}>{children}</span>;
const DocPill = ({ doc }) => <Pill tone={doc.doc_type === 'dc' && doc.returnable ? 'amber' : DOC_TYPES[doc.doc_type]?.tone || 'gray'}>{docLabel(doc)}</Pill>;
const STATUS_TONE = { posted: 'green', pending: 'amber', hold: 'amber', rejected: 'red', withdrawn: 'gray' };
const STATUS_WORD = { posted: 'Posted', pending: 'Waiting for approval', hold: 'On hold: new item waiting', rejected: 'Rejected', withdrawn: 'Withdrawn' };

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const Empty = ({ icon: Icon = FileText, children }) => (
  <div className="py-14 text-center text-sm text-[#667085]"><Icon className="w-9 h-9 text-[#D0D5DD] mx-auto mb-2" />{children}</div>
);

// ---- one document (an Inward on hold can be edited or withdrawn) ----
export const DocumentView = ({ id, office, canWrite, onClose, onEdit, onChanged, showToast }) => {
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetchStockDocument(id).then(setDoc).catch((e) => setError(e.message)); }, [id]);
  const held = doc?.status === 'hold' && doc.doc_type === 'inward';
  const withdraw = async () => {
    if (!window.confirm(`Withdraw ${doc.doc_no}? Nothing was added to stock, and its invoice no can be used again.`)) return;
    setBusy(true);
    try { await withdrawStockDocument(doc.id); showToast?.(`${doc.doc_no} withdrawn`, 'success'); onChanged?.(); onClose(); }
    catch (err) { showToast?.(err.message, 'error'); } finally { setBusy(false); }
  };
  const facts = doc ? [
    doc.vendor_name && ['Vendor', `${doc.vendor_name}${doc.vendor_gstin ? ` · ${doc.vendor_gstin}` : ''}`],
    doc.vendor_invoice_no && ['Vendor invoice', `${doc.vendor_invoice_no}${doc.vendor_invoice_date ? ` · ${formatDay(doc.vendor_invoice_date)}` : ''}`],
    doc.customer_name && ['Customer', doc.customer_name],
    doc.site && ['Site', doc.site],
    doc.po_reference && ['Client PO', doc.po_reference],
    doc.ticket_number && ['Ticket', doc.ticket_number],
    doc.technician_name && ['Technician', doc.technician_name],
    doc.parent_doc_no && ['Settles', doc.parent_doc_no],
    doc.returnable && ['Return by', doc.return_by ? formatDay(doc.return_by) : 'Not set'],
    doc.reason && ['Reason', doc.reason],
    doc.notes && ['Notes', doc.notes],
    ['Recorded by', `${doc.created_by_name || '—'} · ${formatDateTime(doc.created_at)}`],
    doc.decided_by_name && [doc.status === 'rejected' ? 'Rejected by' : 'Approved by', `${doc.decided_by_name} · ${formatDateTime(doc.decided_at)}${doc.decision_note ? ` · “${doc.decision_note}”` : ''}`]
  ].filter(Boolean) : [];
  return (
    <Modal title={doc ? doc.doc_no : 'Document'} icon={FileText} onClose={onClose} wide>
      <div className="p-6 space-y-5 overflow-y-auto">
        {!doc ? <p className="text-sm text-[#667085]">{error || 'Loading…'}</p> : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <DocPill doc={doc} /><Pill tone={STATUS_TONE[doc.status]}>{STATUS_WORD[doc.status]}</Pill>
              <span className="text-xs text-[#667085]">{formatDay(doc.doc_date)}</span>
              {doc.doc_type === 'dc' && doc.status === 'posted' && (
                <button onClick={() => printDeliveryChallan(doc)} className="btn btn-secondary text-xs ml-auto"><Printer className="w-4 h-4" />Challan PDF</button>
              )}
              {held && canWrite && (
                <div className="ml-auto flex gap-2">
                  <button onClick={withdraw} disabled={busy} className="btn btn-secondary text-xs !text-[#B42318]"><XCircle className="w-4 h-4" />Withdraw</button>
                  <button onClick={() => onEdit?.(doc)} disabled={busy} className="btn btn-primary text-xs"><Pencil className="w-4 h-4" />Edit</button>
                </div>
              )}
            </div>
            {held && (
              <p className={`flex items-start gap-2 text-xs rounded-lg px-3 py-2 border ${doc.hold_note ? 'text-[#B42318] bg-[#FEF3F2] border-[#FECDCA]' : 'text-[#93370D] bg-[#FFFAEB] border-[#FEDF89]'}`}>
                <PauseCircle className="w-4 h-4 shrink-0" />
                {doc.hold_note || 'Nothing is in stock from this Inward yet. A new item on it is waiting for the Quotations team or the Super Admin; it posts by itself once that is approved.'}
              </p>
            )}
            <dl className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-1.5 text-xs">
              {facts.map(([k, v]) => <React.Fragment key={k}><dt className="text-[#667085]">{k}</dt><dd className="font-semibold text-[#172033] break-words">{v}</dd></React.Fragment>)}
            </dl>
            <div className="overflow-x-auto border border-[#E4E7EC] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider">
                  <tr><th className="px-3 py-2 text-left">Item</th><th className="px-3 py-2 text-left">Move</th><th className="px-3 py-2 text-right">Qty</th>
                    {office && doc.doc_type === 'inward' && <th className="px-3 py-2 text-right">Unit cost</th>}</tr>
                </thead>
                <tbody className="divide-y divide-[#F2F4F7]">
                  {doc.lines.map((l) => (
                    <tr key={l.line_no}>
                      <td className="px-3 py-2"><p className="font-bold text-[#172033]">{l.brand_name} · <span className="font-mono">{l.model_no}</span></p><p className="text-[11px] text-[#667085]">{l.name}</p>
                        {l.catalog_status === 'pending' && <p className="text-[10px] font-bold text-[#B54708] mt-0.5">New item · waiting for approval</p>}
                        {l.catalog_status === 'rejected' && <p className="text-[10px] font-bold text-[#B42318] mt-0.5">New item · rejected</p>}
                        {l.serials?.length > 0 && <p className="text-[10px] font-mono text-[#475467] mt-0.5">{l.serials.join(', ')}</p>}</td>
                      <td className="px-3 py-2 text-[#475467] whitespace-nowrap">{l.from_state ? STATE_LABEL[l.from_state] : 'New'} → {STATE_LABEL[l.to_state]}</td>
                      <td className="px-3 py-2 text-right font-extrabold tabular-nums">{l.qty}</td>
                      {office && doc.doc_type === 'inward' && <td className="px-3 py-2 text-right tabular-nums">{l.unit_cost == null ? '—' : formatINR(l.unit_cost)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};

// ---- parts out: technicians (tickets) and demo units ----
export const OutTab = ({ canWrite, refreshKey, onChanged, showToast }) => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState('');
  const [technicianId, setTechnicianId] = useState('');
  const [technicians, setTechnicians] = useState([]);
  const [search, setSearch] = useState('');
  const [flag, setFlag] = useState('');
  const [settle, setSettle] = useState(null);
  const term = useDebounced(search);
  useEffect(() => { fetchStockTechnicians().then(setTechnicians).catch(() => {}); }, []);
  const load = useCallback(() => {
    setLoading(true);
    fetchStockOut({ kind, technician_id: technicianId, search: term }).then(setRows).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [kind, technicianId, term, showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);

  // One card per issue / demo DC, its outstanding lines inside.
  const groups = useMemo(() => {
    const map = new Map();
    rows.forEach((r) => {
      if (!map.has(r.id)) map.set(r.id, { ...r, lines: [] });
      map.get(r.id).lines.push(r);
    });
    return [...map.values()].filter((g) => !flag || (flag === 'overdue' ? g.overdue : g.ticket_closed));
  }, [rows, flag]);
  const counts = useMemo(() => ({
    overdue: new Set(rows.filter((r) => r.overdue).map((r) => r.id)).size,
    closed: new Set(rows.filter((r) => r.ticket_closed).map((r) => r.id)).size
  }), [rows]);

  return (
    <div className="space-y-4">
      <div className="card border border-[#E4E7EC] p-4 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ticket, document, customer or technician…" className={`${input} w-full pl-9`} />
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={`${input} text-xs font-semibold`}>
          <option value="">Tickets and demos</option><option value="ticket">Tickets only</option><option value="demo">Demos only</option>
        </select>
        <select value={technicianId} onChange={(e) => setTechnicianId(e.target.value)} className={`${input} text-xs font-semibold max-w-[200px]`}>
          <option value="">All technicians</option>
          {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div className="flex gap-1.5">
          <button onClick={() => setFlag(flag === 'closed' ? '' : 'closed')} className={`px-3 py-1.5 rounded-full text-[11px] font-bold border ${flag === 'closed' ? 'bg-[#B42318] text-white border-[#B42318]' : 'bg-white text-[#B42318] border-[#FECDCA]'}`}>Ticket closed · {counts.closed}</button>
          <button onClick={() => setFlag(flag === 'overdue' ? '' : 'overdue')} className={`px-3 py-1.5 rounded-full text-[11px] font-bold border ${flag === 'overdue' ? 'bg-[#B54708] text-white border-[#B54708]' : 'bg-white text-[#B54708] border-[#FEDF89]'}`}>Overdue · {counts.overdue}</button>
        </div>
      </div>
      {loading && !groups.length ? <div className="py-14 text-center"><Loader2 className="w-6 h-6 animate-spin text-[#004898] inline" /></div>
        : !groups.length ? <div className="card border border-[#E4E7EC]"><Empty icon={Wrench}>{flag || term || kind || technicianId ? 'Nothing out matches these filters.' : 'Nothing is out. Parts issued to tickets and demo units show here until they come back.'}</Empty></div>
          : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {groups.map((g) => (
                <div key={g.id} className={`card border p-4 space-y-3 ${g.ticket_closed || g.overdue ? 'border-[#FECDCA]' : 'border-[#E4E7EC]'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {g.doc_type === 'issue' ? <Pill tone="violet"><Wrench className="w-3 h-3" />{g.ticket_number || 'Ticket'}</Pill> : <Pill tone="amber"><Truck className="w-3 h-3" />Demo</Pill>}
                        {g.ticket_closed && <Pill tone="red" title="The ticket is completed but these parts are still out">Ticket {g.ticket_status}</Pill>}
                        {g.overdue && <Pill tone="amber" title={g.doc_type === 'dc' ? 'Past the expected return date' : 'Out longer than 7 days'}><Clock className="w-3 h-3" />Overdue</Pill>}
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-[#172033] truncate">{g.doc_type === 'issue' ? (g.technician_name || 'Technician') : g.customer_name}</p>
                      <p className="text-[11px] text-[#667085] truncate">{g.doc_type === 'issue' ? [g.issue_title, g.customer_name].filter(Boolean).join(' · ') : `Back by ${g.return_by ? formatDay(g.return_by) : 'not set'}`}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] font-bold uppercase text-[#98A2B3]">Left store</p>
                      <p className="text-xs font-semibold text-[#344054]">{formatDateTime(g.posted_at)}</p>
                      <p className="text-[11px] font-bold text-[#5925DC]">held {formatHeld(g.held_hours)}</p>
                    </div>
                  </div>
                  <div className="divide-y divide-[#F2F4F7] rounded-lg border border-[#F2F4F7]">
                    {g.lines.map((l) => (
                      <div key={l.item_id} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#172033] truncate">{l.brand_name} · <span className="font-mono">{l.model_no}</span></p>
                          <p className="text-[11px] text-[#667085] truncate">{l.item_name}</p>
                          {l.serials_out.length > 0 && <p className="text-[10px] font-mono text-[#475467] truncate">{l.serials_out.join(', ')}</p>}
                        </div>
                        <div className="text-right shrink-0 text-[11px]">
                          <p className="font-extrabold text-[#5925DC] text-sm tabular-nums">{l.outstanding} out</p>
                          {(l.returned > 0 || l.used > 0) && <p className="text-[#98A2B3]">of {l.issued} · {l.returned} back · {l.used} {g.doc_type === 'dc' ? 'kept' : 'used'}</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-[#98A2B3]">{g.doc_no}</span>
                    {canWrite && <button onClick={() => setSettle(g)} className="btn btn-secondary text-xs !py-1.5"><Undo2 className="w-3.5 h-3.5" />{g.doc_type === 'dc' ? 'Back or kept' : 'Return or used'}</button>}
                  </div>
                </div>
              ))}
            </div>
          )}
      {settle && <SettleDialog group={settle} onClose={() => setSettle(null)} showToast={showToast} onSaved={() => { setSettle(null); load(); onChanged(); }} />}
    </div>
  );
};

// ---- documents table (history, challans, approvals share it) ----
const DocumentsTable = ({ rows, loading, emptyText, onOpen, extra }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-xs">
      <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider border-b border-[#E4E7EC]">
        <tr><th className="px-4 py-3 text-left">Document</th><th className="px-3 py-3 text-left">Type</th><th className="px-3 py-3 text-left">Party</th>
          <th className="px-3 py-3 text-right">Lines</th><th className="px-3 py-3 text-right">Qty</th><th className="px-3 py-3 text-left">Recorded by</th>{extra && <th className="px-3 py-3" />}</tr>
      </thead>
      <tbody className="divide-y divide-[#F2F4F7]">
        {loading && !rows.length ? <tr><td colSpan={7} className="p-10 text-center"><Loader2 className="w-5 h-5 animate-spin inline text-[#004898]" /></td></tr>
          : !rows.length ? <tr><td colSpan={7}><Empty>{emptyText}</Empty></td></tr>
            : rows.map((d) => (
              <tr key={d.id} onClick={() => onOpen(d.id)} className="hover:bg-[#F8FAFC] cursor-pointer">
                <td className="px-4 py-3"><p className="font-extrabold font-mono text-[#172033]">{d.doc_no}</p><p className="text-[11px] text-[#98A2B3]">{formatDay(d.doc_date)}</p></td>
                <td className="px-3 py-3"><div className="flex flex-col items-start gap-1"><DocPill doc={d} />{d.status !== 'posted' && <Pill tone={STATUS_TONE[d.status]}>{STATUS_WORD[d.status]}</Pill>}</div></td>
                <td className="px-3 py-3 max-w-[260px]"><p className="font-semibold text-[#344054] truncate">{d.party || '—'}</p>
                  {d.site && <p className="text-[11px] text-[#98A2B3] truncate">{d.site}</p>}
                  {d.po_reference && <p className="text-[11px] text-[#98A2B3] truncate">PO {d.po_reference}</p>}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[#475467]">{d.line_count}</td>
                <td className="px-3 py-3 text-right tabular-nums font-extrabold text-[#172033]">{formatQty(d.total_qty)}</td>
                <td className="px-3 py-3 text-[#475467]"><p className="truncate max-w-[160px]">{d.created_by_name || '—'}</p><p className="text-[11px] text-[#98A2B3]">{formatDateTime(d.created_at)}</p></td>
                {extra && <td className="px-3 py-3 text-right" onClick={(e) => e.stopPropagation()}>{extra(d)}</td>}
              </tr>
            ))}
      </tbody>
    </table>
  </div>
);

const Pager = ({ page, total, size, onPage }) => total > size && (
  <div className="px-4 py-3 border-t border-[#E4E7EC] flex items-center justify-between text-xs text-[#667085]">
    <span>{(page - 1) * size + 1}–{Math.min(page * size, total)} of {total}</span>
    <div className="flex gap-1">
      <button disabled={page <= 1} onClick={() => onPage(page - 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
      <button disabled={page * size >= total} onClick={() => onPage(page + 1)} className="btn btn-secondary !px-2 !py-1 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
    </div>
  </div>
);

const HISTORY_TYPES = [['', 'All types'], ['inward', 'Inward'], ['dc', 'Outward'], ['issue,return,consume', 'Ticket parts'],
  ['faulty,repaired,write_off', 'Faulty & repairs'], ['correction', 'Corrections']];

const docCsvRows = (rows) => [['Document', 'Date', 'Type', 'Status', 'Party', 'Site', 'PO', 'Ticket', 'Technician', 'Vendor invoice', 'Lines', 'Qty', 'Recorded by', 'Recorded at'],
  ...rows.map((d) => [d.doc_no, d.doc_date, docLabel(d), STATUS_WORD[d.status], d.party, d.site, d.po_reference, d.ticket_number, d.technician_name,
    d.vendor_invoice_no, d.line_count, d.total_qty, d.created_by_name, d.created_at])];

// ---- full history ----
export const HistoryTab = ({ refreshKey, onOpen, showToast, fixedType, emptyText, title }) => {
  const [type, setType] = useState(fixedType || '');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const term = useDebounced(search);
  const params = { type, status, from, to, search: term };
  const load = useCallback(() => {
    setLoading(true);
    fetchStockDocuments({ type, status, from, to, search: term, page, limit: 50 }).then(setData).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [type, status, from, to, term, page, showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => { setPage(1); }, [type, status, from, to, term]);
  const exportCsv = async () => {
    const all = await fetchStockDocuments({ ...params, limit: 200 });
    downloadCsv(docCsvRows(all.rows), `Tasktel_Stock_${fixedType === 'dc' ? 'Outward' : 'History'}_${istToday()}.csv`);
    if (all.total > all.rows.length) showToast(`Exported the latest ${all.rows.length} of ${all.total} — narrow the dates for the rest`, 'info');
  };
  return (
    <div className="card border border-[#E4E7EC] overflow-hidden">
      <div className="p-4 border-b border-[#E4E7EC] flex flex-wrap items-center gap-2">
        {title && <p className="text-sm font-extrabold text-[#172033] mr-2">{title}</p>}
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search document, invoice, customer, ticket, item or serial…" className={`${input} w-full pl-9`} />
        </div>
        {!fixedType && (
          <select value={type} onChange={(e) => setType(e.target.value)} className={`${input} text-xs font-semibold`}>
            {HISTORY_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
        {!fixedType && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${input} text-xs font-semibold`}>
            <option value="">Any status</option><option value="posted">Posted</option><option value="pending">Waiting for approval</option><option value="hold">On hold</option>
            <option value="rejected">Rejected</option><option value="withdrawn">Withdrawn</option>
          </select>
        )}
        <div className="flex items-center gap-1.5 text-xs text-[#667085]">
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${input} text-xs`} aria-label="From date" />
          <span>to</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${input} text-xs`} aria-label="To date" />
          {(from || to) && <button onClick={() => { setFrom(''); setTo(''); }} className="p-1 text-[#98A2B3] hover:text-[#B42318]" title="Clear dates"><X className="w-4 h-4" /></button>}
        </div>
        <button onClick={exportCsv} className="btn btn-secondary text-xs"><Download className="w-4 h-4" />CSV</button>
      </div>
      <DocumentsTable rows={data.rows} loading={loading} onOpen={onOpen}
        emptyText={emptyText || 'No documents match these filters.'}
        extra={fixedType === 'dc' ? (d) => (
          <button onClick={async () => { try { printDeliveryChallan(await fetchStockDocument(d.id)); } catch (e) { showToast(e.message, 'error'); } }}
            className="btn btn-secondary text-[11px] !py-1 !px-2"><Printer className="w-3.5 h-3.5" />PDF</button>
        ) : null} />
      <Pager page={page} total={data.total} size={50} onPage={setPage} />
    </div>
  );
};

// ---- Inwards on hold: a new item on them waits for approval ----
export const OnHoldList = ({ canWrite, refreshKey, onOpen, onEdit, showToast }) => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    fetchStockDocuments({ status: 'hold', limit: 100 }).then((d) => setRows(d.rows)).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);
  const edit = async (d) => { try { onEdit(await fetchStockDocument(d.id)); } catch (e) { showToast(e.message, 'error'); } };
  if (!loading && !rows.length) return null;
  return (
    <div className="card border border-[#E4E7EC] overflow-hidden">
      <div className="p-4 border-b border-[#E4E7EC]">
        <p className="text-sm font-extrabold text-[#172033] flex items-center gap-2"><PauseCircle className="w-4 h-4 text-[#B54708]" />Inwards on hold</p>
        <p className="text-xs text-[#667085]">Nothing from these is in stock yet. Each posts by itself once its new item is approved{canWrite ? '; edit one to drop or replace that item and post the rest now' : ''}.</p>
      </div>
      <DocumentsTable rows={rows} loading={loading} onOpen={onOpen} emptyText="No Inward is on hold."
        extra={(d) => (
          <div className="flex flex-col items-end gap-1">
            {d.hold_note && <span className="text-[10px] font-bold text-[#B42318] max-w-[220px] truncate" title={d.hold_note}>{d.hold_note}</span>}
            {canWrite && <button onClick={() => edit(d)} className="btn btn-secondary text-[11px] !py-1 !px-2.5"><Pencil className="w-3.5 h-3.5" />Edit</button>}
          </div>
        )} />
    </div>
  );
};

// ---- approvals: Super Admin decides, the Store Manager can withdraw ----
export const ApprovalsTab = ({ mode, userId, refreshKey, onChanged, onOpen, showToast }) => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    fetchStockDocuments({ status: 'pending', limit: 100 }).then((d) => setRows(d.rows)).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const decide = async (decision) => {
    setBusy(true);
    try {
      await decideStockDocument(deciding.id, decision, note);
      showToast(decision === 'approve' ? `${deciding.doc_no} approved — stock updated` : `${deciding.doc_no} rejected`, 'success');
      setDeciding(null); setNote(''); load(); onChanged();
    } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); }
  };
  const withdraw = async (d) => {
    try { await withdrawStockDocument(d.id); showToast(`${d.doc_no} withdrawn`, 'success'); load(); onChanged(); } catch (err) { showToast(err.message, 'error'); }
  };

  return (
    <div className="card border border-[#E4E7EC] overflow-hidden">
      <div className="p-4 border-b border-[#E4E7EC]">
        <p className="text-sm font-extrabold text-[#172033]">Waiting for approval</p>
        <p className="text-xs text-[#667085]">Faulty stock, write-offs and count corrections move nothing until {mode === 'viewer' ? 'you approve them' : 'the Super Admin approves them'}.</p>
      </div>
      <DocumentsTable rows={rows} loading={loading} onOpen={onOpen} emptyText="Nothing is waiting for approval."
        extra={(d) => (mode === 'viewer' ? (
          <button onClick={() => { setDeciding(d); setNote(''); }} className="btn btn-primary text-[11px] !py-1 !px-2.5">Review</button>
        ) : d.created_by === userId ? (
          <button onClick={() => withdraw(d)} className="btn btn-secondary text-[11px] !py-1 !px-2.5">Withdraw</button>
        ) : null)} />
      {deciding && (
        <Modal title={`Review ${deciding.doc_no}`} icon={AlertTriangle} onClose={() => setDeciding(null)} busy={busy}>
          <div className="p-6 space-y-4 overflow-y-auto">
            <DocumentSummary id={deciding.id} />
            <div><label className="form-label">Note (optional)</label>
              <input value={note} onChange={(e) => setNote(e.target.value)} className={`${input} w-full`} placeholder="e.g. Checked with the store" /></div>
            <div className="flex justify-end gap-3">
              <button onClick={() => decide('reject')} disabled={busy} className="btn btn-secondary !text-[#B42318]"><XCircle className="w-4 h-4" />Reject</button>
              <button onClick={() => decide('approve')} disabled={busy} className="btn btn-primary"><CheckCircle2 className="w-4 h-4" />Approve</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

const DocumentSummary = ({ id }) => {
  const [doc, setDoc] = useState(null);
  useEffect(() => { fetchStockDocument(id).then(setDoc).catch(() => {}); }, [id]);
  if (!doc) return <p className="text-sm text-[#667085]">Loading…</p>;
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap gap-2 items-center"><DocPill doc={doc} />{doc.doc_type === 'correction' && <Pill tone="gray">{doc.direction === 1 ? 'Add to stock' : 'Remove from stock'}</Pill>}</div>
      <p className="text-[#344054]"><b>Reason:</b> {doc.reason}</p>
      <p className="text-[#667085]">Raised by {doc.created_by_name} · {formatDateTime(doc.created_at)}</p>
      <ul className="rounded-lg border border-[#E4E7EC] divide-y divide-[#F2F4F7]">
        {doc.lines.map((l) => (
          <li key={l.line_no} className="px-3 py-2 flex justify-between gap-3">
            <span className="min-w-0"><b>{l.brand_name} · {l.model_no}</b><span className="block text-[#667085] truncate">{l.name}</span>
              {l.serials?.length > 0 && <span className="block font-mono text-[10px] text-[#475467]">{l.serials.join(', ')}</span>}</span>
            <span className="font-extrabold tabular-nums shrink-0">{l.qty}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

// ---- period report (defaults to this week, Monday to today) ----
const mondayOf = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const REPORT_COLS = [['Opening', 'opening'], ['Inward', 'goods_in'], ['Sold', 'sold'], ['Used', 'used'], ['Out', 'issued'], ['Back', 'returned'],
  ['Faulty', 'faulty'], ['Repaired', 'repaired'], ['Correct.', 'adjusted'], ['Closing', 'closing']];

export const ReportTab = ({ office, refreshKey, showToast }) => {
  const [from, setFrom] = useState(() => mondayOf(istToday()));
  const [to, setTo] = useState(istToday);
  const [view, setView] = useState('brands');
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!from || !to || from > to) return;
    setLoading(true);
    fetchStockReport({ from, to }).then(setReport).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [from, to, refreshKey, showToast]);
  const rows = report ? (view === 'brands' ? report.brands : report.items) : [];
  const preset = (days) => { const t = istToday(); setTo(t); setFrom(days === 'week' ? mondayOf(t) : `${t.slice(0, 8)}01`); };
  return (
    <div className="card border border-[#E4E7EC] overflow-hidden">
      <div className="p-4 border-b border-[#E4E7EC] flex flex-wrap items-center gap-2">
        <div className="flex gap-1">
          <button onClick={() => preset('week')} className="btn btn-secondary text-xs !py-1.5">This week</button>
          <button onClick={() => preset('month')} className="btn btn-secondary text-xs !py-1.5">This month</button>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-[#667085]">
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={`${input} text-xs`} aria-label="From date" />
          <span>to</span>
          <input type="date" value={to} min={from} max={istToday()} onChange={(e) => setTo(e.target.value)} className={`${input} text-xs`} aria-label="To date" />
        </div>
        <div className="flex bg-[#F2F4F7] rounded-lg p-0.5 ml-auto">
          {[['brands', 'By brand'], ['items', 'By item']].map(([v, l]) => (
            <button key={v} onClick={() => setView(v)} className={`px-3 py-1 rounded-md text-[11px] font-bold ${view === v ? 'bg-white text-[#004898] shadow-xs' : 'text-[#667085]'}`}>{l}</button>
          ))}
        </div>
        <button disabled={!report} onClick={() => exportStockReportXlsx(report, { withValue: office }).catch((e) => showToast(e.message, 'error'))} className="btn btn-secondary text-xs"><FileSpreadsheet className="w-4 h-4" />Excel</button>
      </div>
      <p className="px-4 pt-3 text-[11px] text-[#667085]">Store quantities, {formatDay(from)} to {formatDay(to)} (India time). Opening + in − out = closing. "Out" is parts issued to tickets and demo units; "Back" is what returned.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-[#667085] uppercase text-[10px] font-bold tracking-wider border-b border-[#E4E7EC]">
            <tr><th className="px-4 py-3 text-left">{view === 'brands' ? 'Brand' : 'Item'}</th>
              {REPORT_COLS.map(([l]) => <th key={l} className="px-2.5 py-3 text-right">{l}</th>)}
              {office && <th className="px-3 py-3 text-right">Value</th>}</tr>
          </thead>
          <tbody className="divide-y divide-[#F2F4F7]">
            {loading && !rows.length ? <tr><td colSpan={13} className="p-10 text-center"><Loader2 className="w-5 h-5 animate-spin inline text-[#004898]" /></td></tr>
              : !rows.length ? <tr><td colSpan={13}><Empty icon={FileSpreadsheet}>No items yet.</Empty></td></tr>
                : rows.map((r) => (
                  <tr key={r.id || r.brand_name}>
                    <td className="px-4 py-2.5">{view === 'brands'
                      ? <><p className="font-bold text-[#172033]">{r.brand_name}</p><p className="text-[11px] text-[#98A2B3]">{r.items} item{r.items === 1 ? '' : 's'}</p></>
                      : <><p className="font-bold text-[#172033]">{r.brand_name} · <span className="font-mono">{r.model_no}</span></p><p className="text-[11px] text-[#98A2B3] truncate max-w-[240px]">{r.name}</p></>}</td>
                    {REPORT_COLS.map(([, k]) => (
                      <td key={k} className={`px-2.5 py-2.5 text-right tabular-nums ${k === 'closing' || k === 'opening' ? 'font-extrabold text-[#172033]' : r[k] ? 'text-[#344054]' : 'text-[#D0D5DD]'}`}>{formatQty(r[k])}</td>
                    ))}
                    {office && <td className="px-3 py-2.5 text-right tabular-nums text-[#344054]">{formatINR(r.value)}</td>}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
