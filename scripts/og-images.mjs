// Рисует картинку-превью 1200×630 для каждой статьи (Telegram, WhatsApp, VK и т.д.).
// Запуск после `hugo`: node scripts/og-images.mjs public
// Hugo кладёт задания в public/og/<имя>.json, скрипт создаёт public/og/<имя>.png
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import { Resvg } from '@resvg/resvg-js';

const OUT = process.argv[2] || 'public';
const DIR = path.join(OUT, 'og');
const CACHE_DIR = path.resolve('.cache/og');
const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const F = {
  serif: path.join(FONTS, 'PT_Serif-Web-Bold.ttf'),
  sans: path.join(FONTS, 'PT_Sans-Web-Regular.ttf'),
  sansBold: path.join(FONTS, 'PT_Sans-Web-Bold.ttf'),
};
if (!fs.existsSync(DIR)) { console.log('Превью: заданий нет.'); process.exit(0); }
function loadFont(filePath) {
  const buf = fs.readFileSync(filePath);
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}
const serif = loadFont(F.serif);
const sans = loadFont(F.sans);

const W = 1200, H = 630, PADX = 96, MAXW = W - PADX * 2;
const C = { bg: '#f6f3ec', ink: '#1d211f', muted: '#5d645f', border: '#e0dbcf', accent: '#a8261b', soft: '#f4e0db' };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text, size, maxLines) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean), lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (serif.getAdvanceWidth(t, size) <= MAXW) {
      cur = t;
      continue;
    }
    if (/^[А-Яа-яЁёA-Za-z0-9«"(]{3,}-[А-Яа-яЁёA-Za-z0-9»"),.:;!?-]{3,}$/.test(w)) {
      const parts = w.match(/[^-]+-?/g);
      for (let idx = 0; idx < parts.length; idx++) {
        const part = parts[idx];
        const next = idx === 0 ? (cur ? cur + ' ' + part : part) : cur + part;
        if (serif.getAdvanceWidth(next, size) <= MAXW || !cur) cur = next;
        else { lines.push(cur); cur = part; }
      }
      continue;
    }
    if (cur) { lines.push(cur); cur = w; }
    else cur = w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    let last = cut[maxLines - 1];
    while (last && serif.getAdvanceWidth(last + '…', size) > MAXW) {
      const next = last.replace(/\s*\S+$/, '');
      last = next && next !== last ? next : last.slice(0, -1);
    }
    cut[maxLines - 1] = last.replace(/[,:;.\s—-]+$/, '') + '…';
    return cut;
  }
  return lines;
}

const SEAL_INNER = fs.readFileSync(new URL('../static/favicon.svg', import.meta.url), 'utf8')
  .replace(/^<svg[^>]*>/i, '')
  .replace(/<\/svg>\s*$/i, '')
  .trim();

fs.mkdirSync(CACHE_DIR, { recursive: true });
let n = 0, cached = 0;
for (const file of fs.readdirSync(DIR).filter(f => f.endsWith('.json'))) {
  const raw = fs.readFileSync(path.join(DIR, file), 'utf8');
  const hash = crypto.createHash('sha1').update('og-editorial-v3:').update(raw).digest('hex').slice(0, 16);
  const cacheFile = path.join(CACHE_DIR, `${hash}.png`);
  const outPng = path.join(DIR, file.replace(/\.json$/, '.png'));
  if (fs.existsSync(cacheFile)) {
    fs.copyFileSync(cacheFile, outPng);
    fs.unlinkSync(path.join(DIR, file));
    cached++;
    continue;
  }
  const job = JSON.parse(raw);
  // Подбираем размер заголовка, чтобы он поместился в 4 строки
  let size = 70, lines;
  for (; size >= 46; size -= 2) {
    lines = wrap(job.title, size, 99);
    if (lines.length <= 4 && lines.every(l => serif.getAdvanceWidth(l, size) <= MAXW)) break;
  }
  lines = wrap(job.title, size, 4);
  const lh = Math.round(size * 1.14);
  const blockH = lines.length * lh;
  const areaTop = 160;
  const areaBottom = 486;
  const top = areaTop + Math.max(0, (areaBottom - areaTop - blockH) / 2);
  const titleSvg = lines.map((l, i) => `<text x="${PADX}" y="${top + size * 0.86 + i * lh}" font-family="PT Serif" font-weight="700" font-size="${size}" fill="${C.ink}">${esc(l)}</text>`).join('');
  const maxTagRight = W - PADX - 220;
  let tx = PADX;
  const tagSvg = [];
  for (const rawTag of (job.tags || []).slice(0, 4)) {
    const label = '#' + String(rawTag).trim().toLowerCase();
    const w = Math.round(sans.getAdvanceWidth(label, 23) + 34);
    if (tx + w > maxTagRight) break;
    tagSvg.push(`<rect x="${tx}" y="518" width="${w}" height="44" rx="22" fill="${C.soft}"/><text x="${tx + w / 2}" y="548" text-anchor="middle" font-family="PT Sans" font-size="23" fill="${C.accent}">${esc(label)}</text>`);
    tx += w + 12;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect width="18" height="${H}" fill="${C.accent}"/>
  <svg x="${PADX}" y="54" width="60" height="60" viewBox="0 0 256 256">${SEAL_INNER}</svg>
  <text x="${PADX + 78}" y="94" font-family="PT Sans" font-weight="700" font-size="30" fill="${C.ink}">${esc(job.site)}</text>
  <text x="${W - PADX}" y="93" text-anchor="end" font-family="PT Sans" font-size="25" fill="${C.muted}">${esc(job.date)} · ${job.minutes} мин чтения</text>
  <line x1="${PADX}" y1="138" x2="${W - PADX}" y2="138" stroke="${C.border}" stroke-width="2"/>
  ${titleSvg}
  <line x1="${PADX}" y1="496" x2="${W - PADX}" y2="496" stroke="${C.border}" stroke-width="1.5" opacity="0.65"/>
  ${tagSvg.join('')}
  <text x="${W - PADX}" y="548" text-anchor="end" font-family="PT Sans" font-weight="700" font-size="21" fill="${C.accent}" letter-spacing="1.4">REDBOAR.BLOG</text>
</svg>`;
  const png = new Resvg(svg, { font: { fontFiles: [F.serif, F.sans, F.sansBold], loadSystemFonts: false, defaultFontFamily: 'PT Sans' } }).render().asPng();
  fs.writeFileSync(outPng, png);
  fs.writeFileSync(cacheFile, png);
  fs.unlinkSync(path.join(DIR, file));
  n++;
}
console.log(`Превью статей: сгенерировано ${n}, из кэша ${cached}`);
