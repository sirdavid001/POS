export const QUICKPOS_DOMAIN = 'quickpos.com.ng';
export const QUICKPOS_WEBSITE_URL = 'https://quickpos.com.ng';
export const QUICKPOS_WEB_APP_URL = 'https://app.quickpos.com.ng';
export const QUICKPOS_DOWNLOADS_URL = `${QUICKPOS_WEBSITE_URL}/downloads`;
export const QUICKPOS_SIGNUP_URL = `${QUICKPOS_WEBSITE_URL}/account#create`;
export const QUICKPOS_RELEASES_ORIGIN = 'https://downloads.quickpos.com.ng';
export const QUICKPOS_RELEASE_MANIFEST_URL = `${QUICKPOS_RELEASES_ORIGIN}/latest.json`;

// QuickPOS links and email addresses use only quickpos.com.ng and its
// subdomains. Settings that point anywhere else, such as an old domain, are
// ignored in favour of the main-domain default.
function isQuickposHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === QUICKPOS_DOMAIN || host.endsWith(`.${QUICKPOS_DOMAIN}`);
}

export function isQuickposUrl(value, { allowLocal = false } = {}) {
  try {
    const { protocol, hostname } = new URL(String(value || '').trim());
    if (allowLocal && ['localhost', '127.0.0.1'].includes(hostname)) {
      return protocol === 'http:' || protocol === 'https:';
    }
    return protocol === 'https:' && isQuickposHost(hostname);
  } catch {
    return false;
  }
}

export function quickposUrl(value, fallback, options = {}) {
  const trimmed = String(value || '').trim();
  return trimmed && isQuickposUrl(trimmed, options) ? trimmed : fallback;
}

export function emailDomain(value) {
  const text = String(value || '').trim();
  const address = text.match(/<([^>]+)>/)?.[1] || text;
  const at = address.lastIndexOf('@');
  return at > 0 ? address.slice(at + 1).trim().toLowerCase() : '';
}

export function isQuickposEmail(value) {
  return isQuickposHost(emailDomain(value));
}
