export function initSite() {
  // Тема
  var toggle = document.getElementById('theme-toggle');
  function syncThemeState() {
    if (toggle) toggle.setAttribute('aria-pressed', root.getAttribute('data-theme') === 'dark' ? 'true' : 'false');
  }
  syncThemeState();
  if (toggle) toggle.addEventListener('click', function () {
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    syncThemeState();
    try { localStorage.setItem('theme', next); } catch (e) {}
  });

  // Поделиться
  document.querySelectorAll('.share').forEach(function (box) {
    var url = box.dataset.url || location.href, title = box.dataset.title || document.title;
    var shareBtn = box.querySelector('[data-share]'), copyBtn = box.querySelector('[data-copy]');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        if (navigator.share) {
          navigator.share({ title: title, url: url }).catch(function (err) {
            // Если пользователь отменил диалог вручную — не шумим
            if (err && err.name === 'AbortError') return;
            // Если возникла системная ошибка WebView или браузер заблокировал вызов — копируем ссылку
            copy(url).then(function () { notify('Ссылка скопирована'); });
          });
        } else {
          // Если navigator.share не поддерживается в текущем окружении
          copy(url).then(function () { notify('Ссылка скопирована'); });
        }
      });
    }
    if (copyBtn) copyBtn.addEventListener('click', function () {
      copy(url).then(function () { notify('Ссылка скопирована'); });
    });
  });

  // Таблицы с прокруткой на телефоне
  document.querySelectorAll('.prose table').forEach(function (t) {
    var w = document.createElement('div'); w.className = 'table-wrap';
    t.parentNode.insertBefore(w, t); w.appendChild(t);
  });

  // Кнопка «Копировать» у блоков кода
  document.querySelectorAll('.prose pre').forEach(function (pre) {
    var b = document.createElement('button'); b.type = 'button'; b.className = 'copy-code'; b.textContent = 'Копировать';
    b.addEventListener('click', function () {
      var code = pre.querySelector('code');
      copy((code || pre).innerText).then(function () { b.textContent = 'Скопировано'; setTimeout(function () { b.textContent = 'Копировать'; }, 1500); });
    });
    var box = pre.closest('.highlight') || pre;
    box.classList.add('code-box');
    box.appendChild(b);
  });

  /* ═════════ Размер текста ═════════ */
  document.querySelectorAll('[data-fs]').forEach(function (b) {
    if (b.tagName !== 'BUTTON') return;
    b.addEventListener('click', function () {
      var cur = parseInt(root.getAttribute('data-fs') || '0', 10);
      var next = Math.max(-1, Math.min(2, cur + parseInt(b.dataset.fs, 10)));
      if (next === 0) root.removeAttribute('data-fs'); else root.setAttribute('data-fs', String(next));
      try { localStorage.setItem('fs', String(next)); } catch (e) {}
      notify('Размер текста: ' + ['меньше', 'обычный', 'крупнее', 'крупный'][next + 1]);
    });
  });

  /* ═════════ Главная: фильтр по формату и темам + «Показать ещё» ═════════ */
  var listEl = document.querySelector('.list-section .list');
  var moreBtn = document.querySelector('[data-list-more]');
  var allCards = listEl ? Array.prototype.slice.call(listEl.querySelectorAll('.card[data-tags]')) : [];
  var pageSize = listEl ? (parseInt(listEl.dataset.pageSize || '12', 10) || 12) : 12;
  var shownLimit = pageSize;
  var activeFilter = '';
  var activeType = 'all';

  function applyListView() {
    if (!allCards.length) return;
    var matched = allCards.filter(function (c) {
      if (!activeFilter || activeType === 'all') return true;
      if (activeType === 'format') return c.dataset.format === activeFilter;
      return (c.dataset.tags || '').split('|').indexOf(activeFilter) >= 0;
    });
    var limit = activeFilter ? matched.length : shownLimit;
    var visibleSet = new Set(matched.slice(0, limit));
    allCards.forEach(function (c) { c.hidden = !visibleSet.has(c); });
    if (moreBtn) {
      var remaining = Math.max(0, matched.length - limit);
      var hasMore = remaining > 0;
      moreBtn.hidden = !hasMore;
      moreBtn.disabled = !hasMore;
      moreBtn.textContent = hasMore ? 'Показать ещё (' + remaining + ')' : 'Показать ещё';
    }
  }
  applyListView();
  if (moreBtn) {
    moreBtn.addEventListener('click', function () {
      shownLimit += pageSize;
      applyListView();
    });
  }
  document.querySelectorAll('.chips').forEach(function (box) {
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button.chip'); if (!b) return;
      box.querySelectorAll('button.chip').forEach(function (c) {
        var active = c === b;
        c.classList.toggle('is-active', active);
        c.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      activeFilter = b.dataset.filter || '';
      activeType = b.dataset.filterType || 'tag';
      applyListView();
    });
  });

  // Быстрый переход к поиску по клавише "/"
  document.addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    var inp = document.querySelector('.pagefind-ui__search-input, .home-search input');
    if (inp) { e.preventDefault(); inp.focus(); inp.select(); return; }
    var searchLink = document.querySelector('.nav-search');
    if (searchLink && searchLink.href) { e.preventDefault(); location.href = searchLink.href; }
  });

  // Откат превью YouTube: maxresdefault (1280x720) -> sddefault (640x480) -> hqdefault (480x360)
  var ytFallbackOrder = ['maxresdefault.jpg', 'sddefault.jpg', 'hqdefault.jpg'];
  document.querySelectorAll('img[src*="i.ytimg.com/vi/"]').forEach(function (img) {
    function stepFallback() {
      var src = img.getAttribute('src') || '';
      var idx = ytFallbackOrder.findIndex(function (name) { return src.indexOf('/' + name) !== -1; });
      if (idx >= 0 && idx < ytFallbackOrder.length - 1) {
        img.src = src.replace('/' + ytFallbackOrder[idx], '/' + ytFallbackOrder[idx + 1]);
      }
    }
    img.addEventListener('error', stepFallback);
    img.addEventListener('load', function () {
      if (img.naturalWidth > 0 && img.naturalWidth <= 120) stepFallback();
    });
    if (img.complete && img.naturalWidth <= 120) stepFallback();
  });

  /* ═════════ Переключатель превью (печати П1–П6, карточки К1–К4, главная Ш1–Ш4) ═════════ */
  var previewBar = document.getElementById('preview-bar');
  var logoSlots = document.querySelectorAll('.logo-slot');
  if (previewBar && logoSlots.length) {
    var SEAL_LABELS = {
      p1: 'П1 · ИИ-2 (Базовая)',
      p2: 'П2 · Книга науки',
      p3: 'П3 · Вепрь в рывке',
      p4: 'П4 · Шестерня и колосья',
      p5: 'П5 · Красный на графите',
      p6: 'П6 · Разрывающий оковы'
    };
    var CARD_LABELS = { c1: 'К1 · Без заглушек', c2: 'К2 · Брошюра', c3: 'К3 · Чистая лента', c4: 'К4 · Крупная печать' };
    var HERO_LABELS = { h1: 'Ш1 · Чистая', h2: 'Ш2 · С печатью', h3: 'Ш3 · Титул', h4: 'Ш4 · Компакт' };

    function syncGroup(attr, cardAttr, val) {
      document.querySelectorAll('[' + attr + ']').forEach(function (btn) {
        var active = btn.getAttribute(attr) === val;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      if (cardAttr) {
        document.querySelectorAll('[' + cardAttr + ']').forEach(function (card) {
          card.classList.toggle('is-selected', card.getAttribute(cardAttr) === val);
        });
      }
    }

    function applyPreviewSeal(id, announce) {
      var url = previewBar.dataset[id];
      if (!url) { id = 'p1'; url = previewBar.dataset.p1; }
      logoSlots.forEach(function (slot) {
        slot.innerHTML = '<img class="logo" src="' + url + '" alt="" width="30" height="30">';
      });
      document.querySelectorAll('img.js-active-seal').forEach(function (img) {
        img.src = url;
      });
      var favicon = document.querySelector('link[rel="icon"]');
      if (favicon && url) {
        favicon.type = 'image/png';
        favicon.href = url;
      }
      syncGroup('data-set-logo', 'data-logo-card', id);
      try { localStorage.setItem('rb_preview_seal', id); } catch (e) {}
      if (announce) notify('Печать: ' + (SEAL_LABELS[id] || id));
    }

    function applyCardMode(mode, announce) {
      if (!CARD_LABELS[mode]) mode = 'c1';
      root.setAttribute('data-card-mode', mode);
      syncGroup('data-set-cards', 'data-cards-card', mode);
      try { localStorage.setItem('rb_preview_cards', mode); } catch (e) {}
      if (announce) notify('Карточки: ' + CARD_LABELS[mode]);
    }

    function applyHeroMode(mode, announce) {
      if (!HERO_LABELS[mode]) mode = 'h2';
      root.setAttribute('data-hero-mode', mode);
      syncGroup('data-set-hero', 'data-hero-card', mode);
      try { localStorage.setItem('rb_preview_hero', mode); } catch (e) {}
      if (announce) notify('Шапка: ' + HERO_LABELS[mode]);
    }

    var savedSeal = 'p1', savedCards = 'c1', savedHero = 'h2';
    try {
      savedSeal = localStorage.getItem('rb_preview_seal') || 'p1';
      savedCards = localStorage.getItem('rb_preview_cards') || 'c1';
      savedHero = localStorage.getItem('rb_preview_hero') || 'h2';
    } catch (e) {}
    applyPreviewSeal(savedSeal, false);
    applyCardMode(savedCards, false);
    applyHeroMode(savedHero, false);

    document.addEventListener('click', function (e) {
      var logoBtn = e.target.closest('[data-set-logo]');
      if (logoBtn) { applyPreviewSeal(logoBtn.dataset.setLogo, true); return; }
      var cardBtn = e.target.closest('[data-set-cards]');
      if (cardBtn) { applyCardMode(cardBtn.dataset.setCards, true); return; }
      var heroBtn = e.target.closest('[data-set-hero]');
      if (heroBtn) { applyHeroMode(heroBtn.dataset.setHero, true); return; }

      var toggleBtn = e.target.closest('[data-pb-toggle]');
      if (toggleBtn || (previewBar.classList.contains('is-collapsed') && e.target.closest('.preview-bar-label'))) {
        var collapsed = !previewBar.classList.contains('is-collapsed');
        previewBar.classList.toggle('is-collapsed', collapsed);
        var tb = previewBar.querySelector('[data-pb-toggle]');
        if (tb) tb.textContent = collapsed ? '↗' : '✕';
        try { localStorage.setItem('rb_preview_collapsed', collapsed ? '1' : '0'); } catch (e) {}
      }
    });

    try {
      if (localStorage.getItem('rb_preview_collapsed') === '1') {
        previewBar.classList.add('is-collapsed');
        var tb = previewBar.querySelector('[data-pb-toggle]');
        if (tb) tb.textContent = '↗';
      }
    } catch (e) {}
  }
}

  var root = document.documentElement;
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function scrollOptions(block) { return { behavior: reduceMotion.matches ? 'auto' : 'smooth', block: block || 'nearest' }; }

  // Всплывающее уведомление
  var toast;
  function notify(msg) {
    if (!toast) { toast = document.createElement('div'); toast.className = 'toast'; toast.setAttribute('role', 'status'); document.body.appendChild(toast); }
    toast.textContent = msg; toast.classList.add('show');
    clearTimeout(notify.t); notify.t = setTimeout(function () { toast.classList.remove('show'); }, 2000);
  }
  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    return Promise.resolve();
  }

export { notify, copy, scrollOptions };
