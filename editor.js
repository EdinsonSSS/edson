(function (global) {
  'use strict';

  /**
   * PlansEditor — правая колонка: форма выбранного узла (этап 5).
   *
   * - refresh() синхронизирует поля с выбранным узлом; пока пользователь
   *   печатает, фоновое обновление дерева поля не затирает.
   * - Дата исполнения и напоминание — только у задач (зеркало валидации
   *   сервера edson-api/src/plans.php); у разделов и направлений блок дат
   *   скрыт целиком (правка 6.12.2026: поля дат убраны из их форм).
   * - Описание (note) — у всех видов узлов; пока сервер не подтвердил
   *   поддержку поля, PlanStore держит его локально (правка 6.12.2026).
   * - Этап 6: мягкая валидация — предупреждение «напоминание позже
   *   срока» при правке, сохранение оно не блокирует.
   * - saveCurrent/remove работают через PlanStore: правка сразу локально
   *   и в очередь операций, на сервер уходит через PlansSync.scheduleSync.
   * - remove(id) общий для кнопки «Удалить» и «✕» в строке дерева.
   */

  let ctx = null;
  const $ = (id) => document.getElementById(id);

  function init(context) {
    ctx = context;
    $('btn-save').addEventListener('click', saveCurrent);
    $('btn-delete').addEventListener('click', function () { remove(ctx.selectedId()); });
    // Этап 6: мягкая валидация пересчитывается прямо при правке полей
    $('field-due').addEventListener('input', renderWarnings);
    $('field-remind').addEventListener('input', renderWarnings);
    // Enter в полях редактора = «Сохранить» (иначе форма перезагрузила бы страницу)
    $('editor-form').addEventListener('submit', function (e) {
      e.preventDefault();
      saveCurrent();
    });
  }

  /** Синхронизировать редактор с выбранным узлом (или закрыть, если узел исчез). */
  function refresh() {
    const node = ctx.selectedId() ? PlanStore.byId(ctx.selectedId()) : null;
    if (!node) {
      if (ctx.selectedId()) ctx.clearSelection(); // узел удалён — снимаем выбор
      showEmpty();
      return;
    }
    fillForm(node);
  }

  function showEmpty(message) {
    const box = $('editor-empty');
    if (message) box.textContent = message;
    else box.textContent = 'Выберите узел в дереве слева';
    box.hidden = false;
    $('editor-form').hidden = true;
    $('editor-warn').hidden = true; // предупреждение относится к скрытой форме
  }

  function fillForm(node) {
    // Корневой раздел править нельзя (просьба 10.12.2026): при клике
    // показываем подсказку вместо формы; выбор остаётся — под корень
    // можно добавлять направления кнопкой «＋» и «+ Направление».
    if (node.kind === 'root') {
      showEmpty('«' + node.title + '» — корневой раздел. Информация не редактируется: направления добавляйте кнопкой «＋» в строке дерева.');
      return;
    }
    $('editor-empty').hidden = true;
    const form = $('editor-form');
    const wasHidden = form.hidden;
    form.hidden = false;

    // Хлебные крошки: путь от корня («Личное → Огород», просьба 7.12.2026).
    // Обновляем всегда: выбор уже сменился, даже если поля ещё не трогаем
    const crumbs = ctx.path(node) || 'Корневой раздел';
    const cr = $('editor-crumbs');
    if (cr) {
      cr.textContent = crumbs;
      cr.title = crumbs;
    }

    // Пользователь печатает — не перезатираем поля фоновым обновлением
    const active = document.activeElement;
    const userEditing = !wasHidden && form.contains(active) &&
      active !== $('btn-save') && active !== $('btn-delete');
    if (!userEditing) {
      $('field-title').value = node.title;
      $('field-due').value = node.dueDate || '';
      $('field-remind').value = node.remindAt || '';
      $('field-note').value = node.note || '';
    }

    // Статус: у задач — ручной (select), у направлений — автоматический
    // из поддерева (просьба 10.12.2026): select скрыт, показываем текст.
    const statusLabel = document.querySelector('.editor-status-label');
    const autoStatus = $('editor-status-auto');
    if (node.kind === 'task') {
      if (statusLabel) statusLabel.hidden = false;
      if (autoStatus) autoStatus.hidden = true;
      $('field-status').value = node.status;
    } else {
      if (statusLabel) statusLabel.hidden = true;
      if (autoStatus) {
        autoStatus.hidden = false;
        autoStatus.textContent = PlanStore.effectiveStatus(node.id) === 'done'
          ? 'Статус: выполнено (авто)'
          : 'Статус: в работе (авто)';
      }
    }

    // Даты — только задачам: у разделов и направлений блок скрыт целиком,
    // значения сбрасываются, чтобы при сохранении не ушла дата от ранее
    // выбранной задачи (валидация сервера: даты не у задач дают 422).
    const isTask = node.kind === 'task';
    $('date-fields').hidden = !isTask;
    if (!isTask) {
      $('field-due').value = '';
      $('field-remind').value = '';
    }
    renderWarnings();
  }

  /**
   * Этап 6: мягкая валидация — предупреждения, которые НЕ блокируют
   * сохранение (жёсткие правила остаются в PlanStore и на сервере).
   * Пока единственное правило плана: напоминание позже срока исполнения.
   */
  function renderWarnings() {
    const box = $('editor-warn');
    const warns = [];
    const due = $('field-due').value;
    const remind = $('field-remind').value;
    if (due && remind && remind.slice(0, 10) > due) {
      warns.push('Напоминание позже срока исполнения.');
    }
    if (!warns.length) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.textContent = '⚠ ' + warns.join(' ');
    box.hidden = false;
  }

  function saveCurrent() {
    const id = ctx.selectedId();
    const node = id ? PlanStore.byId(id) : null;
    if (!node) return;
    // Статус уходит в базу только у задач: у направлений и корней он
    // вычисляется автоматически и вручную не меняется (10.12.2026)
    const patch = {
      title: $('field-title').value,
      dueDate: $('field-due').value || null,
      remindAt: $('field-remind').value || null,
      note: $('field-note').value
    };
    if (node.kind === 'task') patch.status = $('field-status').value;
    try {
      PlanStore.updateNode(id, patch);
      ctx.notify('Сохранено.');
      PlansSync.scheduleSync();
    } catch (err) {
      ctx.notify(err.message || 'Не удалось сохранить.');
    }
  }

  /** Удаление узла с поддеревом: из редактора и из строки дерева. */
  function remove(id) {
    const node = id ? PlanStore.byId(id) : null;
    if (!node) return;
    if (node.kind === 'root') {
      ctx.notify('Корневой раздел удалить нельзя.');
      return;
    }
    if (!window.confirm('Удалить «' + node.title + '»? Вложенные узлы будут удалены вместе с ним.')) return;
    try {
      const res = PlanStore.deleteNode(node.id);
      ctx.notify('Удалено узлов: ' + res.removed + '.');
      PlansSync.scheduleSync();
    } catch (err) {
      ctx.notify(err.message || 'Не удалось удалить.');
    }
  }

  global.PlansEditor = {
    init: init,
    refresh: refresh,
    remove: remove
  };
})(typeof window !== 'undefined' ? window : globalThis);
