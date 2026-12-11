// Stock Register (Back-Office Store Managers; Super Admin view + approvals;
// technicians see their own parts and store quantities). Every route below
// the manager endpoints is gated by middleware/stockAuth.js. Business logic
// lives in services/stockService.js.
import express from 'express';
import { requireSuperAdmin } from '../middleware/auth.js';
import { requireStockAccess, allowStock, readStockAccess } from '../middleware/stockAuth.js';
import * as stock from '../services/stockService.js';

const router = express.Router();

const handle = (fn, status = 200) => async (req, res) => {
  try {
    const data = await fn(req);
    res.status(status).json({ success: true, data: data ?? null });
  } catch (error) {
    if (!error.status) console.error('Stock module error:', error);
    res.status(error.status || 500).json({ success: false, error: error.message, details: error.details });
  }
};

// Whether this session may open the module, and how (never 403s).
router.get('/access', readStockAccess);

// Store Manager tag — assigned by the Super Admin from the Back-Office roster.
router.get('/managers', requireSuperAdmin, handle(() => stock.listStockManagerIds()));
router.put('/managers/:backOfficeId', requireSuperAdmin,
  handle((req) => stock.setStockManager(req.params.backOfficeId, req.body?.enabled === true, req.user.userId)));

router.use(requireStockAccess);
const mode = (req) => req.stockMode;
const me = (req) => req.user.userId;
const anyone = allowStock('manager', 'viewer', 'tech');
const office = allowStock('manager', 'viewer');
const write = allowStock('manager');
const approve = allowStock('viewer');

// Quantities in the store: everyone (technicians never get costs).
router.get('/items', anyone, handle((req) => stock.listItems(req.query, mode(req))));
router.get('/summary', anyone, handle((req) => stock.stockSummary(mode(req))));
router.get('/my-parts', allowStock('tech'), handle((req) => stock.myParts(me(req))));

// Catalog
router.get('/brands', office, handle(() => stock.listBrands()));
router.post('/brands', write, handle((req) => stock.createBrand(req.body || {}, me(req)), 201));
router.patch('/brands/:id', write, handle((req) => stock.renameBrand(req.params.id, req.body || {})));
router.delete('/brands/:id', write, handle((req) => stock.deleteBrand(req.params.id)));
router.put('/brands/:id/categories/:categoryId', write, handle((req) => stock.linkCategory(req.params.id, req.params.categoryId)));
router.delete('/brands/:id/categories/:categoryId', write, handle((req) => stock.unlinkCategory(req.params.id, req.params.categoryId)));
router.get('/categories', office, handle(() => stock.listCategories()));
router.post('/categories', write, handle((req) => stock.createCategory(req.body || {}, me(req)), 201));
router.patch('/categories/:id', write, handle((req) => stock.renameCategory(req.params.id, req.body || {})));
router.delete('/categories/:id', write, handle((req) => stock.deleteCategory(req.params.id)));
router.get('/items/:id', office, handle((req) => stock.getItemDetail(req.params.id, mode(req))));
router.post('/items', write, handle((req) => stock.createItem(req.body || {}, me(req)), 201));
// Excel import (dry_run: true previews it)
router.post('/items/import', write, handle((req) => stock.importStockItems(req.body || {}, me(req))));
router.patch('/items/:id', write, handle((req) => stock.updateItem(req.params.id, req.body || {}, me(req))));
// No stock history: deleted. With history: archived ({ archive: true } confirms).
router.delete('/items/:id', write, handle((req) => stock.deleteItem(req.params.id, req.body || {}, me(req))));
router.post('/items/:id/restore', write, handle((req) => stock.restoreItem(req.params.id, me(req))));

// Lookups for the forms
router.get('/vendors', office, handle(() => stock.listVendors()));
router.post('/vendors', write, handle((req) => stock.createVendor(req.body || {}, me(req)), 201));
router.get('/customers', write, handle(() => stock.listCustomers()));
router.post('/customers', write, handle((req) => stock.createCustomer(req.body || {}, me(req)), 201));
router.patch('/customers/:id', write, handle((req) => stock.updateCustomer(req.params.id, req.body || {})));
router.get('/tickets', write, handle((req) => stock.listTickets(req.query)));
router.get('/technicians', office, handle(() => stock.listTechnicians()));

// Documents (goods in, DC, issue, return, used, faulty, repaired, write-off, correction)
router.get('/documents', office, handle((req) => stock.listDocuments(req.query)));
router.get('/documents/:id', office, handle((req) => stock.getDocument(req.params.id, mode(req))));
router.post('/documents', write, handle((req) => stock.createDocument(req.body || {}, me(req)), 201));
router.post('/documents/:id/decision', approve, handle((req) => stock.decideDocument(req.params.id, req.body || {}, me(req))));
router.post('/documents/:id/withdraw', write, handle((req) => stock.withdrawDocument(req.params.id, me(req))));

// Parts out with technicians and demo units; period report
router.get('/out', office, handle((req) => stock.listOut(req.query, mode(req), me(req))));
router.get('/report', office, handle((req) => stock.periodReport(req.query, mode(req))));

export default router;
