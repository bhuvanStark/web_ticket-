// Quotations — every quote with its latest version, filterable by status and
// creator. A lead with several scopes shows as one group with a row per
// scope. Opening one shows the builder in place. The Super Admin also
// decides delete requests here.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, FileText, Plus, ChevronRight, ChevronDown, X, Trash2, ShieldCheck, Layers } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { fetchQuotes, approveQuoteDelete, rejectQuoteDelete } from '../../services/quoteApiService';
import { QuoteBuilder } from './QuoteBuilder';
import { marginOf } from './quoteEngine';
import { formatINR, formatDate, QUOTE_STATUS, marginTone } from './quoteShared';
import { scopeName, useCreators, CreatedBySelect } from './quoteScopes';

const TABS = [['', 'All'], ['draft', 'Draft'], ['sent', 'Under Process'], ['won', 'Won'], ['lost', 'Lost']];

export const QuotationsPage = ({ readOnly, openQuoteId, initialSearch = '', onNewQuote }) => {
  const { showToast, currentUser } = useApp();
  const [openId, setOpenId] = useState(openQuoteId || null);
  const [quotes, setQuotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(initialSearch);
  const [status, setStatus] = useState('');
  const [creator, setCreator] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set());

  useEffect(() => { if (openQuoteId) setOpenId(openQuoteId); }, [openQuoteId]);
  useEffect(() => { setSearch(initialSearch); }, [initialSearch]);

  const load = useCallback(async () => {
    try { setQuotes(await fetchQuotes()); } catch (err) { showToast(err.message, 'error'); } finally { setLoading(false); }
  }, [showToast]);
  useEffect(() => { if (!openId) load(); }, [openId, load]);

  // "Created by" is the scope's creator: someone else may add Phase 2 to your lead.
  const creators = useCreators(quotes, 'created_by', 'created_by_name', currentUser?.id);
  const term = search.trim().toLowerCase();
  const matching = useMemo(() => quotes.filter((q) =>
    (!creator || q.created_by === creator)
    && (!term || [q.customer, q.project, q.project_ref, q.site_location, q.scope_title].some((v) => (v || '').toLowerCase().includes(term)))
  ), [quotes, term, creator]);
  const shown = matching.filter((q) => !status || q.status === status);
  // Grouped by lead in the order of their most recent scope. `all` is every
  // scope of the lead, so filtered-out ones can still be counted.
  const groups = useMemo(() => {
    const byLead = new Map();
    for (const q of quotes) byLead.set(q.lead_id, [...(byLead.get(q.lead_id) || []), q]);
    const out = new Map();
    for (const q of shown) {
      if (!out.has(q.lead_id)) out.set(q.lead_id, { lead: q, rows: [], all: byLead.get(q.lead_id) || [q] });
      out.get(q.lead_id).rows.push(q);
    }
    return [...out.values()];
  }, [quotes, shown]);
  const toggle = (leadId) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(leadId)) next.delete(leadId); else next.add(leadId);
    return next;
  });
  const sumBy = (s) => matching.filter((q) => !s || q.status === s).reduce((n, q) => n + q.grand_total, 0);
  const countBy = (s) => matching.filter((q) => !s || q.status === s).length;
  const deleteRequests = quotes.filter((q) => q.delete_requested_at);

  // Super Admin only (readOnly is the Super Admin's view).
  const decide = async (q, approve) => {
    try {
      if (approve) {
        if (!window.confirm(`Delete the quotation for ${q.customer} – ${q.project}${q.scope_title ? ` (${q.scope_title})` : ''} with all its versions? This cannot be undone.`)) return;
        await approveQuoteDelete(q.id);
        showToast('Quotation deleted', 'success');
      } else {
        const note = window.prompt('Reject this delete request? Optional note for the Quote Manager:', '');
        if (note === null) return;
        await rejectQuoteDelete(q.id, note);
        showToast('Delete request rejected', 'success');
      }
      load();
    } catch (err) { showToast(err.message, 'error'); }
  };

  const renderRow = (q, nested) => {
    const price = q.supply_price + q.services_price;
    const marginPct = marginOf(q, q.margin_basis).margin_pct;
    const st = QUOTE_STATUS[q.status];
    return (
      <tr key={q.id} onClick={() => setOpenId(q.id)} className="group cursor-pointer hover:bg-[#F8FAFC] transition-colors">
        <td className={`py-3.5 ${nested ? 'pl-11 pr-5' : 'px-5'}`}>
          {nested ? (
            <div className="font-bold text-[13px] text-[#172033] truncate max-w-xs">{scopeName(q)}</div>
          ) : (<>
            <div className="font-extrabold text-[13px] text-[#172033]">{q.customer}</div>
            <div className="text-[11px] text-[#667085] truncate max-w-xs">{q.project || q.site_location || '—'}</div>
          </>)}
        </td>
        <td className="px-5 py-3.5 font-mono text-[11px] text-[#475467]">{q.project_ref || <span className="text-[#98A2B3] font-sans">Not set</span>}</td>
        <td className="px-5 py-3.5">
          <span className="font-bold text-[#004898] bg-[#EFF5FC] px-2 py-0.5 rounded-md">V{q.version_no}.0</span>
          <div className="text-[10px] text-[#98A2B3] mt-1">{q.issued_at ? 'Issued' : 'Draft'}</div>
        </td>
        <td className="px-5 py-3.5 text-right font-extrabold text-[13px] text-[#172033] tabular-nums">{formatINR(q.grand_total)}</td>
        <td className={`px-5 py-3.5 text-right font-bold tabular-nums ${marginTone(marginPct)}`}>{price > 0 ? `${marginPct}%` : '—'}</td>
        <td className="px-5 py-3.5">
          <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border ${st.cls}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />{st.label}
          </span>
          {q.status === 'won' && q.po_number && <div className="text-[10px] text-[#027A48] mt-1">PO {q.po_number}</div>}
          {q.delete_requested_at && <div className="text-[10px] font-bold text-[#B42318] mt-1">Deletion pending</div>}
        </td>
        <td className="px-5 py-3.5 text-[#667085]">
          {formatDate(q.version_updated_at)}
          {q.created_by_name && <div className="text-[10px] text-[#98A2B3]">{q.created_by_name}</div>}
        </td>
        <td className="pr-4"><ChevronRight className="w-4 h-4 text-[#D0D5DD] group-hover:text-[#004898]" /></td>
      </tr>
    );
  };

  if (openId) {
    return <QuoteBuilder key={openId} quoteId={openId} readOnly={readOnly} onBack={() => setOpenId(null)} onOpenQuote={setOpenId} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold text-[#172033] tracking-tight">Quotations</h2>
          <p className="text-xs md:text-sm text-[#667085] mt-0.5">Proposals with versions, pricing and deal outcome.</p>
        </div>
        {!readOnly && (
          <button onClick={onNewQuote} className="btn btn-primary shadow-sm text-xs font-bold"><Plus className="w-4 h-4" />New Quotation</button>
        )}
      </div>

      {readOnly && deleteRequests.length > 0 && (
        <div className="card bg-white border border-[#FECDCA] shadow-xs overflow-hidden">
          <div className="px-5 py-3 bg-[#FEF3F2] border-b border-[#FECDCA] flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-[#D92D20]" />
            <h3 className="font-extrabold text-sm text-[#B42318]">Delete requests</h3>
            <span className="text-[11px] font-bold text-white bg-[#D92D20] px-2 py-0.5 rounded-full tabular-nums">{deleteRequests.length}</span>
          </div>
          <ul className="divide-y divide-[#F2F4F7]">
            {deleteRequests.map((q) => (
              <li key={q.id} className="px-5 py-3 flex flex-col md:flex-row md:items-center gap-3">
                <button onClick={() => setOpenId(q.id)} className="flex-1 min-w-0 text-left">
                  <div className="font-extrabold text-[13px] text-[#172033] truncate">{q.customer} <span className="font-semibold text-[#667085]">– {q.project}{q.scope_title ? ` · ${q.scope_title}` : ''}</span></div>
                  <div className="text-[11px] text-[#475467] mt-0.5 break-words">
                    “{q.delete_reason}” · {q.delete_requested_by_name || 'A Quote Manager'} · {formatDate(q.delete_requested_at)} · V{q.version_no}.0 · {formatINR(q.grand_total)}
                  </div>
                </button>
                <span className="flex gap-2 shrink-0">
                  <button onClick={() => decide(q, false)} className="text-[11px] font-bold text-[#344054] bg-white border border-[#D0D5DD] hover:bg-[#F8FAFC] px-3 py-1.5 rounded-lg">Reject</button>
                  <button onClick={() => decide(q, true)} className="text-[11px] font-bold text-white bg-[#D92D20] hover:bg-[#B42318] px-3 py-1.5 rounded-lg inline-flex items-center gap-1"><ShieldCheck className="w-3.5 h-3.5" />Approve &amp; delete</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[['draft'], ['sent'], ['won'], ['lost']].map(([s]) => (
          <button key={s} onClick={() => setStatus(status === s ? '' : s)}
            className={`card text-left bg-white border shadow-xs p-4 transition-all ${status === s ? 'border-[#004898] ring-2 ring-[#004898]/10' : 'border-[#E4E7EC] hover:border-[#B3D1F2]'}`}>
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#667085] inline-flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${QUOTE_STATUS[s].dot}`} />{QUOTE_STATUS[s].label}
              </span>
              <span className="text-xs font-bold text-[#475467] tabular-nums">{countBy(s)}</span>
            </div>
            <p className="text-lg font-extrabold text-[#172033] tabular-nums mt-1 truncate">{formatINR(sumBy(s))}</p>
          </button>
        ))}
      </div>

      <div className="card bg-white border border-[#E4E7EC] shadow-xs overflow-hidden">
        <div className="p-4 border-b border-[#F2F4F7] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-[#F2F4F7] rounded-xl p-1 overflow-x-auto">
            {TABS.map(([value, label]) => (
              <button key={value} onClick={() => setStatus(value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${status === value ? 'bg-white text-[#004898] shadow-xs' : 'text-[#667085] hover:text-[#172033]'}`}>
                {label} <span className="tabular-nums opacity-70">{countBy(value)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
            <CreatedBySelect value={creator} onChange={setCreator} creators={creators} />
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer, project, scope or ref…"
                className="w-full pl-9 pr-8 py-2 text-xs border border-[#E4E7EC] rounded-lg outline-none focus:border-[#004898]" />
              {search && <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#98A2B3] hover:text-[#172033]"><X className="w-3.5 h-3.5" /></button>}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F8FAFC] text-[#667085] uppercase font-bold text-[10px] tracking-wider border-b border-[#E4E7EC]">
              <tr>
                <th className="px-5 py-3">Customer / Project</th>
                <th className="px-5 py-3">Project Ref</th>
                <th className="px-5 py-3">Version</th>
                <th className="px-5 py-3 text-right">Grand Total</th>
                <th className="px-5 py-3 text-right">Margin</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Updated</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {loading ? (
                [...Array(5)].map((_, i) => <tr key={i}><td colSpan={8} className="px-5 py-4"><div className="h-4 bg-[#F2F4F7] rounded animate-pulse" /></td></tr>)
              ) : shown.length === 0 ? (
                <tr><td colSpan={8} className="py-16 text-center">
                  <FileText className="w-10 h-10 text-[#D0D5DD] mx-auto" />
                  <p className="text-sm font-bold text-[#172033] mt-3">{quotes.length ? 'No quotations match' : 'No quotations yet'}</p>
                  {!quotes.length && !readOnly && <p className="text-xs text-[#667085] mt-1">Start from a lead on the Quote Leads page.</p>}
                </td></tr>
              ) : groups.map(({ lead, rows, all }) => {
                // A lead with one scope (and no title) stays a single row, as before.
                if (all.length === 1 && !lead.scope_title) return renderRow(rows[0], false);
                const open = !collapsed.has(lead.lead_id);
                const won = all.filter((q) => q.status === 'won').length;
                const hidden = all.length - rows.length;
                return (
                  <React.Fragment key={lead.lead_id}>
                    <tr onClick={() => toggle(lead.lead_id)} className="cursor-pointer bg-[#FAFBFD] hover:bg-[#F5F9FE]">
                      <td className="px-5 py-3" colSpan={3}>
                        <div className="flex items-center gap-2 min-w-0">
                          <ChevronDown className={`w-4 h-4 text-[#98A2B3] shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
                          <div className="min-w-0">
                            <div className="font-extrabold text-[13px] text-[#172033] truncate">{lead.customer}</div>
                            <div className="text-[11px] text-[#667085] truncate max-w-md">{lead.project}{lead.lead_created_by_name ? ` · by ${lead.lead_created_by_name}` : ''}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3" colSpan={5}>
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#344054]">
                          <Layers className="w-3.5 h-3.5 text-[#667085]" />{all.length} scope{all.length > 1 ? 's' : ''}
                          {won > 0 && <span className="text-[#027A48]">· Won {won} of {all.length}</span>}
                        </span>
                        {hidden > 0 && <span className="ml-2 text-[11px] text-[#98A2B3]">+{hidden} other scope{hidden > 1 ? 's' : ''} not in this filter</span>}
                      </td>
                    </tr>
                    {open && rows.map((q) => renderRow(q, true))}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
