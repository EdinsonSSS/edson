(function (global) {
  'use strict';

  /**
   * PlansTree — левая колонка: дерево планов (этап 5).
   *
   * - Рисует дерево из PlanStore: caret раскрытия, бейдж срока у задач,
   *   счётчик задач поддерева «готово/всего» у разделов и направлений.
   * - Операции прямо в строке: «＋» — добавить внутрь (под разделом —
   *   направление, под направлением — задача), «✕» — удалить. Видны при
   *   наведении и у выбранной строки; дерево из трёх уровней собирается
   *   за несколько кликов.
   * - Клавиатура (когда фокус не в поле ввода): ↑/↓ — переход по видимым
   *   узлам, → — раскрыть, ← — свернуть или выйти к родителю, Enter —
   *   перейти к названию в редакторе.
   * - Раскрытые узлы и выбор хранит app.js (ctx) и пишет в localStorage.
   */

  let ctx = null;
  const $ = (id) => document.getElementById(id);

  function init(context) {
    ctx = context;
    $('tree-add-task').addEventListener('click', function () { createFromPanel('task'); });
    $('tree-add-branch').addEventListener('click', function () { createFromPanel('branch'); });
    // Показать все / только «в работе» (просьба 10.12.2026): по умолчанию
    // в дереве остаются только узлы в работе (автостатус для разделов/направлений)
    const showAllBtn = $('tree-show-all');
    if (showAllBtn) {
      showAllBtn.addEventListener('click', function () {
        ctx.setShowAll(!ctx.showAll());
      });
    }
    document.addEventListener('keydown', onKeydown);
  }

  // ---------- Создание узлов ----------

  /** Родитель для «+ Задача» / «+ Направление» из панели: выбранный узел. */
  function parentForNewNode() {
    const target = ctx.selectedId() ? PlanStore.byId(ctx.selectedId()) : null;
    if (!target) {
      ctx.notify('Сначала выберите раздел или направление в дереве.');
      return null;
    }
    // Задача — лист: новая задача пойдёт в её ветку
    const parentId = target.kind === 'task' ? target.parentId : target.id;
    if (!parentId) {
      ctx.notify('Не найден родительский узел.');
      return null;
    }
    return parentId;
  }

  function createFromPanel(kind) {
    const parentId = parentForNewNode();
    if (parentId) createNode(parentId, kind);
  }

  /** «＋» в строке: под разделом — направление, под направлением — задача. */
  function createInside(nodeId) {
    const node = PlanStore.byId(nodeId);
    if (!node) return;
    createNode(node.id, node.kind === 'root' ? 'branch' : 'task');
  }

  function createNode(parentId, kind) {
    try {
      const node = PlanStore.createNode({
        parentId: parentId,
        kind: kind,
        title: kind === 'task' ? 'Новая задача' : 'Новое направление'
      });
      ctx.expanded.add(parentId);
      ctx.saveUi();
      ctx.select(node.id);
      focusEditorTitle();
      ctx.notify(kind === 'task' ? 'Задача добавлена.' : 'Направление добавлено.');
      PlansSync.scheduleSync();
    } catch (err) {
      ctx.notify(err.message || 'Не удалось создать узел.');
    }
  }

  /** Сразу переименовать: фокус в поле названия открытого редактора. */
  function focusEditorTitle() {
    const form = $('editor-form');
    const field = $('field-title');
    if (form && !form.hidden && field) {
      field.focus();
      field.select();
    }
  }

  // ---------- Счётчик задач поддерева ----------

  function taskStats(nodeId) {
    let total = 0;
    let done = 0;
    PlanStore.descendantIds(nodeId).forEach(function (id) {
      const n = PlanStore.byId(id);
      if (n && n.kind === 'task') {
        total += 1;
        if (n.status === 'done') done += 1;
      }
    });
    return { total: total, done: done };
  }

  // ---------- Отрисовка ----------

  /** Фильтр «только в работе»: выполненные скрыты, корни видны всегда;
   *  ctx.showAll может отсутствовать (смоук-тесты) — фильтр выключен. */
  function hiddenByFilter(node) {
    if (!ctx.showAll || ctx.showAll() || node.kind === 'root') return false;
    return PlanStore.effectiveStatus(node.id) === 'done';
  }

  function updateShowAllBtn() {
    const btn = $('tree-show-all');
    if (!btn || !ctx.showAll) return;
    const all = ctx.showAll();
    btn.textContent = all ? 'Только в работе' : 'Показать все';
    btn.setAttribute('aria-pressed', all ? 'true' : 'false');
    btn.title = all ? 'Вернуться к «только в работе»'
      : 'Показать также выполненные (по умолчанию скрыты)';
  }

  function render() {
    const treeEl = $('tree');
    treeEl.innerHTML = '';
    updateShowAllBtn();
    PlanStore.childrenOf(null).forEach(function (root) {
      treeEl.appendChild(renderNode(root));
    });
  }

  function renderNode(node) {
    if (hiddenByFilter(node)) return null;
    const li = document.createElement('li');
    li.className = 'tree-item kind-' + node.kind;
    if (PlanStore.effectiveStatus(node.id) === 'done') li.classList.add('is-done');
    if (node.id === ctx.selectedId()) li.classList.add('is-selected');
    li.dataset.id = node.id;

    const row = document.createElement('div');
    row.className = 'tree-row';
    row.appendChild(renderCaret(node));
    row.appendChild(renderLabel(node));
    appendStats(row, node);
    appendDueBadge(row, node);
    row.appendChild(renderActions(node));

    row.addEventListener('click', function () { ctx.select(node.id); });
    li.appendChild(row);
    appendChildren(li, node);
    return li;
  }

  function renderCaret(node) {
    const hasChildren = PlanStore.childrenOf(node.id).length > 0;
    const caret = document.createElement('span');
    caret.className = 'tree-caret';
    caret.textContent = hasChildren ? (ctx.expanded.has(node.id) ? '▾' : '▸') : '·';
    if (hasChildren) {
      caret.classList.add('is-clickable');
      caret.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleExpand(node.id);
      });
    }
    return caret;
  }

  function renderLabel(node) {
    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = node.title;
    // Длинное название клипается многоточием — целиком показываем в подсказке
    label.title = node.title;
    return label;
  }

  /** «1/3» — выполнено задач в поддереве / всего задач. */
  function appendStats(row, node) {
    if (node.kind === 'task') return;
    const st = taskStats(node.id);
    if (!st.total) return;
    const badge = document.createElement('span');
    badge.className = 'count-badge';
    if (st.done === st.total) badge.classList.add('is-all-done');
    badge.textContent = st.done + '/' + st.total;
    badge.title = 'Задач в поддереве: ' + st.total + ', выполнено: ' + st.done;
    row.appendChild(badge);
  }

  function appendDueBadge(row, node) {
    if (node.kind !== 'task' || !node.dueDate) return;
    const badge = document.createElement('span');
    badge.className = 'due-badge ' + ctx.dates.cls(node.dueDate, node.status);
    badge.textContent = ctx.dates.formatRu(node.dueDate);
    row.appendChild(badge);
  }

  /** Кнопки «＋»/«✕» в строке; у корня удаления нет, у задачи — добавления. */
  function renderActions(node) {
    const wrap = document.createElement('span');
    wrap.className = 'tree-actions';
    if (node.kind !== 'task') {
      const title = node.kind === 'root' ? 'Добавить направление' : 'Добавить задачу';
      wrap.appendChild(actionBtn('＋', title, function (e) {
        e.stopPropagation();
        createInside(node.id);
      }));
    }
    if (node.kind !== 'root') {
      wrap.appendChild(actionBtn('✕', 'Удалить', function (e) {
        e.stopPropagation();
        PlansEditor.remove(node.id);
      }, 'node-btn-del'));
    }
    return wrap;
  }

  function actionBtn(text, title, onClick, extraClass) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'node-btn' + (extraClass ? ' ' + extraClass : '');
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onClick);
    return b;
  }

  function appendChildren(li, node) {
    if (!ctx.expanded.has(node.id)) return;
    const kids = PlanStore.childrenOf(node.id);
    if (!kids.length) return;
    const ul = document.createElement('ul');
    ul.className = 'tree-children';
    kids.forEach(function (child) {
      const childLi = renderNode(child); // фильтр «только в работе»
      if (childLi) ul.appendChild(childLi);
    });
    if (ul.children.length) li.appendChild(ul);
  }

  function toggleExpand(id) {
    if (ctx.expanded.has(id)) {
      ctx.expanded.delete(id);
    } else {
      ctx.expanded.add(id);
    }
    ctx.saveUi();
    render();
  }

  // ---------- Клавиатурная навигация ----------

  function visibleIds() {
    const out = [];
    (function walk(parentId) {
      PlanStore.childrenOf(parentId).forEach(function (n) {
        if (hiddenByFilter(n)) return; // клавиатура ходит по видимым узлам
        out.push(n.id);
        if (ctx.expanded.has(n.id)) walk(n.id);
      });
    })(null);
    return out;
  }

  function isTypingTarget(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'select' || tag === 'textarea' ||
      tag === 'button' || tag === 'a' || el.isContentEditable === true;
  }

  function expandById(id) {
    const node = id ? PlanStore.byId(id) : null;
    if (node && PlanStore.childrenOf(id).length && !ctx.expanded.has(id)) toggleExpand(id);
  }

  function collapseById(id) {
    const node = id ? PlanStore.byId(id) : null;
    if (!node) return;
    if (ctx.expanded.has(id) && PlanStore.childrenOf(id).length) {
      toggleExpand(id);
      return;
    }
    if (node.parentId) ctx.select(node.parentId); // свернуто — выходим к родителю
  }

  function openEditor() {
    const form = $('editor-form');
    if (form.hidden) return;
    const field = $('field-title');
    field.focus();
    field.select();
  }

  function onKeydown(e) {
    if (isTypingTarget(e.target)) return;
    const shell = $('app-shell');
    if (!shell || shell.hidden) return;
    const ids = visibleIds();
    if (!ids.length) return;
    const cur = ids.indexOf(ctx.selectedId());
    let next = -1;
    if (e.key === 'ArrowDown') next = cur < 0 ? 0 : Math.min(cur + 1, ids.length - 1);
    else if (e.key === 'ArrowUp') next = cur < 0 ? 0 : Math.max(cur - 1, 0);
    else if (e.key === 'ArrowRight') { expandById(ctx.selectedId()); return; }
    else if (e.key === 'ArrowLeft') { collapseById(ctx.selectedId()); return; }
    else if (e.key === 'Enter') { openEditor(); return; }
    else return;
    e.preventDefault();
    ctx.select(ids[next]);
    scrollSelectedIntoView();
  }

  function scrollSelectedIntoView() {
    const id = ctx.selectedId();
    if (!id) return;
    try {
      const li = $('tree').querySelector('[data-id="' + id + '"]');
      if (li && typeof li.scrollIntoView === 'function') li.scrollIntoView({ block: 'nearest' });
    } catch (e) { /* прокрутка не критична */ }
  }

  global.PlansTree = {
    init: init,
    render: render,
    toggleExpand: toggleExpand
  };
})(typeof window !== 'undefined' ? window : globalThis);
