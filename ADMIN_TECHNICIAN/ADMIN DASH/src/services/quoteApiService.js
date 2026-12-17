// Quotation module — every /api/quotes call. Same authFetch/readApiData
// contract as the other per-module services.
import { authFetch, readApiData, authHeaders, API_BASE_URL } from './adminApiService';

const BASE = `${API_BASE_URL}/quotes`;

async function call(path, { method = 'GET', body, operation } = {}) {
  const res = await authFetch(`${BASE}${path}`, {
    method,
    headers: authHeaders(Boolean(body)),
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const error = new Error(payload?.message || payload?.error || `Failed to ${operation}`);
    error.details = payload?.details;
    error.status = res.status;
    throw error;
  }
  return readApiData(res, operation);
}

const qs = (params) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== '' && v != null) search.set(k, v);
  const s = search.toString();
  return s ? `?${s}` : '';
};

export const fetchQuoteAccess = () => call('/access', { operation: 'check quotation access' });

// Quote Manager tag (Super Admin, Back-Office roster)
export const fetchQuoteManagerIds = () => call('/managers', { operation: 'load Quote Managers' });
export const setQuoteManager = (backOfficeId, enabled) =>
  call(`/managers/${backOfficeId}`, { method: 'PUT', body: { enabled }, operation: 'update Quote Manager' });

// Catalog: brands (groups) > shared categories > items
export const fetchQuoteGroups = () => call('/groups', { operation: 'load brands' });
export const createQuoteGroup = (name) => call('/groups', { method: 'POST', body: { name }, operation: 'create brand' });
export const renameQuoteGroup = (id, name) => call(`/groups/${id}`, { method: 'PATCH', body: { name }, operation: 'rename brand' });
export const deleteQuoteGroup = (id) => call(`/groups/${id}`, { method: 'DELETE', operation: 'delete brand' });
export const mergeQuoteGroup = (id, intoGroupId) =>
  call(`/groups/${id}/merge`, { method: 'POST', body: { into_group_id: intoGroupId }, operation: 'merge brands' });
export const convertQuoteGroupToCategory = (id, intoGroupId) =>
  call(`/groups/${id}/to-category`, { method: 'POST', body: { into_group_id: intoGroupId || null }, operation: 'turn brand into category' });
export const linkQuoteGroupCategory = (groupId, categoryId) =>
  call(`/groups/${groupId}/categories/${categoryId}`, { method: 'PUT', operation: 'add category to brand' });
export const unlinkQuoteGroupCategory = (groupId, categoryId) =>
  call(`/groups/${groupId}/categories/${categoryId}`, { method: 'DELETE', operation: 'remove category from brand' });

export const fetchQuoteCategories = () => call('/categories', { operation: 'load categories' });
export const createQuoteCategory = (name, groupId) =>
  call('/categories', { method: 'POST', body: { name, group_id: groupId || undefined }, operation: 'create category' });
export const renameQuoteCategory = (id, name) => call(`/categories/${id}`, { method: 'PATCH', body: { name }, operation: 'rename category' });
export const deleteQuoteCategory = (id) => call(`/categories/${id}`, { method: 'DELETE', operation: 'delete category' });

export const fetchQuoteItems = (params) => call(`/items${qs(params)}`, { operation: 'load items' });
export const fetchQuoteCatalogSummary = () => call('/items/summary', { operation: 'load catalog summary' });
export const bulkSetQuoteItems = (ids, { groupId, categoryId }) =>
  call('/items/bulk-set', { method: 'POST', body: { ids, group_id: groupId, category_id: categoryId }, operation: 'update items' });
export const setQuoteItemModelNos = (items) => call('/items/model-nos', { method: 'POST', body: { items }, operation: 'save model nos' });
export const setQuoteItemHsnCodes = (items) => call('/items/hsn-codes', { method: 'POST', body: { items }, operation: 'save HSN/SAC codes' });
export const createQuoteItem = (item) => call('/items', { method: 'POST', body: item, operation: 'create item' });
export const updateQuoteItem = (id, item) => call(`/items/${id}`, { method: 'PATCH', body: item, operation: 'update item' });
export const deleteQuoteItems = (ids) => call('/items/delete', { method: 'POST', body: { ids }, operation: 'delete items' });
export const importQuoteItems = (rows) => call('/items/import', { method: 'POST', body: { rows }, operation: 'import items' });

// Quote leads
export const fetchQuoteLeads = (params) => call(`/leads${qs(params)}`, { operation: 'load leads' });
export const createQuoteLead = (lead) => call('/leads', { method: 'POST', body: lead, operation: 'create lead' });
export const updateQuoteLead = (id, lead) => call(`/leads/${id}`, { method: 'PATCH', body: lead, operation: 'update lead' });
export const deleteQuoteLead = (id) => call(`/leads/${id}`, { method: 'DELETE', operation: 'delete lead' });
// Sales employees, for the lead's account manager.
export const fetchAccountManagers = () => call('/account-managers', { operation: 'load account managers' });

// Quotations
export const fetchQuotes = (params) => call(`/${qs(params)}`, { operation: 'load quotations' });
export const createQuote = (leadId) => call('/', { method: 'POST', body: { lead_id: leadId }, operation: 'create quotation' });
export const fetchQuote = (id) => call(`/${id}`, { operation: 'load quotation' });
export const setQuoteStatus = (id, body) => call(`/${id}/status`, { method: 'PATCH', body, operation: 'update status' });
export const addQuoteScope = (id, title, currentTitle) =>
  call(`/${id}/scopes`, { method: 'POST', body: { title, current_title: currentTitle }, operation: 'add scope' });
export const renameQuoteScope = (id, title) => call(`/${id}/scope`, { method: 'PATCH', body: { title }, operation: 'rename scope' });
export const moveQuoteScope = (id, leadId) => call(`/${id}/lead`, { method: 'PATCH', body: { lead_id: leadId }, operation: 'move scope' });
export const createQuoteVersion = (id) => call(`/${id}/versions`, { method: 'POST', operation: 'create version' });
export const fetchQuoteVersion = (id, versionId) => call(`/${id}/versions/${versionId}`, { operation: 'load version' });
export const saveQuoteVersion = (id, versionId, body) =>
  call(`/${id}/versions/${versionId}`, { method: 'PUT', body, operation: 'save quotation' });
// boq: the BOQ Export (sent as `accounting`, its name before 2026-12-16).
export const recordQuoteExport = (id, versionId, format, internal, boq = false) =>
  call(`/${id}/versions/${versionId}/exported`, { method: 'POST', body: { format, internal, accounting: boq }, operation: 'log export' });
export const fetchQuoteEvents = (id) => call(`/${id}/events`, { operation: 'load history' });

// Edit lease — one editor per quotation. `takeover` replaces someone else's.
export const acquireQuoteLock = (id, takeover = false) =>
  call(`/${id}/lock`, { method: 'POST', body: { takeover }, operation: 'start editing' });
export const releaseQuoteLock = (id) => call(`/${id}/lock`, { method: 'DELETE', operation: 'stop editing' });
// Fire-and-forget release while the tab is closing (keepalive outlives the page).
export const releaseQuoteLockOnUnload = (id) => {
  fetch(`${BASE}/${id}/lock`, { method: 'DELETE', headers: authHeaders(false), keepalive: true }).catch(() => {});
};

// Deletion needs the Super Admin's approval.
export const requestQuoteDelete = (id, reason) =>
  call(`/${id}/delete-request`, { method: 'POST', body: { reason }, operation: 'request deletion' });
export const cancelQuoteDeleteRequest = (id) =>
  call(`/${id}/delete-request`, { method: 'DELETE', operation: 'cancel delete request' });
export const approveQuoteDelete = (id) =>
  call(`/${id}/delete-request/approve`, { method: 'POST', operation: 'approve deletion' });
export const rejectQuoteDelete = (id, note) =>
  call(`/${id}/delete-request/reject`, { method: 'POST', body: { note }, operation: 'reject deletion' });
