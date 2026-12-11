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

// Catalog
export const fetchStockBrands = () => call('/brands', { operation: 'load brands' });
export const createStockBrand = (name) => call('/brands', { method: 'POST', body: { name }, operation: 'create brand' });
export const renameStockBrand = (id, name) => call(`/brands/${id}`, { method: 'PATCH', body: { name }, operation: 'rename brand' });
export const deleteStockBrand = (id) => call(`/brands/${id}`, { method: 'DELETE', operation: 'delete brand' });
export const linkStockCategory = (brandId, categoryId) =>
  call(`/brands/${brandId}/categories/${categoryId}`, { method: 'PUT', operation: 'add category to brand' });
export const fetchStockCategories = () => call('/categories', { operation: 'load categories' });
export const createStockCategory = (name, brandId) =>
  call('/categories', { method: 'POST', body: { name, brand_id: brandId || undefined }, operation: 'create category' });

export const fetchStockItems = (params) => call(`/items${qs(params)}`, { operation: 'load stock' });
export const fetchStockSummary = () => call('/summary', { operation: 'load stock summary' });
export const fetchStockItem = (id) => call(`/items/${id}`, { operation: 'load item' });
export const createStockItem = (item) => call('/items', { method: 'POST', body: item, operation: 'create item' });
export const updateStockItem = (id, item) => call(`/items/${id}`, { method: 'PATCH', body: item, operation: 'update item' });
// No stock history: deleted. With history: archived, once options.archive confirms it.
export const deleteStockItem = (id, options) =>
  call(`/items/${id}`, { method: 'DELETE', body: options, operation: 'delete item' });
export const restoreStockItem = (id) => call(`/items/${id}/restore`, { method: 'POST', operation: 'restore item' });
// options: { dry_run, doc_date, vendor_id, vendor_invoice_no }
export const importStockItems = (rows, options) =>
  call('/items/import', { method: 'POST', body: { rows, ...options }, operation: 'import items' });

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
export const decideStockDocument = (id, decision, note) =>
  call(`/documents/${id}/decision`, { method: 'POST', body: { decision, note }, operation: 'record decision' });
export const withdrawStockDocument = (id) => call(`/documents/${id}/withdraw`, { method: 'POST', operation: 'withdraw request' });

export const fetchStockOut = (params) => call(`/out${qs(params)}`, { operation: 'load parts out' });
export const fetchMyParts = () => call('/my-parts', { operation: 'load your parts' });
export const fetchStockReport = (params) => call(`/report${qs(params)}`, { operation: 'load stock report' });
