'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('guardian', {
  pwnedCheck: (pw) => ipcRenderer.invoke('pwned-check', pw),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  defaultFolders: () => ipcRenderer.invoke('default-folders'),
  scanFolder: (dir) => ipcRenderer.invoke('scan-folder', dir),
  fullScanRoots: () => ipcRenderer.invoke('full-scan-roots'),
  fullScan: (roots) => ipcRenderer.invoke('full-scan', roots),
  appScan: () => ipcRenderer.invoke('app-scan'),
  deleteFile: (p) => ipcRenderer.invoke('delete-file', p),
  removeAutorun: (r) => ipcRenderer.invoke('remove-autorun', r),
  ransomLookup: (q) => ipcRenderer.invoke('ransom-lookup', q),
  openUrl: (u) => ipcRenderer.invoke('open-url', u),
  dnsStatus: () => ipcRenderer.invoke('dns-status'),
  dnsApply: (k) => ipcRenderer.invoke('dns-apply', k),
  dnsRestore: () => ipcRenderer.invoke('dns-restore'),
  onScanProgress: (cb) => {
    ipcRenderer.removeAllListeners('scan-progress');
    ipcRenderer.on('scan-progress', (_e, data) => cb(data));
  },
  platform: process.platform
});
