import { isReleaseVersion } from '../../shared/src/releases.js';
import { reportAppError } from './user-errors.js';
import { QUICKPOS_DOWNLOADS_URL, QUICKPOS_RELEASE_MANIFEST_URL } from '../../shared/src/urls.js';

const MANIFEST_URL = (import.meta.env.DEV && import.meta.env.VITE_RELEASE_MANIFEST_URL) || QUICKPOS_RELEASE_MANIFEST_URL;
const CURRENT_VERSION = import.meta.env.VITE_APP_VERSION;
let checking = false;
let dismissedVersion = null;
let webUpdateDismissed = false;

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = a[index] - b[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

function currentPlatform() {
  const agent = navigator.userAgent.toLowerCase();
  if (agent.includes('android')) return 'android';
  if (agent.includes('iphone') || agent.includes('ipad')) return 'ios';
  if (agent.includes('windows')) return 'windows';
  if (agent.includes('mac')) return 'macos';
  if (agent.includes('linux')) return 'linux';
  return null;
}

async function findAvailableRelease(platform) {
  try {
    const response = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!response.ok) return null;

    const manifest = await response.json();
    const release = manifest.releases?.find((item) =>
      item.platform === platform && item.status === 'available'
    );
    if (platform === 'ios' && release?.file_type === 'PWA') return null;
    if (release) return { release, manifest };
  } catch {
    // Update checks should stay quiet if the official release host is unavailable.
  }

  return null;
}

function offerUpdate({ version, message, run, actionLabel = 'Update app', workingLabel = 'Downloading update…' }) {
  if (document.querySelector('.app-update-banner') || (version ? version === dismissedVersion : webUpdateDismissed)) return;

  const banner = document.createElement('div');
  banner.className = 'app-update-banner';
  if (version) banner.dataset.version = version;
  banner.innerHTML = `
    <div role="status"><strong></strong><span></span></div>
    <button class="btn btn-primary btn-sm" type="button" data-start-update></button>
    <a class="btn btn-primary btn-sm" href="${QUICKPOS_DOWNLOADS_URL}" target="_blank" rel="noopener noreferrer" data-update-downloads>Download update</a>
    <button class="btn btn-ghost btn-sm" type="button" aria-label="Dismiss update">Later</button>
  `;
  const update = banner.querySelector('[data-start-update]');
  const downloads = banner.querySelector('[data-update-downloads]');
  const later = banner.querySelector('[aria-label="Dismiss update"]');
  const note = banner.querySelector('span');
  banner.querySelector('strong').textContent = version ? `QuickPOS ${version} is available` : 'QuickPOS update available';
  note.textContent = message;
  update.hidden = !run;
  downloads.hidden = Boolean(run);
  update.textContent = actionLabel;
  later.addEventListener('click', () => {
    if (version) dismissedVersion = version;
    else webUpdateDismissed = true;
    banner.remove();
  });
  update.addEventListener('click', async () => {
    update.disabled = later.disabled = true;
    update.textContent = workingLabel;
    downloads.hidden = true;
    try {
      const result = await run();
      note.textContent = result.message;
      if (result.next) {
        ({ run, actionLabel, workingLabel } = result.next);
      }
      if (result.finishing) return;
    } catch (error) {
      note.textContent = `Couldn’t finish the update. Try again or open QuickPOS Downloads. Error ID ${reportAppError(error)}.`;
      downloads.hidden = false;
    }
    update.disabled = later.disabled = false;
    update.textContent = actionLabel;
  });
  document.body.appendChild(banner);
}

function isNewUpdate(version) {
  return isReleaseVersion(version) && compareVersions(version, CURRENT_VERSION) > 0;
}

function desktopOffer(updater, { version, ready }) {
  const restart = {
    run: async () => {
      await updater.install();
      return { message: 'QuickPOS is restarting to finish the update.', finishing: true };
    },
    actionLabel: 'Restart and install', workingLabel: 'Restarting…',
  };
  const readyMessage = 'The update is ready. Finish your current sale before restarting.';
  if (ready) return { version, message: readyMessage, ...restart };
  return {
    version,
    message: 'You can keep working while QuickPOS downloads the update.',
    run: async () => {
      await updater.download();
      return { message: readyMessage, next: restart };
    },
  };
}

export function showWebAppUpdate(update) {
  offerUpdate({
    message: 'Finish your current sale before reloading QuickPOS.',
    run: async () => {
      await update();
      return { message: 'QuickPOS is loading the update.', finishing: true };
    },
    workingLabel: 'Reloading…',
  });
}

export async function checkForAppUpdate() {
  if (!isReleaseVersion(CURRENT_VERSION) || checking || !localStorage.getItem('user') || document.querySelector('.app-update-banner')) return;

  const platform = currentPlatform();
  if (!platform) return;

  checking = true;
  try {
    const desktop = window.quickposDesktopUpdater;
    if (desktop) {
      try {
        const result = await desktop.check();
        if (result?.supported) {
          if (localStorage.getItem('user') && isNewUpdate(result.version)) offerUpdate(desktopOffer(desktop, result));
          return;
        }
      } catch {
        // The official download page is the fallback when the installed updater is unavailable.
      }
    }
    const result = await findAvailableRelease(platform);
    if (!result) return;
    const { release, manifest } = result;
    if (!localStorage.getItem('user') || !isNewUpdate(release.version)) return;

    const android = platform === 'android' && window.Capacitor?.Plugins?.QuickPOSUpdater;
    if (android && /^[a-f0-9]{64}$/i.test(release.sha256 || '')) {
      offerUpdate({
        version: release.version,
        message: 'QuickPOS downloads the update and Android asks you to install it.',
        run: async () => {
          const result = await android.install({ version: release.version, sha256: release.sha256 });
          return { message: result.permissionRequired
            ? 'Allow QuickPOS to install updates in Android settings, then tap Update app again.'
            : 'Follow the Android installer prompt to finish updating.' };
        },
      });
    } else {
      offerUpdate({ version: release.version, message: release.release_notes || manifest.release_notes || 'A new release is ready.' });
    }
  } catch {
    // Update checks should never interrupt selling.
  } finally {
    checking = false;
  }
}
