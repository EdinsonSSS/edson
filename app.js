(function () {
  'use strict';

  // ==================== Этап 5: каркас приложения ====================
  // app.js — связующее звено: UI-состояние (выбор, раскрытые узлы),
  // даты-помощники, вход/выход, сборка модулей. Разделение по файлам:
  //   store.js  — данные и очередь операций (этапы 2 и 4)
  //   api.js    — HTTP-клиент, bearer-токен (этап 4)
  //   sync.js   — проигрывание очереди, фоновая синхронизация (этап 5)
  //   notify.js — напоминания браузера по remindAt (этап 8)
  //   tree.js   — дерево: операции в строке, счётчики, клавиатура (этап 5)
  //   editor.js — форма узла (этап 5)
  //   tasks.js  — «Текущие задачи» (этап 5)
  //   io.js     — экспорт/импорт планов в JSON, офлайн-резерв (правка 7.12.2026)
  //   Автоофлайн без входа (7.12.2026, режимы белых списков): при загрузке
  //   без валидного токена короткая проба сервера; нет связи — интерфейс
  //   открывается офлайн (кэш/импорт, очередь), вход и синхронизация позже.
  // Синхронизация local-first: правка сразу локально и в очередь,
  // затем очередь уходит на сервер, финальный GET канонизирует дерево.

  const UI_KEY = 'plans.ui.v1'; // раскрытые узлы и выбранный элемент
  const BOOT_PROBE_TIMEOUT_MS = 5000; // проба связи при загрузке без токена
  const KIND_LABELS = { root: 'Раздел', branch: 'Направление', task: 'Задача' };

  const $ = (id) => document.getElementById(id);

  let selectedId = null;
  const expanded = new Set();
  let showAll = false; // фильтр дерева: false — только «в работе» (10.12.2026)
  let toastTimer = null;

  // ---------- UI-состояние (раскрытые узлы, выбор) ----------

  function loadUi() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      if (!raw) return;
      const ui = JSON.parse(raw);
      (ui.expanded || []).forEach(function (id) { expanded.add(id); });
      selectedId = ui.selectedId || null;
      showAll = ui.showAll === true;
    } catch (e) { /* повреждённый кэш UI — не страшно */ }
  }

  function saveUi() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        expanded: Array.from(expanded),
        selectedId: selectedId,
        showAll: showAll
      }));
    } catch (e) { /* ignore */ }
  }

  /** Выбранный узел исчез (удалён) — снять выбор и перерисовать панели. */
  function clearSelection() {
    selectedId = null;
    saveUi();
    PlansTree.render();
    PlansTasks.render();
  }

  function selectNode(id) {
    selectedId = id;
    saveUi();
    PlansTree.render();
    PlansTasks.render();

    // На мобильном закрываем выдвижное дерево
    const panel = $('tree-panel');
    if (panel.classList.contains('is-drawer-open')) {
      panel.classList.remove('is-drawer-open');
    }

    PlansEditor.refresh();
  }

  // ---------- Даты-помощники (общие для дерева и «Текущих задач») ----------

  function todayStr() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function dueOffset(due) {
    const today = todayStr();
    if (due < today) return -1;      // просрочено
    if (due === today) return 0;     // сегодня
    const d = new Date();
    d.setDate(d.getDate() + 7);
    const week = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (due <= week) return 1;       // на неделе
    return 2;                        // дальше
  }

  function dueClass(due, status) {
    if (status === 'done') return 'is-done';
    const off = dueOffset(due);
    if (off === -1) return 'due-overdue';
    if (off === 0) return 'due-today';
    if (off === 1) return 'due-week';
    return '';
  }

  function formatDateRu(iso) {
    const p = iso.split('-');
    return p[2] + '.' + p[1];
  }

  /** Путь узла «Личное → Огород» для подписей в «Текущих задачах». */
  function pathTitle(node) {
    const parts = [];
    let cur = node;
    while (cur && cur.parentId) {
      const p = PlanStore.byId(cur.parentId);
      if (!p) break;
      parts.unshift(p.title);
      cur = p;
    }
    return parts.join(' → ');
  }

  // ---------- Тост ----------

  function showNotice(text) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = text;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.remove(); }, 4000);
  }

  // ---------- Вход и выход ----------

  function showApp() {
    $('login-screen').hidden = true;
    $('app-shell').hidden = false;
  }

  function showLogin(message) {
    $('app-shell').hidden = true;
    $('login-screen').hidden = false;
    const err = $('login-error');
    if (message) {
      err.hidden = false;
      err.textContent = message;
    } else {
      err.hidden = true;
      err.textContent = '';
    }
    $('login-password').value = '';
    const offBtn = $('login-offline');
    if (offBtn) offBtn.hidden = true; // кнопка офлайна появляется только при сетевой ошибке
    const bar = $('sync-bar');
    if (bar) bar.hidden = true; // плашка живёт в меню и без входа не видна
    PlansSync.cancelDebounce();
  }

  function setLoginError(errEl, err) {
    if (err && err.name === 'ApiError') {
      errEl.textContent = err.status === 401
        ? 'Неверное имя пользователя или пароль.'
        : err.message;
    } else {
      errEl.textContent = 'Не удалось войти: ' + ((err && err.message) || 'неизвестная ошибка');
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.hidden = true;
    const offBtn = $('login-offline');
    if (offBtn) offBtn.hidden = true;
    const btn = $('login-submit');
    btn.disabled = true;
    btn.textContent = 'Входим…';
    try {
      await PlansApi.login(
        $('login-username').value.trim(),
        $('login-password').value,
        $('login-remember').checked
      );
      // Очередь офлайн-правок (в т.ч. накопленных без входа при белых
      // списках) переживает логин: sync доиграет её и канонизирует дерево
      PlanStore.prepareForLogin();
      showApp();
      renderAll();
      PlansNotify.start(); // разрешение + таймер напоминаний (этап 8)
      PlansSync.startPeriodic();
      PlansSync.runSync(); // свежее дерево с сервера
    } catch (err) {
      errEl.hidden = false;
      setLoginError(errEl, err);
      // Сервер недостижим (белые списки, обрыв связи): предложить офлайн
      if (err && err.name === 'ApiError' && err.isNetwork && err.isNetwork() && offBtn) {
        offBtn.hidden = false;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = 'Войти';
    }
  }

  async function handleLogout() {
    try {
      await PlansApi.logout(); // отзыв токена; при ошибке сети всё равно выходим
    } catch (err) { /* ignore */ }
    PlansApi.clearAuth();
    PlansSync.stopPeriodic();
    PlansNotify.stop();
    PlanStore.resetForLogin();
    showLogin();
  }

  // ---------- Автоофлайн без входа (белые списки, правка 7.12.2026) ----------

  /**
   * Режимы белых списков: страница загрузилась (статика), а ediai.ru
   * недостижим — экран «Вход» бесполезен. Открываем интерфейс офлайн:
   * дерево из локального кэша, экспорт/импорт работают, правки встают
   * в очередь и уйдут в базу после первого входа (prepareForLogin).
   */
  function enterOfflineWithoutLogin() {
    PlansSync.markOffline();
    PlansSync.startOfflineProbes();
    showApp();
    if (!selectedId || !PlanStore.byId(selectedId)) selectedId = null;
    renderAll();
    PlansNotify.start(); // напоминания работают и офлайн
  }

  /** Проба сервера при загрузке без валидного токена: любой ответ (даже 401)
   *  — остаёмся на входе; сеть молчит — автоофлайн без логина. */
  function probeServerThenMaybeOffline() {
    PlansApi.fetchPlans({ timeoutMs: BOOT_PROBE_TIMEOUT_MS }).then(
      function () { /* 200 без токена не бывает — на всякий случай на входе */ },
      function (err) {
        if (!PlansApi.hasToken() && err && err.name === 'ApiError' &&
            err.isNetwork && err.isNetwork()) {
          enterOfflineWithoutLogin();
        }
      }
    );
  }

  // ---------- Сборка и запуск ----------

  function renderAll() {
    PlansTree.render();
    PlansTasks.render();
    PlansSync.renderBar();
    PlansEditor.refresh();
  }

  function bindShell() {
    moveSyncBarIntoMenu();
    $('btn-sync').addEventListener('click', function () {
      PlansSync.runSync({ fromUser: true });
    });
    $('btn-logout').addEventListener('click', handleLogout);
    $('tree-toggle').addEventListener('click', function () {
      $('tree-panel').classList.toggle('is-drawer-open');
    });
    $('login-form').addEventListener('submit', handleLogin);
    $('btn-login').addEventListener('click', function () { showLogin(); });
    $('login-offline').addEventListener('click', function () {
      enterOfflineWithoutLogin();
    });

    // Восстановление связи после обрыва: с токеном — синхронизация,
    // без токена — проба связи обновит плашку офлайн-режима
    window.addEventListener('online', function () {
      PlansSync.runSync();
    });
    // Потеря связи: статус «Нет связи с сервером…» в плашке сразу,
    // не дожидаясь неудачного прогона синхронизации
    window.addEventListener('offline', function () {
      PlansSync.markOffline();
    });
  }

  /** Плашка входа/синхронизации живёт в меню (просьба 6.12.2026); с
   *  7.12.2026 — внутри списка пунктов: на мобильном она сворачивается
   *  в гамбургер вместе с пунктами и не распирает шапку. */
  function moveSyncBarIntoMenu() {
    const bar = $('sync-bar');
    const nav = document.querySelector('#site-menu .site-menu');
    const list = document.querySelector('#site-menu .site-menu__list');
    const host = list || nav;
    if (!bar || !host || host.contains(bar)) return;
    if (String(host.tagName).toLowerCase() === 'ul') {
      const li = document.createElement('li'); // пункты списка — <li>
      li.className = 'site-menu__item site-menu__sync';
      li.appendChild(bar);
      host.appendChild(li);
    } else {
      host.appendChild(bar);
    }
  }

  /** Общий контекст для tree/editor/tasks/sync: состояние и помощники. */
  function buildContext() {
    return {
      $: $,
      KIND_LABELS: KIND_LABELS,
      expanded: expanded,
      saveUi: saveUi,
      selectedId: function () { return selectedId; },
      clearSelection: clearSelection,
      select: selectNode,
      notify: showNotice,
      showLogin: showLogin,
      showAll: function () { return showAll; },
      setShowAll: function (v) {
        showAll = !!v;
        saveUi();
        PlansTree.render();
      },
      dates: { today: todayStr, offset: dueOffset, cls: dueClass, formatRu: formatDateRu },
      path: pathTitle
    };
  }

  function init() {
    loadUi();
    PlanStore.init();
    PlanStore.subscribe(function (type, data) {
      // create получил серверный UUID — если он был выбран, обновляем выбор
      if (type === 'remap' && data && data.oldId === selectedId) {
        selectedId = data.newId;
        saveUi();
      }
      renderAll();
    });

    const ctx = buildContext();
    PlansSync.init(ctx);
    PlansTree.init(ctx);
    PlansEditor.init(ctx);
    PlansTasks.init(ctx);
    PlansNotify.init(ctx);
    PlansIO.init(ctx);
    bindShell();

    if (PlansApi.hasToken()) {
      showApp();
      if (!selectedId || !PlanStore.byId(selectedId)) selectedId = null;
      renderAll();
      PlansNotify.start(); // напоминания при восстановленной сессии
      PlansSync.startPeriodic();
      PlansSync.runSync(); // свежее дерево + дозагрузка офлайн-очереди
    } else {
      showLogin();
      probeServerThenMaybeOffline(); // белые списки: нет связи → офлайн без входа
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
