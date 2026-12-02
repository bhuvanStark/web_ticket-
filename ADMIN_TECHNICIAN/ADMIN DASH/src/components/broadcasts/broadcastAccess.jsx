// Who may open the Broadcasts page: the Super Admin ('owner') and the admins
// and employees they allowed ('sender'). The backend decides
// (middleware/broadcastAuth.js) and re-checks on every request; this only
// decides whether to show the nav entry and the page.
import React, { useEffect, useState } from 'react';
import { Megaphone, Loader2 } from 'lucide-react';
import { EmptyState } from '../common/EmptyState';
import { fetchBroadcastAccessInApi } from '../../services/broadcastApiService';
import { BroadcastsPage } from './BroadcastsPage';

// Employees who were given the page get this on top of their normal nav.
export const broadcastNavItems = [{ id: 'broadcasts', label: 'Broadcasts', mobileLabel: 'Broadcast', icon: Megaphone }];

// One /admin/broadcasts/access check per signed-in token, shared by every caller.
let cached = { token: null, promise: null, value: null };
const NO_ACCESS = { canAccess: false, mode: null };

function loadAccess() {
  const token = localStorage.getItem('admin_access_token');
  if (!token) return Promise.resolve(NO_ACCESS);
  if (cached.token !== token) {
    cached = { token, value: null, promise: fetchBroadcastAccessInApi().catch(() => NO_ACCESS) };
    cached.promise.then((value) => { if (cached.token === token) cached.value = value; });
  }
  return cached.promise;
}

// `enabled` false skips the request; `recheck` drops the cached answer first
// (the page itself always rechecks, so a revoked grant shows "No Access").
export function useBroadcastAccess(enabled = true, { recheck = false } = {}) {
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

// The page for every role, behind a fresh access check. A stale nav entry
// or a ?page=broadcasts URL never shows anything without the server's yes.
export const BroadcastsAccessPage = () => {
  const access = useBroadcastAccess(true, { recheck: true });
  if (access.loading) {
    return <div className="flex justify-center py-32"><Loader2 className="w-8 h-8 text-[#004898] animate-spin" /></div>;
  }
  if (!access.canAccess) {
    return <EmptyState title="No Access" subtitle="Broadcasts are available to the Super Admin and the people they allow." icon="inbox" />;
  }
  return <BroadcastsPage canManageAccess={access.mode === 'owner'} />;
};
