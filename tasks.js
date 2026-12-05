(function (global) {
  'use strict';

  /**
   * PlansTasks — правая колонка: «Текущие задачи» (этап 5).
   *
   * Активные задачи группируются по сроку: Просрочено / Сегодня /
   * На неделе / Без срока. Группа «На неделе» пока показывает срок
   * до +7 дней включительно (расширение до «Ближайших 7 дней» с
   * фильтрами и поиском — этап 7).
   */

  let ctx = null;
  const $ = (id) => document.getElementById(id);

  function init(context) {
    ctx = context;
  }

  function groupTasks() {
    const groups = [
      { title: 'Просрочено', cls: 'is-overdue', items: [] },
      { title: 'Сегодня', cls: 'is-today', items: [] },
      { title: 'На неделе', cls: '', items: [] },
      { title: 'Без срока', cls: '', items: [] }
    ];
    PlanStore.getAll().forEach(function (n) {
      if (n.kind !== 'task' || n.status !== 'active') return;
      if (!n.dueDate) {
        groups[3].items.push(n);
        return;
      }
      const off = ctx.dates.offset(n.dueDate);
      if (off === -1) groups[0].items.push(n);
      else if (off === 0) groups[1].items.push(n);
      else if (off === 1) groups[2].items.push(n);
      // off === 2 — срок дальше недели: в «Текущих» не показываем
    });
    return groups;
  }

  function render() {
    const wrap = $('current-groups');
    wrap.innerHTML = '';
    groupTasks().forEach(function (g) {
      wrap.appendChild(renderGroup(g));
    });
  }

  function renderGroup(g) {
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
      return sec;
    }
    g.items.forEach(function (t) {
      sec.appendChild(renderTask(t));
    });
    return sec;
  }

  function renderTask(t) {
    const row = document.createElement('div');
    row.className = 'current-task';
    row.addEventListener('click', function () { ctx.select(t.id); });

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = t.title;

    const meta = document.createElement('span');
    meta.className = 'task-path';
    const path = ctx.path(t);
    meta.textContent = (path ? path + ' · ' : '') +
      (t.dueDate ? ctx.dates.formatRu(t.dueDate) : 'без срока');

    row.appendChild(title);
    row.appendChild(meta);
    return row;
  }

  global.PlansTasks = {
    init: init,
    render: render
  };
})(typeof window !== 'undefined' ? window : globalThis);
