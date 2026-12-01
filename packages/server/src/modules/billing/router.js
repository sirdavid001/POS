import { Router } from 'express';
import axios from 'axios';
import crypto from 'crypto';
import { authenticate, authorize } from '../../middleware/auth.js';
import { validationMessage } from '../../middleware/validate.js';
import { getClient, query } from '../../config/database.js';
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import { addMonths, getPlan, getStoreSubscription, hasConfirmedStorePayment } from './subscription.js';
import { sendBillingEmail } from './email.js';
import { sendPaymentSupportNotification } from '../notifications/support-email.js';
import {
  getProviderAvailability,
  getPlanProviderAvailability,
  providerError,
  verifyFlutterwaveWebhook,
  verifyPaystackWebhook,
} from './providers.js';
import {
  billingCurrencyForLocation,
  checkoutAmountForPlan,
  currencyDisclosure,
  preferredCurrencyForRequest,
  providerPlanIdForCurrency,
} from './currency.js';
import { checkoutSchema, paymentConfirmationSchema } from './schema.js';
import { LEGAL_DOCUMENT_VERSIONS, recordLegalAcceptances } from '../legal.js';
import { missingStoreDetails, storeProfileMessage } from '../../../../shared/src/store-profile.js';

const router = Router();

function normalizedCountry(value) {
  const country = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : '';
}

function billingLocationForRequest(req, hints = {}) {
  const edgeCountry =
    normalizedCountry(req.get('x-vercel-ip-country')) ||
    normalizedCountry(req.get('cf-ipcountry'));
  return {
    // Vercel/Cloudflare geo headers take precedence over browser-supplied hints.
    country: edgeCountry || normalizedCountry(hints.country),
    timeZone: String(hints.timeZone || '').trim().slice(0, 120),
    locale: String(hints.locale || req.get('accept-language') || '').trim().slice(0, 160),
  };
}

function verifyPaystackSignature(req) {
  return verifyPaystackWebhook(
    req.rawBody || Buffer.from(JSON.stringify(req.body)),
    req.get('x-paystack-signature'),
    config.paystack.secretKey
  );
}

function verifyFlutterwaveSignature(req) {
  return verifyFlutterwaveWebhook(
    req.rawBody || Buffer.from(JSON.stringify(req.body)),
    req.get('flutterwave-signature') || req.get('verif-hash'),
    config.flutterwave.webhookSecret
  );
}

function eventKey(provider, req) {
  const data = req.body?.data || {};
  const nativeId =
    req.get('x-paystack-event-id') ||
    req.body?.id ||
    data.id ||
    data.reference ||
    data.tx_ref ||
    data.subscription_code;
  if (nativeId) return `${req.body?.event || req.body?.type || 'event'}:${nativeId}`;
  return crypto.createHash('sha256').update(req.rawBody || JSON.stringify(req.body)).digest('hex');
}

function providerPlanId(provider, planCode, currency = 'NGN') {
  return providerPlanIdForCurrency(config, provider, planCode, currency);
}

// The Paystack and Flutterwave accounts belong to Sir David Multitrade Limited
// and also collect payments for its other businesses. QuickPOS acts only on
// payments it can tie to itself: its own QP- checkout references, its own plan
// IDs, its own checkout metadata, or a subscription it has already recorded.
const QUICKPOS_REFERENCE = /^QP-(\d+)-/;

function providerPlanCode(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'object') return String(value.plan_code || value.id || '');
  return String(value);
}

function isQuickposPlan(provider, value) {
  const code = providerPlanCode(value);
  if (!code) return false;
  const settings = config[provider] || {};
  return [
    ...Object.values(settings.plans || {}),
    ...Object.values(settings.plansByCurrency || {}).flatMap((plans) => Object.values(plans || {})),
  ].some((planId) => planId && String(planId) === code);
}

function parsedMetadata(value) {
  if (typeof value !== 'string') return value && typeof value === 'object' ? value : {};
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function hasQuickposMetadata(metadata) {
  return metadata?.source === 'quickpos' || QUICKPOS_REFERENCE.test(String(metadata?.reference || ''));
}

function quickposStoreIdFromReference(reference) {
  const match = String(reference || '').match(QUICKPOS_REFERENCE);
  return match ? Number(match[1]) : null;
}

function notQuickposPayment() {
  const error = new Error('Payment does not belong to QuickPOS');
  error.code = 'NOT_QUICKPOS_PAYMENT';
  return error;
}

// Decides from a signed notification whether it concerns QuickPOS at all, so a
// notification for another business is answered without being stored.
export async function webhookConcernsQuickpos(provider, body) {
  const data = body?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const type = String(body?.event || body?.type || '');
  const references = [
    data.reference,
    data.tx_ref,
    data.txRef,
    data.transaction_reference,
    data.transaction?.reference,
  ].filter(Boolean).map(String);
  if (references.some((reference) => QUICKPOS_REFERENCE.test(reference))) return true;
  if ([data.metadata, data.meta, body.meta_data].some((value) => hasQuickposMetadata(parsedMetadata(value)))) {
    return true;
  }
  if ([data.plan, data.plan_code, data.payment_plan, data.subscription?.plan]
    .some((plan) => isQuickposPlan(provider, plan))) {
    return true;
  }

  const subscriptionIds = [
    data.subscription_code,
    data.subscription?.subscription_code,
    data.subscription_id,
    // On a Flutterwave cancellation the subscription is the event's own id.
    provider === 'flutterwave' && type.includes('cancel') ? data.id : null,
  ].filter((value) => value != null && value !== '').map(String);
  // Flutterwave renewals carry no plan or subscription, so a charge from a
  // QuickPOS customer goes on to payment activation, which checks it properly.
  const customerIds = provider === 'flutterwave' && type.startsWith('charge.') && data.customer?.id
    ? [String(data.customer.id)]
    : [];
  if (!references.length && !subscriptionIds.length && !customerIds.length) return false;

  const known = await query(
    `SELECT EXISTS (
       SELECT 1 FROM billing_transactions
       WHERE provider = $1 AND provider_reference = ANY($2::text[])
     ) OR EXISTS (
       SELECT 1 FROM store_subscriptions
       WHERE provider = $1
         AND (provider_subscription_id = ANY($3::text[]) OR provider_customer_id = ANY($4::text[]))
     ) AS known`,
    [provider, references, subscriptionIds, customerIds]
  );
  return Boolean(known.rows[0]?.known);
}

function formatMoney(amount, currency = 'NGN') {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'NGN' ? 0 : 2,
  }).format(Number(amount || 0));
}

async function getBillingIdentity(storeId) {
  const result = await query(
    `SELECT s.id, s.name, COALESCE(s.email, owner.email) AS email
     FROM stores s
     LEFT JOIN LATERAL (
       SELECT u.email
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.store_id = s.id AND r.name = 'admin' AND u.is_active = true
       ORDER BY u.created_at
       LIMIT 1
     ) owner ON true
     WHERE s.id = $1`,
    [storeId]
  );
  return result.rows[0];
}

async function initialActivationEligible(storeId, subscription) {
  return !(subscription?.initial_payment_confirmed ?? await hasConfirmedStorePayment(storeId));
}

function paymentNotComplete(message, transactionStatus) {
  const error = new Error(message);
  error.code = 'PAYMENT_NOT_COMPLETE';
  error.statusCode = 409;
  error.publicMessage = message;
  error.paymentFailed = ['failed', 'cancelled', 'canceled', 'reversed'].includes(transactionStatus);
  return error;
}

export async function verifyPaystackTransaction(reference) {
  const response = await axios.get(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${config.paystack.secretKey}` } }
  );
  const data = response.data?.data;
  if (!response.data?.status || data?.status !== 'success') {
    throw paymentNotComplete('Paystack transaction is not successful yet', data?.status);
  }
  return {
    reference: data.reference,
    transactionId: String(data.id),
    amountNgn: Number(data.amount) / 100,
    currency: data.currency,
    paidAt: data.paid_at || data.paidAt,
    metadata: parsedMetadata(data.metadata),
    planId: providerPlanCode(data.plan) || providerPlanCode(data.plan_object),
    providerCustomerId: data.customer?.customer_code,
    providerSubscriptionId: data.subscription?.subscription_code,
    providerEmailToken: data.subscription?.email_token,
    raw: data,
  };
}

function normalizeFlutterwaveTransaction(response) {
  const data = response.data?.data;
  if (
    response.data?.status !== 'success' ||
    !['successful', 'succeeded'].includes(data?.status)
  ) {
    throw paymentNotComplete('Flutterwave transaction is not successful yet', data?.status);
  }
  return {
    reference: data.tx_ref,
    transactionId: String(data.id),
    amountNgn: Number(data.amount),
    currency: data.currency,
    paidAt: data.created_at,
    metadata: parsedMetadata(data.meta),
    planId: providerPlanCode(data.plan) || providerPlanCode(data.payment_plan),
    providerCustomerId: data.customer?.id ? String(data.customer.id) : null,
    customerEmail: data.customer?.email || null,
    providerSubscriptionId: data.subscription_id ? String(data.subscription_id) : null,
    raw: data,
  };
}

// Flutterwave's renewal notices name neither the plan nor the subscription, so
// a renewal counts as QuickPOS's only when Flutterwave reports an active
// subscription for that customer's email on a QuickPOS plan, at the amount
// that was charged. This only reads from the account.
async function flutterwaveRenewalOnQuickposPlan(verified) {
  if (!verified.customerEmail) return false;
  let response;
  try {
    response = await axios.get('https://api.flutterwave.com/v3/subscriptions', {
      params: { email: verified.customerEmail, status: 'active' },
      headers: { Authorization: `Bearer ${config.flutterwave.secretKey}` },
    });
  } catch (error) {
    throw providerError(error, 'Flutterwave', 'Subscription lookup failed');
  }
  const subscriptions = Array.isArray(response.data?.data) ? response.data.data : [];
  return subscriptions.some((subscription) =>
    isQuickposPlan('flutterwave', subscription.plan) &&
    String(subscription.status || 'active').toLowerCase() === 'active' &&
    Number(subscription.amount) === Number(verified.amountNgn) &&
    (!subscription.currency || subscription.currency === verified.currency)
  );
}

export async function verifyFlutterwaveTransaction(transactionId) {
  const response = await axios.get(
    `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(transactionId)}/verify`,
    { headers: { Authorization: `Bearer ${config.flutterwave.secretKey}` } }
  );
  return normalizeFlutterwaveTransaction(response);
}

export async function verifyFlutterwaveReference(reference) {
  let response;
  try {
    response = await axios.get(
      'https://api.flutterwave.com/v3/transactions/verify_by_reference',
      {
        params: { tx_ref: reference },
        headers: { Authorization: `Bearer ${config.flutterwave.secretKey}` },
      }
    );
  } catch (error) {
    if ([400, 404].includes(error.response?.status)) {
      throw paymentNotComplete('Flutterwave transaction is not available yet');
    }
    throw providerError(error, 'Flutterwave', 'Transaction verification failed');
  }
  return normalizeFlutterwaveTransaction(response);
}

export async function verifyProviderTransaction(provider, reference, transactionId = null) {
  if (provider === 'paystack') return verifyPaystackTransaction(reference);
  return transactionId
    ? verifyFlutterwaveTransaction(transactionId)
    : verifyFlutterwaveReference(reference);
}

export async function activateVerifiedPayment(provider, verified) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    let transactionResult = await client.query(
      `SELECT * FROM billing_transactions
       WHERE provider = $1 AND provider_reference = $2
       FOR UPDATE`,
      [provider, verified.reference]
    );
    let transaction = transactionResult.rows[0];

    if (!transaction) {
      // An automatic renewal has a reference QuickPOS never issued. A matching
      // customer alone is not enough: the same person may also pay another
      // business on the shared account. Customer matches need a QuickPOS plan,
      // and store matches need QuickPOS's own reference or checkout metadata.
      let ownPlan = isQuickposPlan(provider, verified.planId);
      const ownStoreId = hasQuickposMetadata(verified.metadata)
        ? Number(verified.metadata.store_id) || null
        : quickposStoreIdFromReference(verified.reference);
      if (!ownPlan && !ownStoreId && provider === 'flutterwave' && verified.providerCustomerId) {
        ownPlan = await flutterwaveRenewalOnQuickposPlan(verified);
      }
      const subscriptionResult = await client.query(
        `SELECT *
         FROM store_subscriptions
         WHERE provider = $1
           AND (
             ($2::text IS NOT NULL AND provider_subscription_id = $2)
             OR ($3::text IS NOT NULL AND provider_customer_id = $3)
             OR ($4::int IS NOT NULL AND store_id = $4)
           )
         ORDER BY updated_at DESC
         LIMIT 1
         FOR UPDATE`,
        [
          provider,
          verified.providerSubscriptionId || null,
          ownPlan ? verified.providerCustomerId || null : null,
          ownStoreId,
        ]
      );
      const subscription = subscriptionResult.rows[0];
      if (!subscription) throw notQuickposPayment();
      const planCode = verified.metadata?.plan_code || subscription.plan_code;

      transactionResult = await client.query(
        `INSERT INTO billing_transactions
         (store_id, provider, provider_reference, provider_transaction_id, plan_code,
          amount_ngn, currency, status, paid_at, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'initialized', $8, $9)
         ON CONFLICT (provider, provider_reference) DO UPDATE SET
           provider_transaction_id = COALESCE(EXCLUDED.provider_transaction_id, billing_transactions.provider_transaction_id)
         RETURNING *`,
        [
          subscription.store_id,
          provider,
          verified.reference,
          verified.transactionId,
          planCode,
          Math.round(verified.amountNgn),
          verified.currency,
          verified.paidAt || new Date(),
          JSON.stringify({ automatic_renewal: true }),
        ]
      );
      transaction = transactionResult.rows[0];
    }

    if (['success', 'paid_duplicate'].includes(transaction.status)) {
      await client.query('COMMIT');
      return getStoreSubscription(transaction.store_id);
    }

    const plan = await getPlan(transaction.plan_code, client.query.bind(client));
    if (!plan) throw new Error('Subscription plan is no longer available');
    const expectedCurrency = transaction.currency || 'NGN';
    const expectedAmount = Number(transaction.metadata?.amount || transaction.amount_ngn || plan.price_ngn);
    if (verified.currency !== expectedCurrency || Number(verified.amountNgn) < expectedAmount) {
      throw new Error('Verified payment amount or currency does not match the selected plan');
    }

    const currentResult = await client.query(
      'SELECT * FROM store_subscriptions WHERE store_id = $1 FOR UPDATE',
      [transaction.store_id]
    );
    const current = currentResult.rows[0];
    const now = new Date();

    if (plan.code === 'activation_5m' && await hasConfirmedStorePayment(transaction.store_id, client.query.bind(client))) {
      await client.query(
        `UPDATE billing_transactions SET
           provider_transaction_id = $1,
           amount_ngn = $2,
           currency = $3,
           status = 'paid_duplicate',
           paid_at = $4,
           metadata = metadata || $5::jsonb,
           updated_at = NOW()
         WHERE id = $6`,
        [
          verified.transactionId,
          Math.round(verified.amountNgn),
          verified.currency,
          verified.paidAt || now,
          JSON.stringify({ verified: verified.raw, review_required: 'duplicate_activation_payment' }),
          transaction.id,
        ]
      );
      await client.query(
        `INSERT INTO audit_logs (store_id, entity_type, action, new_values)
         VALUES ($1, 'subscription', 'duplicate_payment_detected', $2)`,
        [
          transaction.store_id,
          JSON.stringify({
            provider,
            reference: verified.reference,
            plan_code: plan.code,
            amount: Number(verified.amountNgn),
            currency: verified.currency,
          }),
        ]
      );
      await client.query('COMMIT');
      logger.warn('Duplicate activation payment requires review', {
        storeId: transaction.store_id,
        provider,
        reference: verified.reference,
      });
      return getStoreSubscription(transaction.store_id);
    }

    const currentEnd = current.current_period_end ? new Date(current.current_period_end) : null;
    const periodStart = currentEnd && currentEnd > now ? currentEnd : now;
    const periodEnd = addMonths(periodStart, plan.duration_months);

    await client.query(
      `UPDATE billing_transactions SET
         provider_transaction_id = $1,
         amount_ngn = $2,
         currency = $3,
         status = 'success',
         paid_at = $4,
         metadata = metadata || $5::jsonb,
         updated_at = NOW()
       WHERE id = $6`,
      [
        verified.transactionId,
        Math.round(verified.amountNgn),
        verified.currency,
        verified.paidAt || now,
        JSON.stringify({ verified: verified.raw }),
        transaction.id,
      ]
    );

    // activation_fee_paid marks a store activated by a real payment. A new
    // store may start with any plan, so every confirmed payment sets it.
    await client.query(
      `UPDATE store_subscriptions SET
         plan_code = $1,
         status = 'active',
         provider = $2,
         current_period_start = $3,
         current_period_end = GREATEST(COALESCE(current_period_end, $4), $4),
         provider_customer_id = COALESCE($5, provider_customer_id),
         provider_subscription_id = COALESCE($6, provider_subscription_id),
         provider_email_token = COALESCE($7, provider_email_token),
         cancel_at_period_end = false,
         activation_fee_paid = true,
         last_verified_at = NOW(),
         metadata = metadata || $8::jsonb,
         updated_at = NOW()
       WHERE store_id = $9`,
      [
        plan.code,
        provider,
        periodStart,
        periodEnd,
        verified.providerCustomerId || null,
        verified.providerSubscriptionId || null,
        verified.providerEmailToken || null,
        JSON.stringify({ last_payment_reference: verified.reference }),
        transaction.store_id,
      ]
    );

    await client.query(
      `INSERT INTO audit_logs (store_id, entity_type, action, new_values)
       VALUES ($1, 'subscription', 'payment_verified', $2)`,
      [
        transaction.store_id,
        JSON.stringify({
          provider,
          reference: verified.reference,
          plan_code: plan.code,
          amount: Number(verified.amountNgn),
          currency: verified.currency,
          period_end: periodEnd,
        }),
      ]
    );
    await client.query('COMMIT');

    const identity = await getBillingIdentity(transaction.store_id);
    const paymentEmailResults = await Promise.allSettled([
      sendBillingEmail({
        storeId: transaction.store_id,
        to: identity?.email,
        type: 'payment_success',
        key: `${provider}:${verified.reference}`,
        subject: 'QuickPOS payment received',
        heading: 'Your QuickPOS access is active',
        body: `We received your ${formatMoney(verified.amountNgn, verified.currency)} payment for the ${plan.name} plan. Your access is paid through ${periodEnd.toLocaleDateString('en-NG')}.`,
      }),
      sendPaymentSupportNotification({
        storeId: transaction.store_id,
        storeName: identity?.name,
        customerEmail: identity?.email,
        provider,
        reference: verified.reference,
        planName: plan.name,
        amount: formatMoney(verified.amountNgn, verified.currency),
        paidThrough: periodEnd.toLocaleDateString('en-NG'),
      }),
    ]);
    for (const [index, result] of paymentEmailResults.entries()) {
      if (result.status === 'rejected') {
        logger.warn(index === 0
          ? 'Payment receipt email failed'
          : 'Payment support notification failed', {
          error: result.reason?.message || String(result.reason),
        });
      }
    }

    return getStoreSubscription(transaction.store_id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function markWebhookEvent(provider, req) {
  const key = eventKey(provider, req);
  const result = await query(
    `INSERT INTO billing_webhook_events (provider, event_key, event_type, payload)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider, event_key) DO NOTHING
     RETURNING id`,
    [provider, key, req.body?.event || req.body?.type || 'unknown', req.body]
  );
  if (result.rows[0]) return { id: result.rows[0].id, duplicate: false };

  const existing = await query(
    `SELECT id, status FROM billing_webhook_events
     WHERE provider = $1 AND event_key = $2`,
    [provider, key]
  );
  if (existing.rows[0]?.status === 'failed') {
    await query(
      `UPDATE billing_webhook_events
       SET status = 'received', error = NULL, processed_at = NULL, received_at = NOW()
       WHERE id = $1`,
      [existing.rows[0].id]
    );
    return { id: existing.rows[0].id, duplicate: false };
  }
  return { id: existing.rows[0]?.id, duplicate: true };
}

async function finishWebhook(id, status, error = null) {
  if (!id) return;
  await query(
    `UPDATE billing_webhook_events
     SET status = $1, error = $2, processed_at = NOW()
     WHERE id = $3`,
    [status, error, id]
  );
}

function logOtherBusiness(provider, req) {
  // Log only the event type: the payload belongs to another business's customer.
  logger.info('Ignored a payment notification for another business', {
    provider,
    event: String(req.body?.event || req.body?.type || 'unknown').slice(0, 80),
  });
}

// Answers a notification for another business on the shared account with 200,
// so the provider stops retrying, without storing it. Returns true if answered.
async function answeredAsAnotherBusiness(provider, req, res) {
  try {
    if (await webhookConcernsQuickpos(provider, req.body)) return false;
  } catch (error) {
    logger.error('Payment notification check failed', { provider, error: error.message });
    res.sendStatus(500);
    return true;
  }
  logOtherBusiness(provider, req);
  res.sendStatus(200);
  return true;
}

// The payment was verified and turned out to be another business's: drop the
// stored copy instead of keeping its customer's details.
async function forgetWebhook(provider, req, res, id) {
  if (id) await query('DELETE FROM billing_webhook_events WHERE id = $1', [id]);
  logOtherBusiness(provider, req);
  return res.sendStatus(200);
}

router.get('/plans', async (req, res, next) => {
  try {
    const providers = getProviderAvailability(config);
    const billingLocation = billingLocationForRequest(req, {
      country: req.query.country,
      timeZone: req.query.time_zone,
      locale: req.query.locale,
    });
    const result = await query(
      `SELECT code, name, price_ngn, duration_months, billing_interval, recurring, is_promotional
       FROM subscription_plans WHERE is_active = true ORDER BY price_ngn`
    );
    res.json({
      plans: result.rows.map((plan) => ({
        ...plan,
        price_ngn: Number(plan.price_ngn),
        prices: Object.fromEntries(
          Object.entries(config.billingCurrencies.prices || {})
            .map(([currency, prices]) => [currency, prices[plan.code]])
            .filter(([, amount]) => Number.isFinite(Number(amount)) && Number(amount) > 0)
        ),
        available: true,
        provider_availability: getPlanProviderAvailability(config, plan),
      })),
      providers,
      currency: {
        default: 'NGN',
        recommended: billingCurrencyForLocation(billingLocation),
        policy: 'NGN_IN_NIGERIA_USD_ELSEWHERE',
        prices_configured: Object.keys(config.billingCurrencies.prices || {}),
        provider_supported: config.billingCurrencies.providerSupported,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/webhooks/paystack', async (req, res) => {
  if (!config.paystack.secretKey || !verifyPaystackSignature(req)) {
    return res.status(401).json({ error: 'Invalid Paystack webhook signature' });
  }
  if (await answeredAsAnotherBusiness('paystack', req, res)) return undefined;

  const event = await markWebhookEvent('paystack', req);
  if (event.duplicate) return res.sendStatus(200);

  try {
    const type = req.body?.event;
    const data = req.body?.data || {};
    const ownCharge =
      QUICKPOS_REFERENCE.test(String(data.reference || '')) ||
      isQuickposPlan('paystack', data.plan) ||
      isQuickposPlan('paystack', data.subscription?.plan);
    if (type === 'charge.success') {
      await activateVerifiedPayment('paystack', await verifyPaystackTransaction(data.reference));
    } else if (type === 'subscription.create' && isQuickposPlan('paystack', data.plan)) {
      await query(
        `UPDATE store_subscriptions SET
           provider_subscription_id = $1,
           provider_email_token = $2,
           provider_customer_id = COALESCE($3, provider_customer_id),
           updated_at = NOW()
         WHERE provider = 'paystack'
           AND (
             provider_customer_id = $3
             OR metadata->>'last_payment_reference' = $4
           )`,
        [data.subscription_code, data.email_token, data.customer?.customer_code, data.reference || '']
      );
    } else if (['invoice.payment_failed', 'charge.failed'].includes(type)) {
      const failed = await query(
        `UPDATE store_subscriptions SET status = 'past_due', last_verified_at = NOW(), updated_at = NOW()
         WHERE provider = 'paystack'
           AND (
             provider_subscription_id = $1
             OR provider_customer_id = $2
           )
         RETURNING store_id, current_period_end`,
        [
          data.subscription?.subscription_code || data.subscription_code || '',
          // Matching on the customer alone could catch a failed charge for
          // another business, so only QuickPOS's own charges use it.
          ownCharge ? data.customer?.customer_code || '' : '',
        ]
      );
      for (const row of failed.rows) {
        const identity = await getBillingIdentity(row.store_id);
        await sendBillingEmail({
          storeId: row.store_id,
          to: identity?.email,
          type: 'renewal_failed',
          key: `${type}:${data.id || data.reference || event.id}`,
          subject: 'QuickPOS renewal payment failed',
          heading: 'We could not renew QuickPOS',
          body: row.current_period_end
            ? `Your store keeps access through ${new Date(row.current_period_end).toLocaleDateString('en-NG')}. Update your payment authorization before then to keep using QuickPOS.`
            : 'Open QuickPOS billing to choose a plan and restore access.',
        });
      }
    } else if (['subscription.disable', 'subscription.not_renew'].includes(type)) {
      await query(
        `UPDATE store_subscriptions
         SET status = 'cancelled', cancel_at_period_end = true, last_verified_at = NOW(), updated_at = NOW()
         WHERE provider = 'paystack' AND provider_subscription_id = $1`,
        [data.subscription_code]
      );
    }
    await finishWebhook(event.id, 'processed');
    return res.sendStatus(200);
  } catch (error) {
    if (error.code === 'NOT_QUICKPOS_PAYMENT') return forgetWebhook('paystack', req, res, event.id);
    logger.error('Paystack webhook failed', { error: error.message });
    await finishWebhook(event.id, 'failed', error.message);
    return res.sendStatus(500);
  }
});

router.post('/webhooks/flutterwave', async (req, res) => {
  if (!config.flutterwave.webhookSecret || !verifyFlutterwaveSignature(req)) {
    return res.status(401).json({ error: 'Invalid Flutterwave webhook signature' });
  }
  if (await answeredAsAnotherBusiness('flutterwave', req, res)) return undefined;

  const event = await markWebhookEvent('flutterwave', req);
  if (event.duplicate) return res.sendStatus(200);

  try {
    const type = req.body?.event || req.body?.type;
    const data = req.body?.data || {};
    if (
      ['charge.completed', 'charge.successful'].includes(type) &&
      ['successful', 'succeeded'].includes(data.status)
    ) {
      await activateVerifiedPayment('flutterwave', await verifyFlutterwaveTransaction(data.id));
    } else if (type?.includes('failed')) {
      const failed = await query(
        `UPDATE store_subscriptions SET status = 'past_due', last_verified_at = NOW(), updated_at = NOW()
         WHERE provider = 'flutterwave' AND provider_subscription_id = $1
         RETURNING store_id, current_period_end`,
        [String(data.subscription_id || '')]
      );
      for (const row of failed.rows) {
        const identity = await getBillingIdentity(row.store_id);
        await sendBillingEmail({
          storeId: row.store_id,
          to: identity?.email,
          type: 'renewal_failed',
          key: `${type}:${data.id || event.id}`,
          subject: 'QuickPOS renewal payment failed',
          heading: 'We could not renew QuickPOS',
          body: row.current_period_end
            ? `Your store keeps access through ${new Date(row.current_period_end).toLocaleDateString('en-NG')}. Update billing before then to keep using QuickPOS.`
            : 'Open QuickPOS billing to choose a plan and restore access.',
        });
      }
    } else if (type?.includes('cancel')) {
      await query(
        `UPDATE store_subscriptions
         SET status = 'cancelled', cancel_at_period_end = true, last_verified_at = NOW(), updated_at = NOW()
         WHERE provider = 'flutterwave' AND provider_subscription_id = $1`,
        [String(data.id || data.subscription_id || '')]
      );
    }
    await finishWebhook(event.id, 'processed');
    return res.sendStatus(200);
  } catch (error) {
    if (error.code === 'NOT_QUICKPOS_PAYMENT') return forgetWebhook('flutterwave', req, res, event.id);
    logger.error('Flutterwave webhook failed', { error: error.message });
    await finishWebhook(event.id, 'failed', error.message);
    return res.sendStatus(500);
  }
});

router.use(authenticate);

router.get('/status', async (req, res, next) => {
  try {
    const subscription = await getStoreSubscription(req.user.store_id);
    const activationEligible = await initialActivationEligible(req.user.store_id, subscription);
    res.json({ subscription, initial_activation_eligible: activationEligible });
  } catch (error) {
    next(error);
  }
});

router.post('/confirm', authorize('admin'), async (req, res, next) => {
  try {
    const parsed = paymentConfirmationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0] ? validationMessage(parsed.error.issues[0]) : 'Provide a valid payment reference',
      });
    }

    const {
      provider,
      reference,
      transaction_id: transactionId,
    } = parsed.data;
    const transactionResult = await query(
      `SELECT id, status
       FROM billing_transactions
       WHERE store_id = $1 AND provider = $2 AND provider_reference = $3`,
      [req.user.store_id, provider, reference]
    );
    const transaction = transactionResult.rows[0];
    if (!transaction) {
      return res.status(404).json({ error: 'Payment reference was not created for this store' });
    }
    if (['success', 'paid_duplicate'].includes(transaction.status)) {
      return res.json({
        confirmed: transaction.status === 'success',
        duplicate_review: transaction.status === 'paid_duplicate',
        subscription: await getStoreSubscription(req.user.store_id),
      });
    }

    let verified;
    try {
      verified = await verifyProviderTransaction(provider, reference, transactionId);
    } catch (error) {
      if (error.code === 'PAYMENT_NOT_COMPLETE') {
        if (error.paymentFailed) return res.json({ confirmed: false, failed: true });
        return res.status(202).json({ confirmed: false, pending: true });
      }
      throw error;
    }
    if (verified.reference !== reference) {
      return res.status(400).json({ error: 'Verified payment reference does not match this checkout' });
    }

    const subscription = await activateVerifiedPayment(provider, verified);
    const updated = await query(
      'SELECT status FROM billing_transactions WHERE id = $1',
      [transaction.id]
    );
    res.json({
      confirmed: updated.rows[0]?.status === 'success',
      duplicate_review: updated.rows[0]?.status === 'paid_duplicate',
      subscription,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/checkout', authorize('admin'), async (req, res, next) => {
  try {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0] ? validationMessage(parsed.error.issues[0]) : 'Choose a valid provider and plan',
      });
    }

    const {
      provider,
      plan_code: planCode,
      currency: requestedCurrency,
      locale,
      time_zone: timeZone,
      country,
    } = parsed.data;
    const plan = await getPlan(planCode);
    const subscription = await getStoreSubscription(req.user.store_id);
    const providers = getProviderAvailability(config);
    if (!plan) return res.status(404).json({ error: 'Plan not found' });

    // A store is activated only once its details are complete: they print on
    // receipts and staff ID cards.
    const storeRow = (await query('SELECT * FROM stores WHERE id = $1', [req.user.store_id])).rows[0];
    const missing = missingStoreDetails(storeRow);
    if (missing.length) {
      return res.status(409).json({
        error: storeProfileMessage(missing, subscription.activation_required ? 'activate QuickPOS' : 'renew QuickPOS'),
        code: 'STORE_PROFILE_INCOMPLETE',
        missing,
      });
    }
    if (!providers[provider].plans[planCode]) {
      return res.status(503).json({
        error: `${provider === 'paystack' ? 'Paystack' : 'Flutterwave'} checkout is not configured for this plan`,
        code: 'PAYMENT_PROVIDER_UNAVAILABLE',
      });
    }
    // A new store can start with any plan: the one-time 5-month activation or a
    // monthly, quarterly or yearly plan. The 5-month activation is only for a
    // store's first payment.
    const activationEligible = await initialActivationEligible(req.user.store_id, subscription);
    if (planCode === 'activation_5m' && !activationEligible) {
      return res.status(403).json({
        error: 'Initial activation has already been completed for this store',
        code: 'INITIAL_ACTIVATION_ALREADY_PAID',
      });
    }
    const currentEnd = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    if (
      plan.recurring &&
      subscription.can_write &&
      currentEnd?.getTime() > Date.now() &&
      subscription.provider
    ) {
      return res.status(409).json({
        error: subscription.plan_code === planCode && subscription.provider === provider
          ? 'This recurring plan is already active'
          : `Plan or provider changes can begin after ${currentEnd.toLocaleDateString('en-NG')}. No prorated change was made.`,
        code: 'PLAN_CHANGE_AFTER_CURRENT_TERM',
        available_after: currentEnd.toISOString(),
      });
    }
    const billingLocation = billingLocationForRequest(req, {
      country,
      timeZone,
      locale,
    });
    const requiredCurrency = billingCurrencyForLocation(billingLocation);
    const checkoutCurrency = preferredCurrencyForRequest(
      config,
      provider,
      plan,
      requestedCurrency,
      billingLocation.locale,
      billingLocation
    );
    if (!checkoutCurrency) {
      return res.status(503).json({
        error: requiredCurrency === 'USD'
          ? `USD checkout is not configured for this ${provider} plan. Choose another provider or contact support.`
          : `NGN checkout is not configured for this ${provider} plan. Choose another provider or contact support.`,
        code: requiredCurrency === 'USD'
          ? 'USD_PAYMENT_NOT_CONFIGURED'
          : 'NGN_PAYMENT_NOT_CONFIGURED',
      });
    }
    const checkoutAmount = checkoutAmountForPlan(plan, checkoutCurrency, config.billingCurrencies.prices);
    if (checkoutAmount == null) {
      return res.status(503).json({
        error: `${checkoutCurrency} pricing is not configured for this plan`,
        code: 'PAYMENT_CURRENCY_UNAVAILABLE',
      });
    }
    if (requestedCurrency && requestedCurrency !== checkoutCurrency) {
      logger.info('Checkout currency was set by the customer billing market', {
        requestedCurrency,
        checkoutCurrency,
        provider,
        planCode,
      });
    }

    if (plan.recurring && !providerPlanId(provider, planCode, checkoutCurrency)) {
      return res.status(503).json({ error: `${provider} is not configured for this plan yet` });
    }

    const identity = await getBillingIdentity(req.user.store_id);
    if (!identity?.email) return res.status(400).json({ error: 'Add a store owner email before checkout' });
    const returnUrl = new URL(config.billing.checkoutReturnUrl);
    returnUrl.hash = '';
    returnUrl.searchParams.set('payment_return', '1');
    const reference = `QP-${req.user.store_id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const metadata = {
      source: 'quickpos',
      store_id: req.user.store_id,
      plan_code: planCode,
      reference,
      currency: checkoutCurrency,
      amount: checkoutAmount,
      base_price_ngn: Number(plan.price_ngn),
      legal_acknowledgement: {
        terms_version: LEGAL_DOCUMENT_VERSIONS.terms,
        refund_version: LEGAL_DOCUMENT_VERSIONS.refund,
        acknowledged_at: new Date().toISOString(),
      },
    };
    await recordLegalAcceptances({ query }, {
      userId: req.user.id,
      storeId: req.user.store_id,
      documents: ['terms', 'refund'],
      context: 'checkout',
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    await query(
      `INSERT INTO billing_transactions
       (store_id, provider, provider_reference, plan_code, amount_ngn, currency, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [req.user.store_id, provider, reference, planCode, Math.round(checkoutAmount), checkoutCurrency, metadata]
    );

    let authorizationUrl;
    if (provider === 'paystack') {
      const cancelUrl = new URL(returnUrl);
      cancelUrl.searchParams.set('status', 'cancelled');
      const payload = {
        email: identity.email,
        amount: Math.round(Number(checkoutAmount) * 100),
        currency: checkoutCurrency,
        reference,
        callback_url: returnUrl.href,
        metadata: { ...metadata, cancel_action: cancelUrl.href },
      };
      if (plan.recurring) payload.plan = providerPlanId(provider, planCode, checkoutCurrency);
      let response;
      try {
        response = await axios.post('https://api.paystack.co/transaction/initialize', payload, {
          headers: { Authorization: `Bearer ${config.paystack.secretKey}` },
        });
      } catch (error) {
        throw providerError(error, 'Paystack');
      }
      authorizationUrl = response.data?.data?.authorization_url;
    } else {
      const payload = {
        tx_ref: reference,
        amount: Number(checkoutAmount),
        currency: checkoutCurrency,
        redirect_url: returnUrl.href,
        customer: { email: identity.email, name: identity.name },
        customizations: { title: 'QuickPOS subscription', description: `${plan.name} plan` },
        meta: metadata,
      };
      if (plan.recurring) payload.payment_plan = Number(providerPlanId(provider, planCode, checkoutCurrency));
      let response;
      try {
        response = await axios.post('https://api.flutterwave.com/v3/payments', payload, {
          headers: { Authorization: `Bearer ${config.flutterwave.secretKey}` },
        });
      } catch (error) {
        throw providerError(error, 'Flutterwave');
      }
      authorizationUrl = response.data?.data?.link;
    }

    if (!authorizationUrl) throw new Error(`${provider} did not return a checkout URL`);
    res.status(201).json({
      authorization_url: authorizationUrl,
      reference,
      provider,
      plan_code: planCode,
      currency: checkoutCurrency,
      amount: checkoutAmount,
      currency_notice: currencyDisclosure(checkoutCurrency, requestedCurrency),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/cancel', authorize('admin'), async (req, res, next) => {
  try {
    const subscriptionResult = await query(
      `SELECT ss.*, sp.recurring
       FROM store_subscriptions ss
       LEFT JOIN subscription_plans sp ON sp.code = ss.plan_code
       WHERE ss.store_id = $1`,
      [req.user.store_id]
    );
    const subscription = subscriptionResult.rows[0];
    if (!subscription || !subscription.provider) {
      return res.status(400).json({ error: 'There is no recurring subscription to cancel' });
    }
    if (!subscription.recurring) {
      return res.status(400).json({ error: 'This plan does not renew automatically' });
    }
    if (!subscription.provider_subscription_id) {
      return res.status(409).json({
        error: 'The provider is still creating this subscription. Try cancelling again in a few minutes.',
        code: 'SUBSCRIPTION_PROVIDER_PENDING',
      });
    }

    if (subscription.provider === 'paystack') {
      try {
        await axios.post(
          'https://api.paystack.co/subscription/disable',
          {
            code: subscription.provider_subscription_id,
            token: subscription.provider_email_token,
          },
          { headers: { Authorization: `Bearer ${config.paystack.secretKey}` } }
        );
      } catch (error) {
        throw providerError(error, 'Paystack', 'Subscription cancellation failed');
      }
    } else if (subscription.provider === 'flutterwave') {
      try {
        await axios.put(
          `https://api.flutterwave.com/v3/subscriptions/${encodeURIComponent(subscription.provider_subscription_id)}/cancel`,
          {},
          { headers: { Authorization: `Bearer ${config.flutterwave.secretKey}` } }
        );
      } catch (error) {
        throw providerError(error, 'Flutterwave', 'Subscription cancellation failed');
      }
    }

    await query(
      `UPDATE store_subscriptions
       SET status = 'cancelled', cancel_at_period_end = true, last_verified_at = NOW(), updated_at = NOW()
       WHERE store_id = $1`,
      [req.user.store_id]
    );
    const identity = await getBillingIdentity(req.user.store_id);
    await sendBillingEmail({
      storeId: req.user.store_id,
      to: identity?.email,
      type: 'subscription_cancelled',
      key: subscription.current_period_end || new Date().toISOString().slice(0, 10),
      subject: 'QuickPOS renewal cancelled',
      heading: 'Automatic renewal is cancelled',
      body: subscription.current_period_end
        ? `Your store keeps access through ${new Date(subscription.current_period_end).toLocaleDateString('en-NG')}.`
        : 'Your store will not be charged again.',
    });
    res.json({ subscription: await getStoreSubscription(req.user.store_id) });
  } catch (error) {
    next(error);
  }
});

router.get('/transactions', authorize('admin'), async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, provider, provider_reference, provider_transaction_id, plan_code,
              amount_ngn, currency, status, paid_at, created_at
       FROM billing_transactions
       WHERE store_id = $1 AND status = 'success'
       ORDER BY COALESCE(paid_at, created_at) DESC LIMIT 100`,
      [req.user.store_id]
    );
    res.json({ transactions: result.rows });
  } catch (error) {
    next(error);
  }
});

router.get('/audit', authorize('admin'), async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, action, new_values, created_at
       FROM audit_logs
       WHERE store_id = $1 AND entity_type = 'subscription'
       ORDER BY created_at DESC LIMIT 100`,
      [req.user.store_id]
    );
    res.json({ events: result.rows });
  } catch (error) {
    next(error);
  }
});

export default router;
