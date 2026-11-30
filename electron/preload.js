// Secure bridge between the renderer and the main process
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const toTransferable = async (data) => {
  if (typeof data === 'string') return data;
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
};

contextBridge.exposeInMainWorld('wtp', {
  platform: process.platform,
  trial: (() => {
    try {
      return ipcRenderer.sendSync('trial-status');
    } catch {
      return null;
    }
  })(),
  // rate pack checked by the main process at start ({ pack, file, rejected }), read before the program loads
  ratePack: (() => {
    try {
      return ipcRenderer.sendSync('rate-pack');
    } catch {
      return null;
    }
  })(),
  installRates: () => ipcRenderer.invoke('rates-install'),
  removeRates: () => ipcRenderer.invoke('rates-remove'),
  restart: () => ipcRenderer.send('restart'),
  onTrialExpired: (cb) => ipcRenderer.on('trial-expired', (_e, t) => cb(t)),
  activateLicence: (key) => ipcRenderer.invoke('licence-activate', key),
  initialFile: () => ipcRenderer.invoke('initial-file'),
  openProject: () => ipcRenderer.invoke('open-project'),
  recentProjects: () => ipcRenderer.invoke('recent-projects'),
  openRecent: (p) => ipcRenderer.invoke('open-recent', p),
  // a file dropped on the window: its path is read here (the page never sees paths) and checked by the main process
  openDropped: (file) => ipcRenderer.invoke('open-dropped', webUtils.getPathForFile(file)),
  saveProject: (content, filePath, defaultName) => ipcRenderer.invoke('save-project', content, filePath, defaultName),
  saveFile: async (defaultName, data) => ipcRenderer.invoke('save-file', defaultName, await toTransferable(data)),
  exportPDF: (html, defaultName, headerText, opts) =>
    ipcRenderer.invoke('export-pdf', html, defaultName, headerText, opts || {}),
  setTitle: (title) => ipcRenderer.send('set-title', title),
  setTheme: (theme) => ipcRenderer.send('set-theme', theme),
  quit: () => ipcRenderer.send('quit'),
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, f) => cb(f)),
  onCloseRequest: (cb) => ipcRenderer.on('close-request', () => cb()),
  closeResponse: (ok) => ipcRenderer.send('close-response', ok),
  // crash recovery, backups and error log (files in the program's app-data folder)
  autosave: (content) => ipcRenderer.send('autosave-write', content),
  readAutosave: () => ipcRenderer.invoke('autosave-read'),
  backup: (content, name) => ipcRenderer.invoke('backup-write', content, name),
  listBackups: () => ipcRenderer.invoke('backups-list'),
  readBackup: (p) => ipcRenderer.invoke('backup-read', p),
  openDataFolder: (sub) => ipcRenderer.invoke('open-data-folder', sub),
  log: (level, where, msg) => ipcRenderer.send('log', level, where, msg),
  readLog: (n) => ipcRenderer.invoke('log-read', n),
  diagnostics: () => ipcRenderer.invoke('diagnostics'),
  // --self-test=<file> (see electron/main.js)
  selfTest: (() => {
    try {
      return !!ipcRenderer.sendSync('self-test-mode');
    } catch {
      return false;
    }
  })(),
  selfTestPdf: (html) => ipcRenderer.invoke('self-test-pdf', html),
  selfTestFiles: (content) => ipcRenderer.invoke('self-test-files', content),
  selfTestDone: (res) => ipcRenderer.send('self-test-result', res),
});
