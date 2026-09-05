const chatEl = document.getElementById('chat');
const inputEl = document.getElementById('input');
const composerEl = document.getElementById('composer');
const sendBtn = document.getElementById('sendBtn');
const core = document.getElementById('core');
const statusText = document.getElementById('statusText');
const chatListEl = document.getElementById('chatList');

const settingsBackdrop = document.getElementById('settingsBackdrop');
const serverUrlEl = document.getElementById('serverUrl');
const syncCodeEl = document.getElementById('syncCode');
const syncStatusEl = document.getElementById('syncStatus');

let chatsState = { chats: [], activeChatId: null };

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

function getActiveChat() {
  return chatsState.chats.find((c) => c.id === chatsState.activeChatId) || chatsState.chats[0];
}

function chatPreview(chat) {
  const last = chat.messages[chat.messages.length - 1];
  if (!last) return 'Пусто';
  const text = (last.content || '').replace(/\s+/g, ' ').trim();
  return text.length > 34 ? text.slice(0, 34) + '…' : (text || '…');
}

function renderChatMessages() {
  const chat = getActiveChat();
  chatEl.innerHTML = '';
  if (!chat || chat.messages.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.innerHTML = `<div class="core-big"></div><div>Привет, я Нейсерт.<br/>Спрашивай о чём угодно или попроси нарисовать картинку.</div>`;
    chatEl.appendChild(hint);
    return;
  }
  for (const m of chat.messages) {
    addMessage(m.role, m.content, m.imageUrl);
  }
}

function renderChatList() {
  const sorted = [...chatsState.chats].sort((a, b) => b.updatedAt - a.updatedAt);
  chatListEl.innerHTML = '';

  for (const chat of sorted) {
    const row = document.createElement('div');
    row.className = 'chat-row' + (chat.id === chatsState.activeChatId ? ' active' : '');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'chat-row-main';
    main.innerHTML = `
      <div class="chat-row-title">${escapeHtml(chat.title || 'Без названия')}${chat.synced ? '<span class="sync-badge">🔄</span>' : ''}</div>
      <div class="chat-row-sub">${escapeHtml(chatPreview(chat))}</div>
    `;
    main.addEventListener('click', async () => {
      await window.neysert.setActiveChat(chat.id);
      chatsState.activeChatId = chat.id;
      renderChatList();
      renderChatMessages();
    });
    row.appendChild(main);

    if (!chat.synced) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chat-row-delete';
      delBtn.title = 'Удалить чат';
      delBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z"/></svg>`;
      delBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (chatsState.chats.length <= 1) return;
        if (!confirm(`Удалить чат «${chat.title}»? Это действие необратимо.`)) return;
        const result = await window.neysert.deleteChat(chat.id);
        chatsState = result;
        renderChatList();
        renderChatMessages();
      });
      row.appendChild(delBtn);
    }

    chatListEl.appendChild(row);
  }
}

async function refreshChats() {
  chatsState = await window.neysert.getChats();
  renderChatList();
  renderChatMessages();
}

composerEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';
  inputEl.style.height = 'auto';

  const chat = getActiveChat();
  if (chatEl.querySelector('.empty-hint')) chatEl.innerHTML = '';
  addMessage('user', text);
  setThinking(true);

  const result = await window.neysert.sendMessage(chat.id, text);
  setThinking(false);

  if (!result.ok) {
    addMessage('system', `Ошибка: ${result.error}`);
    return;
  }
  addMessage('assistant', result.text, result.imageUrl);

  // обновляем список чатов в фоне — подтянется новый заголовок/превью без перерисовки самого диалога
  chatsState = await window.neysert.getChats();
  renderChatList();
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

document.getElementById('btnNewChat').addEventListener('click', async () => {
  const result = await window.neysert.createChat();
  chatsState = result;
  renderChatList();
  renderChatMessages();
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
      syncStatusEl.textContent = 'Готово, основной чат синхронизирован.';
      await refreshChats();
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
  await refreshChats();
})();
