// New items asked for from Stock, waiting for a Quote Manager or the Super
// Admin. Shown in Stock (to everyone there) and on the Quotations Items page.
// "Recently decided" shows what happened to earlier requests.
import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, PackagePlus, CheckCircle2, XCircle, Link2, Clock, Inbox } from 'lucide-react';
import { fetchItemRequests, fetchItemRequestAccess } from '../../services/itemRequestApiService';
import { ItemRequestForm } from './ItemRequestForm';

const STATUS = {
  pending: { label: 'Waiting', tone: 'bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]', icon: Clock },
  approved: { label: 'Approved', tone: 'bg-[#ECFDF3] text-[#027A48] border-[#A6F4C5]', icon: CheckCircle2 },
  merged: { label: 'Already in list', tone: 'bg-[#EFF5FC] text-[#004898] border-[#B3D1F2]', icon: Link2 },
  rejected: { label: 'Rejected', tone: 'bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]', icon: XCircle }
};
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—');

export const PendingItemsPanel = ({ refreshKey = 0, onChanged, showToast, children }) => {
  const [view, setView] = useState('pending');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [access, setAccess] = useState(null);
  const [reviewing, setReviewing] = useState(null);

  useEffect(() => { fetchItemRequestAccess().then(setAccess).catch(() => setAccess({ canDecide: false })); }, []);
  const load = useCallback(() => {
    setLoading(true);
    fetchItemRequests(view).then(setRows).catch((e) => showToast(e.message, 'error')).finally(() => setLoading(false));
  }, [view, showToast]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const canDecide = Boolean(access?.canDecide);
  return (
    <div className="space-y-4">
      <div className="card border border-[#E4E7EC] overflow-hidden">
        <div className="p-4 border-b border-[#E4E7EC] flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-extrabold text-[#172033] flex items-center gap-2"><PackagePlus className="w-4 h-4 text-[#004898]" />New items from Stock</p>
            <p className="text-xs text-[#667085]">{canDecide
              ? 'Check each one, add the price, and approve it into the item list, point it at an item already there, or reject it.'
              : 'Items the store asked for. The Quotations team or the Super Admin approves them into the shared item list.'}</p>
          </div>
          <div className="flex gap-1 bg-[#F2F4F7] rounded-lg p-0.5">
            {[['pending', 'Waiting'], ['decided', 'Recently decided']].map(([v, l]) => (
              <button key={v} onClick={() => setView(v)} className={`px-3 py-1 rounded-md text-[11px] font-bold ${view === v ? 'bg-white text-[#172033] shadow-xs' : 'text-[#667085]'}`}>{l}</button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] text-[#667085] uppercase text-[10px] font-bold tracking-wider border-b border-[#E4E7EC]">
              <tr><th className="px-4 py-3 text-left">Item</th><th className="px-3 py-3 text-left">Asked by</th><th className="px-3 py-3 text-left">{view === 'pending' ? 'Waiting on it' : 'Decision'}</th><th className="px-3 py-3" /></tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {loading && !rows.length ? <tr><td colSpan={4} className="p-10 text-center"><Loader2 className="w-5 h-5 animate-spin inline text-[#004898]" /></td></tr>
                : !rows.length ? (
                  <tr><td colSpan={4} className="py-12 text-center text-sm text-[#667085]"><Inbox className="w-9 h-9 text-[#D0D5DD] mx-auto mb-2" />
                    {view === 'pending' ? 'No new items are waiting.' : 'Nothing decided yet.'}</td></tr>
                ) : rows.map((r) => {
                  const st = STATUS[r.status];
                  const Icon = st.icon;
                  return (
                    <tr key={r.id} className="align-top">
                      <td className="px-4 py-3">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-[#98A2B3]">
                          {r.group_name}{r.new_group ? ' (new brand)' : ''} · {r.category_name}{r.new_category ? ' (new category)' : ''}
                        </p>
                        <p className="font-extrabold text-[13px] text-[#172033] font-mono">{r.model_no}</p>
                        <p className="text-[11px] text-[#667085]">{r.model_name}</p>
                      </td>
                      <td className="px-3 py-3 text-[#475467]"><p className="font-semibold">{r.requested_by_name}</p><p className="text-[11px] text-[#98A2B3]">{when(r.created_at)}</p></td>
                      <td className="px-3 py-3 max-w-[280px]">
                        {view === 'pending' ? (
                          r.documents?.length ? <p className="text-[#B54708] font-semibold">{r.documents.map((d) => d.doc_no).join(', ')} on hold</p> : <p className="text-[#98A2B3]">—</p>
                        ) : (
                          <>
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${st.tone}`}><Icon className="w-3 h-3" />{st.label}</span>
                            {r.status === 'merged' && r.result_model_no && <p className="text-[11px] text-[#475467] mt-1">→ {r.result_brand} {r.result_model_no}</p>}
                            <p className="text-[11px] text-[#98A2B3] mt-1">{r.decided_by_name} · {when(r.decided_at)}</p>
                            {r.decision_note && <p className="text-[11px] text-[#475467] mt-0.5 break-words">“{r.decision_note}”</p>}
                          </>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {view === 'pending' && canDecide && (
                          <button onClick={() => setReviewing(r)} className="btn btn-primary text-[11px] !py-1 !px-2.5">Review</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
      {children}
      {reviewing && (
        <ItemRequestForm mode="review" request={reviewing} selfRequest={reviewing.requested_by === access?.userId}
          onClose={() => setReviewing(null)} showToast={showToast}
          onSaved={() => { setReviewing(null); load(); onChanged?.(); }} />
      )}
    </div>
  );
};
