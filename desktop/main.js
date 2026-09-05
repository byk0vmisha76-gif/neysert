const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const axios = require('axios');

// ---------- Чаты (несколько диалогов, до MAX_CHATS на устройство) ----------
const CHATS_PATH = () => path.join(app.getPath('userData'), 'neysert-chats.json');
const OLD_HISTORY_PATH = () => path.join(app.getPath('userData'), 'neysert-history.json');
const MAX_CHATS = 10;
const MAX_CONTEXT_MESSAGES = 30; // сколько последних сообщений отправляем модели за раз

function genChatId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function loadChats() {
  try {
    const raw = fs.readFileSync(CHATS_PATH(), 'utf-8');
    const chats = JSON.parse(raw);
    if (Array.isArray(chats) && chats.length > 0) return chats;
  } catch (e) { /* файла ещё нет — попробуем перенести старую историю ниже */ }

  // Перенос со старой версии (один общий список сообщений) в новый формат чатов
  let oldMessages = [];
  try {
    oldMessages = JSON.parse(fs.readFileSync(OLD_HISTORY_PATH(), 'utf-8'));
  } catch (e) { /* старой истории тоже нет — начинаем с чистого листа */ }

  const chats = [{ id: genChatId(), title: 'Основной', synced: true, messages: oldMessages, updatedAt: Date.now() }];
  saveChats(chats);
  return chats;
}

function saveChats(chats) {
  fs.writeFileSync(CHATS_PATH(), JSON.stringify(chats, null, 2), 'utf-8');
}

function findChat(chats, id) {
  return chats.find((c) => c.id === id) || chats[0];
}

function getActiveChatId(cfg, chats) {
  if (cfg.activeChatId && chats.find((c) => c.id === cfg.activeChatId)) return cfg.activeChatId;
  return chats[0].id;
}

// ---------- Хранилище настроек (простой JSON-файл в userData) ----------
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'neysert-config.json');

const DEFAULT_SERVER_URL = 'https://neysert.byk0vmisha76.workers.dev';

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH(), 'utf-8');
    const cfg = JSON.parse(raw);
    if (!cfg.serverUrl) cfg.serverUrl = DEFAULT_SERVER_URL; // подстраховка от старых/пустых файлов настроек
    if (!cfg.syncCode) cfg.syncCode = '';
    if (!cfg.activeChatId) cfg.activeChatId = '';
    return cfg;
  } catch (e) {
    return { serverUrl: DEFAULT_SERVER_URL, syncCode: '', activeChatId: '' };
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH(), JSON.stringify(cfg, null, 2), 'utf-8');
}

// ---------- Вызов собственного сервера Нейсерта ----------
async function callServer(messages, cfg) {
  if (!cfg.serverUrl) {
    throw new Error('Не задан адрес сервера в настройках.');
  }
  // отправляем модели только последние сообщения — чтобы длинный чат не тормозил и не зависал
  const toSend = messages.slice(-MAX_CONTEXT_MESSAGES);
  try {
    const resp = await axios.post(
      cfg.serverUrl.replace(/\/$/, '') + '/api/chat',
      { messages: toSend },
      { timeout: 45000 }
    );
    return resp.data; // { ok, text, imageUrl } или { ok:false, error }
  } catch (e) {
    if (e.code === 'ECONNABORTED') {
      throw new Error('Сервер долго не отвечает (более 45 секунд). Проверьте интернет и попробуйте ещё раз.');
    }
    throw e;
  }
}

// ---------- Синхронизация истории по коду ----------
async function syncPush(history, cfg) {
  if (!cfg.syncCode || !cfg.serverUrl) return;
  try {
    await axios.post(
      cfg.serverUrl.replace(/\/$/, '') + '/api/sync/save',
      { code: cfg.syncCode, messages: history },
      { timeout: 20000 }
    );
  } catch (e) {
    console.error('Не удалось отправить историю на синхронизацию:', e.message);
  }
}

async function syncPull(cfg) {
  if (!cfg.syncCode || !cfg.serverUrl) {
    return { ok: false, error: 'Код синхронизации или адрес сервера не заданы.' };
  }
  try {
    const resp = await axios.post(
      cfg.serverUrl.replace(/\/$/, '') + '/api/sync/load',
      { code: cfg.syncCode },
      { timeout: 20000 }
    );
    if (!resp.data.ok) {
      return { ok: false, error: resp.data.error || 'Сервер вернул ошибку без описания.' };
    }
    return { ok: true, messages: resp.data.messages || [] };
  } catch (e) {
    const detail = e.response
      ? `HTTP ${e.response.status}: ${e.response.data?.error || JSON.stringify(e.response.data)}`
      : e.message;
    return { ok: false, error: detail };
  }
}

// ---------- IPC ----------
ipcMain.handle('get-config', () => loadConfig());
ipcMain.handle('save-config', (event, cfg) => {
  const current = loadConfig();
  saveConfig({ ...current, serverUrl: cfg.serverUrl, syncCode: cfg.syncCode });
  return true;
});

// Список всех чатов + какой сейчас активен
ipcMain.handle('get-chats', () => {
  const chats = loadChats();
  const cfg = loadConfig();
  return { chats, activeChatId: getActiveChatId(cfg, chats) };
});

ipcMain.handle('set-active-chat', (event, chatId) => {
  const cfg = loadConfig();
  cfg.activeChatId = chatId;
  saveConfig(cfg);
  return true;
});

ipcMain.handle('create-chat', () => {
  let chats = loadChats();
  if (chats.length >= MAX_CHATS) {
    // освобождаем место — убираем самый старый ЛОКАЛЬНЫЙ (несинхронизируемый) чат
    const localChats = chats.filter((c) => !c.synced).sort((a, b) => a.updatedAt - b.updatedAt);
    if (localChats.length > 0) {
      chats = chats.filter((c) => c.id !== localChats[0].id);
    } else {
      chats = chats.slice(1);
    }
  }
  const chat = { id: genChatId(), title: 'Новый чат', synced: false, messages: [], updatedAt: Date.now() };
  chats.push(chat);
  saveChats(chats);
  const cfg = loadConfig();
  cfg.activeChatId = chat.id;
  saveConfig(cfg);
  return { chats, activeChatId: chat.id };
});

ipcMain.handle('delete-chat', (event, chatId) => {
  let chats = loadChats();
  if (chats.length <= 1) return { chats, activeChatId: chats[0].id }; // хотя бы один чат должен остаться
  chats = chats.filter((c) => c.id !== chatId);
  saveChats(chats);
  const cfg = loadConfig();
  if (cfg.activeChatId === chatId) {
    cfg.activeChatId = chats[0].id;
    saveConfig(cfg);
  }
  return { chats, activeChatId: getActiveChatId(cfg, chats) };
});

// Подтягивает историю ОСНОВНОГО (синхронизируемого) чата с сервера по коду
// (вызывается при запуске и сразу после того, как пользователь вводит/меняет код в Настройках)
ipcMain.handle('sync-pull', async () => {
  const cfg = loadConfig();
  if (!cfg.syncCode) return { ok: false, error: 'Код синхронизации не задан.' };

  const pullResult = await syncPull(cfg);
  if (!pullResult.ok) {
    return pullResult; // содержит точный текст ошибки
  }
  const messages = pullResult.messages;
  const chats = loadChats();
  const mainChat = chats.find((c) => c.synced) || chats[0];

  // Если на сервере уже что-то есть — используем это.
  // Если сервер пуст (первый раз с этим кодом) — отправляем то, что есть локально,
  // чтобы не потерять историю с этого устройства.
  if (messages.length === 0) {
    if (mainChat.messages.length > 0) {
      await syncPush(mainChat.messages, cfg);
    }
    return { ok: true, messages: mainChat.messages };
  } else {
    mainChat.messages = messages;
    mainChat.updatedAt = Date.now();
    saveChats(chats);
  }
  return { ok: true, messages };
});

ipcMain.handle('send-message', async (event, chatId, userText) => {
  const cfg = loadConfig();
  const chats = loadChats();
  const chat = findChat(chats, chatId);

  chat.messages.push({ role: 'user', content: userText });
  if (chat.messages.filter((m) => m.role === 'user').length === 1 && !chat.synced) {
    chat.title = userText.length > 28 ? userText.slice(0, 28) + '…' : userText;
  }
  chat.updatedAt = Date.now();
  saveChats(chats);

  try {
    const result = await callServer(chat.messages, cfg);
    if (!result.ok) {
      return { ok: false, error: result.error || 'Неизвестная ошибка сервера.' };
    }
    chat.messages.push({ role: 'assistant', content: result.text, imageUrl: result.imageUrl });
    chat.updatedAt = Date.now();
    saveChats(chats);
    if (chat.synced) syncPush(chat.messages, cfg); // не блокируем ответ пользователю
    return { ok: true, text: result.text, imageUrl: result.imageUrl };
  } catch (e) {
    return { ok: false, error: e.response?.data?.error || e.message };
  }
});

// ---------- Окно ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 900,
    height: 720,
    minWidth: 480,
    minHeight: 500,
    title: 'Нейсерт',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  Menu.setApplicationMenu(null);

  win.webContents.on('did-fail-load', (e, code, desc) => {
    console.error('Load failed:', code, desc);
  });
  win.webContents.on('render-process-gone', (e, details) => {
    console.error('Renderer crashed:', details.reason);
  });
  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    if (level >= 2) console.error('[RENDERER]', message, `${sourceId}:${line}`);
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception in main process:', err);
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
