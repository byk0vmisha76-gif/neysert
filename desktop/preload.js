const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neysert', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  getHistory: () => ipcRenderer.invoke('get-history'),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  sendMessage: (text) => ipcRenderer.invoke('send-message', text),
  syncPull: () => ipcRenderer.invoke('sync-pull')
});
