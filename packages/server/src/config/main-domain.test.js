import { afterEach, expect, test, vi } from 'vitest';

// Settings left over from an old domain must never reach
// customers: links and sender addresses fall back to quickpos.com.ng.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
});

async function loadConfig(env) {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('JWT_SECRET', 'test-secret-that-is-long-enough-for-production-use');
  vi.stubEnv('JWT_REFRESH_SECRET', 'test-refresh-secret-that-is-long-enough-for-production');
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  const { default: config } = await import('./index.js');
  return { config, warn };
}

test('old-domain links and senders fall back to the main domain', async () => {
  const { config, warn } = await loadConfig({
    BILLING_RETURN_URL: 'https://quickpos.old.example/account#billing',
    PASSWORD_RESET_URL: 'https://quickpos.old.example/account#reset-password',
    EMAIL_APP_URL: 'https://quickpos.old.example/account#signin',
    DOWNLOADS_MANIFEST_URL: 'https://downloads.quickpos.old.example/latest.json',
    EMAIL_FROM: 'QuickPOS <billing@quickpos.old.example>',
    EMAIL_REPLY_TO: 'support@quickpos.old.example',
    EMAIL_SUPPORT_COPY_TO: 'support@quickpos.old.example',
  });
  expect(config.billing.checkoutReturnUrl).toBe('https://quickpos.com.ng/account#billing');
  expect(config.auth.passwordResetUrl).toBe('https://quickpos.com.ng/account#reset-password');
  expect(config.email.appUrl).toBe('https://quickpos.com.ng/account#signin');
  expect(config.downloads.manifestUrl).toBe('https://downloads.quickpos.com.ng/latest.json');
  expect(config.email.from).toBe('QuickPOS <support@quickpos.com.ng>');
  expect(config.email.replyTo).toBe('support@quickpos.com.ng');
  expect(config.email.supportCopyTo).toBe('support@quickpos.com.ng');
  const [message] = warn.mock.calls.at(-1);
  expect(message).toContain('BILLING_RETURN_URL');
  expect(message).toContain('EMAIL_FROM');
  expect(message).not.toContain('old.example');
});

test('main-domain settings are kept', async () => {
  const { config, warn } = await loadConfig({
    BILLING_RETURN_URL: 'https://quickpos.com.ng/account?from=checkout#billing',
    EMAIL_FROM: 'QuickPOS Billing <billing@quickpos.com.ng>',
    EMAIL_SUPPORT_COPY_TO: 'owner@gmail.com',
  });
  expect(config.billing.checkoutReturnUrl).toBe('https://quickpos.com.ng/account?from=checkout#billing');
  expect(config.email.from).toBe('QuickPOS Billing <billing@quickpos.com.ng>');
  expect(config.email.supportCopyTo).toBe('owner@gmail.com');
  expect(warn).not.toHaveBeenCalled();
});
