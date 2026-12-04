(function () {
  'use strict';

  // ==================== Этап 4: вход, живой API и синхронизация ====================
  // Данные живут в PlanStore (localStorage-кэш + очередь операций).
  // PlansApi ходит на /api/index.php?route=... («план D») с bearer-токеном.
  //
  // Синхронизация (local-first):
  //   1. правки применяются локально сразу и попадают в очередь;
  //   2. очередь операций (create/update/delete) проигрывается на сервере
  //      по порядку; create получает серверный UUID через remapLocalId;
  //   3. финальный GET /plans возвращает каноничное дерево (409 разрешаем
  //      ребейзом: локальные правки накладываются поверх серверной версии);
  //   4. без сети всё продолжает работать офлайн, очередь уйдёт позже.

  const UI_KEY = 'plans.ui.v1'; // раскрытые узлы и выбранный элемент
  const KIND_LABELS = { root: 'Раздел', branch: 'Направление', task: 'Задача' };
  const SYNC_DEBOUNCE_MS = 1500; // пауза после правки перед отправкой
  const SYNC_PERIOD_MS = 60000;  // фоновое обновление дерева

  const $ = (id) => document.getElementById(id);

  let selectedId = null;
  const expanded = new Set();
  let toastTimer = null;

  const syncState = {
    inProgress: false,
    rerunNeeded: false,
    offline: false,
    debounceTimer: null,
    periodTimer: null
  };

  // ---------- UI-состояние (раскрытые узлы, выбор) ----------

  function loadUi() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      if (!raw) return;
      const ui = JSON.parse(raw);
      (ui.expanded || []).forEach(function (id) { expanded.add(id); });
      selectedId = ui.selectedId || null;
    } catch (e) { /* повреждённый кэш UI — не страшно */ }
  }

  function saveUi() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        expanded: Array.from(expanded),
        selectedId: selectedId
      }));
    } catch (e) { /* ignore */ }
  }

  // ---------- Помощники ----------

  function byId(id) {
    return PlanStore.byId(id);
  }

  function childrenOf(parentId) {
    return PlanStore.childrenOf(parentId);
  }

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

  function pathTitle(node) {
    const parts = [];
    let cur = node;
    while (cur && cur.parentId) {
      const p = byId(cur.parentId);
      if (!p) break;
      parts.unshift(p.title);
      cur = p;
    }
    return parts.join(' → ');
  }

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

  /** '2026-12-04T06:38:13Z' -> '10:38' в местном времени браузера. */
  function shortTime(stamp) {
    const d = new Date(stamp);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // ---------- Дерево ----------

  function renderTree() {
    const treeEl = $('tree');
    treeEl.innerHTML = '';
    childrenOf(null).forEach(function (root) {
      treeEl.appendChild(renderNode(root));
    });
  }

  function renderNode(node) {
    const li = document.createElement('li');
    li.className = 'tree-item kind-' + node.kind;
    if (node.status === 'done') li.classList.add('is-done');
    if (node.id === selectedId) li.classList.add('is-selected');

    const row = document.createElement('div');
    row.className = 'tree-row';

    const hasChildren = childrenOf(node.id).length > 0;

    const caret = document.createElement('span');
    caret.className = 'tree-caret';
    caret.textContent = hasChildren ? (expanded.has(node.id) ? '▾' : '▸') : '·';
    if (hasChildren) {
      caret.classList.add('is-clickable');
      caret.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleExpand(node.id);
      });
    }
    row.appendChild(caret);

    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = node.title;
    row.appendChild(label);

    if (node.kind === 'task' && node.dueDate) {
      const badge = document.createElement('span');
      badge.className = 'due-badge ' + dueClass(node.dueDate, node.status);
      badge.textContent = formatDateRu(node.dueDate);
      row.appendChild(badge);
    }

    row.addEventListener('click', function () { selectNode(node.id); });
    li.appendChild(row);

    if (hasChildren && expanded.has(node.id)) {
      const ul = document.createElement('ul');
      ul.className = 'tree-children';
      childrenOf(node.id).forEach(function (child) {
        ul.appendChild(renderNode(child));
      });
      li.appendChild(ul);
    }

    return li;
  }

  function toggleExpand(id) {
    if (expanded.has(id)) {
      expanded.delete(id);
    } else {
      expanded.add(id);
    }
    saveUi();
    renderTree();
  }

  // ---------- Редактор ----------

  function selectNode(id) {
    selectedId = id;
    saveUi();
    renderTree();
    renderCurrentTasks();

    // На мобильном закрываем выдвижное дерево
    const panel = $('tree-panel');
    if (panel.classList.contains('is-drawer-open')) {
      panel.classList.remove('is-drawer-open');
    }

    refreshEditor();
  }

  /** Синхронизировать редактор с выбранным узлом (или закрыть, если узел исчез). */
  function refreshEditor() {
    const node = selectedId ? byId(selectedId) : null;
    if (!node) {
      if (selectedId) { // узел удалён — запоминаем и перерисовываем дерево
        selectedId = null;
        saveUi();
        renderTree();
        renderCurrentTasks();
      }
      $('editor-empty').hidden = false;
      $('editor-form').hidden = true;
      return;
    }

    $('editor-empty').hidden = true;
    const form = $('editor-form');
    const wasHidden = form.hidden;
    form.hidden = false;

    const kindBadge = $('editor-kind');
    kindBadge.textContent = KIND_LABELS[node.kind] || node.kind;
    kindBadge.dataset.kind = node.kind;
    $('editor-heading').textContent = node.title;

    // Пользователь печатает — не перезатираем поля фоновым обновлением
    const active = document.activeElement;
    const userEditing = !wasHidden && form.contains(active) &&
      active !== $('btn-save') && active !== $('btn-delete');
    if (!userEditing) {
      $('field-title').value = node.title;
      $('field-status').value = node.status;
      $('field-due').value = node.dueDate || '';
      $('field-remind').value = node.remindAt || '';
    }

    // Даты исполнения и напоминания — только задачам
    const isTask = node.kind === 'task';
    $('field-due').disabled = !isTask;
    $('field-remind').disabled = !isTask;
  }

  // ---------- Текущие задачи ----------

  function renderCurrentTasks() {
    const groups = [
      { key: 'overdue', title: 'Просрочено', cls: 'is-overdue', items: [] },
      { key: 'today', title: 'Сегодня', cls: 'is-today', items: [] },
      { key: 'week', title: 'На неделе', cls: '', items: [] },
      { key: 'none', title: 'Без срока', cls: '', items: [] }
    ];

    PlanStore.getAll().forEach(function (n) {
      if (n.kind !== 'task' || n.status !== 'active') return;
      if (!n.dueDate) {
        groups[3].items.push(n);
        return;
      }
      const off = dueOffset(n.dueDate);
      if (off === -1) groups[0].items.push(n);
      else if (off === 0) groups[1].items.push(n);
      else if (off === 1) groups[2].items.push(n);
      // off === 2 — срок дальше недели: в «Текущих» не показываем
    });

    const wrap = $('current-groups');
    wrap.innerHTML = '';

    groups.forEach(function (g) {
      const sec = document.createElement('div');
      sec.className = 'current-group ' + g.cls;

      const h = document.createElement('h3');
      h.textContent = g.title + (g.items.length ? ' (' + g.items.length + ')' : '');
      sec.appendChild(h);

      if (!g.items.length) {
        const empty = document.createElement('p');
        empty.className = 'current-empty';
        empty.textContent = 'Нет задач';
        sec.appendChild(empty);
      } else {
        g.items.forEach(function (t) {
          const row = document.createElement('div');
          row.className = 'current-task';
          row.addEventListener('click', function () { selectNode(t.id); });

          const title = document.createElement('span');
          title.className = 'task-title';
          title.textContent = t.title;

          const meta = document.createElement('span');
          meta.className = 'task-path';
          const path = pathTitle(t);
          meta.textContent = (path ? path + ' · ' : '') + (t.dueDate ? formatDateRu(t.dueDate) : 'без срока');

          row.appendChild(title);
          row.appendChild(meta);
          sec.appendChild(row);
        });
      }

      wrap.appendChild(sec);
    });
  }

  // ---------- Строка синхронизации ----------

  function renderSyncBar() {
    const statusEl = $('sync-status');
    if (!statusEl) return;
    if (!PlansApi.hasToken()) {
      statusEl.textContent = '';
      return;
    }
    const auth = PlansApi.getAuth();
    const pending = PlanStore.pendingCount();
    let text;
    if (syncState.offline) {
      text = pending
        ? 'Нет связи с сервером — изменений в очереди: ' + pending + '.'
        : 'Нет связи с сервером — показаны сохранённые данные.';
    } else if (syncState.inProgress) {
      text = pending ? 'Синхронизация… (изменений: ' + pending + ')' : 'Синхронизация…';
    } else if (pending) {
      text = 'Несинхронизированных изменений: ' + pending + '.';
    } else {
      const time = shortTime(PlanStore.lastSyncAt() || '');
      text = 'Синхронизировано' + (time ? ' в ' + time : '');
    }
    statusEl.textContent = (auth && auth.username ? auth.username + ' · ' : '') + text;
    const btn = $('btn-sync');
    if (btn) btn.disabled = syncState.inProgress;
  }

  function renderAll() {
    renderTree();
    renderCurrentTasks();
    renderSyncBar();
    refreshEditor();
  }

  // ---------- Синхронизация с сервером ----------

  function scheduleSync() {
    if (!PlansApi.hasToken()) return;
    if (syncState.debounceTimer) clearTimeout(syncState.debounceTimer);
    syncState.debounceTimer = setTimeout(function () {
      syncState.debounceTimer = null;
      runSync();
    }, SYNC_DEBOUNCE_MS);
  }

  function startPeriodic() {
    if (syncState.periodTimer) return;
    syncState.periodTimer = setInterval(function () {
      if (PlansApi.hasToken() && document.visibilityState === 'visible' && !syncState.inProgress) {
        runSync();
      }
    }, SYNC_PERIOD_MS);
  }

  function stopPeriodic() {
    if (syncState.periodTimer) {
      clearInterval(syncState.periodTimer);
      syncState.periodTimer = null;
    }
  }

  async function runSync(opts) {
    const fromUser = !!(opts && opts.fromUser);
    if (!PlansApi.hasToken()) {
      if (fromUser) showNotice('Сначала войдите.');
      return;
    }
    if (syncState.inProgress) {
      syncState.rerunNeeded = true; // догоним сразу после текущего прогона
      return;
    }
    syncState.inProgress = true;
    syncState.offline = false;
    renderSyncBar();
    try {
      // Проигрывание очереди: до 3 прогонов (правки, случившиеся во время
      // синхронизации, попадут в следующий)
      let rounds = 0;
      while (rounds < 3 && PlanStore.pendingCount() > 0 && PlansApi.hasToken()) {
        rounds += 1;
        const ops = PlanStore.pendingOps();  // снимок очереди
        const idMap = Object.create(null);   // локальный id -> серверный UUID
        for (const op of ops) {
          if (!PlansApi.hasToken()) break;   // 401 внутри replayOp
          if (!PlanStore.opBySeq(op.seq)) continue; // операцию сняли (удаление поддерева)
          await replayOp(op, idMap);
        }
      }
      // Каноничное состояние сервера (keepPendingCreates: локальные узлы,
      // ещё не попавшие на сервер, не исчезают из дерева)
      if (PlansApi.hasToken()) {
        const data = await PlansApi.fetchPlans();
        PlanStore.replaceAll(data.nodes, { keepQueue: true, keepPendingCreates: true });
        PlanStore.setSyncTime(data.serverTime);
        syncState.offline = false;
        if (fromUser) showNotice('Синхронизировано.');
      }
    } catch (err) {
      syncState.offline = true;
      if (err && err.name === 'ApiError' && err.status === 401) {
        PlansApi.clearAuth();
        stopPeriodic();
        showLogin('Сессия истекла. Войдите заново.');
      } else if (fromUser) {
        showNotice(err && err.message ? err.message : 'Нет связи с сервером.');
      }
    } finally {
      syncState.inProgress = false;
      renderSyncBar();
      if (syncState.rerunNeeded) {
        syncState.rerunNeeded = false;
        scheduleSync();
      }
    }
  }

  /** parentId из очереди переводится через карту локальных id. */
  function translateParents(payload, idMap) {
    if (payload && payload.parentId && idMap[payload.parentId]) {
      payload.parentId = idMap[payload.parentId];
    }
    return payload;
  }

  async function replayOp(op, idMap) {
    if (op.type === 'create') {
      const payload = translateParents(Object.assign({}, op.payload), idMap);
      let serverNode;
      try {
        serverNode = await PlansApi.createNode(payload);
      } catch (err) {
        return handleOpError(op, err);
      }
      // Локальный id -> серверный UUID: узел, его дети и остальные операции
      PlanStore.remapLocalId(op.nodeId, serverNode.id);
      idMap[op.nodeId] = serverNode.id;
      PlanStore.applyServerNode(serverNode);
      afterOpSettled(op, serverNode, payload);
      return;
    }

    if (op.type === 'update') {
      const live = PlanStore.opBySeq(op.seq);
      if (!live) return; // операцию сняли во время ожидания
      const payload = translateParents(Object.assign({}, live.payload), idMap);
      const base = live.baseUpdatedAt || op.baseUpdatedAt;
      let serverNode;
      try {
        serverNode = await PlansApi.updateNode(op.nodeId, Object.assign({}, payload, { updatedAt: base }));
      } catch (err) {
        if (err && err.name === 'ApiError' && err.status === 409 && err.serverNode) {
          // Конфликт версии: локальные правки считаем более свежими и
          // накладываем поверх серверной версии узла (ребейз)
          try {
            serverNode = await PlansApi.updateNode(op.nodeId, Object.assign({}, payload, { updatedAt: err.serverNode.updatedAt }));
            showNotice('Конфликт версии: локальные изменения сохранены поверх серверных.');
          } catch (err2) {
            return handleOpError(op, err2);
          }
        } else {
          return handleOpError(op, err);
        }
      }
      afterOpSettled(op, serverNode, payload, live);
      return;
    }

    if (op.type === 'delete') {
      try {
        await PlansApi.deleteNode(op.nodeId);
      } catch (err) {
        if (err && err.name === 'ApiError' && err.status === 404) {
          // на сервере узла уже нет — удаление считаем выполненным
        } else {
          return handleOpError(op, err);
        }
      }
      PlanStore.dropOpBySeq(op.seq);
      renderSyncBar();
    }
  }

  /**
   * Операция дошла до сервера. Если во время запроса узел правили снова
   * (live.payload разросся) — операция остаётся с новой базой-версией,
   * иначе снимается с очереди.
   */
  function afterOpSettled(op, serverNode, sentPayload, liveOp) {
    const live = (liveOp !== undefined) ? liveOp : PlanStore.opBySeq(op.seq);
    if (!live) return; // операцию уже сняли (например, удалением поддерева)
    const unchanged = JSON.stringify(live.payload || null) === JSON.stringify(sentPayload || null);
    if (unchanged) {
      PlanStore.dropOpBySeq(op.seq);
    } else {
      PlanStore.setOpBase(op.seq, serverNode.updatedAt);
      if (live.type === 'create') {
        // Узел уже существует на сервере — превращаем create в update
        PlanStore.convertCreateToUpdate(op.seq, serverNode.updatedAt);
      }
    }
    renderSyncBar();
  }

  function handleOpError(op, err) {
    const isApi = err && err.name === 'ApiError';
    if (!isApi || err.status === 0) throw err; // сеть — прерываем весь прогон
    if (err.status === 401) throw err;         // токен истёк — покажет вход

    if (err.status === 404 && op.type === 'update') {
      // Узел удалён на сервере другим устройством — убираем и локально
      PlanStore.removeNodeLocally(op.nodeId);
      PlanStore.dropOpBySeq(op.seq);
      showNotice('Узел удалён на сервере — локальная копия тоже убрана.');
      renderSyncBar();
      return;
    }
    if (err.status === 404) { // delete уже не нужен
      PlanStore.dropOpBySeq(op.seq);
      renderSyncBar();
      return;
    }
    if (err.status === 409 || err.status === 422) {
      // Сервер отклонил операцию: снимаем её и локальный узел,
      // финальный GET подтянет каноничное состояние сервера
      PlanStore.removeNodeLocally(op.nodeId);
      PlanStore.dropOpBySeq(op.seq);
      showNotice('Сервер отклонил изменение: ' + err.message);
      renderSyncBar();
      return;
    }
    throw err; // 429/5xx — повторим на следующей синхронизации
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
    if (syncState.debounceTimer) {
      clearTimeout(syncState.debounceTimer);
      syncState.debounceTimer = null;
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.hidden = true;
    const btn = $('login-submit');
    btn.disabled = true;
    btn.textContent = 'Входим…';
    try {
      await PlansApi.login(
        $('login-username').value.trim(),
        $('login-password').value,
        $('login-remember').checked
      );
      // Локальный кэш (демо-данные, офлайн-правки прошлой сессии) сбрасываем:
      // после входа дерево берётся с сервера
      PlanStore.resetForLogin();
      showApp();
      renderAll();
      startPeriodic();
      runSync(); // свежее дерево с сервера
    } catch (err) {
      errEl.hidden = false;
      if (err && err.name === 'ApiError') {
        errEl.textContent = err.status === 401
          ? 'Неверное имя пользователя или пароль.'
          : err.message;
      } else {
        errEl.textContent = 'Не удалось войти: ' + ((err && err.message) || 'неизвестная ошибка');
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
    stopPeriodic();
    PlanStore.resetForLogin();
    showLogin();
  }

  // ---------- Обработчики ----------

  function parentForNewNode() {
    const target = selectedId ? byId(selectedId) : null;
    if (!target) {
      showNotice('Сначала выберите раздел или направление в дереве.');
      return null;
    }
    // Задача — лист: новая задача пойдёт в её ветку
    const parentId = target.kind === 'task' ? target.parentId : target.id;
    if (!parentId) {
      showNotice('Не найден родительский узел.');
      return null;
    }
    return parentId;
  }

  function saveCurrent() {
    if (!selectedId) return;
    const node = byId(selectedId);
    if (!node) return;
    try {
      PlanStore.updateNode(selectedId, {
        title: $('field-title').value,
        status: $('field-status').value,
        dueDate: $('field-due').value || null,
        remindAt: $('field-remind').value || null
      });
      showNotice('Сохранено.');
      scheduleSync();
    } catch (err) {
      showNotice(err.message || 'Не удалось сохранить.');
    }
  }

  function deleteCurrent() {
    const node = selectedId ? byId(selectedId) : null;
    if (!node) return;
    if (node.kind === 'root') {
      showNotice('Корневой раздел удалить нельзя.');
      return;
    }
    if (!window.confirm('Удалить «' + node.title + '»? Вложенные узлы будут удалены вместе с ним.')) return;
    try {
      const res = PlanStore.deleteNode(node.id);
      showNotice('Удалено узлов: ' + res.removed + '.');
      scheduleSync();
    } catch (err) {
      showNotice(err.message || 'Не удалось удалить.');
    }
  }

  function bindEvents() {
    $('btn-save').addEventListener('click', saveCurrent);
    $('btn-delete').addEventListener('click', deleteCurrent);
    $('btn-sync').addEventListener('click', function () { runSync({ fromUser: true }); });
    $('btn-logout').addEventListener('click', handleLogout);

    // Enter в полях редактора = «Сохранить» (иначе форма перезагрузила бы страницу)
    $('editor-form').addEventListener('submit', function (e) {
      e.preventDefault();
      saveCurrent();
    });

    $('tree-add-task').addEventListener('click', function () {
      const parentId = parentForNewNode();
      if (!parentId) return;
      try {
        const node = PlanStore.createNode({ parentId: parentId, kind: 'task', title: 'Новая задача' });
        expanded.add(parentId);
        saveUi();
        selectNode(node.id);
        showNotice('Задача добавлена.');
        scheduleSync();
      } catch (err) {
        showNotice(err.message || 'Не удалось создать задачу.');
      }
    });

    $('tree-add-branch').addEventListener('click', function () {
      const parentId = parentForNewNode();
      if (!parentId) return;
      try {
        const node = PlanStore.createNode({ parentId: parentId, kind: 'branch', title: 'Новое направление' });
        expanded.add(parentId);
        saveUi();
        selectNode(node.id);
        showNotice('Направление добавлено.');
        scheduleSync();
      } catch (err) {
        showNotice(err.message || 'Не удалось создать направление.');
      }
    });

    $('tree-toggle').addEventListener('click', function () {
      $('tree-panel').classList.toggle('is-drawer-open');
    });

    $('login-form').addEventListener('submit', handleLogin);
  }

  // ==================== Инициализация ====================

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

    bindEvents();

    // Восстановление связи после обрыва
    window.addEventListener('online', function () {
      if (PlansApi.hasToken()) runSync();
    });

    if (PlansApi.hasToken()) {
      showApp();
      if (!selectedId || !PlanStore.byId(selectedId)) selectedId = null;
      renderAll();
      startPeriodic();
      runSync(); // свежее дерево + дозагрузка офлайн-очереди
    } else {
      showLogin();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
