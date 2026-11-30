const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quickposDesktopUpdater', {
  check: () => ipcRenderer.invoke('quickpos:update:check'),
  download: () => ipcRenderer.invoke('quickpos:update:download'),
  install: () => ipcRenderer.invoke('quickpos:update:install'),
});
