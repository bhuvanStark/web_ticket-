// Stock Register workspace. Store Managers (Back-Office tag) run it; the
// Super Admin views everything and approves faulty / write-off / count
// corrections; technicians are sent to their own My Parts page. Items come
// from the list shared with Quotations; new ones wait on the Pending items
// tab, with any Inward held for them.
import React, { useEffect, useRef, useState } from 'react';
import { Loader2, PackagePlus, Truck, Wrench, ChevronDown, AlertTriangle, RotateCcw, Trash2, Scale, Eye, Boxes, Clock, ShieldCheck, IndianRupee, PackageX } from 'lucide-react';
import { PendingItemsPanel } from '../catalog/PendingItemsPanel';
import { useApp } from '../../context/AppContext';
import { EmptyState } from '../common/EmptyState';
import { fetchStockSummary } from '../../services/stockApiService';
import { useStockAccess, formatINR, formatQty } from './stockShared';
import { StockBalances, ArchivedItems } from './StockBalances';
import { StockDocumentDialog } from './StockDocumentDialog';
import { OutTab, HistoryTab, ApprovalsTab, ReportTab, DocumentView, OnHoldList } from './StockLists';
import { TechPartsPage } from './TechPartsPage';

const REFRESH_MS = 60000;

const Kpi = ({ icon: Icon, label, value, sub, tone = 'text-[#172033]', onClick }) => (
  <button type="button" onClick={onClick} disabled={!onClick}
    className="card border border-[#E4E7EC] p-4 text-left flex items-start gap-3 enabled:hover:border-[#B3D1F2] transition-colors">
    <span className="w-9 h-9 rounded-xl bg-[#F5F9FE] text-[#004898] flex items-center justify-center shrink-0"><Icon className="w-4.5 h-4.5" /></span>
    <span className="min-w-0">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-[#667085]">{label}</span>
      <span className={`block text-xl font-extrabold tabular-nums ${tone}`}>{value}</span>
      {sub && <span className="block text-[11px] text-[#98A2B3] truncate">{sub}</span>}
    </span>
  </button>
);

const MORE = [
  ['faulty', 'Mark as faulty', AlertTriangle],
  ['repaired', 'Repaired — back to store', RotateCcw],
  ['write_off', 'Write off faulty stock', Trash2],
  ['correction', 'Count correction', Scale]
];

export const StockWorkspace = () => {
  const { showToast, currentUser } = useApp();
  const access = useStockAccess(true, { recheck: true });
  const [tab, setTab] = useState('balances');
  const [summary, setSummary] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [editDoc, setEditDoc] = useState(null);
  const [openDoc, setOpenDoc] = useState(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef(null);
  const office = access.mode === 'manager' || access.mode === 'viewer';
  const canWrite = access.mode === 'manager';

  useEffect(() => {
    if (!office) return;
    fetchStockSummary().then(setSummary).catch(() => {});
  }, [office, refreshKey]);
  // Quiet refresh while the tab is visible, so other people's entries show up.
  useEffect(() => {
    if (!office) return undefined;
    const t = setInterval(() => { if (!document.hidden) setRefreshKey((k) => k + 1); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [office]);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const close = (e) => { if (!moreRef.current?.contains(e.target)) setMoreOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [moreOpen]);

  if (access.loading) return <div className="flex justify-center py-32"><Loader2 className="w-8 h-8 text-[#004898] animate-spin" /></div>;
  if (access.mode === 'tech') return <TechPartsPage />;
  if (!office) return <EmptyState title="No Access" subtitle="Stock is available to Store Managers and the Super Admin." icon="inbox" />;

  const changed = () => setRefreshKey((k) => k + 1);
  const pending = summary?.pending_approvals || 0;
  const waitingItems = (summary?.pending_items || 0) + (summary?.on_hold || 0);
  const TABS = [
    ['balances', 'Stock'], ['out', 'Out with techs & demos'], ['challans', 'Outward'],
    ['history', 'History'], ['approvals', pending ? `Approvals · ${pending}` : 'Approvals'],
    ['pending-items', summary?.pending_items ? `Pending items · ${summary.pending_items}` : 'Pending items'], ['report', 'Report'],
    ['archived', summary?.archived ? `Archived · ${summary.archived}` : 'Archived']
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-[#172033] tracking-tight flex items-center gap-2"><Boxes className="w-6 h-6 text-[#004898]" />Stock</h1>
          <p className="text-sm text-[#667085]">Inward from vendors, outward to clients and technicians, and everything in between.</p>
        </div>
        {canWrite ? (
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setDialog('inward')} className="btn btn-primary text-xs"><PackagePlus className="w-4 h-4" />Inward</button>
            <button onClick={() => setDialog('dc')} className="btn btn-secondary text-xs"><Truck className="w-4 h-4" />Outward</button>
            <button onClick={() => setDialog('issue')} className="btn btn-secondary text-xs"><Wrench className="w-4 h-4" />Issue to Ticket</button>
            <div className="relative" ref={moreRef}>
              <button onClick={() => setMoreOpen((o) => !o)} className="btn btn-secondary text-xs">More<ChevronDown className="w-4 h-4" /></button>
              {moreOpen && (
                <div className="absolute right-0 mt-1 z-20 w-60 rounded-xl border border-[#E4E7EC] bg-white shadow-lg py-1">
                  {MORE.map(([type, label, Icon]) => (
                    <button key={type} onClick={() => { setMoreOpen(false); setDialog(type); }}
                      className="w-full text-left px-3 py-2 text-xs font-semibold text-[#344054] hover:bg-[#F5F9FE] flex items-center gap-2"><Icon className="w-4 h-4 text-[#667085]" />{label}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#475467] bg-[#F2F4F7] border border-[#E4E7EC] px-3 py-1.5 rounded-full self-start lg:self-auto">
            <Eye className="w-3.5 h-3.5" />View only · you approve corrections
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Kpi icon={Boxes} label="Items" value={formatQty(summary?.items)}
          sub={summary?.units_no_serial ? `${formatQty(summary.units_no_serial)} unit${summary.units_no_serial === 1 ? '' : 's'} need a serial no` : 'in stock'}
          tone="text-[#172033]" onClick={() => setTab('balances')} />
        <Kpi icon={PackageX} label="Low / out of stock" value={`${formatQty(summary?.low)} / ${formatQty(summary?.out_of_stock)}`} tone={summary?.low || summary?.out_of_stock ? 'text-[#B54708]' : 'text-[#172033]'} onClick={() => setTab('balances')} />
        <Kpi icon={Clock} label="Units out" value={formatQty(summary?.units_out)} sub="with technicians & on demo" tone="text-[#5925DC]" onClick={() => setTab('out')} />
        <Kpi icon={ShieldCheck} label="Waiting approval" value={formatQty(pending + waitingItems)}
          sub={[pending && `${pending} stock`, summary?.pending_items && `${summary.pending_items} new item${summary.pending_items === 1 ? '' : 's'}`, summary?.on_hold && `${summary.on_hold} on hold`].filter(Boolean).join(' · ') || null}
          tone={pending + waitingItems ? 'text-[#B54708]' : 'text-[#172033]'} onClick={() => setTab(pending ? 'approvals' : waitingItems ? 'pending-items' : 'approvals')} />
        <Kpi icon={IndianRupee} label="Store value" value={formatINR(summary?.value)} sub="at average purchase cost" />
      </div>

      <div className="flex gap-1 bg-white border border-[#E4E7EC] rounded-xl p-1 shadow-xs overflow-x-auto">
        {TABS.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${tab === id ? 'bg-[#004898] text-white' : (id === 'approvals' && pending) || (id === 'pending-items' && waitingItems) ? 'text-[#B54708] hover:bg-[#FFFAEB]' : 'text-[#667085] hover:text-[#172033]'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'balances' && <StockBalances canWrite={canWrite} office={office} refreshKey={refreshKey} onChanged={changed} onOpenDocument={setOpenDoc} showToast={showToast} />}
      {tab === 'out' && <OutTab canWrite={canWrite} refreshKey={refreshKey} onChanged={changed} showToast={showToast} />}
      {tab === 'challans' && <HistoryTab fixedType="dc" title="Outward" emptyText="No outward entries yet." refreshKey={refreshKey} onOpen={setOpenDoc} showToast={showToast} />}
      {tab === 'history' && <HistoryTab refreshKey={refreshKey} onOpen={setOpenDoc} showToast={showToast} />}
      {tab === 'approvals' && <ApprovalsTab mode={access.mode} userId={currentUser?.id} refreshKey={refreshKey} onChanged={changed} onOpen={setOpenDoc} showToast={showToast} />}
      {tab === 'pending-items' && (
        <PendingItemsPanel refreshKey={refreshKey} onChanged={changed} showToast={showToast}>
          <OnHoldList canWrite={canWrite} refreshKey={refreshKey} onOpen={setOpenDoc} onEdit={setEditDoc} showToast={showToast} />
        </PendingItemsPanel>
      )}
      {tab === 'report' && <ReportTab office={office} refreshKey={refreshKey} showToast={showToast} />}
      {tab === 'archived' && <ArchivedItems canWrite={canWrite} office={office} refreshKey={refreshKey} onChanged={changed} onOpenDocument={setOpenDoc} showToast={showToast} />}

      {dialog && <StockDocumentDialog type={dialog} onClose={() => setDialog(null)} showToast={showToast}
        onSaved={(doc) => { setDialog(null); changed(); if (doc.status === 'pending') setTab('approvals'); if (doc.status === 'hold') setTab('pending-items'); }} />}
      {editDoc && <StockDocumentDialog type="inward" editDoc={editDoc} onClose={() => setEditDoc(null)} showToast={showToast}
        onSaved={() => { setEditDoc(null); changed(); }} />}
      {openDoc && <DocumentView id={openDoc} office={office} canWrite={canWrite} onClose={() => setOpenDoc(null)} onChanged={changed}
        onEdit={(doc) => { setOpenDoc(null); setEditDoc(doc); }} showToast={showToast} />}
    </div>
  );
};
