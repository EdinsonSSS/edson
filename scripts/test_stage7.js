// Смоук-тест этапа 7: группы «Ближайшие 7 дней», фильтры раздел/статус, поиск.
// Критерий плана: метки совпадают на задачах вчера / сегодня / +3 дня / +месяц.
// Запуск: из корня репо — node scripts/test_stage7.js (или из песочницы)
'use strict';

// Корень репо: scripts/ рядом с index.html (в репо) либо ../repo-edson (песочница)
const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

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
    input() { (this.listeners.input || []).forEach((fn) => fn({ target: this })); },
    change() { (this.listeners.change || []).forEach((fn) => fn({ target: this })); }
  };
  Object.defineProperty(el, 'innerHTML', { set() { el.children = []; }, get() { return ''; } });
  return el;
}

const els = {};
['tasks-search', 'tasks-section', 'tasks-status', 'current-groups'].forEach((id) => { els[id] = makeEl('div'); });

global.document = {
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  querySelector: () => null,
  addEventListener: () => {}
};
global.window = { location: { hostname: 'ediai.ru' } };
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.PlansSync = { scheduleSync: () => {} };
global.__notice = null;

// ---------- Данные: корни Личное(r1)/Работа(r2), ветка b1, задачи ----------
const NOW = '2026-12-06'; // «сегодня» в тесте
const NODES = [
  { id: 'r1', kind: 'root', parentId: null, title: 'Личное', status: 'active', dueDate: null, remindAt: null },
  { id: 'r2', kind: 'root', parentId: null, title: 'Работа', status: 'active', dueDate: null, remindAt: null },
  { id: 'b1', kind: 'branch', parentId: 'r1', title: 'Огород', status: 'active', dueDate: null, remindAt: null },
  { id: 'tY', kind: 'task', parentId: 'b1', title: 'Вчера — полив', status: 'active', dueDate: '2026-12-05', remindAt: null },
  { id: 'tT', kind: 'task', parentId: 'b1', title: 'Сегодня — рассада', status: 'active', dueDate: NOW, remindAt: null },
  { id: 't3', kind: 'task', parentId: 'r1', title: 'Плюс 3 дня', status: 'active', dueDate: '2026-12-09', remindAt: null },
  { id: 'tM', kind: 'task', parentId: 'r2', title: 'Плюс месяц', status: 'active', dueDate: '2027-01-06', remindAt: null },
  { id: 'tN', kind: 'task', parentId: 'r2', title: 'Без срока', status: 'active', dueDate: null, remindAt: null },
  { id: 'tD', kind: 'task', parentId: 'r2', title: 'Сделано вчера', status: 'done', dueDate: '2026-12-05', remindAt: null }
];
global.PlanStore = {
  byId: (id) => NODES.find((n) => n.id === id) || null,
  getAll: () => NODES.slice(),
  updateNode: () => {}
};

const ctx = {
  select: () => {},
  notify: (m) => { global.__notice = m; },
  dates: {
    today: () => NOW,
    offset(due) { if (due < NOW) return -1; if (due === NOW) return 0; if (due <= '2026-12-13') return 1; return 2; },
    cls(due, status) {
      if (status === 'done') return 'is-done';
      const o = this.offset(due);
      return o === -1 ? 'due-overdue' : o === 0 ? 'due-today' : o === 1 ? 'due-week' : '';
    },
    formatRu: (iso) => iso.split('-')[2] + '.' + iso.split('-')[1]
  },
  path: () => ''
};

require(ROOT + '/tasks.js');
const PlansTasks = global.window.PlansTasks;
PlansTasks.init(ctx);
PlansTasks.render();

let fails = 0;
const assert = (cond, msg) => { if (cond) { console.log('OK   ' + msg); } else { fails++; console.log('FAIL ' + msg); } };
// Правка 7.12.2026: карточки лежат в обёртке .current-group-body (нужна
// спойлеру «Без срока»), у групп без спойлера — та же обёртка
const cardsIn = (g) => {
  const body = g.children.find((c) => c.className === 'current-group-body') || g;
  return body.children.filter((c) => c.className === 'current-task');
};
const groupByTitle = (t) => els['current-groups'].children.find((g) => g.children[0].textContent.startsWith(t));
const cardIds = (g) => cardsIn(g).map((c) => c.dataset.taskId);

// ---------- Группы и метки (критерий этапа 7) ----------
assert(groupByTitle('Просрочено') && cardIds(groupByTitle('Просрочено'))[0] === 'tY', 'лента: «вчера» → группа «Просрочено»');
const badgeY = cardsIn(groupByTitle('Просрочено'))[0].children[0].children.find((c) => String(c.className).includes('due-badge'));
assert(badgeY.className.includes('due-overdue'), 'метка: вчера → due-overdue');

const gToday = groupByTitle('Сегодня');
assert(gToday && cardIds(gToday)[0] === 'tT', 'лента: «сегодня» → группа «Сегодня»');
const badgeT = cardsIn(gToday)[0].children[0].children.find((c) => String(c.className).includes('due-badge'));
assert(badgeT.className.includes('due-today'), 'метка: сегодня → due-today');

const gWeek = groupByTitle('Ближайшие 7 дней');
assert(gWeek && cardIds(gWeek)[0] === 't3', 'лента: «+3 дня» → группа «Ближайшие 7 дней»');
const badge3 = cardsIn(gWeek)[0].children[0].children.find((c) => String(c.className).includes('due-badge'));
assert(badge3.className.includes('due-week'), 'метка: +3 дня → due-week');

assert(!groupByTitle('Плюс месяц'), 'лента: «+месяц» в ленте не показывается (только метка в дереве)');
const monthNode = ctx.dates.cls('2027-01-06', 'active');
assert(monthNode === '', 'метка: +месяц → нейтральная (без подсветки), как в дереве');

assert(groupByTitle('Без срока') && cardIds(groupByTitle('Без срока'))[0] === 'tN', 'лента: задача без срока → «Без срока»');
assert(els['current-groups'].children.every((g) => !g.className.includes('is-done')),
  'лента: по умолчанию выполненные не показаны');

// ---------- Фильтр по разделу ----------
els['tasks-section'].children = [
  { value: '', textContent: 'Все разделы' },
  { value: 'r1', textContent: 'Личное' },
  { value: 'r2', textContent: 'Работа' }
];
els['tasks-section'].value = 'r1';
els['tasks-section'].change();
assert(groupByTitle('Сегодня') && cardIds(groupByTitle('Сегодня')).length === 1 &&
  !groupByTitle('Без срока'), 'фильтр раздел=Личное: задача «Без срока» (Работа) скрыта');
els['tasks-section'].value = '';
els['tasks-section'].change();

// ---------- Фильтр по статусу ----------
els['tasks-status'].value = 'done';
els['tasks-status'].change();
const gDone = groupByTitle('Выполненные');
assert(gDone && cardIds(gDone).includes('tD'), 'фильтр статус=Выполненные: группа «Выполненные» с задачей');
assert(gDone.className.includes('is-done'), 'фильтр: группа выполненных помечена is-done');
const doneBadge = cardsIn(gDone).find((c) => c.dataset.taskId === 'tD').children[0].children
  .find((c) => String(c.className).includes('due-badge'));
assert(doneBadge.className.includes('is-done'), 'метка: выполненная → is-done (без подсветки срока)');
els['tasks-status'].value = 'all';
els['tasks-status'].change();
assert(groupByTitle('Выполненные') && groupByTitle('Сегодня'), 'фильтр статус=Все: и активные, и выполненные');

// ---------- Поиск по названию ----------
els['tasks-status'].value = 'active';
els['tasks-status'].change();
els['tasks-search'].value = 'рассада';
els['tasks-search'].input();
assert(groupByTitle('Сегодня') && cardsIn(groupByTitle('Сегодня')).length === 1 &&
  !groupByTitle('Просрочено'), 'поиск «рассада»: осталась одна задача «Сегодня»');
els['tasks-search'].value = 'полив';
els['tasks-search'].input();
assert(groupByTitle('Просрочено') && !groupByTitle('Сегодня'), 'поиск «полив»: только «Просрочено»');
els['tasks-search'].value = 'ззз';
els['tasks-search'].input();
assert(els['current-groups'].children.some((c) => String(c.className).includes('current-empty')) &&
  /ззз/.test(els['current-groups'].children[0].textContent), 'поиск без результата: empty-state с запросом');

console.log(fails ? ('\nПРОВАЛЕНО: ' + fails) : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
