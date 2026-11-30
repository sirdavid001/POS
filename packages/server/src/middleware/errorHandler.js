import logger from '../config/logger.js';
import { createErrorId, requestPath } from '../utils/errors.js';

const SERVER_PROBLEM = 'Something went wrong on our side. Please try again.';
const REQUEST_PROBLEM = 'This request could not be completed. Please check it and try again.';

// Errors with a well-known cause get a clearer, still generic, message.
function knownError(err) {
  if (err.code === '23505') return { status: 409, message: 'This record already exists.' };
  if (err.code === '23503') return { status: 400, message: 'A linked record could not be found.' };
  if (err.type === 'entity.parse.failed') return { status: 400, message: 'The request could not be read.' };
  if (err.type === 'entity.too.large') return { status: 413, message: 'The request is too large.' };
  return null;
}

function providerDetails(err) {
  if (!err.response) return undefined;
  let data;
  try {
    data = JSON.stringify(err.response.data).slice(0, 2000);
  } catch {
    data = String(err.response.data).slice(0, 2000);
  }
  return { status: err.response.status, data };
}

// Every error gets an ID. People see only wording written for them, or a
// generic message with the ID; the full error goes to the logs under that ID.
export const errorHandler = (err, req, res, _next) => {
  const errorId = createErrorId();
  const known = knownError(err);
  const rawStatus = Number(err.statusCode || err.status);
  const status = known?.status || (rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500);
  const publicMessage = typeof err.publicMessage === 'string' && err.publicMessage ? err.publicMessage : null;

  logger.log(status >= 500 ? 'error' : 'warn', 'Request failed', {
    errorId,
    status,
    code: err.code,
    error: err.message,
    stack: err.stack,
    cause: err.cause?.message,
    provider: providerDetails(err),
    method: req.method,
    path: requestPath(req),
    userId: req.user?.id,
    storeId: req.user?.store_id,
  });

  res.set('X-Error-Id', errorId);
  if (publicMessage) {
    return res.status(status).json({
      error: publicMessage,
      ...(err.code ? { code: err.code } : {}),
      error_id: errorId,
    });
  }
  const message = known?.message || (status >= 500 ? SERVER_PROBLEM : REQUEST_PROBLEM);
  return res.status(status).json({ error: `${message} Error ID: ${errorId}`, error_id: errorId });
};

export const notFound = (req, res) => {
  const errorId = createErrorId();
  logger.info('Route not found', { errorId, method: req.method, path: requestPath(req) });
  res.set('X-Error-Id', errorId);
  res.status(404).json({ error: `This address was not found. Error ID: ${errorId}`, error_id: errorId });
};
