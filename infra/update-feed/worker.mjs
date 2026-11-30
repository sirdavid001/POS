/* global AbortSignal, Response, URL, fetch */
import { isInstallerAsset, manifestFromGitHubRelease, QUICKPOS_GITHUB_LATEST_URL, QUICKPOS_GITHUB_RELEASES_URL } from '../../packages/shared/src/releases.js';
import { QUICKPOS_RELEASES_ORIGIN, QUICKPOS_WEB_APP_URL } from '../../packages/shared/src/urls.js';

const allowedHosts = new Set([new URL(QUICKPOS_RELEASES_ORIGIN).hostname, 'downloads.quickpos.name.ng', 'localhost', '127.0.0.1']);
const desktopChannels = new Map([
  ['/desktop/windows/latest.yml', 'latest.yml'],
  ['/desktop/linux/latest-linux.yml', 'latest-linux.yml'],
]);

function headers(type) {
  return {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*', // Installed Electron/Android and web clients read this public feed.
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Cache-Control': 'public, max-age=120',
    'X-Content-Type-Options': 'nosniff',
  };
}

function reply(request, body, type, status = 200) {
  return new Response(request.method === 'HEAD' ? null : body, { status, headers: headers(type) });
}

async function loadRelease(fetcher) {
  const response = await fetcher(QUICKPOS_GITHUB_LATEST_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QuickPOS-Update-Feed' },
    signal: AbortSignal.timeout(5000),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 120, '400-599': 0 } },
  });
  if (!response.ok) throw new Error('Release metadata unavailable');
  return response.json();
}

function makeManifest(release) {
  const data = manifestFromGitHubRelease(release, QUICKPOS_WEB_APP_URL);
  if (!data?.releases.some((release) => release.platform !== 'ios')) throw new Error('No verified installers');
  const releaseNotes = data.version === '1.0.12'
    ? 'Update for staff ID cards, register approvals, and the activity log.'
    : 'A new QuickPOS release is ready. Update when you finish the current sale.';
  return {
    ...data,
    release_notes: releaseNotes,
    releases: data.releases.map((item) => item.platform === 'ios' ? item : { ...item, release_notes: releaseNotes }),
  };
}

function resolveAsset(path) {
  const published = path.match(/^\/releases\/([^/]+)\/([^/]+)$/);
  if (published && isInstallerAsset(published[2], published[1])) {
    return { version: published[1], name: published[2] };
  }
  const legacyWindows = path.match(/^\/desktop\/windows\/(QuickPOS-Setup-([\d.]+)\.exe(?:\.blockmap)?)$/);
  if (legacyWindows && isInstallerAsset(legacyWindows[1].replace(/\.blockmap$/, ''), legacyWindows[2])) {
    return { version: legacyWindows[2], name: legacyWindows[1] };
  }
  const linux = path.match(/^\/desktop\/linux\/(QuickPOS-([\d.]+)-(?:x86_64\.AppImage|amd64\.deb))$/);
  if (linux && isInstallerAsset(linux[1], linux[2])) return { version: linux[2], name: linux[1] };
  return null;
}

async function serveAsset(request, asset, fetcher) {
  const requestHeaders = {};
  for (const name of ['Range', 'If-Range']) {
    if (request.headers.has(name)) requestHeaders[name] = request.headers.get(name);
  }
  const upstream = await fetcher(`${QUICKPOS_GITHUB_RELEASES_URL}v${asset.version}/${asset.name}`, {
    method: request.method, headers: requestHeaders, redirect: 'follow',
  });
  if (upstream.status === 404) return reply(request, 'Installer not found\n', 'text/plain', 404);
  if (!upstream.ok && upstream.status !== 416) throw new Error('Installer unavailable');
  const responseHeaders = {
    ...headers('application/octet-stream'),
    'Content-Disposition': `attachment; filename="${asset.name}"`,
    'Cache-Control': upstream.ok ? 'public, max-age=3600' : 'no-store',
  };
  for (const name of ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Last-Modified', 'ETag']) {
    if (upstream.headers.has(name)) responseHeaders[name] = upstream.headers.get(name);
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
}

export async function handleUpdateFeed(request, fetcher = fetch) {
  const url = new URL(request.url);
  if (!allowedHosts.has(url.hostname)) return reply(request, 'Not found', 'text/plain', 404);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return new Response(null, {
    status: 405,
    headers: { ...headers('text/plain'), Allow: 'GET, HEAD, OPTIONS' },
  });
  const installer = resolveAsset(url.pathname);
  const channel = desktopChannels.get(url.pathname);
  if (!installer && !channel && url.pathname !== '/latest.json') {
    return reply(request, 'Not found', 'text/plain', 404);
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers('text/plain') });
  try {
    if (installer) return await serveAsset(request, installer, fetcher);
    const release = await loadRelease(fetcher);
    const manifest = makeManifest(release);
    if (url.pathname === '/latest.json') {
      return reply(request, JSON.stringify(manifest) + '\n', 'application/json; charset=utf-8');
    }
    const index = release.assets.find((asset) => asset?.name === channel &&
      asset.browser_download_url === `${QUICKPOS_GITHUB_RELEASES_URL}v${manifest.version}/${channel}`);
    if (!index) return reply(request, 'Desktop update metadata unavailable\n', 'text/plain', 404);
    const metadata = await fetcher(index.browser_download_url, { signal: AbortSignal.timeout(5000) });
    if (!metadata.ok) throw new Error('Desktop updater metadata unavailable');
    return reply(request, await metadata.text(), 'text/yaml; charset=utf-8');
  } catch {
    return new Response(request.method === 'HEAD' ? null : 'Update feed temporarily unavailable\n', {
      status: 503,
      headers: { ...headers('text/plain; charset=utf-8'), 'Cache-Control': 'no-store', 'Retry-After': '120' },
    });
  }
}

export default { fetch: (request) => handleUpdateFeed(request) };
