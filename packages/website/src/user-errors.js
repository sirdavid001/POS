import { resolveApiBase } from '../../shared/src/api.js';
import { createErrorReporter } from '../../shared/src/user-errors.js';

// Errors people see: wording written for them, or a generic message with an
// error ID whose full error is sent to the server logs.
const API_BASE = resolveApiBase(import.meta.env.VITE_API_URL, {
  development: import.meta.env.DEV,
});

export const { errorText, watchUncaughtErrors } = createErrorReporter({
  app: 'website',
  endpoint: `${API_BASE}/client-errors`,
});
