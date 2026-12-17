// The shared item list from Stock's side, and new-item requests
// (services/itemRequestService.js). Store Managers ask; Quote Managers and
// the Super Admin decide; everyone with Stock or Quotations access sees the
// pending list.
import express from 'express';
import { requireCatalogUser, readCatalogAccess } from '../middleware/itemRequestAuth.js';
import * as requests from '../services/itemRequestService.js';

const router = express.Router();

const handle = (fn, status = 200) => async (req, res) => {
  try {
    const data = await fn(req);
    res.status(status).json({ success: true, data: data ?? null });
  } catch (error) {
    if (!error.status) console.error('Item request error:', error);
    res.status(error.status || 500).json({ success: false, error: error.message, details: error.details });
  }
};

router.get('/access', readCatalogAccess);

router.use(requireCatalogUser);
const who = (req) => req.catalogUser;

// Brands + categories for the form, and item search (no prices).
router.get('/meta', handle(() => requests.catalogMeta()));
router.get('/catalog', handle((req) => requests.searchCatalog(req.query)));

router.get('/', handle((req) => requests.listRequests(req.query)));
router.get('/count', handle(async () => ({ pending: await requests.pendingCount() })));
router.post('/', handle((req) => requests.createRequest(req.body || {}, who(req)), 201));
router.post('/:id/approve', handle((req) => requests.approveRequest(req.params.id, req.body || {}, who(req))));
router.post('/:id/merge', handle((req) => requests.mergeRequest(req.params.id, req.body || {}, who(req))));
router.post('/:id/reject', handle((req) => requests.rejectRequest(req.params.id, req.body || {}, who(req))));

export default router;
