import { createServer } from 'node:http';
import { httpServerHandler } from 'cloudflare:node';
import { registerStdFonts } from 'pdfkit';
import Helvetica from 'pdfkit/standard-fonts/Helvetica';
import HelveticaBold from 'pdfkit/standard-fonts/HelveticaBold';
import app from './app.js';
import { closeWorkerDatabase } from './config/database.js';
import logger from './config/logger.js';
import { withWorkerRuntime } from './config/runtime.js';
import { sendActivationReminder } from './modules/auth/activation-reminder.js';

registerStdFonts(Helvetica, HelveticaBold);

const handler = httpServerHandler(createServer(app));

function run(env, ctx, action) {
  return withWorkerRuntime(env, ctx, async () => {
    try {
      return await action();
    } finally {
      ctx.waitUntil(closeWorkerDatabase());
    }
  });
}

export default {
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (env.QUICKPOS_STAGE_ONLY === 'true') {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) ||
          !['/api/health', '/api/v1/billing/plans'].includes(path)) {
        return new Response(null, { status: 404 });
      }
    }
    if (path.startsWith('/api/v1/billing/')) {
      const headers = new Headers(request.headers);
      // Billing uses Cloudflare's location, rather than forwarding a client-supplied geo header.
      headers.delete('x-vercel-ip-country');
      headers.delete('cf-ipcountry');
      if (request.cf?.country) headers.set('cf-ipcountry', request.cf.country);
      request = new Request(request, { headers });
    }
    return run(env, ctx, () => handler.fetch(request));
  },

  scheduled(_event, env, ctx) {
    if (env.QUICKPOS_SCHEDULED_JOBS_ENABLED !== 'true') return;
    return run(env, ctx, async () => {
      if (!env.CRON_SECRET) throw new Error('Worker cron credentials are missing');
      const request = new Request('https://quickpos.internal/api/v1/jobs/subscription-reminders', {
        headers: { authorization: `Bearer ${env.CRON_SECRET}` },
      });
      const response = await handler.fetch(request);
      await response.body?.cancel();
      if (!response.ok) throw new Error(`Subscription reminders failed with status ${response.status}`);
    });
  },

  queue(batch, env, ctx) {
    return run(env, ctx, async () => {
      for (const message of batch.messages) {
        const storeId = Number(message.body?.storeId);
        if (!Number.isSafeInteger(storeId) || storeId < 1) {
          logger.warn('Discarded an invalid activation reminder');
          message.ack();
          continue;
        }
        try {
          const result = await sendActivationReminder(storeId);
          if (result?.reason === 'email_not_configured') {
            message.retry({ delaySeconds: 3600 });
          } else {
            message.ack();
          }
        } catch (error) {
          logger.warn('Activation reminder will retry', { storeId, error: error.message });
          message.retry({ delaySeconds: Math.min(300, 30 * (2 ** message.attempts)) });
        }
      }
    });
  },
};
