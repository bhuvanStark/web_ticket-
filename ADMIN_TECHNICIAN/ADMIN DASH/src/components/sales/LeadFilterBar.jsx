// Building blocks for the Sales lead-list toolbars (Admin Leads tab and the
// Sales employee's My Leads page), so both lists share one layout:
//   ViewTabs   — which list you're looking at (All / Unassigned / …)
//   SearchField, ToggleChip, FilterDivider — the filter row underneath
//   DateRangeFilter — From / To dates with quick ranges (My Leads, Daily Report)
// Purely presentational; callers own all filter state.
import React from 'react';
import { Search, X, CalendarDays } from 'lucide-react';
import { todayKey, quickRanges } from './leadPipeline';

// Underlined tabs across the top of the list panel. Swipeable on phones.
// tabs: [{ id, label, icon?, count?, countTone? }]; countTone colors a
// non-zero badge (e.g. 'bg-[#5925DC] text-white').
export const ViewTabs = ({ tabs, value, onChange }) => (
  <div role="tablist" className="sales-scroll-x flex items-center gap-1 overflow-x-auto px-2 sm:px-3 border-b border-[#E4E7EC]">
    {tabs.map((t) => {
      const active = value === t.id;
      const Icon = t.icon;
      return (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => onChange(t.id)}
          className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-3 -mb-px border-b-2 text-[13px] font-bold transition-colors ${
            active ? 'border-[#004898] text-[#004898]' : 'border-transparent text-[#667085] hover:text-[#172033]'
          }`}
        >
          {Icon && <Icon className="w-4 h-4" />}
          {t.label}
          {t.count != null && (
            <span className={`min-w-[20px] rounded-full px-1.5 py-px text-center text-[10px] font-bold ${
              t.count && t.countTone ? t.countTone : active ? 'bg-[#DCEBFA] text-[#004898]' : 'bg-[#F2F4F7] text-[#667085]'
            }`}>{t.count}</span>
          )}
        </button>
      );
    })}
  </div>
);

export const SearchField = ({ value, onChange, placeholder = 'Search company, phone, contact or Ref ID…', className = '' }) => (
  <div className={`relative ${className}`}>
    <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label="Search leads"
      className="form-input text-xs !py-2 !pr-8"
    />
    {value && (
      <button type="button" onClick={() => onChange('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#98A2B3] hover:text-[#344054]">
        <X className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

// A filter on/off pill. `count` shows a badge; `activeTone` overrides the
// selected colors (defaults to brand blue).
export const ToggleChip = ({ active, onClick, icon: Icon, label, count, countTone, activeTone, title }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    title={title}
    className={`shrink-0 whitespace-nowrap px-3 py-2 text-xs font-bold rounded-lg border inline-flex items-center gap-1.5 transition-colors ${
      active ? (activeTone || 'border-[#004898] bg-[#EFF5FC] text-[#004898]') : 'border-[#E4E7EC] bg-white text-[#344054] hover:bg-[#F8FAFC]'
    }`}
  >
    {Icon && <Icon className="w-3.5 h-3.5" />}
    {label}
    {count != null && (
      <span className={`rounded-full px-1.5 text-[10px] ${count && countTone ? countTone : 'bg-[#F2F4F7] text-[#667085]'}`}>{count}</span>
    )}
  </button>
);

export const FilterDivider = () => <span className="hidden lg:block h-6 w-px bg-[#E4E7EC] shrink-0" aria-hidden="true" />;

// The bordered panel that holds tabs, filters and the list itself.
export const ListPanel = ({ children, className = '' }) => (
  <div className={`rounded-xl border border-[#E4E7EC] bg-white shadow-xs ${className}`}>{children}</div>
);

// From / To date filter (YYYY-MM-DD, both inclusive) with quick ranges.
// Picking just one date shows that single day (the other end follows it);
// pick the other end to widen it into a range. `value` = { from, to }.
const dateInput = 'min-w-0 w-[8.5rem] text-xs border border-[#E4E7EC] rounded-lg px-2 py-1.5 bg-white text-[#172033] outline-none focus:border-[#004898] max-sm:text-base max-sm:w-full';
export const DateRangeFilter = ({ value, onChange, label = 'Date' }) => {
  const { from, to } = value;
  const today = todayKey();
  const setFrom = (next) => onChange({ from: next, to: next && (!to || to < next) ? next : to });
  const setTo = (next) => onChange({ from: next && (!from || from > next) ? next : from, to: next });
  const active = Boolean(from || to);
  return (
    <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
      <div className="grid grid-cols-[auto_1fr_auto_1fr] sm:flex items-center gap-1.5 text-[11px] font-bold text-[#667085]">
        <CalendarDays className="w-3.5 h-3.5 text-[#98A2B3]" aria-hidden="true" />
        <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className={dateInput} aria-label={`${label} from`} />
        <span>to</span>
        <input type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} className={dateInput} aria-label={`${label} to`} />
      </div>
      <div className="sales-scroll-x flex items-center gap-1.5 overflow-x-auto">
        {quickRanges().map(([name, start, end]) => (
          <button key={name} type="button" onClick={() => onChange({ from: start, to: end })} aria-pressed={from === start && to === end}
            className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full border text-[11px] font-bold transition-colors ${from === start && to === end ? 'bg-[#004898] border-[#004898] text-white' : 'bg-white border-[#E4E7EC] text-[#475467] hover:border-[#B3D1F2] hover:text-[#004898]'}`}>
            {name}
          </button>
        ))}
        {active && (
          <button type="button" onClick={() => onChange({ from: '', to: '' })} className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-[#667085] hover:text-[#172033]">
            <X className="w-3 h-3" /> All dates
          </button>
        )}
      </div>
    </div>
  );
};
