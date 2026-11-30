import './styles.css';
import { inject, track } from '@vercel/analytics';
import { manifestFromGitHubRelease } from '../../shared/src/releases.js';
import { resolveApiBase } from '../../shared/src/api.js';
import { clearStoredSiteSession, readSiteSession, SITE_SESSION_EVENT } from './session.js';
import { watchUncaughtErrors } from './user-errors.js';

// Crashes nobody caught still reach the server logs.
watchUncaughtErrors();

inject();

const page = document.body.dataset.page || 'home';
const navigation = [
  ['features', '/features', 'Features'],
  ['solutions', '/retail-pos-software', 'Solutions'],
  ['pricing', '/pricing', 'Pricing'],
  ['downloads', '/downloads', 'Downloads'],
  ['faq', '/faq', 'FAQ'],
  ['support', '/support', 'Support'],
];
const accountNavigation = [
  ['staff', '/account#staff', 'Staff'],
  ['billing', '/account#billing', 'Billing'],
  ['downloads', '/account#downloads', 'Downloads'],
  ['support', '/support', 'Support'],
];
const accountPublicNavigation = [
  ['home', '/', 'Home'],
  ['pricing', '/pricing', 'Pricing'],
  ['support', '/support', 'Support'],
];
const API_BASE = resolveApiBase(import.meta.env.VITE_API_URL, {
  development: import.meta.env.DEV,
});

const rawAdsenseClient = String(import.meta.env.VITE_ADSENSE_CLIENT || '').trim();
const rawAdsenseContentSlot = String(import.meta.env.VITE_ADSENSE_CONTENT_SLOT || '').trim();
const ADSENSE_CLIENT = /^ca-pub-\d+$/.test(rawAdsenseClient) ? rawAdsenseClient : '';
const ADSENSE_CONTENT_SLOT = /^\d+$/.test(rawAdsenseContentSlot) ? rawAdsenseContentSlot : '';
const AD_ELIGIBLE_PATHS = new Set([
  '/android-pos-app',
  '/barcode-pos-system',
  '/best-pos-software-nigeria',
  '/boutique-pos-software',
  '/inventory-and-sales-software',
  '/offline-pos-software',
  '/pos-for-small-business',
  '/pos-machine-vs-pos-software-nigeria',
  '/retail-pos-software',
  '/retail-sales-reporting-software',
  '/supermarket-pos-software',
  '/windows-pos-software',
]);

const PUBLIC_BILLING_PRICES = {
  activation_5m: { NGN: 20000, USD: 15 },
  monthly: { NGN: 5000, USD: 4 },
  quarterly: { NGN: 13500, USD: 10 },
  yearly: { NGN: 50000, USD: 38 },
};

function normalizedPathname() {
  const path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '');
  return path || '/';
}

function adPlacement(position) {
  const section = document.createElement('section');
  section.className = 'ad-break';
  section.setAttribute('aria-label', 'Advertisement');
  section.dataset.adPosition = position;
  section.innerHTML = `
    <div class="site-shell ad-break-shell">
      <span class="ad-disclosure">Advertisement</span>
      <ins class="adsbygoogle"
        style="display:block"
        data-ad-client="${ADSENSE_CLIENT}"
        data-ad-slot="${ADSENSE_CONTENT_SLOT}"
        data-ad-format="auto"
        data-full-width-responsive="true"></ins>
    </div>
  `;
  return section;
}

function initializeContentAds() {
  if (!ADSENSE_CLIENT || !ADSENSE_CONTENT_SLOT) return;
  if (!AD_ELIGIBLE_PATHS.has(normalizedPathname())) return;
  if (readSiteSession().accessToken) return;

  const sections = [...document.querySelectorAll('main > section.section')]
    .filter((section) => !section.querySelector('.support-card, .launch-callout'));
  if (!sections.length) return;

  const placements = [
    { anchor: sections[0], position: 'after-introduction' },
  ];
  if (sections.length >= 4) {
    placements.push({
      anchor: sections[sections.length - 2],
      position: 'before-final-section',
    });
  }

  placements.forEach(({ anchor, position }) => {
    anchor.insertAdjacentElement('afterend', adPlacement(position));
  });
  // One request per unit placed here, queued before Google's script loads, as
  // Google's own snippet does. Auto ads fills the units it adds itself, so
  // pushing once for every .adsbygoogle on the page asks twice and errors.
  window.adsbygoogle = window.adsbygoogle || [];
  placements.forEach(() => window.adsbygoogle.push({}));

  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ADSENSE_CLIENT)}`;
  document.head.append(script);
}

function countryFromLocale(locale = '') {
  try {
    return new Intl.Locale(String(locale).replace('_', '-')).region?.toUpperCase() || '';
  } catch {
    return '';
  }
}

function browserBillingCurrency() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (timeZone === 'Africa/Lagos') return 'NGN';
  const locales = [...(navigator.languages || []), navigator.language].filter(Boolean);
  return locales.some((locale) => countryFromLocale(locale) === 'NG') ? 'NGN' : 'USD';
}

function formatBillingPrice(amount, currency) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'NGN' ? 0 : 2,
  }).format(Number(amount));
}

function renderLocalizedPricing(currency, prices = PUBLIC_BILLING_PRICES) {
  document.querySelectorAll('[data-billing-plan]').forEach((element) => {
    const planCode = element.dataset.billingPlan;
    const amount = prices[planCode]?.[currency] ?? PUBLIC_BILLING_PRICES[planCode]?.[currency];
    if (amount != null) element.textContent = formatBillingPrice(amount, currency);
  });
  document.querySelectorAll('[data-billing-price]').forEach((element) => {
    const amount = Number(element.dataset[`billing${currency === 'NGN' ? 'Ngn' : 'Usd'}`]);
    if (Number.isFinite(amount)) element.textContent = formatBillingPrice(amount, currency);
  });
  document.querySelectorAll('[data-billing-currency-note]').forEach((element) => {
    element.textContent = currency === 'NGN'
      ? 'Pricing shown in NGN for customers in Nigeria.'
      : 'Pricing shown in USD for customers outside Nigeria.';
  });
}

async function localizePublicPricing() {
  if (!document.querySelector('[data-billing-plan], [data-billing-price]')) return;
  renderLocalizedPricing(browserBillingCurrency());

  const hints = new URLSearchParams({
    locale: navigator.language || '',
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
  });
  try {
    const response = await fetch(`${API_BASE}/billing/plans?${hints}`);
    if (!response.ok) return;
    const result = await response.json();
    const currency = result.currency?.recommended;
    if (!['NGN', 'USD'].includes(currency)) return;
    const prices = Object.fromEntries(
      (result.plans || []).map((plan) => [plan.code, plan.prices || {}])
    );
    renderLocalizedPricing(currency, prices);
  } catch {
    // Browser location remains a useful fallback when the API is unavailable.
  }
}

localizePublicPricing();

function escapeNavigationText(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function accountRoute() {
  return window.location.hash.replace(/^#/, '').split('?')[0] || 'signin';
}

const header = document.querySelector('[data-site-header]');
const mainContent = document.querySelector('main');

if (header && mainContent && !document.querySelector('.skip-link')) {
  if (!mainContent.id) mainContent.id = 'main-content';
  mainContent.tabIndex = -1;
  const skipLink = document.createElement('a');
  skipLink.className = 'skip-link';
  skipLink.href = `#${mainContent.id}`;
  skipLink.textContent = 'Skip to main content';
  header.before(skipLink);
}

function renderSiteHeader() {
  if (!header) return;
  const session = readSiteSession();
  const signedIn = Boolean(session.accessToken);
  const onAccountPage = page === 'account';
  const managerSession = session.user?.role === 'manager';
  const links = signedIn && onAccountPage
    ? (managerSession ? accountNavigation.filter(([id]) => id === 'staff') : accountNavigation)
    : onAccountPage ? accountPublicNavigation : navigation;
  const route = accountRoute();
  const accountHomeActive = onAccountPage && ['portal', 'overview', 'profile', 'store'].includes(route);
  const accountAction = ['create', 'register', 'signup'].includes(route)
    ? '<a href="/account#signin" class="nav-signin">Sign in</a>'
    : '<a href="/account#create" class="button button-small">Create account</a>';
  const displayName = session.user?.name?.trim() || 'My account';
  const initial = displayName.charAt(0).toUpperCase() || 'A';

  header.innerHTML = `
    <div class="site-shell nav-shell">
      <a class="brand" href="/" aria-label="QuickPOS home">
        <img class="brand-mark" src="/brand/quickpos-mark.svg" alt="">
        <span>QuickPOS</span>
      </a>
      <button class="menu-button" type="button" aria-expanded="false" aria-controls="site-nav" aria-label="Open navigation menu">
        <span></span><span></span><span></span><b>Menu</b>
      </button>
      <nav id="site-nav" class="site-nav" aria-label="Primary navigation">
        ${links.map(([id, href, label]) => `
          <a href="${href}" class="${page === id || (onAccountPage && route === id) ? 'active' : ''}">${label}</a>
        `).join('')}
        ${signedIn ? `
          <a href="/account#${managerSession ? 'staff' : 'overview'}" class="nav-account ${accountHomeActive ? 'active' : ''}" aria-label="Open ${escapeNavigationText(displayName)} account">
            <span>${escapeNavigationText(initial)}</span>
            <strong>${escapeNavigationText(displayName)}</strong>
          </a>
          <button class="nav-signout" type="button" data-site-signout>Sign out</button>
        ` : `
          ${onAccountPage ? '' : '<a href="/account#signin" class="nav-signin">Sign in</a>'}
          ${accountAction}
        `}
      </nav>
    </div>
  `;
  const menu = header.querySelector('.menu-button');
  menu.addEventListener('click', () => {
    const open = header.classList.toggle('menu-open');
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
  });

  header.querySelectorAll('.site-nav a').forEach((link) => {
    link.addEventListener('click', () => {
      header.classList.remove('menu-open');
      menu.setAttribute('aria-expanded', 'false');
    });
  });

  header.querySelector('[data-site-signout]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Signing out…';
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-QuickPOS-Client': 'website',
        },
        body: JSON.stringify({}),
      });
    } catch {
      // A local sign-out must still succeed if the network is unavailable.
    }
    clearStoredSiteSession();
    window.location.assign('/account#signin');
  });
}

if (header) {
  renderSiteHeader();
  window.addEventListener(SITE_SESSION_EVENT, renderSiteHeader);
  if (page === 'account') window.addEventListener('hashchange', renderSiteHeader);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !header.classList.contains('menu-open')) return;
    header.classList.remove('menu-open');
    const menu = header.querySelector('.menu-button');
    menu?.setAttribute('aria-expanded', 'false');
    menu?.focus();
  });
}

const footer = document.querySelector('[data-site-footer]');
if (footer) {
  footer.innerHTML = `
    <div class="site-shell footer-brand-row">
      <a class="brand" href="/" aria-label="QuickPOS home"><img class="brand-mark" src="/brand/quickpos-mark.svg" width="34" height="34" alt=""><span translate="no">QuickPOS</span></a>
      <p>Retail point of sale software for growing stores.</p>
    </div>
    <div class="site-shell footer-grid">
      <div>
        <strong>Product</strong>
        <a href="/features">Features</a>
        <a href="/pricing">Pricing</a>
        <a href="/downloads">Downloads</a>
        <a href="/retail-pos-software">Retail POS software</a>
      </div>
      <div>
        <strong>Help</strong>
        <a href="/account#signin">Store account</a>
        <a href="/faq">FAQ</a>
        <a href="/support">Support</a>
        <a href="/best-pos-software-nigeria">POS buying guide</a>
      </div>
      <div>
        <strong>Company</strong>
        <a href="/about">About QuickPOS</a>
        <a href="/terms">Terms of Service</a>
        <a href="/privacy">Privacy Policy</a>
        <a href="/refund">Refund Policy</a>
      </div>
    </div>
    <div class="site-shell footer-bottom">
      <span>© ${new Date().getFullYear()} SIRDAVID MULTI-TRADE LTD. All rights reserved.</span>
      <span>RC 9387137</span>
    </div>
  `;
}

function detectPlatform() {
  const agent = navigator.userAgent.toLowerCase();
  if (agent.includes('android')) return 'android';
  if (agent.includes('windows')) return 'windows';
  if (agent.includes('mac')) return 'macos';
  if (agent.includes('linux')) return 'linux';
  return null;
}

const platformDetails = {
  windows: {
    label: 'Windows',
    description: 'Windows 10 or later · 64-bit',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4.8 10.7 3.7v7.4H3V4.8Zm8.8-1.3L21 2.2v8.9h-9.2V3.5ZM3 12.2h7.7v7.4L3 18.5v-6.3Zm8.8 0H21v8.9l-9.2-1.3v-7.6Z"/></svg>',
  },
  android: {
    label: 'Android',
    description: 'Android 8 or later · Signed APK',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7.3 5.8-1.2-2a.7.7 0 0 1 1.2-.7l1.2 2a8.6 8.6 0 0 1 7 0l1.2-2a.7.7 0 1 1 1.2.7l-1.2 2a7.1 7.1 0 0 1 3.1 5.5H4.2a7.1 7.1 0 0 1 3.1-5.5ZM8.2 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm7.6 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2ZM4.2 12.5h15.6v7a2.3 2.3 0 0 1-2.3 2.3h-11a2.3 2.3 0 0 1-2.3-2.3v-7Z"/></svg>',
  },
  macos: {
    label: 'macOS',
    description: 'DMG previews for Intel and Apple silicon',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.7 12.8c0-2.5 2.1-3.8 2.2-3.9a4.8 4.8 0 0 0-3.8-2.1c-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.3-.9-1.7 0-3.3 1-4.2 2.5-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.3 2.5 1.3-.1 1.8-.8 3.4-.8s2 .8 3.4.8c1.4 0 2.3-1.2 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.9-1.1-2.9-3.8ZM14.1 5.1c.7-.9 1.2-2.1 1.1-3.3-1.1 0-2.4.7-3.2 1.6-.7.8-1.3 2-1.1 3.2 1.2.1 2.4-.6 3.2-1.5Z"/></svg>',
  },
  linux: {
    label: 'Linux',
    description: 'AppImage and Debian package',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c-2.2 0-3.8 2.2-3.8 5.3 0 1-.2 1.8-.8 2.7-1.5 2-2.4 4.1-2.1 6.2.2 1.5 1.1 2.3 2.2 2.3.7 0 1.3-.3 1.8-.7.8.9 1.7 1.4 2.7 1.4s1.9-.5 2.7-1.4c.5.4 1.1.7 1.8.7 1.1 0 2-.8 2.2-2.3.3-2.1-.6-4.2-2.1-6.2-.6-.9-.8-1.7-.8-2.7C15.8 4.2 14.2 2 12 2Zm-1.4 5.1c-.5 0-.9-.5-.9-1.1s.4-1.1.9-1.1.9.5.9 1.1-.4 1.1-.9 1.1Zm2.8 0c-.5 0-.9-.5-.9-1.1s.4-1.1.9-1.1.9.5.9 1.1-.4 1.1-.9 1.1Z"/></svg>',
  },
};

const utilityIcons = {
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 20h14" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.6 2.8 8.2 7 10 4.2-1.8 7-5.4 7-10V6l-7-3Zm-3 9 2 2 4-5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>',
  hash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 3-2 18m8-18-2 18M4 9h17M3 15h17" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"/></svg>',
  update: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5m10.2-3A8 8 0 0 0 5.5 6M4.8 15A8 8 0 0 0 18.5 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>',
};

function releaseVariantLabel(platform, release) {
  if (platform === 'macos') {
    if (release.architecture === 'arm64') return 'Apple silicon Mac';
    if (release.architecture === 'universal') return 'Universal Mac';
    return 'Intel Mac';
  }
  if (platform === 'linux') return release.file_type === '.deb' ? 'Debian' : 'AppImage';
  if (platform === 'android') return 'APK';
  if (platform === 'windows') return 'Windows';
  return release.file_type || release.architecture || 'Download';
}

async function fetchReleaseManifest() {
  const manifestUrls = [
    import.meta.env.VITE_RELEASE_MANIFEST_URL,
  ].filter(Boolean);

  for (const manifestUrl of manifestUrls) {
    try {
      const response = await fetch(manifestUrl, { cache: 'no-store' });
      if (response.ok) return response.json();
    } catch {
      // Try the next official release source.
    }
  }

  try {
    const response = await fetch(
      'https://api.github.com/repos/sirdavid001/POS/releases/latest',
      { cache: 'no-store' },
    );
    if (response.ok) {
      const manifest = manifestFromGitHubRelease(await response.json());
      if (manifest) return manifest;
    }
  } catch {
    // Fall through to the hosted release manifest.
  }

  const response = await fetch('https://downloads.quickpos.com.ng/latest.json', {
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Release manifest unavailable');
  return response.json();
}

async function preparePublicDownloadPage() {
  const cards = document.querySelectorAll('[data-platform-card]');
  if (!cards.length) return;

  const detected = detectPlatform();
  document.querySelectorAll('[data-platform-icon]').forEach((element) => {
    element.innerHTML = platformDetails[element.dataset.platformIcon]?.icon || '';
  });

  const detectedCard = detected
    ? document.querySelector(`[data-platform-card="${detected}"]`)
    : null;
  if (detectedCard) {
    detectedCard.classList.add('is-recommended');
    const badge = detectedCard.querySelector('[data-device-fit]');
    if (badge) badge.textContent = 'Recommended for this device';
  }

  try {
    const manifest = await fetchReleaseManifest();
    document.querySelectorAll('[data-release-version]').forEach((element) => {
      element.textContent = manifest.version || 'latest';
    });

    const releaseDate = manifest.published_at ? new Date(manifest.published_at) : null;
    if (releaseDate && !Number.isNaN(releaseDate.getTime())) {
      document.querySelectorAll('[data-release-date]').forEach((element) => {
        element.textContent = `Released ${new Intl.DateTimeFormat('en', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(releaseDate)}`;
      });
    }
  } catch {
    document.querySelectorAll('[data-release-version]').forEach((element) => {
      element.textContent = 'latest';
    });
  }
}

async function loadDownloads() {
  const target = document.querySelector('[data-download-grid]');
  if (!target) return;
  const detected = detectPlatform();
  const platforms = ['windows', 'android', 'macos', 'linux'];

  try {
    const manifest = await fetchReleaseManifest();

    const releaseGroups = new Map();
    (manifest.releases || []).forEach((release) => {
      const group = releaseGroups.get(release.platform) || [];
      group.push(release);
      releaseGroups.set(release.platform, group);
    });
    const preferredRelease = (platform) => {
      const group = releaseGroups.get(platform) || [];
      const preferredTypes = {
        windows: ['.exe'],
        android: ['.apk'],
        macos: ['.dmg'],
        linux: ['.AppImage', '.deb'],
      };
      return preferredTypes[platform]
        ?.map((type) => group.find((release) => release.file_type === type))
        .find(Boolean) || group[0];
    };
    const availablePlatforms = platforms.filter((platform) => {
      const release = preferredRelease(platform);
      return release?.status === 'available' && release.url;
    });
    const primaryPlatform = availablePlatforms.includes(detected) ? detected : availablePlatforms[0];
    const primaryRelease = preferredRelease(primaryPlatform);
    const upcomingPlatforms = platforms.filter((platform) => !availablePlatforms.includes(platform));

    const availableCards = availablePlatforms
      .filter((platform) => platform !== primaryPlatform)
      .map((platform) => {
        const release = preferredRelease(platform);
        const platformReleases = (releaseGroups.get(platform) || [])
          .filter((item) => item.status === 'available' && item.url);
        const detail = platformDetails[platform];
        const status = release.signature_status === 'unsigned_preview'
          ? 'Unsigned preview'
          : release.signature_status === 'signed' ? 'Signed' : release.file_type;
        const actions = platformReleases.map((item) => {
          const actionLabel = releaseVariantLabel(platform, item);
          return `
            <a class="compact-download-action download-link" href="${item.url}" aria-label="${actionLabel} QuickPOS for ${detail.label}" data-platform="${platform}" data-version="${item.version}">
              ${actionLabel}
            </a>
          `;
        }).join('');
        return `
          <article class="compact-download-card">
            <span class="platform-icon">${detail.icon}</span>
            <div><strong>${detail.label}</strong><span>Version ${release.version} · ${status || release.architecture || 'Release'}</span></div>
            <div class="compact-download-actions">${actions}</div>
          </article>
        `;
      }).join('');

    const roadmapCards = upcomingPlatforms.map((platform) => {
      const detail = platformDetails[platform];
      return `
        <article class="roadmap-card ${detected === platform ? 'detected' : ''}">
          <span class="platform-icon">${detail.icon}</span>
          <div><strong>${detail.label}</strong><span>${detail.description}</span></div>
          <span class="coming-badge">Coming soon</span>
        </article>
      `;
    }).join('');

    if (!primaryPlatform || !primaryRelease) throw new Error('No releases available');
    const primaryDetail = platformDetails[primaryPlatform];
    const releaseBadge = primaryRelease.signature_status === 'signed'
      ? `${utilityIcons.shield} Signed release`
      : primaryRelease.signature_status === 'unsigned_preview'
        ? `${utilityIcons.shield} Unsigned preview`
        : `${utilityIcons.shield} Checksum verified`;
    const primaryAction = primaryPlatform === 'macos'
        ? `Download for ${releaseVariantLabel(primaryPlatform, primaryRelease)}`
        : `Download for ${primaryDetail.label}`;
    const primaryCopy = `${primaryDetail.description}. Install the complete POS application, create your store, and activate five months of access.`;
    const alternateDownloads = (releaseGroups.get(primaryPlatform) || [])
      .filter((release) => release !== primaryRelease && release.status === 'available' && release.url)
      .map((release) => `
        <a class="alternate-download download-link" href="${release.url}" data-platform="${primaryPlatform}" data-version="${release.version}">
          ${utilityIcons.download} ${releaseVariantLabel(primaryPlatform, release)} (${release.file_type})
        </a>
      `).join('');
    const integrityText = primaryRelease.sha256
        ? 'SHA-256 checksum included in release details'
        : 'Versioned official installer';
    target.innerHTML = `
      <div class="download-showcase">
        <article class="primary-download-card">
          <div class="primary-card-top">
            <span class="platform-icon platform-icon-large">${primaryDetail.icon}</span>
            <span class="verified-badge">${releaseBadge}</span>
          </div>
          <div class="primary-card-copy">
            <span class="recommended-label">${detected === primaryPlatform ? 'Recommended for this device' : 'Available now'}</span>
            <h2>QuickPOS for ${primaryDetail.label}</h2>
            <p>${primaryCopy}</p>
          </div>
          <div class="release-meta">
            <span><small>Version</small><strong>${primaryRelease.version}</strong></span>
            <span><small>File</small><strong>${primaryRelease.file_type || 'Installer'} · ${primaryRelease.architecture || 'universal'}</strong></span>
            <span><small>Size</small><strong>${primaryRelease.size_display || 'See download'}</strong></span>
          </div>
          <a class="button primary-download-button download-link" href="${primaryRelease.url}" data-platform="${primaryPlatform}" data-version="${primaryRelease.version}">
            ${utilityIcons.download} ${primaryAction}
          </a>
          ${alternateDownloads ? `<div class="alternate-downloads"><span>Other format</span>${alternateDownloads}</div>` : ''}
          ${primaryRelease.signature_status === 'unsigned_preview' ? '<p class="release-warning">macOS may block this preview because it is not yet signed or notarized. Open Privacy & Security to approve it manually.</p>' : ''}
          <div class="checksum-note">${utilityIcons.hash}<span>${integrityText}</span></div>
        </article>
        <aside class="platform-panel">
          ${availableCards ? `<div class="platform-panel-group"><div class="panel-title"><span>Other available builds</span><small>Direct download</small></div>${availableCards}</div>` : ''}
          <div class="platform-panel-group platform-roadmap">
            <div class="panel-title"><span>Platform roadmap</span><small>In development</small></div>
            <div class="roadmap-list">${roadmapCards}</div>
          </div>
          <a class="support-link" href="/support">Need installation help?<span>Contact support →</span></a>
        </aside>
      </div>
    `;

    target.querySelectorAll('.download-link').forEach((link) => {
      link.addEventListener('click', () => {
        track('download_clicked', {
          platform: link.dataset.platform,
          version: link.dataset.version,
        });
      });
    });
  } catch {
    target.innerHTML = `
      <div class="release-error">
        <span class="platform-icon">${utilityIcons.update}</span>
        <div><h3>Release information is temporarily unavailable</h3><p>Please refresh the page in a moment or contact support for the current official installer.</p></div>
        <a class="button button-secondary" href="/support">Contact support</a>
      </div>
    `;
  }
}

loadDownloads();
preparePublicDownloadPage();
initializeContentAds();

document.querySelectorAll('[data-icon]').forEach((element) => {
  element.innerHTML = utilityIcons[element.dataset.icon] || '';
});
