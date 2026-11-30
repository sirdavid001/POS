function displaySize(bytes) {
  if (!Number.isFinite(bytes)) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function assetDetails(name) {
  if (/^QuickPOS-Setup-.*\.exe$/i.test(name)) {
    return { platform: 'windows', architecture: 'x64', file_type: '.exe', signature_status: 'unsigned' };
  }
  if (/^QuickPOS-.*\.apk$/i.test(name)) {
    return { platform: 'android', architecture: 'universal', file_type: '.apk', signature_status: 'signed' };
  }
  if (/^QuickPOS-.*\.dmg$/i.test(name)) {
    return {
      platform: 'macos',
      architecture: name.includes('universal')
        ? 'universal'
        : name.includes('arm64') ? 'arm64' : 'x64',
      file_type: '.dmg',
      signature_status: 'unsigned_preview',
    };
  }
  if (/^QuickPOS-.*\.AppImage$/i.test(name)) {
    return { platform: 'linux', architecture: 'x64', file_type: '.AppImage', signature_status: 'checksum' };
  }
  if (/^QuickPOS-.*\.deb$/i.test(name)) {
    return { platform: 'linux', architecture: 'x64', file_type: '.deb', signature_status: 'checksum' };
  }
  return null;
}

export function manifestFromGitHubRelease(release, iosWebUrl = null) {
  const version = typeof release?.tag_name === 'string' ? release.tag_name.slice(1) : '';
  if (!isReleaseVersion(version) || release.tag_name !== `v${version}` || release.draft || release.prerelease || !Array.isArray(release.assets)) return null;

  const releaseNotes = `QuickPOS ${version} multi-platform release`;
  const releases = release.assets.flatMap((asset) => {
    if (!isInstallerAsset(asset?.name, version) ||
        asset.browser_download_url !== `${QUICKPOS_GITHUB_RELEASES_URL}v${version}/${asset.name}` ||
        !/^sha256:[0-9a-f]{64}$/i.test(asset.digest || '')) return [];
    const details = assetDetails(asset.name);
    return [{
      ...details,
      version,
      url: `${QUICKPOS_RELEASES_ORIGIN}/releases/${version}/${asset.name}`,
      sha256: asset.digest.slice(7),
      size: asset.size,
      size_display: displaySize(asset.size),
      release_notes: releaseNotes,
      minimum_supported_version: version,
      status: 'available',
    }];
  });
  if (iosWebUrl === QUICKPOS_WEB_APP_URL) releases.push({
    platform: 'ios', architecture: 'web', file_type: 'PWA', version, url: QUICKPOS_WEB_APP_URL,
    sha256: null, signature_status: 'web', status: 'available', minimum_supported_version: version,
    release_notes: 'Open QuickPOS from the Home Screen to load the latest web app.',
  });

  return {
    schema_version: 1,
    version,
    published_at: release.published_at,
    release_notes: releaseNotes,
    minimum_supported_version: version,
    releases,
  };
}
import { QUICKPOS_RELEASES_ORIGIN, QUICKPOS_WEB_APP_URL } from './urls.js';

export const QUICKPOS_GITHUB_RELEASES_URL = 'https://github.com/sirdavid001/POS/releases/download/';
export const QUICKPOS_GITHUB_LATEST_URL = 'https://api.github.com/repos/sirdavid001/POS/releases/latest';
const releaseVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isReleaseVersion(version) {
  return typeof version === 'string' && releaseVersionPattern.test(version);
}

export function isInstallerAsset(name, version) {
  if (!isReleaseVersion(version)) return false;
  return [
    `QuickPOS-Setup-${version}.exe`,
    `QuickPOS-${version}.apk`,
    `QuickPOS-${version}-x64.dmg`,
    `QuickPOS-${version}-arm64.dmg`,
    `QuickPOS-${version}-universal.dmg`,
    `QuickPOS-${version}-x86_64.AppImage`,
    `QuickPOS-${version}-amd64.deb`,
  ].includes(name);
}
