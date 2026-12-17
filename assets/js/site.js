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

  /* ═════════ Переключатель логотипов (тестовая ветка) ═════════ */
  var previewBar = document.getElementById('preview-bar');
  var logoSlots = document.querySelectorAll('.logo-slot');
  if (previewBar && logoSlots.length) {
    var VECTOR_LOGOS = {
      v1: '<svg class="logo" viewBox="0 0 32 32" width="30" height="30" fill="none"><rect x="1.5" y="1.5" width="29" height="29" rx="7" fill="var(--accent)"/><path d="M5 25L5.4 18.4L8.6 16.2L6.6 13.8L10.8 12L9.4 9.2L14 9L17.4 11.2L24.5 17.1L23 20.4L19.4 19.6L16.5 21.8L19.6 22.7L21.8 24.2L20.5 25.5L14.8 24.2L11.6 26.8H5.5Z" fill="var(--logo-fg)"/><path d="M11.6 11.2L11.3 6L15.6 10Z" fill="var(--logo-fg)"/><path d="M12.5 10.2L12.3 7.8L14.3 9.7Z" fill="var(--accent)"/><path d="M9.2 26.8L13.8 20.5L11.9 26.8Z" fill="var(--accent)"/><path d="M25.6 17.9L27.5 19.1L25.4 23.2L23.8 22.4Z" fill="var(--logo-fg)"/><path d="M15.8 13.7L19.2 14.4L17.2 16Z" fill="var(--accent)"/><path d="M16.2 22.2L19.8 19.2L23.8 21L21.6 24.2Z" fill="var(--accent)"/><path d="M18.9 23.7C21.8 23.9 24.2 22.1 24.4 17C23.1 19.8 21.4 21.2 18.6 21.5Z" fill="var(--logo-fg)"/></svg>',
      v2: '<svg class="logo" viewBox="0 0 32 32" width="30" height="30" fill="none"><circle cx="16" cy="16" r="14.5" fill="var(--accent)"/><circle cx="16" cy="16" r="12.7" fill="none" stroke="var(--logo-fg)" stroke-width="0.75" opacity="0.42"/><path d="M6.2 23L6.5 17.6L9.1 15.8L7.5 13.8L11 12.3L9.8 10L13.8 9.8L16.6 11.6L22.6 16.6L21.3 19.4L18.2 18.7L15.8 20.5L18.4 21.3L20.3 22.5L19.2 23.6L14.4 22.5L11.7 24.7H6.6Z" fill="var(--logo-fg)"/><path d="M11.7 11.6L11.4 7.3L15.1 10.7Z" fill="var(--logo-fg)"/><path d="M12.5 10.8L12.3 8.8L14 10.4Z" fill="var(--accent)"/><path d="M9.7 24.7L13.5 19.4L12 24.7Z" fill="var(--accent)"/><path d="M23.5 17.3L25.1 18.3L23.3 21.7L22 21Z" fill="var(--logo-fg)"/><path d="M15.2 13.7L18 14.3L16.4 15.6Z" fill="var(--accent)"/><path d="M15.6 20.9L18.6 18.4L22 19.9L20.1 22.5Z" fill="var(--accent)"/><path d="M17.8 22.1C20.3 22.3 22.3 20.8 22.5 16.5C21.4 18.8 19.9 20 17.6 20.3Z" fill="var(--logo-fg)"/><polygon points="22.4,6.4 23.1,8.3 25.1,8.3 23.5,9.5 24.1,11.4 22.4,10.2 20.7,11.4 21.3,9.5 19.7,8.3 21.7,8.3" fill="var(--logo-fg)"/></svg>',
      v3: '<svg class="logo" viewBox="0 0 32 32" width="30" height="30" fill="none"><path d="M5.5 3.8H26.5A1.8 1.8 0 0 1 28.3 5.6V15.8C28.3 22 23.4 26.2 16 28.8C8.6 26.2 3.7 22 3.7 15.8V5.6A1.8 1.8 0 0 1 5.5 3.8Z" fill="var(--accent)"/><path d="M7.8 7.5L12.6 10.6H19.4L24.2 7.5L22.2 13.2L23.5 16.2L20.2 20.3L18.2 23H13.8L11.8 20.3L8.5 16.2L9.8 13.2Z" fill="var(--logo-fg)"/><path d="M11 13.4L14.4 14.8L12.3 15.8Z" fill="var(--accent)"/><path d="M21 13.4L17.6 14.8L19.7 15.8Z" fill="var(--accent)"/><path d="M12.5 11.8L16 13.4L19.5 11.8L16 12.6Z" fill="var(--accent)"/><rect x="13.4" y="18.1" width="5.2" height="3.4" rx="1.4" fill="var(--accent)"/><rect x="14.5" y="19" width="0.95" height="1.6" rx="0.4" fill="var(--logo-fg)"/><rect x="16.55" y="19" width="0.95" height="1.6" rx="0.4" fill="var(--logo-fg)"/><path d="M12.5 21.7C9.4 21.3 7.7 19.3 7.1 15.4C8.7 17.7 10.2 19.2 13 19.7Z" fill="var(--logo-fg)"/><path d="M19.5 21.7C22.6 21.3 24.3 19.3 24.9 15.4C23.3 17.7 21.8 19.2 19 19.7Z" fill="var(--logo-fg)"/></svg>',
      v4: '<svg class="logo" viewBox="0 0 32 32" width="30" height="30" fill="none"><rect x="1.5" y="1.5" width="29" height="29" rx="7" fill="var(--accent)"/><path d="M5.6 7.4H9.1V14.4L14 7.4H18.2L12.3 15.7L18 24.6H13.7L9.1 17.2V24.6H5.6Z" fill="var(--logo-fg)"/><path d="M16.4 10.4H19.7V15.6L24.1 10.4H27.7L22.3 16.9L27.6 24.6H23.6L19.7 18.7V24.6H16.4Z" fill="var(--logo-fg)"/><polygon points="24.2,5.1 24.8,6.7 26.5,6.7 25.1,7.7 25.6,9.4 24.2,8.4 22.8,9.4 23.3,7.7 21.9,6.7 23.6,6.7" fill="var(--logo-fg)"/></svg>'
    };
    var LOGO_LABELS = {
      v1: 'В1 · Вепрь (Щит)',
      v2: 'В2 · Красная печать',
      v3: 'В3 · Геральдический анфас',
      v4: 'В4 · Монограмма КК',
      ai1: 'ИИ-1 · Гравюрный вепрь',
      ai2: 'ИИ-2 · Круглая печать',
      ai3: 'ИИ-3 · Геральдика анфас',
      ai4: 'ИИ-4 · Авангард КК'
    };

    function applyPreviewLogo(id, announce) {
      var isVector = Object.prototype.hasOwnProperty.call(VECTOR_LOGOS, id);
      var aiUrl = !isVector ? previewBar.dataset[id] : '';
      if (!isVector && !aiUrl) id = 'v1';

      logoSlots.forEach(function (slot) {
        if (VECTOR_LOGOS[id]) {
          slot.innerHTML = VECTOR_LOGOS[id];
        } else {
          slot.innerHTML = '<img src="' + aiUrl + '" alt="" width="30" height="30">';
        }
      });

      var favicon = document.querySelector('link[rel="icon"]');
      if (favicon) {
        if (VECTOR_LOGOS[id]) {
          var staticSvg = VECTOR_LOGOS[id]
            .replace('class="logo"', 'xmlns="http://www.w3.org/2000/svg"')
            .replace(/var\(--accent\)/g, '#a8261b')
            .replace(/var\(--logo-fg\)/g, '#fffdf8');
          favicon.type = 'image/svg+xml';
          favicon.href = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(staticSvg);
        } else {
          favicon.type = 'image/png';
          favicon.href = aiUrl;
        }
      }

      document.querySelectorAll('[data-set-logo]').forEach(function (btn) {
        var active = btn.dataset.setLogo === id;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-logo-card]').forEach(function (card) {
        card.classList.toggle('is-selected', card.dataset.logoCard === id);
      });

      try { localStorage.setItem('rb_preview_logo', id); } catch (e) {}
      if (announce) notify('Логотип: ' + (LOGO_LABELS[id] || id));
    }

    var savedLogo = 'v1';
    try { savedLogo = localStorage.getItem('rb_preview_logo') || 'v1'; } catch (e) {}
    applyPreviewLogo(savedLogo, false);

    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-set-logo]');
      if (btn) {
        applyPreviewLogo(btn.dataset.setLogo, true);
        return;
      }
      var toggleBtn = e.target.closest('[data-pb-toggle]');
      if (toggleBtn || (previewBar.classList.contains('is-collapsed') && e.target.closest('.preview-bar-label'))) {
        var collapsed = !previewBar.classList.contains('is-collapsed');
        previewBar.classList.toggle('is-collapsed', collapsed);
        if (toggleBtn) toggleBtn.textContent = collapsed ? '↗' : '✕';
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
