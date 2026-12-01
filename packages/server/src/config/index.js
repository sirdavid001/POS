import dotenv from 'dotenv';
import { runsOnCloudflare, runsOnVercel } from './runtime.js';
import {
  QUICKPOS_RELEASE_MANIFEST_URL,
  QUICKPOS_WEB_APP_URL,
  emailDomain,
  isQuickposEmail,
  quickposUrl,
} from '../../../shared/src/urls.js';
import { QUICKPOS_GITHUB_LATEST_URL } from '../../../shared/src/releases.js';
import {
  getDefaultProviderCurrencies,
  parseCurrencyPlanIds,
  parseCurrencyPrices,
} from '../modules/billing/currency.js';
// Load .env for local development; Vercel injects env vars directly
if (!runsOnCloudflare && !runsOnVercel) {
  dotenv.config({ path: '../../.env' });
}

function normalizeDatabaseUrl(value) {
  const url = new URL(value);
  const sslMode = url.searchParams.get('sslmode');
  if (
    ['prefer', 'require', 'verify-ca'].includes(sslMode) &&
    url.searchParams.get('uselibpqcompat') !== 'true'
  ) {
    url.searchParams.set('sslmode', 'verify-full');
  }
  return url.toString();
}

function buildDatabaseConfig() {
  const connectionStringEnvVars = [
    ['DATABASE_URL', process.env.DATABASE_URL],
    ['POSTGRES_URL', process.env.POSTGRES_URL],
    ['DATABASE_URL_UNPOOLED', process.env.DATABASE_URL_UNPOOLED],
    ['POSTGRES_URL_NON_POOLING', process.env.POSTGRES_URL_NON_POOLING],
  ];

  for (const [source, value] of connectionStringEnvVars) {
    if (value) {
      return { connectionString: normalizeDatabaseUrl(value), source };
    }
  }

  const host = process.env.POSTGRES_HOST || process.env.PGHOST;
  const port = process.env.POSTGRES_PORT || process.env.PGPORT || '5432';
  const user = process.env.POSTGRES_USER || process.env.PGUSER;
  const password = process.env.POSTGRES_PASSWORD || process.env.PGPASSWORD;
  const database = process.env.POSTGRES_DATABASE || process.env.PGDATABASE;

  if (host && user && password && database) {
    const url = new URL(`postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`);
    const needsSsl =
      host.includes('neon.tech') ||
      host.includes('vercel-storage.com') ||
      process.env.NODE_ENV === 'production';

    if (needsSsl) {
      url.searchParams.set('sslmode', 'verify-full');
    }

    return {
      connectionString: url.toString(),
      source: host === (process.env.POSTGRES_HOST || '') ? 'POSTGRES_HOST' : 'PGHOST',
    };
  }

  return {
    connectionString: 'postgresql://pos_user:pos_password@localhost:5432/pos_db',
    source: 'local-default',
  };
}

const db = buildDatabaseConfig();
const nodeEnv = process.env.NODE_ENV || 'development';

// Links and sender addresses that reach customers use only quickpos.com.ng.
// A setting that points anywhere else, such as an old domain, is ignored in
// favour of the main-domain default.
const ignoredSettings = [];

function mainDomainUrl(name, fallback) {
  const value = String(process.env[name] || '').trim();
  if (!value) return fallback;
  const url = quickposUrl(value, '', { allowLocal: nodeEnv !== 'production' });
  if (url) return url;
  ignoredSettings.push(name);
  return fallback;
}

function mainDomainEmail(name, fallback) {
  const value = String(process.env[name] || '').trim();
  if (!value) return fallback;
  if (isQuickposEmail(value)) return value;
  ignoredSettings.push(name);
  return fallback;
}

// Support copies can go to any inbox the owner reads, but not to another
// QuickPOS domain.
function supportInbox(name, fallback) {
  const value = String(process.env[name] || '').trim();
  if (!value) return fallback;
  if (!emailDomain(value).startsWith('quickpos.') || isQuickposEmail(value)) return value;
  ignoredSettings.push(name);
  return fallback;
}

function requiredProductionSecret(value, name, developmentFallback) {
  if (value) return value;
  if (nodeEnv === 'production') {
    throw new Error(`${name} is required when NODE_ENV=production`);
  }
  return developmentFallback;
}

function parseOrigins(value) {
  return String(value || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const corsOrigins = parseOrigins(
  process.env.CORS_ORIGIN ||
  (nodeEnv === 'production'
    ? ''
    : 'http://localhost:5173,http://localhost,https://localhost,capacitor://localhost,null')
);
if (runsOnCloudflare || runsOnVercel) corsOrigins.push(QUICKPOS_WEB_APP_URL);

const config = {
  port: process.env.PORT || 3001,
  nodeEnv,
  corsOrigins,
  db,

  jwt: {
    secret: requiredProductionSecret(
      process.env.JWT_SECRET,
      'JWT_SECRET',
      'dev-secret-change-me'
    ),
    expiry: process.env.JWT_EXPIRY || '15m',
    refreshExpiry: process.env.JWT_REFRESH_EXPIRY || '7d',
  },

  paystack: {
    secretKey: process.env.PAYSTACK_SECRET_KEY || '',
    publicKey: process.env.PAYSTACK_PUBLIC_KEY || '',
    plans: {
      monthly: process.env.PAYSTACK_PLAN_MONTHLY || '',
      quarterly: process.env.PAYSTACK_PLAN_QUARTERLY || '',
      yearly: process.env.PAYSTACK_PLAN_YEARLY || '',
    },
    plansByCurrency: parseCurrencyPlanIds('PAYSTACK'),
  },

  flutterwave: {
    secretKey: process.env.FLUTTERWAVE_SECRET_KEY || '',
    publicKey: process.env.FLUTTERWAVE_PUBLIC_KEY || '',
    webhookSecret: process.env.FLUTTERWAVE_WEBHOOK_SECRET || '',
    plans: {
      monthly: process.env.FLUTTERWAVE_PLAN_MONTHLY || '',
      quarterly: process.env.FLUTTERWAVE_PLAN_QUARTERLY || '',
      yearly: process.env.FLUTTERWAVE_PLAN_YEARLY || '',
    },
    plansByCurrency: parseCurrencyPlanIds('FLUTTERWAVE'),
  },

  email: {
    resendApiKey: process.env.RESEND_API_KEY || '',
    from: mainDomainEmail('EMAIL_FROM', 'QuickPOS <support@quickpos.com.ng>'),
    welcomeFrom: mainDomainEmail('EMAIL_WELCOME_FROM', 'QuickPOS <noreply@quickpos.com.ng>'),
    replyTo: mainDomainEmail('EMAIL_REPLY_TO', 'support@quickpos.com.ng'),
    supportCopyTo: supportInbox('EMAIL_SUPPORT_COPY_TO', 'support@quickpos.com.ng'),
    appUrl: mainDomainUrl('EMAIL_APP_URL', 'https://quickpos.com.ng/account#signin'),
  },

  growth: {
    // Public review page (Trustpilot, Capterra, Google, etc.). Review requests stay off until set.
    reviewRequestUrl: process.env.REVIEW_REQUEST_URL || '',
    reviewRequestDelayDays: Math.max(1, Number(process.env.REVIEW_REQUEST_DELAY_DAYS) || 21),
  },

  auth: {
    passwordResetUrl: mainDomainUrl('PASSWORD_RESET_URL', 'https://quickpos.com.ng/account#reset-password'),
    passwordResetExpiryMinutes: Number(process.env.PASSWORD_RESET_EXPIRY_MINUTES) || 30,
  },

  billing: {
    checkoutReturnUrl: mainDomainUrl('BILLING_RETURN_URL', 'https://quickpos.com.ng/account#billing'),
    cronSecret: process.env.CRON_SECRET || '',
  },

  billingCurrencies: {
    prices: parseCurrencyPrices(process.env.BILLING_CURRENCY_PRICES),
    providerSupported: getDefaultProviderCurrencies(),
  },

  downloads: {
    manifestUrl: mainDomainUrl(
      'RELEASE_MANIFEST_URL',
      mainDomainUrl('DOWNLOADS_MANIFEST_URL', QUICKPOS_RELEASE_MANIFEST_URL),
    ),
    githubLatestReleaseUrl:
      process.env.GITHUB_LATEST_RELEASE_URL ||
      QUICKPOS_GITHUB_LATEST_URL,
    iosWebUrl: mainDomainUrl('IOS_WEB_APP_URL', QUICKPOS_WEB_APP_URL),
  },
};

if (ignoredSettings.length) {
  // Names only: the values may be private.
  console.warn(`Ignored settings that do not use quickpos.com.ng: ${ignoredSettings.join(', ')}`);
}

export default config;
