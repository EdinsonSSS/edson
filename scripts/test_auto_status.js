// Смоук-тест правки (10.12.2026): автостатус и фильтр дерева.
// - branch/root: статус вычисляется из поддерева (effectiveStatus),
//   updateNode игнорирует ручную смену статуса (в очередь не попадает);
// - редактор: корень — форма не открывается (подсказка), у направления
//   select статуса скрыт, показан авто-статус, статус не уходит в очередь;
// - дерево: выполненные узлы скрыты (только «в работе»), кнопка
//   «Показать все» раскрывает их; выделение направлений цветом в css.
// Запуск: node scripts/test_auto_status.js
'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

let passed = 0;
const fails = [];
function assert(cond, msg) {
  if (cond) { passed += 1; console.log('OK   ' + msg); }
  else { fails.push(msg); console.log('FAIL ' + msg); }
}

function makeEl(tag) {
  const el = {
    tagName: tag, children: [], listeners: {}, className: '', textContent: '',
    value: '', hidden: false, disabled: false, dataset: {}, type: '', title: '',
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    contains() { return false; },
    focus() {}, select() {}, remove() {},
    querySelector() { return null; }
  };
  // innerHTML = '' в дереве действительно очищает детей (как в браузере)
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (v) => { html = v; el.children.length = 0; }
  });
  return el;
}

const ids = ['editor-empty', 'editor-form', 'date-fields', 'editor-warn',
  'field-title', 'field-status', 'field-due', 'field-remind', 'field-note',
  'btn-save', 'btn-delete', 'tree', 'tree-add-task', 'tree-add-branch',
  'tree-show-all', 'editor-crumbs', 'editor-status-auto', 'sync-status',
  'tasks-status', 'current-groups'];
const els = {};
ids.forEach((id) => { els[id] = makeEl('div'); });
els['editor-form'].contains = () => false;

global.window = global;
global.document = {
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  querySelector: () => els['editor-status-label'] || null,
  addEventListener: () => {},
  activeElement: null,
  readyState: 'complete'
};
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.PlansSync = { scheduleSync: () => {}, renderBar: () => {}, cancelDebounce: () => {} };
global.PlansApi = { hasToken: () => false };
global.PlansNotify = { init: () => {}, start: () => {}, stop: () => {} };

require(path.join(ROOT, 'store.js'));
require(path.join(ROOT, 'editor.js'));
require(path.join(ROOT, 'tree.js'));

let selectedId = null;
let showAllFlag = false;
const ctx = {
  $: (id) => els[id],
  KIND_LABELS: { root: 'Раздел', branch: 'Направление', task: 'Задача' },
  expanded: new Set(),
  saveUi: () => {},
  selectedId: () => selectedId,
  clearSelection: () => { selectedId = null; },
  select: (id) => { selectedId = id; PlansTree.render(); PlansEditor.refresh(); },
  notify: () => {},
  dates: { today: () => '2026-12-10', offset: () => 2, cls: () => '', formatRu: () => '10.12' },
  path: () => '',
  showAll: () => showAllFlag,
  setShowAll: (v) => { showAllFlag = !!v; PlansTree.render(); }
};

PlansEditor.init(ctx);
PlansTree.init(ctx);

// ---------- 1. Автостатус в store ----------
PlanStore.init();
const branchId = PlanStore.createNode({ parentId: 'root-personal', kind: 'branch', title: 'Ремонт' }).id;
const t1 = PlanStore.createNode({ parentId: branchId, kind: 'task', title: 'Купить краску' }).id;
const t2 = PlanStore.createNode({ parentId: branchId, kind: 'task', title: 'Покрасить' }).id;

assert(PlanStore.effectiveStatus(branchId) === 'active', 'пустое направление → в работе');
PlanStore.updateNode(t1, { status: 'done' });
assert(PlanStore.effectiveStatus(branchId) === 'active', 'одна из двух задач готова → направление в работе');
PlanStore.updateNode(t2, { status: 'done' });
assert(PlanStore.effectiveStatus(branchId) === 'done', 'все задачи готовы → направление выполнено');
assert(PlanStore.effectiveStatus('root-personal') === 'active', 'корень с незавершёнными задачами → в работе');

const before = PlanStore.pendingOps().length;
PlanStore.updateNode(branchId, { status: 'done', title: 'Ремонт кв.' });
const after = PlanStore.pendingOps().length;
assert(PlanStore.pendingOps()
  .filter(o => o.nodeId === branchId && o.payload)
  .every(o => o.payload.status !== 'done'), 'PATCH направления: статус не уходит в очередь');
assert(after === before, 'ручная смена статуса направления не добавляет операций (merged/ignore)');
PlanStore.updateNode(t1, { status: 'active' });
assert(PlanStore.effectiveStatus(branchId) === 'active', 'возврат задачи в работу → направление снова в работе');

// ---------- 2. Редактор: корень и направление ----------
selectedId = 'root-personal';
PlansEditor.refresh();
assert(els['editor-form'].hidden === true, 'корень: форма не показана');
assert(els['editor-empty'].textContent.indexOf('корневой раздел') >= 0, 'корень: подсказка вместо формы');

selectedId = branchId;
PlansEditor.refresh();
assert(els['editor-form'].hidden === false, 'направление: форма открыта');
assert(els['editor-status-auto'].hidden === false, 'направление: авто-статус виден');
assert(els['editor-status-auto'].textContent.indexOf('в работе') >= 0, 'авто-статус отражает поддерево');
els['field-title'].value = 'Ремонт кв. 2';
els['btn-save'].listeners.click[0]();
const updOps = PlanStore.pendingOps().filter(o => o.nodeId === branchId && o.payload);
assert(updOps.length > 0 && updOps.every(o => o.payload.status !== 'done'),
  'сохранение направления: title уходит, статус ручной — нет');
assert(updOps.some(o => o.payload.title === 'Ремонт кв. 2'), 'сохранение направления: новое название в очереди');

const taskSaveBefore = PlanStore.pendingOps().length;
selectedId = t1;
PlansEditor.refresh();
els['field-status'].value = 'done';
els['btn-save'].listeners.click[0]();
assert(PlanStore.pendingOps().some(o => o.nodeId === t1 && o.payload && o.payload.status === 'done'),
  'сохранение задачи: статус уходит в очередь');

// ---------- 3. Дерево: фильтр «только в работе» ----------
selectedId = branchId;
ctx.expanded.add('root-personal'); // поддеревья раскрыты — фильтр виден
ctx.expanded.add(branchId);
PlanStore.updateNode(t1, { status: 'done' });
PlansTree.render();
function findLiText(el, text) {
  if ((el.textContent || '').indexOf(text) >= 0) return true;
  return (el.children || []).some((c) => findLiText(c, text));
}
assert(els['tree-show-all'].textContent === 'Показать все', 'кнопка по умолчанию: «Показать все»');
assert(findLiText(els.tree, 'Купить краску') === false, 'выполненная задача скрыта по умолчанию');
assert(findLiText(els.tree, 'Покрасить') === false, 'выполненное направление скрыто по умолчанию');
assert(findLiText(els.tree, 'Личное') === true, 'корень виден всегда');
ctx.setShowAll(true);
assert(els['tree-show-all'].textContent === 'Только в работе', 'кнопка переключилась: «Только в работе»');
assert(findLiText(els.tree, 'Купить краску') === true, '«Показать все»: выполненная задача видна');
assert(findLiText(els.tree, 'Покрасить') === true, '«Показать все»: направление видна');
ctx.setShowAll(false);
assert(findLiText(els.tree, 'Купить краску') === false, 'возврат к фильтру «в работе»');

// ---------- 4. Разметка и стили ----------
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
assert(html.includes('id="tree-show-all"'), 'index.html: кнопка «Показать все» в шапке «Планов»');
assert(html.includes('id="editor-status-auto"'), 'index.html: элемент авто-статуса в редакторе');
assert(css.includes('.kind-branch:not(.is-done) > .tree-row > .tree-label'), 'styles.css: выделение направлений цветом');
assert(css.includes('.editor-status-auto'), 'styles.css: стиль авто-статуса');
assert(css.includes('aria-pressed'), 'styles.css: подсветка нажатой кнопки-фильтра');

console.log('');
if (fails.length) {
  console.log('ПРОВАЛЕНО: ' + fails.length);
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
