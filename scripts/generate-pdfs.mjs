#!/usr/bin/env node
// Генерирует книжно-печатные PDF-версии статей сайта «Красный Кабан».
// Режим 1 (CI после `hugo`):
//   node scripts/generate-pdfs.mjs public
//   Читает задания public/pdf/<slug>.json (созданные Hugo), кэширует в .cache/pdf/
//   и сохраняет готовые файлы в public/pdf/<slug>.pdf.
// Режим 2 (локальный предпросмотр одной статьи без Hugo):
//   node scripts/generate-pdfs.mjs --article content/articles/<file>.md --out <path.pdf>

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import MathJax from 'mathjax';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.join(__dirname, 'fonts');
const CACHE_DIR = path.resolve('.cache/pdf');
const PDF_TEMPLATE_VERSION = 'redboar-pdf-v2';

/* ═════════ Утилиты экранирования и времени ═════════ */
const escHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const decodeEntities = s => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

function toSec(t) {
  if (!t) return 0;
  const parts = String(t).trim().split(':').map(n => parseInt(n, 10) || 0);
  return parts.reduce((acc, x) => acc * 60 + x, 0);
}

function slugifyId(text, used) {
  const base = String(text || 'sec')
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 64) || 'sec';
  let id = base;
  let k = 2;
  while (used.has(id)) id = `${base}-${k++}`;
  used.add(id);
  return id;
}

function truncateText(s, maxLen) {
  const clean = String(s || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, '').replace(/[,:;.!?—–-]+$/, '');
  return (cut || clean.slice(0, maxLen - 1)) + '…';
}

/* ═════════ Поиск Chromium / Google Chrome / Edge ═════════ */
function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    // Linux (GitHub Actions ubuntu-latest)
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    // Windows
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Не найден Chrome/Chromium/Edge для генерации PDF. Укажите переменную CHROME_PATH.');
}

/* ═════════ Минимальный RFC-6455 WebSocket-клиент (без внешних пакетов, работает на Node 20+) ═════════ */
function connectRawWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const socket = net.createConnection({ host: u.hostname, port: Number(u.port) || 80 });
    const key = crypto.randomBytes(16).toString('base64');
    const reqPath = u.pathname + u.search;
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragChunks = [];
    const listeners = [];
    const closeListeners = [];

    function sendFrame(opcode, payloadBuf) {
      const mask = crypto.randomBytes(4);
      const len = payloadBuf.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | len;
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
      socket.write(Buffer.concat([header, mask, masked]));
    }

    function parseFrames() {
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
        if (masked) {
          const m = buf.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ m[i & 3];
          payload = unmasked;
        }
        buf = buf.subarray(offset + maskLen + len);

        if (opcode === 0x09) { // ping -> pong
          sendFrame(0x0a, payload);
          continue;
        }
        if (opcode === 0x08) { // close
          socket.end();
          return;
        }
        if (opcode === 0x01 || opcode === 0x02) {
          if (fin) {
            const text = payload.toString('utf8');
            for (const fn of listeners) fn(text);
          } else {
            fragOpcode = opcode;
            fragChunks = [Buffer.from(payload)];
          }
        } else if (opcode === 0x00 && fragOpcode) {
          fragChunks.push(Buffer.from(payload));
          if (fin) {
            const text = Buffer.concat(fragChunks).toString('utf8');
            fragOpcode = 0;
            fragChunks = [];
            for (const fn of listeners) fn(text);
          }
        }
      }
    }

    socket.on('connect', () => {
      socket.write(
        `GET ${reqPath} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`
      );
    });

    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('utf8');
        if (!head.startsWith('HTTP/1.1 101')) {
          reject(new Error('WebSocket handshake failed: ' + head.split('\r\n')[0]));
          socket.destroy();
          return;
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
        resolve({
          send(text) { sendFrame(0x01, Buffer.from(text, 'utf8')); },
          onMessage(fn) { listeners.push(fn); },
          onClose(fn) { closeListeners.push(fn); },
          close() { try { sendFrame(0x08, Buffer.alloc(0)); } catch {} socket.end(); },
        });
        parseFrames();
      } else {
        parseFrames();
      }
    });

    socket.on('error', err => {
      if (!upgraded) reject(err);
      for (const fn of closeListeners) fn(err);
    });
    socket.on('close', () => {
      for (const fn of closeListeners) fn();
    });
  });
}

/* ═════════ Управление одним фоновым браузером через CDP ═════════ */
async function launchBrowserCdp() {
  const exe = findBrowser();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redboar-pdf-'));
  const proc = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--font-render-hinting=none',
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderrLog = '';
    const timer = setTimeout(() => reject(new Error('Таймаут запуска браузера:\n' + stderrLog.slice(-600))), 25000);
    proc.stderr.on('data', chunk => {
      const s = chunk.toString();
      stderrLog += s;
      const m = s.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Браузер завершился (код ${code}):\n${stderrLog.slice(-600)}`)); });
  });

  const port = new URL(wsUrl).port;
  const targets = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/json/list`, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill();
    throw new Error('Не найден page-таргет в CDP браузера.');
  }

  const ws = await connectRawWs(pageTarget.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const eventWaiters = [];

  ws.onMessage(raw => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
      else res(msg.result);
    } else if (msg.method) {
      for (let i = eventWaiters.length - 1; i >= 0; i--) {
        if (eventWaiters[i].method === msg.method) {
          const w = eventWaiters.splice(i, 1)[0];
          w.resolve(msg.params);
        }
      }
    }
  });

  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const waitEvent = (method, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Таймаут ожидания ${method}`)), timeoutMs);
    eventWaiters.push({
      method,
      resolve(params) { clearTimeout(timer); resolve(params); },
    });
  });

  await send('Page.enable');
  await send('Runtime.enable');

  return {
    async htmlFileToPdf(htmlPath) {
      const loadDone = waitEvent('Page.loadEventFired', 45000);
      await send('Page.navigate', { url: pathToFileURL(htmlPath).href });
      await loadDone;
      await send('Runtime.evaluate', {
        expression: 'document.fonts.ready.then(() => true)',
        awaitPromise: true,
      });
      const { data } = await send('Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        generateDocumentOutline: true,
        generateTaggedPDF: true,
      });
      return Buffer.from(data, 'base64');
    },
    close() {
      try { ws.close(); } catch {}
      try { proc.kill(); } catch {}
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    },
  };
}

/* ═════════ MathJax 4: рендер LaTeX-формул в чистый векторный SVG ═════════ */
let mathJaxReady = false;
async function ensureMathJax() {
  if (mathJaxReady) return;
  await MathJax.init({
    loader: { load: ['input/tex', 'output/svg'] },
    startup: { typeset: false },
    svg: { fontCache: 'none' },
  });
  mathJaxReady = true;
}

const mathSvgCache = new Map();
async function texToInlineSvg(tex, display) {
  const key = (display ? 'B:' : 'I:') + tex;
  if (mathSvgCache.has(key)) return mathSvgCache.get(key);
  await ensureMathJax();
  try {
    const node = await MathJax.tex2svgPromise(tex, { display });
    let svg = MathJax.startup.adaptor.innerHTML(node);
    // Нормализуем цвет для печати и убираем фокусные атрибуты
    svg = svg
      .replace(/\srole="img"/g, '')
      .replace(/\sfocusable="false"/g, '')
      .replaceAll('currentColor', '#1a1d1b');
    const out = display
      ? `<div class="pdf-math-block">${svg}</div>`
      : `<span class="pdf-math-inline">${svg}</span>`;
    mathSvgCache.set(key, out);
    return out;
  } catch (err) {
    console.warn(`[PDF math fallback] ${tex}: ${err.message}`);
    const out = display
      ? `<div class="pdf-math-block"><code>${escHtml(tex)}</code></div>`
      : `<code>${escHtml(tex)}</code>`;
    mathSvgCache.set(key, out);
    return out;
  }
}

/* ═════════ Встроенный парсер Markdown → HTML (для автономного режима --article) ═════════ */
function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1];
    let v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) {
      try { meta[k] = JSON.parse(v); } catch { meta[k] = v.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean); }
    } else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      meta[k] = v.slice(1, -1).replace(/\\"/g, '"');
    } else {
      meta[k] = v;
    }
  }
  return { meta, body: m[2] };
}

function formatRussianDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} г.`;
}

function markdownToHtml(md) {
  const mathTokens = [];
  const stashMath = (tex, display) => {
    const idx = mathTokens.length;
    mathTokens.push({ tex: tex.trim(), display });
    return `@@MATHTOKEN_${idx}@@`;
  };

  // Защищаем блочные формулы $$...$$ и \[...\]
  let src = md.replace(/\r\n/g, '\n');
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => `\n\n${stashMath(tex, true)}\n\n`);
  src = src.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => `\n\n${stashMath(tex, true)}\n\n`);

  function inlineMd(text) {
    const codeTokens = [];
    let s = text.replace(/`([^`]+)`/g, (_, c) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${escHtml(c)}</code>`);
      return `@@CODETOKEN_${idx}@@`;
    });
    // Инлайновые формулы $...$ и \(...\)
    s = s.replace(/\\\((.+?)\\\)/g, (_, tex) => stashMath(tex, false));
    s = s.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_, tex) => stashMath(tex, false));
    // Сырые HTML-ссылки <a ...>...</a> (для автономного режима --article)
    const linkTokens = [];
    s = s.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, rawA => {
      const idx = linkTokens.length;
      linkTokens.push(rawA);
      return `@@LINKTOKEN_${idx}@@`;
    });
    // Ссылки [текст](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const idx = linkTokens.length;
      linkTokens.push(`<a href="${escHtml(href)}">${inlineFmt(label)}</a>`);
      return `@@LINKTOKEN_${idx}@@`;
    });
    s = inlineFmt(s);
    s = s.replace(/@@LINKTOKEN_(\d+)@@/g, (_, i) => linkTokens[Number(i)]);
    s = s.replace(/@@CODETOKEN_(\d+)@@/g, (_, i) => codeTokens[Number(i)]);
    return s;
  }

  function inlineFmt(text) {
    let s = escHtml(text);
    s = s.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '<em>$1</em>');
    return s;
  }

  const lines = src.split('\n');
  const out = [];
  const usedIds = new Set();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Сырые HTML-блоки (<div class="video-wrap">, <details class="doc-reader">)
    if (/^\s*<(div|details)\b/i.test(line)) {
      const tag = line.match(/^\s*<(div|details)\b/i)[1].toLowerCase();
      const chunk = [line];
      let depth = (line.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length - (line.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
      i++;
      while (i < lines.length && depth > 0) {
        chunk.push(lines[i]);
        depth += (lines[i].match(new RegExp(`<${tag}\\b`, 'gi')) || []).length - (lines[i].match(new RegExp(`</${tag}>`, 'gi')) || []).length;
        i++;
      }
      out.push(chunk.join('\n'));
      continue;
    }

    // Блочная формула
    if (/^\s*@@MATHTOKEN_\d+@@\s*$/.test(line)) {
      out.push(line.trim());
      i++;
      continue;
    }

    // Горизонтальная линия
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Fenced code
    const fence = line.match(/^(`{3,}|~{3,})(\w*)\s*$/);
    if (fence) {
      const delim = fence[1];
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(delim)) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      out.push(`<pre><code>${escHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Заголовки
    const hm = line.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (hm) {
      const lvl = hm[1].length;
      const rawText = hm[2];
      const id = slugifyId(rawText, usedIds);
      const bm = rawText.match(/^Блок\s+(\d+)\s*(?:\[([^\]]+)\])?\s*[:.—-]\s*(.+)$/);
      if (bm) {
        const rangeHtml = bm[2] ? `<span class="block-time" data-range="${escHtml(bm[2])}">${escHtml(bm[2])}</span>` : '';
        out.push(`<h${lvl} id="${id}" class="block-heading" data-block="${bm[1]}"><span class="block-kicker"><span class="block-num">Блок ${bm[1]}</span>${rangeHtml}</span><span class="block-title">${inlineMd(bm[3])}</span></h${lvl}>`);
      } else {
        out.push(`<h${lvl} id="${id}">${inlineMd(rawText)}</h${lvl}>`);
      }
      i++;
      continue;
    }

    // Цитаты и алерты
    if (/^>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      const alertM = qLines[0].match(/^\[!([A-Z]+)\]\s*(.*)$/);
      if (alertM) {
        const labels = { thesis: 'Тезис', fact: 'Факт', critique: 'Критика', note: 'Примечание', summary: 'Итог', warning: 'Важно', important: 'Важно', tip: 'Совет', caution: 'Осторожно' };
        const type = alertM[1].toLowerCase();
        const label = alertM[2] || labels[type] || alertM[1];
        const bodyParas = qLines.slice(1).join('\n').split(/\n\s*\n/).filter(Boolean).map(p => `<p>${inlineMd(p.replace(/\n/g, ' '))}</p>`).join('');
        out.push(`<aside class="callout callout-${type}"><p class="callout-title"><strong>${escHtml(label)}</strong></p>${bodyParas}</aside>`);
      } else {
        const bodyParas = qLines.join('\n').split(/\n\s*\n/).filter(Boolean).map(p => `<p>${inlineMd(p.replace(/\n/g, ' '))}</p>`).join('');
        out.push(`<blockquote>${bodyParas}</blockquote>`);
      }
      continue;
    }

    // Нумерованный список
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      const startNum = parseInt(line.match(/^\s*(\d+)\./)[1], 10);
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      const startAttr = startNum !== 1 ? ` start="${startNum}"` : '';
      out.push(`<ol${startAttr}>${items.join('\n')}</ol>`);
      continue;
    }

    // Маркированный список
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('\n')}</ul>`);
      continue;
    }

    // Таблица Markdown
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const parseRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => inlineMd(c.trim()));
      const headers = parseRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      out.push(`<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }

    // Обычный абзац
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|>\s?|\s*[-*]\s+|\s*\d+\.\s+|\s*(?:---+|\*\*\*+)\s*$|\s*<(?:div|details)\b|\s*@@MATHTOKEN_\d+@@\s*$)/i.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${inlineMd(pLines.join(' '))}</p>`);
  }

  let html = out.join('\n');
  html = html.replace(/@@MATHTOKEN_(\d+)@@/g, (_, idx) => {
    const { tex, display } = mathTokens[Number(idx)];
    if (display) {
      return `<figure class="math math-block"><img class="math-iv" alt="${escHtml(tex)}"><span class="math-web"></span></figure>`;
    }
    return `<span class="math math-inline"><img class="math-iv" alt="${escHtml(tex)}"><span class="math-web"></span></span>`;
  });
  return html;
}

async function replaceHugoMath(html) {
  const openRe = /<(figure|span)\b[^>]*\bclass="[^"]*\bmath\s+math-(block|inline)\b[^"]*"[^>]*>/gi;
  let out = '';
  let cursor = 0;
  let m;

  while ((m = openRe.exec(html)) !== null) {
    const start = m.index;
    const tag = m[1].toLowerCase();
    const isBlock = m[2].toLowerCase() === 'block';
    const afterOpen = openRe.lastIndex;

    // Парный подсчёт тегов с учётом глубокой вложенности <span> внутри KaTeX
    const tagRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
    tagRe.lastIndex = afterOpen;
    let depth = 1;
    let end = -1;
    let tm;
    while ((tm = tagRe.exec(html)) !== null) {
      if (tm[1]) depth--;
      else depth++;
      if (depth === 0) {
        end = tagRe.lastIndex;
        break;
      }
    }
    if (end === -1) continue;

    const fullSlice = html.slice(start, end);
    const altM = fullSlice.match(/<img\b[^>]*\bclass="[^"]*math-iv[^"]*"[^>]*\balt="([^"]*)"/i)
      || fullSlice.match(/<img\b[^>]*\balt="([^"]*)"/i);
    if (!altM) {
      out += html.slice(cursor, end);
      cursor = end;
      openRe.lastIndex = end;
      continue;
    }

    const rawTex = decodeEntities(altM[1]);
    const svgHtml = await texToInlineSvg(rawTex, isBlock);
    out += html.slice(cursor, start) + svgHtml;
    cursor = end;
    openRe.lastIndex = end;
  }

  out += html.slice(cursor);
  return out;
}

/* ═════════ Постобработка HTML статьи в журнально-книжную вёрстку ═════════ */
async function buildPrintDocument(job) {
  let html = String(job.html || '');

  // 1. Извлекаем первоисточник (YouTube-видео или PDF-документ) и убираем веб-виджеты
  let videoId = null;
  let videoTitle = '';
  html = html.replace(
    /<div class="video-wrap"[^>]*>\s*<iframe[^>]*src="https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]+)[^"]*"([^>]*)>\s*<\/iframe>\s*<\/div>/gi,
    (_, id, attrs) => {
      videoId = id;
      const tm = attrs.match(/\btitle="([^"]*)"/i);
      if (tm) videoTitle = decodeEntities(tm[1]);
      return '';
    }
  );
  // Также поддерживаем обёртку video-slot (если пришла после single.html)
  html = html.replace(/<div class="video-slot">[\s\S]*?<\/div>\s*<\/div>/gi, m => {
    const idm = m.match(/data-yt="([\w-]+)"/i);
    if (idm && !videoId) videoId = idm[1];
    return '';
  });

  let docUrl = null;
  let docTitle = '';
  html = html.replace(/<details\b[^>]*class="[^"]*doc-reader[^"]*"[^>]*>([\s\S]*?)<\/details>/gi, (full, inner) => {
    const pm = full.match(/data-pdf="([^"]+)"/i);
    const sm = inner.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
    if (pm) docUrl = pm[1];
    if (sm) docTitle = sm[1].replace(/<[^>]+>/g, '').trim();
    return '';
  });

  // 2. Убираем якорные символы «#» у заголовков и делаем относительные ссылки абсолютными для офлайн-PDF
  html = html.replace(/<a\b[^>]*class="[^"]*h-anchor[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '');
  const siteOrigin = (() => { try { return new URL(job.url || 'https://redboar.blog/').origin; } catch { return 'https://redboar.blog'; } })();
  html = html.replace(/(<a\b[^>]*\bhref=")(\/(?!\/)[^"]*)"/gi, `$1${siteOrigin}$2"`);

  // 3. Убираем <hr> прямо перед .block-heading (как на сайте)
  html = html.replace(/<hr\s*\/?>\s*(?=<h2\b[^>]*class="[^"]*block-heading)/gi, '');

  // 4. Заменяем все формулы (Hugo passthrough с любыми вложенными <span> KaTeX) на векторный SVG MathJax 4
  html = await replaceHugoMath(html);
  // Склеиваем инлайн-формулу с примыкающими знаками препинания и скобками, чтобы запятая не улетала на новую строку
  html = html.replace(
    /([(\«„]?)(<span class="pdf-math-inline">[\s\S]*?<\/span>)([,.:;!?»)\]]*)/g,
    (all, lead, mathSpan, trail) => (lead || trail ? `<span class="pdf-nowrap">${lead}${mathSpan}${trail}</span>` : all)
  );

  // 5. Находим библиографию, нумеруем якоря id="ref-N" и отделяем тело от списка источников
  let bibStartIdx = -1;
  const bibHeadingRe = /<h[2-4]\b[^>]*>[^<]*(?:Библиографический список|Список литературы)[\s\S]*?<\/h[2-4]>/i;
  const bibMatch = html.match(bibHeadingRe);
  const validRefs = new Set();

  if (bibMatch) {
    bibStartIdx = bibMatch.index;
    const beforeBib = html.slice(0, bibStartIdx);
    let bibSection = html.slice(bibStartIdx);
    bibSection = bibSection.replace(/<ol(\s+start="(\d+)")?[^>]*>([\s\S]*?)<\/ol>/i, (_, _s, startStr, listBody) => {
      let n = startStr ? parseInt(startStr, 10) : 1;
      const numbered = listBody.replace(/<li\b[^>]*>/gi, () => {
        validRefs.add(n);
        const tag = `<li id="ref-${n}" data-ref="${n}">`;
        n++;
        return tag;
      });
      const startAttr = startStr ? ` start="${startStr}"` : '';
      return `<ol class="pdf-bib-list"${startAttr}>${numbered}</ol>`;
    });
    bibSection = `<section class="pdf-bib-section">${bibSection}</section>`;
    html = beforeBib + bibSection;
  }

  // 6. Оформляем цитаты из видео/документов (<blockquote> с таймкодом/страницей в конце)
  const tsPartSrc = '\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*[—–-]\\s*\\d{1,2}:\\d{2}(?::\\d{2})?)?';
  const quoteTailRe = new RegExp(`\\s*\\[(${tsPartSrc}(?:\\s*[;,]\\s*${tsPartSrc})*)\\](\\s*(?:\\[\\d+\\])?\\s*\\.?\\s*)(</p>\\s*)$`);
  const quoteLinkTailRe = new RegExp(`\\s*\\[?<a\\b[^>]*href="([^"]*youtu[^"]*)"[^>]*>\\s*(${tsPartSrc}(?:\\s*[;,]\\s*${tsPartSrc})*)\\s*</a>\\]?(\\s*(?:\\[\\d+\\])?\\s*\\.?\\s*)(</p>\\s*)$`, 'i');
  const quotePageTailRe = /\s*\[([Сс]тр\.?\s*\d+(?:\s*[—–-]\s*\d+)?)\](\s*(?:\[\d+\])?\s*\.?\s*)(<\/p>\s*)$/;

  html = html.replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, (full, inner) => {
    const plainLen = inner.replace(/<[^>]+>/g, '').trim().length;
    const makeSrcQuote = (label, badgesHtml, cleaned) => {
      if (plainLen <= 950) {
        return `<blockquote class="pdf-quote-src pdf-keep"><div class="pdf-quote-head"><span class="pdf-quote-label">${label}</span><span class="pdf-quote-badges">${badgesHtml}</span></div><div class="pdf-quote-body">${cleaned}</div></blockquote>`;
      }
      const firstPMatch = cleaned.match(/^(\s*<p\b[^>]*>[\s\S]*?<\/p>)([\s\S]+)$/);
      if (firstPMatch && firstPMatch[2].trim()) {
        return `<blockquote class="pdf-quote-src"><div class="pdf-quote-lead pdf-keep"><div class="pdf-quote-head"><span class="pdf-quote-label">${label}</span><span class="pdf-quote-badges">${badgesHtml}</span></div><div class="pdf-quote-body">${firstPMatch[1]}</div></div><div class="pdf-quote-body pdf-quote-cont">${firstPMatch[2]}</div></blockquote>`;
      }
      return `<blockquote class="pdf-quote-src"><div class="pdf-quote-head"><span class="pdf-quote-label">${label}</span><span class="pdf-quote-badges">${badgesHtml}</span></div><div class="pdf-quote-body">${cleaned}</div></blockquote>`;
    };
    const keepClass = plainLen <= 950 ? ' pdf-keep' : '';
    let m;
    if ((m = inner.match(quoteLinkTailRe))) {
      const href = m[1];
      const range = m[2];
      let trail = m[3].trim();
      if (trail === '.') trail = '';
      const cleaned = inner.slice(0, m.index) + (trail ? ' ' + trail : '') + m[4];
      return makeSrcQuote('Цитата из видео', `<a class="pdf-quote-badge" href="${escHtml(href)}">▶ ${escHtml(range)}</a>`, cleaned);
    }
    if ((m = inner.match(quoteTailRe))) {
      const ranges = m[1].split(/\s*[;,]\s*/).filter(Boolean);
      let trail = m[2].trim();
      if (trail === '.') trail = '';
      const cleaned = inner.slice(0, m.index) + (trail ? ' ' + trail : '') + m[3];
      const badges = ranges.map(r => {
        if (videoId) {
          const sec = toSec(r.split(/[—–-]/)[0]);
          return `<a class="pdf-quote-badge" href="https://www.youtube.com/watch?v=${videoId}&amp;t=${sec}">▶ ${escHtml(r)}</a>`;
        }
        return `<span class="pdf-quote-badge">▶ ${escHtml(r)}</span>`;
      }).join(' ');
      return makeSrcQuote('Цитата из видео', badges, cleaned);
    }
    if ((m = inner.match(quotePageTailRe))) {
      const pg = m[1];
      let trail = m[2].trim();
      if (trail === '.') trail = '';
      const cleaned = inner.slice(0, m.index) + (trail ? ' ' + trail : '') + m[3];
      return makeSrcQuote('Цитата из документа', `<span class="pdf-quote-badge">${escHtml(pg)}</span>`, cleaned);
    }
    return `<blockquote class="pdf-quote-classic${keepClass}">${inner}</blockquote>`;
  });

  // 7. Делаем текст заголовков .block-heading красивым и для страницы, и для PDF-закладок (Outline)
  const tocItems = [];
  html = html.replace(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi, (full, attrs, inner) => {
    const idm = attrs.match(/\bid="([^"]+)"/i);
    const id = idm ? idm[1] : '';
    const numM = inner.match(/<span class="block-num">([\s\S]*?)<\/span>/i);
    const timeM = inner.match(/<span class="block-time"[^>]*>([\s\S]*?)<\/span>/i);
    const titleM = inner.match(/<span class="block-title">([\s\S]*?)<\/span>/i);
    if (numM && titleM) {
      const numText = numM[1].replace(/<[^>]+>/g, '').trim();
      const timeText = timeM ? timeM[1].replace(/<[^>]+>/g, '').trim() : '';
      const titleText = titleM[1].replace(/<[^>]+>/g, '').trim();
      tocItems.push({ id, num: numText, time: timeText, title: titleText });
      const timePart = timeText ? ` <span class="block-time">${escHtml(timeText)}</span>` : '';
      // Визуально чистый kicker + разделитель для PDF-закладки (innerText: "Блок 1 · Название")
      return `<h2${attrs}><span class="block-kicker"><span class="block-num">${escHtml(numText)}</span>${timePart}<span class="pdf-outline-sep"> — </span></span><span class="block-title">${titleM[1]}</span></h2>`;
    }
    const plain = inner.replace(/<[^>]+>/g, '').trim();
    if (plain) tocItems.push({ id, num: '', time: '', title: plain });
    return full;
  });

  // 8. Обработка текстовых узлов: сноски [1], [7, 8], инлайн-таймкоды [00:12:28] и неразрывные предлоги
  // Защищаем библиографию, svg, pre, code, a, заголовки
  const protectedChunks = [];
  const protect = (re) => {
    html = html.replace(re, m => {
      const idx = protectedChunks.length;
      protectedChunks.push(m);
      return `@@PROT_${idx}@@`;
    });
  };
  protect(/<section class="pdf-bib-section">[\s\S]*?<\/section>/gi);
  protect(/<svg\b[\s\S]*?<\/svg>/gi);
  protect(/<pre\b[\s\S]*?<\/pre>/gi);
  protect(/<code\b[\s\S]*?<\/code>/gi);
  protect(/<a\b[\s\S]*?<\/a>/gi);
  protect(/<h[1-4]\b[\s\S]*?<\/h[1-4]>/gi);
  protect(/<div class="pdf-quote-head">[\s\S]*?<\/div>/gi);

  // Преобразуем только текст между тегами
  const tsInlineRe = new RegExp(`(\\[${tsPartSrc}(?:\\s*[;,]\\s*${tsPartSrc})*\\])([,.:;!?»)\\]]*)`, 'g');
  const fnPart = '\\d{1,3}(?:\\s*,\\s*(?:\\d{1,3}|(?:с|гл|ч|т|п|pp?|s)\\.[^;\\]]*))*';
  const fnRe = new RegExp(`\\[(${fnPart}(?:\\s*;\\s*${fnPart})*)\\]`, 'g');

  html = html.replace(/>([^<]+)</g, (full, textNode) => {
    let t = textNode;
    // Инлайн-таймкоды → аккуратные ссылки на YouTube (привязываем примыкающую пунктуацию)
    if (videoId && t.includes('[')) {
      t = t.replace(tsInlineRe, (m, bracketed, punct) => {
        const rangesStr = bracketed.slice(1, -1);
        const parts = rangesStr.split(/\s*[;,]\s*/).filter(Boolean);
        const links = parts.map(p => {
          const sec = toSec(p.split(/[—–-]/)[0]);
          return `<a class="pdf-ts" href="https://www.youtube.com/watch?v=${videoId}&amp;t=${sec}">[${p}]</a>`;
        });
        const joined = links.join(' ');
        return punct ? `<span class="pdf-nowrap">${joined}${punct}</span>` : joined;
      });
    }
    // Сноски [N], [N, M] → кликабельные внутренние ссылки на #ref-N
    if (validRefs.size > 0 && t.includes('[')) {
      t = t.replace(fnRe, (m, body) => {
        const chunks = body.split(';').map(s => s.trim());
        const nums = [];
        for (const ch of chunks) {
          if (/^\d{1,3}(?:\s*,\s*\d{1,3})*$/.test(ch)) {
            for (const s of ch.split(',')) nums.push(parseInt(s.trim(), 10));
          } else {
            const head = ch.match(/^(\d{1,3})\b/);
            if (head) nums.push(parseInt(head[1], 10));
          }
        }
        if (!nums.length || !nums.every(n => validRefs.has(n))) return m;
        // Если простой список чисел (1 или 7, 8, 9), делаем каждое число отдельной ссылкой
        if (/^\d{1,3}(?:\s*,\s*\d{1,3})*$/.test(body.trim())) {
          const linked = body.split(',').map(s => {
            const n = parseInt(s.trim(), 10);
            return `<a class="pdf-fn-num" href="#ref-${n}">${n}</a>`;
          }).join(',\u00A0');
          return `<span class="pdf-fn">[${linked}]</span>`;
        }
        return `<a class="pdf-fn" href="#ref-${nums[0]}">[${body}]</a>`;
      });
      // Склеиваем подряд идущие сноски ([101][122]) и примыкающую пунктуацию, и привязываем к слову неразрывно
      const singleFn = '(?:<span class="pdf-fn">[\\s\\S]*?<\\/span>|<a class="pdf-fn"[^>]*>[\\s\\S]*?<\\/a>)';
      const fnGroupRe = new RegExp(`(${singleFn}(?:\\s*${singleFn})*)([,.:;!?»)\\]]*)`, 'g');
      t = t.replace(
        fnGroupRe,
        (_, fns, punct) => `<span class="pdf-fn-group">${fns.replace(/>\s+</g, '><')}${punct}</span>`
      );
      t = t.replace(/ (<span class="pdf-fn-group">)/g, '\u2060$1');
    }
    // Типографика: неразрывный пробел перед длинным тире и после коротких русских предлогов
    t = t.replace(/ (—|–)/g, '\u00A0$1');
    t = t.replace(/(^|[\s(«„])([ВвКкСсУуОоИиАаЯя]|не|ни|но|на|по|из|от|до|за|об|со|во|ко|бы|ли|же) /g, '$1$2\u00A0');
    return `>${t}<`;
  });

  // Восстанавливаем защищённые фрагменты в обратном порядке (для вложенности)
  for (let idx = protectedChunks.length - 1; idx >= 0; idx--) {
    html = html.replace(`@@PROT_${idx}@@`, () => protectedChunks[idx]);
  }

  // 9. Формируем оглавление (если разделов >= 3)
  let tocHtml = '';
  if (tocItems.length >= 3) {
    const hasNum = tocItems.some(it => it.num);
    const hasTime = tocItems.some(it => it.time);
    const maxTimeLen = tocItems.reduce((m, it) => Math.max(m, (it.time || '').length), 0);
    const tocClass = hasNum ? (hasTime ? (maxTimeLen > 21 ? 'pdf-toc-list has-num has-time-long' : 'pdf-toc-list has-num has-time') : 'pdf-toc-list has-num') : 'pdf-toc-list';
    const rows = tocItems.map(item => {
      let cols = '';
      if (hasNum && hasTime) {
        cols = `<span class="toc-num">${escHtml(item.num)}</span><span class="toc-time">${escHtml(item.time)}</span>`;
      } else if (hasNum) {
        cols = `<span class="toc-num">${escHtml(item.num)}</span>`;
      }
      const href = item.id ? ` href="#${escHtml(item.id)}"` : '';
      return `<li><a${href}>${cols}<span class="toc-title">${escHtml(item.title)}</span></a></li>`;
    }).join('\n');
    tocHtml = `
    <nav class="pdf-toc" aria-label="Содержание">
      <div class="pdf-toc-head">Содержание</div>
      <ol class="${tocClass}">${rows}</ol>
    </nav>`;
  }

  // 10. Формируем карточку первоисточника и метаданные
  const formatLabel = videoId ? 'Разбор видео' : docUrl ? 'Разбор документа' : 'Статья';
  const tagsHtml = (job.tags || []).length
    ? `<div class="pdf-tags">${job.tags.map(t => `<span class="pdf-tag">#${escHtml(t)}</span>`).join('')}</div>`
    : '';

  let sourceHtml = '';
  if (videoId) {
    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
    sourceHtml = `
    <div class="pdf-source">
      <span class="pdf-source-kicker">Первоисточник видео</span>
      ${videoTitle ? `<span class="pdf-source-title">${escHtml(videoTitle)}</span>` : ''}
      <a class="pdf-source-url" href="${ytUrl}">${ytUrl}</a>
    </div>`;
  } else if (docUrl) {
    const fullDoc = docUrl.startsWith('http') ? docUrl : `https://redboar.blog${docUrl.startsWith('/') ? '' : '/'}${docUrl}`;
    sourceHtml = `
    <div class="pdf-source">
      <span class="pdf-source-kicker">Исследуемый документ</span>
      ${docTitle ? `<span class="pdf-source-title">${escHtml(docTitle)}</span>` : ''}
      <a class="pdf-source-url" href="${escHtml(fullDoc)}">${escHtml(fullDoc)}</a>
    </div>`;
  }

  const fontUrl = name => pathToFileURL(path.join(FONTS_DIR, name)).href;
  const shortHeaderTitle = truncateText(job.title, 62).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const articleUrl = job.url || `https://redboar.blog/${job.slug}/`;

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${escHtml(job.title)} — ${escHtml(job.site || 'Красный Кабан')}</title>
<style>
@font-face {
  font-family: 'PT Serif';
  src: url('${fontUrl('PT_Serif-Web-Regular.ttf')}') format('truetype');
  font-weight: 400;
  font-style: normal;
}
@font-face {
  font-family: 'PT Serif';
  src: url('${fontUrl('PT_Serif-Web-Italic.ttf')}') format('truetype');
  font-weight: 400;
  font-style: italic;
}
@font-face {
  font-family: 'PT Serif';
  src: url('${fontUrl('PT_Serif-Web-Bold.ttf')}') format('truetype');
  font-weight: 700;
  font-style: normal;
}
@font-face {
  font-family: 'PT Serif';
  src: url('${fontUrl('PT_Serif-Web-BoldItalic.ttf')}') format('truetype');
  font-weight: 700;
  font-style: italic;
}
@font-face {
  font-family: 'PT Sans';
  src: url('${fontUrl('PT_Sans-Web-Regular.ttf')}') format('truetype');
  font-weight: 400;
  font-style: normal;
}
@font-face {
  font-family: 'PT Sans';
  src: url('${fontUrl('PT_Sans-Web-Bold.ttf')}') format('truetype');
  font-weight: 700;
  font-style: normal;
}

@page {
  size: A4;
  margin: 22mm 18mm 20mm 22mm;
  @top-left {
    content: "КРАСНЫЙ КАБАН";
    font-family: 'PT Sans', sans-serif;
    font-weight: 700;
    font-size: 7.5pt;
    letter-spacing: 0.1em;
    color: #a8261b;
    border-bottom: 0.5pt solid #dfd7ca;
    padding-bottom: 4pt;
    margin-bottom: 9pt;
    vertical-align: bottom;
  }
  @top-right {
    content: "${shortHeaderTitle}";
    font-family: 'PT Sans', sans-serif;
    font-size: 7.5pt;
    color: #6b726d;
    border-bottom: 0.5pt solid #dfd7ca;
    padding-bottom: 4pt;
    margin-bottom: 9pt;
    vertical-align: bottom;
  }
  @bottom-left {
    content: "redboar.blog";
    font-family: 'PT Sans', sans-serif;
    font-size: 7.8pt;
    color: #7c837e;
    border-top: 0.5pt solid #e8e2d7;
    padding-top: 4pt;
    margin-top: 6pt;
    vertical-align: top;
  }
  @bottom-right {
    content: "Стр. " counter(page) " из " counter(pages);
    font-family: 'PT Sans', sans-serif;
    font-size: 7.8pt;
    color: #5d645f;
    font-variant-numeric: tabular-nums;
    border-top: 0.5pt solid #e8e2d7;
    padding-top: 4pt;
    margin-top: 6pt;
    vertical-align: top;
  }
}

@page :first {
  margin-top: 15mm;
  @top-left { content: none; border: none; }
  @top-right { content: none; border: none; }
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #1a1d1b;
  font-family: 'PT Serif', Georgia, serif;
  font-size: 10pt;
  line-height: 1.54;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

a {
  color: #a8261b;
  text-decoration: none;
}

/* ── Титульная шапка ── */
.pdf-masthead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-top: 3pt solid #a8261b;
  border-bottom: 0.6pt solid #ded7cb;
  padding: 8pt 0 7pt;
  margin-bottom: 14pt;
  font-family: 'PT Sans', sans-serif;
}
.pdf-brand {
  display: flex;
  align-items: center;
  gap: 7pt;
}
.pdf-logo-badge {
  width: 22pt;
  height: 22pt;
  flex-shrink: 0;
}
.pdf-brand-name {
  font-size: 10pt;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #1a1d1b;
}
.pdf-masthead-right {
  font-size: 8.5pt;
  color: #5d645f;
  text-align: right;
}
.pdf-masthead-right a {
  color: #5d645f;
}

.pdf-meta {
  font-family: 'PT Sans', sans-serif;
  font-size: 8.5pt;
  color: #5d645f;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5pt;
  margin-bottom: 8pt;
}
.pdf-format-badge {
  display: inline-block;
  padding: 1.5pt 6pt;
  border-radius: 3pt;
  background: #f4e0db;
  color: #a8261b;
  font-weight: 700;
  font-size: 7.5pt;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

h1.pdf-title {
  font-family: 'PT Serif', Georgia, serif;
  font-size: 20pt;
  line-height: 1.18;
  font-weight: 700;
  color: #141715;
  margin: 0 0 9pt;
  letter-spacing: -0.015em;
  break-after: avoid;
}

.pdf-lede {
  font-family: 'PT Serif', Georgia, serif;
  font-size: 10.8pt;
  line-height: 1.48;
  color: #464d48;
  margin: 0 0 10pt;
}

.pdf-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4pt;
  margin-bottom: 12pt;
  font-family: 'PT Sans', sans-serif;
}
.pdf-tag {
  font-size: 7.8pt;
  color: #861c13;
  background: #f7ece8;
  border: 0.5pt solid #ebd1c9;
  border-radius: 99pt;
  padding: 1.5pt 6.5pt;
}

.pdf-source {
  display: flex;
  flex-direction: column;
  gap: 2pt;
  padding: 7.5pt 10pt;
  margin: 0 0 13pt;
  background: #faf7f1;
  border: 0.6pt solid #e3dcd0;
  border-left: 2.5pt solid #a8261b;
  border-radius: 0 4pt 4pt 0;
  font-family: 'PT Sans', sans-serif;
  break-inside: avoid;
}
.pdf-source-kicker {
  font-size: 7pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.09em;
  color: #a8261b;
}
.pdf-source-title {
  font-size: 9pt;
  font-weight: 700;
  color: #1a1d1b;
}
.pdf-source-url {
  font-size: 8.2pt;
  color: #5d645f;
  word-break: break-all;
}

/* ── Оглавление ── */
.pdf-toc {
  margin: 0 0 16pt;
  padding: 9pt 11pt 10pt;
  background: #fdfbf7;
  border: 0.6pt solid #e2dbd0;
  border-radius: 4pt;
  font-family: 'PT Sans', sans-serif;
}
.pdf-toc-head {
  font-size: 8pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: #a8261b;
  margin-bottom: 6pt;
  padding-bottom: 4pt;
  border-bottom: 0.5pt solid #e6dfd3;
  break-after: avoid;
}
.pdf-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.pdf-toc-list li {
  margin: 0;
  padding: 2.3pt 0;
  border-bottom: 0.35pt dotted #e4ddd1;
  break-inside: avoid;
}
.pdf-toc-list li:last-child { border-bottom: 0; }
.pdf-toc-list a {
  display: block;
  color: #1f2421;
  font-size: 8.3pt;
  line-height: 1.35;
}
.pdf-toc-list.has-num a {
  display: grid;
  grid-template-columns: 38pt 1fr;
  column-gap: 6pt;
  align-items: baseline;
}
.pdf-toc-list.has-time a {
  grid-template-columns: 34pt 76pt 1fr;
  column-gap: 6pt;
}
.pdf-toc-list.has-time-long a {
  grid-template-columns: 34pt 96pt 1fr;
  column-gap: 6pt;
}
.toc-num {
  font-weight: 700;
  color: #a8261b;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.toc-time {
  font-weight: 400;
  color: #7c837e;
  font-size: 7.5pt;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.pdf-toc-list.has-time-long .toc-time {
  white-space: normal;
  line-height: 1.25;
}
.toc-title {
  min-width: 0;
}

/* ── Основной текст статьи ── */
.pdf-body {
  hyphens: auto;
  -webkit-hyphens: auto;
  overflow-wrap: break-word;
}
.pdf-body p {
  margin: 0 0 6.5pt;
  text-align: justify;
  orphans: 3;
  widows: 3;
}
.pdf-body strong { font-weight: 700; color: #121513; }
.pdf-body em { font-style: italic; }

/* Заголовки блоков и подразделов */
.pdf-body h2 {
  font-family: 'PT Serif', Georgia, serif;
  font-size: 13pt;
  line-height: 1.26;
  font-weight: 700;
  color: #141715;
  margin: 18pt 0 7pt;
  padding-top: 10pt;
  border-top: 0.8pt solid #ded7cb;
  hyphens: manual;
  text-align: left;
  break-inside: avoid;
  page-break-inside: avoid;
  break-after: avoid;
  page-break-after: avoid;
}
.pdf-body > h2:first-child {
  margin-top: 6pt;
}
.block-kicker {
  display: block;
  margin-bottom: 3pt;
  font-family: 'PT Sans', sans-serif;
  font-size: 7.8pt;
  line-height: 1.2;
  break-after: avoid;
  page-break-after: avoid;
}
.block-num {
  font-weight: 700;
  color: #a8261b;
  text-transform: uppercase;
  letter-spacing: 0.1em;
}
.block-time {
  display: inline-block;
  margin-left: 5pt;
  padding: 0.8pt 5pt;
  border-radius: 99pt;
  background: #f2ede3;
  color: #555c57;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.pdf-outline-sep {
  display: inline-block;
  width: 0;
  height: 0;
  overflow: hidden;
  opacity: 0;
}
.block-title {
  display: block;
}

.pdf-body h3 {
  font-family: 'PT Serif', Georgia, serif;
  font-size: 11.2pt;
  line-height: 1.3;
  font-weight: 700;
  color: #202522;
  margin: 13pt 0 5pt;
  hyphens: manual;
  text-align: left;
  break-inside: avoid;
  page-break-inside: avoid;
  break-after: avoid;
  page-break-after: avoid;
}
.pdf-body h4 {
  font-family: 'PT Sans', sans-serif;
  font-size: 9.8pt;
  font-weight: 700;
  color: #2c312e;
  margin: 10pt 0 4pt;
  break-inside: avoid;
  page-break-inside: avoid;
  break-after: avoid;
  page-break-after: avoid;
}

.pdf-body hr {
  border: 0;
  height: 0.6pt;
  background: #dfd8cc;
  margin: 14pt 0;
}

/* Цитаты из видео / документа */
blockquote.pdf-quote-src {
  margin: 8.5pt 0 9.5pt;
  padding: 7pt 10pt 7.5pt;
  background: #faf7f1;
  border: 0.5pt solid #e5ded2;
  border-left: 2.5pt solid #a8261b;
  border-radius: 0 4pt 4pt 0;
}
.pdf-quote-head {
  display: flow-root;
  margin-bottom: 4pt;
  font-family: 'PT Sans', sans-serif;
  font-size: 7.2pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #7c837e;
  break-inside: avoid;
  page-break-inside: avoid;
  break-after: avoid;
  page-break-after: avoid;
}
.pdf-quote-label {
  float: left;
  padding-top: 1pt;
}
.pdf-quote-badges {
  float: right;
  display: inline-flex;
  flex-wrap: wrap;
  gap: 3pt;
  justify-content: flex-end;
}
.pdf-quote-badge {
  font-size: 7.5pt;
  font-weight: 700;
  text-transform: none;
  letter-spacing: 0;
  font-variant-numeric: tabular-nums;
  color: #a8261b;
  background: #f4e0db;
  padding: 1pt 5.5pt;
  border-radius: 99pt;
}
.pdf-quote-body p {
  font-size: 9.3pt;
  line-height: 1.48;
  color: #232825;
  margin: 0 0 4pt;
  text-align: justify;
  orphans: 3;
  widows: 3;
}
.pdf-quote-lead .pdf-quote-body p:last-child { margin-bottom: 4pt; }
.pdf-quote-body p:last-child { margin-bottom: 0; }

/* Классические и литературные цитаты */
blockquote.pdf-quote-classic {
  margin: 8pt 0 9pt;
  padding: 2pt 0 2pt 11pt;
  border-left: 2pt solid #a8261b;
  font-style: italic;
  color: #2d332f;
}
blockquote.pdf-quote-classic p {
  font-size: 9.6pt;
  line-height: 1.5;
  margin: 0 0 4pt;
}
blockquote.pdf-quote-classic p:last-child { margin-bottom: 0; }

.pdf-keep {
  break-inside: avoid;
  page-break-inside: avoid;
}

/* Выделенные врезки (callouts) */
aside.callout {
  margin: 9pt 0;
  padding: 7.5pt 10pt;
  background: #f9f6f0;
  border: 0.5pt solid #dfd7c9;
  border-left: 2.5pt solid #a8261b;
  border-radius: 0 4pt 4pt 0;
  break-inside: avoid;
}
aside.callout-fact, aside.callout-note, aside.callout-tip { border-left-color: #2f6f9f; background: #f4f8fb; }
aside.callout-critique, aside.callout-warning, aside.callout-important { border-left-color: #9a6a00; background: #fbf8f0; }
.callout-title {
  font-family: 'PT Sans', sans-serif;
  font-size: 7.8pt;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #a8261b;
  margin: 0 0 3pt !important;
  text-align: left !important;
}

/* Сноски и таймкоды в тексте */
.pdf-fn-group, .pdf-nowrap {
  white-space: nowrap;
}
.pdf-fn, a.pdf-fn {
  font-family: 'PT Sans', sans-serif;
  font-size: 7.5pt;
  font-weight: 700;
  color: #a8261b;
  vertical-align: super;
  line-height: 0;
  white-space: nowrap;
  margin-left: 1.4pt;
}
.pdf-fn + .pdf-fn {
  margin-left: 0.8pt;
}
.pdf-fn-num {
  color: #a8261b;
}
a.pdf-ts {
  font-family: 'PT Sans', sans-serif;
  font-size: 8.2pt;
  font-weight: 400;
  color: #8c3228;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Формулы (MathJax SVG) */
.pdf-math-inline {
  display: inline;
  font-size: 9.6pt;
}
.pdf-math-inline svg {
  display: inline-block;
  max-width: 100%;
}
.pdf-math-block {
  margin: 9pt 0 10pt;
  text-align: center;
  break-inside: avoid;
  page-break-inside: avoid;
}
.pdf-math-block svg {
  max-width: 96%;
  height: auto;
}

/* Списки, код, таблицы */
.pdf-body ul, .pdf-body ol {
  margin: 0 0 7pt;
  padding-left: 16pt;
}
.pdf-body li {
  margin-bottom: 3pt;
  text-align: justify;
}
.pdf-body code {
  font-family: 'Consolas', 'DejaVu Sans Mono', monospace;
  font-size: 8.4pt;
  background: #f3efe7;
  padding: 0.5pt 3pt;
  border-radius: 2.5pt;
}
.pdf-body pre {
  margin: 8pt 0;
  padding: 7pt 9pt;
  background: #f7f4ee;
  border: 0.5pt solid #e2dbd0;
  border-radius: 4pt;
  font-size: 8pt;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  break-inside: avoid;
}
.pdf-body pre code { background: none; padding: 0; font-size: inherit; }

.pdf-body table {
  width: 100%;
  border-collapse: collapse;
  margin: 9pt 0;
  font-family: 'PT Sans', sans-serif;
  font-size: 8.4pt;
  line-height: 1.38;
  hyphens: none;
}
.pdf-body th, .pdf-body td {
  padding: 4.5pt 6pt;
  border: 0.5pt solid #d9d2c5;
  text-align: left;
  vertical-align: top;
}
.pdf-body th {
  background: #f3efe7;
  font-weight: 700;
}
.pdf-body tr { break-inside: avoid; }

/* ── Библиография ── */
.pdf-bib-section {
  margin-top: 14pt;
  padding-top: 6pt;
  border-top: 1pt solid #d9d1c4;
}
.pdf-bib-section h2, .pdf-bib-section h3, .pdf-bib-section h4 {
  border-top: 0;
  padding-top: 0;
  margin-top: 4pt;
}
.pdf-bib-list {
  padding-left: 28pt !important;
  margin-top: 6pt !important;
}
.pdf-bib-list li {
  font-size: 8.5pt;
  line-height: 1.42;
  color: #252a27;
  padding-left: 3pt;
  margin-bottom: 3pt;
  text-align: justify;
  overflow-wrap: anywhere;
  break-inside: avoid;
}
.pdf-bib-list li::marker {
  font-family: 'PT Sans', sans-serif;
  font-weight: 700;
  font-size: 8pt;
  color: #a8261b;
}

/* ── Колофон ── */
.pdf-colophon {
  margin-top: 12pt;
  padding-top: 6pt;
  border-top: 0.6pt solid #dfd8cc;
  font-family: 'PT Sans', sans-serif;
  font-size: 7.7pt;
  line-height: 1.4;
  color: #6b726d;
  break-inside: avoid;
}
.pdf-colophon strong { color: #1a1d1b; }
</style>
</head>
<body>
  <header class="pdf-cover">
    <div class="pdf-masthead">
      <div class="pdf-brand">
        <svg class="pdf-logo-badge" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="56" height="56" rx="13" fill="#a8261b"/>
          <path d="M19 14v28M39 14 21 28 39 42" stroke="#fffdf8" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        </svg>
        <span class="pdf-brand-name">${escHtml(job.site || 'Красный Кабан')}</span>
      </div>
      <div class="pdf-masthead-right">
        <a href="${escHtml(articleUrl)}">redboar.blog</a>
      </div>
    </div>

    <div class="pdf-meta">
      <span class="pdf-format-badge">${escHtml(formatLabel)}</span>
      <span>${escHtml(job.date)}</span>
      ${job.minutes ? `<span>·</span><span>~${escHtml(job.minutes)} мин чтения</span>` : ''}
      ${job.words ? `<span>·</span><span>${Number(job.words).toLocaleString('ru-RU')} слов</span>` : ''}
    </div>

    <h1 class="pdf-title">${escHtml(job.title)}</h1>
    ${job.description ? `<p class="pdf-lede">${escHtml(job.description)}</p>` : ''}
    ${tagsHtml}
    ${sourceHtml}
  </header>

  ${tocHtml}

  <main class="pdf-body">
    ${html}
  </main>

  <footer class="pdf-colophon">
    <strong>${escHtml(job.site || 'Красный Кабан')}</strong> — печатная версия статьи.<br>
    Постоянная ссылка на онлайн-версию (с интерактивным видео, аудиоозвучкой и всплывающими сносками):
    <a href="${escHtml(articleUrl)}">${escHtml(articleUrl)}</a>
  </footer>
</body>
</html>`;
}

/* ═════════ Точка входа: режим CI (`public`) и автономный режим (`--article`) ═════════ */
async function main() {
  const args = process.argv.slice(2);
  const articleIdx = args.indexOf('--article');

  // Хэш скрипта + шрифтов для надёжной инвалидации кэша
  const templateHash = crypto.createHash('sha1');
  templateHash.update(PDF_TEMPLATE_VERSION);
  templateHash.update(fs.readFileSync(fileURLToPath(import.meta.url)));
  for (const f of fs.readdirSync(FONTS_DIR).filter(x => x.endsWith('.ttf')).sort()) {
    templateHash.update(f);
    templateHash.update(String(fs.statSync(path.join(FONTS_DIR, f)).size));
  }
  const baseKey = templateHash.digest('hex').slice(0, 12);

  if (articleIdx !== -1) {
    const mdPath = path.resolve(args[articleIdx + 1]);
    const outIdx = args.indexOf('--out');
    const raw = fs.readFileSync(mdPath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const slug = meta.slug || path.basename(mdPath, '.md');
    const outPdf = outIdx !== -1 ? path.resolve(args[outIdx + 1]) : path.resolve(`${slug}.pdf`);

    const plainForTime = body
      .replace(/^[\s\S]*?(##\s+Блок\s+1\b)/, '$1')
      .replace(/\n#{2,4}\s+(?:Библиографический список|Список литературы)[\s\S]*$/, '');
    const words = body.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    const readWords = plainForTime.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    const minutes = Math.max(1, Math.ceil(readWords / 200));

    const job = {
      slug,
      title: meta.title || slug,
      description: meta.description || '',
      date: formatRussianDate(meta.date),
      minutes,
      words,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      url: `https://redboar.blog/${slug}/`,
      site: 'Красный Кабан',
      html: markdownToHtml(body),
    };

    const fullHtml = await buildPrintDocument(job);
    const tmpHtml = path.join(os.tmpdir(), `redboar-preview-${Date.now()}.html`);
    fs.writeFileSync(tmpHtml, fullHtml, 'utf8');
    const browser = await launchBrowserCdp();
    try {
      const pdfBuf = await browser.htmlFileToPdf(tmpHtml);
      fs.mkdirSync(path.dirname(outPdf), { recursive: true });
      fs.writeFileSync(outPdf, pdfBuf);
      console.log(`PDF создан: ${outPdf} (${(pdfBuf.length / 1024).toFixed(1)} КБ, Outlines=${pdfBuf.includes('/Outlines')}, Annots=${pdfBuf.includes('/Annots')})`);
    } finally {
      browser.close();
      try { fs.unlinkSync(tmpHtml); } catch {}
      if (mathJaxReady) MathJax.done();
    }
    return;
  }

  // Режим сборки сайта после Hugo: node scripts/generate-pdfs.mjs public
  const OUT = path.resolve(args[0] || 'public');
  const PDF_DIR = path.join(OUT, 'pdf');
  if (!fs.existsSync(PDF_DIR)) {
    console.log('PDF: заданий нет.');
    return;
  }

  const jobFiles = fs.readdirSync(PDF_DIR).filter(f => f.endsWith('.json')).sort();
  if (!jobFiles.length) {
    console.log('PDF: заданий нет.');
    return;
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const toRender = [];
  let cachedCount = 0;

  for (const file of jobFiles) {
    const jsonPath = path.join(PDF_DIR, file);
    const raw = fs.readFileSync(jsonPath, 'utf8');
    const hash = crypto.createHash('sha1').update(baseKey).update(raw).digest('hex').slice(0, 16);
    const cacheFile = path.join(CACHE_DIR, `${hash}.pdf`);
    const outPdf = path.join(PDF_DIR, file.replace(/\.json$/, '.pdf'));
    if (fs.existsSync(cacheFile)) {
      fs.copyFileSync(cacheFile, outPdf);
      fs.unlinkSync(jsonPath);
      cachedCount++;
    } else {
      toRender.push({ jsonPath, outPdf, cacheFile, job: JSON.parse(raw) });
    }
  }

  let builtCount = 0;
  if (toRender.length) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redboar-pdf-html-'));
    const browser = await launchBrowserCdp();
    try {
      for (const item of toRender) {
        const fullHtml = await buildPrintDocument(item.job);
        const tmpHtml = path.join(tmpDir, `${item.job.slug}.html`);
        fs.writeFileSync(tmpHtml, fullHtml, 'utf8');
        const pdfBuf = await browser.htmlFileToPdf(tmpHtml);
        fs.writeFileSync(item.outPdf, pdfBuf);
        fs.writeFileSync(item.cacheFile, pdfBuf);
        fs.unlinkSync(item.jsonPath);
        builtCount++;
      }
    } finally {
      browser.close();
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      if (mathJaxReady) MathJax.done();
    }
  }

  console.log(`PDF статей: сгенерировано ${builtCount}, из кэша ${cachedCount}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
