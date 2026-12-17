// Sales & Back-Office Roles V1 — Admin management page for the Back-Office
// roster (plan §5). Identical shape to SalesPage.jsx (see its file header
// for the rationale behind the self-contained, non-AppContext pattern);
// kept as a separate file rather than parameterizing one over both roles,
// matching this codebase's existing precedent of per-entity page files.
import React, { useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Search, Plus, Pencil, UserX, ClipboardList, X, CheckCircle } from 'lucide-react';
import { TableSkeleton } from '../common/SkeletonLoader';
import { EMPLOYEE_LOCATIONS } from '../../utils/employeeLocations';
import { validateForm, required, email as emailRule, phone as phoneRule, minLength } from '../../utils/validation';
import { fetchBackOfficeInApi, createBackOfficeInApi, updateBackOfficeInApi } from '../../services/backOfficeApiService';
import { RemoveStaffDialog } from '../common/RemoveStaffDialog';
import { RehireNotice } from '../common/RehireNotice';
import { formatIndiaDay } from '../../utils/dateKey';
import { rehireStaffInApi } from '../../services/staffRemovalApiService';
import { useQuoteManagers, QuoteManagerToggle } from '../quotes/QuoteManagerToggle';
import { useTallyMakers, TallyMakerToggle } from '../tally/TallyMakerToggle';
import { TALLY_DESK_ENABLED } from '../tally/tallyShared';
import { useStockManagers, StockManagerToggle } from '../stock/StockManagerToggle';

const FieldError = ({ children }) =>
  children ? <p className="mt-1 text-[11px] font-semibold text-[#DC2626]">{children}</p> : null;

const BackOfficeFormModal = ({ mode, employee, onClose, onSaved, showToast }) => {
  const isEdit = mode === 'edit';
  const [fullName, setFullName] = useState(employee?.full_name || '');
  const [email, setEmail] = useState(employee?.email || '');
  const [phone, setPhone] = useState(employee?.phone || '');
  const [location, setLocation] = useState(employee?.location || EMPLOYEE_LOCATIONS[0]);
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  // { id, full_name, removed_at } when the typed email is a removed employee's.
  const [rehire, setRehire] = useState(null);

  const rules = {
    fullName: [required('Name is required'), minLength(2)],
    email: [required('Email is required'), emailRule()],
    phone: [required('Phone number is required'), phoneRule()]
  };
  const values = () => ({ fullName, email, phone });
  const markTouched = (n) => { setTouched((t) => ({ ...t, [n]: true })); setErrors(validateForm(values(), rules)); };
  const errFor = (n) => (touched[n] ? errors[n] : null);
  const inputCls = (n) =>
    `w-full px-3 py-2 border rounded-lg text-sm text-[#172033] outline-none ${
      errFor(n) ? 'border-[#DC2626] focus:border-[#DC2626]' : 'border-[#E4E7EC] focus:border-[#004898]'
    }`;

  const checkForm = () => {
    const found = validateForm(values(), rules);
    setErrors(found);
    setTouched({ fullName: true, email: true, phone: true });
    if (Object.keys(found).length > 0) {
      showToast('Please fix the highlighted fields.', 'error');
      return false;
    }
    return true;
  };
  const payloadOf = () => ({ full_name: fullName.trim(), email: email.trim(), phone: phone.trim(), location: location || null });

  const handleSave = async (e) => {
    e.preventDefault();
    if (!checkForm()) return;
    const payload = payloadOf();
    setIsSubmitting(true);
    try {
      if (isEdit) await updateBackOfficeInApi(employee.id, payload);
      else await createBackOfficeInApi(payload);
      showToast(`Back-Office employee ${isEdit ? 'updated' : 'added'} successfully.`, 'success');
      onSaved();
    } catch (err) {
      if (err.removed) setRehire(err.removed);
      else showToast(err.message || 'Save failed', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRehire = async () => {
    if (!checkForm()) return;
    setIsSubmitting(true);
    try {
      const done = await rehireStaffInApi('back_office', rehire.id, payloadOf());
      showToast(`${done.full_name} re-added (was removed on ${formatIndiaDay(done.previously_removed_at)}).`, 'success');
      onSaved();
    } catch (err) {
      showToast(err.message || 'Rehire failed', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-[#E4E7EC] overflow-hidden flex flex-col max-h-[90vh]">
        <div className="p-5 border-b border-[#E4E7EC] bg-[#F8FAFC] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#004898] text-white flex items-center justify-center">
              <ClipboardList className="w-5 h-5" />
            </div>
            <h3 className="font-extrabold text-lg text-[#172033]">{isEdit ? 'Edit Back-Office Employee' : 'Add Back-Office Employee'}</h3>
          </div>
          <button onClick={onClose} disabled={isSubmitting} className="p-1 text-[#667085] hover:text-[#172033] rounded-lg hover:bg-white transition-all disabled:opacity-50">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4 overflow-y-auto flex-1">
          <div>
            <label className="form-label">Full Name *</label>
            <input
              type="text" value={fullName}
              onChange={(e) => { setFullName(e.target.value); if (touched.fullName) markTouched('fullName'); }}
              onBlur={() => markTouched('fullName')}
              placeholder="e.g. Anjali Rao"
              className={`${inputCls('fullName')} font-bold`}
            />
            <FieldError>{errFor('fullName')}</FieldError>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label">Email *</label>
              <input
                type="email" value={email}
                onChange={(e) => { setEmail(e.target.value); setRehire(null); if (touched.email) markTouched('email'); }}
                onBlur={() => markTouched('email')}
                placeholder="name@company.com"
                className={inputCls('email')}
              />
              <FieldError>{errFor('email')}</FieldError>
            </div>
            <div>
              <label className="form-label">Phone *</label>
              <input
                type="text" value={phone}
                onChange={(e) => { setPhone(e.target.value); if (touched.phone) markTouched('phone'); }}
                onBlur={() => markTouched('phone')}
                placeholder="+91 98765 11223"
                className={inputCls('phone')}
              />
              <FieldError>{errFor('phone')}</FieldError>
            </div>
          </div>

          <div>
            <label className="form-label">Branch</label>
            <select
              value={location} onChange={(e) => setLocation(e.target.value)}
              className="w-full px-3 py-2 border border-[#E4E7EC] rounded-lg text-sm font-semibold text-[#172033] outline-none focus:border-[#004898]"
            >
              {EMPLOYEE_LOCATIONS.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>

          {rehire && (
            <RehireNotice removed={rehire} busy={isSubmitting} onRehire={handleRehire} onCancel={() => setRehire(null)} />
          )}

          <div className="pt-3 border-t border-[#E4E7EC] flex items-center justify-end gap-3">
            <button type="button" onClick={onClose} disabled={isSubmitting} className="btn btn-secondary">Cancel</button>
            <button type="submit" disabled={isSubmitting || Boolean(rehire)} className="btn btn-primary disabled:opacity-70">
              <CheckCircle className="w-4 h-4" />
              <span>{isSubmitting ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Employee'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export const BackOfficePage = () => {
  const { showToast, currentUser } = useApp();
  // Quotation module — only the Super Admin assigns the Quote Manager tag.
  const isSuperAdmin = currentUser?.isSuperAdmin === true;
  const quoteManagers = useQuoteManagers(isSuperAdmin);
  // Tally is shelved: its column is left out entirely (no gap), tags kept.
  const showTally = isSuperAdmin && TALLY_DESK_ENABLED;
  const tallyMakers = useTallyMakers(showTally);
  const stockManagers = useStockManagers(isSuperAdmin);
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [modal, setModal] = useState(null);
  // Remove (or, with no work history, Delete) — see RemoveStaffDialog.
  const [pendingRemove, setPendingRemove] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await fetchBackOfficeInApi();
      setEmployees(Array.isArray(data) ? data : []);
    } catch (err) {
      showToast?.(err.message || 'Could not load Back-Office roster', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const branches = [...new Set(employees.map((e) => e.location).filter(Boolean))].sort();
  const filtered = employees.filter((e) =>
    (!branchFilter || e.location === branchFilter) &&
    ((e.full_name || '').toLowerCase().includes(search.toLowerCase()) || (e.email || '').toLowerCase().includes(search.toLowerCase()))
  );

  if (loading) return <TableSkeleton rows={4} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-extrabold text-[#172033] tracking-tight">Back-Office Roster</h2>
          <p className="text-xs md:text-sm text-[#667085] mt-0.5">Manage Back-Office employees and their branch assignment.</p>
        </div>
        <button onClick={() => setModal({ mode: 'create' })} className="btn btn-primary shadow-sm text-xs font-bold">
          <Plus className="w-4 h-4" />
          <span>Add Back-Office Employee</span>
        </button>
      </div>

      <div className="card p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-[#E4E7EC] shadow-xs">
        <div className="relative w-full sm:w-96">
          <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
          <input
            type="text"
            placeholder="Search name or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: '40px' }}
            className="form-input text-xs"
          />
        </div>
        <select
          value={branchFilter}
          onChange={(e) => setBranchFilter(e.target.value)}
          className="text-xs font-semibold text-[#172033] border border-[#E4E7EC] rounded-lg px-3 py-2 bg-white outline-none focus:border-[#004898] cursor-pointer shrink-0"
        >
          <option value="">All Branches</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <div className="text-xs font-bold text-[#004898] bg-[#EFF5FC] px-3 py-1.5 rounded-lg border border-[#B3D1F2] shrink-0">
          Total Back-Office Employees: {filtered.length}
        </div>
      </div>

      <div className="card overflow-hidden border border-[#E4E7EC] shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse bg-white">
            <thead className="bg-[#F8FAFC] text-[#667085] uppercase font-bold text-[10px] tracking-wider border-b border-[#E4E7EC]">
              <tr>
                <th className="px-6 py-4 text-left">Name</th>
                <th className="px-6 py-4 text-left">Phone</th>
                <th className="px-6 py-4 text-left">Branch</th>
                {isSuperAdmin && <th className="px-6 py-4 text-left">Quotations</th>}
                {isSuperAdmin && <th className="px-6 py-4 text-left">Stock</th>}
                {showTally && <th className="px-6 py-4 text-left">Tally</th>}
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F2F4F7]">
              {filtered.length === 0 ? (
                <tr><td colSpan={4 + (isSuperAdmin ? 2 : 0) + (showTally ? 1 : 0)} className="p-8 text-center text-[#667085]">No Back-Office employees match the selected filters.</td></tr>
              ) : (
                filtered.map((e) => (
                  <tr key={e.id} className="hover:bg-[#F8FAFC] transition-all">
                    <td className="px-6 py-4 align-middle">
                      <div className="font-extrabold text-[13px] text-[#172033]">{e.full_name}</div>
                      <div className="text-[11px] text-[#667085]">{e.email}</div>
                    </td>
                    <td className="px-6 py-4 align-middle text-[#475467] font-medium">{e.phone || '—'}</td>
                    <td className="px-6 py-4 align-middle text-[#475467] font-medium">{e.location || '—'}</td>
                    {isSuperAdmin && (
                      <td className="px-6 py-4 align-middle"><QuoteManagerToggle employee={e} managers={quoteManagers} showToast={showToast} /></td>
                    )}
                    {isSuperAdmin && (
                      <td className="px-6 py-4 align-middle"><StockManagerToggle employee={e} managers={stockManagers} showToast={showToast} /></td>
                    )}
                    {showTally && (
                      <td className="px-6 py-4 align-middle"><TallyMakerToggle employee={e} makers={tallyMakers} showToast={showToast} /></td>
                    )}
                    <td className="px-6 py-4 align-middle">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => setModal({ mode: 'edit', employee: e })}
                          className="p-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] text-[#172033] border border-[#E4E7EC] transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center"
                          title="Edit"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => setPendingRemove(e)}
                          className="p-1.5 rounded-lg bg-white hover:bg-[#FEF3F2] text-[#D92D20] border border-[#E4E7EC] hover:border-[#FDA29B] transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center"
                          title="Remove employee"
                        >
                          <UserX className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modal && (
        <BackOfficeFormModal
          mode={modal.mode}
          employee={modal.employee}
          onClose={() => setModal(null)}
          onSaved={() => { setModal(null); load(); }}
          showToast={showToast}
        />
      )}

      {pendingRemove && (
        <RemoveStaffDialog
          role="back_office"
          employee={pendingRemove}
          showToast={showToast}
          onClose={() => setPendingRemove(null)}
          onDone={() => { setPendingRemove(null); load(); }}
        />
      )}
    </div>
  );
};
