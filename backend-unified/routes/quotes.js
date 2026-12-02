// Quotation module (Back-Office Quote Managers; Super Admin read-only).
// Every route is gated by middleware/quoteAuth.js — see that file for who
// gets in. Business logic lives in services/quoteService.js.
import express from 'express';
import { requireSuperAdmin } from '../middleware/auth.js';
import { requireQuoteAccess, requireQuoteManager, requireQuoteApprover, readQuoteAccess } from '../middleware/quoteAuth.js';
import * as quotes from '../services/quoteService.js';

const router = express.Router();

const handle = (fn, status = 200) => async (req, res) => {
  try {
    const data = await fn(req);
    res.status(status).json({ success: true, data: data ?? null });
  } catch (error) {
    if (!error.status) console.error('Quotation module error:', error);
    res.status(error.status || 500).json({ success: false, error: error.message, details: error.details });
  }
};

// Whether this session may open the module (never 403s).
router.get('/access', readQuoteAccess);

// Quote Manager tag — assigned by the Super Admin from the Back-Office roster.
router.get('/managers', requireSuperAdmin, handle(() => quotes.listQuoteManagerIds()));
router.put('/managers/:backOfficeId', requireSuperAdmin,
  handle((req) => quotes.setQuoteManager(req.params.backOfficeId, req.body?.enabled === true, req.user.userId)));

router.use(requireQuoteAccess);
const write = requireQuoteManager;
const me = (req) => req.user.userId;

// Catalog: brands (groups) > shared categories > items
router.get('/groups', handle(() => quotes.listGroups()));
router.post('/groups', write, handle((req) => quotes.createGroup(req.body || {}, me(req)), 201));
router.patch('/groups/:id', write, handle((req) => quotes.renameGroup(req.params.id, req.body || {})));
router.delete('/groups/:id', write, handle((req) => quotes.deleteGroup(req.params.id)));
router.post('/groups/:id/merge', write, handle((req) => quotes.mergeGroup(req.params.id, req.body || {})));
router.post('/groups/:id/to-category', write, handle((req) => quotes.groupToCategory(req.params.id, req.body || {}, me(req))));
router.put('/groups/:id/categories/:categoryId', write, handle((req) => quotes.linkCategory(req.params.id, req.params.categoryId)));
router.delete('/groups/:id/categories/:categoryId', write, handle((req) => quotes.unlinkCategory(req.params.id, req.params.categoryId)));

router.get('/categories', handle(() => quotes.listCategories()));
router.post('/categories', write, handle((req) => quotes.createCategory(req.body || {}, me(req)), 201));
router.patch('/categories/:id', write, handle((req) => quotes.renameCategory(req.params.id, req.body || {})));
router.delete('/categories/:id', write, handle((req) => quotes.deleteCategory(req.params.id)));

router.get('/items', handle((req) => quotes.listItems(req.query)));
router.get('/items/summary', handle(() => quotes.catalogSummary()));
router.post('/items', write, handle((req) => quotes.createItem(req.body || {}, me(req)), 201));
router.post('/items/import', write, handle((req) => quotes.importItems(req.body?.rows, me(req))));
router.post('/items/delete', write, handle((req) => quotes.deleteItems(req.body?.ids)));
router.post('/items/bulk-set', write, handle((req) => quotes.bulkSetItems(req.body || {}, me(req))));
router.post('/items/model-nos', write, handle((req) => quotes.setModelNos(req.body || {}, me(req))));
router.post('/items/hsn-codes', write, handle((req) => quotes.setHsnCodes(req.body || {}, me(req))));
router.patch('/items/:id', write, handle((req) => quotes.updateItem(req.params.id, req.body || {}, me(req))));

// Quote leads (separate from Sales leads)
router.get('/leads', handle((req) => quotes.listLeads(req.query)));
router.get('/account-managers', handle(() => quotes.listAccountManagers()));
router.post('/leads', write, handle((req) => quotes.createLead(req.body || {}, me(req)), 201));
router.patch('/leads/:id', write, handle((req) => quotes.updateLead(req.params.id, req.body || {})));
router.delete('/leads/:id', write, handle((req) => quotes.deleteLead(req.params.id)));

// Quotations — one per scope of a lead, shared by every Quote Manager. Writes
// are blocked while someone else holds the quotation's edit lease.
router.get('/', handle((req) => quotes.listQuotes(req.query)));
router.post('/', write, handle((req) => quotes.createQuote(req.body || {}, me(req)), 201));
router.get('/:id', handle((req) => quotes.getQuote(req.params.id)));
router.get('/:id/events', handle((req) => quotes.listEvents(req.params.id)));
router.patch('/:id/status', write, handle((req) => quotes.setQuoteStatus(req.params.id, req.body || {}, me(req))));

// Scopes: more quotations under the same lead (separate PO / approval / timing).
router.post('/:id/scopes', write, handle((req) => quotes.addScope(req.params.id, req.body || {}, me(req)), 201));
router.patch('/:id/scope', write, handle((req) => quotes.renameScope(req.params.id, req.body || {}, me(req))));
router.patch('/:id/lead', write, handle((req) => quotes.moveScope(req.params.id, req.body || {}, me(req))));

// Edit lease (acquire / renew / take over, release)
router.post('/:id/lock', write, handle((req) => quotes.acquireLock(req.params.id, req.body || {}, me(req))));
router.delete('/:id/lock', write, handle((req) => quotes.releaseLock(req.params.id, me(req))));

// Deletion: a Quote Manager requests, the Super Admin approves or rejects.
router.post('/:id/delete-request', write, handle((req) => quotes.requestDelete(req.params.id, req.body || {}, me(req))));
router.delete('/:id/delete-request', write, handle((req) => quotes.cancelDeleteRequest(req.params.id, me(req))));
router.post('/:id/delete-request/approve', requireQuoteApprover, handle((req) => quotes.approveDelete(req.params.id, me(req))));
router.post('/:id/delete-request/reject', requireQuoteApprover,
  handle((req) => quotes.rejectDelete(req.params.id, req.body || {}, me(req))));

// Versions
router.post('/:id/versions', write, handle((req) => quotes.createNextVersion(req.params.id, me(req)), 201));
router.get('/:id/versions/:versionId', handle((req) => quotes.getVersion(req.params.id, req.params.versionId)));
router.put('/:id/versions/:versionId', write,
  handle((req) => quotes.saveVersion(req.params.id, req.params.versionId, req.body || {}, me(req))));
// Export log only (the file is built in the browser); viewers export too.
router.post('/:id/versions/:versionId/exported', handle((req) =>
  quotes.recordExport(req.params.id, req.params.versionId, req.body || {}, { by: me(req), admin: req.quoteMode === 'viewer' })));

export default router;
