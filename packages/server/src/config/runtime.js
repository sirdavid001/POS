import { AsyncLocalStorage } from 'node:async_hooks';
import { ipKeyGenerator } from 'express-rate-limit';

export const runsOnCloudflare = process.env.QUICKPOS_RUNTIME === 'cloudflare';
export const runsOnVercel = process.env.VERCEL === '1';

const context = new AsyncLocalStorage();

export const workerRuntime = () => context.getStore();

export function withWorkerRuntime(env, execution, handler) {
  return context.run({ env, execution }, handler);
}

export const workerRateLimit = runsOnCloudflare ? {
  keyGenerator: (req) => ipKeyGenerator(req.get('cf-connecting-ip') || req.ip || '127.0.0.1'),
} : {};
