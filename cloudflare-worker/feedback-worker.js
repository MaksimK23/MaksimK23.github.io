/**
 * Cloudflare Worker: приём сообщений с формы обратной связи redboar.blog/feedback/
 * и (опционально) прямых сообщений читателей Telegram-боту редакции.
 *
 * Переменные окружения (Secrets / Variables в Cloudflare Worker):
 * - TELEGRAM_BOT_TOKEN   (Secret) — токен бота из @BotFather
 * - TELEGRAM_ADMIN_CHAT_ID (Secret) — ваш chat_id или ID закрытой редакционной группы
 * - ALLOWED_ORIGIN       (Variable, опционально) — по умолчанию "https://redboar.blog"
 * - TELEGRAM_WEBHOOK_SECRET (Secret, опционально) — токен проверки webhook-запросов Telegram
 */

const ALLOWED_TYPES = new Set([
  'Разбор видео',
  'Предложить тему',
  'Ошибка в статье',
  'Вопрос редакции',
]);

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function corsHeaders(request, env) {
  const configured = (env.ALLOWED_ORIGIN || 'https://redboar.blog').trim();
  const origin = request.headers.get('Origin') || '';
  const allowedList = configured.split(',').map((s) => s.trim()).filter(Boolean);
  const isLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
  const allowOrigin =
    allowedList.includes('*') || allowedList.includes(origin) || isLocal
      ? origin || allowedList[0] || '*'
      : allowedList[0] || 'https://redboar.blog';

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

async function telegramCall(token, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!res.ok || !data.ok) {
    throw new Error(data.description || `Telegram API HTTP ${res.status}`);
  }
  return data.result;
}

async function handleSiteFeedback(request, env) {
  const headers = corsHeaders(request, env);

  const configured = (env.ALLOWED_ORIGIN || 'https://redboar.blog').trim();
  const origin = request.headers.get('Origin') || '';
  const allowedList = configured.split(',').map((s) => s.trim()).filter(Boolean);
  const isLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
  if (origin && !allowedList.includes('*') && !allowedList.includes(origin) && !isLocal) {
    return jsonResponse({ ok: false, error: 'Недопустимый источник запроса' }, 403, headers);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Некорректный JSON' }, 400, headers);
  }

  // Honeypot-ловушка для простых спам-ботов: отвечаем 200, но ничего не шлём в Telegram.
  if (body.website && String(body.website).trim() !== '') {
    return jsonResponse({ ok: true }, 200, headers);
  }

  const type = ALLOWED_TYPES.has(body.type) ? body.type : 'Обращение с сайта';
  const message = String(body.message || '').trim();
  const link = String(body.link || '').trim().slice(0, 500);
  const contact = String(body.contact || '').trim().slice(0, 200);
  const page = String(body.page || '').trim().slice(0, 300);

  if (message.length < 10 || message.length > 2000) {
    return jsonResponse(
      { ok: false, error: 'Сообщение должно содержать от 10 до 2000 символов' },
      400,
      headers,
    );
  }

  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_CHAT_ID) {
    return jsonResponse({ ok: false, error: 'Worker не настроен (отсутствуют секреты Telegram)' }, 500, headers);
  }

  const parts = [
    `<b>Новое обращение с сайта</b>`,
    `<b>Категория:</b> ${escapeHtml(type)}`,
  ];
  if (link) parts.push(`<b>Ссылка:</b> ${escapeHtml(link)}`);
  if (page) parts.push(`<b>Со страницы:</b> ${escapeHtml(page)}`);
  parts.push('');
  parts.push(escapeHtml(message));
  if (contact) {
    parts.push('');
    parts.push(`<b>Контакт для ответа:</b> ${escapeHtml(contact)}`);
  }

  try {
    await telegramCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
      text: parts.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    });
    return jsonResponse({ ok: true }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || 'Ошибка доставки в Telegram' }, 502, headers);
  }
}

async function handleTelegramWebhook(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_CHAT_ID) {
    return new Response('Missing Telegram secrets', { status: 500 });
  }

  if (env.TELEGRAM_WEBHOOK_SECRET) {
    const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
    if (secret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response('Forbidden', { status: 403 });
    }
  }

  const update = await request.json().catch(() => null);
  const msg = update && update.message;
  if (!msg || !msg.chat) return new Response('ok', { status: 200 });

  const adminId = String(env.TELEGRAM_ADMIN_CHAT_ID).trim();
  const fromChatId = String(msg.chat.id);

  // Ответ администратора на пересланное ботом сообщение отправляется обратно автору (через #uid:<id>).
  if (fromChatId === adminId) {
    const replied = msg.reply_to_message;
    const sourceText = replied && (replied.text || replied.caption || '');
    const match = sourceText.match(/#uid:(\d+)/);
    if (match && msg.text) {
      await telegramCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: match[1],
        text: `Ответ редакции «Красного Кабана»:\n\n${msg.text}`,
      }).catch(() => {});
    }
    return new Response('ok', { status: 200 });
  }

  if (msg.chat.type !== 'private') return new Response('ok', { status: 200 });

  const text = (msg.text || msg.caption || '').trim();
  if (text === '/start') {
    await telegramCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: fromChatId,
      text: [
        'Привет! Это приёмная редакции «Красного Кабана» (redboar.blog / @RedB0ar).',
        '',
        'Отправьте сюда ссылку на ролик или статью для разбора, теоретический вопрос или сообщение об ошибке.',
      ].join('\n'),
    });
    return new Response('ok', { status: 200 });
  }

  const user = msg.from || {};
  const authorName = [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Читатель';
  const username = user.username ? `@${user.username}` : 'без @username';
  const bodyText = text || '[сообщение без текста / вложение]';

  await telegramCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: adminId,
    text: [
      `<b>Сообщение боту редакции</b>`,
      `<b>От:</b> ${escapeHtml(authorName)} (${escapeHtml(username)})`,
      `#uid:${escapeHtml(fromChatId)}`,
      '',
      escapeHtml(bodyText),
    ].join('\n'),
    parse_mode: 'HTML',
  });

  await telegramCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: fromChatId,
    text: 'Спасибо! Сообщение передано в редакцию.',
  });

  return new Response('ok', { status: 200 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (request.method === 'POST' && url.pathname === '/webhook') {
      return handleTelegramWebhook(request, env);
    }

    if (request.method === 'POST') {
      return handleSiteFeedback(request, env);
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'redboar-feedback' }, 200);
    }

    return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405, corsHeaders(request, env));
  },
};
