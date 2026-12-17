// Stock Register — nav entries, access hook, labels and formatters shared by
// the module's pages. Items come from the list shared with Quotations
// (/api/item-requests); tickets, stock customers and technicians are read
// through /api/stock.
import { useEffect, useState } from 'react';
import { Boxes, PackageCheck } from 'lucide-react';
import { fetchStockAccess } from '../../services/stockApiService';

// Back-Office Store Managers get this on top of their normal nav.
export const stockNavItems = [{ id: 'stock', label: 'Stock', mobileLabel: 'Stock', icon: Boxes }];
export const STOCK_PAGE_IDS = stockNavItems.map((item) => item.id);

// Technicians: the parts they hold. Hidden with the admin's Inventory
// module switch, like the old Spare Parts page.
export const techStockNavItem = { id: 'my-parts', label: 'My Parts', mobileLabel: 'Parts', icon: PackageCheck, module: 'inventory' };

// One /stock/access check per signed-in token, shared by every caller.
let cached = { token: null, promise: null, value: null };
const NO_ACCESS = { canAccess: false, mode: null };

function loadAccess() {
  const token = localStorage.getItem('admin_access_token');
  if (!token) return Promise.resolve(NO_ACCESS);
  if (cached.token !== token) {
    cached = { token, value: null, promise: fetchStockAccess().catch(() => NO_ACCESS) };
    cached.promise.then((value) => { if (cached.token === token) cached.value = value; });
  }
  return cached.promise;
}

// Same contract as useQuoteAccess: `enabled` false skips the request,
// `recheck` drops the cached answer first (module pages use it).
export function useStockAccess(enabled = true, { recheck = false } = {}) {
  const token = localStorage.getItem('admin_access_token');
  const fresh = !recheck && cached.token === token ? cached.value : null;
  const [state, setState] = useState(() => fresh ? { ...fresh, loading: false } : { ...NO_ACCESS, loading: enabled });
  useEffect(() => {
    if (!enabled) { setState({ ...NO_ACCESS, loading: false }); return undefined; }
    if (recheck) cached = { token: null, promise: null, value: null };
    let alive = true;
    loadAccess().then((value) => { if (alive) setState({ ...value, loading: false }); });
    return () => { alive = false; };
  }, [enabled, token, recheck]);
  return state;
}

// What each document is called on screen, and the tone of its pill.
export const DOC_TYPES = {
  inward: { label: 'Inward', short: 'In', tone: 'green' },
  dc: { label: 'Outward', short: 'Out', tone: 'blue' },
  issue: { label: 'Issued to ticket', short: 'Issue', tone: 'violet' },
  return: { label: 'Returned', short: 'Return', tone: 'green' },
  consume: { label: 'Used at site', short: 'Used', tone: 'blue' },
  faulty: { label: 'Marked faulty', short: 'Faulty', tone: 'amber' },
  repaired: { label: 'Repaired', short: 'Repaired', tone: 'green' },
  write_off: { label: 'Written off', short: 'Write-off', tone: 'red' },
  correction: { label: 'Count correction', short: 'Correction', tone: 'amber' }
};
export const docLabel = (doc) => (doc.doc_type === 'dc' && doc.returnable ? 'Returnable Outward (demo)' : DOC_TYPES[doc.doc_type]?.label || doc.doc_type);

export const STATE_LABEL = { store: 'In store', out: 'Out', client: 'Client', faulty: 'Faulty', gone: 'Removed' };

export const TONES = {
  green: 'bg-[#ECFDF3] text-[#027A48] border-[#A6F4C5]',
  blue: 'bg-[#EFF5FC] text-[#004898] border-[#B3D1F2]',
  violet: 'bg-[#F4F3FF] text-[#5925DC] border-[#D9D6FE]',
  amber: 'bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]',
  red: 'bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]',
  gray: 'bg-[#F2F4F7] text-[#475467] border-[#E4E7EC]'
};

export const STATUS_PILL = {
  in: { label: 'In stock', tone: 'green' },
  low: { label: 'Low stock', tone: 'amber' },
  out: { label: 'Out of stock', tone: 'red' }
};

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const num = new Intl.NumberFormat('en-IN');
export const formatINR = (value) => `₹${inr.format(Number(value) || 0)}`;
export const formatQty = (value) => num.format(Number(value) || 0);

// 'YYYY-MM-DD' (as the API sends dates) → 09 Dec 2026, without timezone shifts.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const formatDay = (day) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  return m ? `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '—';
};
export const formatDateTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
};
export const formatHeld = (hours) => {
  const h = Math.max(0, Number(hours) || 0);
  if (h < 1) return 'under 1 h';
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}${h % 24 ? ` ${h % 24} h` : ''}`;
};

// Today in India as YYYY-MM-DD (the store works in IST).
export const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

// A fresh key per opened form: the server posts a double submit only once.
export const newRequestKey = () =>
  (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// Serial numbers typed one per line, or separated by commas / spaces.
export const parseSerials = (text) => String(text || '').split(/[\n,;\s]+/).map((s) => s.trim()).filter(Boolean);

// The serials typed into SerialInputs' boxes, cleaned (blank boxes dropped).
export const enteredSerials = (values) => (values || []).map((v) => String(v || '').trim()).filter(Boolean);
