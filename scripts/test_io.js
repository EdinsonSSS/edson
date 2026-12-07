// Смоук-тест правки 7.12.2026: офлайн-режим и перенос данных (PlansIO).
// - экспорт: plans-ГГГГ-ММ-ДД_ЧЧ-ММ.json с метаданными (app/version/pendingOps);
// - импорт: объединение по id (новее побеждает), новые узлы в очередь
//   create «родитель раньше ребёнка» (даже если в файле ребёнок первый),
//   сироты и чужие корни — к первому корню/пропуск, даты у не-задач сброс;
// - отменённый импорт и битые файлы ничего не меняют; массив без обёртки
//   тоже принимается;
// - sync.reconcileImportedCreates: импортированный узел с серверным id
//   не создаёт дубликат (create -> update или снятие операции);
// - sync.markOffline: потеря связи сразу видна в плашке меню.
// Запуск: node scripts/test_io.js (из корня репо или песочницы)
'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

// ---------- Стабы DOM ----------
function makeEl(tag) {
  const el = {
    tagName: tag, children: [], listeners: {}, textContent: '', value: '',
    hidden: false, files: null, href: '', download: '',
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    remove() {}, click() {}, contains() { return false; }
  };
  return el;
}

const els = {};
['btn-export', 'btn-import', 'import-file', 'sync-status', 'sync-bar'].forEach((id) => {
  els[id] = makeEl('div');
});

global.window = global;
global.document = {
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  addEventListener: () => {},
  readyState: 'complete'
};
global.document.body = makeEl('body');

// ---------- Стабы браузерных API ----------
let lastBlob = null;
global.Blob = function (parts) { this._text = parts.join(''); };
global.Blob.prototype.text = async function () { return this._text; };
global.URL = {
  createObjectURL: (b) => { lastBlob = b; return 'blob:stub'; },
  revokeObjectURL: () => {}
};

let confirmResult = true;
global.confirm = () => confirmResult;

const mem = {};
global.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: (k) => { delete mem[k]; }
};

let serverResponse = { nodes: [], serverTime: '2026-12-07T10:00:00Z' };
global.PlansApi = {
  hasToken: () => true,
  getAuth: () => ({ username: 'edson' }),
  fetchPlans: () => Promise.resolve(serverResponse)
};

// ---------- Модули приложения ----------
require(path.join(ROOT, 'store.js'));
require(path.join(ROOT, 'sync.js'));
require(path.join(ROOT, 'io.js'));

let fails = 0;
const assert = (cond, msg) => {
  if (cond) console.log('OK   ' + msg);
  else { fails++; console.log('FAIL ' + msg); }
};

/** Штамп формата сервера со сдвигом от текущего времени. */
function stamp(offsetMs) {
  const d = new Date(Date.now() + (offsetMs || 0));
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) +
    '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function freshStore() {
  delete mem['plans.state.v1'];
  delete mem['plans.queue.v1'];
  PlanStore.init();
}

const notices = [];
const ctx = { notify: (t) => notices.push(t) };
PlansIO.init(ctx);
PlansSync.init(ctx);

const NEWER = stamp(10000);
const OLDER = '2020-01-01 00:00:00.000';

const run = async () => {
  freshStore();

  // ---------- 1. Инициализация PlansIO ----------
  assert(els['btn-export'].listeners.click && els['btn-export'].listeners.click.length === 1,
    'PlansIO.init: кнопка «Экспорт» привязана');
  assert(els['btn-import'].listeners.click && els['btn-import'].listeners.click.length === 1 &&
    els['import-file'].listeners.change && els['import-file'].listeners.change.length === 1,
    'PlansIO.init: кнопка «Импорт» и file-input привязаны');

  // ---------- 2. Экспорт ----------
  let downloadName = '';
  const origCreate = global.document.createElement;
  global.document.createElement = function (tag) {
    const el = makeEl(tag);
    if (tag === 'a') el.click = function () { downloadName = el.download; };
    return el;
  };
  await PlansIO.exportFile();
  global.document.createElement = origCreate;
  assert(/^plans-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.json$/.test(downloadName),
    'экспорт: имя файла plans-ГГГГ-ММ-ДД_ЧЧ-ММ.json');
  const payload = JSON.parse(await lastBlob.text());
  assert(payload.app === 'edson-plans' && payload.version === 1 && typeof payload.exportedAt === 'string',
    'экспорт: метаданные app/version/exportedAt');
  assert(payload.nodes.length === 12 && payload.pendingOps === 0,
    'экспорт: все 12 seed-узлов, очередь пуста');
  assert(notices.length && notices[notices.length - 1].indexOf('Экспортировано узлов: 12') === 0,
    'экспорт: тост с числом узлов');

  // ---------- 3. Импорт: объединение ----------
  const importNodes = [
    { id: 't-seeds', parentId: 'b-garden', kind: 'task', title: 'Купить семена на весну (обновлено)',
      note: 'взять томаты', status: 'active', dueDate: '2026-12-10', remindAt: null,
      sortOrder: 0, createdAt: OLDER, updatedAt: NEWER },
    { id: 't-deposit', parentId: 'b-finance', kind: 'task', title: 'НЕ ПРИМЕНЯТЬ',
      note: null, status: 'active', dueDate: null, remindAt: null,
      sortOrder: 0, createdAt: OLDER, updatedAt: OLDER },
    { id: 't-new', parentId: 'b-new', kind: 'task', title: 'Новая задача',
      note: null, status: 'active', dueDate: '2026-12-15', remindAt: null,
      sortOrder: 0, createdAt: NEWER, updatedAt: NEWER }, // ребёнок идёт РАНЬШЕ родителя
    { id: 'b-new', parentId: 'root-personal', kind: 'branch', title: 'Новый раздел',
      note: null, status: 'active', dueDate: null, remindAt: null,
      sortOrder: 5, createdAt: NEWER, updatedAt: NEWER },
    { id: 'b-orphan', parentId: 'ghost', kind: 'branch', title: 'Без родителя',
      note: null, status: 'active', dueDate: null, remindAt: null,
      sortOrder: 6, createdAt: NEWER, updatedAt: NEWER },
    { id: 'root-ghost', parentId: null, kind: 'root', title: 'Чужой корень',
      status: 'active', sortOrder: 9, updatedAt: NEWER },
    { id: 'b-bad', parentId: 'root-personal', kind: 'branch', title: 'Даты не для веток',
      note: null, status: 'active', dueDate: '2026-12-01', remindAt: null,
      sortOrder: 7, createdAt: NEWER, updatedAt: NEWER },
    { id: 'x-bad', kind: 'note', title: 'Некорректный тип' }
  ];
  const before = PlanStore.getAll().length;
  const stats = PlansIO.importText(JSON.stringify({ app: 'edson-plans', version: 1, nodes: importNodes }));

  assert(stats.added === 4 && stats.updated === 1,
    'импорт: добавлено 4, обновлено 1');
  assert(stats.skippedRoots === 1 && stats.reattached === 1,
    'импорт: чужой корень пропущен, сирота перецеплена');
  assert(stats.warnings.length === 2,
    'импорт: 2 предупреждения (некорректный тип узла, дата у ветки сброшена)');
  assert(PlanStore.getAll().length === before + 4,
    'импорт: число узлов выросло ровно на добавленные');
  assert(PlanStore.byId('t-seeds').title === 'Купить семена на весну (обновлено)' &&
    PlanStore.byId('t-seeds').note === 'взять томаты',
    'импорт: свежая версия из файла победила (название и описание)');
  assert(PlanStore.byId('t-deposit').title === 'Проверить ставки по вкладам',
    'импорт: устаревшая версия не применилась');
  assert(PlanStore.byId('t-new').parentId === 'b-new',
    'импорт: ребёнок из файла прицеплен к своему родителю, хотя шёл раньше');
  assert(PlanStore.byId('b-orphan').parentId === 'root-personal',
    'импорт: сирота перецеплена к первому корню');
  assert(PlanStore.byId('b-bad').dueDate === null,
    'импорт: дата у ветки сброшена (даты — только задачам)');
  assert(!PlanStore.byId('x-bad') && !PlanStore.byId('root-ghost'),
    'импорт: некорректный тип и чужой корень не добавлены');

  const ops = PlanStore.pendingOps();
  assert(ops.length === 5 && ops.filter((o) => o.type === 'create').length === 4,
    'импорт: очередь — 4 create + 1 update');
  assert(ops.findIndex((o) => o.nodeId === 'b-new') < ops.findIndex((o) => o.nodeId === 't-new'),
    'импорт: create родителя в очереди раньше create ребёнка');
  assert(ops.some((o) => o.nodeId === 't-seeds' && o.type === 'update'),
    'импорт: обновление существующего узла — операция update');
  PlansSync.cancelDebounce(); // не даём фоновому прогону влезть в следующие сценарии

  // ---------- 4. Отмена и битые файлы ----------
  const snapshot = JSON.stringify(PlanStore.getAll());
  const pendingBefore = PlanStore.pendingCount();
  confirmResult = false;
  const cancelled = PlansIO.importText(JSON.stringify({ nodes: importNodes }));
  assert(cancelled && cancelled.error === 'cancelled' &&
    JSON.stringify(PlanStore.getAll()) === snapshot && PlanStore.pendingCount() === pendingBefore,
    'импорт: отмена в подтверждении ничего не меняет');
  confirmResult = true;

  assert(PlansIO.importText('это не json').error === 'parse' &&
    JSON.stringify(PlanStore.getAll()) === snapshot,
    'импорт: битый JSON отклонён');
  assert(PlansIO.importText('{"foo": 1}').error === 'structure' &&
    JSON.stringify(PlanStore.getAll()) === snapshot,
    'импорт: файл без массива nodes отклонён');
  assert(PlansIO.importText('{"app": "other-app", "nodes": []}').error === 'app' &&
    JSON.stringify(PlanStore.getAll()) === snapshot,
    'импорт: файл чужого приложения отклонён');
  const arrStats = PlansIO.importText(JSON.stringify([
    { id: 'b-arr', parentId: 'root-personal', kind: 'branch', title: 'Из массива',
      status: 'active', sortOrder: 8, updatedAt: NEWER }
  ]));
  assert(arrStats.added === 1 && PlanStore.byId('b-arr').title === 'Из массива',
    'импорт: массив без обёртки тоже принимается');
  PlansSync.cancelDebounce();

  // ---------- 5. Reconcile: импорт с серверными id без дубликатов ----------
  freshStore();
  const uuidX = 'aaaaaaaa-1111-4111-8111-111111111111'; // сервер новее -> снять op
  const uuidY = 'bbbbbbbb-2222-4222-8222-222222222222'; // сервер старее -> update
  const uuidZ = 'cccccccc-3333-4333-8333-333333333333'; // на сервере нет -> create
  const base = stamp(0);
  PlanStore.importNodes([
    { id: uuidX, parentId: 'root-personal', kind: 'task', title: 'Импорт X', status: 'active', updatedAt: base },
    { id: uuidY, parentId: 'root-personal', kind: 'task', title: 'Импорт Y', status: 'active', updatedAt: base },
    { id: uuidZ, parentId: 'root-personal', kind: 'task', title: 'Импорт Z', status: 'active', updatedAt: base }
  ]);
  serverResponse = {
    nodes: [
      { id: uuidX, parentId: 'root-personal', kind: 'task', title: 'Сервер X (новее)',
        status: 'active', updatedAt: stamp(60000) },
      { id: uuidY, parentId: 'root-personal', kind: 'task', title: 'Сервер Y (старее)',
        status: 'active', updatedAt: OLDER }
    ],
    serverTime: '2026-12-07T10:00:00Z'
  };
  await PlansSync.reconcileImportedCreates();
  const after = PlanStore.pendingOps();
  assert(!after.some((o) => o.nodeId === uuidX),
    'reconcile: серверная версия новее импорта — create-операция снята');
  const opY = after.find((o) => o.nodeId === uuidY);
  assert(opY && opY.type === 'update' && opY.baseUpdatedAt === OLDER,
    'reconcile: серверная версия старее — create превращён в update с базой сервера');
  const opZ = after.find((o) => o.nodeId === uuidZ);
  assert(opZ && opZ.type === 'create',
    'reconcile: узла на сервере нет — осталось обычное create');
  assert(!!PlanStore.byId(uuidX),
    'reconcile: локальный узел X остался (заместится серверным при GET)');

  // ---------- 6. markOffline ----------
  PlansSync.markOffline();
  assert(els['sync-status'].textContent.indexOf('Нет связи с сервером') !== -1 &&
    els['sync-bar'].hidden === false,
    'markOffline: плашка сразу показывает потерю связи');

  PlansSync.cancelDebounce();
  console.log(fails ? '\nЕСТЬ ПРОВАЛЫ: ' + fails : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
  process.exit(fails ? 1 : 0);
};

run().catch(function (err) {
  console.error('ТЕСТ УПАЛ:', err);
  process.exit(1);
});
