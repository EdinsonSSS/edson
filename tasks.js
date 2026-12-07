(function (global) {
  'use strict';

  /**
   * PlansTasks — правая колонка: «Текущие задачи» (этапы 5 и 7).
   *
   * Активные задачи группируются по сроку: Просрочено / Сегодня /
   * Ближайшие 7 дней (завтра … +7) / Без срока; выполненные —
   * отдельной группой «Выполненные» без разбивки по датам.
   *
   * Этап 7: фильтр по разделу (корневые «Личное» / «Работа») и статусу,
   * поиск по названию и описанию (note, правка 6.12.2026). Метки срока
   * на карточках — те же классы due-badge, что и в дереве (ctx.dates.cls).
   *
   * Правка 7.12.2026: карточка задачи в две строки — сверху название,
   * метка срока и «Готово», снизу путь к задаче; группа «Без срока»
   * сворачивается в спойлер (по умолчанию скрыта, выбор запоминается).
   */

  let ctx = null;
  const $ = (id) => document.getElementById(id);

  const state = { query: '', section: '', status: 'active' };
  const NODUE_KEY = 'plans.tasks.nodue.v1'; // спойлер «Без срока» раскрыт?
  let nodueOpen = false;
  try {
    nodueOpen = global.localStorage && global.localStorage.getItem(NODUE_KEY) === '1';
  } catch (e) { /* приватный режим — спойлер просто свёрнут */ }

  function init(context) {
    ctx = context;
    $('tasks-search').addEventListener('input', function (e) {
      state.query = e.target.value.trim().toLowerCase();
      render();
    });
    $('tasks-section').addEventListener('change', function (e) {
      state.section = e.target.value;
      render();
    });
    $('tasks-status').addEventListener('change', function (e) {
      state.status = e.target.value;
      render();
    });
  }

  /** Корневой раздел узла: «Личное» / «Работа» (id корня). */
  function rootIdOf(node) {
    let cur = node;
    while (cur && cur.parentId) {
      const p = PlanStore.byId(cur.parentId);
      if (!p) return null;
      cur = p;
    }
    return cur ? cur.id : null;
  }

  /** Отфильтровать задачи по статусу, разделу и поисковому запросу. */
  function applyFilters() {
    return PlanStore.getAll().filter(function (n) {
      if (n.kind !== 'task') return false;
      if (state.status === 'active' && n.status !== 'active') return false;
      if (state.status === 'done' && n.status !== 'done') return false;
      if (state.section && rootIdOf(n) !== state.section) return false;
      if (state.query) {
        const q = state.query;
        const inTitle = n.title.toLowerCase().indexOf(q) !== -1;
        const inNote = !!n.note && n.note.toLowerCase().indexOf(q) !== -1;
        if (!inTitle && !inNote) return false;
      }
      return true;
    });
  }

  /** Активные задачи группируются по сроку; off: -1 / 0 / 1 / 2. */
  function groupTasks(list) {
    const groups = [
      { title: 'Просрочено', cls: 'is-overdue', items: [] },
      { title: 'Сегодня', cls: 'is-today', items: [] },
      { title: 'Ближайшие 7 дней', cls: '', items: [] },
      { title: 'Без срока', cls: '', items: [], collapsible: true }
    ];
    list.forEach(function (n) {
      if (n.status !== 'active') return; // выполненные — отдельной группой
      if (!n.dueDate) {
        groups[3].items.push(n);
        return;
      }
      const off = ctx.dates.offset(n.dueDate);
      if (off === -1) groups[0].items.push(n);
      else if (off === 0) groups[1].items.push(n);
      else if (off === 1) groups[2].items.push(n);
      // off === 2 — дальше 7 дней: в ленте не показываем (метка в дереве)
    });
    return groups.filter(function (g) { return g.items.length > 0; });
  }

  function render() {
    renderSectionOptions();
    const list = applyFilters();
    const wrap = $('current-groups');
    wrap.innerHTML = '';
    const done = list.filter(function (n) { return n.status === 'done'; });
    groupTasks(list).forEach(function (g) {
      wrap.appendChild(renderGroup(g));
    });
    if (state.status !== 'active' && done.length) {
      wrap.appendChild(renderGroup({ title: 'Выполненные', cls: 'is-done', items: done }));
    }
    if (!wrap.children.length) {
      const empty = document.createElement('p');
      empty.className = 'current-empty';
      empty.textContent = state.query
        ? 'Ничего не найдено по запросу «' + state.query + '»'
        : 'Нет задач';
      wrap.appendChild(empty);
    }
  }

  /** Список корневых разделов в select «Раздел» (сохраняя выбор). */
  function renderSectionOptions() {
    const sel = $('tasks-section');
    const roots = PlanStore.getAll().filter(function (n) { return n.kind === 'root'; });
    if (sel.children.length === roots.length + 1) return; // уже собран
    sel.innerHTML = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'Все разделы';
    sel.appendChild(all);
    roots.forEach(function (r) {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = r.title;
      sel.appendChild(opt);
    });
    sel.value = state.section;
  }

  function renderGroup(g) {
    const sec = document.createElement('div');
    sec.className = 'current-group ' + (g.cls || '');

    const h = document.createElement('h3');
    h.textContent = g.title + ' (' + g.items.length + ')';
    sec.appendChild(h);

    // Тело группы в отдельном контейнере: у спойлера его можно скрыть
    const body = document.createElement('div');
    body.className = 'current-group-body';
    g.items.forEach(function (t) {
      body.appendChild(renderTask(t));
    });
    sec.appendChild(body);

    // Спойлер «Без срока» (просьба 7.12.2026): по умолчанию свёрнут,
    // чтобы длинный список не был «портянкой»; выбор запоминается
    if (g.collapsible) {
      sec.classList.add('is-collapsible');
      if (!nodueOpen) body.hidden = true;
      else sec.classList.add('is-open');
      h.classList.add('is-toggle');
      h.title = 'Показать или скрыть задачи без срока';
      h.addEventListener('click', function () {
        nodueOpen = !nodueOpen;
        try { localStorage.setItem(NODUE_KEY, nodueOpen ? '1' : '0'); } catch (e) { /* ignore */ }
        body.hidden = !nodueOpen;
        sec.classList.toggle('is-open', nodueOpen);
      });
    }
    return sec;
  }

  function renderTask(t) {
    const row = document.createElement('div');
    row.className = 'current-task';
    row.dataset.taskId = t.id;
    row.addEventListener('click', function () { ctx.select(t.id); });

    // Строка 1: название, метка срока, «Готово» (просьба 7.12.2026)
    const main = document.createElement('span');
    main.className = 'task-main';

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = t.title;
    main.appendChild(title);

    // Этап 6: метка срока на карточке — класс совпадает с бейджем дерева
    if (t.dueDate) {
      const badge = document.createElement('span');
      badge.className = 'due-badge ' + ctx.dates.cls(t.dueDate, t.status);
      badge.textContent = ctx.dates.formatRu(t.dueDate);
      main.appendChild(badge);
    }

    if (t.status === 'active') main.appendChild(doneButton(t));
    row.appendChild(main);

    // Строка 2: путь к задаче («Личное → Огород»)
    const meta = document.createElement('span');
    meta.className = 'task-path';
    meta.textContent = ctx.path(t) || 'Корневой раздел';
    row.appendChild(meta);
    return row;
  }

  /** Этап 6: «Готово» прямо из карточки — статус done без открытия редактора. */
  function doneButton(t) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small task-done';
    btn.textContent = 'Готово';
    btn.title = 'Отметить выполненной';
    btn.addEventListener('click', function (e) {
      e.stopPropagation(); // карточка сама только выбирает узел
      try {
        PlanStore.updateNode(t.id, { status: 'done' });
        PlansSync.scheduleSync();
        ctx.notify('Задача отмечена выполненной.');
      } catch (err) {
        ctx.notify(err.message || 'Не удалось отметить задачу.');
      }
    });
    return btn;
  }

  global.PlansTasks = {
    init: init,
    render: render
  };
})(typeof window !== 'undefined' ? window : globalThis);
