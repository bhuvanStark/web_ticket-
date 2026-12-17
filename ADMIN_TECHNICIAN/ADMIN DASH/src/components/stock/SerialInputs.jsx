// One numbered box per unit for its serial number (an Inward of 5 shows 5
// boxes). All optional: units left blank get their serial later from the
// item page. Pasting a list (one per line, or comma separated) into any box
// fills it and the boxes after it, so a scanner dump or a copied column
// works in one go.
import React, { useRef } from 'react';
import { parseSerials } from './stockShared';

const box = 'w-full min-w-0 px-2.5 py-1.5 border border-[#E4E7EC] rounded-lg text-xs font-mono text-[#172033] bg-white outline-none focus:border-[#004898] focus:ring-2 focus:ring-[#004898]/10 max-sm:text-base';

export const SerialInputs = ({ count, values, onChange, max = 200, laterHint = true }) => {
  const refs = useRef([]);
  const n = Math.max(0, Math.min(Number(count) || 0, max));
  const list = Array.from({ length: n }, (_, i) => values[i] || '');
  const setAt = (i, v) => {
    const next = [...list];
    next[i] = v;
    onChange(next);
  };
  const paste = (i, e) => {
    const parts = parseSerials(e.clipboardData.getData('text'));
    if (parts.length < 2) return;
    e.preventDefault();
    const next = [...list];
    parts.slice(0, n - i).forEach((p, k) => { next[i + k] = p; });
    onChange(next);
    refs.current[Math.min(n - 1, i + parts.length)]?.focus();
  };
  if (!n) return null;
  const filled = list.filter((v) => v.trim()).length;
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
        {list.map((v, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <span className="w-5 shrink-0 text-right text-[10px] font-bold text-[#98A2B3] tabular-nums">{i + 1}</span>
            <input ref={(el) => { refs.current[i] = el; }} value={v} onChange={(e) => setAt(i, e.target.value)} onPaste={(e) => paste(i, e)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); refs.current[i + 1]?.focus(); } }}
              placeholder="Serial no" className={box} aria-label={`Serial number ${i + 1}`} />
          </div>
        ))}
      </div>
      <p className="text-[11px] text-[#667085]">
        {filled} of {n} entered{laterHint && filled < n ? ` · ${n - filled} can be added later from the item page` : ''}. Paste a list into a box to fill several at once.
        {Number(count) > max ? ` Only the first ${max} boxes are shown.` : ''}
      </p>
    </div>
  );
};
