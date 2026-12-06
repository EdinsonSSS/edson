// Смоук-тест правки 1 (6.12.2026): поля дат при создании узлов.
// - новая ЗАДАЧА: «Дата исполнения» и «Напоминание» активны сразу,
//   подсказка про даты скрыта, фокус сразу в названии;
// - новое НАПРАВЛЕНИЕ / РАЗДЕЛ: даты закрыты (сервер принимает даты
//   только у задач), но вместо «молчаливых» disabled — видимая подсказка;
// - ответ сервера без kind/note не ломает редактор (сохраняем локальные).
// Запуск: node scripts/test_fix_dates.js (из корня репо или песочницы)
'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

function makeEl(tag) {
  const el = {
    tagName: tag, children: [], listeners: {}, className: '', textContent: '',
    value: '', hidden: false, disabled: false, dataset: {}, type: '',
    focused: false,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    contains() { return false; },
    focus() { this.focused = true; }, select() {},
    querySelector() { return null; }
  };
  return el;
}

const ids = ['editor-empty', 'editor-form', 'editor-kind', 'editor-heading',
  'field-title', 'field-status', 'field-due', 'field-remind', 'field-note',
  'dates-hint', 'editor-warn', 'btn-save', 'btn-delete', 'tree',
  'tree-add-task', 'tree-add-branch', 'sync-status', 'btn-sync', 'app-shell',
  'login-screen', 'login-form', 'login-username', 'login-password',
  'login-remember', 'login-submit', 'login-error', 'tree-toggle',
  'tree-panel', 'btn-logout', 'tasks-search', 'tasks-section',
  'tasks-status', 'current-groups'];
const els = {};
ids.forEach((id) => { els[id] = makeEl('div'); });

global.window = global;
global.document = {
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  querySelector: () => null,
  addEventListener: () => {},
  activeElement: null,
  readyState: 'complete',
  visibilityState: 'visible'
};
global.location = { hostname: 'ediai.ru' };
global.addEventListener = () => {};
global.confirm = () => true;
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.PlansSync = { scheduleSync: () => {}, renderBar: () => {}, cancelDebounce: () => {} };
global.PlansApi = { hasToken: () => false };
global.PlansNotify = { init: () => {}, start: () => {}, stop: () => {} };

require(path.join(ROOT, 'store.js'));
require(path.join(ROOT, 'editor.js'));
require(path.join(ROOT, 'tree.js'));

let selectedId = null;
const expanded = new Set();
const selectedLog = [];
const ctx = {
  $: (id) => els[id],
  KIND_LABELS: { root: 'Раздел', branch: 'Направление', task: 'Задача' },
  expanded: expanded,
  saveUi: () => {},
  selectedId: () => selectedId,
  clearSelection: () => { selectedId = null; },
  select: (id) => { selectedId = id; selectedLog.push(id); PlansTree.render(); PlansEditor.refresh(); },
  notify: () => {},
  showLogin: () => {},
  dates: { today: () => '2026-12-06', offset: () => 2, cls: () => '', formatRu: (s) => s },
  path: () => ''
};

PlanStore.init();
PlansTree.init(ctx);
PlansEditor.init(ctx);
PlanStore.subscribe(function () {
  PlansTree.render();
  PlansEditor.refresh();
});

/** Клик по панельной кнопке «+ Задача» / «+ Направление» (как в приложении). */
function clickPanel(btnId) {
  els[btnId].listeners.click.forEach(function (fn) { fn({}); });
  return selectedLog[selectedLog.length - 1];
}

let fails = 0;
const assert = (cond, msg) => {
  if (cond) console.log('OK   ' + msg);
  else { fails++; console.log('FAIL ' + msg); }
};

// ---------- 1. Новая ЗАДАЧА: даты активны, подсказка скрыта, фокус в названии ----------
els['field-title'].focused = false;
selectedId = 'b-garden';
PlansEditor.refresh();
const taskId = clickPanel('tree-add-task');
assert(!!taskId && taskId !== 'b-garden', 'клик «+ Задача»: узел создан и выбран');
assert(els['field-due'].disabled === false, 'новая задача: «Дата исполнения» активна');
assert(els['field-remind'].disabled === false, 'новая задача: «Напоминание» активно');
assert(els['dates-hint'].hidden === true, 'новая задача: подсказка про даты скрыта');
assert(els['field-title'].focused === true, 'создание: фокус сразу в поле названия');
assert(els['field-note'].disabled === false, 'описание доступно у задачи');

// ---------- 2. Новое НАПРАВЛЕНИЕ: даты закрыты, но подсказка видна ----------
selectedId = 'root-personal';
PlansEditor.refresh();
els['field-title'].focused = false;
clickPanel('tree-add-branch');
assert(els['field-due'].disabled === true, 'новое направление: даты закрыты (валидация сервера)');
assert(els['dates-hint'].hidden === false, 'новое направление: видна подсказка «даты — только задачам»');
assert(els['field-note'].disabled === false, 'описание доступно у направления');

// ---------- 3. РАЗДЕЛ: то же, описание доступно ----------
selectedId = 'root-work';
PlansEditor.refresh();
assert(els['field-due'].disabled === true && els['dates-hint'].hidden === false,
  'раздел: даты закрыты, подсказка видна');
assert(els['field-note'].disabled === false, 'описание доступно у раздела');

// ---------- 4. Ответ сервера без kind/note не ломает редактор ----------
ctx.select(taskId);
const weird = JSON.parse(JSON.stringify(PlanStore.byId(taskId)));
delete weird.kind;
delete weird.note;
PlanStore.applyServerNode(weird);
PlansEditor.refresh();
assert(PlanStore.byId(taskId).kind === 'task', 'applyServerNode без kind: вид сохранён');
assert(els['field-due'].disabled === false, 'applyServerNode без kind: даты у задачи остались активны');

const brId = PlanStore.getAll().find(function (n) {
  return n.kind === 'branch' && n.title === 'Новое направление';
}).id;
const srvNodes = [JSON.parse(JSON.stringify(PlanStore.byId(brId)))];
srvNodes[0].id = '11111111-1111-1111-1111-111111111111';
PlanStore.remapLocalId(brId, srvNodes[0].id);
delete srvNodes[0].kind;
delete srvNodes[0].note;
PlanStore.replaceAll(srvNodes, { keepQueue: true });
assert(PlanStore.byId(srvNodes[0].id).kind === 'branch', 'replaceAll без kind: вид сохранён');
assert(PlanStore.byId(srvNodes[0].id).note === null, 'replaceAll без note: null, без исключений');

console.log(fails ? '\nЕСТЬ ПРОВАЛЫ: ' + fails : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
