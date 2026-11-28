import { QUICKPOS_WEB_APP_URL } from '../../shared/src/urls.js';

const DOWNLOADS_URL = 'https://quickpos.com.ng/downloads';
const LEGACY_HOST = 'quickposs.vercel.app';
const ACCOUNT_URL = 'https://quickpos.com.ng/account';
const CHECKOUT_RETURN_FIELDS = ['payment_return', 'status', 'reference', 'trxref', 'tx_ref', 'transaction_id'];

function isNativeAppShell() {
  const protocol = window.location.protocol;
  const capacitor = window.Capacitor;

  return (
    protocol === 'file:' ||
    protocol === 'capacitor:' ||
    protocol === 'ionic:' ||
    capacitor?.isNativePlatform?.() === true ||
    capacitor?.getPlatform?.() === 'android' ||
    capacitor?.getPlatform?.() === 'ios'
  );
}

function isInstalledWebApp() {
  return window.matchMedia?.('(display-mode: standalone)').matches === true
    || window.navigator.standalone === true;
}

export function canAccessInstalledApp() {
  if (import.meta.env.DEV) return true;
  return isNativeAppShell() || isInstalledWebApp();
}

export function redirectHostedEntry() {
  const url = new URL(window.location.href);
  if (![LEGACY_HOST, new URL(QUICKPOS_WEB_APP_URL).hostname].includes(url.hostname)) return false;

  const [hashPath, hashQuery] = url.hash.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(hashQuery);
  url.searchParams.forEach((value, name) => params.set(name, value));
  const hasPaymentReference = ['reference', 'trxref', 'tx_ref', 'transaction_id'].some((field) => params.has(field));
  const providerReturn = Boolean(document.referrer && /^https:\/\/checkout\.(paystack|flutterwave)\.com(?:\/|$)/.test(document.referrer));
  if (hasPaymentReference || params.has('payment_return') || url.searchParams.has('status') || providerReturn) {
    const target = new URL(ACCOUNT_URL);
    CHECKOUT_RETURN_FIELDS.forEach((field) => {
      if (params.has(field)) target.searchParams.set(field, params.get(field));
    });
    target.searchParams.set('payment_return', '1');
    target.hash = 'billing';
    window.location.replace(target.href);
    return true;
  }

  if (url.pathname.replace(/\/$/, '') === '/account' || hashPath === 'billing') {
    window.location.replace(`${ACCOUNT_URL}#billing`);
    return true;
  }
  if (url.hostname === LEGACY_HOST && !canAccessInstalledApp()) {
    window.location.replace(QUICKPOS_WEB_APP_URL);
    return true;
  }
  return false;
}

export function renderInstallRequiredPage() {
  document.title = 'Download QuickPOS';
  const app = document.getElementById('app');

  app.innerHTML = `
    <main class="install-gate">
      <section class="install-gate-panel animate-fade-in" aria-labelledby="install-gate-title">
        <div class="install-gate-brand">
          <img src="./brand/quickpos-mark.svg" alt="" width="52" height="52">
          <span>QuickPOS</span>
        </div>
        <p class="install-gate-kicker">App access required</p>
        <h1 id="install-gate-title">Download QuickPOS to continue</h1>
        <p class="install-gate-copy">
          This link is only for getting the official app. For security, the POS system opens after QuickPOS is installed on your device.
        </p>
        <div class="install-gate-device-list" aria-label="Supported installation options">
          <div><strong>Desktop</strong><span>Windows, macOS, and Linux installers</span></div>
          <div><strong>Mobile</strong><span>Android APK installer</span></div>
          <div><strong>iPhone and iPad</strong><span>In Safari, tap Share, then Add to Home Screen.</span></div>
          <div><strong>Secure access</strong><span>Sign in after installation only</span></div>
        </div>
        <div class="install-gate-actions">
          <a class="btn btn-primary btn-lg" href="${DOWNLOADS_URL}">Download app</a>
          <a class="btn btn-ghost btn-lg" href="https://quickpos.com.ng/support">Get support</a>
        </div>
      </section>
    </main>
  `;
}
