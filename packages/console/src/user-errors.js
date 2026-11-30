// Copy of packages/shared/src/user-errors.js. The console deploys from its own
// folder with the Vercel CLI, so it cannot import the shared package; keep the
// two files the same.
// What people see when something fails in the POS app, the console or the
// website, and the report that sends the full error to the server logs.
//
// Messages written for people are shown as they are: the server's own messages
// (already masked there) and errors QuickPOS code throws on purpose. Errors from
// the browser or JavaScript itself (TypeError, ReferenceError, DOMException...)
// carry internals, so people see a generic message with an error ID instead and
// the full error is logged under that ID.

export const NETWORK_MESSAGE = 'Can’t reach QuickPOS right now. Check your internet connection and try again.';
export const TIMEOUT_MESSAGE = 'QuickPOS took too long to respond. Please try again.';
const GENERIC_MESSAGE = 'Something went wrong. Please try again.';
const MAX_REPORTS_PER_PAGE = 10;

const builtInErrorTypes = [TypeError, ReferenceError, SyntaxError, RangeError, URIError, EvalError]
  .concat(typeof AggregateError === 'function' ? [AggregateError] : []);

export function createClientErrorId() {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return `C-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export function isNetworkFailure(error) {
  return error instanceof TypeError
    && /failed to fetch|networkerror|load failed|network request failed/i.test(String(error.message));
}

function isTimeout(error) {
  return ['AbortError', 'TimeoutError'].includes(error?.name);
}

// Errors from the browser or JavaScript itself, or values that are not errors at all.
function isInternalError(error) {
  if (!(error instanceof Error)) return true;
  if (typeof DOMException === 'function' && error instanceof DOMException) return true;
  return builtInErrorTypes.some((Type) => error instanceof Type);
}

export function hasUserFacingMessage(error) {
  return !isInternalError(error) && Boolean(String(error.message || '').trim());
}

function currentPage() {
  const { location } = globalThis;
  if (!location) return '';
  // Drop query strings: hash routes can carry reset tokens.
  return `${location.pathname}${String(location.hash || '').split('?')[0]}`.slice(0, 300);
}

export function createErrorReporter({ app, endpoint, send = globalThis.fetch?.bind(globalThis) }) {
  let reports = 0;

  function report(error, errorId = createClientErrorId()) {
    if (!endpoint || !send || reports >= MAX_REPORTS_PER_PAGE) return errorId;
    reports += 1;
    try {
      Promise.resolve(send(endpoint, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error_id: errorId,
          app,
          name: String(error?.name || typeof error).slice(0, 80),
          message: String(error?.message ?? error).slice(0, 500),
          stack: String(error?.stack || '').slice(0, 4000),
          page: currentPage(),
        }),
      })).catch(() => {});
    } catch {
      // Reporting must never break the page.
    }
    return errorId;
  }

  // The text to show for an error. `fallback` is the screen's own wording for
  // the failed action, used when the error's message cannot be shown.
  function errorText(error, fallback = GENERIC_MESSAGE) {
    if (isNetworkFailure(error)) return NETWORK_MESSAGE;
    if (isTimeout(error)) return TIMEOUT_MESSAGE;
    if (!isInternalError(error)) return String(error.message || '').trim() || fallback;
    const errorId = report(error);
    const lead = String(fallback || GENERIC_MESSAGE).trim().replace(/[.!]?$/, '.');
    return `${lead} If it keeps happening, contact support with error ID ${errorId}`;
  }

  // Crashes nobody caught: log them, but only those from QuickPOS's own code,
  // not from browser extensions or ad scripts.
  function watchUncaughtErrors(target = globalThis) {
    if (!target?.addEventListener) return;
    const ownOrigin = globalThis.location?.origin || '';
    target.addEventListener('error', (event) => {
      if (ownOrigin && event.filename && !event.filename.startsWith(ownOrigin)) return;
      report(event.error || event.message);
    });
    target.addEventListener('unhandledrejection', (event) => {
      const stack = String(event.reason?.stack || '');
      if (ownOrigin && stack && !stack.includes(ownOrigin)) return;
      report(event.reason);
    });
  }

  return { errorText, report, watchUncaughtErrors };
}
