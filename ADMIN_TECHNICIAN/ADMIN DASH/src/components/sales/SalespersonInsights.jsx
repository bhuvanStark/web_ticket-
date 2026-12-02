// Admin → Sales → Analytics → a salesperson: which leads they keep reporting
// on, and whether those leads are moving. Ranked by how many of their daily
// reports mention each lead; a lead opens to its story — every comment they
// wrote on it with the stage changes in between. Numbers come from
// salesDailyReportService.getSalespersonInsights; this file only shows them.
import React, { useEffect, useState } from 'react';
import { ChevronDown, TrendingUp, PauseCircle, Minus, CheckCircle2, XCircle, ArrowRight, Loader2 } from 'lucide-react';
import { fetchSalespersonInsights, fetchLeadReportTimeline } from '../../services/salesDailyReportApiService';
import { formatReportDate } from '../../utils/salesDailyReportPdf';
import { STATUS_LABEL } from './leadPipeline';
import { formatInr } from './leadFormat';

const SHOWN = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const daysSince = (iso) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS)) : null);

const TAGS = {
  moving: { label: 'Moving', icon: TrendingUp, cls: 'bg-[#ECFDF3] text-[#027A48] border-[#ABEFC6]' },
  stuck: { label: 'Stuck', icon: PauseCircle, cls: 'bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]' },
  steady: { label: 'No stage change yet', icon: Minus, cls: 'bg-[#F2F4F7] text-[#475467] border-[#E4E7EC]' },
  won: { label: 'Won', icon: CheckCircle2, cls: 'bg-[#ECFDF3] text-[#027A48] border-[#ABEFC6]' },
  lost: { label: 'Lost', icon: XCircle, cls: 'bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]' },
  dead: { label: 'Dead', icon: XCircle, cls: 'bg-[#F2F4F7] text-[#475467] border-[#E4E7EC]' }
};

const TagPill = ({ lead }) => {
  const t = TAGS[lead.tag] || TAGS.steady;
  const Icon = t.icon;
  const text = lead.tag === 'stuck' ? `Stuck · no stage move in ${lead.idle_days}d`
    : lead.tag === 'moving' ? `Moving · ${lead.stage_changes} stage change${lead.stage_changes === 1 ? '' : 's'}`
    : t.label;
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${t.cls}`}><Icon className="w-3 h-3" />{text}</span>;
};

const Timeline = ({ salesId, lead }) => {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    fetchLeadReportTimeline(salesId, lead.lead_id)
      .then((rows) => { if (alive) setItems(rows); })
      .catch((err) => { if (alive) setError(err.message || 'Could not load'); });
    return () => { alive = false; };
  }, [salesId, lead.lead_id]);
  if (error) return <p className="px-3 pb-3 text-[11px] text-[#B42318]">{error}</p>;
  if (!items) return <div className="px-3 pb-3"><Loader2 className="w-4 h-4 text-[#004898] animate-spin" /></div>;
  return (
    <ol className="px-3 pb-3 space-y-1.5 border-l-2 border-[#E4E7EC] ml-4">
      {items.map((it, i) => (
        <li key={i} className="pl-3 relative">
          <span className={`absolute -left-[5px] top-1.5 w-2 h-2 rounded-full ${it.kind === 'stage' ? 'bg-[#004898]' : 'bg-[#D0D5DD]'}`} />
          <span className="text-[10px] font-bold text-[#98A2B3] mr-1.5">{formatReportDate(it.date)}</span>
          {it.kind === 'stage' ? (
            <span className="text-[11px] font-bold text-[#004898] inline-flex items-center gap-1">
              {STATUS_LABEL[it.from_status] || it.from_status || '—'} <ArrowRight className="w-3 h-3" /> {STATUS_LABEL[it.to_status] || it.to_status}
              {it.actor_name && <span className="font-semibold text-[#98A2B3]">· {it.actor_name}</span>}
            </span>
          ) : (
            <span className="text-[12px] text-[#344054] whitespace-pre-wrap break-words">{it.comment}</span>
          )}
        </li>
      ))}
    </ol>
  );
};

export const SalespersonInsights = ({ salesId, period, periodPhrase }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openLead, setOpenLead] = useState(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError('');
    setOpenLead(null);
    fetchSalespersonInsights(salesId, period)
      .then((d) => { if (alive) setData(d); })
      .catch((err) => { if (alive) setError(err.message || 'Could not load insights'); });
    return () => { alive = false; };
  }, [salesId, period]);

  if (error) return <p className="text-xs text-[#B42318]">{error}</p>;
  if (!data) return <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 text-[#004898] animate-spin" /></div>;

  const { summary, leads, potentials, stuck_rule: rule } = data;
  const shown = showAll ? leads : leads.slice(0, SHOWN);
  const stuck = leads.filter((l) => l.tag === 'stuck').length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-lg border border-[#E4E7EC] py-2">
          <div className="text-lg font-extrabold text-[#172033]">{summary.days_reported}</div>
          <div className="text-[11px] text-[#667085]">Days reported{summary.last_report ? ` · last ${formatReportDate(summary.last_report).slice(0, 6)}` : ''}</div>
        </div>
        <div className="rounded-lg border border-[#E4E7EC] py-2">
          <div className="text-lg font-extrabold text-[#172033]">{summary.leads_worked}</div>
          <div className="text-[11px] text-[#667085]">Leads worked on</div>
        </div>
        <div className={`rounded-lg border py-2 ${stuck ? 'border-[#FECDCA] bg-[#FEF3F2]' : 'border-[#E4E7EC]'}`}>
          <div className={`text-lg font-extrabold ${stuck ? 'text-[#B42318]' : 'text-[#172033]'}`}>{stuck}</div>
          <div className={`text-[11px] ${stuck ? 'text-[#B42318]' : 'text-[#667085]'}`}>Stuck leads</div>
        </div>
      </div>

      <div>
        <h4 className="text-xs font-bold text-[#667085] uppercase tracking-wider">Most worked leads</h4>
        <p className="text-[11px] text-[#667085] mt-0.5 mb-2">
          Ranked by how many of their daily reports mention the lead {periodPhrase}. Stuck = reported {rule.min_reports}+ times
          with no forward stage move in {rule.min_days}+ days. Tap a lead to read the work behind it.
        </p>
        {leads.length === 0 ? (
          <p className="text-sm text-center text-[#667085] py-4 rounded-lg border border-dashed border-[#E4E7EC]">No leads in their reports {periodPhrase}.</p>
        ) : (
          <div className="rounded-xl border border-[#E4E7EC] divide-y divide-[#F2F4F7]">
            {shown.map((lead) => {
              const open = openLead === lead.lead_id;
              const inStage = daysSince(lead.status_changed_at);
              return (
                <div key={lead.lead_id}>
                  <button onClick={() => setOpenLead(open ? null : lead.lead_id)} className="w-full px-3 py-2.5 flex items-start gap-3 text-left hover:bg-[#F8FAFC]">
                    <span className="shrink-0 mt-0.5 min-w-[2.25rem] text-center rounded-md bg-[#EFF5FC] text-[#004898] text-xs font-extrabold py-1 tabular-nums" title="Reports mentioning this lead">{lead.mentions}×</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[13px] font-extrabold text-[#172033] truncate">
                        {lead.company}
                        {lead.value_estimate ? <span className="ml-1.5 text-[11px] font-semibold text-[#667085]">{formatInr(lead.value_estimate)}</span> : null}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-[11px] text-[#667085]">
                        <span className="font-semibold text-[#344054]">{STATUS_LABEL[lead.status] || lead.status}{inStage != null ? ` · ${inStage}d in stage` : ''}</span>
                        <span>Last reported {formatReportDate(lead.last_reported).slice(0, 6)}</span>
                        <TagPill lead={lead} />
                        {lead.with_someone_else && <span className="text-[#B54708] font-semibold">Now with {lead.assigned_name || 'someone else'}</span>}
                        {!lead.assigned_to && !['won', 'lost', 'dead'].includes(lead.status) && <span className="text-[#B54708] font-semibold">Back in the pool</span>}
                        {lead.archived && <span className="font-semibold">Archived</span>}
                      </span>
                    </span>
                    <ChevronDown className={`w-4 h-4 text-[#98A2B3] shrink-0 mt-1 transition-transform ${open ? 'rotate-180' : ''}`} />
                  </button>
                  {open && <Timeline salesId={salesId} lead={lead} />}
                </div>
              );
            })}
          </div>
        )}
        {leads.length > SHOWN && (
          <button onClick={() => setShowAll((v) => !v)} className="mt-2 text-[11px] font-bold text-[#004898] hover:underline">
            {showAll ? 'Show top 10' : `Show all ${leads.length}`}
          </button>
        )}
      </div>

      {potentials.length > 0 && (
        <div>
          <h4 className="text-xs font-bold text-[#667085] uppercase tracking-wider mb-2">Potential leads they mention most</h4>
          <div className="flex flex-wrap gap-1.5">
            {potentials.map((p) => (
              <span key={p.company} className="rounded-full bg-[#F4F3FF] text-[#5925DC] px-2.5 py-1 text-[11px] font-semibold" title={`Last ${formatReportDate(p.last_reported)}`}>
                {p.company} · {p.mentions}×
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
