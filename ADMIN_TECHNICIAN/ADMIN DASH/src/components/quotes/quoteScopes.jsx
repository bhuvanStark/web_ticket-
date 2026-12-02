// Quote scopes — more than one quotation under a lead, one per separate PO /
// approval / timing (backend: QUOTE SCOPES in services/quoteService.js).
// Dialogs for adding, renaming and moving a scope, the scope chip, and the
// "Created by" filter shared by the Leads and Quotations pages.
import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Loader2, Pencil, ArrowRightLeft, Search, Info, X } from 'lucide-react';
import { addQuoteScope, renameQuoteScope, moveQuoteScope, fetchQuoteLeads } from '../../services/quoteApiService';
import { QUOTE_STATUS } from './quoteShared';

export const MAX_SCOPES = 10;
export const scopeName = (q) => q.scope_title || 'Quotation';

const Dialog = ({ icon: Icon, title, subtitle, busy, onClose, onSubmit, submitLabel, canSubmit, children }) => (
  <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <form onSubmit={(e) => { e.preventDefault(); if (canSubmit && !busy) onSubmit(); }} className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-[#E4E7EC] overflow-hidden">
      <div className="p-5 bg-[#F8FAFC] border-b border-[#E4E7EC] flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-[#004898] text-white flex items-center justify-center shrink-0"><Icon className="w-5 h-5" /></div>
        <div className="min-w-0 flex-1">
          <h3 className="font-extrabold text-lg text-[#172033]">{title}</h3>
          {subtitle && <p className="text-xs text-[#475467] truncate">{subtitle}</p>}
        </div>
        <button type="button" onClick={onClose} disabled={busy} className="p-1 text-[#667085] hover:text-[#172033] rounded-lg hover:bg-white"><X className="w-5 h-5" /></button>
      </div>
      <div className="p-5 space-y-4">{children}</div>
      <div className="px-5 pb-5 flex justify-end gap-3">
        <button type="button" onClick={onClose} disabled={busy} className="btn btn-secondary">Cancel</button>
        <button type="submit" disabled={busy || !canSubmit} className="btn btn-primary disabled:opacity-60">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}{submitLabel}
        </button>
      </div>
    </form>
  </div>
);

const TitleField = ({ label, value, onChange, autoFocus, hint }) => (
  <div>
    <label className="form-label">{label}</label>
    <input autoFocus={autoFocus} value={value} maxLength={60} onChange={(e) => onChange(e.target.value)}
      placeholder="e.g. Supply & Installation, Phase 2 – Training Room, AMC" className="form-input font-semibold" />
    {hint && <p className="text-[11px] text-[#667085] mt-1">{hint}</p>}
  </div>
);

// When a scope is the right tool — the most common mistake is a scope that
// should have been a version or a room.
const ScopeGuide = () => (
  <div className="text-[11px] text-[#475467] bg-[#F5F9FE] border border-[#D7E6F7] rounded-xl p-3 flex gap-2">
    <Info className="w-4 h-4 text-[#004898] shrink-0 mt-0.5" />
    <ul className="space-y-0.5">
      <li><b>Separate PO, approval or timing</b> → new scope (this).</li>
      <li><b>Another room on the same PO</b> → add a solution in this quotation.</li>
      <li><b>Same offer with changes</b> → make a new version instead.</li>
    </ul>
  </div>
);

export const AddScopeDialog = ({ quote, flush, onClose, onAdded, showToast }) => {
  const needsCurrent = !quote.scope_title;
  const [current, setCurrent] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const full = (quote.scopes?.length || 1) >= MAX_SCOPES;
  const submit = async () => {
    setBusy(true);
    try {
      if (flush && !(await flush())) return;
      const { id } = await addQuoteScope(quote.id, title.trim(), needsCurrent ? current.trim() : undefined);
      showToast(`Scope “${title.trim()}” added`, 'success');
      onAdded(id);
    } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Dialog icon={Layers} title="Add scope" subtitle={`${quote.customer} – ${quote.project}`} busy={busy} onClose={onClose}
      onSubmit={submit} submitLabel="Add scope" canSubmit={!full && title.trim() && (!needsCurrent || current.trim())}>
      <ScopeGuide />
      {full ? (
        <p className="text-xs font-semibold text-[#B42318]">This lead already has {MAX_SCOPES} scopes, the most allowed. If this is a different project, make a new lead.</p>
      ) : (<>
        {needsCurrent && (
          <TitleField label="1. Name the current quotation's scope *" value={current} onChange={setCurrent} autoFocus
            hint="Once a lead has more than one scope, each needs a title." />
        )}
        <TitleField label={needsCurrent ? '2. Title of the new scope *' : 'Title of the new scope *'} value={title} onChange={setTitle}
          autoFocus={!needsCurrent} hint="It starts as an empty V1.0 draft with the lead's customer, project and site." />
      </>)}
    </Dialog>
  );
};

export const ScopeTitleDialog = ({ quote, onClose, onSaved, showToast }) => {
  const [title, setTitle] = useState(quote.scope_title || '');
  const [busy, setBusy] = useState(false);
  const single = (quote.scopes?.length || 1) <= 1;
  const submit = async () => {
    setBusy(true);
    try {
      onSaved(await renameQuoteScope(quote.id, title.trim()));
      showToast('Scope title saved', 'success');
    } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Dialog icon={Pencil} title={quote.scope_title ? 'Rename scope' : 'Name this scope'} subtitle={`${quote.customer} – ${quote.project}`}
      busy={busy} onClose={onClose} onSubmit={submit} submitLabel="Save" canSubmit={single || title.trim()}>
      <TitleField label={single ? 'Scope title' : 'Scope title *'} value={title} onChange={setTitle} autoFocus
        hint={single ? 'Optional while this lead has one quotation.' : 'Versions already sent keep the title they were printed with.'} />
    </Dialog>
  );
};

export const MoveScopeDialog = ({ quote, onClose, onMoved, showToast }) => {
  const [leads, setLeads] = useState(null);
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetchQuoteLeads().then((rows) => setLeads(rows.filter((l) => l.id !== quote.lead_id)))
      .catch((err) => { showToast(err.message, 'error'); setLeads([]); });
  }, [quote.lead_id, showToast]);
  const term = search.trim().toLowerCase();
  const shown = (leads || []).filter((l) => !term || [l.customer, l.project].some((v) => (v || '').toLowerCase().includes(term))).slice(0, 50);
  const submit = async () => {
    setBusy(true);
    try {
      onMoved(await moveQuoteScope(quote.id, target.id));
      showToast(`Moved to ${target.customer} – ${target.project}`, 'success');
    } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Dialog icon={ArrowRightLeft} title="Move to another lead" subtitle={`${scopeName(quote)} · ${quote.customer} – ${quote.project}`}
      busy={busy} onClose={onClose} onSubmit={submit} submitLabel="Move" canSubmit={Boolean(target)}>
      <p className="text-xs text-[#475467]">For a scope started under the wrong lead. Only a draft that has never gone out can move.</p>
      <div className="relative">
        <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer or project…" className="form-input !pl-9" />
      </div>
      <div className="max-h-64 overflow-y-auto border border-[#E4E7EC] rounded-xl divide-y divide-[#F2F4F7]">
        {leads == null ? (
          <div className="p-4 flex justify-center"><Loader2 className="w-5 h-5 text-[#004898] animate-spin" /></div>
        ) : shown.length === 0 ? (
          <p className="p-4 text-xs text-center text-[#667085]">No leads match</p>
        ) : shown.map((l) => (
          <button type="button" key={l.id} onClick={() => setTarget(l)}
            className={`w-full text-left px-3 py-2 hover:bg-[#F8FAFC] ${target?.id === l.id ? 'bg-[#EFF5FC]' : ''}`}>
            <div className="text-[12px] font-bold text-[#172033] truncate">{l.customer}</div>
            <div className="text-[11px] text-[#667085] truncate">{l.project} · {l.quote_count ? `${l.quote_count} scope${l.quote_count > 1 ? 's' : ''}` : 'no quotation yet'}</div>
          </button>
        ))}
      </div>
    </Dialog>
  );
};

export const ScopeChip = ({ scope, active, onClick, title }) => {
  const st = QUOTE_STATUS[scope.status];
  return (
    <button type="button" onClick={onClick} title={title || `${scopeName(scope)} · ${st.label}`}
      className={`inline-flex items-center gap-1.5 max-w-[14rem] text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${active ? 'bg-[#004898] text-white border-[#004898]' : `${st.cls} hover:brightness-95`}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? 'bg-white' : st.dot}`} />
      <span className="truncate">{scopeName(scope)}</span>
      {!active && <span className="font-semibold opacity-70 shrink-0">· {st.label}</span>}
    </button>
  );
};

// People who created something in `rows`, the signed-in person first as "Me".
export function useCreators(rows, idKey, nameKey, meId) {
  return useMemo(() => {
    const seen = new Map();
    for (const row of rows) if (row[idKey] && !seen.has(row[idKey])) seen.set(row[idKey], row[nameKey] || 'Unknown');
    const others = [...seen].filter(([id]) => id !== meId).sort((a, b) => a[1].localeCompare(b[1]));
    return [...(seen.has(meId) ? [[meId, 'Me']] : []), ...others];
  }, [rows, idKey, nameKey, meId]);
}

export const CreatedBySelect = ({ value, onChange, creators }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} title="Created by"
    className="px-3 py-2 text-xs font-semibold border border-[#E4E7EC] rounded-lg outline-none focus:border-[#004898] bg-white text-[#344054]">
    <option value="">Created by: anyone</option>
    {creators.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select>
);
