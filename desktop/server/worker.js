// ============================================================
// Нейсерт — серверная часть (Cloudflare Worker)
// Хранит API-ключ на сервере, чтобы конечное приложение
// работало вообще без ввода ключей пользователем.
//
// Секрет, который нужно задать в панели Cloudflare
// (Settings -> Variables and Secrets):
//   GROQ_API_KEY    — ключ с console.groq.com (диалоги)
//
// Картинки рисуются через Pollinations.ai — бесплатный сервис
// без API-ключа, отдельно настраивать ничего не нужно.
//
// KV-хранилище (Settings -> Bindings -> KV Namespace):
//   STORAGE_KV      — используется и для синхронизации истории
//                     по коду, и (опционально) для лимита
//                     запросов в день на IP. Без него сервер
//                     всё ещё работает, но синхронизация и
//                     лимит запросов отключены.
// ============================================================

const SYSTEM_PROMPT = `Тебя зовут Нейсерт. Ты личный ИИ-помощник пользователя, работающий в его собственном десктоп-приложении.

Правила:
1. Ты НИКОГДА не переходишь и не открываешь ссылки, которые пользователь прислал тебе напрямую в сообщении. Если пользователь просит открыть/посетить конкретную ссылку — вежливо объясни, что не можешь переходить по присланным пользователем ссылкам, и предложи альтернативу (например, он может сам скопировать оттуда текст и прислать тебе).
2. При этом ты МОЖЕШЬ по собственной инициативе использовать инструмент web_search, если тебе самому нужно что-то найти или изучить для ответа на вопрос пользователя (например, актуальные факты, новости, документацию). Инициатива поиска должна исходить от тебя, а не быть прямым переходом по ссылке, данной пользователем.
3. Ты умеешь создавать изображения. Если пользователь просит нарисовать/сгенерировать картинку — используй инструмент generate_image.
4. Отвечай на языке пользователя, дружелюбно, по делу, без лишней воды.`;

const tools = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Искать информацию в интернете по собственной инициативе (не для перехода по ссылкам, присланным пользователем, а для самостоятельного изучения темы).',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Поисковый запрос' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: 'Сгенерировать изображение по текстовому описанию с помощью DALL-E.',
      parameters: {
        type: 'object',
        properties: { prompt: { type: 'string', description: 'Описание изображения на английском языке для лучшего качества' } },
        required: ['prompt']
      }
    }
  }
];

function stripTags(s) {
  return s.replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

// ---------- Хэш кода синхронизации (чтобы сам код не хранился в открытом виде) ----------
async function hashCode(code) {
  const enc = new TextEncoder().encode('neysert-sync:' + code);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- web_search: скрейпинг html.duckduckgo.com ----------
async function doWebSearch(query) {
  try {
    const resp = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });
    const html = await resp.text();

    const titleRe = /<a rel="nofollow" class="result__a"[^>]*>([\s\S]*?)<\/a>/g;
    const snippetRe = /<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;

    const titles = [...html.matchAll(titleRe)].map(m => stripTags(m[1]));
    const snippets = [...html.matchAll(snippetRe)].map(m => stripTags(m[1]));

    const count = Math.min(5, titles.length);
    if (count === 0) return 'Поиск не дал результатов.';

    const lines = [];
    for (let i = 0; i < count; i++) {
      lines.push(`${i + 1}. ${titles[i] || ''}\n${snippets[i] || ''}`);
    }
    return lines.join('\n\n');
  } catch (e) {
    return `Ошибка поиска: ${e.message}`;
  }
}

// ---------- generate_image: Pollinations.ai (бесплатно, без ключа) ----------
async function doGenerateImage(prompt) {
  try {
    const clean = prompt.slice(0, 500).trim();
    if (!clean) return { error: 'Пустое описание изображения.' };
    const encoded = encodeURIComponent(clean);
    const url = `https://image.pollinations.ai/prompt/${encoded}?width=1024&height=1024&nologo=true`;
    return { url };
  } catch (e) {
    return { error: e.message };
  }
}

// ---------- Основной цикл общения с Groq (function calling) ----------
async function handleChat(messages, env) {
  if (!env.GROQ_API_KEY) {
    return { ok: false, error: 'На сервере не настроен GROQ_API_KEY.' };
  }

  let working = [{ role: 'system', content: SYSTEM_PROMPT }, ...messages];
  let imageUrl = null;

  for (let step = 0; step < 4; step++) {
    let resp, data;
    try {
      resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          messages: working,
          tools,
          tool_choice: 'auto'
        })
      });
      data = await resp.json();
    } catch (e) {
      return { ok: false, error: `Не удалось связаться с Groq: ${e.message}` };
    }

    if (!resp.ok) {
      const apiErr = data.error;
      return {
        ok: false,
        error: `Groq API (${resp.status}): ${apiErr?.message || 'неизвестная ошибка'}${apiErr?.code ? ' [' + apiErr.code + ']' : ''}`
      };
    }

    const msg = data.choices[0].message;

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      working.push(msg);
      for (const call of msg.tool_calls) {
        const fname = call.function.name;
        let args = {};
        try { args = JSON.parse(call.function.arguments); } catch (e) {}

        let toolResultText = '';
        if (fname === 'web_search') {
          toolResultText = await doWebSearch(args.query);
        } else if (fname === 'generate_image') {
          const result = await doGenerateImage(args.prompt);
          if (result.url) {
            imageUrl = result.url;
            toolResultText = `Изображение успешно сгенерировано. URL: ${result.url}`;
          } else {
            toolResultText = `Не удалось сгенерировать изображение: ${result.error}`;
          }
        } else {
          toolResultText = 'Неизвестный инструмент.';
        }

        working.push({ role: 'tool', tool_call_id: call.id, content: toolResultText });
      }
      continue; // ещё один запрос к модели с результатами инструментов
    }

    return { ok: true, text: msg.content || '', imageUrl };
  }

  return { ok: true, text: 'Превышено число шагов обработки запроса.', imageUrl };
}

// ---------- Простой лимит запросов по IP (нужен STORAGE_KV, необязательно) ----------
async function isRateLimited(kv, ip) {
  const DAILY_LIMIT = 60;
  const key = `rl:${ip}:${new Date().toISOString().slice(0, 10)}`;
  const current = parseInt((await kv.get(key)) || '0', 10);
  if (current >= DAILY_LIMIT) return true;
  await kv.put(key, String(current + 1), { expirationTtl: 60 * 60 * 26 });
  return false;
}

// ---------- Синхронизация истории по коду (нужен STORAGE_KV) ----------
async function syncSave(kv, code, messages) {
  const hash = await hashCode(code);
  await kv.put(`hist:${hash}`, JSON.stringify(messages), { expirationTtl: 60 * 60 * 24 * 90 }); // хранится 90 дней
}

async function syncLoad(kv, code) {
  const hash = await hashCode(code);
  const raw = await kv.get(`hist:${hash}`);
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
}

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() }
  });
}

// ---------- Точка входа ----------
export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      // Ловим абсолютно любую внутреннюю ошибку и возвращаем её текстом,
      // чтобы вместо непонятной страницы Cloudflare (Error 1101) видеть
      // ровно то, что пошло не так.
      return jsonResponse({ ok: false, error: 'Внутренняя ошибка сервера: ' + (e && e.message ? e.message : String(e)) }, 500);
    }
  }
};

async function route(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders() });
    }

    const url = new URL(request.url);

    if (url.pathname === '/api/chat' && request.method === 'POST') {
      if (env.STORAGE_KV) {
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const limited = await isRateLimited(env.STORAGE_KV, ip);
        if (limited) {
          return jsonResponse({ ok: false, error: 'Превышен дневной лимит сообщений. Попробуйте завтра.' }, 429);
        }
      }

      let body;
      try {
        body = await request.json();
      } catch (e) {
        return jsonResponse({ ok: false, error: 'Некорректный JSON в теле запроса.' }, 400);
      }

      if (!Array.isArray(body.messages)) {
        return jsonResponse({ ok: false, error: 'Отсутствует поле messages.' }, 400);
      }

      const result = await handleChat(body.messages, env);
      return jsonResponse(result, result.ok ? 200 : 500);
    }

    if (url.pathname === '/api/sync/save' && request.method === 'POST') {
      if (!env.STORAGE_KV) {
        return jsonResponse({ ok: false, error: 'На сервере не настроено хранилище (STORAGE_KV).' }, 500);
      }
      let body;
      try {
        body = await request.json();
      } catch (e) {
        return jsonResponse({ ok: false, error: 'Некорректный JSON в теле запроса.' }, 400);
      }
      if (!body.code || typeof body.code !== 'string' || !Array.isArray(body.messages)) {
        return jsonResponse({ ok: false, error: 'Нужны поля code и messages.' }, 400);
      }
      await syncSave(env.STORAGE_KV, body.code, body.messages);
      return jsonResponse({ ok: true }, 200);
    }

    if (url.pathname === '/api/sync/load' && request.method === 'POST') {
      if (!env.STORAGE_KV) {
        return jsonResponse({ ok: false, error: 'На сервере не настроено хранилище (STORAGE_KV).' }, 500);
      }
      let body;
      try {
        body = await request.json();
      } catch (e) {
        return jsonResponse({ ok: false, error: 'Некорректный JSON в теле запроса.' }, 400);
      }
      if (!body.code || typeof body.code !== 'string') {
        return jsonResponse({ ok: false, error: 'Нужно поле code.' }, 400);
      }
      const messages = await syncLoad(env.STORAGE_KV, body.code);
      return jsonResponse({ ok: true, messages }, 200);
    }

    if (url.pathname === '/' || url.pathname === '') {
      return jsonResponse({ status: 'Нейсерт-сервер работает.' }, 200);
    }

    return jsonResponse({ ok: false, error: 'Не найдено' }, 404);
}
