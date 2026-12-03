(function () {
  'use strict';

  // ==================== Демо-данные этапа 1 ====================
  // На этапах 2–4 данные придут из GET /api/plans и будут жить в store.js
  // с офлайн-кэшем и очередью изменений.

  function dateStr(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  let nodes = [
    { id: 'root-personal', parentId: null, kind: 'root', title: 'Личное', status: 'active', dueDate: null, remindAt: null, sortOrder: 0 },
    { id: 'root-work', parentId: null, kind: 'root', title: 'Работа', status: 'active', dueDate: null, remindAt: null, sortOrder: 1 },
    { id: 'b-garden', parentId: 'root-personal', kind: 'branch', title: 'Огород', status: 'active', dueDate: null, remindAt: null, sortOrder: 0 },
    { id: 'b-finance', parentId: 'root-personal', kind: 'branch', title: 'Финансы', status: 'active', dueDate: null, remindAt: null, sortOrder: 1 },
    { id: 'b-salary', parentId: 'root-work', kind: 'branch', title: 'Зарплата и вклады', status: 'active', dueDate: null, remindAt: null, sortOrder: 0 },
    { id: 't-seeds', parentId: 'b-garden', kind: 'task', title: 'Купить семена на весну', status: 'active', dueDate: dateStr(3), remindAt: null, sortOrder: 0 },
    { id: 't-seedlings', parentId: 'b-garden', kind: 'task', title: 'Высадить рассаду', status: 'active', dueDate: dateStr(-2), remindAt: null, sortOrder: 1 },
    { id: 't-compost', parentId: 'b-garden', kind: 'task', title: 'Приготовить компост', status: 'done', dueDate: dateStr(-10), remindAt: null, sortOrder: 2 },
    { id: 't-deposit', parentId: 'b-finance', kind: 'task', title: 'Проверить ставки по вкладам', status: 'active', dueDate: dateStr(6), remindAt: null, sortOrder: 0 },
    { id: 't-insurance', parentId: 'b-finance', kind: 'task', title: 'Продлить страховку', status: 'active', dueDate: null, remindAt: null, sortOrder: 1 },
    { id: 't-budget', parentId: 'b-salary', kind: 'task', title: 'Свести бюджет на месяц', status: 'active', dueDate: dateStr(0), remindAt: null, sortOrder: 0 },
    { id: 't-index', parentId: 'b-salary', kind: 'task', title: 'Обновить таблицу индексации', status: 'active', dueDate: dateStr(14), remindAt: null, sortOrder: 1 }
  ];

  const expanded = new Set(['root-personal', 'root-work', 'b-garden', 'b-salary']);
  let selectedId = null;
  let toastTimer = null;

  const KIND_LABELS = { root: 'Раздел', branch: 'Направление', task: 'Задача' };

  const $ = (id) => document.getElementById(id);

  function byId(id) {
    return nodes.find(function (n) { return n.id === id; }) || null;
  }

  function childrenOf(parentId) {
    return nodes
      .filter(function (n) { return n.parentId === parentId; })
      .sort(function (a, b) {
        return (a.sortOrder - b.sortOrder) || a.title.localeCompare(b.title, 'ru');
      });
  }

  function dueOffset(due) {
    const today = dateStr(0);
    if (due < today) return -1;   // просрочено
    if (due === today) return 0;  // сегодня
    if (due <= dateStr(7)) return 1; // на неделе
    return 2;                     // дальше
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

  // ==================== Дерево ====================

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
    renderTree();
  }

  // ==================== Редактор ====================

  function selectNode(id) {
    selectedId = id;
    renderTree();
    renderCurrentTasks();

    // На мобильном закрываем выдвижное дерево
    const panel = $('tree-panel');
    if (panel.classList.contains('is-drawer-open')) {
      panel.classList.remove('is-drawer-open');
    }

    const node = byId(id);
    if (!node) return;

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

  // ==================== Текущие задачи ====================

  function renderCurrentTasks() {
    const groups = [
      { key: 'overdue', title: 'Просрочено', cls: 'is-overdue', items: [] },
      { key: 'today', title: 'Сегодня', cls: 'is-today', items: [] },
      { key: 'week', title: 'На неделе', cls: '', items: [] },
      { key: 'none', title: 'Без срока', cls: '', items: [] }
    ];

    nodes.forEach(function (n) {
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

  // ==================== Обработчики ====================

  function bindEvents() {
    $('btn-save').addEventListener('click', function () {
      showNotice('Этап 2–4: сохранение через /api/plans/nodes будет подключено позже.');
    });

    $('btn-delete').addEventListener('click', function () {
      showNotice('Этап 2–4: удаление через /api/plans/nodes/{id} будет подключено позже.');
    });

    $('tree-add-task').addEventListener('click', function () {
      const target = selectedId ? byId(selectedId) : null;
      let parentId = null;
      if (target) {
        if (target.kind === 'root' || target.kind === 'branch') {
          parentId = target.id;
        } else {
          parentId = target.parentId; // задача: добавляем в её ветку
        }
      }
      if (!parentId) {
        showNotice('Сначала выберите раздел или направление в дереве.');
        return;
      }
      const node = {
        id: 'demo-' + Date.now(),
        parentId: parentId,
        kind: 'task',
        title: 'Новая задача',
        status: 'active',
        dueDate: null,
        remindAt: null,
        sortOrder: childrenOf(parentId).length
      };
      nodes.push(node);
      expanded.add(parentId);
      selectNode(node.id);
      showNotice('Задача добавлена локально (демо, не сохраняется).');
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
    // Этап 1: сразу показываем каркас с демо-данными.
    // На этапе 4 здесь будет проверка сохранённого токена и экран входа.
    $('login-screen').hidden = true;
    $('app-shell').hidden = false;
    bindEvents();
    renderTree();
    renderCurrentTasks();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
