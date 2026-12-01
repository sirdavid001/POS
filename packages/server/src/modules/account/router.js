import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { authenticate, authorize } from '../../middleware/auth.js';
import { requireActiveSubscription } from '../../middleware/subscription.js';
import { validate } from '../../middleware/validate.js';
import { query } from '../../config/database.js';
import { isStaffPhoto } from '../../../../shared/src/staff-photo.js';
import { profileSchema, storeSchema } from './schema.js';
import { missingStoreDetails, storeProfileMessage } from '../../../../shared/src/store-profile.js';

const router = Router();

router.use(authenticate);
router.use(authorize('admin'));

function addUpdate(updates, params, column, value, expression = null) {
  if (value === undefined) return;
  params.push(value);
  updates.push(`${column} = ${expression || `$${params.length}`}`);
}

function storeProfile(store) {
  const missing = missingStoreDetails(store);
  return { complete: missing.length === 0, missing };
}

// Store details are open to the owner even before activation or after the
// paid term ends: they must be complete before any payment can start.
router.get('/overview', async (req, res, next) => {
  try {
    const storeResult = await query(
      'SELECT * FROM stores WHERE id = $1',
      [req.user.store_id]
    );
    const store = storeResult.rows[0] || null;

    res.json({
      user: req.user,
      store,
      store_profile: storeProfile(store),
      subscription: req.subscription,
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/store', validate(storeSchema), async (req, res, next) => {
  try {
    const {
      name,
      address,
      phone,
      email,
      tax_rate: taxRate,
      currency,
      logo_url: logoUrl,
      receipt_header: receiptHeader,
      receipt_footer: receiptFooter,
    } = req.body;
    const current = (await query('SELECT * FROM stores WHERE id = $1', [req.user.store_id])).rows[0];
    if (!current) return res.status(404).json({ error: 'Store not found' });

    const changes = {
      name,
      address,
      phone,
      email: typeof email === 'string' ? email.toLowerCase() : email,
      tax_rate: taxRate,
      currency,
      logo_url: logoUrl,
      receipt_header: receiptHeader,
      receipt_footer: receiptFooter,
    };
    const merged = { ...current };
    for (const [column, value] of Object.entries(changes)) {
      if (value !== undefined) merged[column] = value;
    }
    const missing = missingStoreDetails(merged);
    if (missing.length) {
      return res.status(400).json({
        error: storeProfileMessage(missing, 'save them'),
        code: 'STORE_PROFILE_INCOMPLETE',
        missing,
      });
    }

    const updates = [];
    const params = [];
    for (const [column, value] of Object.entries(changes)) addUpdate(updates, params, column, value);
    params.push(req.user.store_id);
    const result = await query(
      `UPDATE stores SET
         ${updates.join(', ')},
         updated_at = NOW()
       WHERE id = $${params.length}
       RETURNING *`,
      params
    );

    const store = result.rows[0];
    res.json({ store, store_profile: storeProfile(store), subscription: req.subscription });
  } catch (error) {
    next(error);
  }
});

router.use(requireActiveSubscription());

router.patch('/profile', validate(profileSchema), async (req, res, next) => {
  try {
    const { name, phone, email, password } = req.body;
    const updates = [];
    const params = [];

    if (email && email !== req.user.email) {
      const existing = await query(
        'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2',
        [email, req.user.id]
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'Another account already uses this email.', code: 'EMAIL_IN_USE' });
      }
    }

    addUpdate(updates, params, 'name', name);
    addUpdate(updates, params, 'phone', phone);
    addUpdate(updates, params, 'email', email);

    if (password !== undefined) {
      const passwordHash = await bcrypt.hash(password, 12);
      addUpdate(updates, params, 'password_hash', passwordHash);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'Provide at least one profile field to update' });
    }

    params.push(req.user.id, req.user.store_id);
    const result = await query(
      `UPDATE users SET
         ${updates.join(', ')},
         updated_at = NOW()
       WHERE id = $${params.length - 1} AND store_id = $${params.length}
       RETURNING id, email, name, phone, store_id`,
      params
    );

    res.json({
      user: {
        ...result.rows[0],
        role: req.user.role,
        storeId: result.rows[0].store_id,
      },
      subscription: req.subscription,
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/staff/:id', async (req, res, next) => {
  try {
    const targetResult = await query(
      `SELECT u.id, u.role_id, u.is_active, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.store_id = $2`,
      [req.params.id, req.user.store_id]
    );
    const target = targetResult.rows[0];
    if (!target) return res.status(404).json({ error: 'User not found' });

    const { role, is_active, name, email, password, phone, staff_photo } = req.body;
    if (staff_photo != null && !isStaffPhoto(staff_photo)) {
      return res.status(400).json({ error: 'Choose a valid portrait in JPG, PNG, or WebP.' });
    }
    if (Number(req.params.id) === Number(req.user.id) && (role || is_active === false)) {
      return res.status(400).json({ error: 'You cannot change your own role or deactivate your own account' });
    }
    if (role && !['admin', 'manager', 'cashier'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }
    if (password && password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    let roleId = null;
    if (role) {
      const roleResult = await query('SELECT id FROM roles WHERE name = $1', [role]);
      if (roleResult.rows.length === 0) return res.status(400).json({ error: 'Invalid role' });
      roleId = roleResult.rows[0].id;
    }
    if (target.role === 'admin' && ((role && role !== 'admin') || is_active === false)) {
      const admins = await query(
        `SELECT COUNT(*)::int AS count
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.store_id = $1 AND r.name = 'admin' AND u.is_active = true`,
        [req.user.store_id]
      );
      if (admins.rows[0].count <= 1) {
        return res.status(400).json({ error: 'A store must keep at least one active admin' });
      }
    }

    const passwordHash = password ? await bcrypt.hash(password, 12) : null;
    const result = await query(
      `UPDATE users SET
        role_id = COALESCE($1, role_id),
        is_active = COALESCE($2, is_active),
        name = COALESCE($3, name),
        email = COALESCE(LOWER($4), email),
        password_hash = COALESCE($5, password_hash),
        phone = COALESCE($6, phone),
        staff_photo = CASE WHEN $9 THEN $10 ELSE staff_photo END,
        updated_at = NOW()
       WHERE id = $7 AND store_id = $8
       RETURNING id, email, name, phone, is_active`,
      [
        roleId,
        is_active,
        name?.trim() || null,
        email?.trim() || null,
        passwordHash,
        phone?.trim() || null,
        req.params.id,
        req.user.store_id,
        staff_photo !== undefined,
        staff_photo ?? null,
      ]
    );

    res.json({ user: { ...result.rows[0], role: role || target.role } });
  } catch (error) {
    next(error);
  }
});

router.delete('/staff/:id', async (req, res, next) => {
  try {
    if (Number(req.params.id) === Number(req.user.id)) {
      return res.status(400).json({ error: 'You cannot delete your own account' });
    }
    const targetResult = await query(
      `SELECT u.id, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.store_id = $2`,
      [req.params.id, req.user.store_id]
    );
    const target = targetResult.rows[0];
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.role === 'admin') {
      const admins = await query(
        `SELECT COUNT(*)::int AS count
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.store_id = $1 AND r.name = 'admin' AND u.is_active = true`,
        [req.user.store_id]
      );
      if (admins.rows[0].count <= 1) {
        return res.status(400).json({ error: 'A store must keep at least one admin' });
      }
    }
    await query(
      `UPDATE users SET is_active = false, updated_at = NOW()
       WHERE id = $1 AND store_id = $2`,
      [req.params.id, req.user.store_id]
    );
    await query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.params.id]);
    res.json({ message: 'Staff member archived' });
  } catch (error) {
    next(error);
  }
});

export default router;
