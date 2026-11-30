const { app, ipcMain } = require('electron');
const { autoUpdater, DebUpdater } = require('electron-updater');

function configureUpdater(appUrl) {
  const windows = process.platform === 'win32';
  const linux = process.platform === 'linux' && (Boolean(process.env.APPIMAGE) || autoUpdater instanceof DebUpdater);
  const supported = app.isPackaged && (windows || linux);
  let availableVersion = null;
  let ready = false;
  let download = null;
  let latestError = null;

  if (supported) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: `https://downloads.quickpos.com.ng/desktop/${windows ? 'windows' : 'linux'}`,
    });
    autoUpdater.on('error', (error) => {
      latestError = error;
      console.warn('QuickPOS update failed:', error.message);
    });
  }

  function handle(action, run) {
    ipcMain.handle(`quickpos:update:${action}`, (event) => {
      const frame = event.senderFrame;
      if (!frame || frame.parent || frame.url.split('#')[0] !== appUrl) throw new Error('Update action unavailable');
      return run();
    });
  }

  handle('check', async () => {
    if (!supported) return { supported: false };
    if (ready || download) return { supported: true, version: availableVersion, ready };
    const result = await autoUpdater.checkForUpdates();
    availableVersion = result?.isUpdateAvailable ? result.updateInfo.version : null;
    return { supported: true, version: availableVersion, ready: false };
  });

  handle('download', async () => {
    if (!supported || !availableVersion) throw new Error('Check for an update first');
    if (ready) return;
    download ??= autoUpdater.downloadUpdate();
    try {
      const files = await download;
      if (!files?.length) throw new Error('Update download did not finish');
      ready = true;
    } finally {
      download = null;
    }
  });

  handle('install', () => {
    if (!supported || !ready) throw new Error('Download the update first');
    latestError = null;
    autoUpdater.quitAndInstall(false, true);
    if (latestError) throw new Error('QuickPOS could not start the installer');
  });
}

module.exports = { configureUpdater };
