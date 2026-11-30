import dotenv from 'dotenv';
import { QUICKPOS_WEB_APP_URL, QUICKPOS_RELEASE_MANIFEST_URL } from '../../../shared/src/urls.js';
import { QUICKPOS_GITHUB_LATEST_URL } from '../../../shared/src/releases.js';
import {
  getDefaultProviderCurrencies,
  parseCurrencyPlanIds,
  parseCurrencyPrices,
} from '../modules/billing/currency.js';
// Load .env for local development; Vercel injects env vars directly
if (process.env.VERCEL !== '1') {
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
if (process.env.VERCEL === '1') corsOrigins.push(QUICKPOS_WEB_APP_URL);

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
    from: process.env.EMAIL_FROM || 'QuickPOS <support@quickpos.com.ng>',
    welcomeFrom:
      process.env.EMAIL_WELCOME_FROM || 'QuickPOS <noreply@quickpos.com.ng>',
    replyTo: process.env.EMAIL_REPLY_TO || 'support@quickpos.com.ng',
    supportCopyTo: process.env.EMAIL_SUPPORT_COPY_TO || 'support@quickpos.com.ng',
    appUrl: process.env.EMAIL_APP_URL || 'https://quickpos.com.ng/account#signin',
  },

  growth: {
    // Public review page (Trustpilot, Capterra, Google, etc.). Review requests stay off until set.
    reviewRequestUrl: process.env.REVIEW_REQUEST_URL || '',
    reviewRequestDelayDays: Math.max(1, Number(process.env.REVIEW_REQUEST_DELAY_DAYS) || 21),
  },

  auth: {
    passwordResetUrl:
      process.env.PASSWORD_RESET_URL ||
      'https://quickpos.com.ng/account#reset-password',
    passwordResetExpiryMinutes: Number(process.env.PASSWORD_RESET_EXPIRY_MINUTES) || 30,
  },

  billing: {
    checkoutReturnUrl:
      process.env.BILLING_RETURN_URL ||
      'https://quickpos.com.ng/account#billing',
    cronSecret: process.env.CRON_SECRET || '',
  },

  billingCurrencies: {
    prices: parseCurrencyPrices(process.env.BILLING_CURRENCY_PRICES),
    providerSupported: getDefaultProviderCurrencies(),
  },

  downloads: {
    manifestUrl:
      process.env.RELEASE_MANIFEST_URL ||
      process.env.DOWNLOADS_MANIFEST_URL ||
      QUICKPOS_RELEASE_MANIFEST_URL,
    githubLatestReleaseUrl:
      process.env.GITHUB_LATEST_RELEASE_URL ||
      QUICKPOS_GITHUB_LATEST_URL,
    iosWebUrl:
      process.env.IOS_WEB_APP_URL ||
      QUICKPOS_WEB_APP_URL,
  },
};

export default config;
