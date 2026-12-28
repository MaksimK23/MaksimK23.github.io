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

/* ───────── Очистка текста для браузерного TTS ───────── */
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

function stripTimecodePhrases(t) {
  var TS = '\u27eaTS\u27eb';
  var tsItem = '\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*[—–-]\\s*\\d{1,2}:\\d{2}(?::\\d{2})?)?';
  // Помечаем таймкоды в скобках [00:00:00 — 00:01:29; ...] и без скобок (от кнопок .ts-link)
  t = t.replace(new RegExp('\\[' + tsItem + '(?:\\s*[;,]\\s*' + tsItem + ')*\\]', 'g'), TS);
  t = t.replace(new RegExp('(?:^|(?<=\\s|[(\u00ab]))' + tsItem + '(?=\\s|[)\u00bb.,;:!?]|$)', 'g'), TS);

  // 1. Диапазоны «(в интервале / на отрезке) с [TS] по/до [TS]» и «от [TS] до [TS]»
  t = t.replace(/(?:^|(?<=[\s(\u00ab]))(?:(?:в\s+интервале|в\s+отрезке|на\s+отрезке)\s+)?(?:с|со|от)\s+\u27eaTS\u27eb\s+(?:по|до|и\s+до)\s+\u27eaTS\u27eb/gi, '');
  // 2. Вводные конструкции «на отметке / на кадрах / в интервале / в момент / на таймкоде [TS] (и [TS])»
  t = t.replace(/(?:^|(?<=[\s(\u00ab]))(?:(?:уже|ровно|примерно|приблизительно|вплоть|начиная|прямо|именно|сразу)\s+)?(?:на|в|во|к|по|с|со|от|до)\s+(?:(?:временн[а-яё]+\s+)?отметк[а-яё]+|таймкод[а-яё]*|кадр[а-яё]*|момент[а-яё]*|интервал[а-яё]*|отрезк[а-яё]*|фрагмент[а-яё]*|секунд[а-яё]+|минут[а-яё]+)\s+\u27eaTS\u27eb(?:\s*(?:,|;|и|—|–|-)\s*(?:на\s+|в\s+|к\s+|по\s+|до\s+)?\u27eaTS\u27eb)*/gi, '');
  // 3. Одиночные предлоги перед таймкодом («на [TS]», «уже с [TS]», «до [TS]», «к [TS]»)
  t = t.replace(/(?:^|(?<=[\s(\u00ab]))(?:(?:уже|ровно|примерно|приблизительно|вплоть|начиная|прямо|именно)\s+)?(?:на|в|к|с|со|по|от|до)\s+\u27eaTS\u27eb(?:\s*(?:,|;|и|—|–|-)\s*(?:на\s+|в\s+|к\s+|по\s+|до\s+)?\u27eaTS\u27eb)*/gi, '');
  // 4. Оставшиеся маркеры таймкодов
  t = t.replace(/\u27eaTS\u27eb/g, '');
  return t;
}

function cleanSpeechText(raw) {
  var t = String(raw || '');
  // Умная очистка таймкодов вместе с «осиротевшими» предлогами и вводными словами
  t = stripTimecodePhrases(t);
  // Остальные сноски и служебные ссылки в квадратных скобках ([1], [Стр. 5] и т. п.)
  t = t.replace(/\[[^\]]*\]/g, '');
  // Голые URL
  t = t.replace(/https?:\/\/\S+/g, '');
  // Служебные стрелки и символы
  t = t.replace(/[➟→←↓↑•▪▫▶#]/g, ' ');
  for (var i = 0; i < ABBREVS.length; i++) {
    t = t.replace(ABBREVS[i][0], ABBREVS[i][1]);
  }
  // Убираем пустые скобки и висячие знаки в начале скобок после вырезания таймкодов: «(; примечательно)» -> «(примечательно)»
  t = t.replace(/\(\s*[;,.:—–-]+\s*/g, '(');
  t = t.replace(/\s*[;,.:—–-]+\s*\)/g, ')');
  t = t.replace(/\s+\)/g, ')');
  t = t.replace(/\(\s+/g, '(');
  t = t.replace(/\(\s*\)/g, '');
  // Подчищаем лишние запятые/пробелы и дублирующую точку после кавычек (например «...лет.». -> «...лет.»)
  t = t.replace(/\s+([.,;:!?])/g, '$1');
  t = t.replace(/([.!?…][»"”)]+)\s*\./g, '$1');
  t = t.replace(/([,;:])\s*\1+/g, '$1');
  t = t.replace(/(^|[.!?]\s+)[,;:\s—–-]+/g, '$1');
  t = t.replace(/\s+/g, ' ').trim();
  // Если начало предложения оказалось со строчной после удаления «На [00:00:25] камера...» -> «Камера...»
  t = t.replace(/(^|[.!?]\s+)([а-яё])/g, function (_, p1, ch) { return p1 + ch.toUpperCase(); });
  return t;
}

function parseHeadingNode(node) {
  // Специальная разметка render-heading.html: .block-num + .block-time + .block-title
  var numEl = node.querySelector('.block-num');
  var titleEl = node.querySelector('.block-title');
  if (numEl && titleEl) {
    var numRaw = (numEl.textContent || '').trim();
    var unitMatch = numRaw.match(/^(Глава|Блок)\b/i);
    var unitLabel = unitMatch ? (unitMatch[1].charAt(0).toUpperCase() + unitMatch[1].slice(1).toLowerCase()) : 'Глава';
    var numMatch = numRaw.match(/\d+/);
    var num = numMatch ? numMatch[0] : '';
    var titleText = cleanSpeechText(titleEl.textContent || '');
    if (num && titleText) {
      return {
        display: num + '. ' + titleText,
        spoken: unitLabel + ' ' + num + '. ' + titleText + (/[.!?]$/.test(titleText) ? '' : '.')
      };
    }
  }

  var clone = node.cloneNode(true);
  clone.querySelectorAll('.h-anchor, .block-time, .quote-time').forEach(function (rm) { rm.remove(); });
  var t = cleanSpeechText(clone.textContent || '');
  var m = t.match(/^(Глава|Блок)\s+(\d+)\s*[:.—–-]?\s*(.+)$/i);
  if (m) {
    var unit = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
    var rest = m[3].trim();
    return {
      display: m[2] + '. ' + rest,
      spoken: unit + ' ' + m[2] + '. ' + rest + (/[.!?]$/.test(rest) ? '' : '.')
    };
  }
  return {
    display: t,
    spoken: t ? (t + (/[.!?]$/.test(t) ? '' : '.')) : ''
  };
}

/* ───────── Конвертер простых LaTeX-формул в русскую речь ───────── */
var TEX_LETTERS_RU = {
  a: 'а', b: 'бэ', c: 'цэ', d: 'дэ', e: 'е', f: 'эф', g: 'жэ', h: 'аш',
  i: 'и', j: 'йот', k: 'ка', l: 'эль', m: 'эм', n: 'эн', o: 'о', p: 'пэ',
  q: 'ку', r: 'эр', s: 'эс', t: 'тэ', u: 'у', v: 'вэ', w: 'дубль-вэ',
  x: 'икс', y: 'игрек', z: 'зэт',
  A: 'а', B: 'бэ', C: 'цэ', D: 'дэ', E: 'е', F: 'эф', G: 'жэ', H: 'аш',
  I: 'и', J: 'йот', K: 'ка', L: 'эль', M: 'эм', N: 'эн', O: 'о', P: 'пэ',
  Q: 'ку', R: 'эр', S: 'эс', T: 'тэ', U: 'у', V: 'вэ', W: 'дубль-вэ',
  X: 'икс', Y: 'игрек', Z: 'зэт'
};

var TEX_GREEK_RU = {
  alpha: 'альфа', beta: 'бета', gamma: 'гамма', Gamma: 'гамма',
  delta: 'дельта', Delta: 'дельта', epsilon: 'эпсилон', varepsilon: 'эпсилон',
  zeta: 'дзета', eta: 'эта', theta: 'тета', Theta: 'тета',
  lambda: 'лямбда', Lambda: 'лямбда', mu: 'мю', nu: 'ню', xi: 'кси',
  pi: 'пи', Pi: 'пи', rho: 'ро', sigma: 'сигма', Sigma: 'сигма',
  tau: 'тау', varphi: 'фи', phi: 'фи', Phi: 'фи',
  chi: 'хи', psi: 'пси', Psi: 'пси', omega: 'омега', Omega: 'омега',
  hbar: 'постоянная Планка с чертой', infty: 'бесконечность'
};

var TEX_OPS_RU = [
  [/\\operatorname\{([^}]+)\}/g, ' $1 '],
  [/\\(?:text|mathrm|mathbf|mathit|mathsf|mathbb)\{([^}]+)\}/g, ' $1 '],
  [/\\mathcal\{P\}/g, ' множество подмножеств '],
  [/\\mathcal\{([^}]+)\}/g, ' $1 '],
  [/\\(?:left|right|big|Big|bigg|Bigg)\b/g, ' '],
  [/\\(?:quad|qquad|,|;|!|:|\s)+(?=[\\a-zA-Z0-9(])/g, ' '],
  [/\\\{/g, ' множество '],
  [/\\\}/g, ' '],
  [/\\langle/g, ' пара '],
  [/\\rangle/g, ' '],
  [/\\(?:emptyset|varnothing)\b/g, ' пустое множество '],
  [/\\exists!/g, ' существует единственный '],
  [/\\exists\b/g, ' существует '],
  [/\\forall\b/g, ' для любого '],
  [/\\notin\b/g, ' не принадлежит '],
  [/\\in\b/g, ' принадлежит '],
  [/\\subseteq\b/g, ' является подмножеством '],
  [/\\subset\b/g, ' строгое подмножество '],
  [/\\supset\b/g, ' включает '],
  [/\\cup\b/g, ' объединение с '],
  [/\\cap\b/g, ' пересечение с '],
  [/\\leftrightarrow\b/g, ' тогда и только тогда когда '],
  [/\\Leftrightarrow\b/g, ' равносильно '],
  [/\\(?:rightarrow|to)\b/g, ' следует '],
  [/\\Rightarrow\b/g, ' влечёт '],
  [/\\nvdash\b/g, ' не выводит '],
  [/\\vdash\b/g, ' выводит '],
  [/\\land\b/g, ' и '],
  [/\\lor\b/g, ' или '],
  [/\\neg\b/g, ' не '],
  [/\\(?:neq|ne)\b/g, ' не равно '],
  [/\\(?:leq|le)\b/g, ' меньше или равно '],
  [/\\(?:geq|ge)\b/g, ' больше или равно '],
  [/\\approx\b/g, ' примерно равно '],
  [/\\equiv\b/g, ' тождественно '],
  [/\\pm\b/g, ' плюс-минус '],
  [/\\mp\b/g, ' минус-плюс '],
  [/\\(?:cdot|times)\b/g, ' умножить на '],
  [/\\div\b/g, ' делить на '],
  [/\\partial\b/g, ' частная производная '],
  [/\\oint\b/g, ' контурный интеграл '],
  [/\\int\b/g, ' интеграл '],
  [/\\sum\b/g, ' сумма '],
  [/\\prod\b/g, ' произведение '],
  [/\\(?:dots|ldots|cdots)\b/g, ' и так далее '],
  [/\\mid\b/g, ' при условии '],
  [/\\cos\b/g, ' косинус '],
  [/\\sin\b/g, ' синус '],
  [/\\(?:tan|tg)\b/g, ' тангенс '],
  [/\\ln\b/g, ' натуральный логарифм '],
  [/\\log\b/g, ' логарифм '],
  [/\\exp\b/g, ' экспонента от '],
  [/\\Re\b/g, ' действительная часть '],
  [/\\Im\b/g, ' мнимая часть ']
];

function extractBracedArg(s, pos) {
  while (pos < s.length && /\s/.test(s[pos])) pos++;
  if (pos >= s.length) return { val: '', end: pos };
  if (s[pos] === '{') {
    var depth = 1;
    var i = pos + 1;
    while (i < s.length && depth > 0) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}') depth--;
      i++;
    }
    return { val: s.slice(pos + 1, i - 1), end: i };
  }
  if (s[pos] === '\\') {
    var m = s.slice(pos).match(/^\\[a-zA-Z]+/);
    if (m) return { val: m[0], end: pos + m[0].length };
  }
  return { val: s[pos], end: pos + 1 };
}

function replaceTexCmdsWithArgs(s) {
  var out = '';
  var i = 0;
  while (i < s.length) {
    if (s.startsWith('\\frac', i) || s.startsWith('\\dfrac', i) || s.startsWith('\\tfrac', i)) {
      var cmdLen = s[i + 1] === 'f' ? 5 : 6;
      var a = extractBracedArg(s, i + cmdLen);
      var b = extractBracedArg(s, a.end);
      out += ' ' + replaceTexCmdsWithArgs(a.val) + ' делённое на ' + replaceTexCmdsWithArgs(b.val) + ' ';
      i = b.end;
      continue;
    }
    if (s.startsWith('\\sqrt', i)) {
      var j = i + 5;
      var deg = '';
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '[') {
        var rb = s.indexOf(']', j + 1);
        if (rb > j) { deg = s.slice(j + 1, rb).trim(); j = rb + 1; }
      }
      var rad = extractBracedArg(s, j);
      var radRu = replaceTexCmdsWithArgs(rad.val);
      if (deg === '3') out += ' кубический корень из ' + radRu + ' ';
      else if (deg) out += ' корень степени ' + replaceTexCmdsWithArgs(deg) + ' из ' + radRu + ' ';
      else out += ' корень из ' + radRu + ' ';
      i = rad.end;
      continue;
    }
    if (s.startsWith('\\bar', i) || s.startsWith('\\overline', i)) {
      var bl = s.startsWith('\\overline', i) ? 9 : 4;
      var ba = extractBracedArg(s, i + bl);
      out += ' сопряжённое ' + replaceTexCmdsWithArgs(ba.val) + ' ';
      i = ba.end;
      continue;
    }
    if (s.startsWith('\\hat', i)) {
      var ha = extractBracedArg(s, i + 4);
      out += ' оператор ' + replaceTexCmdsWithArgs(ha.val) + ' ';
      i = ha.end;
      continue;
    }
    if (s[i] === '^') {
      var ea = extractBracedArg(s, i + 1);
      var ev = ea.val.trim();
      if (ev === '2') out += ' в квадрате ';
      else if (ev === '3') out += ' в кубе ';
      else if (ev === '-1') out += ' в минус первой степени ';
      else out += ' в степени ' + replaceTexCmdsWithArgs(ev) + ' ';
      i = ea.end;
      continue;
    }
    if (s[i] === '_') {
      var sa = extractBracedArg(s, i + 1);
      out += ' ' + replaceTexCmdsWithArgs(sa.val) + ' ';
      i = sa.end;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

function texToRu(rawTex) {
  var t = String(rawTex || '').trim();
  if (!t) return '';
  t = t.replace(/\{,\}/g, ',').replace(/\\%/g, ' процентов ').replace(/\\,/g, ' ');
  t = replaceTexCmdsWithArgs(t);
  for (var i = 0; i < TEX_OPS_RU.length; i++) {
    t = t.replace(TEX_OPS_RU[i][0], TEX_OPS_RU[i][1]);
  }
  t = t.replace(/\\([a-zA-Z]+)/g, function (_, name) {
    return TEX_GREEK_RU[name] ? (' ' + TEX_GREEK_RU[name] + ' ') : ' ';
  });
  // Базовые символы вне команд (не трогаем дефис внутри русских слов вроде «множество-степень» и «плюс-минус»)
  t = t.replace(/[|]/g, ' ');
  t = t.replace(/%/g, ' процентов ');
  t = t.replace(/=/g, ' равно ');
  t = t.replace(/</g, ' меньше ');
  t = t.replace(/>/g, ' больше ');
  t = t.replace(/\+/g, ' плюс ');
  t = t.replace(/([а-яёА-ЯЁ])\s*[-−–]\s*([а-яёА-ЯЁ])/g, '$1-$2');
  t = t.replace(/(?<![а-яёА-ЯЁ])[-−–]|[-−–](?![а-яёА-ЯЁ])/g, ' минус ');
  t = t.replace(/:/g, ' к ');
  t = t.replace(/'/g, ' штрих ');
  t = t.replace(/[*]/g, ' умножить на ');
  t = t.replace(/\//g, ' делить на ');
  t = t.replace(/[{}]/g, ' ');
  // Отделяем цифры от букв: 15x -> 15 x, 2a -> 2 a
  t = t.replace(/(\d)([A-Za-z])/g, '$1 $2');
  // Одиночные латинские буквы -> русское название (многобуквенные аббревиатуры вроде USD/ZF/BTC оставляем)
  t = t.replace(/(?<![A-Za-zА-Яа-яЁё])([A-Za-z])(?![A-Za-zА-Яа-яЁё])/g, function (_, ch) {
    return TEX_LETTERS_RU[ch] || ch;
  });
  // Убираем случайные «минус» при переносе внутри слов, чистим пробелы
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

function shouldSkipInlineMath(el, tex) {
  var trimmed = (tex || '').trim();
  if (!trimmed) return true;
  // Одиночная буква в скобках вроде «($v$)», «($m$)», «($c$)», «($K$)» — характерно для политэкономии
  if (/^[A-Za-z]'?$/.test(trimmed)) {
    var prev = el.previousSibling && el.previousSibling.textContent || '';
    var next = el.nextSibling && el.nextSibling.textContent || '';
    if (/\(\s*$/.test(prev) && /^\s*\)/.test(next)) return true;
    // Одиночные c/v/m/K сразу после русского названия термина (например «переменный капитал $v$»)
    if (/^[Kcvm]$/.test(trimmed) && /(?:капитал|стоимост|прибыл|затрат)[а-яё]*\s+$/i.test(prev)) return true;
  }
  return false;
}

function replaceInlineMathForSpeech(clone) {
  clone.querySelectorAll('.math-inline, .math').forEach(function (el) {
    var sp = el.getAttribute('data-speech');
    if (sp) {
      el.replaceWith(document.createTextNode(' ' + sp + ' '));
      return;
    }
    var tex = el.getAttribute('data-tex') || '';
    if (tex && !shouldSkipInlineMath(el, tex)) {
      var spoken = texToRu(tex);
      if (spoken) {
        el.replaceWith(document.createTextNode(' ' + spoken + ' '));
        return;
      }
    }
    el.remove();
  });
  clone.querySelectorAll('.fn-ref, .h-anchor, .quote-time, mjx-container, .MathJax, .katex, .katex-mathml, .katex-html, script, style, sup').forEach(function (rm) {
    rm.remove();
  });
}

function extractTtsSegments(prose, articleTitle) {
  var segments = [];
  var chapters = [];

  if (articleTitle) {
    chapters.push({ title: 'Введение', level: 2, index: 0, el: prose.firstElementChild || prose });
    segments.push({ text: cleanSpeechText(articleTitle) + '.', el: prose.firstElementChild || prose, kind: 'intro' });
  }

  var skipUntilNextHeading = false;
  var currentSubhead = '';
  var children = Array.prototype.slice.call(prose.children);

  for (var i = 0; i < children.length; i++) {
    var node = children[i];
    if (node.matches('[data-pagefind-weight="0.2"], .video-slot, .video-wrap, .doc-reader, pre, table, hr, script, style, .math-display')) {
      continue;
    }

    var tag = node.tagName;
    if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
      var rawH = node.textContent || '';
      if (/Библиографический\s+список|Список\s+литературы/i.test(rawH)) break;
      if (/Структурная\s+карта/i.test(rawH)) {
        skipUntilNextHeading = true;
        continue;
      }
      skipUntilNextHeading = false;
      var hInfo = parseHeadingNode(node);
      if (!hInfo.spoken) continue;
      currentSubhead = hInfo.display;
      if (tag === 'H2' || tag === 'H3') {
        chapters.push({
          title: hInfo.display,
          level: tag === 'H2' ? 2 : 3,
          index: segments.length,
          el: node
        });
      }
      segments.push({ text: hInfo.spoken, el: node, kind: tag === 'H2' ? 'chapter' : 'subhead' });
      continue;
    }

    if (skipUntilNextHeading) continue;

    if (tag === 'FIGURE' && node.classList.contains('math-block')) {
      var fSpeech = cleanSpeechText(node.getAttribute('data-speech') || '');
      if (!fSpeech) {
        var fTex = node.getAttribute('data-tex') || '';
        if (fTex) fSpeech = cleanSpeechText(texToRu(fTex));
      }
      segments.push({
        text: fSpeech || 'Формула приведена в тексте статьи.',
        el: node,
        kind: 'formula'
      });
      continue;
    }

    if (tag === 'BLOCKQUOTE') {
      var qLabel = '';
      var headSpan = node.querySelector('.quote-head > span');
      if (headSpan) {
        qLabel = cleanSpeechText(headSpan.textContent || '');
      } else if (/Обращение\s+в\s+редакцию/i.test(currentSubhead)) {
        qLabel = 'Обращение читателя';
      } else {
        qLabel = 'Цитата из литературы';
      }
      var qClone = node.cloneNode(true);
      qClone.querySelectorAll('.quote-head, .quote-more').forEach(function (rm) { rm.remove(); });
      replaceInlineMathForSpeech(qClone);
      qClone.querySelectorAll('a').forEach(function (a) {
        if (/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[—–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]?\s*$/.test(a.textContent || '')) a.remove();
      });
      var qBody = cleanSpeechText(qClone.textContent || '');
      if (qBody.length > 1) {
        segments.push({ text: qBody, prefix: qLabel ? (qLabel + '.') : '', suffix: 'Конец цитаты.', el: node, kind: 'quote' });
      }
      continue;
    }

    if (tag === 'P' || tag === 'ASIDE' || tag === 'UL' || tag === 'OL') {
      var targets = (tag === 'UL' || tag === 'OL')
        ? Array.prototype.slice.call(node.querySelectorAll(':scope > li'))
        : [node];

      for (var j = 0; j < targets.length; j++) {
        var el = targets[j];
        var clone = el.cloneNode(true);
        replaceInlineMathForSpeech(clone);
        clone.querySelectorAll('a').forEach(function (a) {
          if (/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*$/.test(a.textContent || '')) a.remove();
        });
        var cleaned = cleanSpeechText(clone.textContent || '');
        if (cleaned.length > 1) {
          segments.push({ text: cleaned, el: el, kind: 'text' });
        }
      }
    }
  }

  return { segments: segments, chapters: chapters };
}

function collectArticleHeadings(prose) {
  var out = [];
  var nodes = prose.querySelectorAll('h2, h3');
  for (var i = 0; i < nodes.length; i++) {
    var h = nodes[i];
    if (h.closest('[data-pagefind-weight="0.2"]')) continue;
    var raw = h.textContent || '';
    if (/Библиографический\s+список|Список\s+литературы|Структурная\s+карта/i.test(raw)) continue;
    out.push({ el: h, level: h.tagName === 'H2' ? 2 : 3, info: parseHeadingNode(h) });
  }
  return out;
}

function pickRussianVoice() {
  if (!('speechSynthesis' in window)) return null;
  var voices = window.speechSynthesis.getVoices() || [];
  var ru = voices.filter(function (v) { return /^ru/i.test(v.lang); });
  if (!ru.length) return null;
  var preferred = [
    /Dmitry.*Online|Дмитрий.*Online|Dmitry.*Natural|Дмитрий.*Natural/i,
    /Svetlana.*Online|Светлана.*Online|Svetlana.*Natural|Светлана.*Natural/i,
    /Siri|Premium|Enhanced|Улучшенн/i,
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
  var scrub = root.querySelector('[data-ap-scrub]');
  var timeEl = root.querySelector('[data-ap-time]');
  var chapterNowEl = root.querySelector('[data-ap-chapter-now]');
  var modeLabelEl = root.querySelector('[data-ap-mode-label]');
  var backBtn = root.querySelector('[data-ap-back]');
  var fwdBtn = root.querySelector('[data-ap-fwd]');
  var speedBtn = root.querySelector('[data-ap-speed]');
  var voiceSelect = root.querySelector('[data-ap-voice]');
  var chaptersToggle = root.querySelector('[data-ap-chapters-toggle]');
  var chaptersCount = root.querySelector('[data-ap-chapters-count]');
  var chaptersPanel = root.querySelector('[data-ap-chapters]');
  var chapterList = root.querySelector('[data-ap-chapter-list]');
  var hintEl = root.querySelector('[data-ap-hint]');
  var hintCloseBtn = root.querySelector('[data-ap-hint-close]');
  var statusEl = root.querySelector('[data-ap-status]');

  // Элементы плавающего мини-плеера
  var miniPlayBtn = mini && mini.querySelector('[data-ap-mini-play]');
  var miniCloseBtn = mini && mini.querySelector('[data-ap-mini-close]');
  var miniTitle = mini && mini.querySelector('[data-ap-mini-title]');
  var miniScrub = mini && mini.querySelector('[data-ap-mini-scrub]');
  var miniTime = mini && mini.querySelector('[data-ap-mini-time]');
  var miniBackBtn = mini && mini.querySelector('[data-ap-mini-back]');
  var miniFwdBtn = mini && mini.querySelector('[data-ap-mini-fwd]');
  var miniSpeedBtn = mini && mini.querySelector('[data-ap-mini-speed]');
  var miniVoiceSelect = mini && mini.querySelector('[data-ap-mini-voice]');
  var miniLocateBtn = mini && mini.querySelector('[data-ap-mini-locate]');
  var miniChaptersToggle = mini && mini.querySelector('[data-ap-mini-chapters-toggle]');
  var miniChaptersPanel = mini && mini.querySelector('[data-ap-mini-chapters]');
  var miniChaptersClose = mini && mini.querySelector('[data-ap-mini-chapters-close]');
  var miniChapterList = mini && mini.querySelector('[data-ap-mini-chapter-list]');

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
    var lbl = currentSpeed() + '×';
    speedBtn.textContent = lbl;
    if (miniSpeedBtn) miniSpeedBtn.textContent = lbl;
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

  function setScrubValue(pct, skipMain, skipMini) {
    var clamped = Math.max(0, Math.min(100, pct || 0));
    var pctStr = clamped.toFixed(2) + '%';
    if (!skipMain) {
      scrub.value = clamped;
      scrub.style.setProperty('--ap-pct', pctStr);
    }
    if (miniScrub && !skipMini) {
      miniScrub.value = clamped;
      miniScrub.style.setProperty('--ap-pct', pctStr);
    }
  }

  /* ───────── Автопрокрутка к тексту и кнопка «К тексту» ───────── */
  var autoFollow = true;
  var activeTextEl = null;
  var ignoreScrollUntil = 0;
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function scrollToTarget(el, force) {
    if (!el) return;
    if (!force && !autoFollow) return;
    ignoreScrollUntil = Date.now() + 850;
    try {
      el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    } catch (e) {
      el.scrollIntoView();
    }
    updateLocateButton();
  }

  function isElementVisibleComfortably(el) {
    if (!el) return true;
    var r = el.getBoundingClientRect();
    var vh = window.innerHeight || 800;
    return r.bottom > 80 && r.top < vh - 120;
  }

  function updateLocateButton() {
    if (!miniLocateBtn) return;
    if (!activeTextEl || isElementVisibleComfortably(activeTextEl)) {
      miniLocateBtn.hidden = true;
      return;
    }
    var r = activeTextEl.getBoundingClientRect();
    miniLocateBtn.textContent = r.top < 80 ? '↑ К тексту' : '↓ К тексту';
    miniLocateBtn.hidden = false;
  }

  function onUserManualScroll() {
    if (Date.now() < ignoreScrollUntil) return;
    if (!activeTextEl) return;
    if (!isElementVisibleComfortably(activeTextEl)) {
      autoFollow = false;
    }
    updateLocateButton();
  }

  window.addEventListener('wheel', function () {
    if (activeTextEl && Date.now() >= ignoreScrollUntil) {
      setTimeout(onUserManualScroll, 120);
    }
  }, { passive: true });
  window.addEventListener('touchmove', function () {
    if (activeTextEl && Date.now() >= ignoreScrollUntil) {
      setTimeout(onUserManualScroll, 120);
    }
  }, { passive: true });
  window.addEventListener('scroll', function () {
    updateLocateButton();
  }, { passive: true });

  if (miniLocateBtn) {
    miniLocateBtn.addEventListener('click', function () {
      autoFollow = true;
      scrollToTarget(activeTextEl, true);
    });
  }

  /* ───────── Видимость мини-плеера и списков разделов ───────── */
  var playerInView = true;
  var miniDismissed = false;
  var hasStarted = false;
  function updateMiniVisibility() {
    if (!mini) return;
    var show = hasStarted && !playerInView && !miniDismissed;
    mini.hidden = !show;
    if (!show && miniChaptersPanel) {
      miniChaptersPanel.hidden = true;
      if (miniChaptersToggle) miniChaptersToggle.setAttribute('aria-expanded', 'false');
    }
    if (show) updateLocateButton();
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      playerInView = entries[0].isIntersecting;
      if (playerInView) miniDismissed = false;
      updateMiniVisibility();
    }, { threshold: 0.1 }).observe(root);
  }

  chaptersToggle.addEventListener('click', function () {
    var open = chaptersPanel.hidden;
    chaptersPanel.hidden = !open;
    chaptersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  if (miniChaptersToggle && miniChaptersPanel) {
    miniChaptersToggle.addEventListener('click', function () {
      var open = miniChaptersPanel.hidden;
      miniChaptersPanel.hidden = !open;
      miniChaptersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        var activeBtn = miniChapterList.querySelector('.ap-chapter-btn.is-active');
        if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });
      }
    });
  }
  if (miniChaptersClose && miniChaptersPanel) {
    miniChaptersClose.addEventListener('click', function () {
      miniChaptersPanel.hidden = true;
      if (miniChaptersToggle) miniChaptersToggle.setAttribute('aria-expanded', 'false');
    });
  }

  function renderChaptersInto(listEl, list, onSelect, showTime) {
    if (!listEl) return;
    listEl.innerHTML = '';
    list.forEach(function (ch, idx) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ap-chapter-btn' + (ch.level === 3 ? ' is-sub' : ' is-main');
      btn.dataset.idx = idx;
      var tSpan = document.createElement('span');
      tSpan.className = 'ap-ch-title';
      tSpan.textContent = ch.title;
      btn.appendChild(tSpan);
      if (showTime && ch.start != null) {
        var timeSpan = document.createElement('span');
        timeSpan.className = 'ap-ch-time';
        timeSpan.textContent = fmtTime(ch.start);
        btn.appendChild(timeSpan);
      }
      btn.addEventListener('click', function () { onSelect(ch, idx); });
      li.appendChild(btn);
      listEl.appendChild(li);
    });
  }

  function highlightChapterInBoth(idx) {
    [chapterList, miniChapterList].forEach(function (listEl) {
      if (!listEl) return;
      listEl.querySelectorAll('.ap-chapter-btn').forEach(function (b, j) {
        b.classList.toggle('is-active', j === idx);
      });
    });
  }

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
    try { savedPos = parseFloat(localStorage.getItem(storagePosKey)) || 0; } catch (e) {}

    var domHeadings = collectArticleHeadings(prose);

    function matchChapterElement(ch) {
      if (ch.title === 'Введение') return prose.firstElementChild || prose;
      var normMatch = function (s) { return cleanSpeechText(s).toLowerCase().replace(/[:.\u2014\u2013-]+/g, ' ').replace(/\s+/g, ' ').trim(); };
      var needle = normMatch(ch.title);
      for (var i = 0; i < domHeadings.length; i++) {
        var cand = normMatch(domHeadings[i].info.display);
        if (cand === needle || cand.indexOf(needle) >= 0 || needle.indexOf(cand) >= 0) {
          return domHeadings[i].el;
        }
      }
      return null;
    }

    function renderMp3Chapters(list) {
      chapters = (Array.isArray(list) ? list : []).map(function (ch) {
        return {
          title: ch.title,
          level: ch.level || 2,
          start: ch.start || 0,
          el: matchChapterElement(ch)
        };
      });
      if (!chapters.length) return;
      chaptersToggle.hidden = false;
      chaptersCount.textContent = '(' + chapters.length + ')';
      if (miniChaptersToggle) miniChaptersToggle.hidden = false;

      var onSelect = function (ch) {
        audio.currentTime = ch.start || 0;
        hasStarted = true;
        autoFollow = true;
        if (ch.el) {
          activeTextEl = ch.el;
          scrollToTarget(ch.el, true);
        }
        if (miniChaptersPanel) miniChaptersPanel.hidden = true;
        if (miniChaptersToggle) miniChaptersToggle.setAttribute('aria-expanded', 'false');
        audio.play().catch(function () {});
      };
      renderChaptersInto(chapterList, chapters, onSelect, true);
      renderChaptersInto(miniChapterList, chapters, onSelect, true);
    }

    if (metaSrc) {
      fetch(metaSrc)
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return;
          if (data.duration && !isFinite(audio.duration)) {
            timeEl.textContent = fmtTime(savedPos) + ' / ' + fmtTime(data.duration);
          }
          if (data.chapters) renderMp3Chapters(data.chapters);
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
        if (ch.el) {
          activeTextEl = ch.el;
          if (!audio.paused) scrollToTarget(ch.el, false);
        }
      }
      highlightChapterInBoth(idx);
    }

    function syncProgress() {
      var dur = audio.duration;
      var cur = audio.currentTime || 0;
      if (isFinite(dur) && dur > 0) {
        var pct = (cur / dur) * 100;
        if (!isScrubbing) setScrubValue(pct, false, false);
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
      if (savedPos > 5 && savedPos < audio.duration - 15) audio.currentTime = savedPos;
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
    function skipBack() { audio.currentTime = Math.max(0, (audio.currentTime || 0) - 15); syncProgress(); }
    function skipFwd() {
      var dur = isFinite(audio.duration) ? audio.duration : (audio.currentTime + 30);
      audio.currentTime = Math.min(dur, (audio.currentTime || 0) + 30);
      syncProgress();
    }
    function cycleSpeed() {
      speedIdx = (speedIdx + 1) % SPEEDS.length;
      audio.playbackRate = currentSpeed();
      updateSpeedUI();
      try { localStorage.setItem(storageSpeedKey, String(currentSpeed())); } catch (e) {}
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
    backBtn.addEventListener('click', skipBack);
    if (miniBackBtn) miniBackBtn.addEventListener('click', skipBack);
    fwdBtn.addEventListener('click', skipFwd);
    if (miniFwdBtn) miniFwdBtn.addEventListener('click', skipFwd);
    speedBtn.addEventListener('click', cycleSpeed);
    if (miniSpeedBtn) miniSpeedBtn.addEventListener('click', cycleSpeed);

    function bindScrub(inputEl, isMini) {
      if (!inputEl) return;
      inputEl.addEventListener('input', function () {
        isScrubbing = true;
        var val = parseFloat(inputEl.value);
        setScrubValue(val, !isMini, isMini);
        if (isFinite(audio.duration) && audio.duration > 0) {
          var previewSec = (val / 100) * audio.duration;
          timeEl.textContent = fmtTime(previewSec) + ' / ' + fmtTime(audio.duration);
          if (miniTime) miniTime.textContent = fmtTime(previewSec);
        }
      });
      inputEl.addEventListener('change', function () {
        isScrubbing = false;
        if (isFinite(audio.duration) && audio.duration > 0) {
          audio.currentTime = (parseFloat(inputEl.value) / 100) * audio.duration;
        }
      });
    }
    bindScrub(scrub, false);
    bindScrub(miniScrub, true);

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
        navigator.mediaSession.setActionHandler('seekbackward', skipBack);
        navigator.mediaSession.setActionHandler('seekforward', skipFwd);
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
    if (miniBackBtn) { miniBackBtn.textContent = '← Абз.'; miniBackBtn.title = 'Предыдущий абзац'; }
    if (miniFwdBtn) { miniFwdBtn.textContent = 'Абз. →'; miniFwdBtn.title = 'Следующий абзац'; }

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
    var speakToken = 0;
    var curSentences = [];
    var curSentIdx = 0;
    var curCharIdx = 0;
    var selectedVoiceName = '';
    var storageVoiceKey = 'kk_ap_voice';
    var storageHintKey = 'kk_ap_edge_hint_closed';
    try { selectedVoiceName = localStorage.getItem(storageVoiceKey) || ''; } catch (e) {}

    function splitSentences(seg) {
      var parts = [];
      if (seg.prefix) parts.push(seg.prefix);
      var raw = String(seg.text || '').trim();
      if (!raw) return parts;
      var matches = raw.match(/[^.!?…]+(?:[.!?…]+[»"”)]*|$)/g);
      var base = [];
      if (!matches) {
        base.push(raw);
      } else {
        var buf = '';
        for (var i = 0; i < matches.length; i++) {
          var chunk = matches[i].trim();
          if (!chunk) continue;
          if (buf && (buf.length < 28 || /\b[А-ЯЁA-Z]\.$/.test(buf))) {
            buf += ' ' + chunk;
          } else {
            if (buf) base.push(buf);
            buf = chunk;
          }
        }
        if (buf) base.push(buf);
      }
      // Длинные академические предложения (> 180 знаков) мягко делим по «; », « — » или «, »
      for (var j = 0; j < base.length; j++) {
        var s = base[j];
        if (s.length <= 180) {
          parts.push(s);
          continue;
        }
        var rest = s;
        while (rest.length > 180) {
          var cut = -1;
          var seps = ['; ', ' — ', ': ', ', '];
          for (var k = 0; k < seps.length; k++) {
            var pos = rest.lastIndexOf(seps[k], 170);
            if (pos >= 60) { cut = pos + seps[k].length; break; }
          }
          if (cut < 0) cut = rest.lastIndexOf(' ', 170);
          if (cut < 40) break;
          parts.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut).trim();
        }
        if (rest) parts.push(rest);
      }
      if (seg.suffix) parts.push(seg.suffix);
      // Отбрасываем пустые или чисто пунктуационные куски (например одинокую "."), чтобы диктор не произносил «точка»
      parts = parts.filter(function (p) { return /[А-ЯЁа-яёA-Za-z0-9]/.test(p); });
      return parts.length ? parts : [raw];
    }

    function hasNaturalRussianVoice(ruVoices) {
      return ruVoices.some(function (v) {
        return /Dmitry.*Online|Дмитрий.*Online|Svetlana.*Online|Светлана.*Online|Natural|Siri|Premium|Enhanced|Улучшенн/i.test(v.name);
      });
    }

    function updateEdgeHint(ruVoices) {
      if (!hintEl) return;
      var dismissed = false;
      try { dismissed = localStorage.getItem(storageHintKey) === '1'; } catch (e) {}
      if (dismissed || hasNaturalRussianVoice(ruVoices)) {
        hintEl.hidden = true;
      } else {
        hintEl.hidden = false;
      }
    }

    if (hintCloseBtn && hintEl) {
      hintCloseBtn.addEventListener('click', function () {
        hintEl.hidden = true;
        try { localStorage.setItem(storageHintKey, '1'); } catch (e) {}
      });
    }

    function populateVoices() {
      var ru = (window.speechSynthesis.getVoices() || []).filter(function (v) { return /^ru/i.test(v.lang); });
      updateEdgeHint(ru);
      var selects = [voiceSelect, miniVoiceSelect].filter(Boolean);
      if (ru.length < 2) {
        selects.forEach(function (s) { s.hidden = true; });
        return;
      }
      var best = pickRussianVoice();
      var chosen = ru.find(function (v) { return v.name === selectedVoiceName; }) || best || ru[0];
      selectedVoiceName = chosen ? chosen.name : '';

      selects.forEach(function (sel) {
        sel.innerHTML = '';
        ru.forEach(function (v) {
          var opt = document.createElement('option');
          opt.value = v.name;
          opt.textContent = v.name.replace(/^Microsoft\s+/i, '').replace(/\s*-\s*Russian\s*\(Russia\)/i, '');
          if (v.name === selectedVoiceName) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.hidden = false;
      });
    }

    populateVoices();
    if ('onvoiceschanged' in window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', populateVoices);
    }

    function onVoiceChange(newVal) {
      selectedVoiceName = newVal;
      if (voiceSelect) voiceSelect.value = newVal;
      if (miniVoiceSelect) miniVoiceSelect.value = newVal;
      try { localStorage.setItem(storageVoiceKey, selectedVoiceName); } catch (e) {}
      if (speaking && !paused) applyLiveTtsSettings();
    }
    if (voiceSelect) voiceSelect.addEventListener('change', function () { onVoiceChange(voiceSelect.value); });
    if (miniVoiceSelect) miniVoiceSelect.addEventListener('change', function () { onVoiceChange(miniVoiceSelect.value); });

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
      if (miniChaptersToggle) miniChaptersToggle.hidden = false;

      var onSelectChapter = function (ch) {
        autoFollow = true;
        if (miniChaptersPanel) miniChaptersPanel.hidden = true;
        if (miniChaptersToggle) miniChaptersToggle.setAttribute('aria-expanded', 'false');
        speakFrom(ch.index, true);
      };
      renderChaptersInto(chapterList, chapters, onSelectChapter, false);
      renderChaptersInto(miniChapterList, chapters, onSelectChapter, false);
    }

    function clearHighlight() {
      if (activeEl) { activeEl.classList.remove('is-speaking'); activeEl = null; }
    }

    function syncTtsUI() {
      var pct = segments.length > 1 ? (curIdx / (segments.length - 1)) * 100 : 0;
      setScrubValue(pct, false, false);
      timeEl.textContent = (curIdx + 1) + ' / ' + segments.length;
      if (miniTime) miniTime.textContent = (curIdx + 1) + '/' + segments.length;

      var chIdx = 0;
      for (var i = 0; i < chapters.length; i++) {
        if (curIdx >= chapters[i].index) chIdx = i;
      }
      if (chapters[chIdx]) {
        chapterNowEl.textContent = chapters[chIdx].title;
        if (miniTitle) miniTitle.textContent = chapters[chIdx].title;
      }
      highlightChapterInBoth(chIdx);
    }

    function speakSentence(seg, sentences, sIdx, myToken, charOffset) {
      if (myToken !== speakToken || !speaking || paused) return;
      if (sIdx >= sentences.length) {
        speakFrom(curIdx + 1, false);
        return;
      }
      curSentences = sentences;
      curSentIdx = sIdx;
      curCharIdx = charOffset || 0;

      var fullText = sentences[sIdx];
      var textToSpeak = (charOffset && charOffset > 0 && charOffset < fullText.length - 6)
        ? fullText.slice(charOffset).trim()
        : fullText;
      if (!textToSpeak) {
        speakSentence(seg, sentences, sIdx + 1, myToken, 0);
        return;
      }

      var baseOffset = fullText.length - textToSpeak.length;
      var utt = new SpeechSynthesisUtterance(textToSpeak);
      utt.lang = 'ru-RU';
      utt.rate = currentSpeed();
      var voice = getActiveVoice();
      if (voice) utt.voice = voice;

      utt.onboundary = function (ev) {
        if (myToken !== speakToken) return;
        if (typeof ev.charIndex === 'number') curCharIdx = baseOffset + ev.charIndex;
      };
      utt.onend = function () {
        if (myToken !== speakToken) return;
        if (speaking && !paused) speakSentence(seg, sentences, sIdx + 1, myToken, 0);
      };
      utt.onerror = function (ev) {
        if (myToken !== speakToken) return;
        if (ev.error === 'interrupted' || ev.error === 'canceled') return;
        speaking = false;
        setPlayingUI(false);
      };
      window.speechSynthesis.speak(utt);
    }

    function applyLiveTtsSettings() {
      if (!speaking || paused) return;
      var seg = segments[curIdx];
      if (!seg || !curSentences.length) return;
      speakToken += 1;
      var myToken = speakToken;
      var resumeIdx = curSentIdx;
      var resumeChar = curCharIdx;
      window.speechSynthesis.cancel();
      setTimeout(function () {
        if (myToken !== speakToken || !speaking || paused) return;
        speakSentence(seg, curSentences, resumeIdx, myToken, resumeChar);
      }, 45);
    }

    function speakFrom(idx, forceScroll) {
      speakToken += 1;
      var myToken = speakToken;
      window.speechSynthesis.cancel();
      clearHighlight();
      if (idx < 0) idx = 0;
      if (idx >= segments.length) {
        speaking = false;
        paused = false;
        activeTextEl = null;
        setPlayingUI(false);
        updateLocateButton();
        try { localStorage.removeItem(storagePosKey + '_tts'); } catch (e) {}
        return;
      }
      curIdx = idx;
      curSentIdx = 0;
      curCharIdx = 0;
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
        activeTextEl = seg.el;
        activeEl.classList.add('is-speaking');
        scrollToTarget(activeEl, !!forceScroll);
      }

      var sentences = splitSentences(seg);
      curSentences = sentences;
      setTimeout(function () {
        if (myToken !== speakToken || !speaking || paused) return;
        speakSentence(seg, sentences, 0, myToken, 0);
      }, 30);
    }

    function toggleTts() {
      if (!speaking) {
        autoFollow = true;
        speakFrom(curIdx, curIdx > 0);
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

    function prevPara() { autoFollow = true; speakFrom(Math.max(0, curIdx - 1), true); }
    function nextPara() { autoFollow = true; speakFrom(Math.min(segments.length - 1, curIdx + 1), true); }
    function cycleTtsSpeed() {
      speedIdx = (speedIdx + 1) % SPEEDS.length;
      updateSpeedUI();
      try { localStorage.setItem(storageSpeedKey, String(currentSpeed())); } catch (e) {}
      if (speaking && !paused) applyLiveTtsSettings();
    }

    playBtn.addEventListener('click', toggleTts);
    if (miniPlayBtn) miniPlayBtn.addEventListener('click', toggleTts);
    if (miniCloseBtn) {
      miniCloseBtn.addEventListener('click', function () {
        speakToken += 1;
        speaking = false;
        paused = false;
        activeTextEl = null;
        window.speechSynthesis.cancel();
        clearHighlight();
        setPlayingUI(false);
        miniDismissed = true;
        updateMiniVisibility();
      });
    }

    backBtn.addEventListener('click', prevPara);
    if (miniBackBtn) miniBackBtn.addEventListener('click', prevPara);
    fwdBtn.addEventListener('click', nextPara);
    if (miniFwdBtn) miniFwdBtn.addEventListener('click', nextPara);
    speedBtn.addEventListener('click', cycleTtsSpeed);
    if (miniSpeedBtn) miniSpeedBtn.addEventListener('click', cycleTtsSpeed);

    function bindTtsScrub(inputEl) {
      if (!inputEl) return;
      inputEl.addEventListener('change', function () {
        var target = Math.round((parseFloat(inputEl.value) / 100) * (segments.length - 1));
        autoFollow = true;
        speakFrom(target, true);
      });
    }
    bindTtsScrub(scrub);
    bindTtsScrub(miniScrub);

    window.addEventListener('beforeunload', function () {
      if (speaking) window.speechSynthesis.cancel();
    });

    syncTtsUI();
  }
}
