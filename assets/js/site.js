export function initSite() {
  // Тема
  var toggle = document.getElementById('theme-toggle');
  function syncThemeState() {
    var dark = root.getAttribute('data-theme') === 'dark';
    if (toggle) toggle.setAttribute('aria-pressed', dark ? 'true' : 'false');
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', dark ? '#121513' : '#f6f3ec');
  }
  syncThemeState();
  if (toggle) toggle.addEventListener('click', function () {
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    syncThemeState();
    try { localStorage.setItem('theme', next); } catch (e) {}
  });

  // Шапка на главной: показываем печать и название только когда скрылся крупный титульный блок
  var homeHeader = document.querySelector('.site-header.is-home-header');
  var homeHeroMain = document.querySelector('.home-hero-main');
  if (homeHeader && homeHeroMain) {
    function syncHomeHeader() {
      var headerH = homeHeader.offsetHeight || 60;
      var rect = homeHeroMain.getBoundingClientRect();
      homeHeader.classList.toggle('is-scrolled', rect.bottom <= headerH + 8);
    }
    syncHomeHeader();
    window.addEventListener('scroll', syncHomeHeader, { passive: true });
    window.addEventListener('resize', syncHomeHeader, { passive: true });
  }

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
  document.querySelectorAll('.list-section .chips').forEach(function (box) {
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

  /* ═════════ Архив: фильтр по названию и формату ═════════ */
  var archControls = document.querySelector('[data-archive-controls]');
  if (archControls) {
    var archInput = archControls.querySelector('[data-archive-search]');
    var archChips = archControls.querySelector('[data-archive-chips]');
    var archCount = archControls.querySelector('[data-archive-count]');
    var archEmpty = document.querySelector('[data-archive-empty]');
    var archYears = Array.prototype.slice.call(document.querySelectorAll('[data-archive-year]'));
    var archItems = Array.prototype.slice.call(document.querySelectorAll('.archive-item'));
    var archTotal = archItems.length;
    var archFmt = '';

    function applyArchiveFilter() {
      var q = archInput ? archInput.value.trim().toLowerCase() : '';
      var visibleTotal = 0;
      archYears.forEach(function (yearEl) {
        var yearVisible = 0;
        var months = yearEl.querySelectorAll('[data-archive-month]');
        months.forEach(function (monthEl) {
          var monthVisible = 0;
          monthEl.querySelectorAll('.archive-item').forEach(function (item) {
            var matchFmt = !archFmt || item.dataset.format === archFmt;
            var matchQ = !q || (item.dataset.title || '').indexOf(q) !== -1;
            var show = matchFmt && matchQ;
            item.hidden = !show;
            if (show) { monthVisible++; yearVisible++; visibleTotal++; }
          });
          monthEl.hidden = monthVisible === 0;
        });
        yearEl.hidden = yearVisible === 0;
        var yc = yearEl.querySelector('[data-archive-year-count]');
        if (yc) yc.textContent = String(yearVisible);
      });
      if (archCount) archCount.textContent = visibleTotal === archTotal ? archTotal + ' из ' + archTotal : 'Найдено ' + visibleTotal + ' из ' + archTotal;
      if (archEmpty) archEmpty.hidden = visibleTotal > 0;
    }

    if (archInput) {
      archInput.addEventListener('input', applyArchiveFilter);
      archInput.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && archInput.value) {
          archInput.value = '';
          applyArchiveFilter();
        }
      });
    }
    if (archChips) {
      archChips.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-archive-fmt]'); if (!b) return;
        archChips.querySelectorAll('button[data-archive-fmt]').forEach(function (c) {
          var active = c === b;
          c.classList.toggle('is-active', active);
          c.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        archFmt = b.dataset.archiveFmt || '';
        applyArchiveFilter();
      });
    }
  }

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

  // Форма «Связь с редакцией» (/feedback/)
  var fbForm = document.getElementById('feedback-form');
  if (fbForm) {
    var fbMsg = document.getElementById('fb-message');
    var fbCounter = document.getElementById('fb-counter');
    var fbLink = document.getElementById('fb-link');
    var fbContact = document.getElementById('fb-contact');
    var fbPage = document.getElementById('fb-page');
    var fbWebsite = document.getElementById('fb-website');
    var fbSubmit = document.getElementById('fb-submit');
    var fbStatus = document.getElementById('fb-status');
    var fbFallback = document.getElementById('fb-fallback');
    var fbCopy = document.getElementById('fb-copy');

    var sp = new URLSearchParams(location.search);
    var fromUrl = sp.get('from') || '';
    if (fbPage && fromUrl) fbPage.value = fromUrl;
    var presetType = sp.get('type') || '';
    if (presetType) {
      var radio = fbForm.querySelector('input[name="type"][value="' + presetType.replace(/"/g, '') + '"]');
      if (radio) radio.checked = true;
    }

    function syncCounter() {
      if (fbMsg && fbCounter) fbCounter.textContent = fbMsg.value.length + ' / ' + (fbMsg.maxLength || 2000);
    }
    syncCounter();
    if (fbMsg) fbMsg.addEventListener('input', syncCounter);

    function currentType() {
      var checked = fbForm.querySelector('input[name="type"]:checked');
      return checked ? checked.value : 'Обращение';
    }

    function setStatus(text, cls) {
      if (!fbStatus) return;
      fbStatus.textContent = text;
      fbStatus.className = 'feedback-status' + (cls ? ' ' + cls : '');
      fbStatus.hidden = !text;
    }

    function buildPlainMessage() {
      var lines = ['Тема: ' + currentType()];
      if (fbLink && fbLink.value.trim()) lines.push('Ссылка: ' + fbLink.value.trim());
      if (fbPage && fbPage.value.trim()) lines.push('Со страницы: ' + fbPage.value.trim());
      lines.push('');
      lines.push(fbMsg ? fbMsg.value.trim() : '');
      if (fbContact && fbContact.value.trim()) {
        lines.push('');
        lines.push('Контакт: ' + fbContact.value.trim());
      }
      return lines.join('\n');
    }

    if (fbCopy) {
      fbCopy.addEventListener('click', function () {
        copy(buildPlainMessage()).then(function () {
          notify('Текст обращения скопирован');
        });
      });
    }

    fbForm.addEventListener('submit', function (e) {
      e.preventDefault();
      setStatus('', '');
      if (fbFallback) fbFallback.hidden = true;

      var message = fbMsg ? fbMsg.value.trim() : '';
      if (message.length < 10) {
        setStatus('Напишите чуть подробнее — хотя бы 10 символов.', 'is-err');
        if (fbMsg) fbMsg.focus();
        return;
      }

      var endpoint = (fbForm.dataset.endpoint || '').trim();
      if (!endpoint) {
        if (fbFallback) fbFallback.hidden = false;
        setStatus('Сервер приёма заявок ещё не подключён — можно скопировать текст ниже.', 'is-err');
        return;
      }

      var payload = {
        type: currentType(),
        link: fbLink ? fbLink.value.trim() : '',
        message: message,
        contact: fbContact ? fbContact.value.trim() : '',
        page: fbPage && fbPage.value ? fbPage.value : document.referrer || '',
        website: fbWebsite ? fbWebsite.value : ''
      };

      if (fbSubmit) {
        fbSubmit.disabled = true;
        fbSubmit.textContent = 'Отправка…';
      }

      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (!res.ok || !data.ok) throw new Error(data.error || 'Ошибка отправки');
            return data;
          });
        })
        .then(function () {
          setStatus('Сообщение доставлено в редакцию. Спасибо!', 'is-ok');
          if (fbMsg) fbMsg.value = '';
          if (fbLink) fbLink.value = '';
          syncCounter();
        })
        .catch(function () {
          setStatus('Не удалось отправить заявку автоматически. Скопируйте текст ниже и отправьте его в Telegram.', 'is-err');
          if (fbFallback) fbFallback.hidden = false;
        })
        .finally(function () {
          if (fbSubmit) {
            fbSubmit.disabled = false;
            fbSubmit.textContent = 'Отправить в редакцию';
          }
        });
    });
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
