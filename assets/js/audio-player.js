/* ═════════ Гибридный подкаст-плеер: MP3-аудиоверсия + чистая TTS-озвучка браузера ═════════ */

var SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.85];

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return '0:00';
  var s = Math.floor(sec);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  var rs = r < 10 ? '0' + r : '' + r;
  if (h > 0) return h + ':' + (m < 10 ? '0' + m : m) + ':' + rs;
  return m + ':' + rs;
}

/* ───────── Очистка текста для браузерного TTS (зеркало scripts/generate-audio.py) ───────── */
var ABBREVS = [
  [/\bтрлн\s+долл\.(?:\s*США)?/gi, 'триллионов долларов'],
  [/\bмлрд\s+долл\.(?:\s*США)?/gi, 'миллиардов долларов'],
  [/\bмлн\s+долл\.(?:\s*США)?/gi, 'миллионов долларов'],
  [/\bтыс\.\s+долл\.(?:\s*США)?/gi, 'тысяч долларов'],
  [/\bдолл\.\s*США\b/gi, 'долларов США'],
  [/\bдолл\./gi, 'долларов'],
  [/\bруб\./gi, 'рублей'],
  [/\bтыс\./gi, 'тысяч'],
  [/\bмлн\b/gi, 'миллионов'],
  [/\bмлрд\b/gi, 'миллиардов'],
  [/\bтрлн\b/gi, 'триллионов'],
  [/\bт\.\s*д\./gi, 'так далее'],
  [/\bт\.\s*п\./gi, 'тому подобное'],
  [/\bт\.\s*е\./gi, 'то есть'],
  [/\bв\s+т\.\s*ч\./gi, 'в том числе'],
  [/\bи\s+др\./gi, 'и других'],
  [/\bсм\./gi, 'смотри'],
  [/\bср\./gi, 'сравни'],
  [/\bгг\./gi, 'годов'],
  [/\bвв\./gi, 'веков'],
  [/\bпо\s+ППС\b/g, 'по паритету покупательной способности'],
  [/\bПСС\b/g, 'Полное собрание сочинений']
];

function cleanSpeechText(raw) {
  var t = String(raw || '');
  // Таймкоды и сноски в квадратных скобках: [1], [00:05], [00:00:00 — 00:02:26], [Абзацы 1 — 3], [В. И. Ленин, ...]
  t = t.replace(/\[[^\]]*\]/g, '');
  // Голые URL
  t = t.replace(/https?:\/\/\S+/g, '');
  // Служебные стрелки и символы
  t = t.replace(/[➟→←↓↑•▪▫#]/g, ' ');
  // Расшифровка сокращений
  for (var i = 0; i < ABBREVS.length; i++) {
    t = t.replace(ABBREVS[i][0], ABBREVS[i][1]);
  }
  // Пустые скобки
  t = t.replace(/\(\s*[;,.:—–-]*\s*\)/g, '');
  t = t.replace(/\s+([.,;:!?])/g, '$1');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

function cleanHeadingForSpeech(raw) {
  var t = cleanSpeechText(raw);
  var m = t.match(/^Блок\s+(\d+)\s*[:.—–-]?\s*(.+)$/i);
  if (m) return { display: m[1] + '. ' + m[2].trim(), spoken: 'Глава ' + m[1] + '. ' + m[2].trim() + '.' };
  return { display: t, spoken: t };
}

function extractTtsSegments(prose, articleTitle) {
  var segments = [];
  var chapters = [];

  if (articleTitle) {
    chapters.push({ title: 'Введение', index: 0 });
    segments.push({ text: cleanSpeechText(articleTitle) + '.', el: null, kind: 'intro' });
  }

  var skipUntilNextHeading = false;
  var children = Array.prototype.slice.call(prose.children);

  for (var i = 0; i < children.length; i++) {
    var node = children[i];
    if (node.matches('[data-pagefind-weight="0.2"], .video-slot, .video-wrap, .doc-reader, pre, table, hr, script, style, .math-display')) {
      continue;
    }

    var tag = node.tagName;
    if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
      var hClone = node.cloneNode(true);
      hClone.querySelectorAll('.h-anchor').forEach(function (rm) { rm.remove(); });
      var rawH = hClone.textContent || '';
      if (/Библиографический\s+список|Список\s+литературы/i.test(rawH)) break;
      if (/Структурная\s+карта/i.test(rawH)) {
        skipUntilNextHeading = true;
        continue;
      }
      skipUntilNextHeading = false;
      var hInfo = cleanHeadingForSpeech(rawH);
      if (!hInfo.spoken) continue;
      if (tag === 'H2') {
        chapters.push({ title: hInfo.display, index: segments.length });
      }
      segments.push({ text: hInfo.spoken, el: node, kind: tag === 'H2' ? 'chapter' : 'subhead' });
      continue;
    }

    if (skipUntilNextHeading) continue;

    if (tag === 'P' || tag === 'BLOCKQUOTE' || tag === 'UL' || tag === 'OL') {
      var targets = (tag === 'UL' || tag === 'OL')
        ? Array.prototype.slice.call(node.querySelectorAll(':scope > li'))
        : [node];

      for (var j = 0; j < targets.length; j++) {
        var el = targets[j];
        var clone = el.cloneNode(true);
        clone.querySelectorAll('.fn-ref, .h-anchor, mjx-container, .MathJax, script, style, sup').forEach(function (rm) {
          rm.remove();
        });
        clone.querySelectorAll('a').forEach(function (a) {
          if (/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*$/.test(a.textContent || '')) a.remove();
        });
        var cleaned = cleanSpeechText(clone.textContent || '');
        if (cleaned.length > 1) {
          segments.push({ text: cleaned, el: el, kind: tag === 'BLOCKQUOTE' ? 'quote' : 'text' });
        }
      }
    }
  }

  return { segments: segments, chapters: chapters };
}

function pickRussianVoice() {
  if (!('speechSynthesis' in window)) return null;
  var voices = window.speechSynthesis.getVoices() || [];
  var ru = voices.filter(function (v) { return /^ru/i.test(v.lang); });
  if (!ru.length) return null;
  var preferred = [
    /Dmitry.*Online|Dmitry.*Natural/i,
    /Svetlana.*Online|Svetlana.*Natural/i,
    /Google\s+русский/i,
    /Yuri|Milena|Pavel|Irina/i
  ];
  for (var i = 0; i < preferred.length; i++) {
    var hit = ru.find(function (v) { return preferred[i].test(v.name); });
    if (hit) return hit;
  }
  return ru[0];
}

/* ───────── Инициализация гибридного плеера ───────── */
export function initAudioPlayer(prose, article) {
  var root = article.querySelector('[data-audio-player]');
  if (!root) return;

  var mini = document.querySelector('[data-ap-mini]');
  var playBtn = root.querySelector('[data-ap-play]');
  var miniPlayBtn = mini && mini.querySelector('[data-ap-mini-play]');
  var miniCloseBtn = mini && mini.querySelector('[data-ap-mini-close]');
  var miniTitle = mini && mini.querySelector('[data-ap-mini-title]');
  var miniFill = mini && mini.querySelector('[data-ap-mini-fill]');
  var miniTime = mini && mini.querySelector('[data-ap-mini-time]');

  var scrub = root.querySelector('[data-ap-scrub]');
  var timeEl = root.querySelector('[data-ap-time]');
  var chapterNowEl = root.querySelector('[data-ap-chapter-now]');
  var modeLabelEl = root.querySelector('[data-ap-mode-label]');
  var backBtn = root.querySelector('[data-ap-back]');
  var fwdBtn = root.querySelector('[data-ap-fwd]');
  var speedBtn = root.querySelector('[data-ap-speed]');
  var chaptersToggle = root.querySelector('[data-ap-chapters-toggle]');
  var chaptersCount = root.querySelector('[data-ap-chapters-count]');
  var voiceSelect = root.querySelector('[data-ap-voice]');
  var chaptersPanel = root.querySelector('[data-ap-chapters]');
  var chapterList = root.querySelector('[data-ap-chapter-list]');
  var statusEl = root.querySelector('[data-ap-status]');

  var slug = root.dataset.audioSlug || location.pathname;
  var title = root.dataset.audioTitle || document.title;
  var audioSrc = root.dataset.audioSrc || '';
  var metaSrc = root.dataset.audioMeta || '';
  var storagePosKey = 'kk_ap_pos_' + slug;
  var storageSpeedKey = 'kk_ap_speed';

  var speedIdx = 0;
  try {
    var savedSpeed = parseFloat(localStorage.getItem(storageSpeedKey));
    var foundIdx = SPEEDS.indexOf(savedSpeed);
    if (foundIdx >= 0) speedIdx = foundIdx;
  } catch (e) {}

  function currentSpeed() { return SPEEDS[speedIdx]; }
  function updateSpeedUI() {
    speedBtn.textContent = currentSpeed() + '×';
  }
  updateSpeedUI();

  function setPlayingUI(isPlaying) {
    root.classList.toggle('is-playing', isPlaying);
    playBtn.setAttribute('aria-label', isPlaying ? 'Пауза' : 'Слушать статью');
    if (mini) mini.classList.toggle('is-playing', isPlaying);
  }

  function setStatus(msg) {
    if (!statusEl) return;
    if (!msg) { statusEl.hidden = true; statusEl.textContent = ''; return; }
    statusEl.hidden = false;
    statusEl.textContent = msg;
  }

  function setScrubFill(pct) {
    var clamped = Math.max(0, Math.min(100, pct || 0));
    scrub.style.setProperty('--ap-pct', clamped.toFixed(2) + '%');
    if (miniFill) miniFill.style.width = clamped.toFixed(2) + '%';
  }

  // Мини-плеер при скролле вниз
  var playerInView = true;
  var miniDismissed = false;
  var hasStarted = false;
  function updateMiniVisibility() {
    if (!mini) return;
    var show = hasStarted && !playerInView && !miniDismissed;
    mini.hidden = !show;
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      playerInView = entries[0].isIntersecting;
      if (playerInView) miniDismissed = false;
      updateMiniVisibility();
    }, { threshold: 0.1 }).observe(root);
  }

  // Тоггл списка глав
  chaptersToggle.addEventListener('click', function () {
    var open = chaptersPanel.hidden;
    chaptersPanel.hidden = !open;
    chaptersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  /* ══════════════════════════════════════════════════
     РЕЖИМ 1: Готовый нейросетевой MP3-подкаст
     ══════════════════════════════════════════════════ */
  if (audioSrc) {
    var audio = new Audio();
    audio.preload = 'metadata';
    audio.src = audioSrc;
    audio.playbackRate = currentSpeed();

    var chapters = [];
    var activeChapterIdx = -1;
    var isScrubbing = false;
    var savedPos = 0;
    try {
      savedPos = parseFloat(localStorage.getItem(storagePosKey)) || 0;
    } catch (e) {}

    function renderChapters(list) {
      chapters = Array.isArray(list) ? list : [];
      if (!chapters.length) return;
      chaptersToggle.hidden = false;
      chaptersCount.textContent = '(' + chapters.length + ')';
      chapterList.innerHTML = '';
      chapters.forEach(function (ch, idx) {
        var li = document.createElement('li');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ap-chapter-btn';
        btn.dataset.idx = idx;
        var tSpan = document.createElement('span');
        tSpan.className = 'ap-ch-title';
        tSpan.textContent = ch.title;
        var timeSpan = document.createElement('span');
        timeSpan.className = 'ap-ch-time';
        timeSpan.textContent = fmtTime(ch.start);
        btn.appendChild(tSpan);
        btn.appendChild(timeSpan);
        btn.addEventListener('click', function () {
          audio.currentTime = ch.start || 0;
          hasStarted = true;
          audio.play().catch(function () {});
        });
        li.appendChild(btn);
        chapterList.appendChild(li);
      });
    }

    if (metaSrc) {
      fetch(metaSrc)
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return;
          if (data.duration && !isFinite(audio.duration)) {
            timeEl.textContent = fmtTime(savedPos) + ' / ' + fmtTime(data.duration);
          }
          if (data.chapters) renderChapters(data.chapters);
        })
        .catch(function () {});
    }

    function updateChapterHighlight(cur) {
      if (!chapters.length) return;
      var idx = 0;
      for (var i = 0; i < chapters.length; i++) {
        if (cur + 0.5 >= chapters[i].start) idx = i;
      }
      if (idx === activeChapterIdx) return;
      activeChapterIdx = idx;
      var ch = chapters[idx];
      if (ch) {
        chapterNowEl.textContent = ch.title;
        if (miniTitle) miniTitle.textContent = ch.title;
      }
      chapterList.querySelectorAll('.ap-chapter-btn').forEach(function (b, j) {
        b.classList.toggle('is-active', j === idx);
      });
    }

    function syncProgress() {
      var dur = audio.duration;
      var cur = audio.currentTime || 0;
      if (isFinite(dur) && dur > 0) {
        var pct = (cur / dur) * 100;
        if (!isScrubbing) scrub.value = pct;
        setScrubFill(pct);
        timeEl.textContent = fmtTime(cur) + ' / ' + fmtTime(dur);
        if (miniTime) miniTime.textContent = fmtTime(cur);
      } else {
        timeEl.textContent = fmtTime(cur);
        if (miniTime) miniTime.textContent = fmtTime(cur);
      }
      updateChapterHighlight(cur);
    }

    var saveThrottle = 0;
    audio.addEventListener('loadedmetadata', function () {
      if (savedPos > 5 && savedPos < audio.duration - 15) {
        audio.currentTime = savedPos;
      }
      syncProgress();
    });

    audio.addEventListener('timeupdate', function () {
      syncProgress();
      var now = Date.now();
      if (now - saveThrottle > 3000) {
        saveThrottle = now;
        try { localStorage.setItem(storagePosKey, String(Math.floor(audio.currentTime))); } catch (e) {}
      }
    });

    audio.addEventListener('play', function () {
      hasStarted = true;
      setPlayingUI(true);
      setStatus('');
      updateMiniVisibility();
      setupMediaSession();
    });
    audio.addEventListener('pause', function () {
      setPlayingUI(false);
      try { localStorage.setItem(storagePosKey, String(Math.floor(audio.currentTime))); } catch (e) {}
    });
    audio.addEventListener('ended', function () {
      setPlayingUI(false);
      try { localStorage.removeItem(storagePosKey); } catch (e) {}
    });
    audio.addEventListener('error', function () {
      setPlayingUI(false);
      // Автоматический откат на браузерный TTS, если MP3 недоступен
      setStatus('MP3-файл недоступен — переключено на озвучку браузером.');
      initBrowserTts();
    });

    function togglePlay() {
      if (audio.paused) {
        audio.playbackRate = currentSpeed();
        audio.play().catch(function () {
          setStatus('Не удалось запустить аудио. Нажмите ещё раз.');
        });
      } else {
        audio.pause();
      }
    }

    playBtn.addEventListener('click', togglePlay);
    if (miniPlayBtn) miniPlayBtn.addEventListener('click', togglePlay);
    if (miniCloseBtn) {
      miniCloseBtn.addEventListener('click', function () {
        audio.pause();
        miniDismissed = true;
        updateMiniVisibility();
      });
    }

    backBtn.addEventListener('click', function () {
      audio.currentTime = Math.max(0, (audio.currentTime || 0) - 15);
      syncProgress();
    });
    fwdBtn.addEventListener('click', function () {
      var dur = isFinite(audio.duration) ? audio.duration : (audio.currentTime + 30);
      audio.currentTime = Math.min(dur, (audio.currentTime || 0) + 30);
      syncProgress();
    });

    speedBtn.addEventListener('click', function () {
      speedIdx = (speedIdx + 1) % SPEEDS.length;
      audio.playbackRate = currentSpeed();
      updateSpeedUI();
      try { localStorage.setItem(storageSpeedKey, String(currentSpeed())); } catch (e) {}
    });

    scrub.addEventListener('input', function () {
      isScrubbing = true;
      setScrubFill(parseFloat(scrub.value));
      if (isFinite(audio.duration) && audio.duration > 0) {
        var previewSec = (parseFloat(scrub.value) / 100) * audio.duration;
        timeEl.textContent = fmtTime(previewSec) + ' / ' + fmtTime(audio.duration);
      }
    });
    scrub.addEventListener('change', function () {
      isScrubbing = false;
      if (isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = (parseFloat(scrub.value) / 100) * audio.duration;
      }
    });

    function setupMediaSession() {
      if (!('mediaSession' in navigator)) return;
      try {
        var ogImg = document.querySelector('meta[property="og:image"]');
        var artwork = ogImg && ogImg.content ? [{ src: ogImg.content, sizes: '1200x630', type: 'image/png' }] : [];
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: title,
          artist: 'Красный Кабан',
          album: 'Аудиоверсии статей',
          artwork: artwork
        });
        navigator.mediaSession.setActionHandler('play', function () { audio.play(); });
        navigator.mediaSession.setActionHandler('pause', function () { audio.pause(); });
        navigator.mediaSession.setActionHandler('seekbackward', function () { audio.currentTime = Math.max(0, audio.currentTime - 15); });
        navigator.mediaSession.setActionHandler('seekforward', function () { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 30); });
      } catch (e) {}
    }

    return;
  }

  /* ══════════════════════════════════════════════════
     РЕЖИМ 2: Чистая браузерная озвучка (Web Speech API)
     ══════════════════════════════════════════════════ */
  initBrowserTts();

  function initBrowserTts() {
    root.dataset.mode = 'tts';
    if (modeLabelEl) modeLabelEl.textContent = 'Озвучка браузером';
    backBtn.textContent = '← Абз.';
    backBtn.title = 'Предыдущий абзац';
    fwdBtn.textContent = 'Абз. →';
    fwdBtn.title = 'Следующий абзац';

    if (!('speechSynthesis' in window)) {
      setStatus('Ваш браузер не поддерживает встроенный синтез речи.');
      playBtn.disabled = true;
      return;
    }

    var extracted = extractTtsSegments(prose, title);
    var segments = extracted.segments;
    var chapters = extracted.chapters;
    if (!segments.length) return;

    var curIdx = 0;
    try {
      var savedIdx = parseInt(localStorage.getItem(storagePosKey + '_tts'), 10);
      if (savedIdx > 0 && savedIdx < segments.length) curIdx = savedIdx;
    } catch (e) {}

    var speaking = false;
    var paused = false;
    var activeEl = null;
    var selectedVoiceName = '';
    var storageVoiceKey = 'kk_ap_voice';
    try { selectedVoiceName = localStorage.getItem(storageVoiceKey) || ''; } catch (e) {}

    function populateVoices() {
      if (!voiceSelect) return;
      var ru = (window.speechSynthesis.getVoices() || []).filter(function (v) { return /^ru/i.test(v.lang); });
      if (ru.length < 2) { voiceSelect.hidden = true; return; }
      var best = pickRussianVoice();
      var chosen = ru.find(function (v) { return v.name === selectedVoiceName; }) || best || ru[0];
      selectedVoiceName = chosen ? chosen.name : '';
      voiceSelect.innerHTML = '';
      ru.forEach(function (v) {
        var opt = document.createElement('option');
        opt.value = v.name;
        opt.textContent = v.name.replace(/^Microsoft\s+/i, '').replace(/\s*-\s*Russian\s*\(Russia\)/i, '');
        if (v.name === selectedVoiceName) opt.selected = true;
        voiceSelect.appendChild(opt);
      });
      voiceSelect.hidden = false;
    }

    populateVoices();
    if ('onvoiceschanged' in window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', populateVoices);
    }
    if (voiceSelect) {
      voiceSelect.addEventListener('change', function () {
        selectedVoiceName = voiceSelect.value;
        try { localStorage.setItem(storageVoiceKey, selectedVoiceName); } catch (e) {}
        if (speaking && !paused) speakFrom(curIdx);
      });
    }

    function getActiveVoice() {
      var ru = (window.speechSynthesis.getVoices() || []).filter(function (v) { return /^ru/i.test(v.lang); });
      if (selectedVoiceName) {
        var hit = ru.find(function (v) { return v.name === selectedVoiceName; });
        if (hit) return hit;
      }
      return pickRussianVoice();
    }

    if (chapters.length) {
      chaptersToggle.hidden = false;
      chaptersCount.textContent = '(' + chapters.length + ')';
      chapterList.innerHTML = '';
      chapters.forEach(function (ch, idx) {
        var li = document.createElement('li');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ap-chapter-btn';
        btn.textContent = ch.title;
        btn.addEventListener('click', function () {
          curIdx = ch.index;
          speakFrom(curIdx);
        });
        li.appendChild(btn);
        chapterList.appendChild(li);
      });
    }

    function clearHighlight() {
      if (activeEl) { activeEl.classList.remove('is-speaking'); activeEl = null; }
    }

    function syncTtsUI() {
      var pct = segments.length > 1 ? (curIdx / (segments.length - 1)) * 100 : 0;
      scrub.value = pct;
      setScrubFill(pct);
      timeEl.textContent = (curIdx + 1) + ' / ' + segments.length;
      if (miniTime) miniTime.textContent = Math.round(pct) + '%';

      var chIdx = 0;
      for (var i = 0; i < chapters.length; i++) {
        if (curIdx >= chapters[i].index) chIdx = i;
      }
      if (chapters[chIdx]) {
        chapterNowEl.textContent = chapters[chIdx].title;
        if (miniTitle) miniTitle.textContent = chapters[chIdx].title;
      }
      chapterList.querySelectorAll('.ap-chapter-btn').forEach(function (b, j) {
        b.classList.toggle('is-active', j === chIdx);
      });
    }

    function speakFrom(idx) {
      window.speechSynthesis.cancel();
      clearHighlight();
      if (idx < 0) idx = 0;
      if (idx >= segments.length) {
        speaking = false;
        paused = false;
        setPlayingUI(false);
        try { localStorage.removeItem(storagePosKey + '_tts'); } catch (e) {}
        return;
      }
      curIdx = idx;
      hasStarted = true;
      speaking = true;
      paused = false;
      setPlayingUI(true);
      updateMiniVisibility();
      syncTtsUI();
      try { localStorage.setItem(storagePosKey + '_tts', String(curIdx)); } catch (e) {}

      var seg = segments[curIdx];
      if (seg.el) {
        activeEl = seg.el;
        activeEl.classList.add('is-speaking');
      }

      var utt = new SpeechSynthesisUtterance(seg.text);
      utt.lang = 'ru-RU';
      utt.rate = currentSpeed();
      var voice = getActiveVoice();
      if (voice) utt.voice = voice;

      utt.onend = function () {
        if (speaking && !paused) speakFrom(curIdx + 1);
      };
      utt.onerror = function (ev) {
        if (ev.error === 'interrupted' || ev.error === 'canceled') return;
        speaking = false;
        setPlayingUI(false);
      };
      window.speechSynthesis.speak(utt);
    }

    function toggleTts() {
      if (!speaking) {
        speakFrom(curIdx);
      } else if (paused) {
        paused = false;
        setPlayingUI(true);
        window.speechSynthesis.resume();
      } else {
        paused = true;
        setPlayingUI(false);
        window.speechSynthesis.pause();
      }
    }

    playBtn.addEventListener('click', toggleTts);
    if (miniPlayBtn) miniPlayBtn.addEventListener('click', toggleTts);
    if (miniCloseBtn) {
      miniCloseBtn.addEventListener('click', function () {
        speaking = false;
        paused = false;
        window.speechSynthesis.cancel();
        clearHighlight();
        setPlayingUI(false);
        miniDismissed = true;
        updateMiniVisibility();
      });
    }

    backBtn.addEventListener('click', function () { speakFrom(Math.max(0, curIdx - 1)); });
    fwdBtn.addEventListener('click', function () { speakFrom(Math.min(segments.length - 1, curIdx + 1)); });
    speedBtn.addEventListener('click', function () {
      speedIdx = (speedIdx + 1) % SPEEDS.length;
      updateSpeedUI();
      try { localStorage.setItem(storageSpeedKey, String(currentSpeed())); } catch (e) {}
      if (speaking && !paused) speakFrom(curIdx);
    });
    scrub.addEventListener('change', function () {
      var target = Math.round((parseFloat(scrub.value) / 100) * (segments.length - 1));
      speakFrom(target);
    });

    window.addEventListener('beforeunload', function () {
      if (speaking) window.speechSynthesis.cancel();
    });

    syncTtsUI();
  }
}
