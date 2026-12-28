#!/usr/bin/env python3
"""
Генератор полной аудиоверсии (подкаст-формат) статей сайта «Красный Кабан».

Очищает Markdown от сносок, таймкодов, структурной карты, формул и библиографии,
озвучивает текст нейросетевым голосом (Microsoft Edge TTS, ru-RU-DmitryNeural),
вставляет естественные паузы между абзацами/цитатами/главами и сохраняет:
  - static/audio/<slug>.mp3
  - static/audio/<slug>.json (длительность и таймкоды глав)

Использование:
  python scripts/generate-audio.py content/articles/classes-and-proletariat-in-2026-analysis.md
  python scripts/generate-audio.py content/articles/classes-and-proletariat-in-2026-analysis.md --dry-run
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from xml.sax.saxutils import escape as xml_escape

# ───────── MPEG-2 Layer III (24 kHz, 48 kbps, mono) утилиты ─────────
# edge-tts по умолчанию отдаёт audio-24khz-48kbitrate-mono-mp3:
# каждый фрейм = 144 байта = 576 сэмплов = 0.024 сек.
# Заголовок 0xFF 0xF3 0x64 0xC4 (MPEG-2, Layer III, no CRC, 48kbps, 24kHz, no pad, mono)
SILENCE_FRAME_24K_48K_MONO = bytes([0xFF, 0xF3, 0x64, 0xC4]) + bytes(140)

MPEG_BITRATES = {
    (3, 1): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],  # MPEG-1 L3
    (2, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],     # MPEG-2 L3
    (0, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],     # MPEG-2.5 L3
}
MPEG_SAMPLERATES = {
    3: [44100, 48000, 32000, 0],
    2: [22050, 24000, 16000, 0],
    0: [11025, 12000, 8000, 0],
}


def mp3_duration_seconds(data: bytes) -> float:
    """Точный подсчёт длительности MP3-буфера по заголовкам MPEG-фреймов."""
    i = 0
    n = len(data)
    total_sec = 0.0

    # Пропустить ID3v2 тег в начале, если есть
    if n >= 10 and data[:3] == b"ID3":
        size = ((data[6] & 0x7F) << 21) | ((data[7] & 0x7F) << 14) | ((data[8] & 0x7F) << 7) | (data[9] & 0x7F)
        i = 10 + size

    while i + 4 <= n:
        b0 = data[i]
        b1 = data[i + 1]
        if b0 == 0xFF and (b1 & 0xE0) == 0xE0:
            ver = (b1 >> 3) & 0x03
            layer = (b1 >> 1) & 0x03
            b2 = data[i + 2]
            br_idx = (b2 >> 4) & 0x0F
            sr_idx = (b2 >> 2) & 0x03
            pad = (b2 >> 1) & 0x01

            bitrates = MPEG_BITRATES.get((ver, layer))
            samplerates = MPEG_SAMPLERATES.get(ver)
            if bitrates and samplerates and 0 < br_idx < 15 and sr_idx < 3:
                br = bitrates[br_idx] * 1000
                sr = samplerates[sr_idx]
                samples = 1152 if ver == 3 else 576
                frame_len = (samples // 8) * br // sr + pad
                if frame_len > 4 and i + frame_len <= n:
                    total_sec += samples / sr
                    i += frame_len
                    continue
        i += 1
    return total_sec


def make_silence(seconds: float) -> bytes:
    """Генерирует тишину в формате MPEG-2 Layer III 24kHz 48kbps mono."""
    frames = max(1, round(seconds / 0.024))
    return SILENCE_FRAME_24K_48K_MONO * frames


# ───────── Парсинг и очистка Markdown ─────────

@dataclass
class Segment:
    kind: str       # 'intro' | 'chapter' | 'subhead' | 'quote' | 'text'
    text: str
    chapter_title: str | None = None
    chapter_level: int = 2
    pause_before: float = 0.0
    pause_after: float = 0.35


ABBREV_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bтрлн\s+долл\.(?:\s*США)?", re.I), "триллионов долларов"),
    (re.compile(r"\bмлрд\s+долл\.(?:\s*США)?", re.I), "миллиардов долларов"),
    (re.compile(r"\bмлн\s+долл\.(?:\s*США)?", re.I), "миллионов долларов"),
    (re.compile(r"\bтыс\.\s+долл\.(?:\s*США)?", re.I), "тысяч долларов"),
    (re.compile(r"\bдолл\.\s*США\b", re.I), "долларов США"),
    (re.compile(r"\bдолл\.", re.I), "долларов"),
    (re.compile(r"\bруб\.", re.I), "рублей"),
    (re.compile(r"\bтыс\.", re.I), "тысяч"),
    (re.compile(r"\bмлн\b", re.I), "миллионов"),
    (re.compile(r"\bмлрд\b", re.I), "миллиардов"),
    (re.compile(r"\bтрлн\b", re.I), "триллионов"),
    (re.compile(r"\bт\.\s*д\.", re.I), "так далее"),
    (re.compile(r"\bт\.\s*п\.", re.I), "тому подобное"),
    (re.compile(r"\bт\.\s*е\.", re.I), "то есть"),
    (re.compile(r"\bв\s+т\.\s*ч\.", re.I), "в том числе"),
    (re.compile(r"\bи\s+др\.", re.I), "и других"),
    (re.compile(r"\bсм\.", re.I), "смотри"),
    (re.compile(r"\bср\.", re.I), "сравни"),
    (re.compile(r"\bгг\.", re.I), "годов"),
    (re.compile(r"\bвв\.", re.I), "веков"),
    (re.compile(r"\bпо\s+ППС\b"), "по паритету покупательной способности"),
    (re.compile(r"\bПСС\b"), "Полное собрание сочинений"),
]


def parse_frontmatter(raw: str) -> tuple[dict[str, str], str]:
    m = re.match(r"^---\s*\n([\s\S]*?)\n---\s*\n?", raw)
    if not m:
        return {}, raw
    meta: dict[str, str] = {}
    for line in m.group(1).splitlines():
        kv = re.match(r"^([a-zA-Z0-9_-]+):\s*(.*)$", line)
        if kv:
            val = kv.group(2).strip()
            if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                val = val[1:-1]
            meta[kv.group(1)] = val
    return meta, raw[m.end():]


TS_MARKER = "\u27eaTS\u27eb"
TS_ITEM_SRC = r"\d{1,2}:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?"
TS_BRACKET_RE = re.compile(rf"\[{TS_ITEM_SRC}(?:\s*[;,]\s*{TS_ITEM_SRC})*\]")
TS_BARE_RE = re.compile(rf"(?:^|(?<=[\s(«])){TS_ITEM_SRC}(?=\s|[)».,;:!?]|$)")
TS_RANGE_PHRASE_RE = re.compile(
    r"(?:^|(?<=[\s(«]))(?:(?:в\s+интервале|в\s+отрезке|на\s+отрезке)\s+)?(?:с|со|от)\s+\u27eaTS\u27eb\s+(?:по|до|и\s+до)\s+\u27eaTS\u27eb",
    re.I,
)
TS_INTRO_PHRASE_RE = re.compile(
    r"(?:^|(?<=[\s(«]))(?:(?:уже|ровно|примерно|приблизительно|вплоть|начиная|прямо|именно|сразу)\s+)?"
    r"(?:на|в|во|к|по|с|со|от|до)\s+"
    r"(?:(?:временн[а-яё]+\s+)?отметк[а-яё]+|таймкод[а-яё]*|кадр[а-яё]*|момент[а-яё]*|интервал[а-яё]*|отрезк[а-яё]*|фрагмент[а-яё]*|секунд[а-яё]+|минут[а-яё]+)\s+"
    r"\u27eaTS\u27eb(?:\s*(?:,|;|и|—|–|-)\s*(?:на\s+|в\s+|к\s+|по\s+|до\s+)?\u27eaTS\u27eb)*",
    re.I,
)
TS_PREP_PHRASE_RE = re.compile(
    r"(?:^|(?<=[\s(«]))(?:(?:уже|ровно|примерно|приблизительно|вплоть|начиная|прямо|именно)\s+)?"
    r"(?:на|в|к|с|со|по|от|до)\s+\u27eaTS\u27eb(?:\s*(?:,|;|и|—|–|-)\s*(?:на\s+|в\s+|к\s+|по\s+|до\s+)?\u27eaTS\u27eb)*",
    re.I,
)


def strip_timecode_phrases(text: str) -> str:
    text = TS_BRACKET_RE.sub(TS_MARKER, text)
    text = TS_BARE_RE.sub(TS_MARKER, text)
    text = TS_RANGE_PHRASE_RE.sub("", text)
    text = TS_INTRO_PHRASE_RE.sub("", text)
    text = TS_PREP_PHRASE_RE.sub("", text)
    return text.replace(TS_MARKER, "")


def clean_inline(text: str) -> str:
    # Убрать HTML-теги
    text = re.sub(r"<[^>]+>", " ", text)

    # Убрать таймкоды в двойных скобках [[00:05](https://...)] или [[00:01:12](...)]
    text = re.sub(r"\[\s*\[\d{1,2}:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]\([^)]*\)\s*\]", TS_MARKER, text)

    # Убрать ссылки-таймкоды [00:05](https://...)
    text = re.sub(r"\[\d{1,2}:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]\([^)]*\)", TS_MARKER, text)

    # Обычные Markdown-ссылки [текст](url) -> текст
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)

    # Убрать голые URL
    text = re.sub(r"https?://\S+", "", text)

    # Убрать блочные и строчные LaTeX-формулы
    text = re.sub(r"\$\$[\s\S]*?\$\$", " ", text)
    text = re.sub(r"(?<!\\)\$[^$\n]+?\$", " ", text)
    text = text.replace(r"\$", " долларов ")

    # Умная очистка таймкодов вместе с «осиротевшими» предлогами и вводными словами
    text = strip_timecode_phrases(text)

    # Убрать сноски и служебные квадратные скобки:
    # [1], [1, 2], [1–3], [Абзацы 1 — 3], [В. И. Ленин, ...]
    text = re.sub(r"\[[^\]]*\]", "", text)

    # Убрать служебные стрелки и спецсимволы
    text = re.sub(r"[➟→←↓↑•▪▫]", " ", text)

    # Убрать Markdown-выделения (**жирный**, *курсив*, `код`, _курсив_)
    text = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
    text = re.sub(r"\*([^*]+)\*", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"(?<!\w)_([^_]+)_(?!\w)", r"\1", text)

    # Убрать экранирование обратным слэшем
    text = re.sub(r"\\([*_#\[\]()])", r"\1", text)

    # Расшифровка сокращений
    for pat, repl in ABBREV_RULES:
        text = pat.sub(repl, text)

    # Убрать пустые скобки и висячие знаки внутри скобок после вырезания таймкодов
    text = re.sub(r"\(\s*[;,.:—–-]+\s*", "(", text)
    text = re.sub(r"\s*[;,.:—–-]+\s*\)", ")", text)
    text = re.sub(r"\s+\)", ")", text)
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r"\(\s*\)", "", text)

    # Нормализация пунктуации и пробелов
    text = re.sub(r"\s+([.,;:!?])", r"\1", text)
    text = re.sub(r"([.!?…][»\"”)]+)\s*\.", r"\1", text)
    text = re.sub(r"([.,;:!?]){2,}", lambda m: m.group(0)[0] if m.group(0) != "..." else "...", text)
    text = re.sub(r"(^|[.!?]\s+)[,;:\s—–-]+", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"(^|[.!?]\s+)([а-яё])", lambda m: m.group(1) + m.group(2).upper(), text)
    return text


def clean_chapter_title(raw_heading: str) -> tuple[str, str]:
    """
    Превращает 'Глава 1 [00:00:00 — 00:02:26]: Название' или 'Блок 1 ...' ->
      display_title: '1. Название'
      spoken_title:  'Глава 1. Название.' / 'Блок 1. Название.'
    """
    h = clean_inline(raw_heading)
    m = re.match(r"^(Глава|Блок)\s+(\d+)\s*[:.—–-]\s*(.+)$", h, re.I)
    if m:
        unit, num, rest = m.group(1).capitalize(), m.group(2), m.group(3).strip()
        return f"{num}. {rest}", f"{unit} {num}. {rest}."
    return h, f"{h}."


def extract_segments(md_path: pathlib.Path) -> tuple[dict[str, str], list[Segment]]:
    raw = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(raw)

    # Убрать многострочные HTML-блоки (видеоплееры, встроенные PDF-читалки)
    body = re.sub(r"<div\s+class=\"video-wrap\"[\s\S]*?</div>", "", body, flags=re.I)
    body = re.sub(r"<details\s+class=\"doc-reader\"[\s\S]*?</details>", "", body, flags=re.I)
    body = re.sub(r"\$\$[\s\S]*?\$\$", "", body)

    segments: list[Segment] = []
    title = clean_inline(meta.get("title", md_path.stem))
    if title:
        segments.append(Segment(
            kind="intro",
            text=f"{title}.",
            chapter_title="Введение",
            pause_before=0.25,
            pause_after=0.9,
        ))

    lines = body.splitlines()
    skip_section = False
    in_code = False
    para_buf: list[str] = []
    quote_buf: list[str] = []

    def flush_para() -> None:
        if not para_buf:
            return
        joined = clean_inline(" ".join(para_buf))
        para_buf.clear()
        if joined and len(joined) > 1:
            segments.append(Segment(kind="text", text=joined, pause_before=0.0, pause_after=0.4))

    def flush_quote() -> None:
        if not quote_buf:
            return
        raw_q = " ".join(quote_buf)
        quote_buf.clear()
        prefix = ""
        if re.search(r"\[\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]?", raw_q):
            prefix = "Цитата из видео. "
        elif re.search(r"\[\s*[Сс]тр\.?\s*\d+", raw_q):
            prefix = "Цитата из документа. "
        joined = clean_inline(raw_q)
        if joined and len(joined) > 1:
            segments.append(Segment(kind="quote", text=prefix + joined, pause_before=0.45, pause_after=0.55))

    for line in lines:
        s = line.strip()

        if s.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue

        # Проверка заголовков
        hm = re.match(r"^(#{2,4})\s+(.+)$", s)
        if hm:
            flush_para()
            flush_quote()
            level = len(hm.group(1))
            htext = hm.group(2).strip()

            # Конец основной статьи — библиография
            if re.search(r"Библиографический\s+список|Список\s+литературы", htext, re.I):
                break

            # Структурную карту (оглавление) пропускаем целиком
            if re.search(r"Структурная\s+карта", htext, re.I):
                skip_section = True
                continue

            skip_section = False

            if level == 2:
                display_t, spoken_t = clean_chapter_title(htext)
                segments.append(Segment(
                    kind="chapter",
                    text=spoken_t,
                    chapter_title=display_t,
                    pause_before=1.1,
                    pause_after=0.65,
                ))
            else:
                cleaned_h = clean_inline(htext)
                if cleaned_h:
                    spoken_h = cleaned_h if cleaned_h.endswith((".", "!", "?")) else cleaned_h + "."
                    segments.append(Segment(
                        kind="subhead",
                        text=spoken_h,
                        chapter_title=cleaned_h if level == 3 else None,
                        chapter_level=3,
                        pause_before=0.7,
                        pause_after=0.45,
                    ))
            continue

        if skip_section:
            if s == "---":
                skip_section = False
            continue

        # Горизонтальная черта / пустая строка
        if not s or s == "---" or s == "***":
            flush_para()
            flush_quote()
            continue

        # Таблицы Markdown — пропускаем строки-разделители и таблицы
        if s.startswith("|") and s.endswith("|"):
            flush_para()
            flush_quote()
            continue

        # Цитаты
        if s.startswith(">"):
            flush_para()
            q_line = re.sub(r"^>+\s*", "", s)
            if q_line:
                quote_buf.append(q_line)
            continue

        flush_quote()

        # Пункты списков (1. ... или - ...)
        lm = re.match(r"^(?:[-*+]|\d+\.)\s+(.+)$", s)
        if lm:
            flush_para()
            item = clean_inline(lm.group(1))
            if item:
                segments.append(Segment(kind="text", text=item, pause_before=0.1, pause_after=0.35))
            continue

        para_buf.append(s)

    flush_para()
    flush_quote()
    return meta, segments


def split_long_text(text: str, max_chars: int = 1600) -> list[str]:
    """Разбивает длинный абзац на фрагменты по границам предложений."""
    if len(text) <= max_chars:
        return [text]
    sentences = re.split(r"(?<=[.!?…])\s+", text)
    chunks: list[str] = []
    cur = ""
    for sent in sentences:
        if cur and len(cur) + 1 + len(sent) > max_chars:
            chunks.append(cur.strip())
            cur = sent
        else:
            cur = f"{cur} {sent}".strip() if cur else sent
    if cur:
        chunks.append(cur.strip())
    return chunks


def merge_adjacent_text_segments(segments: list[Segment], max_chars: int = 3200) -> list[Segment]:
    """Объединяет соседние обычные абзацы до max_chars, чтобы уменьшить число запросов к TTS."""
    merged: list[Segment] = []
    for seg in segments:
        if (
            merged
            and merged[-1].kind == "text"
            and seg.kind == "text"
            and not seg.chapter_title
            and len(merged[-1].text) + 2 + len(seg.text) <= max_chars
        ):
            merged[-1].text = merged[-1].text + "\n\n" + seg.text
        else:
            merged.append(seg)
    return merged


# ───────── Синтез через официальный Azure Speech REST API (Free F0 / Standard) ─────────

def synth_azure_chunk(
    text: str,
    voice: str,
    key: str,
    region: str,
    rate: str = "0%",
    retries: int = 6,
) -> bytes:
    url = f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1"
    escaped = xml_escape(text)
    if rate and rate != "0%":
        inner = f"<prosody rate='{rate}'>{escaped}</prosody>"
    else:
        inner = escaped
    ssml = (
        "<speak version='1.0' xml:lang='ru-RU'>"
        f"<voice xml:lang='ru-RU' name='{voice}'>{inner}</voice>"
        "</speak>"
    ).encode("utf-8")

    headers = {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
        "User-Agent": "krasny-kaban-tts/1.0",
    }

    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, data=ssml, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read()
                if not data:
                    raise RuntimeError("Empty audio response from Azure Speech")
                return data
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", errors="ignore")[:200]
            if err.code in (401, 403):
                raise RuntimeError(f"Azure Speech auth error ({err.code}): проверьте AZURE_SPEECH_KEY и AZURE_SPEECH_REGION ({region}). {body}") from err
            if attempt == retries:
                raise RuntimeError(f"Azure Speech HTTP {err.code}: {body}") from err
            wait = 6.0 * attempt if err.code == 429 else 2.5 * attempt
            print(f"    Azure HTTP {err.code}, повтор {attempt}/{retries} через {wait:.0f}с...", flush=True)
            time.sleep(wait)
        except Exception as exc:
            if attempt == retries:
                raise RuntimeError(f"Azure Speech error: {exc}") from exc
            wait = 2.5 * attempt
            print(f"    Повтор {attempt}/{retries} через {wait:.0f}с ({type(exc).__name__})", flush=True)
            time.sleep(wait)
    return b""


def build_audio_azure(
    md_path: pathlib.Path,
    out_dir: pathlib.Path,
    voice: str,
    quote_voice: str,
    key: str,
    region: str,
    delay_sec: float = 3.1,
) -> None:
    if not key:
        print("Ошибка: не задан ключ AZURE_SPEECH_KEY (передайте --azure-key или переменную окружения AZURE_SPEECH_KEY).", file=sys.stderr)
        sys.exit(1)

    meta, raw_segments = extract_segments(md_path)
    segments = merge_adjacent_text_segments(raw_segments, max_chars=3600)
    slug = meta.get("slug") or md_path.stem
    title = meta.get("title") or slug

    total_chars = sum(len(s.text) for s in segments)
    chapters_preview = [s.chapter_title for s in segments if s.chapter_title]
    print(f"Статья: {title}")
    print(f"Slug:   {slug}")
    print(f"Движок: Azure Speech REST API ({region}, голос {voice})")
    print(f"Сегментов: {len(segments)} (было {len(raw_segments)}), символов: {total_chars:,}")
    print(f"Глав: {len(chapters_preview)}")
    for ch in chapters_preview:
        print(f"  - {ch}")

    cache_dir = out_dir.parent.parent / ".cache" / "audio-azure" / slug
    cache_dir.mkdir(parents=True, exist_ok=True)

    jobs: list[tuple[int, str, str, str]] = []  # (seg_idx, text, voice, rate)
    for idx, seg in enumerate(segments):
        parts = split_long_text(seg.text, max_chars=3600)
        if seg.kind == "quote":
            v, rate = quote_voice, "-4%"
        elif seg.kind in ("intro", "chapter", "subhead"):
            v, rate = voice, "-2%"
        else:
            v, rate = voice, "0%"
        for p in parts:
            jobs.append((idx, p, v, rate))

    print(f"Запуск синтеза {len(jobs)} фрагментов через Azure Speech (пауза {delay_sec}с для Free F0)...", flush=True)
    seg_audio: list[bytearray] = [bytearray() for _ in segments]

    for j_idx, (seg_idx, text, v, rate) in enumerate(jobs, 1):
        cache_key = hashlib.sha1(f"azure|{v}|{rate}|{text}".encode("utf-8")).hexdigest()[:16]
        cache_file = cache_dir / f"{cache_key}.mp3"
        if cache_file.exists() and cache_file.stat().st_size > 200:
            data = cache_file.read_bytes()
        else:
            data = synth_azure_chunk(text, v, key, region, rate=rate)
            cache_file.write_bytes(data)
            if j_idx < len(jobs) and delay_sec > 0:
                time.sleep(delay_sec)
        seg_audio[seg_idx].extend(data)
        if j_idx % 5 == 0 or j_idx == len(jobs):
            print(f"  Прогресс: {j_idx}/{len(jobs)} ({j_idx * 100 // len(jobs)}%)", flush=True)

    out_dir.mkdir(parents=True, exist_ok=True)
    mp3_path = out_dir / f"{slug}.mp3"
    json_path = out_dir / f"{slug}.json"

    final_mp3 = bytearray()
    current_sec = 0.0
    chapters: list[dict[str, object]] = []

    for seg, audio_bytes in zip(segments, seg_audio):
        if seg.pause_before > 0:
            sil = make_silence(seg.pause_before)
            final_mp3.extend(sil)
            current_sec += mp3_duration_seconds(sil)

        if seg.chapter_title:
            chapters.append({
                "title": seg.chapter_title,
                "level": seg.chapter_level,
                "start": round(current_sec, 2),
            })

        final_mp3.extend(audio_bytes)
        current_sec += mp3_duration_seconds(bytes(audio_bytes))

        if seg.pause_after > 0:
            sil = make_silence(seg.pause_after)
            final_mp3.extend(sil)
            current_sec += mp3_duration_seconds(sil)

    mp3_path.write_bytes(final_mp3)

    meta_out = {
        "slug": slug,
        "title": title,
        "voice": voice,
        "duration": round(current_sec, 1),
        "sizeBytes": len(final_mp3),
        "chapters": chapters,
    }
    json_path.write_text(json.dumps(meta_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    mins = int(current_sec // 60)
    secs = int(current_sec % 60)
    size_mb = len(final_mp3) / (1024 * 1024)
    print(f"\nГотово!")
    print(f"  MP3:  {mp3_path} ({size_mb:.2f} МБ, длительность {mins}:{secs:02d})")
    print(f"  JSON: {json_path} (глав: {len(chapters)})")


# ───────── Синтез через локальный Piper TTS + LAME MP3 ─────────

def build_audio_piper(
    md_path: pathlib.Path,
    out_dir: pathlib.Path,
    model_name: str,
    model_dir: pathlib.Path,
) -> None:
    import lameenc
    from piper.config import SynthesisConfig
    from piper.voice import PiperVoice

    meta, segments = extract_segments(md_path)
    slug = meta.get("slug") or md_path.stem
    title = meta.get("title") or slug

    total_chars = sum(len(s.text) for s in segments)
    chapters_preview = [s.chapter_title for s in segments if s.chapter_title]
    print(f"Статья: {title}")
    print(f"Slug:   {slug}")
    print(f"Движок: Piper (локальный нейросетевой TTS, модель {model_name})")
    print(f"Сегментов: {len(segments)}, символов для озвучки: {total_chars:,}")
    print(f"Глав: {len(chapters_preview)}")
    for ch in chapters_preview:
        print(f"  - {ch}")

    model_path = model_dir / f"{model_name}.onnx"
    if not model_path.exists():
        print(f"Модель {model_path} не найдена. Скачайте её командой:")
        print(f"  python -m piper.download_voices {model_name} --download-dir {model_dir}")
        sys.exit(1)

    voice = PiperVoice.load(str(model_path))
    sr = voice.config.sample_rate

    enc = lameenc.Encoder()
    enc.set_bit_rate(48)
    enc.set_in_sample_rate(sr)
    enc.set_channels(1)
    enc.set_quality(5)

    cfg_normal = SynthesisConfig(length_scale=1.0)
    cfg_quote = SynthesisConfig(length_scale=1.06)
    cfg_head = SynthesisConfig(length_scale=1.04)

    out_dir.mkdir(parents=True, exist_ok=True)
    mp3_path = out_dir / f"{slug}.mp3"
    json_path = out_dir / f"{slug}.json"

    mp3_chunks: list[bytes] = []
    total_samples = 0
    chapters: list[dict[str, object]] = []

    def push_silence(sec: float) -> None:
        nonlocal total_samples
        if sec <= 0:
            return
        n_samples = int(sr * sec)
        mp3_chunks.append(enc.encode(bytes(n_samples * 2)))
        total_samples += n_samples

    print(f"Синтез {len(segments)} сегментов...", flush=True)
    for idx, seg in enumerate(segments, 1):
        push_silence(seg.pause_before)

        if seg.chapter_title:
            chapters.append({
                "title": seg.chapter_title,
                "start": round(total_samples / sr, 2),
            })

        cfg = cfg_quote if seg.kind == "quote" else (cfg_head if seg.kind in ("intro", "chapter", "subhead") else cfg_normal)
        for audio_chunk in voice.synthesize(seg.text, cfg):
            pcm = audio_chunk.audio_int16_bytes
            if pcm:
                mp3_chunks.append(enc.encode(pcm))
                total_samples += len(pcm) // 2

        push_silence(seg.pause_after)

        if idx % 10 == 0 or idx == len(segments):
            elapsed_audio = total_samples / sr
            print(f"  Прогресс: {idx}/{len(segments)} ({idx * 100 // len(segments)}%) · аудио {int(elapsed_audio // 60)}:{int(elapsed_audio % 60):02d}", flush=True)

    mp3_chunks.append(enc.flush())
    final_mp3 = b"".join(mp3_chunks)
    mp3_path.write_bytes(final_mp3)

    current_sec = total_samples / sr
    meta_out = {
        "slug": slug,
        "title": title,
        "voice": model_name,
        "duration": round(current_sec, 1),
        "sizeBytes": len(final_mp3),
        "chapters": chapters,
    }
    json_path.write_text(json.dumps(meta_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    mins = int(current_sec // 60)
    secs = int(current_sec % 60)
    size_mb = len(final_mp3) / (1024 * 1024)
    print(f"\nГотово!")
    print(f"  MP3:  {mp3_path} ({size_mb:.2f} МБ, длительность {mins}:{secs:02d})")
    print(f"  JSON: {json_path} (глав: {len(chapters)})")


# ───────── Синтез через Edge TTS ─────────

async def synth_one(
    text: str,
    voice: str,
    rate: str,
    pitch: str,
    sem: asyncio.Semaphore,
    cache_dir: pathlib.Path | None = None,
    retries: int = 6,
) -> bytes:
    import edge_tts

    cache_file: pathlib.Path | None = None
    if cache_dir is not None:
        key = hashlib.sha1(f"{voice}|{rate}|{pitch}|{text}".encode("utf-8")).hexdigest()[:16]
        cache_file = cache_dir / f"{key}.mp3"
        if cache_file.exists() and cache_file.stat().st_size > 200:
            return cache_file.read_bytes()

    async def _fetch() -> bytes:
        kwargs = {"text": text, "voice": voice}
        if rate and rate != "+0%":
            kwargs["rate"] = rate
        if pitch and pitch != "+0Hz":
            kwargs["pitch"] = pitch
        comm = edge_tts.Communicate(**kwargs)
        buf = bytearray()
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                buf.extend(chunk["data"])
        if not buf:
            raise RuntimeError("Empty audio buffer from edge-tts")
        return bytes(buf)

    for attempt in range(1, retries + 1):
        try:
            async with sem:
                data = await asyncio.wait_for(_fetch(), timeout=60)
                await asyncio.sleep(0.25)
            if cache_file is not None:
                cache_file.write_bytes(data)
            return data
        except Exception as exc:
            if attempt == retries:
                raise RuntimeError(f"Failed after {retries} attempts: {exc}") from exc
            wait = min(20.0, 2.0 * attempt)
            print(f"    Повтор {attempt}/{retries} через {wait:.0f}с ({type(exc).__name__})", flush=True)
            await asyncio.sleep(wait)
    return b""


async def build_audio(
    md_path: pathlib.Path,
    out_dir: pathlib.Path,
    voice: str,
    quote_voice: str,
    concurrency: int,
    dry_run: bool,
) -> None:
    meta, raw_segments = extract_segments(md_path)
    segments = merge_adjacent_text_segments(raw_segments)
    slug = meta.get("slug") or md_path.stem
    title = meta.get("title") or slug

    total_chars = sum(len(s.text) for s in segments)
    chapters_preview = [s.chapter_title for s in segments if s.chapter_title]
    print(f"Статья: {title}")
    print(f"Slug:   {slug}")
    print(f"Сегментов: {len(segments)} (было {len(raw_segments)}), символов для озвучки: {total_chars:,}")
    print(f"Глав: {len(chapters_preview)}")
    for ch in chapters_preview:
        print(f"  - {ch}")

    if dry_run:
        print("\n--- Пример первых 5 очищенных сегментов ---")
        for seg in segments[:5]:
            print(f"[{seg.kind}] {seg.text[:220]}{'...' if len(seg.text) > 220 else ''}")
        return

    cache_dir = out_dir.parent.parent / ".cache" / "audio" / slug
    cache_dir.mkdir(parents=True, exist_ok=True)

    # Разворачиваем длинные сегменты в задачи синтеза
    jobs: list[tuple[int, str, str, str, str]] = []  # (seg_idx, text, voice, rate, pitch)
    for idx, seg in enumerate(segments):
        parts = split_long_text(seg.text, max_chars=4000)
        v = quote_voice if seg.kind == "quote" else voice
        for p in parts:
            jobs.append((idx, p, v, "+0%", "+0Hz"))

    print(f"Запуск синтеза {len(jobs)} фрагментов (потоков: {concurrency})...", flush=True)
    sem = asyncio.Semaphore(concurrency)
    results: list[bytes] = [b""] * len(jobs)
    done_count = 0

    async def run_job(j_idx: int, text: str, v: str, rate: str, pitch: str) -> None:
        nonlocal done_count
        results[j_idx] = await synth_one(text, v, rate, pitch, sem, cache_dir=cache_dir)
        done_count += 1
        print(f"  Прогресс: {done_count}/{len(jobs)} ({done_count * 100 // len(jobs)}%)", flush=True)

    await asyncio.gather(*(run_job(i, t, v, r, p) for i, (_, t, v, r, p) in enumerate(jobs)))

    # Группируем обратно по сегментам и собираем единый MP3 с точными таймкодами глав
    seg_audio: list[bytearray] = [bytearray() for _ in segments]
    for (seg_idx, *_), audio_bytes in zip(jobs, results):
        seg_audio[seg_idx].extend(audio_bytes)

    out_dir.mkdir(parents=True, exist_ok=True)
    mp3_path = out_dir / f"{slug}.mp3"
    json_path = out_dir / f"{slug}.json"

    final_mp3 = bytearray()
    current_sec = 0.0
    chapters: list[dict[str, object]] = []

    for seg, audio_bytes in zip(segments, seg_audio):
        if seg.pause_before > 0:
            sil = make_silence(seg.pause_before)
            final_mp3.extend(sil)
            current_sec += mp3_duration_seconds(sil)

        if seg.chapter_title:
            chapters.append({
                "title": seg.chapter_title,
                "level": seg.chapter_level,
                "start": round(current_sec, 2),
            })

        final_mp3.extend(audio_bytes)
        current_sec += mp3_duration_seconds(bytes(audio_bytes))

        if seg.pause_after > 0:
            sil = make_silence(seg.pause_after)
            final_mp3.extend(sil)
            current_sec += mp3_duration_seconds(sil)

    mp3_path.write_bytes(final_mp3)

    meta_out = {
        "slug": slug,
        "title": title,
        "voice": voice,
        "duration": round(current_sec, 1),
        "sizeBytes": len(final_mp3),
        "chapters": chapters,
    }
    json_path.write_text(json.dumps(meta_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    mins = int(current_sec // 60)
    secs = int(current_sec % 60)
    size_mb = len(final_mp3) / (1024 * 1024)
    print(f"\nГотово!")
    print(f"  MP3:  {mp3_path} ({size_mb:.2f} МБ, длительность {mins}:{secs:02d})")
    print(f"  JSON: {json_path} (глав: {len(chapters)})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Генератор аудиоверсии статьи в формате подкаста")
    parser.add_argument("article", type=pathlib.Path, help="Путь к Markdown-файлу статьи")
    parser.add_argument("--engine", choices=["azure", "piper", "edge"], default="azure", help="Движок TTS (azure, piper, edge)")
    parser.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("static/audio"), help="Папка вывода")
    parser.add_argument("--azure-key", default=os.environ.get("AZURE_SPEECH_KEY", ""), help="Ключ Azure Speech (или env AZURE_SPEECH_KEY)")
    parser.add_argument("--azure-region", default=os.environ.get("AZURE_SPEECH_REGION", "westeurope"), help="Регион Azure Speech (напр. westeurope, eastus)")
    parser.add_argument("--azure-delay", type=float, default=3.1, help="Пауза между запросами Azure в сек (3.1 для Free F0)")
    parser.add_argument("--piper-model", default="ru_RU-dmitri-medium", help="Имя модели Piper TTS")
    parser.add_argument("--piper-dir", type=pathlib.Path, default=pathlib.Path(".cache/piper"), help="Папка с моделями Piper")
    parser.add_argument("--voice", default="ru-RU-DmitryNeural", help="Основной голос (Azure / Edge TTS)")
    parser.add_argument("--quote-voice", default="ru-RU-DmitryNeural", help="Голос для цитат (Azure / Edge TTS)")
    parser.add_argument("--concurrency", type=int, default=1, help="Число одновременных запросов к Edge TTS")
    parser.add_argument("--dry-run", action="store_true", help="Только проверить очистку текста без синтеза")
    args = parser.parse_args()

    if not args.article.exists():
        print(f"Файл не найден: {args.article}", file=sys.stderr)
        sys.exit(1)

    if args.dry_run:
        meta, segments = extract_segments(args.article)
        slug = meta.get("slug") or args.article.stem
        title = meta.get("title") or slug
        total_chars = sum(len(s.text) for s in segments)
        chapters_preview = [s.chapter_title for s in segments if s.chapter_title]
        print(f"Статья: {title}")
        print(f"Slug:   {slug}")
        print(f"Сегментов: {len(segments)}, символов для озвучки: {total_chars:,}")
        print(f"Глав: {len(chapters_preview)}")
        for ch in chapters_preview:
            print(f"  - {ch}")
        print("\n--- Пример первых 6 очищенных сегментов ---")
        for seg in segments[:6]:
            print(f"[{seg.kind}] {seg.text[:220]}{'...' if len(seg.text) > 220 else ''}")
        return

    if args.engine == "azure":
        build_audio_azure(
            md_path=args.article,
            out_dir=args.out_dir,
            voice=args.voice,
            quote_voice=args.quote_voice,
            key=args.azure_key,
            region=args.azure_region,
            delay_sec=args.azure_delay,
        )
        return

    if args.engine == "piper":
        build_audio_piper(
            md_path=args.article,
            out_dir=args.out_dir,
            model_name=args.piper_model,
            model_dir=args.piper_dir,
        )
        return

    asyncio.run(build_audio(
        md_path=args.article,
        out_dir=args.out_dir,
        voice=args.voice,
        quote_voice=args.quote_voice,
        concurrency=args.concurrency,
        dry_run=False,
    ))


if __name__ == "__main__":
    main()
