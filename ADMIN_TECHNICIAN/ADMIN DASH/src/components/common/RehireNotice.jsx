import React from 'react';
import { RotateCcw } from 'lucide-react';
import { formatIndiaDay } from '../../utils/dateKey';

// Shown inside an Add Technician / Sales / Back-Office form when the typed
// email belongs to a removed employee of that role. There is no list of
// removed staff: the admin types the person in again and is asked here.
//
// removed: { id, full_name, removed_at } from the create call's 409.
export const RehireNotice = ({ removed, busy, onRehire, onCancel }) => (
  <div role="alert" className="rounded-xl border border-[#F5C26B] bg-[#FFF8EB] p-4 space-y-3">
    <p className="text-sm text-[#172033]">
      This email belonged to <span className="font-bold">{removed.full_name}</span>, removed on{' '}
      <span className="font-bold">{formatIndiaDay(removed.removed_at)}</span>. Rehire them?
    </p>
    <p className="text-xs text-[#667085]">
      Their old account comes back on with the details above, and their past work stays under their name.
      Access like Quote Manager, Store Manager or Broadcasts starts empty.
    </p>
    <div className="flex items-center justify-end gap-2">
      <button type="button" onClick={onCancel} disabled={busy} className="btn btn-secondary text-xs">Cancel</button>
      <button type="button" onClick={onRehire} disabled={busy} className="btn btn-primary text-xs disabled:opacity-70">
        <RotateCcw className="w-4 h-4" />
        <span>{busy ? 'Rehiring…' : 'Rehire'}</span>
      </button>
    </div>
  </div>
);
