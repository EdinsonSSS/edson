(function (global) {
  'use strict';

  /**
   * PlansEditor — правая колонка: форма выбранного узла (этап 5).
   *
   * - refresh() синхронизирует поля с выбранным узлом; пока пользователь
   *   печатает, фоновое обновление дерева поля не затирает.
   * - Дата исполнения и напоминание доступны только задачам (зеркало
   *   валидации сервера edson-api/src/plans.php); у разделов и направлений
   *   поля закрыты с подсказкой «dates-hint».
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

  function showEmpty() {
    $('editor-empty').hidden = false;
    $('editor-form').hidden = true;
    $('editor-warn').hidden = true; // предупреждение относится к скрытой форме
  }

  function fillForm(node) {
    $('editor-empty').hidden = true;
    const form = $('editor-form');
    const wasHidden = form.hidden;
    form.hidden = false;

    const kindBadge = $('editor-kind');
    kindBadge.textContent = ctx.KIND_LABELS[node.kind] || node.kind;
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
      $('field-note').value = node.note || '';
    }

    // Даты исполнения и напоминания — только задачам (валидация сервера:
    // даты у направления/раздела дают 422). Остальным видам — подсказка.
    const isTask = node.kind === 'task';
    $('field-due').disabled = !isTask;
    $('field-remind').disabled = !isTask;
    $('dates-hint').hidden = isTask;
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
    if (!id || !PlanStore.byId(id)) return;
    try {
      PlanStore.updateNode(id, {
        title: $('field-title').value,
        status: $('field-status').value,
        dueDate: $('field-due').value || null,
        remindAt: $('field-remind').value || null,
        note: $('field-note').value
      });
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
