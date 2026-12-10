// "Store Manager" tag on the Back-Office roster — Super Admin only. The
// backend (PUT /api/stock/managers/:id) enforces the same rule.
import React, { useCallback, useEffect, useState } from 'react';
import { Boxes } from 'lucide-react';
import { fetchStockManagerIds, setStockManager } from '../../services/stockApiService';

export function useStockManagers(enabled) {
  const [ids, setIds] = useState(() => new Set());
  const [pending, setPending] = useState(() => new Set());

  useEffect(() => {
    if (!enabled) return;
    fetchStockManagerIds().then((list) => setIds(new Set(list))).catch(() => {});
  }, [enabled]);

  const toggle = useCallback(async (employee, showToast) => {
    const next = !ids.has(employee.id);
    setPending((p) => new Set(p).add(employee.id));
    try {
      await setStockManager(employee.id, next);
      setIds((s) => { const copy = new Set(s); if (next) copy.add(employee.id); else copy.delete(employee.id); return copy; });
      showToast?.(next ? `${employee.full_name} is now a Store Manager` : `${employee.full_name} is no longer a Store Manager`, 'success');
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setPending((p) => { const copy = new Set(p); copy.delete(employee.id); return copy; });
    }
  }, [ids]);

  return { ids, pending, toggle };
}

export const StockManagerToggle = ({ employee, managers, showToast }) => {
  const on = managers.ids.has(employee.id);
  const busy = managers.pending.has(employee.id);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={busy}
      onClick={() => managers.toggle(employee, showToast)}
      title={on ? 'Remove Store Manager access' : 'Make Store Manager'}
      className={`inline-flex items-center gap-2 text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors disabled:opacity-60 whitespace-nowrap ${
        on ? 'bg-[#F4F3FF] text-[#5925DC] border-[#D9D6FE]' : 'bg-white text-[#667085] border-[#E4E7EC] hover:border-[#D9D6FE]'
      }`}
    >
      <span className={`relative w-7 h-4 rounded-full transition-colors ${on ? 'bg-[#7A5AF8]' : 'bg-[#D0D5DD]'}`}>
        <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-all ${on ? 'left-3.5' : 'left-0.5'}`} />
      </span>
      <Boxes className="w-3.5 h-3.5" />
      Store Manager
    </button>
  );
};
