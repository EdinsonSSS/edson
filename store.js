(function (global) {
  'use strict';

  /**
   * PlanStore — клиентское хранилище дерева планов (этапы 2 и 4).
   *
   * - Держит узлы в памяти и кэширует их в localStorage: страница открывается
   *   мгновенно с последними данными даже без сети.
   * - Любое изменение применяется локально сразу и ставится в очередь операций
   *   (create/update/delete); sync-механика в app.js (этап 4) проигрывает
   *   очередь на сервере и затем подтягивает каноничное дерево.
   * - Валидация повторяет правила сервера (edson-api/src/plans.php):
   *   задачи — листья, корни нельзя удалять и перемещать,
   *   dueDate/remindAt — только задачам, заголовок до 255 символов.
   * - note (описание) — правка от 6.12.2026: пока сервер не подтвердил
   *   поддержку поля (GET /plans возвращает note у узлов), описание
   *   живёт только локально и в очередь не попадает; после первого
   *   подтверждения setServerNoteSupport(true) ставит в очередь
   *   note-обновления уже известных узлов. Если сервер вдруг отклонит
   *   note с 422, sync.js откатывает поддержку и правка остаётся локальной.
   * - Методы для синхронизации: opBySeq/dropOpBySeq/setOpBase/
   *   convertCreateToUpdate (живые операции очереди), remapLocalId
   *   (локальный id -> серверный UUID), applyServerNode, removeNodeLocally,
   *   replaceAll({keepPendingCreates}), resetForLogin.
   * - importNodes (правка 7.12.2026) — объединение JSON-файла (PlansIO)
   *   с деревом: узел с тем же id обновляется, только если версия из файла
   *   свежее; новые узлы ставятся в очередь create (родители раньше детей);
   *   isServerId отличает серверные UUID от локальных/seed-идентификаторов.
   * - Файл не зависит от DOM — можно тестировать в Node.
   *
   * Согласованность вкладок через событие «storage» сознательно не делается:
   * портал персональный, вкладка одна; добавим при необходимости позже.
   */

  var STATE_KEY = 'plans.state.v1';
  var QUEUE_KEY = 'plans.queue.v1';

  var STATUSES = ['active', 'done'];
  var CREATE_KINDS = ['branch', 'task']; // корни заданы заранее, создавать нельзя
  var NOTE_MAX = 5000;                   // «Описание» узла, символы
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var REMIND_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

  var state = { nodes: [], synced: false, seeded: false, lastSyncAt: null };
  var queue = { seq: 0, ops: [] };
  var listeners = [];
  var noteSupport = false; // сервер подтверждил поле note в GET /plans

  // ---------- Утилиты ----------

  function pad(n, w) {
    var s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  /** Штамп в формате сервера: 'YYYY-MM-DD HH:MM:SS.mmm' (локальное время браузера). */
  function nowStamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2) +
      ' ' + pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2) +
      '.' + pad(d.getMilliseconds(), 3);
  }

  /** Случайные байты в hex — для временных id создаваемых офлайн узлов. */
  function randomHex(byteCount) {
    var out = '';
    var i;
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var bytes = new Uint8Array(byteCount);
      global.crypto.getRandomValues(bytes);
      for (i = 0; i < byteCount; i++) out += ('0' + bytes[i].toString(16)).slice(-2);
      return out;
    }
    for (i = 0; i < byteCount * 2; i++) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  function clone(node) {
    var c = {};
    for (var k in node) {
      if (Object.prototype.hasOwnProperty.call(node, k)) c[k] = node[k];
    }
    return c;
  }

  function getStorage() {
    try {
      return global.localStorage || null;
    } catch (e) {
      return null; // приватный режим и т.п. — работаем только в памяти
    }
  }

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    throw err;
  }

  function dateStr(offsetDays) {
    var d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2);
  }

  function isRealDate(value) {
    var p = value.split('-');
    var y = +p[0], m = +p[1], d = +p[2];
    if (m < 1 || m > 12 || d < 1) return false;
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  // ---------- Валидация (зеркало src/plans.php) ----------

  function checkTitle(raw) {
    var title = String(raw === null || raw === undefined ? '' : raw).trim();
    if (title === '' || title.length > 255) {
      fail('validation', 'Заголовок обязателен, до 255 символов.');
    }
    return title;
  }

  function checkStatus(raw) {
    var status = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
    if (STATUSES.indexOf(status) < 0) {
      fail('validation', 'status должен быть active или done.');
    }
    return status;
  }

  /** null/'' — очистка (разрешена всем); непустое значение — только задачам. */
  function checkDueDate(raw, kind) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return null;
    if (kind !== 'task') fail('validation', 'Дата исполнения задаётся только задачам.');
    var value = String(raw).trim();
    if (!DATE_RE.test(value) || !isRealDate(value)) {
      fail('validation', 'dueDate должен быть датой в формате YYYY-MM-DD.');
    }
    return value;
  }

  function checkRemindAt(raw, kind) {
    if (raw === null || raw === undefined || String(raw).trim() === '') return null;
    if (kind !== 'task') fail('validation', 'Напоминание задаётся только задачам.');
    var value = String(raw).trim().replace(' ', 'T');
    if (!REMIND_RE.test(value)) {
      fail('validation', 'remindAt должен быть в формате YYYY-MM-DDTHH:MM.');
    }
    var hh = +value.slice(11, 13);
    var mm = +value.slice(14, 16);
    if (hh > 23 || mm > 59) {
      fail('validation', 'remindAt должен быть в формате YYYY-MM-DDTHH:MM.');
    }
    return value.slice(0, 16);
  }

  /** Описание узла: переносы строк сохраняются; пустое/пробельное — null. */
  function checkNote(raw) {
    if (raw === null || raw === undefined) return null;
    var value = String(raw).replace(/\r\n/g, '\n').trim();
    if (value === '') return null;
    if (value.length > NOTE_MAX) {
      fail('validation', 'Описание — до ' + NOTE_MAX + ' символов.');
    }
    return value;
  }

  // ---------- Поиск по дереву ----------

  function findNode(id) {
    for (var i = 0; i < state.nodes.length; i++) {
      if (state.nodes[i].id === id) return state.nodes[i];
    }
    return null;
  }

  function childrenOf(parentId) {
    return state.nodes
      .filter(function (n) { return n.parentId === parentId; })
      .sort(function (a, b) {
        return (a.sortOrder - b.sortOrder) || a.title.localeCompare(b.title, 'ru');
      });
  }

  function descendantIds(rootId) {
    var out = [];
    var stack = [rootId];
    while (stack.length) {
      var cur = stack.pop();
      state.nodes.forEach(function (n) {
        if (n.parentId === cur) {
          out.push(n.id);
          stack.push(n.id);
        }
      });
    }
    return out;
  }

  // Автостатус разделов и направлений (правка 10.12.2026): статус branch/root
  // вычисляется из задач поддерева и вручную не меняется. «Готово» — только
  // когда есть хоть одна задача и все выполнены; пустое направление и
  // поддерево с незавершёнными задачами — «в работе».
  function effectiveStatus(id) {
    var node = findNode(id);
    if (!node) return 'active';
    if (node.kind === 'task') return node.status === 'done' ? 'done' : 'active';
    var total = 0;
    var done = 0;
    descendantIds(id).forEach(function (did) {
      var n = findNode(did);
      if (n && n.kind === 'task') {
        total += 1;
        if (n.status === 'done') done += 1;
      }
    });
    return (total > 0 && done === total) ? 'done' : 'active';
  }

  function nextSortOrder(parentId) {
    var max = -1;
    state.nodes.forEach(function (n) {
      if (n.parentId === parentId && n.sortOrder > max) max = n.sortOrder;
    });
    return max + 1;
  }

  // ---------- Очередь операций ----------

  function insertOp(type, nodeId, payload, baseUpdatedAt) {
    queue.seq += 1;
    queue.ops.push({
      seq: queue.seq,
      type: type,
      nodeId: nodeId,
      payload: payload || null,
      baseUpdatedAt: baseUpdatedAt || null,
      queuedAt: nowStamp()
    });
  }

  function findOpIndex(nodeId) {
    for (var i = 0; i < queue.ops.length; i++) {
      if (queue.ops[i].nodeId === nodeId) return i;
    }
    return -1;
  }

  function findOpIndexBySeq(seq) {
    for (var i = 0; i < queue.ops.length; i++) {
      if (queue.ops[i].seq === seq) return i;
    }
    return -1;
  }

  function dropOpsFor(nodeIds) {
    var set = {};
    nodeIds.forEach(function (id) { set[id] = true; });
    queue.ops = queue.ops.filter(function (op) { return !set[op.nodeId]; });
  }

  /** Полезная нагрузка create/update для сервера; note — только при поддержке. */
  function nodeServerPayload(node) {
    var payload = {
      parentId: node.parentId,
      kind: node.kind,
      title: node.title,
      status: node.status,
      dueDate: node.dueDate,
      remindAt: node.remindAt,
      sortOrder: node.sortOrder
    };
    if (noteSupport) payload.note = node.note || null;
    return payload;
  }

  function queueCreate(node) {
    if (findOpIndex(node.id) >= 0) return; // операция на этот узел уже в очереди
    insertOp('create', node.id, nodeServerPayload(node));
  }

  /**
   * Сжатие очереди: серия изменений узла превращается в одну операцию
   * с объединённым набором полей. baseUpdatedAt остаётся от первой
   * операции в серии — это версия, которую знает сервер.
   */
  function queueUpdate(node, patch, baseUpdatedAt) {
    var idx = findOpIndex(node.id);
    var existing = idx >= 0 ? queue.ops[idx] : null;
    if (existing && existing.type === 'create') {
      // узел ещё не существует на сервере — дополняем полезную нагрузку создания
      Object.assign(existing.payload, patch);
      existing.queuedAt = nowStamp();
      return;
    }
    if (existing && existing.type === 'update') {
      Object.assign(existing.payload, patch);
      existing.queuedAt = nowStamp();
      return;
    }
    insertOp('update', node.id, patch, baseUpdatedAt);
  }

  /**
   * Существует ли узел на сервере: id — настоящий UUID (серверные),
   * и для него в очереди не висит несброшенная create-операция.
   * Демо-узлы (seed) и узлы с префиксом local- серверу неизвестны.
   */
  function nodeOnServer(id) {
    if (!UUID_RE.test(id)) return false;
    var idx = findOpIndex(id);
    if (idx >= 0 && queue.ops[idx].type === 'create') return false;
    return true;
  }

  function queueDelete(node, subtree) {
    subtree = subtree || [node.id].concat(descendantIds(node.id));
    // Операции по всему поддереву больше не имеют смысла:
    // сервер удалит существующих детей каскадом вместе с узлом
    dropOpsFor(subtree);
    if (nodeOnServer(node.id)) {
      insertOp('delete', node.id, null, null);
    }
    // Если узел существовал только локально — на сервере его нет, удалять нечего
  }

  // ---------- Хранение ----------

  function persist() {
    var storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(STATE_KEY, JSON.stringify({
        nodes: state.nodes,
        synced: state.synced,
        lastSyncAt: state.lastSyncAt
      }));
      storage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } catch (e) {
      if (global.console && global.console.warn) {
        global.console.warn('[PlanStore] localStorage недоступен, данные только в памяти:', e && e.message);
      }
    }
  }

  /** Демонстрационный набор при первом запуске (даты — относительно сегодня). */
  function seed() {
    state.seeded = true;
    state.synced = false;
    state.lastSyncAt = null;
    var ts = nowStamp();
    function n(id, parentId, kind, title, sortOrder, dueDate, status) {
      return {
        id: id,
        parentId: parentId,
        kind: kind,
        title: title,
        note: null,
        status: status || 'active',
        dueDate: dueDate || null,
        remindAt: null,
        sortOrder: sortOrder,
        createdAt: ts,
        updatedAt: ts
      };
    }
    state.nodes = [
      n('root-personal', null, 'root', 'Личное', 0),
      n('root-work', null, 'root', 'Работа', 1),
      n('b-garden', 'root-personal', 'branch', 'Огород', 0),
      n('b-finance', 'root-personal', 'branch', 'Финансы', 1),
      n('b-salary', 'root-work', 'branch', 'Зарплата и вклады', 0),
      n('t-seeds', 'b-garden', 'task', 'Купить семена на весну', 0, dateStr(3)),
      n('t-seedlings', 'b-garden', 'task', 'Высадить рассаду', 1, dateStr(-2)),
      n('t-compost', 'b-garden', 'task', 'Приготовить компост', 2, dateStr(-10), 'done'),
      n('t-deposit', 'b-finance', 'task', 'Проверить ставки по вкладам', 0, dateStr(6)),
      n('t-insurance', 'b-finance', 'task', 'Продлить страховку', 1, null),
      n('t-budget', 'b-salary', 'task', 'Свести бюджет на месяц', 0, dateStr(0)),
      n('t-index', 'b-salary', 'task', 'Обновить таблицу индексации', 1, dateStr(14))
    ];
    queue = { seq: 0, ops: [] };
  }

  function load() {
    state.seeded = false;
    var storage = getStorage();
    var rawState = null;
    var rawQueue = null;
    if (storage) {
      try {
        rawState = storage.getItem(STATE_KEY);
        rawQueue = storage.getItem(QUEUE_KEY);
      } catch (e) { /* ignore */ }
    }
    if (rawState) {
      try {
        var parsed = JSON.parse(rawState);
        if (parsed && Array.isArray(parsed.nodes)) {
          // Кэш старой версии без note/kind — досыпаем значения по умолчанию
          parsed.nodes.forEach(function (n) {
            if (n.note === undefined) n.note = null;
            if (n.kind === undefined && n.id && n.id.indexOf('root-') === 0) n.kind = 'root';
          });
          state.nodes = parsed.nodes;
          state.synced = !!parsed.synced;
          state.lastSyncAt = parsed.lastSyncAt || null;
        } else {
          seed();
        }
      } catch (e) {
        seed(); // повреждённый кэш — начинаем с демо-набора
      }
    } else {
      seed();
    }
    if (rawQueue) {
      try {
        var q = JSON.parse(rawQueue);
        if (q && Array.isArray(q.ops)) {
          queue.ops = q.ops;
          queue.seq = q.seq || q.ops.length;
        }
      } catch (e) {
        queue = { seq: 0, ops: [] };
      }
    }
  }

  // ---------- Публичные операции ----------

  function createNode(opts) {
    opts = opts || {};
    var parentId = opts.parentId;
    if (typeof parentId !== 'string' || parentId === '') {
      fail('validation', 'Укажите parentId: узел должен быть внутри дерева (Личное / Работа или их ветки).');
    }
    var parent = findNode(parentId);
    if (!parent) fail('validation', 'Родительский узел не найден.');
    if (parent.kind === 'task') fail('validation', 'Задачи не могут иметь дочерних узлов.');

    var kind = String(opts.kind || 'task').toLowerCase();
    if (CREATE_KINDS.indexOf(kind) < 0) {
      fail('validation', 'kind должен быть branch или task (корни заданы заранее).');
    }

    var title = checkTitle(opts.title);
    var status = opts.status === undefined ? 'active' : checkStatus(opts.status);
    var dueDate = checkDueDate(opts.dueDate, kind);
    var remindAt = checkRemindAt(opts.remindAt, kind);
    var note = checkNote(opts.note);

    var ts = nowStamp();
    var node = {
      id: 'local-' + randomHex(6),
      parentId: parentId,
      kind: kind,
      title: title,
      note: note,
      status: status,
      dueDate: dueDate,
      remindAt: remindAt,
      sortOrder: opts.sortOrder === undefined ? nextSortOrder(parentId) : Math.max(0, +opts.sortOrder || 0),
      createdAt: ts,
      updatedAt: ts,
      _dirty: true
    };

    state.nodes.push(node);
    queueCreate(node);
    persist();
    notify('create', { node: clone(node) });
    return clone(node);
  }

  function updateNode(id, patch) {
    var node = findNode(id);
    if (!node) fail('not_found', 'Узел не найден.');
    patch = patch || {};
    // Версия, которую знает сервер (для локальных узлов совпадает с локальным штампом)
    var baseUpdatedAt = node.updatedAt;
    var changed = {};      // поля, уходящие на сервер
    var localOnly = false; // правки, которые сервер пока не принимает (note)

    if (patch.parentId !== undefined) {
      var newParent = (patch.parentId === null || patch.parentId === '') ? null : String(patch.parentId);
      if (node.kind === 'root') {
        if (newParent !== null) fail('validation', 'Корневые узлы нельзя перемещать.');
      } else {
        if (newParent === null) fail('validation', 'Узел должен оставаться внутри дерева.');
        if (newParent !== node.parentId) {
          var parent = findNode(newParent);
          if (!parent) fail('validation', 'Родительский узел не найден.');
          if (parent.kind === 'task') fail('validation', 'Задачи не могут иметь дочерних узлов.');
          if (descendantIds(id).indexOf(newParent) >= 0) {
            fail('validation', 'Нельзя переместить узел внутрь собственного потомка.');
          }
          changed.parentId = newParent;
          changed.sortOrder = nextSortOrder(newParent);
        }
      }
    }
    if (patch.title !== undefined) {
      var t = checkTitle(patch.title);
      if (t !== node.title) changed.title = t;
    }
    // Статус вручную — только задачам: у разделов и направлений он
    // вычисляется автоматически из поддерева (правка 10.12.2026),
    // patch.status для них молча игнорируется (и в очередь не попадает).
    if (patch.status !== undefined && node.kind === 'task') {
      var s = checkStatus(patch.status);
      if (s !== node.status) changed.status = s;
    }
    if (patch.dueDate !== undefined) {
      var d = checkDueDate(patch.dueDate, node.kind);
      if (d !== node.dueDate) changed.dueDate = d;
    }
    if (patch.remindAt !== undefined) {
      var r = checkRemindAt(patch.remindAt, node.kind);
      if (r !== node.remindAt) changed.remindAt = r;
    }
    // Описание: пока сервер не подтвердил поддержку поля, правка остаётся
    // локальной и очередь операций не трогает (иначе 422 сняло бы узел).
    if (patch.note !== undefined) {
      var nt = checkNote(patch.note);
      if (nt !== node.note) {
        if (noteSupport) {
          changed.note = nt;
        } else {
          node.note = nt;
          localOnly = true;
        }
      }
    }
    if (patch.sortOrder !== undefined && changed.parentId === undefined) {
      var so = Math.max(0, Math.round(+patch.sortOrder || 0));
      if (so !== node.sortOrder) changed.sortOrder = so;
    }

    if (Object.keys(changed).length === 0) {
      if (localOnly) {
        node.updatedAt = nowStamp();
        node._dirty = true;
        persist();
        notify('update', { node: clone(node) });
      }
      return clone(node); // серверных изменений нет — очередь не трогаем
    }

    Object.keys(changed).forEach(function (k) { node[k] = changed[k]; });
    node.updatedAt = nowStamp();
    node._dirty = true;
    queueUpdate(node, changed, baseUpdatedAt);
    persist();
    notify('update', { node: clone(node) });
    return clone(node);
  }

  function deleteNode(id) {
    var node = findNode(id);
    if (!node) fail('not_found', 'Узел не найден.');
    if (node.kind === 'root') fail('validation', 'Корневые узлы удалять нельзя.');

    var subtree = [node.id].concat(descendantIds(node.id));
    var set = {};
    subtree.forEach(function (x) { set[x] = true; });
    state.nodes = state.nodes.filter(function (n) { return !set[n.id]; });

    // Поддерево вычислено ДО удаления узлов — иначе потомков уже не найти
    queueDelete(node, subtree);
    persist();
    notify('delete', { id: node.id, removed: subtree.length });
    return { removed: subtree.length };
  }

  /** Заменить всё дерево данными сервера. */
  function replaceAll(nodes, opts) {
    var keepQueue = !!(opts && opts.keepQueue);
    var keepPendingCreates = !!(opts && opts.keepPendingCreates);

    // Локальные значения узлов: сервер мог ещё не знать поля note/kind —
    // не теряем их при канонизации
    var prev = {};
    state.nodes.forEach(function (n) { prev[n.id] = n; });

    var incoming = (nodes || []).map(function (n) {
      var c = clone(n);
      delete c._dirty;
      if (c.note === undefined) c.note = null;
      if (c.kind === undefined) c.kind = null;
      var old = prev[c.id];
      if (old) {
        if (c.kind === null && old.kind) c.kind = old.kind;
        if (c.note === null && !('note' in n) && old.note) c.note = old.note;
      }
      return c;
    });

    // Узлы, созданные локально и ещё не попавшие на сервер (офлайн-правки
    // или правки во время синхронизации): не теряем их при обновлении с сервера.
    var kept = [];
    if (keepPendingCreates) {
      var serverIds = {};
      incoming.forEach(function (n) { serverIds[n.id] = true; });
      state.nodes.forEach(function (n) {
        if (!serverIds[n.id] && !nodeOnServer(n.id)) kept.push(clone(n));
      });
    }

    state.nodes = incoming.concat(kept);
    state.synced = true;
    state.seeded = false;
    if (!keepQueue) {
      queue = { seq: 0, ops: [] };
    }
    persist();
    notify('replace', { count: state.nodes.length });
  }

  // ---------- Поддержка синхронизации (этап 4, вызывает app.js) ----------

  /**
   * Локальный id -> серверный UUID: меняет id узла и parentId его детей,
   * а также переписывает операции очереди (nodeId и payload.parentId),
   * которые ссылаются на старый id.
   */
  function remapLocalId(oldId, newId) {
    var node = findNode(oldId);
    if (!node) fail('not_found', 'Узел для замены id не найден: ' + oldId);
    node.id = newId;
    state.nodes.forEach(function (n) {
      if (n.parentId === oldId) n.parentId = newId;
    });
    queue.ops.forEach(function (op) {
      if (op.nodeId === oldId) op.nodeId = newId;
      if (op.payload && op.payload.parentId === oldId) op.payload.parentId = newId;
    });
    persist();
    notify('remap', { oldId: oldId, newId: newId });
  }

  /**
   * Вставить/обновить узел каноничными данными сервера
   * (после успешного create/update): поля заменяются целиком,
   * флаг _dirty снимается.
   */
  function applyServerNode(serverNode) {
    var clean = clone(serverNode);
    delete clean._dirty;
    if (clean.note === undefined) clean.note = null;
    if (clean.kind === undefined) clean.kind = null;
    var existing = findNode(clean.id);
    if (existing) {
      // Сервер ещё не знает поле — локальные значения не теряем
      if (clean.kind === null && existing.kind) clean.kind = existing.kind;
      if (clean.note === null && !('note' in serverNode) && existing.note) clean.note = existing.note;
      state.nodes[state.nodes.indexOf(existing)] = clean;
    } else {
      state.nodes.push(clean);
    }
    persist();
    notify('update', { node: clone(clean) });
  }

  /** Убрать узел и его поддерево локально, не трогая очередь (узел исчез с сервера). */
  function removeNodeLocally(id) {
    var node = findNode(id);
    if (!node) return 0;
    var subtree = [id].concat(descendantIds(id));
    var set = {};
    subtree.forEach(function (x) { set[x] = true; });
    state.nodes = state.nodes.filter(function (n) { return !set[n.id]; });
    persist();
    notify('delete', { id: id, removed: subtree.length });
    return subtree.length;
  }

  /**
   * Живая (не копия) операция очереди по seq. Нужна sync-механике:
   * пока PATCH летит по сети, пользователь может править узел снова —
   * queueUpdate объединит правку в ту же операцию, и по live.payload
   * видно, изменилась ли нагрузка во время запроса.
   */
  function opBySeq(seq) {
    var idx = findOpIndexBySeq(seq);
    return idx >= 0 ? queue.ops[idx] : null;
  }

  /** Операция отправлена и нагрузка не менялась в полёте — снять её с очереди. */
  function dropOpBySeq(seq) {
    var idx = findOpIndexBySeq(seq);
    if (idx >= 0) {
      queue.ops.splice(idx, 1);
      persist();
    }
  }

  /**
   * Операция отправлена, но узел правили в полёте: операция остаётся,
   * а её базой для следующей отправки становится свежая версия сервера.
   */
  function setOpBase(seq, updatedAt) {
    var op = opBySeq(seq);
    if (op) {
      op.baseUpdatedAt = updatedAt;
      persist();
    }
  }

  /**
   * Офлайн-узел создан на сервере, но правки продолжали приходить:
   * create превращаем в update, иначе следующий прогон создал бы дубликат.
   */
  function convertCreateToUpdate(seq, baseUpdatedAt) {
    var op = opBySeq(seq);
    if (op && op.type === 'create') {
      op.type = 'update';
      op.baseUpdatedAt = baseUpdatedAt;
      persist();
    }
  }

  /** Сброс локальных данных при выходе: после логина дерево берётся с сервера. */
  function resetForLogin() {
    state.nodes = [];
    state.synced = false;
    state.seeded = false;
    state.lastSyncAt = null;
    queue = { seq: 0, ops: [] };
    persist();
    notify('reset', {});
  }

  /**
   * Вход после офлайна без сети (автоофлайн при белых списках, 7.12.2026):
   * правки, накопленные без входа, переживают логин — остаётся очередь
   * операций и узлы, на которые она ссылается (включая родителей локальных
   * созданий). Остальной кэш сбрасывается: sync после входа доиграет очередь
   * и GET /plans вернёт каноничное дерево. В отличие от resetForLogin
   * (полный сброс при выходе) очередь не трогаем.
   */
  function prepareForLogin() {
    var keep = {};
    queue.ops.forEach(function (op) {
      keep[op.nodeId] = true;
      var pid = op.payload && op.payload.parentId;
      if (pid) keep[pid] = true;
    });
    state.nodes = state.nodes.filter(function (n) { return keep[n.id]; });
    state.synced = false;
    state.seeded = false;
    state.lastSyncAt = null;
    persist();
    notify('reset', {});
  }

  // ---------- Поддержка поля note на сервере (правка 6.12.2026) ----------

  /**
   * sync.js вызывает после каждого GET /plans: note считается поддержанным,
   * только если сервер вернул это поле у ВСЕХ узлов. Первый перевод флага
   * в true ставит в очередь note-обновления уже известных серверу узлов.
   */
  function setServerNoteSupport(supported) {
    supported = !!supported;
    if (supported === noteSupport) return;
    noteSupport = supported;
    if (supported) queuePendingNotes();
  }

  function serverNoteSupport() {
    return noteSupport;
  }

  /** Поставить в очередь описания серверных узлов, которых сервер ещё не видел. */
  function queuePendingNotes() {
    state.nodes.forEach(function (n) {
      if (n.note && nodeOnServer(n.id) && findOpIndex(n.id) < 0) {
        insertOp('update', n.id, { note: n.note }, n.updatedAt);
      }
    });
    persist();
  }

  function setSyncTime(stamp) {
    state.lastSyncAt = stamp || null;
    persist();
  }

  // ---------- Импорт JSON (правка 7.12.2026) ----------

  function strOrNull(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).trim();
    return s === '' ? null : s;
  }

  /**
   * Санитизация узла из файла импорта. Валидаторы те же, что в
   * createNode/updateNode (зеркало сервера); даты у не-задач и слишком
   * длинное описание не бракуют запись, а сбрасываются с предупреждением.
   * Возвращает {node, warnings} или {warning}.
   */
  function sanitizeImported(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { warning: 'пустая запись пропущена' };
    }
    var id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id || id.length > 64) {
      return { warning: 'запись с некорректным id пропущена' };
    }
    var kind = String(raw.kind || '').toLowerCase();
    if (['root', 'branch', 'task'].indexOf(kind) < 0) {
      return { warning: '«' + id + '»: неизвестный тип узла, запись пропущена' };
    }
    var title;
    try {
      title = checkTitle(raw.title);
    } catch (e) {
      return { warning: '«' + id + '»: некорректный заголовок, запись пропущена' };
    }
    var warns = [];
    var status;
    try {
      status = raw.status === undefined ? 'active' : checkStatus(raw.status);
    } catch (e) {
      status = 'active';
      warns.push('«' + title + '»: некорректный статус — оставлен «В работе»');
    }
    var dueDate;
    try {
      dueDate = checkDueDate(raw.dueDate, kind);
    } catch (e) {
      dueDate = null;
      warns.push('«' + title + '»: дата исполнения бывает только у задач — сброшена');
    }
    var remindAt;
    try {
      remindAt = checkRemindAt(raw.remindAt, kind);
    } catch (e) {
      remindAt = null;
      warns.push('«' + title + '»: напоминание бывает только у задач — сброшено');
    }
    var note;
    try {
      note = checkNote(raw.note);
    } catch (e) {
      note = null;
      warns.push('«' + title + '»: описание длиннее ' + NOTE_MAX + ' символов — сброшено');
    }
    return {
      node: {
        id: id,
        parentId: strOrNull(raw.parentId),
        kind: kind,
        title: title,
        note: note,
        status: status,
        dueDate: dueDate,
        remindAt: remindAt,
        sortOrder: Math.max(0, Math.round(+raw.sortOrder || 0)),
        createdAt: strOrNull(raw.createdAt),
        updatedAt: strOrNull(raw.updatedAt)
      },
      warnings: warns
    };
  }

  /**
   * Импорт узлов из JSON-файла (PlansIO). Правила объединения:
   * - узел с таким id уже есть локально: версия из файла применяется,
   *   только если её updatedAt свежее (строки формата сервера сравниваются
   *   лексикографически); правка идёт обычным путём updateNode — в очередь;
   * - корневые разделы (kind 'root') не создаются и не меняются — якоря
   *   дерева; их дети из файла цепляются к первому корню (reattached);
   * - новый узел с несуществующим родителем или родителем-задачей
   *   перецепляется к первому корню;
   * - create-операции ставятся в порядке «родитель раньше ребёнка»,
   *   иначе сервер отклонит ребёнка; циклы в файле разрываются
   *   перецеплением к корню.
   */
  function importNodes(rawNodes) {
    var imported = [];
    var warnings = [];
    (Array.isArray(rawNodes) ? rawNodes : []).forEach(function (raw) {
      var res = sanitizeImported(raw);
      if (res.warning) warnings.push(res.warning);
      if (res.node) {
        imported.push(res.node);
        (res.warnings || []).forEach(function (w) { warnings.push(w); });
      }
    });

    var roots = state.nodes
      .filter(function (n) { return n.kind === 'root'; })
      .sort(function (a, b) {
        return (a.sortOrder - b.sortOrder) || a.title.localeCompare(b.title, 'ru');
      });
    var fallbackRoot = roots.length ? roots[0].id : null;

    var added = 0, updated = 0, skippedRoots = 0, reattached = 0;
    var toAdd = [];
    var byId = {};

    // Карта импортируемых узлов ДО обработки: родитель может идти в файле
    // после ребёнка — порядок записей не должен ломать вложенность
    imported.forEach(function (imp) {
      if (imp.kind !== 'root' && !findNode(imp.id)) byId[imp.id] = imp;
    });

    imported.forEach(function (imp) {
      var local = findNode(imp.id);
      if (local) {
        if (imp.kind === 'root') return; // якоря не трогаем
        if ((imp.updatedAt || '') > (local.updatedAt || '')) {
          updateNode(imp.id, {
            title: imp.title,
            note: imp.note,
            status: imp.status,
            dueDate: imp.dueDate,
            remindAt: imp.remindAt
          });
          updated += 1;
        }
        return;
      }
      if (imp.kind === 'root') {
        skippedRoots += 1; // создать корень нельзя; дети перецепятся ниже
        return;
      }
      var parent = imp.parentId ? findNode(imp.parentId) : null;
      var parentInFile = imp.parentId ? byId[imp.parentId] : null;
      var parentIsTask = (parent && parent.kind === 'task') ||
        (parentInFile && parentInFile.kind === 'task');
      if (parentIsTask || (!parent && !parentInFile)) {
        imp.parentId = fallbackRoot;
        reattached += 1;
      }
      toAdd.push(imp);
    });

    if (!fallbackRoot && toAdd.length) {
      warnings.push('В дереве нет корневых разделов — узлов из файла не добавлено: ' + toAdd.length);
      toAdd = [];
    }

    // Родитель раньше ребёнка: create-операции уходят на сервер по порядку
    while (toAdd.length) {
      var idx = -1;
      for (var i = 0; i < toAdd.length; i++) {
        if (!byId[toAdd[i].parentId]) { idx = i; break; } // родитель локальный
      }
      if (idx < 0) { // цикл в файле — разрываем перецеплением к корню
        warnings.push('В файле циклическая вложенность — оставшиеся узлы перецеплены к корню.');
        toAdd.forEach(function (n) { n.parentId = fallbackRoot; });
        idx = 0;
      }
      var imp = toAdd.splice(idx, 1)[0];
      delete byId[imp.id];
      var ts = nowStamp();
      var node = {
        id: imp.id,
        parentId: imp.parentId,
        kind: imp.kind,
        title: imp.title,
        note: imp.note,
        status: imp.status,
        dueDate: imp.dueDate,
        remindAt: imp.remindAt,
        sortOrder: imp.sortOrder,
        createdAt: imp.createdAt || ts,
        updatedAt: imp.updatedAt || ts,
        _dirty: true
      };
      state.nodes.push(node);
      queueCreate(node);
      added += 1;
    }

    if (added) persist();
    if (added || updated) {
      notify('import', { added: added, updated: updated, pending: queue.ops.length });
    }
    return {
      added: added,
      updated: updated,
      skippedRoots: skippedRoots,
      reattached: reattached,
      warnings: warnings
    };
  }

  // ---------- Подписки ----------

  function notify(type, data) {
    listeners.slice().forEach(function (fn) {
      try {
        fn(type, data || {});
      } catch (e) {
        if (global.console && global.console.error) {
          global.console.error('[PlanStore] обработчик подписки упал:', e);
        }
      }
    });
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  // ---------- Экспорт ----------

  global.PlanStore = {
    version: 'stage4',

    /** Загрузить кэш или посеять демо-данные. Вызывать один раз при старте. */
    init: function () {
      load();
      persist();
      notify('init', {});
      return {
        seeded: state.seeded,
        nodes: state.nodes.length,
        pending: queue.ops.length
      };
    },

    subscribe: subscribe,

    getAll: function () {
      return state.nodes.map(clone);
    },

    byId: function (id) {
      var n = findNode(id);
      return n ? clone(n) : null;
    },

    childrenOf: function (parentId) {
      return childrenOf(parentId).map(clone);
    },

    descendantIds: descendantIds,
    effectiveStatus: effectiveStatus,

    createNode: createNode,
    updateNode: updateNode,
    deleteNode: deleteNode,
    replaceAll: replaceAll,

    // импорт JSON (правка 7.12.2026)
    importNodes: importNodes,
    isServerId: function (id) { return UUID_RE.test(String(id || '')); },

    // синхронизация
    remapLocalId: remapLocalId,
    applyServerNode: applyServerNode,
    removeNodeLocally: removeNodeLocally,
    opBySeq: opBySeq,
    dropOpBySeq: dropOpBySeq,
    setOpBase: setOpBase,
    convertCreateToUpdate: convertCreateToUpdate,
    resetForLogin: resetForLogin,
    prepareForLogin: prepareForLogin,
    setSyncTime: setSyncTime,
    lastSyncAt: function () { return state.lastSyncAt; },
    serverNoteSupport: serverNoteSupport,
    setServerNoteSupport: setServerNoteSupport,

    /** Очередь несинхронизированных операций (копии, для снимка и индикатора). */
    pendingOps: function () {
      return queue.ops.map(function (op) {
        return Object.assign({}, op, {
          payload: op.payload ? Object.assign({}, op.payload) : null
        });
      });
    },

    pendingCount: function () {
      return queue.ops.length;
    },

    isSynced: function () {
      return state.synced;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
