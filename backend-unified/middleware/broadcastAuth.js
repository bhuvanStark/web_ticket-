// Broadcasts page access (routes/adminBroadcasts.js). Two kinds of session
// get in, both checked live against the DB on every request (never trusted
// from the JWT), so a revoked grant or a deactivated account is locked out
// on the very next call:
//   * the Super Admin                                → 'owner'  (also manages who has access)
//   * an admin or employee in broadcast_senders      → 'sender' (the full page, minus Access)
// Every other session, and a Super Admin "viewing as" someone (their token
// is still their own), resolves the same way it always did.
import { verifyTokenFn, checkStaffSession, verifyLiveSession } from './auth.js';
import { hasSenderGrant } from '../services/broadcastService.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const EMPLOYEE_ROLES = ['technician', 'sales', 'back_office'];

// Returns 'owner' | 'sender' | null. Throws { status } for a bad session.
export async function resolveBroadcastAccess(decoded) {
  if (decoded?.role === 'admin') {
    const user = await verifyLiveSession(decoded);
    if (user.isSuperAdmin) return 'owner';
    return (await hasSenderGrant('admin', decoded.userId)) ? 'sender' : null;
  }
  if (EMPLOYEE_ROLES.includes(decoded?.role)) {
    const revoked = await checkStaffSession(decoded);
    if (revoked) throw fail(401, revoked);
    return (await hasSenderGrant(decoded.role, decoded.userId)) ? 'sender' : null;
  }
  return null;
}

function decode(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) throw fail(401, 'Missing authorization header');
  return verifyTokenFn(header.substring(7));
}

const sendError = (res, error) => {
  const status = error.status || 401;
  res.status(status).json({ success: false, error: status === 403 ? 'Forbidden' : 'Unauthorized', message: error.message });
};

export const requireBroadcastAccess = async (req, res, next) => {
  try {
    const decoded = decode(req);
    const mode = await resolveBroadcastAccess(decoded);
    if (!mode) throw fail(403, 'You do not have access to Broadcasts');
    req.user = decoded;
    req.broadcastMode = mode;
    next();
  } catch (error) {
    sendError(res, error);
  }
};

// GET /access never 403s — it tells the UI whether to show the page.
export const readBroadcastAccess = async (req, res) => {
  try {
    const mode = await resolveBroadcastAccess(decode(req));
    res.json({ success: true, data: { canAccess: Boolean(mode), mode } });
  } catch (error) {
    sendError(res, error);
  }
};
