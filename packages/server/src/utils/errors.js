import crypto from 'crypto';

// A short ID a person can quote to support. The full error is logged under it.
export function createErrorId(prefix = 'E') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

// Marks an error whose message was written for people, so it may be shown to
// them. Every other error is replaced by a generic message and an error ID.
export function withPublicMessage(error, message = error.message) {
  error.publicMessage = message;
  return error;
}

export function requestPath(req) {
  // Never log the query string: it can carry reset tokens or other secrets.
  return String(req.originalUrl || req.url || '').split('?')[0].slice(0, 300);
}
