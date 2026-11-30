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

export function redactErrorDetails(value, maxLength = 4000) {
  if (value == null) return undefined;
  return String(value).slice(0, maxLength)
    .replace(/\b(?:postgres(?:ql)?|redis):\/\/[^\s"']+/gi, '[connection details removed]')
    .replace(/\bBearer\s+[A-Za-z0-9_.~+/=-]+/gi, 'Bearer [removed]')
    .replace(/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_-]+\b/g, '[payment key removed]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[token removed]')
    .replace(/\b(password|client_secret|secret_key|access_token|refresh_?token|cashier_code|checkout_code|api[_-]?key|token|authorization_code|card_number|otp|cvv|pin)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&}]+)/gi, '$1=[removed]')
    .replace(/(https?:\/\/[^?\s"'<>#]+)[?#][^\s"'<>]+/gi, '$1')
    .replace(/(?:\/Users\/|\/home\/)[^/\s]+\//g, '[home]/');
}
