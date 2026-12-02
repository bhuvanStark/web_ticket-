// Broadcasts → Access (Super Admin only): who besides the Super Admin may use
// the Broadcasts page. Adding someone gives them the whole page (send, read
// receipts, end, remove people, delete) but never this tab. Removing them
// takes effect on their next click (backend middleware/broadcastAuth.js).
import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { UserPlus, Search, X, ShieldCheck, Loader2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { EMPLOYEE_TYPE_LABELS } from './broadcastShared';
import {
  fetchBroadcastSendersInApi, fetchBroadcastSenderCandidatesInApi, addBroadcastSenderInApi, removeBroadcastSenderInApi
} from '../../services/broadcastApiService';

const TYPE_LABELS = { admin: 'Admin', ...EMPLOYEE_TYPE_LABELS };
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const TypeBadge = ({ type }) => (
  <span className="text-[10px] font-bold uppercase tracking-wide text-[#475467] bg-[#F2F4F7] px-1.5 py-0.5 rounded">{TYPE_LABELS[type] || type}</span>
);

const AddPersonDialog = ({ onClose, onAdded }) => {
  const { showToast } = useApp();
  const [people, setPeople] = useState(null);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(null);
  useEffect(() => {
    fetchBroadcastSenderCandidatesInApi().then(setPeople).catch((err) => { showToast(err.message, 'error'); setPeople([]); });
  }, [showToast]);
  const term = search.trim().toLowerCase();
  const shown = (people || []).filter((p) => !p.granted && (!term || `${p.full_name} ${p.location || ''}`.toLowerCase().includes(term)));
  const add = async (p) => {
    setAdding(`${p.employee_type}:${p.id}`);
    try {
      await addBroadcastSenderInApi(p.employee_type, p.id);
      showToast(`${p.full_name} can now use Broadcasts`, 'success');
      onAdded();
    } catch (err) { showToast(err.message, 'error'); setAdding(null); }
  };
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !adding) onClose(); }}>
      <div className="w-full max-w-md rounded-xl bg-white shadow-xl border border-[#E4E7EC] overflow-hidden">
        <div className="p-5 border-b border-[#E4E7EC] flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-[#172033]">Give Broadcasts access</h3>
            <p className="text-xs text-[#667085] mt-0.5">They can send, end and delete broadcasts. Only you manage this list.</p>
          </div>
          <button onClick={onClose} disabled={Boolean(adding)} className="p-1 text-[#667085] hover:text-[#172033] rounded-lg hover:bg-[#F2F4F7]"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search admin or employee…"
              className="w-full pl-9 pr-3 py-2 text-sm border border-[#E4E7EC] rounded-lg outline-none focus:border-[#004898]" />
          </div>
          <div className="max-h-80 overflow-y-auto border border-[#E4E7EC] rounded-lg divide-y divide-[#F2F4F7]">
            {people == null ? (
              <div className="p-4 flex justify-center"><Loader2 className="w-5 h-5 text-[#004898] animate-spin" /></div>
            ) : shown.length === 0 ? (
              <p className="p-4 text-xs text-center text-[#667085]">{term ? 'Nobody matches' : 'Everyone already has access'}</p>
            ) : shown.map((p) => {
              const key = `${p.employee_type}:${p.id}`;
              return (
                <div key={key} className="px-3 py-2 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-bold text-[#172033] truncate">{p.full_name}</div>
                    <div className="flex items-center gap-1.5 mt-0.5"><TypeBadge type={p.employee_type} />{p.location && <span className="text-[11px] text-[#98A2B3] truncate">{p.location}</span>}</div>
                  </div>
                  <button onClick={() => add(p)} disabled={Boolean(adding)}
                    className="shrink-0 text-[11px] font-bold text-[#004898] bg-[#EFF5FC] hover:bg-[#DCEBFB] px-3 py-1.5 rounded-lg disabled:opacity-60 inline-flex items-center gap-1">
                    {adding === key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}Give access
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export const BroadcastAccessPanel = () => {
  const { showToast } = useApp();
  const [senders, setSenders] = useState(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const load = useCallback(async () => {
    try { setSenders(await fetchBroadcastSendersInApi()); } catch (err) { showToast(err.message, 'error'); setSenders([]); }
  }, [showToast]);
  useEffect(() => { load(); }, [load]);

  const remove = async (s) => {
    if (!window.confirm(`Remove Broadcasts access for ${s.full_name}? The page disappears for them right away.`)) return;
    setRemoving(`${s.employee_type}:${s.employee_id}`);
    try {
      await removeBroadcastSenderInApi(s.employee_type, s.employee_id);
      showToast(`${s.full_name} no longer has Broadcasts`, 'success');
      await load();
    } catch (err) { showToast(err.message, 'error'); } finally { setRemoving(null); }
  };

  return (
    <div className="bg-white rounded-2xl border border-[#E4E7EC] overflow-hidden">
      <div className="p-4 border-b border-[#F2F4F7] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold text-[#172033] inline-flex items-center gap-1.5"><ShieldCheck className="w-4 h-4 text-[#004898]" />Who can use Broadcasts</h3>
          <p className="text-xs text-[#667085] mt-0.5">You always can. People here get this page too, except this Access tab.</p>
        </div>
        <button onClick={() => setAdding(true)} className="btn btn-primary text-xs font-bold shadow-sm"><UserPlus className="w-4 h-4" />Add person</button>
      </div>
      {senders == null ? (
        <div className="p-6 text-sm text-[#667085]">Loading…</div>
      ) : senders.length === 0 ? (
        <div className="p-8 text-center text-xs text-[#667085]">Only you can use Broadcasts right now.</div>
      ) : (
        <ul className="divide-y divide-[#F2F4F7]">
          {senders.map((s) => {
            const key = `${s.employee_type}:${s.employee_id}`;
            return (
              <li key={key} className="px-4 py-3 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-[#172033] truncate">{s.full_name || 'Unknown'}</span>
                    <TypeBadge type={s.employee_type} />
                    {!s.is_active && <span className="text-[10px] font-bold text-[#B42318] bg-[#FEF3F2] px-1.5 py-0.5 rounded">Inactive · no access</span>}
                  </div>
                  <div className="text-[11px] text-[#98A2B3] mt-0.5">Added {fmtDate(s.granted_at)}{s.granted_by_name ? ` by ${s.granted_by_name}` : ''}</div>
                </div>
                <button onClick={() => remove(s)} disabled={removing === key}
                  className="shrink-0 text-[11px] font-bold text-[#B42318] bg-white border border-[#FECDCA] hover:bg-[#FEF3F2] px-3 py-1.5 rounded-lg disabled:opacity-60">
                  {removing === key ? 'Removing…' : 'Remove'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {adding && <AddPersonDialog onClose={() => setAdding(false)} onAdded={() => { setAdding(false); load(); }} />}
    </div>
  );
};
