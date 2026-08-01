const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const axios = require('axios');

// ---------- Хранилище настроек (простой JSON-файл в userData) ----------
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'neysert-config.json');

const DEFAULT_SERVER_URL = 'https://neysert.byk0vmisha76.workers.dev';

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH(), 'utf-8');
    const cfg = JSON.parse(raw);
    if (!cfg.serverUrl) cfg.serverUrl = DEFAULT_SERVER_URL; // подстраховка от старых/пустых файлов настроек
    if (!cfg.syncCode) cfg.syncCode = '';
    return cfg;
  } catch (e) {
    return { serverUrl: DEFAULT_SERVER_URL, syncCode: '' };
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH(), JSON.stringify(cfg, null, 2), 'utf-8');
}

// ---------- История чата (тоже простой JSON-файл) ----------
const HISTORY_PATH = () => path.join(app.getPath('userData'), 'neysert-history.json');

function loadHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_PATH(), 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
}

function saveHistory(history) {
  fs.writeFileSync(HISTORY_PATH(), JSON.stringify(history, null, 2), 'utf-8');
}

// ---------- Вызов собственного сервера Нейсерта ----------
async function callServer(messages, cfg) {
  if (!cfg.serverUrl) {
    throw new Error('Не задан адрес сервера в настройках.');
  }
  const resp = await axios.post(
    cfg.serverUrl.replace(/\/$/, '') + '/api/chat',
    { messages },
    { timeout: 90000 }
  );
  return resp.data; // { ok, text, imageUrl } или { ok:false, error }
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
ipcMain.handle('save-config', (event, cfg) => { saveConfig(cfg); return true; });
ipcMain.handle('get-history', () => loadHistory());
ipcMain.handle('clear-history', () => { saveHistory([]); return true; });

// Подтягивает историю с сервера по коду синхронизации (вызывается при запуске
// и сразу после того, как пользователь вводит/меняет код в Настройках)
ipcMain.handle('sync-pull', async () => {
  const cfg = loadConfig();
  if (!cfg.syncCode) return { ok: false, error: 'Код синхронизации не задан.' };

  const pullResult = await syncPull(cfg);
  if (!pullResult.ok) {
    return pullResult; // содержит точный текст ошибки
  }
  const messages = pullResult.messages;

  // Если на сервере уже что-то есть — используем это.
  // Если сервер пуст (первый раз с этим кодом) — отправляем то, что есть локально,
  // чтобы не потерять историю с этого устройства.
  if (messages.length === 0) {
    const local = loadHistory();
    if (local.length > 0) {
      await syncPush(local, cfg);
      return { ok: true, messages: local };
    }
  } else {
    saveHistory(messages);
  }
  return { ok: true, messages };
});

ipcMain.handle('send-message', async (event, userText) => {
  const cfg = loadConfig();
  let history = loadHistory();
  history.push({ role: 'user', content: userText });

  try {
    const result = await callServer(history, cfg);
    if (!result.ok) {
      return { ok: false, error: result.error || 'Неизвестная ошибка сервера.' };
    }
    history.push({ role: 'assistant', content: result.text });
    saveHistory(history);
    syncPush(history, cfg); // не блокируем ответ пользователю, ошибки логируются внутри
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
