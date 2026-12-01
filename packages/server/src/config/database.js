import pg from 'pg';
import config from './index.js';
import logger from './logger.js';
import { redactErrorDetails } from '../utils/errors.js';
import { runsOnCloudflare, workerRuntime } from './runtime.js';

const { Pool } = pg;

function createPool(connectionString) {
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
  });

  pool.on('error', (err) => {
    if (pool.ending && err.message === 'Stream was cancelled.') return;
    logger.error('Unexpected database pool error', {
      code: err.code, error: redactErrorDetails(err.message),
    });
  });
  return pool;
}

const pool = runsOnCloudflare ? null : createPool(config.db.connectionString);

function currentPool() {
  const runtime = workerRuntime();
  if (!runtime) {
    if (pool) return pool;
    throw new Error('Database request has no Worker context');
  }

  if (!runtime.pool) {
    const connectionString = runtime.env.HYPERDRIVE?.connectionString ||
      (config.db.source !== 'local-default' ? config.db.connectionString : null);
    if (!connectionString) throw new Error('Worker database connection is missing');
    // Workers cannot reuse sockets opened in another request.
    runtime.pool = createPool(connectionString);
  }
  return runtime.pool;
}

export const databaseSource = () => workerRuntime()?.env.HYPERDRIVE ? 'HYPERDRIVE' : config.db.source;
export const query = (text, params) => currentPool().query(text, params);
export const getClient = () => currentPool().connect();

export async function closeWorkerDatabase() {
  await workerRuntime()?.pool?.end();
}

export default pool;
