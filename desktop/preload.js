const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neysert', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  syncPull: () => ipcRenderer.invoke('sync-pull'),

  getChats: () => ipcRenderer.invoke('get-chats'),
  setActiveChat: (chatId) => ipcRenderer.invoke('set-active-chat', chatId),
  createChat: () => ipcRenderer.invoke('create-chat'),
  deleteChat: (chatId) => ipcRenderer.invoke('delete-chat', chatId),
  sendMessage: (chatId, text) => ipcRenderer.invoke('send-message', chatId, text)
});
