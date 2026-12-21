#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SITE_URL = (process.env.SITE_URL || 'https://redboar.blog').replace(/\/+$/, '');
const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHANNEL_ID = (process.env.TELEGRAM_CHANNEL_ID || '@RedB0ar').trim();

function resolveFeedbackUrl() {
  const override = (process.env.TELEGRAM_FEEDBACK_URL || '').trim();
  if (override) return override;
  const channelSlug = CHANNEL_ID.replace(/^@/, '');
  if (/^[A-Za-z0-9_]+$/.test(channelSlug)) {
    return `https://t.me/${channelSlug}?direct`;
  }
  let bot = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  if (!bot && fs.existsSync('hugo.toml')) {
    const cfg = fs.readFileSync('hugo.toml', 'utf8');
    const m = cfg.match(/^\s*telegram_bot\s*=\s*["']([^"']*)["']/m);
    if (m) bot = m[1].trim().replace(/^@/, '');
  }
  return bot ? `https://t.me/${bot}` : `${SITE_URL}/feedback/`;
}

function parseArgs(argv) {
  const opts = { dryRun: false, article: '', headSha: '', mode: 'publish' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--article') opts.article = argv[++i] || '';
    else if (a === '--head') opts.headSha = argv[++i] || '';
    else if (a === '--mode') opts.mode = argv[++i] || 'publish';
  }
  return opts;
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseFrontMatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  const fmText = match[1];
  const body = match[2] || '';

  const scalar = (key) => {
    const m = fmText.match(new RegExp(`^${key}:\\s*(.*)$`, 'm'));
    if (!m) return '';
    let v = m[1].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    return v.trim();
  };

  let tags = [];
  const rawTags = scalar('tags');
  if (rawTags.startsWith('[') && rawTags.endsWith(']')) {
    tags = rawTags
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, '').trim())
      .filter(Boolean);
  }

  return {
    title: scalar('title'),
    description: scalar('description'),
    date: scalar('date'),
    slug: scalar('slug'),
    draft: scalar('draft') === 'true',
    image: scalar('image'),
    audio: scalar('audio'),
    tags,
    body,
  };
}

function detectFormat(body) {
  if (/youtube(?:-nocookie)?\.com\/embed\//.test(body)) {
    return { label: 'Разбор видео', icon: '🎬' };
  }
  if (/doc-reader/.test(body)) {
    return { label: 'Анализ документа', icon: '📄' };
  }
  return { label: 'Новая статья', icon: '📕' };
}

function formatHashtags(tags) {
  return tags
    .slice(0, 6)
    .map((t) =>
      '#' +
      t
        .trim()
        .replace(/[^\p{L}\p{N}_-]+/gu, '_')
        .replace(/-+/g, '_')
        .replace(/^_+|_+$/g, ''),
    )
    .filter((t) => t.length > 1)
    .join(' ');
}

function getSortedArticlesAsc() {
  const dir = path.resolve('content/articles');
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const rel = path.join('content/articles', name);
      const parsed = parseFrontMatter(fs.readFileSync(rel, 'utf8'));
      const ts = parsed && !parsed.draft && parsed.date ? Date.parse(parsed.date) : NaN;
      return Number.isNaN(ts) ? null : { rel, ts };
    })
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts);
}

function resolveArticleTargets(spec) {
  if (spec === 'all') {
    return getSortedArticlesAsc().map((x) => x.rel);
  }
  if (spec === 'latest') {
    const sorted = getSortedArticlesAsc();
    return sorted.length ? [sorted[sorted.length - 1].rel] : [];
  }
  const oldestMatch = spec.match(/^oldest(?::(\d+))?$/);
  if (oldestMatch) {
    const count = Math.max(1, parseInt(oldestMatch[1] || '1', 10));
    return getSortedArticlesAsc().slice(0, count).map((x) => x.rel);
  }
  const sliceMatch = spec.match(/^slice:(\d+):(\d+)$/);
  if (sliceMatch) {
    const start = parseInt(sliceMatch[1], 10);
    const end = parseInt(sliceMatch[2], 10);
    return getSortedArticlesAsc().slice(start, end).map((x) => x.rel);
  }
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((file) => {
      if (!fs.existsSync(file)) throw new Error(`Файл не найден: ${file}`);
      return file;
    });
}

function findAddedArticlesInCommit(headSha) {
  const sha = headSha || 'HEAD';
  const out = execFileSync(
    'git',
    ['diff-tree', '--no-commit-id', '--name-only', '--diff-filter=A', '-r', sha],
    { encoding: 'utf8' },
  );
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => /^content\/articles\/[^/]+\.md$/i.test(s) && fs.existsSync(s));
}

async function waitForUrl(url, maxWaitMs = 120000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (res.ok) return true;
    } catch {
      // ignore transient network errors while Pages CDN updates
    }
    await new Promise((r) => setTimeout(r, 10000));
  }
  return false;
}

function buildCaption(article, articleUrl) {
  const fmt = detectFormat(article.body);
  const titleHtml = `<a href="${escapeHtml(articleUrl)}"><b>${escapeHtml(article.title)}</b></a>`;
  const header = `${fmt.icon} <b>${fmt.label}</b>\n\n${titleHtml}`;
  const hashtags = formatHashtags(article.tags);
  const footerLines = [];
  if (article.audio) footerLines.push('🎧 <i>На сайте доступна аудиоверсия</i>');
  if (hashtags) footerLines.push(escapeHtml(hashtags));
  const footer = footerLines.length ? `\n\n${footerLines.join('\n')}` : '';

  let desc = article.description || '';
  const overhead = header.length + footer.length + 8;
  const maxDescLen = Math.max(120, 950 - overhead);
  if (desc.length > maxDescLen) {
    desc = `${desc.slice(0, maxDescLen - 1).trimEnd()}…`;
  }

  return `${header}${desc ? `\n\n${escapeHtml(desc)}` : ''}${footer}`;
}

async function fetchChannelMessageMap() {
  const channelSlug = CHANNEL_ID.replace(/^@/, '');
  if (!/^[A-Za-z0-9_]+$/.test(channelSlug)) {
    throw new Error(`Редактирование по ленте поддерживается только для публичного @username канала (получено: ${CHANNEL_ID}).`);
  }
  const map = new Map();
  let beforeId = null;
  const escapedHost = SITE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const slugRe = new RegExp(`${escapedHost}/([a-z0-9-]+)/`);
  const postSplit = `data-post="${channelSlug}/`;

  for (let page = 0; page < 25; page += 1) {
    const url = beforeId
      ? `https://t.me/s/${channelSlug}?before=${beforeId}`
      : `https://t.me/s/${channelSlug}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Не удалось загрузить ${url}: HTTP ${res.status}`);
    const html = await res.text();
    const blocks = html.split(postSplit).slice(1);
    if (!blocks.length) break;

    let minOnPage = Infinity;
    for (const block of blocks) {
      const idStr = block.split('"', 1)[0];
      const msgId = parseInt(idStr, 10);
      if (Number.isNaN(msgId)) continue;
      if (msgId < minOnPage) minOnPage = msgId;
      const m = block.match(slugRe);
      if (m) {
        const isAudio = block.includes('tgme_widget_message_document_icon accent_bg audio');
        const prev = map.get(m[1]);
        if (!prev) {
          map.set(m[1], { id: msgId, isAudio });
        } else if (prev.isAudio && !isAudio) {
          map.set(m[1], { id: msgId, isAudio });
        } else if (prev.isAudio === isAudio && msgId > prev.id) {
          map.set(m[1], { id: msgId, isAudio });
        }
      }
    }
    if (!Number.isFinite(minOnPage) || !html.includes('data-before=') || (beforeId !== null && minOnPage >= beforeId)) {
      break;
    }
    beforeId = minOnPage;
  }
  const result = new Map();
  for (const [slug, info] of map.entries()) result.set(slug, info.id);
  return result;
}

async function callTelegram(method, payload, attempt = 0) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (res.status === 429 && attempt < 2) {
    const waitSec = Number(data?.parameters?.retry_after || 5) + 1;
    await new Promise((r) => setTimeout(r, waitSec * 1000));
    return callTelegram(method, payload, attempt + 1);
  }
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} error: ${data.description || `HTTP ${res.status}`}`);
  }
  return data.result;
}

async function callTelegramMultipart(method, formData, attempt = 0) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    body: formData,
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (res.status === 429 && attempt < 2) {
    const waitSec = Number(data?.parameters?.retry_after || 5) + 1;
    await new Promise((r) => setTimeout(r, waitSec * 1000));
    return callTelegramMultipart(method, formData, attempt + 1);
  }
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} error: ${data.description || `HTTP ${res.status}`}`);
  }
  return data.result;
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function buildAudioCaption(article, articleUrl, audioMeta) {
  const durLabel = audioMeta && audioMeta.duration ? ` (${fmtDuration(audioMeta.duration)})` : '';
  const titleHtml = `<a href="${escapeHtml(articleUrl)}"><b>${escapeHtml(article.title)}</b></a>`;
  const header = `🎧 <b>Аудиоверсия статьи${durLabel}</b>\n\n${titleHtml}`;
  const hashtags = formatHashtags(article.tags);
  const footer = hashtags ? `\n\n${escapeHtml(hashtags)}` : '';

  let lines = [];
  if (audioMeta && Array.isArray(audioMeta.tgLines) && audioMeta.tgLines.length) {
    lines = audioMeta.tgLines;
  } else if (audioMeta && Array.isArray(audioMeta.chapters) && audioMeta.chapters.length) {
    lines = audioMeta.chapters.map((c) => {
      const prefix = c.level === 3 ? '· ' : '';
      return `${prefix}${fmtDuration(c.start)} ${String(c.title || '').slice(0, 42)}`;
    });
  }

  let bodyBlock = '';
  if (lines.length) {
    const formattedLines = lines.map((line) => {
      if (!line) return '';
      if (/^[├└·]/.test(line)) return escapeHtml(line);
      const m = line.match(/^(\d+(?::\d{2})+)\s+(.+)$/);
      if (m) return `${m[1]} <b>${escapeHtml(m[2])}</b>`;
      return escapeHtml(line);
    });
    const tcHtml = `<b>Таймкоды</b>\n\n${formattedLines.join('\n')}`;
    bodyBlock = `\n\n<blockquote expandable>${tcHtml}</blockquote>`;
  } else if (article.description) {
    bodyBlock = `\n\n${escapeHtml(article.description)}`;
  }

  const caption = `${header}${bodyBlock}${footer}`;
  const plainLen = caption
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').length;
  if (plainLen > 1024) {
    throw new Error(`Подпись для аудио слишком длинная: ${plainLen} / 1024 символов.`);
  }
  return caption;
}

async function processArticle(filePath, { mode, dryRun, waitForLive, channelMap }) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const article = parseFrontMatter(raw);
  if (!article || !article.title) {
    console.log(`Пропуск ${filePath}: не найден корректный front matter.`);
    return;
  }
  if (article.draft) {
    console.log(`Пропуск ${filePath}: draft: true.`);
    return;
  }

  const baseName = path.basename(filePath, '.md');
  const slug = article.slug || baseName;
  const articleUrl = `${SITE_URL}/${slug}/`;
  const imagePath = article.image
    ? article.image.replace(/^\/+/, '')
    : `og/${baseName}.png`;
  const imageUrl = /^https?:\/\//i.test(imagePath)
    ? imagePath
    : `${SITE_URL}/${imagePath}`;

  const existingId = channelMap ? channelMap.get(slug) : undefined;
  const effectiveMode = mode === 'upsert' ? (existingId ? 'update' : 'publish') : mode;

  if ((effectiveMode === 'update' || effectiveMode === 'update-media' || effectiveMode === 'update-audio' || effectiveMode === 'reply-audio' || effectiveMode === 'update-buttons') && !existingId) {
    console.log(`Пропуск ${slug}: пост не найден в ${CHANNEL_ID}.`);
    return;
  }

  if (waitForLive && effectiveMode === 'publish') {
    console.log(`Ожидание доступности ${articleUrl} на GitHub Pages...`);
    const ok = await waitForUrl(articleUrl);
    if (!ok) {
      throw new Error(`Страница ${articleUrl} не стала доступна за отведённое время.`);
    }
  }

  const caption = buildCaption(article, articleUrl);
  const feedbackUrl = resolveFeedbackUrl();
  const pdfUrl = `${SITE_URL}/pdf/${slug}.pdf`;
  const replyMarkup = {
    inline_keyboard: [
      [{ text: 'Читать статью →', url: articleUrl }],
      [{ text: 'Скачать PDF-версию статьи', url: pdfUrl }],
      [{ text: 'Предложить разбор / Связь с редакцией', url: feedbackUrl }],
    ],
  };

  if (effectiveMode === 'update-buttons') {
    if (dryRun) {
      console.log(`--- DRY RUN (update-buttons #${existingId}) ---`);
      console.log('Buttons:', JSON.stringify(replyMarkup));
      return;
    }
    try {
      await callTelegram('editMessageReplyMarkup', {
        chat_id: CHANNEL_ID,
        message_id: existingId,
        reply_markup: replyMarkup,
      });
      console.log(`Обновлены кнопки поста #${existingId} в ${CHANNEL_ID}: ${article.title}`);
    } catch (err) {
      if (/message is not modified/i.test(err.message)) {
        console.log(`Кнопки без изменений (#${existingId}): ${article.title}`);
      } else {
        throw err;
      }
    }
    return;
  }

  if (effectiveMode === 'update-audio' || effectiveMode === 'reply-audio') {
    const metaPath = path.resolve('static/audio', `${slug}.json`);
    const audioMeta = fs.existsSync(metaPath)
      ? JSON.parse(fs.readFileSync(metaPath, 'utf8'))
      : null;
    const audioCaption = buildAudioCaption(article, articleUrl, audioMeta);
    const repo = process.env.GITHUB_REPOSITORY || 'MaksimK23/MaksimK23.github.io';
    const audioUrl = article.audio || `https://github.com/${repo}/releases/download/audio/${slug}.mp3`;
    if (dryRun) {
      console.log(`--- DRY RUN (${effectiveMode} #${existingId}) ---`);
      console.log('Channel:', CHANNEL_ID);
      console.log('Audio:', audioUrl);
      console.log('Caption:\n' + audioCaption);
      console.log('Buttons:', JSON.stringify(replyMarkup));
      return;
    }
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) {
      throw new Error(`Не удалось загрузить аудио ${audioUrl}: HTTP ${audioRes.status}`);
    }
    const audioBuf = await audioRes.arrayBuffer();
    if (audioBuf.byteLength > 49.5 * 1024 * 1024) {
      throw new Error(`MP3 превышает лимит Telegram Bot API (50 МБ): ${(audioBuf.byteLength / 1048576).toFixed(2)} МБ`);
    }
    const thumbPath = path.resolve('static/audio/cover-thumb.jpg');
    const form = new FormData();
    form.append('chat_id', CHANNEL_ID);
    form.append('reply_markup', JSON.stringify(replyMarkup));
    form.append('audio', new Blob([audioBuf], { type: 'audio/mpeg' }), `${slug}.mp3`);

    if (effectiveMode === 'reply-audio') {
      form.append('reply_parameters', JSON.stringify({ message_id: existingId }));
      form.append('caption', audioCaption);
      form.append('parse_mode', 'HTML');
      form.append('title', article.title.slice(0, 128));
      form.append('performer', 'Красный Кабан');
      form.append('duration', String(Math.round((audioMeta && audioMeta.duration) || 0)));
      if (fs.existsSync(thumbPath)) {
        form.append('thumbnail', new Blob([fs.readFileSync(thumbPath)], { type: 'image/jpeg' }), 'thumb.jpg');
      }
      const sent = await callTelegramMultipart('sendAudio', form);
      console.log(`Опубликована аудиоверсия (ответ на #${existingId}) в ${CHANNEL_ID}: msg #${sent.message_id} (${(audioBuf.byteLength / 1048576).toFixed(2)} МБ)`);
      return;
    }

    const mediaObj = {
      type: 'audio',
      media: 'attach://audio',
      caption: audioCaption,
      parse_mode: 'HTML',
      title: article.title.slice(0, 128),
      performer: 'Красный Кабан',
      duration: Math.round((audioMeta && audioMeta.duration) || 0),
    };
    form.append('message_id', String(existingId));
    if (fs.existsSync(thumbPath)) {
      mediaObj.thumbnail = 'attach://thumb';
      form.append('thumb', new Blob([fs.readFileSync(thumbPath)], { type: 'image/jpeg' }), 'thumb.jpg');
    }
    form.append('media', JSON.stringify(mediaObj));
    await callTelegramMultipart('editMessageMedia', form);
    console.log(`Пост #${existingId} обновлён на аудиоверсию в ${CHANNEL_ID}: ${article.title} (${(audioBuf.byteLength / 1048576).toFixed(2)} МБ)`);
    return;
  }

  if (dryRun) {
    console.log(`--- DRY RUN (${effectiveMode}${existingId ? ` #${existingId}` : ''}) ---`);
    console.log('Channel:', CHANNEL_ID);
    console.log('Image:', imageUrl);
    console.log('Caption:\n' + caption);
    console.log('Buttons:', JSON.stringify(replyMarkup));
    return;
  }

  if (effectiveMode === 'update-media') {
    const fetchUrl = `${imageUrl}${imageUrl.includes('?') ? '&' : '?'}v=${Date.now()}`;
    const imgRes = await fetch(fetchUrl);
    if (!imgRes.ok) {
      throw new Error(`Не удалось загрузить обложку ${imageUrl}: HTTP ${imgRes.status}`);
    }
    const buf = await imgRes.arrayBuffer();
    const contentType = imgRes.headers.get('content-type') || 'image/png';
    const ext = contentType.includes('jpeg') ? 'jpg' : 'png';
    const form = new FormData();
    form.append('chat_id', CHANNEL_ID);
    form.append('message_id', String(existingId));
    form.append(
      'media',
      JSON.stringify({
        type: 'photo',
        media: 'attach://cover',
        caption,
        parse_mode: 'HTML',
      }),
    );
    form.append('reply_markup', JSON.stringify(replyMarkup));
    form.append('cover', new Blob([buf], { type: contentType }), `${baseName}.${ext}`);
    try {
      await callTelegramMultipart('editMessageMedia', form);
      console.log(`Обновлена обложка поста #${existingId} в ${CHANNEL_ID}: ${article.title}`);
    } catch (err) {
      if (/message is not modified/i.test(err.message)) {
        console.log(`Без изменений (#${existingId}): ${article.title}`);
      } else {
        throw err;
      }
    }
    return;
  }

  if (effectiveMode === 'update') {
    try {
      await callTelegram('editMessageCaption', {
        chat_id: CHANNEL_ID,
        message_id: existingId,
        caption,
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
      });
      console.log(`Обновлён пост #${existingId} в ${CHANNEL_ID}: ${article.title}`);
    } catch (err) {
      if (/message is not modified/i.test(err.message)) {
        console.log(`Без изменений (#${existingId}): ${article.title}`);
      } else if (/there is no caption/i.test(err.message)) {
        await callTelegram('editMessageText', {
          chat_id: CHANNEL_ID,
          message_id: existingId,
          text: caption,
          parse_mode: 'HTML',
          disable_web_page_preview: false,
          reply_markup: replyMarkup,
        });
        console.log(`Обновлён текстовый пост #${existingId} в ${CHANNEL_ID}: ${article.title}`);
      } else {
        throw err;
      }
    }
    return;
  }

  const imageReady = await waitForUrl(imageUrl, 30000);
  if (imageReady) {
    await callTelegram('sendPhoto', {
      chat_id: CHANNEL_ID,
      photo: imageUrl,
      caption,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
    console.log(`Опубликовано фото-постом в ${CHANNEL_ID}: ${article.title}`);
  } else {
    await callTelegram('sendMessage', {
      chat_id: CHANNEL_ID,
      text: caption,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
      reply_markup: replyMarkup,
    });
    console.log(`Опубликовано текстовым постом в ${CHANNEL_ID}: ${article.title}`);
  }
}

function buildWelcomeMessage() {
  const indexRaw = fs.readFileSync('content/_index.md', 'utf8');
  const parsed = parseFrontMatter(indexRaw);
  const tagline = (parsed && parsed.tagline) || '';
  let siteTagline = tagline;
  if (!siteTagline) {
    const m = indexRaw.match(/^tagline:\s*["']([^"']*)["']/m);
    if (m) siteTagline = m[1].trim();
  }
  const about = (parsed && parsed.body ? parsed.body : '').trim();
  const feedbackUrl = resolveFeedbackUrl();
  const parts = ['<b>Красный Кабан</b>'];
  if (siteTagline) parts.push(`<i>${escapeHtml(siteTagline)}</i>`);
  if (about) {
    parts.push('');
    parts.push(escapeHtml(about));
  }
  parts.push('');
  parts.push(
    'В канале публикуются анонсы разборов видео, документов, исторических событий и теоретических вопросов — со ссылками на полные статьи, проверенную библиографию и печатные PDF-версии на сайте.',
  );
  parts.push('');
  parts.push('<b>Связь с редакцией</b>');
  parts.push(
    `Присылайте ссылки на ролики, темы для разбора и замечания по статьям в сообщения каналу или через <a href="${escapeHtml(SITE_URL)}/feedback/">форму на сайте</a>.`,
  );

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: 'Сайт redboar.blog', url: `${SITE_URL}/` },
        { text: 'Написать в канал', url: feedbackUrl },
      ],
    ],
  };

  return { text: parts.join('\n'), replyMarkup };
}

async function handleWelcomePost(spec, { mode, dryRun }) {
  const msgIdMatch = spec.match(/^welcome:(\d+)$/);
  const messageId = msgIdMatch ? parseInt(msgIdMatch[1], 10) : 3;
  const { text, replyMarkup } = buildWelcomeMessage();

  if (dryRun) {
    console.log(`--- DRY RUN (welcome ${mode} #${messageId}) ---`);
    console.log('Channel:', CHANNEL_ID);
    console.log('Text:\n' + text);
    console.log('Buttons:', JSON.stringify(replyMarkup));
    return;
  }

  if (mode === 'publish') {
    await callTelegram('sendMessage', {
      chat_id: CHANNEL_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
      reply_markup: replyMarkup,
    });
    console.log(`Опубликован приветственный пост в ${CHANNEL_ID}`);
    return;
  }

  try {
    await callTelegram('editMessageText', {
      chat_id: CHANNEL_ID,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
      reply_markup: replyMarkup,
    });
    console.log(`Обновлён приветственный пост #${messageId} в ${CHANNEL_ID}`);
  } catch (err) {
    if (/message is not modified/i.test(err.message)) {
      console.log(`Приветственный пост #${messageId} без изменений.`);
    } else {
      throw err;
    }
  }
}

async function handleMsgAction(spec, { mode, dryRun }) {
  const m = spec.match(/^msg:(\d+):([a-z0-9-]+)$/);
  if (!m) throw new Error(`Ожидался формат msg:<messageId>:<slug>, получено: ${spec}`);
  const messageId = parseInt(m[1], 10);
  const slug = m[2];
  const articleUrl = `${SITE_URL}/${slug}/`;
  const pdfUrl = `${SITE_URL}/pdf/${slug}.pdf`;
  const feedbackUrl = resolveFeedbackUrl();
  const replyMarkup = {
    inline_keyboard: [
      [{ text: 'Читать статью →', url: articleUrl }],
      [{ text: 'Скачать PDF-версию статьи', url: pdfUrl }],
      [{ text: 'Предложить разбор / Связь с редакцией', url: feedbackUrl }],
    ],
  };

  if (mode === 'update-audio-caption') {
    const dir = path.resolve('content/articles');
    let article = null;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      const parsed = parseFrontMatter(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (parsed && (parsed.slug || path.basename(name, '.md')) === slug) {
        article = parsed;
        break;
      }
    }
    if (!article) throw new Error(`Не найдена статья со slug "${slug}"`);
    const metaPath = path.resolve('static/audio', `${slug}.json`);
    const audioMeta = fs.existsSync(metaPath)
      ? JSON.parse(fs.readFileSync(metaPath, 'utf8'))
      : null;
    const caption = buildAudioCaption(article, articleUrl, audioMeta);
    if (dryRun) {
      console.log(`--- DRY RUN (update-audio-caption #${messageId}) ---`);
      console.log(caption);
      console.log('Buttons:', JSON.stringify(replyMarkup));
      return;
    }
    try {
      await callTelegram('editMessageCaption', {
        chat_id: CHANNEL_ID,
        message_id: messageId,
        caption,
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
      });
      console.log(`Обновлена подпись аудио-поста #${messageId} (${slug})`);
    } catch (err) {
      if (/message is not modified/i.test(err.message)) {
        console.log(`Подпись #${messageId} без изменений.`);
      } else {
        throw err;
      }
    }
    return;
  }

  if (dryRun) {
    console.log(`--- DRY RUN (msg buttons #${messageId}) ---`, JSON.stringify(replyMarkup));
    return;
  }
  await callTelegram('editMessageReplyMarkup', {
    chat_id: CHANNEL_ID,
    message_id: messageId,
    reply_markup: replyMarkup,
  });
  console.log(`Обновлены кнопки сообщения #${messageId} (${slug})`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!['publish', 'update', 'update-media', 'update-audio', 'update-audio-caption', 'reply-audio', 'update-buttons', 'upsert'].includes(opts.mode)) {
    throw new Error(`Неизвестный режим --mode: ${opts.mode}`);
  }

  if (!opts.dryRun && !BOT_TOKEN) {
    console.error('Отсутствует TELEGRAM_BOT_TOKEN.');
    process.exit(2);
  }

  if (/^welcome(?::\d+)?$/.test(opts.article)) {
    await handleWelcomePost(opts.article, { mode: opts.mode, dryRun: opts.dryRun });
    return;
  }

  if (/^msg:\d+:[a-z0-9-]+$/.test(opts.article)) {
    await handleMsgAction(opts.article, { mode: opts.mode, dryRun: opts.dryRun });
    return;
  }

  const targets = opts.article
    ? resolveArticleTargets(opts.article)
    : findAddedArticlesInCommit(opts.headSha);

  if (!targets.length) {
    console.log('Новых статей для публикации в Telegram не найдено.');
    return;
  }

  const channelMap = opts.mode === 'publish' ? null : await fetchChannelMessageMap();

  for (let i = 0; i < targets.length; i += 1) {
    await processArticle(targets[i], {
      mode: opts.mode,
      dryRun: opts.dryRun,
      waitForLive: !opts.dryRun,
      channelMap,
    });
    if (!opts.dryRun && i < targets.length - 1) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
