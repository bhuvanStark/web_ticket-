// Shared by ServiceRequestsPage and ServiceHistoryPage's date filters so
// both pages match dates identically — a local (not UTC) YYYY-MM-DD key,
// same value shape an <input type="date"> produces.
export const localDateKey = (d) => {
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

// "12 Nov 2026" in India time, e.g. when an employee was removed.
export const formatIndiaDay = (iso) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
