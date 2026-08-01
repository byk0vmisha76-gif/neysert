const chatEl = document.getElementById('chat');
const inputEl = document.getElementById('input');
const composerEl = document.getElementById('composer');
const sendBtn = document.getElementById('sendBtn');
const core = document.getElementById('core');
const statusText = document.getElementById('statusText');

const settingsBackdrop = document.getElementById('settingsBackdrop');
const serverUrlEl = document.getElementById('serverUrl');
const syncCodeEl = document.getElementById('syncCode');
const syncStatusEl = document.getElementById('syncStatus');

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function addMessage(role, text, imageUrl) {
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}`;

  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = role === 'user' ? 'Вы' : role === 'assistant' ? 'Нейсерт' : 'Система';
  wrap.appendChild(who);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = escapeHtml(text || '');
  wrap.appendChild(bubble);

  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'generated';
    img.src = imageUrl;
    wrap.appendChild(img);
  }

  chatEl.appendChild(wrap);
  chatEl.scrollTop = chatEl.scrollHeight;
  return wrap;
}

function setThinking(on) {
  core.classList.toggle('thinking', on);
  statusText.textContent = on ? 'думает…' : 'на связи';
  sendBtn.disabled = on;
}

async function renderHistory() {
  const history = await window.neysert.getHistory();
  chatEl.innerHTML = '';
  if (history.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.innerHTML = `<div class="core-big"></div><div>Привет, я Нейсерт.<br/>Спрашивай о чём угодно или попроси нарисовать картинку.</div>`;
    chatEl.appendChild(hint);
    return;
  }
  for (const m of history) {
    addMessage(m.role, m.content);
  }
}

composerEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';
  inputEl.style.height = 'auto';

  if (chatEl.querySelector('.empty-hint')) chatEl.innerHTML = '';
  addMessage('user', text);
  setThinking(true);

  const result = await window.neysert.sendMessage(text);
  setThinking(false);

  if (!result.ok) {
    addMessage('system', `Ошибка: ${result.error}`);
    return;
  }
  addMessage('assistant', result.text, result.imageUrl);
});

inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    composerEl.requestSubmit();
  }
});

inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
});

document.getElementById('btnClear').addEventListener('click', async () => {
  await window.neysert.clearHistory();
  renderHistory();
});

document.getElementById('btnSettings').addEventListener('click', async () => {
  const cfg = await window.neysert.getConfig();
  serverUrlEl.value = cfg.serverUrl || '';
  syncCodeEl.value = cfg.syncCode || '';
  syncStatusEl.textContent = '';
  settingsBackdrop.classList.add('open');
});

document.getElementById('btnCancelSettings').addEventListener('click', () => {
  settingsBackdrop.classList.remove('open');
});

document.getElementById('btnSaveSettings').addEventListener('click', async () => {
  const syncCode = syncCodeEl.value.trim();
  await window.neysert.saveConfig({
    serverUrl: serverUrlEl.value.trim(),
    syncCode
  });

  if (syncCode) {
    syncStatusEl.textContent = 'Синхронизация…';
    const result = await window.neysert.syncPull();
    if (result && result.ok) {
      syncStatusEl.textContent = 'Готово, история синхронизирована.';
      renderHistory();
    } else {
      syncStatusEl.textContent = `Не удалось синхронизировать: ${result?.error || 'неизвестная ошибка'}`;
      return; // не закрываем окно, чтобы человек увидел ошибку
    }
  }

  settingsBackdrop.classList.remove('open');
});

(async function init() {
  const cfg = await window.neysert.getConfig();
  if (!cfg.serverUrl) {
    settingsBackdrop.classList.add('open');
  }
  if (cfg.syncCode) {
    await window.neysert.syncPull();
  }
  renderHistory();
})();
