import { Router } from 'express';
import config from '../../config/index.js';
import { query } from '../../config/database.js';
import logger from '../../config/logger.js';
import { sendBillingEmail } from '../billing/email.js';
import { sendWelcomeEmail } from '../auth/welcome-email.js';
import { scheduleActivationReminder } from '../auth/activation-reminder-queue.js';
import { sendReviewRequests } from '../growth/review-request.js';
import {
  activateVerifiedPayment,
  verifyProviderTransaction,
} from '../billing/router.js';

const router = Router();

function authorized(req) {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '') || req.get('x-cron-secret');
  return Boolean(config.billing.cronSecret && token === config.billing.cronSecret);
}

async function runSubscriptionReminders(req, res, next) {
  if (!authorized(req)) {
    return res.status(401).json({ error: 'Invalid cron credentials' });
  }

  try {
    // Confirm payments that were made but never recorded before anything is
    // marked expired or reminded, so a store that paid is not told otherwise.
    let payments;
    try {
      payments = await reconcilePendingPayments();
    } catch (error) {
      logger.error('Daily payment check failed', { error: error.message });
      payments = { error: error.message };
    }

    await query(
      `UPDATE store_subscriptions
       SET status = 'expired', updated_at = NOW()
       WHERE status <> 'grandfathered'
         AND (
           (status = 'trialing' AND trial_ends_at <= NOW())
           OR
           (status IN ('active', 'past_due', 'cancelled') AND current_period_end <= NOW())
         )`
    );

    const result = await query(
      `SELECT ss.store_id, ss.status, ss.trial_ends_at, ss.current_period_end,
              s.name AS store_name, COALESCE(s.email, owner.email) AS email
       FROM store_subscriptions ss
       JOIN stores s ON s.id = ss.store_id
       LEFT JOIN LATERAL (
         SELECT u.email
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.store_id = s.id AND r.name = 'admin' AND u.is_active = true
         ORDER BY u.created_at LIMIT 1
       ) owner ON true
       WHERE ss.status <> 'grandfathered'
         AND (
           ss.status = 'expired'
           OR ss.trial_ends_at::date IN (CURRENT_DATE + 3, CURRENT_DATE + 1)
           OR ss.current_period_end::date IN (CURRENT_DATE + 7, CURRENT_DATE + 1)
         )`
    );

    let sent = 0;
    for (const row of result.rows) {
      if (!row.email) continue;
      let message;
      if (row.status === 'expired') {
        message = {
          type: 'subscription_expired',
          key: row.current_period_end || row.trial_ends_at,
          subject: 'Your QuickPOS access is read-only',
          heading: 'Your QuickPOS plan has expired',
          body: 'You can still sign in, view and export reports, print, email statements, and renew. Renew your plan to record new sales or change business data.',
        };
      } else if (row.status === 'trialing') {
        const days = Math.max(1, Math.ceil((new Date(row.trial_ends_at) - Date.now()) / 86400000));
        message = {
          type: 'trial_reminder',
          key: `${row.trial_ends_at}:${days}`,
          subject: `Your existing QuickPOS trial ends in ${days} day${days === 1 ? '' : 's'}`,
          heading: 'Your existing trial is nearly complete',
          body: `Choose a plan before ${new Date(row.trial_ends_at).toLocaleDateString('en-NG')} to keep full access: the ₦20,000 activation for five months, or a monthly, quarterly or yearly plan.`,
        };
      } else {
        const days = Math.max(1, Math.ceil((new Date(row.current_period_end) - Date.now()) / 86400000));
        message = {
          type: 'renewal_reminder',
          key: `${row.current_period_end}:${days}`,
          subject: `QuickPOS renews in ${days} day${days === 1 ? '' : 's'}`,
          heading: 'Your QuickPOS renewal is coming up',
          body: `Your current paid period ends on ${new Date(row.current_period_end).toLocaleDateString('en-NG')}.`,
        };
      }

      const delivery = await sendBillingEmail({
        storeId: row.store_id,
        to: row.email,
        ...message,
      });
      if (!delivery.skipped) sent += 1;
    }

    // Review requests ride on the daily cron but must never block billing reminders.
    let reviewRequests;
    try {
      reviewRequests = await sendReviewRequests();
    } catch (error) {
      logger.error('Review request job failed', { error: error.message });
      reviewRequests = { error: error.message };
    }

    res.json({ processed: result.rows.length, sent, review_requests: reviewRequests, payments });
  } catch (error) {
    logger.error('Subscription reminder job failed', { error: error.message });
    next(error);
  }
}

async function sendStoreWelcome(req, res, next) {
  if (!authorized(req)) {
    return res.status(401).json({ error: 'Invalid cron credentials' });
  }

  const storeId = Number(req.body?.store_id);
  if (!Number.isSafeInteger(storeId) || storeId < 1) {
    return res.status(400).json({ error: 'A valid store_id is required' });
  }

  try {
    const result = await query(
      `SELECT s.id, s.name AS store_name,
              COALESCE(s.email, owner.email) AS email,
              owner.name AS owner_name
       FROM stores s
       LEFT JOIN LATERAL (
         SELECT u.email, u.name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.store_id = s.id AND r.name = 'admin' AND u.is_active = true
         ORDER BY u.created_at
         LIMIT 1
       ) owner ON true
       WHERE s.id = $1`,
      [storeId]
    );
    const store = result.rows[0];

    if (!store) {
      return res.status(404).json({ error: 'Store not found' });
    }
    if (!store.email) {
      return res.status(400).json({ error: 'Store does not have a welcome email recipient' });
    }

    const delivery = await sendWelcomeEmail({
      storeId: store.id,
      to: store.email,
      name: store.owner_name,
      storeName: store.store_name,
    });

    res.json({
      store_id: store.id,
      sent: !delivery?.skipped,
      duplicate: Boolean(delivery?.duplicate),
      delivery_id: delivery?.id || null,
    });
  } catch (error) {
    logger.error('Store welcome email job failed', { storeId, error: error.message });
    next(error);
  }
}

// Asks Paystack and Flutterwave about checkouts that never got confirmed.
// A customer who pays and closes the page before returning to QuickPOS, with a
// webhook that never arrives, would otherwise stay unpaid even though the
// money was taken.
export async function reconcilePendingPayments({ storeId = null, maxAgeDays = 14, limit = 100 } = {}) {
  const result = await query(
    `SELECT id, store_id, provider, provider_reference, provider_transaction_id
     FROM billing_transactions
     WHERE status = 'initialized'
       AND provider IN ('paystack', 'flutterwave')
       AND created_at > NOW() - make_interval(days => $2::int)
       AND ($1::int IS NULL OR store_id = $1)
     ORDER BY created_at DESC
     LIMIT $3`,
    [storeId, maxAgeDays, limit]
  );
  const outcomes = [];

  for (const transaction of result.rows) {
    try {
      const verified = await verifyProviderTransaction(
        transaction.provider,
        transaction.provider_reference,
        transaction.provider_transaction_id
      );
      if (verified.reference !== transaction.provider_reference) {
        throw new Error('Provider returned a different payment reference');
      }
      await activateVerifiedPayment(transaction.provider, verified);
      const updated = await query(
        'SELECT status FROM billing_transactions WHERE id = $1',
        [transaction.id]
      );
      outcomes.push({
        reference: transaction.provider_reference,
        provider: transaction.provider,
        status: updated.rows[0]?.status || 'unknown',
      });
    } catch (error) {
      if (error.code === 'PAYMENT_NOT_COMPLETE') continue;
      logger.error('Pending payment reconciliation failed', {
        storeId: transaction.store_id,
        provider: transaction.provider,
        reference: transaction.provider_reference,
        error: error.message,
      });
      outcomes.push({
        reference: transaction.provider_reference,
        provider: transaction.provider,
        status: 'error',
        error: error.message,
      });
    }
  }

  return {
    checked: result.rows.length,
    reconciled: outcomes.filter((outcome) =>
      ['success', 'paid_duplicate'].includes(outcome.status)
    ).length,
    outcomes,
  };
}

async function reconcilePayments(req, res, next) {
  if (!authorized(req)) {
    return res.status(401).json({ error: 'Invalid cron credentials' });
  }

  const rawStoreId = req.body?.store_id ?? req.query?.store_id;
  const requestedStoreId = rawStoreId == null || rawStoreId === '' ? null : Number(rawStoreId);
  if (requestedStoreId != null && (!Number.isSafeInteger(requestedStoreId) || requestedStoreId < 1)) {
    return res.status(400).json({ error: 'store_id must be a positive integer' });
  }

  try {
    res.json(await reconcilePendingPayments({ storeId: requestedStoreId }));
  } catch (error) {
    logger.error('Payment reconciliation job failed', { error: error.message });
    next(error);
  }
}

async function queueActivationReminders(req, res, next) {
  if (!authorized(req)) {
    return res.status(401).json({ error: 'Invalid cron credentials' });
  }

  try {
    const result = await query(
      `SELECT s.id
       FROM stores s
       JOIN store_subscriptions ss ON ss.store_id = s.id
       WHERE s.created_at <= NOW() - INTERVAL '24 hours'
         AND ss.activation_fee_paid = false
         AND ss.status IN ('pending_activation', 'trialing')
         AND NOT EXISTS (
           SELECT 1 FROM subscription_notifications sn
           WHERE sn.store_id = s.id
             AND sn.notification_type = 'activation_reminder'
             AND sn.notification_key = 'registration_24h'
         )
       ORDER BY s.created_at
       LIMIT 100`
    );

    const outcomes = await Promise.allSettled(
      result.rows.map((store) => scheduleActivationReminder(store.id, { delaySeconds: 0 }))
    );
    const queued = outcomes.filter((outcome) => outcome.status === 'fulfilled').length;
    const failed = outcomes.length - queued;
    if (failed) {
      logger.warn('Some activation reminders could not be queued', { queued, failed });
    }
    res.json({ eligible: result.rows.length, queued, failed });
  } catch (error) {
    logger.error('Activation reminder queue job failed', { error: error.message });
    next(error);
  }
}

router.get('/subscription-reminders', runSubscriptionReminders);
router.post('/subscription-reminders', runSubscriptionReminders);
router.post('/welcome-email', sendStoreWelcome);
router.get('/reconcile-payments', reconcilePayments);
router.post('/reconcile-payments', reconcilePayments);
router.post('/queue-activation-reminders', queueActivationReminders);

export default router;
