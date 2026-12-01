import logger from '../config/logger.js';
import { createErrorId, redactErrorDetails, requestPath } from '../utils/errors.js';

const SERVER_PROBLEM = 'Something went wrong on our side. Please try again.';
const REQUEST_PROBLEM = 'This request could not be completed. Please check it and try again.';
const RATE_LIMITED = 'Too many attempts. Please wait and try again.';

// Text that reads like code, a database or a network library rather than a
// sentence written for people.
const TECHNICAL_TEXT = new RegExp([
  String.raw`\bselect\b.+\bfrom\b`, String.raw`\binsert into\b`, String.raw`\bupdate\s+\w+\s+set\b`, String.raw`\bdelete from\b`,
  String.raw`\b(?:relation|column|constraint|table) "`, String.raw`\bviolates\b`, String.raw`\bduplicate key\b`,
  String.raw`\bsyntax error\b`, String.raw`\bsql\b`, String.raw`\bpostgres`, String.raw`\bE(?:CONN\w+|TIMEDOUT|NOTFOUND|AI_AGAIN)\b`,
  String.raw`\b(?:Type|Reference|Range|Syntax)Error\b`, String.raw`\bundefined\b`, String.raw`\bnull\b`, String.raw`\bNaN\b`,
  String.raw`\bjwt\b`, String.raw`\bbearer\b`, String.raw`\bsk_(?:live|test)`, String.raw`\bstatus code \d{3}\b`,
  String.raw`https?://`, String.raw`\.[cm]?[jt]s:\d+`, String.raw`[{}<>\x60\r\n\t]`,
].join('|'), 'i');

function sentence(text) {
  return /[.!?)]$/.test(text) ? text : `${text}.`;
}

// A message a route wrote for people, or null when it could carry internals.
function messageForPeople(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 300 || TECHNICAL_TEXT.test(text)) return null;
  return sentence(text);
}

// Routes answer failures directly with res.status(...).json(...). Every one
// gets an error ID and is logged in full. A 4xx message written for people
// (a wrong password, an email already in use, missing store details) is shown
// with the ID; server failures and anything technical show a generic message.
export function maskDirectErrorResponses(req, res, next) {
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400 || !body || typeof body !== 'object' || Array.isArray(body) || body.error_id) return send(body);
    const { error, message, details, errors, stack, ...fields } = body;
    const errorId = createErrorId();
    const status = res.statusCode;
    logger.log(status >= 500 ? 'error' : 'warn', 'Request failed', {
      errorId, status, method: req.method, path: requestPath(req), code: fields.code,
      error: redactErrorDetails(error || message),
      stack: redactErrorDetails(stack),
      details: redactErrorDetails(JSON.stringify(details ?? errors)),
    });
    res.set('X-Error-Id', errorId);
    const description = status === 429 ? RATE_LIMITED
      : status >= 500 ? SERVER_PROBLEM
        : messageForPeople(error ?? message) || REQUEST_PROBLEM;
    return send({ ...fields, error: `${description} Error ID: ${errorId}`, error_id: errorId });
  };
  next();
}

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
  return { status: err.response.status, data: redactErrorDetails(data, 2000) };
}

// Every error gets an ID. People see only wording written for them, or a
// generic message with the ID; the full error goes to the logs under that ID.
export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const errorId = createErrorId();
  const known = knownError(err);
  const rawStatus = Number(err.statusCode || err.status);
  const status = known?.status || (rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500);
  const publicMessage = typeof err.publicMessage === 'string' && err.publicMessage ? err.publicMessage : null;

  logger.log(status >= 500 ? 'error' : 'warn', 'Request failed', {
    errorId,
    status,
    code: err.code,
    error: redactErrorDetails(err.message),
    stack: redactErrorDetails(err.stack),
    cause: redactErrorDetails(err.cause?.message),
    provider: providerDetails(err),
    method: req.method,
    path: requestPath(req),
    userId: req.user?.id,
    storeId: req.user?.store_id,
  });

  res.set('X-Error-Id', errorId);
  if (publicMessage) {
    return res.status(status).json({
      error: `${publicMessage} Error ID: ${errorId}`,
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
