// Technician: the parts the store has given them for their tickets (and
// how long they've held them), what they settled lately, and what's in the
// store. Read-only — the Store Manager records issues and returns.
import React, { useEffect, useState } from 'react';
import { Loader2, PackageCheck, Search, Wrench, Clock, CheckCircle2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { fetchMyParts, fetchStockItems } from '../../services/stockApiService';
import { EmptyState } from '../common/EmptyState';
import { TONES, STATUS_PILL, formatDateTime, formatHeld, formatQty, useStockAccess } from './stockShared';

const Pill = ({ tone, children }) => <span className={`inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-full border ${TONES[tone]}`}>{children}</span>;

// An admin "viewing as" a technician still holds an admin session, so the
// technician's own parts can't be shown; say so instead of erroring.
export const TechPartsPage = () => {
  const access = useStockAccess(true);
  if (access.loading) return <div className="flex justify-center py-32"><Loader2 className="w-8 h-8 text-[#004898] animate-spin" /></div>;
  if (access.mode !== 'tech') {
    return <EmptyState title="Technicians only" subtitle="My Parts shows the parts the store has given to the signed-in technician. It isn't available while viewing as a technician." icon="inbox" />;
  }
  return <TechParts />;
};

const TechParts = () => {
  const { showToast } = useApp();
  const [tab, setTab] = useState('mine');
  const [parts, setParts] = useState(null);
  const [store, setStore] = useState(null);
  const [search, setSearch] = useState('');

  useEffect(() => { fetchMyParts().then(setParts).catch((e) => { showToast(e.message, 'error'); setParts({ out: [], settled: [] }); }); }, [showToast]);
  useEffect(() => {
    if (tab !== 'store') return undefined;
    const t = setTimeout(() => {
      fetchStockItems({ search, limit: 100 }).then((d) => setStore(d.rows)).catch((e) => showToast(e.message, 'error'));
    }, 250);
    return () => clearTimeout(t);
  }, [tab, search, showToast]);

  const tickets = (() => {
    const map = new Map();
    (parts?.out || []).forEach((r) => {
      if (!map.has(r.id)) map.set(r.id, { ...r, lines: [] });
      map.get(r.id).lines.push(r);
    });
    return [...map.values()];
  })();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold text-[#172033] tracking-tight flex items-center gap-2"><PackageCheck className="w-6 h-6 text-[#004898]" />My Parts</h1>
        <p className="text-sm text-[#667085]">Parts the store has given you for your tickets. Hand back what you don't use; the store records it.</p>
      </div>
      <div className="flex gap-1 bg-white border border-[#E4E7EC] rounded-xl p-1 shadow-xs w-fit">
        {[['mine', `With me${parts ? ` · ${tickets.length}` : ''}`], ['store', 'Store stock']].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} className={`px-3.5 py-1.5 rounded-lg text-xs font-bold ${tab === id ? 'bg-[#004898] text-white' : 'text-[#667085]'}`}>{label}</button>
        ))}
      </div>

      {tab === 'mine' && (!parts ? <div className="py-20 text-center"><Loader2 className="w-6 h-6 animate-spin text-[#004898] inline" /></div> : (
        <div className="space-y-5">
          {!tickets.length ? (
            <div className="card border border-[#E4E7EC] py-14 text-center text-sm text-[#667085]"><PackageCheck className="w-9 h-9 text-[#D0D5DD] mx-auto mb-2" />You have no parts from the store right now.</div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {tickets.map((g) => (
                <div key={g.id} className={`card border p-4 space-y-3 ${g.ticket_closed || g.overdue ? 'border-[#FECDCA]' : 'border-[#E4E7EC]'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap gap-1.5">
                        <Pill tone="violet"><Wrench className="w-3 h-3" />{g.ticket_number || 'Ticket'}</Pill>
                        {g.ticket_closed && <Pill tone="red">Ticket {g.ticket_status} — return or report used</Pill>}
                        {g.overdue && !g.ticket_closed && <Pill tone="amber"><Clock className="w-3 h-3" />Held over 7 days</Pill>}
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-[#172033] truncate">{g.issue_title || g.customer_name}</p>
                      <p className="text-[11px] text-[#667085] truncate">{[g.customer_name, g.site].filter(Boolean).join(' · ')}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] font-bold uppercase text-[#98A2B3]">Taken</p>
                      <p className="text-xs font-semibold text-[#344054]">{formatDateTime(g.posted_at)}</p>
                      <p className="text-[11px] font-bold text-[#5925DC]">{formatHeld(g.held_hours)}</p>
                    </div>
                  </div>
                  <div className="divide-y divide-[#F2F4F7] rounded-lg border border-[#F2F4F7]">
                    {g.lines.map((l) => (
                      <div key={l.item_id} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#172033] truncate">{l.brand_name} · <span className="font-mono">{l.model_no}</span></p>
                          <p className="text-[11px] text-[#667085] truncate">{l.item_name}</p>
                          {l.serials_out.length > 0 && <p className="text-[10px] font-mono text-[#475467]">{l.serials_out.join(', ')}</p>}
                        </div>
                        <p className="text-sm font-extrabold text-[#5925DC] tabular-nums shrink-0">{l.outstanding}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          {parts.settled.length > 0 && (
            <div className="card border border-[#E4E7EC] overflow-hidden">
              <p className="px-4 py-3 border-b border-[#E4E7EC] text-xs font-extrabold text-[#172033]">Settled in the last 30 days</p>
              <div className="divide-y divide-[#F2F4F7]">
                {parts.settled.map((s, i) => (
                  <div key={i} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#172033] truncate">{s.brand_name} · <span className="font-mono">{s.model_no}</span> × {s.qty}</p>
                      <p className="text-[11px] text-[#667085]">{s.ticket_number} · taken {formatDateTime(s.left_at)}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <Pill tone={s.doc_type === 'return' ? 'green' : 'blue'}><CheckCircle2 className="w-3 h-3" />{s.doc_type === 'return' ? 'Returned' : 'Used at site'}</Pill>
                      <p className="text-[11px] text-[#98A2B3] mt-0.5">{formatDateTime(s.posted_at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ))}

      {tab === 'store' && (
        <div className="card border border-[#E4E7EC] overflow-hidden">
          <div className="p-4 border-b border-[#E4E7EC] relative">
            <Search className="w-4 h-4 text-[#98A2B3] absolute left-7 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search item, model no or brand…"
              className="w-full pl-9 pr-3 py-2 border border-[#E4E7EC] rounded-lg text-sm outline-none focus:border-[#004898]" />
          </div>
          {!store ? <div className="py-14 text-center"><Loader2 className="w-6 h-6 animate-spin text-[#004898] inline" /></div> : !store.length
            ? <p className="py-14 text-center text-sm text-[#667085]">No items match.</p> : (
              <div className="divide-y divide-[#F2F4F7]">
                {store.map((r) => (
                  <div key={r.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase text-[#98A2B3]">{r.brand_name} · {r.category_name}</p>
                      <p className="text-sm font-bold text-[#172033] font-mono truncate">{r.model_no}</p>
                      <p className="text-[11px] text-[#667085] truncate">{r.name}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-lg font-extrabold tabular-nums text-[#172033]">{formatQty(r.qty_store)}</p>
                      <Pill tone={STATUS_PILL[r.stock_status].tone}>{STATUS_PILL[r.stock_status].label}</Pill>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      )}
    </div>
  );
};
