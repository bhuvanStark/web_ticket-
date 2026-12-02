// Broadcasts, sender side: send, track read receipts, end, delete, and take
// people out of a live broadcast. The Super Admin, plus the admins and
// employees they allowed (middleware/broadcastAuth.js). Who is allowed is
// managed by the Super Admin only (/senders).
import express from 'express';
import { requireSuperAdmin } from '../middleware/auth.js';
import { requireBroadcastAccess, readBroadcastAccess } from '../middleware/broadcastAuth.js';
import { validateUUID, validateUUIDParam, validateEmployeeType } from '../middleware/validation.js';
import * as broadcastService from '../services/broadcastService.js';
import { sendBroadcastError } from './broadcasts.js';

const router = express.Router();

// GET /api/admin/broadcasts/access — whether this session may open the page (never 403s).
router.get('/access', readBroadcastAccess);

// ---- Access panel: Super Admin only, matched before the sender guard ----

// GET /api/admin/broadcasts/senders — who has been given the page.
router.get('/senders', requireSuperAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.listSenders() });
  } catch (error) {
    sendBroadcastError(res, error, 'listing broadcast senders');
  }
});

// GET /api/admin/broadcasts/senders/candidates — the "Add person" picker.
router.get('/senders/candidates', requireSuperAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.listSenderCandidates() });
  } catch (error) {
    sendBroadcastError(res, error, 'listing broadcast sender candidates');
  }
});

// POST /api/admin/broadcasts/senders { employee_type, employee_id }
router.post('/senders', requireSuperAdmin, async (req, res) => {
  try {
    res.status(201).json({ success: true, data: await broadcastService.addSender(req.body, req.user.userId) });
  } catch (error) {
    sendBroadcastError(res, error, 'adding broadcast sender');
  }
});

// DELETE /api/admin/broadcasts/senders/:employeeType/:employeeId
router.delete('/senders/:employeeType/:employeeId', requireSuperAdmin, validateUUIDParam('employeeId'), async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.removeSender(req.params.employeeType, req.params.employeeId) });
  } catch (error) {
    sendBroadcastError(res, error, 'removing broadcast sender');
  }
});

// ---- Everything else: the Super Admin or an allowed sender ----
router.use(requireBroadcastAccess);
const actor = (req) => ({ role: req.user.role, userId: req.user.userId });

// GET /api/admin/broadcasts — all broadcasts with receipt counts.
router.get('/', async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.listBroadcasts() });
  } catch (error) {
    sendBroadcastError(res, error, 'listing broadcasts');
  }
});

// GET /api/admin/broadcasts/employees — the audience picker list.
router.get('/employees', async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.listEmployeesForPicker() });
  } catch (error) {
    sendBroadcastError(res, error, 'listing broadcast employees');
  }
});

// POST /api/admin/broadcasts
router.post('/', async (req, res) => {
  try {
    const data = await broadcastService.createBroadcast(req.body, actor(req));
    res.status(201).json({ success: true, data, message: 'Broadcast sent' });
  } catch (error) {
    sendBroadcastError(res, error, 'creating broadcast');
  }
});

// GET /api/admin/broadcasts/:id/recipients
router.get('/:id/recipients', validateUUID, async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.listRecipients(req.params.id) });
  } catch (error) {
    sendBroadcastError(res, error, 'listing broadcast recipients');
  }
});

// POST /api/admin/broadcasts/:id/end — end a live broadcast now.
router.post('/:id/end', validateUUID, async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.endBroadcast(req.params.id, actor(req)) });
  } catch (error) {
    sendBroadcastError(res, error, 'ending broadcast');
  }
});

// DELETE /api/admin/broadcasts/:id/recipients/:employeeType/:employeeId
router.delete(
  '/:id/recipients/:employeeType/:employeeId',
  validateUUID, validateEmployeeType, validateUUIDParam('employeeId'),
  async (req, res) => {
    try {
      const { id, employeeType, employeeId } = req.params;
      res.json({ success: true, data: await broadcastService.removeRecipient(id, employeeType, employeeId, actor(req)) });
    } catch (error) {
      sendBroadcastError(res, error, 'removing broadcast recipient');
    }
  }
);

// DELETE /api/admin/broadcasts/:id — delete permanently.
router.delete('/:id', validateUUID, async (req, res) => {
  try {
    res.json({ success: true, data: await broadcastService.deleteBroadcast(req.params.id) });
  } catch (error) {
    sendBroadcastError(res, error, 'deleting broadcast');
  }
});

export default router;
