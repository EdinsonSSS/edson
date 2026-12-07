(function (global) {
  'use strict';

  /**
   * PlansSync — синхронизация очереди PlanStore с сервером: очередь
   * операций играется по порядку (create -> remapLocalId), затем финальный
   * GET /plans канонизирует дерево; 409 — ребейз поверх серверной версии;
   * офлайн всё работает локально, очередь уйдёт позже (при online — сразу,
   * иначе фоновый прогон раз в минуту). Механика этапа 4.
   * Импорт JSON (правка 7.12.2026): перед прогоном очереди create-операции
   * с серверными id сверяются с сервером (reconcileImportedCreates), чтобы
   * импорт файла с другого устройства не создал дубликатов существующих
   * узлов; markOffline показывает потерю связи в плашке сразу.
   */

  const SYNC_DEBOUNCE_MS = 1500; // пауза после правки перед отправкой
  const SYNC_PERIOD_MS = 60000;  // фоновое обновление дерева

  const state = {
    inProgress: false,
    rerunNeeded: false,
    offline: false,
    debounceTimer: null,
    periodTimer: null
  };

  let ctx = null; // { notify, showLogin } — задаётся из app.js
  const $ = (id) => document.getElementById(id);

  function init(context) {
    ctx = context;
  }

  // ---------- Строка синхронизации ----------

  /** '2026-12-04T06:38:13Z' -> '10:38' в местном времени браузера. */
  function shortTime(stamp) {
    const d = new Date(stamp);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function renderBar() {
    const statusEl = $('sync-status');
    if (!statusEl) return;
    const bar = document.getElementById('sync-bar');
    if (!PlansApi.hasToken()) {
      statusEl.textContent = '';
      if (bar) bar.hidden = true; // без входа плашка в меню не показывается
      return;
    }
    if (bar) bar.hidden = false;
    const auth = PlansApi.getAuth();
    const prefix = auth && auth.username ? auth.username + ' · ' : '';
    statusEl.textContent = prefix + barText();
    const btn = $('btn-sync');
    if (btn) btn.disabled = state.inProgress;
  }

  function barText() {
    const pending = PlanStore.pendingCount();
    if (state.offline) {
      return pending
        ? 'Нет связи с сервером — изменений в очереди: ' + pending + '.'
        : 'Нет связи с сервером — показаны сохранённые данные.';
    }
    if (state.inProgress) {
      return pending ? 'Синхронизация… (изменений: ' + pending + ')' : 'Синхронизация…';
    }
    if (pending) {
      return 'Несинхронизированных изменений: ' + pending + '.';
    }
    const time = shortTime(PlanStore.lastSyncAt() || '');
    return 'Синхронизировано' + (time ? ' в ' + time : '');
  }

  // ---------- Запуски ----------

  function cancelDebounce() {
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
  }

  function scheduleSync() {
    if (!PlansApi.hasToken()) return;
    cancelDebounce();
    state.debounceTimer = setTimeout(function () {
      state.debounceTimer = null;
      runSync();
    }, SYNC_DEBOUNCE_MS);
  }

  function startPeriodic() {
    if (state.periodTimer) return;
    state.periodTimer = setInterval(function () {
      if (PlansApi.hasToken() && document.visibilityState === 'visible' && !state.inProgress) {
        runSync();
      }
    }, SYNC_PERIOD_MS);
  }

  function stopPeriodic() {
    if (state.periodTimer) {
      clearInterval(state.periodTimer);
      state.periodTimer = null;
    }
  }

  /** Браузер сообщил о потере сети — честный статус в плашке без прогона. */
  function markOffline() {
    if (state.inProgress) return;
    state.offline = true;
    renderBar();
  }

  /**
   * Импорт JSON (правка 7.12.2026): create-операции с серверными id (UUID)
   * могли прийти из импорта файла другого устройства. Перед прогоном очереди
   * сверяем их с сервером: узел уже существует — дубликат не создаём,
   * операция превращается в update (или снимается, если серверная версия
   * новее импортированной); не существует — остаётся create, сервер выдаст
   * новый UUID и клиент перемапит id как у обычных офлайн-созданий.
   */
  async function reconcileImportedCreates() {
    if (!PlansApi.hasToken()) return;
    const pending = PlanStore.pendingOps().filter(function (op) {
      return op.type === 'create' && PlanStore.isServerId(op.nodeId);
    });
    if (!pending.length) return; // обычные офлайн-правки — сверка не нужна
    const data = await PlansApi.fetchPlans();
    const onServer = {};
    (Array.isArray(data.nodes) ? data.nodes : []).forEach(function (n) {
      if (n && n.id) onServer[n.id] = n;
    });
    pending.forEach(function (op) {
      const serverNode = onServer[op.nodeId];
      if (!serverNode) return;                 // узла нет — обычное создание
      const local = PlanStore.byId(op.nodeId);
      const localU = (local && local.updatedAt) || '';
      const serverU = serverNode.updatedAt || '';
      if (localU < serverU) {
        PlanStore.dropOpBySeq(op.seq);         // серверная версия новее — берём её
      } else {
        PlanStore.convertCreateToUpdate(op.seq, serverNode.updatedAt);
      }
    });
  }

  async function runSync(opts) {
    const fromUser = !!(opts && opts.fromUser);
    if (!PlansApi.hasToken()) {
      if (fromUser) ctx.notify('Сначала войдите.');
      return;
    }
    if (state.inProgress) {
      state.rerunNeeded = true; // догоним сразу после текущего прогона
      return;
    }
    state.inProgress = true;
    state.offline = false;
    renderBar();
    try {
      await reconcileImportedCreates(); // импорт: не создавать дубликаты
      await playQueue();
      // Каноничное состояние сервера (keepPendingCreates: локальные узлы,
      // ещё не попавшие на сервер, не исчезают из дерева)
      if (PlansApi.hasToken()) {
        const data = await PlansApi.fetchPlans();
        const nodes = Array.isArray(data.nodes) ? data.nodes : [];
        // Поле note (описание) считается поддержанным, только если сервер
        // вернул его у всех узлов; первый перевод флага в true ставит в
        // очередь note-обновления известных узлов (см. PlanStore)
        if (nodes.length) {
          PlanStore.setServerNoteSupport(nodes.every(function (n) {
            return n && typeof n === 'object' && 'note' in n;
          }));
        }
        PlanStore.replaceAll(nodes, { keepQueue: true, keepPendingCreates: true });
        PlanStore.setSyncTime(data.serverTime);
        state.offline = false;
        if (fromUser) ctx.notify('Синхронизировано.');
      }
    } catch (err) {
      handleSyncError(err, fromUser);
    } finally {
      state.inProgress = false;
      renderBar();
      if (state.rerunNeeded) {
        state.rerunNeeded = false;
        scheduleSync();
      }
    }
  }

  /** Проигрывание очереди: до 3 прогонов (правки во время синхронизации — в следующий). */
  async function playQueue() {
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
  }

  function handleSyncError(err, fromUser) {
    state.offline = true;
    if (err && err.name === 'ApiError' && err.status === 401) {
      PlansApi.clearAuth();
      stopPeriodic();
      ctx.showLogin('Сессия истекла. Войдите заново.');
    } else if (fromUser) {
      ctx.notify(err && err.message ? err.message : 'Нет связи с сервером.');
    }
  }

  // ---------- Проигрывание операций ----------

  /** parentId из очереди переводится через карту локальных id. */
  function translateParents(payload, idMap) {
    if (payload && payload.parentId && idMap[payload.parentId]) {
      payload.parentId = idMap[payload.parentId];
    }
    return payload;
  }

  async function replayOp(op, idMap) {
    if (op.type === 'create') return replayCreate(op, idMap);
    if (op.type === 'update') return replayUpdate(op, idMap);
    if (op.type === 'delete') return replayDelete(op);
  }

  /** Сервер отклонил 422 из-за note: отключаем поддержку, снимаем поле. */
  function isNoteRejection(err, payload) {
    return !!(err && err.name === 'ApiError' && err.status === 422 &&
      payload && 'note' in payload && PlanStore.serverNoteSupport());
  }

  function disableNoteSupport() {
    PlanStore.setServerNoteSupport(false);
    ctx.notify('Сервер не принял описание — оно останется только в этом браузере.');
  }

  async function replayCreate(op, idMap) {
    const payload = translateParents(Object.assign({}, op.payload), idMap);
    let serverNode;
    try {
      serverNode = await PlansApi.createNode(payload);
    } catch (err) {
      if (isNoteRejection(err, payload)) {
        disableNoteSupport();
        delete op.payload.note;
        delete payload.note;
        try {
          serverNode = await PlansApi.createNode(payload); // повтор без note
        } catch (err2) {
          return handleOpError(op, err2);
        }
      } else {
        return handleOpError(op, err);
      }
    }
    // Локальный id -> серверный UUID: узел, его дети и остальные операции
    PlanStore.remapLocalId(op.nodeId, serverNode.id);
    idMap[op.nodeId] = serverNode.id;
    PlanStore.applyServerNode(serverNode);
    afterOpSettled(op, serverNode, payload);
  }

  async function replayUpdate(op, idMap) {
    const live = PlanStore.opBySeq(op.seq);
    if (!live) return; // операцию сняли во время ожидания
    const payload = translateParents(Object.assign({}, live.payload), idMap);
    const base = live.baseUpdatedAt || op.baseUpdatedAt;
    let serverNode;
    try {
      serverNode = await PlansApi.updateNode(op.nodeId, Object.assign({}, payload, { updatedAt: base }));
    } catch (err) {
      if (isNoteRejection(err, payload)) {
        disableNoteSupport();
        delete live.payload.note; // и в живой операции очереди тоже
        delete payload.note;
        try {
          serverNode = await PlansApi.updateNode(op.nodeId, Object.assign({}, payload, { updatedAt: base }));
        } catch (err2) {
          return handleOpError(op, err2);
        }
      } else {
        return replayUpdateConflict(op, payload, err);
      }
    }
    afterOpSettled(op, serverNode, payload, live);
  }

  /** Конфликт версии: локальные правки считаем свежее — ребейз поверх серверной версии. */
  async function replayUpdateConflict(op, payload, err) {
    if (!(err && err.name === 'ApiError' && err.status === 409 && err.serverNode)) {
      return handleOpError(op, err);
    }
    let serverNode;
    try {
      serverNode = await PlansApi.updateNode(op.nodeId, Object.assign({}, payload, { updatedAt: err.serverNode.updatedAt }));
      ctx.notify('Конфликт версии: локальные изменения сохранены поверх серверных.');
    } catch (err2) {
      return handleOpError(op, err2);
    }
    afterOpSettled(op, serverNode, payload);
  }

  async function replayDelete(op) {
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
    renderBar();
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
    renderBar();
  }

  function handleOpError(op, err) {
    const isApi = err && err.name === 'ApiError';
    if (!isApi || err.status === 0) throw err; // сеть — прерываем весь прогон
    if (err.status === 401) throw err;         // токен истёк — покажет вход
    if (err.status === 404 && op.type === 'update') return handleVanished(op);
    if (err.status === 404) {                  // delete уже не нужен
      PlanStore.dropOpBySeq(op.seq);
      renderBar();
      return;
    }
    if (err.status === 409 || err.status === 422) return handleRejected(op, err);
    throw err; // 429/5xx — повторим на следующей синхронизации
  }

  /** Узел удалён на сервере другим устройством — убираем и локально. */
  function handleVanished(op) {
    PlanStore.removeNodeLocally(op.nodeId);
    PlanStore.dropOpBySeq(op.seq);
    ctx.notify('Узел удалён на сервере — локальная копия тоже убрана.');
    renderBar();
  }

  /** Сервер отклонил операцию: снимаем её и локальный узел, GET вернёт канон. */
  function handleRejected(op, err) {
    PlanStore.removeNodeLocally(op.nodeId);
    PlanStore.dropOpBySeq(op.seq);
    ctx.notify('Сервер отклонил изменение: ' + err.message);
    renderBar();
  }

  global.PlansSync = {
    init: init,
    scheduleSync: scheduleSync,
    cancelDebounce: cancelDebounce,
    runSync: runSync,
    startPeriodic: startPeriodic,
    stopPeriodic: stopPeriodic,
    renderBar: renderBar,
    markOffline: markOffline,
    reconcileImportedCreates: reconcileImportedCreates
  };
})(typeof window !== 'undefined' ? window : globalThis);
