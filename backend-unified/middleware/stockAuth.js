// Stock Register access. Every session is checked live against the DB on
// each request (never trusted from the JWT). Same shape as quoteAuth.js:
//   * a Back-Office employee holding the Store Manager tag → 'manager' (read/write)
//   * the Super Admin                                      → 'viewer'  (read + approvals)
//   * an active technician                                 → 'tech'    (own parts + store quantities, no costs)
// Every other admin, Sales and Customer token is refused.
import { query } from '../config/database.js';
import { verifyTokenFn, checkStaffSession, verifyLiveSession } from './auth.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

// Returns 'manager' | 'viewer' | 'tech' | null. Throws { status } for a bad session.
export async function resolveStockAccess(decoded) {
  if (decoded?.role === 'back_office') {
    const revoked = await checkStaffSession(decoded);
    if (revoked) throw fail(401, revoked);
    const { rowCount } = await query('SELECT 1 FROM stock_managers WHERE back_office_id = $1', [decoded.userId]);
    return rowCount ? 'manager' : null;
  }
  if (decoded?.role === 'admin') {
    const user = await verifyLiveSession(decoded);
    return user.isSuperAdmin ? 'viewer' : null;
  }
  if (decoded?.role === 'technician') {
    const revoked = await checkStaffSession(decoded);
    if (revoked) throw fail(401, revoked);
    return 'tech';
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

export const requireStockAccess = async (req, res, next) => {
  try {
    const decoded = decode(req);
    const mode = await resolveStockAccess(decoded);
    if (!mode) throw fail(403, 'You do not have access to Stock');
    req.user = decoded;
    req.stockMode = mode;
    next();
  } catch (error) {
    sendError(res, error);
  }
};

// After requireStockAccess. Only modes listed may pass.
export const allowStock = (...modes) => (req, res, next) => {
  if (modes.includes(req.stockMode)) return next();
  res.status(403).json({ success: false, error: 'Forbidden', message: 'This action is not available on your account' });
};

// GET /access never 403s — it tells the UI whether to show the module.
export const readStockAccess = async (req, res) => {
  try {
    const mode = await resolveStockAccess(decode(req));
    res.json({ success: true, data: { canAccess: Boolean(mode), mode } });
  } catch (error) {
    sendError(res, error);
  }
};
