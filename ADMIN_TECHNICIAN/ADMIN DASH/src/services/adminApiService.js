import unifiedClient from '../api/unifiedClient';

export const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL || 'http://localhost:5000/api';

export const authHeaders = (json = false) => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}),
  ...(localStorage.getItem('admin_access_token')
    ? { Authorization: `Bearer ${localStorage.getItem('admin_access_token')}` }
    : {})
});

// Every call in this module is authenticated. On a 401 (expired access token)
// refresh once through the shared client and retry the request a single time —
// same contract as unifiedClient.fetch, and it cannot loop.
// Exported so other API service modules (e.g. projectApiService.js) can reuse
// the exact same 401-retry logic instead of duplicating it.
export async function authFetch(url, options = {}) {
  let res = await fetch(url, options);
  if (res.status === 401) {
    try {
      const freshToken = await unifiedClient.refreshAccessToken();
      res = await fetch(url, {
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${freshToken}` }
      });
    } catch {
      // Refresh failed; unifiedClient has already cleared the tokens. Return the
      // original 401 so the caller surfaces the error and the app falls back to
      // the login screen on its next session check.
    }
  }
  return res;
}

export async function readApiData(response, operation) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success === false) {
    throw new Error(payload?.message || payload?.error || `Failed to ${operation}`);
  }
  // `payload?.data ?? payload ?? []` looked equivalent but wasn't: `??` only
  // falls through on null/undefined, so an endpoint that legitimately
  // returns `data: null` (e.g. "no attendance yet today") had that null
  // treated as absent and got the *whole* wrapper object back instead.
  // Checking for the key directly preserves an explicit null.
  if (payload && typeof payload === 'object' && 'data' in payload) return payload.data;
  return payload ?? [];
}

// The admin/technician portal shows six workflow labels:
//   Unassigned -> Assigned -> Active -> (Pending) -> Completed / Reassigned
// Every DB value (current + legacy) is folded onto one of them for display.
const STATUS_MAP = {
  // canonical
  'unassigned': 'Unassigned',
  'assigned': 'Assigned',
  'active': 'Active',
  'pending': 'Pending',
  'completed': 'Completed',
  'reassigned': 'Reassigned',
  // legacy -> canonical
  'request_received': 'Unassigned',
  'under_review': 'Unassigned',
  'technician_on_the_way': 'Active',
  'service_in_progress': 'Active',
  'service_completed': 'Active',
  'pending_next_visit': 'Pending',
  'pending_customer_signoff': 'Active',
  'resolved': 'Completed',
  'closed': 'Completed',
  'cancelled': 'Cancelled'
};

const STATUS_TO_DB = {
  // canonical labels the UI writes
  'Unassigned': 'unassigned',
  'Assigned': 'assigned',
  'Active': 'active',
  'Pending': 'pending',
  'Completed': 'completed',
  'Reassigned': 'reassigned',
  // legacy labels still map to a sane DB value for any older caller
  'Under Review': 'unassigned',
  'Technician On The Way': 'active',
  'Service In Progress': 'active',
  'Service Completed - Pending Customer Sign-Off': 'completed',
  'Awaiting Customer Signature': 'completed',
  'Pending Next Visit': 'pending',
  'Resolved': 'completed',
  'Closed': 'completed',
  'Cancelled': 'cancelled'
};

export function transformDbTicketToAdmin(row) {
  if (!row) return null;

  const dateObj = row.created_at ? new Date(row.created_at) : new Date();
  const timeStr = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dateStr = dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  const formattedTimeline = (row.service_updates || []).map(u => ({
    time: new Date(u.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    title: u.notes,
    subtitle: `Updated by ${u.author_name || 'System'}`
  }));
  if (formattedTimeline.length === 0) formattedTimeline.push(
    {
      time: timeStr,
      title: 'Customer submitted request.',
      subtitle: `Created via TaskTel for ${row.customer_org || row.customers?.name || 'Customer'}`
    }
  );

  // The real ticket number (TT-YYMMDD-NNN, generated server-side). Rows
  // without one fall back to a short reference from the uuid.
  const shortReference = row.id ? row.id.slice(0, 8).toUpperCase() : 'UNKNOWN';

  return {
    id: row.ticket_number || `#${shortReference}`,
    dbId: row.id,
    ticketNumber: row.ticket_number || shortReference,
    title: row.issue_title || 'Untitled service request',
    // Admin free-text tickets carry customer_org / facility_location / room_name
    // directly on the row; older tickets resolve via the customer/location/room
    // relations. Prefer the free text, fall back to the relation.
    customer: row.customer_org || row.customers?.name || row.customers?.company_name || 'Unknown customer',
    customerId: row.customer_id || null,
    location: row.facility_location || row.locations?.name || 'Unknown location',
    locationId: row.location_id || null,
    // EPABX tickets have no room.
    room: row.room_name || row.rooms?.name || (row.support_category === 'epabx' ? '—' : 'Unknown room'),
    roomId: row.room_id || null,
    area: row.area || '',
    // Free-text Name - Phone - Email typed by the admin when raising the ticket.
    contact: row.contact || '',
    equipment: row.equipment?.name || null,
    equipmentId: row.equipment_id,
    issueType: row.issue_category || 'Uncategorized',
    // 'av' | 'epabx' — the support line the ticket was raised under.
    supportCategory: row.support_category || 'av',
    serviceType: row.support_category === 'epabx' ? 'EPABX' : 'AV',
    // On-site vs Remote, from service_type ('onsite_service' | 'remote_support').
    serviceMode: row.service_type === 'remote_support' ? 'Remote' : 'On-site',
    priority: row.priority ? row.priority.charAt(0).toUpperCase() + row.priority.slice(1) : 'High',
    preferredDate: row.preferred_date || null,
    preferredSlot: row.preferred_time || null,
    // Time to show against the ticket: the requested slot if given, else the
    // time the request came in. Never a hard-coded default here.
    requestTime: row.preferred_time || timeStr,
    status: STATUS_MAP[row.status] || (row.status ? row.status.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) : (row.technician?.full_name ? 'Assigned' : 'Unassigned')),
    assignedToId: row.technician?.id || null,
    assignedTo: row.technician?.full_name || null,
    assignedToRole: row.technician?.role_title || null,
    assignedToAvatar: row.technician?.avatar_url || null,
    createdDate: `${dateStr}, ${timeStr}`,
    createdAt: row.created_at || null,
    completedAt: row.actual_completion_date || null,
    preferredTime: row.estimated_completion_date || null,
    customerDescription: row.issue_description || '',
    attachments: [],
    rating: row.rating ?? null,
    timeline: formattedTimeline,
    serviceReport: (() => {
      const r = Array.isArray(row.service_reports) ? row.service_reports[0] : (row.service_reports || null);
      if (!r) return null;
      return {
        system: r.system || '',
        natureOfComplaint: r.nature_of_complaint || '',
        workDone: r.work_done || '',
        partsMaterial: r.parts_material || '',
        techSigned: !!r.tech_signed,
        techSignerName: r.tech_signer_name || '',
        techSignedAt: r.tech_signed_at || null,
        customerSigned: !!r.customer_signed,
        customerSignerName: r.customer_signer_name || '',
        customerSignerDetails: r.customer_signer_details || '',
        customerSignedAt: r.customer_signed_at || null
      };
    })(),
    // Additional (non-primary) technicians on this ticket. The primary owner
    // stays assignedTo/assignedToId above; these get a limited technician-side
    // view (see TechJobsPage/TechDashboard/TechJobDetailsModal).
    secondaryTechnicians: (row.secondary_assignments || []).map(a => ({
      id: a.technician?.id || a.technician_id,
      name: a.technician?.full_name || 'Technician',
      role: a.technician?.role_title || null,
      mode: a.service_mode === 'remote_support' ? 'Remote' : 'On-site'
    }))
  };
}

// 1. Fetch Service Requests
export async function fetchAdminServiceRequests() {
  try {
    const res = await authFetch(`${API_BASE_URL}/service-requests`, { headers: authHeaders() });
    if (!res.ok) throw new Error('Failed to fetch requests');
    const data = await readApiData(res, 'fetch service requests');
    return (data || []).map(transformDbTicketToAdmin);
  } catch (error) {
    console.warn('fetchAdminServiceRequests error:', error.message);
    return [];
  }
}

// 2. Fetch Customers
export async function fetchAdminCustomers() {
  try {
    const res = await authFetch(`${API_BASE_URL}/customers`, { headers: authHeaders() });
    const data = await readApiData(res, 'fetch customers');
    return data || [];
  } catch (error) {
    console.warn('fetchAdminCustomers error:', error.message);
    return [];
  }
}

// 3. Fetch Locations
export async function fetchAdminLocations() {
  try {
    const res = await authFetch(`${API_BASE_URL}/locations`, { headers: authHeaders() });
    const data = await readApiData(res, 'fetch locations');
    return data || [];
  } catch (error) {
    console.warn('fetchAdminLocations error:', error.message);
    return [];
  }
}

// 4. Fetch Rooms
export async function fetchAdminRooms() {
  try {
    const res = await authFetch(`${API_BASE_URL}/rooms`, { headers: authHeaders() });
    const data = await readApiData(res, 'fetch rooms');
    return data || [];
  } catch (error) {
    console.warn('fetchAdminRooms error:', error.message);
    return [];
  }
}

// 5. Fetch Technicians
export async function fetchAdminTechnicians() {
  try {
    const res = await authFetch(`${API_BASE_URL}/technicians`, { headers: authHeaders() });
    const data = await readApiData(res, 'fetch technicians');
    return data || [];
  } catch (error) {
    console.warn('fetchAdminTechnicians error:', error.message);
    return [];
  }
}

// 6. Assign Technician
export async function assignTechnicianInApi(ticketDbId, techDbId, mode = 'onsite') {
  try {
    const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/assign`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ technician_id: techDbId, mode })
    });
    if (!res.ok) throw new Error('Failed to assign technician');
    return await res.json();
  } catch (error) {
    console.error('assignTechnician error:', error.message);
    throw error;
  }
}

// 6b. Add an ADDITIONAL technician to a ticket that already has a primary.
export async function addTechnicianInApi(ticketDbId, techDbId, mode = 'onsite') {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/add-technician`, {
    method: 'POST',
    headers: authHeaders(true),
    body: JSON.stringify({ technician_id: techDbId, mode })
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to add technician');
  }
  return payload;
}

// 6c. Remove an ADDITIONAL technician from a ticket (never the primary).
export async function removeTechnicianFromApi(ticketDbId, techDbId) {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/technicians/${techDbId}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to remove technician');
  }
  return payload;
}

// 7. Update Ticket Status
export async function updateTicketStatusInApi(ticketDbId, newStatusStr, customSubtitle = '') {
  try {
    const dbStatus = STATUS_TO_DB[newStatusStr] || 'assigned';
    const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/status`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify({ status: dbStatus, customSubtitle })
    });
    if (!res.ok) throw new Error('Failed to update status');
    return await res.json();
  } catch (error) {
    console.error('updateTicketStatus error:', error.message);
    throw error;
  }
}

// Technician submits the field service report. Creates the report row (tech
// signed) and moves the ticket to awaiting-customer-signature.
export async function submitServiceReportInApi(ticketDbId, report) {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/report`, {
    method: 'POST',
    headers: authHeaders(true),
    body: JSON.stringify({
      system: report.system || null,
      nature_of_complaint: report.natureOfComplaint || null,
      work_done: report.workDone || '',
      parts_material: report.partsMaterial || null,
      tech_signer_name: report.techSignerName || null,
      // Customer sign-off captured on the technician's device.
      customer_signer_details: report.customerSignerDetails || null,
      customer_signer_name: report.customerSignerName || report.customerSignerDetails || null,
      customer_present: report.customerPresent !== false,
      // Drawn signatures as { path, width, height } vector paths, or null.
      tech_signature: report.techSignature || null,
      customer_signature: report.customerPresent !== false ? (report.customerSignature || null) : null,
      // 'completed' (default) or 'pending' — the report itself is saved
      // identically either way; only the ticket status differs.
      outcome: report.outcome === 'pending' ? 'pending' : 'completed'
    })
  });
  if (!res.ok) throw new Error('Failed to submit service report');
  return readApiData(res, 'submit service report');
}

// Drawn signatures for a ticket's report:
// [{ party, path_data, width, height, signer_name, signed_at }].
export async function fetchReportSignaturesInApi(ticketDbId) {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/report/signatures`, {
    headers: authHeaders()
  });
  return readApiData(res, 'load report signatures');
}

// Admin moves a Pending ticket to Reassigned. Only this ticket changes; no new
// ticket is created and no DB link is made.
export async function reassignPendingInApi(ticketDbId) {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}/status`, {
    method: 'PATCH',
    headers: authHeaders(true),
    body: JSON.stringify({ status: 'reassigned', notes: 'Pending job reassigned by admin.' })
  });
  if (!res.ok) throw new Error('Failed to reassign ticket');
  return readApiData(res, 'reassign ticket');
}

// 8. Create Service Request
export async function createServiceRequestInApiAdmin(newTicketData) {
  try {
    // Admin "Raise Ticket" stores Customer Organisation / Facility Location as
    // plain text on the ticket (never a customer/location profile lookup), and
    // the AV room is one of four fixed labels. Send customer_org /
    // facility_location / room_name — not the *_id columns.
    const isEpabx = newTicketData.serviceType === 'EPABX';

    const payload = {
      customer_org: (newTicketData.customerOrg || '').trim() || null,
      facility_location: (newTicketData.facilityLocation || '').trim() || null,
      issue_category: newTicketData.issueType,
      issue_title: newTicketData.title || newTicketData.issueType || 'Service request',
      // The customer ticket has no separate notes field — mirror that here.
      issue_description: newTicketData.title || newTicketData.issueType || '',
      // service_type is the support mode ('onsite_service'/'remote_support'),
      // not the AV/EPABX product line — existing rows store 'onsite_service'.
      service_type: newTicketData.supportMode === 'Remote Support' ? 'remote_support' : 'onsite_service',
      // The AV/EPABX support line, a separate axis from service_type.
      support_category: isEpabx ? 'epabx' : 'av'
    };

    // Room is AV-only; EPABX tickets are stored with no room.
    if (!isEpabx && newTicketData.roomName) {
      payload.room_name = newTicketData.roomName;
    }
    if (newTicketData.contact) payload.contact = newTicketData.contact;
    if (newTicketData.preferredDate) payload.preferred_date = newTicketData.preferredDate;
    if (newTicketData.preferredTime) payload.preferred_time = newTicketData.preferredTime;
    if (newTicketData.area) payload.area = newTicketData.area;

    const res = await authFetch(`${API_BASE_URL}/service-requests`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Failed to create ticket');
    
    // The backend just returns the raw object. We would ideally re-fetch or format it, but to match Supabase's optimistic return:
    const rawData = await readApiData(res, 'create service request');
    return transformDbTicketToAdmin(rawData);
  } catch (error) {
    console.error('createServiceRequest error:', error.message);
    throw error;
  }
}

// 9. Update Service Request details (admin Edit). Same field mapping as create;
// optional fields are always sent so clearing one in the form clears it.
// Status, assignment and ticket number are not part of this payload.
export async function updateServiceRequestInApiAdmin(ticketDbId, ticketData) {
  try {
    const isEpabx = ticketData.serviceType === 'EPABX';

    const payload = {
      customer_org: (ticketData.customerOrg || '').trim() || null,
      facility_location: (ticketData.facilityLocation || '').trim() || null,
      issue_category: ticketData.issueType,
      issue_title: ticketData.title || ticketData.issueType || 'Service request',
      support_category: isEpabx ? 'epabx' : 'av',
      room_name: isEpabx ? null : (ticketData.roomName || null),
      contact: ticketData.contact || null,
      area: ticketData.area || null,
      preferred_date: ticketData.preferredDate || null,
      preferred_time: ticketData.preferredTime || null
    };

    const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify(payload)
    });
    const rawData = await readApiData(res, 'update ticket');
    return transformDbTicketToAdmin(rawData);
  } catch (error) {
    console.error('updateServiceRequest error:', error.message);
    throw error;
  }
}

// 10. Delete Service Request
export async function deleteServiceRequestFromApi(ticketDbId) {
  const res = await authFetch(`${API_BASE_URL}/service-requests/${ticketDbId}`, {
    method: 'DELETE',
    headers: authHeaders()
  });
  let body = null;
  try { body = await res.json(); } catch { /* no JSON body */ }
  if (!res.ok) {
    throw new Error(body?.error || `Failed to delete ticket (HTTP ${res.status})`);
  }
  return body;
}

// 9. Create Technician
export async function createTechnicianInApi(techData) {
  try {
    const payload = {
      full_name: techData.full_name || techData.name,
      email: techData.email,
      phone: techData.phone || null,
      role_title: techData.role_title || techData.role || null,
      location: techData.location || null,
      specialization: techData.specialization || null
    };

    const res = await authFetch(`${API_BASE_URL}/technicians`, {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const error = new Error(body?.error || body?.message || 'Failed to create technician');
      // The email belongs to a removed technician: the form offers Rehire.
      if (body?.code === 'REMOVED_EMPLOYEE') error.removed = body.data;
      throw error;
    }

    return res.json();
  } catch (error) {
    console.error('createTechnician error:', error.message);
    throw error;
  }
}

// 9b. Update Technician — same field set as create, reused by the Edit flow
// (NewTechnicianModal in "edit" mode) opened from the technician profile popup.
export async function updateTechnicianInApi(technicianId, techData) {
  try {
    const payload = {
      full_name: techData.full_name || techData.name,
      email: techData.email,
      phone: techData.phone || null,
      role_title: techData.role_title || techData.role || null,
      location: techData.location || null,
      specialization: techData.specialization || null
    };

    const res = await authFetch(`${API_BASE_URL}/technicians/${technicianId}`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      let message = 'Failed to update technician';
      try {
        const body = await res.json();
        message = body.error || body.message || message;
      } catch {
        // response was not JSON; keep the default message
      }
      throw new Error(message);
    }

    return res.json();
  } catch (error) {
    console.error('updateTechnician error:', error.message);
    throw error;
  }
}
// 10. Realtime Subscription (Placeholder until Socket.io is fully implemented)
export function subscribeToAdminServiceRequests(onRealtimeChange) {
  console.log('Realtime is temporarily disabled. Use manual refresh or implement Socket.io.');
  // Return a dummy unsubscribe object so it doesn't break React cleanup hooks
  return { unsubscribe: () => {} };
}
export async function createAdminCustomer(payload) {
  const res = await authFetch(`${API_BASE_URL}/customers`, {
    method: 'POST',
    headers: authHeaders(true),
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error('Failed to create customer');
  return await res.json();
}
// The signed-in admin's own module access: { isSuperAdmin, permissions }.
export async function fetchMyAdminPermissionsInApi() {
  const res = await authFetch(`${API_BASE_URL}/admin/me/permissions`, { headers: authHeaders() });
  return readApiData(res, 'fetch your permissions');
}

// Admin Roles page — "Add Admin" / "Admin Roster".
export async function fetchAdminAdmins() {
  try {
    const res = await authFetch(`${API_BASE_URL}/admin/admins`, { headers: authHeaders() });
    const data = await readApiData(res, 'fetch admins');
    return data || [];
  } catch (error) {
    console.warn('fetchAdminAdmins error:', error.message);
    return [];
  }
}

export async function createAdminInApi({ full_name, email, department }) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins`, {
    method: 'POST',
    headers: authHeaders(true),
    body: JSON.stringify({ full_name, email, department: department || null })
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to create admin');
  }
  return payload?.data;
}

// Admin RBAC V1 (TaskPro_Sales_RBAC_plan.md) — admin management. Every call
// below is Super-Admin-only on the backend (requireSuperAdmin); a normal
// admin calling any of these gets a 403 the same as hitting them directly.
export async function updateAdminInApi(id, { full_name, email, department }) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}`, {
    method: 'PUT',
    headers: authHeaders(true),
    body: JSON.stringify({ full_name, email, department: department || null })
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to update admin');
  }
  return payload?.data;
}

export async function setAdminActiveInApi(id, isActive) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}/${isActive ? 'activate' : 'deactivate'}`, {
    method: 'PATCH',
    headers: authHeaders()
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to update admin status');
  }
  return payload?.data;
}

export async function deleteAdminInApi(id) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}`, { method: 'DELETE', headers: authHeaders() });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to delete admin');
  }
  return payload;
}

export async function setAdminSuperAdminInApi(id, isSuperAdmin) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}/super-admin`, {
    method: 'PATCH',
    headers: authHeaders(true),
    body: JSON.stringify({ is_super_admin: isSuperAdmin })
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to change Super Admin status');
  }
  return payload?.data;
}

export async function fetchAdminPermissionsInApi(id) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}/permissions`, { headers: authHeaders() });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to fetch permissions');
  }
  return payload?.data || {};
}

export async function updateAdminPermissionsInApi(id, permissions) {
  const res = await authFetch(`${API_BASE_URL}/admin/admins/${id}/permissions`, {
    method: 'PUT',
    headers: authHeaders(true),
    body: JSON.stringify({ permissions })
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    throw new Error(payload?.error || payload?.message || 'Failed to update permissions');
  }
  return payload?.data || {};
}

export async function updateAdminCustomer(id, payload) {
  const res = await authFetch(`${API_BASE_URL}/customers/${id}`, {
    method: 'PATCH',
    headers: authHeaders(true),
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error('Failed to update customer');
  return await res.json();
}
export async function deleteAdminCustomer(id) {
  const res = await authFetch(`${API_BASE_URL}/customers/${id}`, { method: 'DELETE', headers: authHeaders() });
  if (!res.ok) throw new Error('Failed to delete customer');
  return await res.json();
}

