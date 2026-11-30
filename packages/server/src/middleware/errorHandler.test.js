import { beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';

const logged = [];
vi.doMock('../config/logger.js', () => ({
  default: {
    log: (level, message, meta) => logged.push({ level, message, meta }),
    info: (message, meta) => logged.push({ level: 'info', message, meta }),
    warn: (message, meta) => logged.push({ level: 'warn', message, meta }),
  },
}));

const { errorHandler, maskDirectErrorResponses, notFound } = await import('./errorHandler.js');
const { default: clientErrorsRouter } = await import('../modules/client-errors/router.js');

async function request(throwError, { method = 'GET', path = '/boom?token=secret', body } = {}) {
  const app = express();
  app.use(maskDirectErrorResponses);
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 7, store_id: 4 }; next(); });
  app.use('/api/v1/client-errors', clientErrorsRouter);
  app.get('/locked', (_req, res) => res.status(402).json({
    error: 'Internal activation details', code: 'SUBSCRIPTION_EXPIRED', subscription: { can_write: false },
  }));
  app.all('/boom', () => { throw throwError(); });
  app.use(notFound);
  app.use(errorHandler);
  const server = await new Promise((resolve) => { const created = app.listen(0, () => resolve(created)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'test-agent' },
      body,
    });
    return { status: response.status, header: response.headers.get('x-error-id'), body: await response.json() };
  } finally {
    server.close();
  }
}

beforeEach(() => { logged.length = 0; });

describe('error messages people see', () => {
  test('an unexpected failure shows a generic message with an error ID and logs the full error', async () => {
    const response = await request(() => new Error('relation "orders" does not exist'));
    expect(response.status).toBe(500);
    expect(response.body.error_id).toMatch(/^E-[0-9A-F]{8}$/);
    expect(response.body.error).toBe(`Something went wrong on our side. Please try again. Error ID: ${response.body.error_id}`);
    expect(JSON.stringify(response.body)).not.toContain('relation');
    expect(response.header).toBe(response.body.error_id);

    const [entry] = logged;
    expect(entry.level).toBe('error');
    expect(entry.meta).toMatchObject({
      errorId: response.body.error_id,
      status: 500,
      error: 'relation "orders" does not exist',
      method: 'GET',
      path: '/boom',
      userId: 7,
      storeId: 4,
    });
    expect(entry.meta.stack).toContain('relation "orders" does not exist');
  });

  test('a client error from a library is masked too', async () => {
    const response = await request(() => Object.assign(new Error('Invalid key sk_live_123 for merchant'), { statusCode: 400 }));
    expect(response.status).toBe(400);
    expect(response.body.error).toBe(`This request could not be completed. Please check it and try again. Error ID: ${response.body.error_id}`);
    expect(logged[0].level).toBe('warn');
    expect(logged[0].meta.error).toBe('Invalid key [payment key removed] for merchant');
  });

  test('wording written for people is shown, with the ID alongside', async () => {
    const response = await request(() => Object.assign(new Error('internal detail'), {
      statusCode: 409,
      code: 'PAYMENT_NOT_COMPLETE',
      publicMessage: 'The payment is not complete yet.',
    }));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: `The payment is not complete yet. Error ID: ${response.body.error_id}`,
      code: 'PAYMENT_NOT_COMPLETE',
      error_id: response.body.error_id,
    });
    expect(logged[0].meta.error).toBe('internal detail');
  });

  test('direct failures receive a reference while keeping the subscription controls', async () => {
    const response = await request(() => null, { path: '/locked' });
    expect(response.body).toMatchObject({ code: 'SUBSCRIPTION_EXPIRED', subscription: { can_write: false } });
    expect(response.body.error).toContain(response.header);
    expect(response.body.error).not.toContain('Internal activation');
    expect(logged[0].meta).toMatchObject({ errorId: response.header, error: 'Internal activation details' });
  });

  test('known database and request problems get a clear generic message', async () => {
    const duplicate = await request(() => Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), { code: '23505' }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatch(/^This record already exists\. Error ID: E-/);
    expect(duplicate.body.error).not.toContain('users_email_key');

    const badJson = await request(() => null, { method: 'POST', path: '/boom', body: '{"broken": ' });
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toMatch(/^The request could not be read\. Error ID: E-/);
  });

  test('payment provider details stay in the logs', async () => {
    const providerFailure = Object.assign(new Error('Request failed with status code 401'), {
      response: { status: 401, data: { message: 'Invalid key' } },
      config: { headers: { Authorization: 'Bearer sk_live_secret' } },
    });
    const response = await request(() => providerFailure);
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain('Invalid key');
    expect(logged[0].meta.provider).toEqual({ status: 401, data: '{"message":"Invalid key"}' });
    expect(JSON.stringify(logged[0].meta)).not.toContain('sk_live_secret');
  });

  test('the query string is never logged', async () => {
    await request(() => new Error('boom'));
    expect(logged[0].meta.path).toBe('/boom');
    expect(JSON.stringify(logged[0].meta)).not.toContain('token=secret');
  });

  test('an unknown address gets a generic message with an ID', async () => {
    const response = await request(() => null, { path: '/api/v1/nope' });
    expect(response.status).toBe(404);
    expect(response.body.error).toBe(`This address was not found. Error ID: ${response.body.error_id}`);
    expect(logged[0]).toMatchObject({ level: 'info', meta: { path: '/api/v1/nope' } });
  });
});

describe('errors reported by the apps', () => {
  test('the full error is logged under the ID the app showed', async () => {
    const response = await request(() => null, {
      method: 'POST',
      path: '/api/v1/client-errors',
      body: JSON.stringify({
        error_id: 'C-1A2B3C4D',
        app: 'pos',
        name: 'TypeError',
        message: "Cannot read properties of undefined (reading 'map')",
        stack: 'TypeError: Cannot read properties...\n at renderOrders (orders.js:10:5)',
        page: '/#/orders?reset=secret',
        release: '1.4.0',
      }),
    });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ error_id: 'C-1A2B3C4D' });
    expect(logged[0]).toMatchObject({
      level: 'warn',
      message: 'App error',
      meta: {
        errorId: 'C-1A2B3C4D',
        app: 'pos',
        name: 'TypeError',
        error: "Cannot read properties of undefined (reading 'map')",
        page: '/#/orders',
        release: '1.4.0',
        userAgent: 'test-agent',
      },
    });
  });

  test('an invalid ID or app is replaced, and long fields are cut', async () => {
    const response = await request(() => null, {
      method: 'POST',
      path: '/api/v1/client-errors',
      body: JSON.stringify({ error_id: 'DROP TABLE', app: 'evil', message: 'x'.repeat(5000) }),
    });
    expect(response.body.error_id).toMatch(/^C-[0-9A-F]{8}$/);
    expect(logged[0].meta.app).toBe('unknown');
    expect(logged[0].meta.error).toHaveLength(500);
  });
});
