// The item list shared by Quotations and Stock, from Stock's side, and
// new-item requests (/api/item-requests). Same call contract as the other
// per-module services.
import { authFetch, readApiData, authHeaders, API_BASE_URL } from './adminApiService';

const BASE = `${API_BASE_URL}/item-requests`;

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

// { canAccess, canRequest, direct, canDecide, userId }
export const fetchItemRequestAccess = () => call('/access', { operation: 'check item list access' });
// { groups: [{ id, name, categories }], categories }
export const fetchCatalogMeta = () => call('/meta', { operation: 'load brands and categories' });
// Items with brand, category and model no, plus the store's row if any. No prices.
export const searchCatalog = (search, limit) => call(`/catalog${qs({ search, limit })}`, { operation: 'search items' });

export const fetchItemRequests = (status = 'pending') => call(`/${qs({ status })}`, { operation: 'load new item requests' });
export const fetchItemRequestCount = () => call('/count', { operation: 'count new item requests' });
// Returns { direct, request?, stock_item_id }.
export const createItemRequest = (item) => call('/', { method: 'POST', body: item, operation: 'add item' });
export const approveItemRequest = (id, item) => call(`/${id}/approve`, { method: 'POST', body: item, operation: 'approve item' });
export const mergeItemRequest = (id, quoteItemId, note) =>
  call(`/${id}/merge`, { method: 'POST', body: { quote_item_id: quoteItemId, note }, operation: 'use existing item' });
export const rejectItemRequest = (id, note) => call(`/${id}/reject`, { method: 'POST', body: { note }, operation: 'reject item' });
