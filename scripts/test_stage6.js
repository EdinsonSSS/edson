// Смоук-тест этапа 6: мягкая валидация редактора + «Готово» из карточек.
// Запуск: из корня репо — node scripts/test_stage6.js (или из песочницы)
'use strict';

// Корень репо: scripts/ рядом с index.html (в репо) либо ../repo-edson (песочница)
const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

// ---------- Минимальные стабы DOM ----------
function makeEl(tag) {
  const el = {
    tagName: tag,
    children: [],
    listeners: {},
    className: '',
    textContent: '',
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    value: '',
    hidden: false,
    disabled: false,
    dataset: {},
    type: '',
    title: '',
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    click() { (this.listeners.click || []).forEach((fn) => fn({ stopPropagation() {} })); },
    input() { (this.listeners.input || []).forEach((fn) => fn({})); }
  };
  // innerHTML = '' в render() обязан очищать детей, как в браузере
  Object.defineProperty(el, 'innerHTML', {
    set() { el.children = []; },
    get() { return ''; }
  });
  return el;
}

const els = {};
['btn-save', 'btn-delete', 'field-due', 'field-remind', 'editor-warn',
  'editor-form', 'editor-empty', 'date-fields',
  'field-title', 'field-status', 'field-note', 'current-groups',
  'tasks-search', 'tasks-section', 'tasks-status' // этап 7
].forEach((id) => { els[id] = makeEl('div'); });

global.document = {
  activeElement: null,
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  querySelector: () => null,
  addEventListener: () => {}
};
global.window = { confirm: () => true, location: { hostname: 'ediai.ru' } };
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

// ---------- Стабы PlanStore / PlansSync ----------
const updates = [];
const TASKS = [
  { id: 't1', kind: 'task', status: 'active', title: 'Полить', dueDate: '2026-12-05', remindAt: null, parentId: 'r1' }, // просрочено
  { id: 't2', kind: 'task', status: 'active', title: 'Отчёт', dueDate: '2026-12-06', remindAt: null, parentId: 'r1' }, // сегодня
  { id: 't3', kind: 'task', status: 'active', title: 'Без срока', dueDate: null, remindAt: null, parentId: 'r1' },
  { id: 't4', kind: 'task', status: 'active', title: 'Через месяц', dueDate: '2027-01-06', remindAt: null, parentId: 'r1' }
];
global.PlanStore = {
  byId: (id) => TASKS.find((t) => t.id === id) || null,
  getAll: () => TASKS.slice(),
  updateNode: (id, patch) => { updates.push([id, patch]); TASKS.forEach((t) => { if (t.id === id) Object.assign(t, patch); }); }
};
global.PlansSync = { scheduleSync: () => { global.__syncCalled = true; } };

// Контекст как в app.js
const ctx = {
  KIND_LABELS: { root: 'Раздел', branch: 'Направление', task: 'Задача' },
  selectedId: () => 't2',
  clearSelection: () => {},
  select: () => {},
  notify: (m) => { global.__notice = m; },
  dates: {
    today: () => '2026-12-06',
    offset(due) { const t = '2026-12-06'; if (due < t) return -1; if (due === t) return 0; if (due <= '2026-12-13') return 1; return 2; },
    cls(due, status) { if (status === 'done') return 'is-done'; const o = this.offset(due); return o === -1 ? 'due-overdue' : o === 0 ? 'due-today' : o === 1 ? 'due-week' : ''; },
    formatRu: (iso) => iso.split('-')[2] + '.' + iso.split('-')[1]
  },
  path: () => 'Личное'
};

let fails = 0;
const assert = (cond, msg) => { if (cond) { console.log('OK   ' + msg); } else { fails++; console.log('FAIL ' + msg); } };

// ---------- Тесты editor.js (мягкая валидация) ----------
require(ROOT + '/editor.js');
const PlansEditor = global.window.PlansEditor; // модуль садится на window
els.editorEmpty = els['editor-empty'];
els.editorForm = els['editor-form'];

PlansEditor.init(ctx);
els['editor-form'].hidden = true;
PlansEditor.refresh(); // selectedId t2 → форма заполняется

assert(els['editor-form'].hidden === false, 'редактор: форма показана для выбранной задачи');
assert(els['field-due'].value === '2026-12-06', 'редактор: поле срока заполнено');
assert(els['editor-warn'].hidden === true, 'редактор: без конфликта дат предупреждения нет');

// Напоминание позже срока → предупреждение, сохранение разрешено
els['field-remind'].value = '2026-12-08T10:00';
els['field-remind'].input();
assert(els['editor-warn'].hidden === false, 'валидация: предупреждение показано');
assert(/позже срока/.test(els['editor-warn'].textContent), 'валидация: текст «позже срока»');
els['field-remind'].value = '2026-12-06T09:00';
els['field-remind'].input();
assert(els['editor-warn'].hidden === true, 'валидация: предупреждение скрылось после правки');

// ---------- Тесты tasks.js («Готово» из карточки, метки) ----------
require(ROOT + '/tasks.js');
const PlansTasks = global.window.PlansTasks;
PlansTasks.init(ctx);
PlansTasks.render();

const groups = els['current-groups'].children;
// Правка 7.12.2026: карточки лежат в обёртке .current-group-body
const cardsIn = (g) => {
  const body = g.children.find((c) => c.className === 'current-group-body') || g;
  return body.children.filter((c) => c.className === 'current-task');
};
assert(groups.length === 3, 'задачи: 3 непустых группы (+месяц скрыт)'); // этап 7: пустые не рендерятся
assert(groups[0].className.includes('is-overdue') && cardsIn(groups[0]).length === 1 &&
  groups[0].children[0].textContent.includes('(1)'), 'задачи: «Просрочено» — 1 задача');
assert(groups[1].className.includes('is-today'), 'задачи: группа «Сегодня» помечена');
assert(groups[2].className === 'current-group ', 'задачи: «Без срока» без подсветки');

// Карточка «Сегодня»: метка due-today + кнопка Готово
const todayGroup = groups[1];
const card = cardsIn(todayGroup)[0];
const badge = card.children[0].children.find((c) => String(c.className).includes('due-badge'));
assert(badge && badge.className.includes('due-today'), 'задачи: у карточки с датой метка due-today');
const noDueCard = cardsIn(groups[2])[0];
assert(!noDueCard.children[0].children.some((c) => String(c.className).includes('due-badge')), 'задачи: карточка без даты — без метки');

const doneBtn = card.children[0].children.find((c) => String(c.className).includes('task-done'));
assert(doneBtn && doneBtn.textContent === 'Готово', 'задачи: на карточке есть кнопка «Готово»');
doneBtn.click();
assert(updates.length === 1 && updates[0][0] === 't2' && updates[0][1].status === 'done', 'задачи: клик «Готово» → updateNode(status=done)');
assert(global.__syncCalled === true, 'задачи: после «Готово» запланирована синхронизация');
assert(global.__notice === 'Задача отмечена выполненной.', 'задачи: тост «отмечена выполненной»');
assert(card.children.length === 2 &&
  String(card.children[0].className).includes('task-main') &&
  String(card.children[1].className).includes('task-path'),
  'задачи: карточка в две строки — «название+срок+Готово» и путь');

// Задача стала done → пропала из активных; пустые группы не рендерятся
PlansTasks.render();
const after = els['current-groups'].children;
assert(after.length === 2 && !after.some((g) => g.children[0].textContent.startsWith('Сегодня')),
  'задачи: выполненная ушла, пустая группа «Сегодня» исчезла');

console.log(fails ? ('\nПРОВАЛЕНО: ' + fails) : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
