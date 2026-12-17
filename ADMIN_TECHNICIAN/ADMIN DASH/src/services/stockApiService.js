// Stock Register — every /api/stock call. Same authFetch/readApiData
// contract as the other per-module services.
import { authFetch, readApiData, authHeaders, API_BASE_URL } from './adminApiService';

const BASE = `${API_BASE_URL}/stock`;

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

export const fetchStockAccess = () => call('/access', { operation: 'check stock access' });

// Store Manager tag (Super Admin only)
export const fetchStockManagerIds = () => call('/managers', { operation: 'load Store Managers' });
export const setStockManager = (backOfficeId, enabled) =>
  call(`/managers/${backOfficeId}`, { method: 'PUT', body: { enabled }, operation: 'update Store Manager' });

// Items: the store's side of the item list shared with Quotations (new
// items go through itemRequestApiService.js).
export const fetchStockBrands = () => call('/brands', { operation: 'load brands' });
export const fetchStockItems = (params) => call(`/items${qs(params)}`, { operation: 'load stock' });
export const fetchStockSummary = () => call('/summary', { operation: 'load stock summary' });
export const fetchStockItem = (id) => call(`/items/${id}`, { operation: 'load item' });
// { serialised, min_qty }
export const updateStockSettings = (id, settings) => call(`/items/${id}`, { method: 'PATCH', body: settings, operation: 'update item' });
// Serial numbers for units in the store that came in without one.
export const addStockSerials = (id, serials, documentId) =>
  call(`/items/${id}/serials`, { method: 'POST', body: { serials, document_id: documentId || undefined }, operation: 'add serial numbers' });
export const renameStockSerial = (id, from, to) =>
  call(`/items/${id}/serials`, { method: 'PATCH', body: { from, to }, operation: 'correct serial number' });
// No stock history: off the Stock list. With history: archived, once options.archive confirms it.
export const deleteStockItem = (id, options) =>
  call(`/items/${id}`, { method: 'DELETE', body: options, operation: 'remove item' });
export const restoreStockItem = (id) => call(`/items/${id}/restore`, { method: 'POST', operation: 'restore item' });

// Lookups
export const fetchStockVendors = () => call('/vendors', { operation: 'load vendors' });
export const createStockVendor = (vendor) => call('/vendors', { method: 'POST', body: vendor, operation: 'create vendor' });
// Stock customers: the module's own list, not the main customer accounts.
export const fetchStockCustomers = () => call('/customers', { operation: 'load customers' });
export const createStockCustomer = (customer) => call('/customers', { method: 'POST', body: customer, operation: 'create customer' });
export const updateStockCustomer = (id, customer) => call(`/customers/${id}`, { method: 'PATCH', body: customer, operation: 'update customer' });
export const fetchStockTickets = (search) => call(`/tickets${qs({ search })}`, { operation: 'load tickets' });
export const fetchStockTechnicians = () => call('/technicians', { operation: 'load technicians' });

// Documents
export const fetchStockDocuments = (params) => call(`/documents${qs(params)}`, { operation: 'load stock history' });
export const fetchStockDocument = (id) => call(`/documents/${id}`, { operation: 'load document' });
export const createStockDocument = (doc) => call('/documents', { method: 'POST', body: doc, operation: 'save' });
// An Inward on hold (a new item on it waits for approval).
export const updateHeldInward = (id, doc) => call(`/documents/${id}`, { method: 'PUT', body: doc, operation: 'save' });
export const decideStockDocument = (id, decision, note) =>
  call(`/documents/${id}/decision`, { method: 'POST', body: { decision, note }, operation: 'record decision' });
export const withdrawStockDocument = (id) => call(`/documents/${id}/withdraw`, { method: 'POST', operation: 'withdraw request' });

export const fetchStockOut = (params) => call(`/out${qs(params)}`, { operation: 'load parts out' });
export const fetchMyParts = () => call('/my-parts', { operation: 'load your parts' });
export const fetchStockReport = (params) => call(`/report${qs(params)}`, { operation: 'load stock report' });
