import express from 'express';
import { supabase } from '../config/supabaseClient.js';
import { requireAuth, requireAdmin, requirePermission, hashPassword } from '../middleware/auth.js';
import { validateUUID } from '../middleware/validation.js';
import { mountStaffRemovalRoutes } from './staffRemoval.js';
import { DEFAULT_TECHNICIAN_PASSWORD, findStaffByEmail, removedEmployeeConflict } from '../services/staffRemovalService.js';

const router = express.Router();

router.use(requireAuth);

// Reads stay open to any signed-in user (dispatch pickers need the list);
// creating, editing, removing and deleting technicians is Admin-only, same
// gate as /api/admin/technicians.
const adminOnly = [requireAdmin, requirePermission('technicians')];

// Public directory fields used by the dispatch UI. Password hashes and other
// authentication data are deliberately never selected.
router.get('/', async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from('technicians')
      .select('id, email, full_name, phone, specialization, role_title, location, status, is_active, created_at, updated_at')
      .eq('is_active', true)
      .order('full_name', { ascending: true });
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/:id', validateUUID, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('technicians')
      .select('id, email, full_name, phone, specialization, role_title, location, status, is_active, created_at, updated_at')
      .eq('id', req.params.id)
      .single();
    if (error || !data) return res.status(404).json({ success: false, error: 'Technician not found' });
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// CREATE new technician
router.post('/', ...adminOnly, async (req, res) => {
  try {
    const { full_name, email, phone, specialization, role_title, location, password } = req.body;

    if (!full_name || !email) {
      return res.status(400).json({ success: false, error: 'full_name and email are required' });
    }

    // Case-insensitive, like the lower(email) unique index. A removed
    // employee keeps their row and email, so the same email in the same
    // role is offered as a rehire (409 REMOVED_EMPLOYEE, migration 062).
    const existing = await findStaffByEmail('technician', email);
    if (existing) {
      const removed = removedEmployeeConflict(existing);
      if (removed) return res.status(409).json(removed);
      return res.status(400).json({ success: false, error: 'Technician with this email already exists' });
    }

    // Always store a real bcrypt hash — an empty or plaintext value here makes
    // the account impossible to log into, since bcrypt.compare would never match.
    const passwordHash = await hashPassword(password || DEFAULT_TECHNICIAN_PASSWORD);

    const { data, error } = await supabase
      .from('technicians')
      .insert([{
        full_name,
        email,
        phone: phone || null,
        specialization: specialization || null,
        role_title: role_title || null,
        location: location || null,
        password_hash: passwordHash,
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }])
      .select('id, email, full_name, phone, specialization, role_title, location, status, is_active, created_at, updated_at')
      .single();

    if (error) throw error;

    res.status(201).json({ success: true, data, message: 'Technician created successfully' });
  } catch (error) {
    console.error('Error creating technician:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// UPDATE technician profile — same fields the Create form collects
// (full_name, email, phone, specialization, role_title, location). Password
// and availability are untouched here; those go through their own existing
// endpoints (technician self-service password reset, and
// PATCH /api/admin/technicians/:id/status).
router.patch('/:id', ...adminOnly, validateUUID, async (req, res) => {
  try {
    const { id } = req.params;
    const { full_name, email, phone, specialization, role_title, location } = req.body;

    if (!full_name || !email) {
      return res.status(400).json({ success: false, error: 'full_name and email are required' });
    }

    const { data: existing, error: lookupError } = await supabase
      .from('technicians')
      .select('id')
      .eq('id', id)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Technician not found' });
    }

    // Same uniqueness check as CREATE, excluding this technician's own row.
    const { data: emailOwner } = await supabase
      .from('technicians')
      .select('id')
      .eq('email', email)
      .maybeSingle();
    if (emailOwner && emailOwner.id !== id) {
      return res.status(400).json({ success: false, error: 'Another technician already uses this email' });
    }

    const { data, error } = await supabase
      .from('technicians')
      .update({
        full_name,
        email,
        phone: phone || null,
        specialization: specialization || null,
        role_title: role_title || null,
        location: location || null,
        updated_at: new Date().toISOString()
      })
      .eq('id', id)
      .select('id, email, full_name, phone, specialization, role_title, location, status, is_active, created_at, updated_at')
      .single();
    if (error) throw error;

    res.json({ success: true, data, message: 'Technician updated successfully' });
  } catch (error) {
    console.error('Error updating technician:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Staff removal (services/staffRemovalService.js): GET /:id/removal-preview,
// POST /:id/remove (lock out for good, delete attendance, unassign tickets
// that aren't done), and DELETE /:id (only without work history).
mountStaffRemovalRoutes(router, 'technician', ...adminOnly);

export default router;
