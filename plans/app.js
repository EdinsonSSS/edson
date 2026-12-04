(function () {
  'use strict';

  // ==================== Этап 2: данные живут в PlanStore ====================
  // Дерево кэшируется в localStorage, изменения сохраняются локально
  // и ставятся в очередь операций; отправка на API — этап 4.

  const UI_KEY = 'plans.ui.v1'; // раскрытые узлы и выбранный элемент
  const KIND_LABELS = { root: 'Раздел', branch: 'Направление', task: 'Задача' };

  const $ = (id) => document.getElementById(id);

  let selectedId = null;
  const expanded = new Set();
  let toastTimer = null;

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
    form.hidden = false;

    const kindBadge = $('editor-kind');
    kindBadge.textContent = KIND_LABELS[node.kind] || node.kind;
    kindBadge.dataset.kind = node.kind;
    $('editor-heading').textContent = node.title;

    $('field-title').value = node.title;
    $('field-status').value = node.status;
    $('field-due').value = node.dueDate || '';
    $('field-remind').value = node.remindAt || '';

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

  /** Индикатор несинхронизированных изменений в шапке. */
  function renderPending() {
    const n = PlanStore.pendingCount();
    const el = $('pending-count');
    if (el) el.textContent = n ? 'Несинхронизированных изменений: ' + n + '.' : '';
  }

  function renderAll() {
    renderTree();
    renderCurrentTasks();
    renderPending();
    refreshEditor();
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
      showNotice('Сохранено локально. Синхронизация с сервером — на этапе 4.');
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
      showNotice('Удалено узлов: ' + res.removed + ' (локально).');
    } catch (err) {
      showNotice(err.message || 'Не удалось удалить.');
    }
  }

  function bindEvents() {
    $('btn-save').addEventListener('click', saveCurrent);
    $('btn-delete').addEventListener('click', deleteCurrent);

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
        showNotice('Задача добавлена (локально, уйдёт на сервер на этапе 4).');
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
        showNotice('Направление добавлено (локально, уйдёт на сервер на этапе 4).');
      } catch (err) {
        showNotice(err.message || 'Не удалось создать направление.');
      }
    });

    $('tree-toggle').addEventListener('click', function () {
      $('tree-panel').classList.toggle('is-drawer-open');
    });

    $('login-form').addEventListener('submit', function (e) {
      e.preventDefault();
      const err = $('login-error');
      err.hidden = false;
      err.textContent = 'Вход будет подключён на этапе 4 (POST /api/auth/login).';
    });
  }

  // ==================== Инициализация ====================

  function init() {
    loadUi();
    const info = PlanStore.init();
    PlanStore.subscribe(function () { renderAll(); });

    // Этап 2: вход ещё не подключён — сразу показываем интерфейс.
    if (!selectedId || !byId(selectedId)) selectedId = null;

    $('login-screen').hidden = true;
    $('app-shell').hidden = false;
    bindEvents();
    renderAll();

    if (info.seeded) {
      showNotice('Демонстрационные данные. Изменения сохраняются в этом браузере.');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
