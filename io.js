(function (global) {
  'use strict';

  /**
   * PlansIO — экспорт и импорт планов в JSON-файл (правка 7.12.2026).
   *
   * Зачем: интернета часто нет, а данные важнее браузера — файл скачивается
   * как резервная копия и переносит планы на другое устройство или в другой
   * браузер. Офлайн работает всё: правки и импорт попадают в очередь
   * операций PlanStore и уйдут в базу при появлении связи (sync.js:
   * обработчик online, фоновый прогон раз в минуту).
   *
   * - exportFile(): все узлы PlanStore, включая ещё не синхронизированные,
   *   в plans-ГГГГ-ММ-ДД_ЧЧ-ММ.json; pendingOps — сколько правок ждёт сети.
   * - importText(): проверка структуры и приложения-источника, подтверждение,
   *   объединение по id (PlanStore.importNodes: новее побеждает, сироты к
   *   первому корню), итог и замечания — в тост; после изменений scheduleSync.
   * - exportFile/importText не зависят от DOM-каркаса — тестируются в Node.
   */

  const EXPORT_APP = 'edson-plans';
  const EXPORT_VERSION = 1;

  let ctx = null; // { notify } — задаётся из app.js
  const $ = (id) => document.getElementById(id);

  function init(context) {
    ctx = context;
    $('btn-export').addEventListener('click', exportFile);
    $('btn-import').addEventListener('click', function () { $('import-file').click(); });
    $('import-file').addEventListener('change', onFilePicked);
  }

  // ---------- Экспорт ----------

  function exportFile() {
    const nodes = PlanStore.getAll().map(function (n) {
      const c = Object.assign({}, n);
      delete c._dirty;
      return c;
    });
    const pending = PlanStore.pendingCount();
    const payload = {
      app: EXPORT_APP,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      pendingOps: pending,
      nodes: nodes
    };
    download(JSON.stringify(payload, null, 2), fileName());
    ctx.notify('Экспортировано узлов: ' + nodes.length +
      (pending ? ' (правок в очереди: ' + pending + ')' : '') + '.');
  }

  function fileName() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return 'plans-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '.json';
  }

  function download(text, name) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ---------- Импорт ----------

  function onFilePicked(e) {
    const input = e.target || $('import-file');
    const file = input.files && input.files[0];
    input.value = ''; // повторный выбор того же файла тоже срабатывает
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () { importText(String(reader.result)); };
    reader.onerror = function () { ctx.notify('Не удалось прочитать файл.'); };
    reader.readAsText(file);
  }

  function importText(text) {
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (e) {
      ctx.notify('Файл не похож на JSON: ' + (e && e.message ? e.message : 'ошибка разбора'));
      return { error: 'parse' };
    }
    const nodes = Array.isArray(payload) ? payload
      : (payload && typeof payload === 'object' && Array.isArray(payload.nodes) ? payload.nodes : null);
    if (!nodes) {
      ctx.notify('В файле нет массива узлов — это не экспорт планов.');
      return { error: 'structure' };
    }
    if (payload && payload.app && payload.app !== EXPORT_APP) {
      ctx.notify('Файл из другого приложения («' + payload.app + '») — импорт отменён.');
      return { error: 'app' };
    }
    const question = 'Импортировать узлов в файле: ' + nodes.length + '?\n\n' +
      '— существующие узлы обновятся, только если версия в файле новее;\n' +
      '— новые узлы добавятся в дерево и уйдут в базу при синхронизации.';
    if (!global.confirm(question)) return { error: 'cancelled' };

    const stats = PlanStore.importNodes(nodes);
    const parts = [];
    if (stats.added) parts.push('добавлено: ' + stats.added);
    if (stats.updated) parts.push('обновлено: ' + stats.updated);
    if (stats.skippedRoots) parts.push('корней из файла пропущено: ' + stats.skippedRoots);
    if (stats.reattached) parts.push('перецеплено к корню: ' + stats.reattached);
    ctx.notify('Импорт завершён' +
      (parts.length ? ' — ' + parts.join(', ') : ' — изменений не было') + '.');
    if (stats.warnings && stats.warnings.length) {
      ctx.notify('Замечания: ' + stats.warnings.join(' '));
    }
    if (stats.added || stats.updated) PlansSync.scheduleSync();
    return stats;
  }

  global.PlansIO = { init: init, exportFile: exportFile, importText: importText };
})(typeof window !== 'undefined' ? window : globalThis);
