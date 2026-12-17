// Access to the shared item list's requests (/api/item-requests). Checked
// live against the DB on every request, like quoteAuth.js / stockAuth.js:
//   * a Back-Office employee with the Store Manager and/or Quote Manager tag
//   * the Super Admin
// req.catalogUser = { kind, id, name, store, quote, superAdmin }.
// Store Managers ask for items; Quote Managers and the Super Admin decide.
import { query } from '../config/database.js';
import { verifyTokenFn, checkStaffSession, verifyLiveSession } from './auth.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

export async function resolveCatalogUser(decoded) {
  if (decoded?.role === 'back_office') {
    const revoked = await checkStaffSession(decoded);
    if (revoked) throw fail(401, revoked);
    const { rows } = await query(
      `SELECT bo.full_name,
              EXISTS (SELECT 1 FROM stock_managers WHERE back_office_id = bo.id) AS store,
              EXISTS (SELECT 1 FROM quote_managers WHERE back_office_id = bo.id) AS quote
         FROM back_office bo WHERE bo.id = $1`,
      [decoded.userId]
    );
    const r = rows[0];
    if (!r || (!r.store && !r.quote)) return null;
    return { kind: 'back_office', id: decoded.userId, name: r.full_name || 'Back-Office', store: r.store, quote: r.quote, superAdmin: false };
  }
  if (decoded?.role === 'admin') {
    const user = await verifyLiveSession(decoded);
    if (!user.isSuperAdmin) return null;
    const { rows } = await query('SELECT full_name FROM admins WHERE id = $1', [decoded.userId]);
    return { kind: 'admin', id: decoded.userId, name: rows[0]?.full_name || 'Super Admin', store: false, quote: false, superAdmin: true };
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

export const requireCatalogUser = async (req, res, next) => {
  try {
    const decoded = decode(req);
    const who = await resolveCatalogUser(decoded);
    if (!who) throw fail(403, 'You do not have access to the item list');
    req.user = decoded;
    req.catalogUser = who;
    next();
  } catch (error) {
    sendError(res, error);
  }
};

// GET /access never 403s: what this session may do with requests.
export const readCatalogAccess = async (req, res) => {
  try {
    const who = await resolveCatalogUser(decode(req));
    res.json({
      success: true,
      data: {
        canAccess: Boolean(who),
        // Adds straight to the list (Store Manager who is also a Quote Manager)
        // or asks for approval (any other Store Manager).
        canRequest: Boolean(who?.store),
        direct: Boolean(who?.store && who?.quote),
        canDecide: Boolean(who?.quote || who?.superAdmin),
        userId: who?.id || null
      }
    });
  } catch (error) {
    sendError(res, error);
  }
};
