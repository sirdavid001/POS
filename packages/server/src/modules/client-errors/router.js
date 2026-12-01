import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import logger from '../../config/logger.js';
import { runsOnCloudflare, workerRateLimit } from '../../config/runtime.js';
import { PostgresRateLimitStore } from '../../middleware/postgres-rate-limit-store.js';
import { createErrorId, redactErrorDetails } from '../../utils/errors.js';

// The POS app, the console and the website show people a generic message with
// an error ID when their own code fails, and send the full error here so it
// lands in the server logs under that ID.
const router = Router();
const APPS = new Set(['pos', 'console', 'website']);
const CLIENT_ERROR_ID = /^C-[0-9A-F]{8}$/;

function text(value, max) {
  return String(value ?? '').slice(0, max);
}

const reportLimiter = rateLimit({
  ...workerRateLimit,
  ...(runsOnCloudflare ? { store: new PostgresRateLimitStore('client-errors') } : {}),
  windowMs: 15 * 60 * 1000,
  max: 30,
  legacyHeaders: false,
  standardHeaders: 'draft-8',
  message: { error: 'Too many error reports.' },
});

router.post('/', reportLimiter, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const errorId = CLIENT_ERROR_ID.test(body.error_id) ? body.error_id : createErrorId('C');
  logger.warn('App error', {
    errorId,
    app: APPS.has(body.app) ? body.app : 'unknown',
    name: text(body.name, 80),
    error: redactErrorDetails(body.message, 500),
    stack: redactErrorDetails(body.stack),
    page: text(body.page, 300).split('?')[0],
    release: text(body.release, 40),
    userAgent: text(req.get('user-agent'), 300),
  });
  res.status(202).json({ error_id: errorId });
});

export default router;
