// Смоук-тест этапа 8: напоминания браузера (notify.js).
// Критерии плана: разрешение после входа, таймер раз в минуту, remindAt,
// дедупликация в течение дня, inline-плашка при возврате фокуса вкладки.
// Запуск: из корня репо — node scripts/test_stage8.js (или из песочницы)
'use strict';

// Корень репо: scripts/ рядом с index.html (в репо) либо ../repo-edson (песочница)
const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

// ---------- Моки DOM ----------
function makeEl(tag) {
  const el = {
    tagName: tag, children: [], listeners: {}, className: '', textContent: '',
    dataset: {}, type: '',
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    click() { (this.listeners.click || []).forEach((fn) => fn({ stopPropagation() {} })); },
    remove() { lastBanner = null; }
  };
  return el;
}

let lastBanner = null;
const docListeners = {};
const appShell = makeEl('div');
appShell.insertBefore = (node) => { appShell.children.unshift(node); lastBanner = node; return node; };

let visibility = 'visible';
global.document = {
  visibilityState: 'visible',
  getElementById: (id) => (id === 'app-shell' ? appShell : null),
  createElement: (tag) => makeEl(tag),
  querySelector: (sel) => (sel === '.notify-banner' ? lastBanner : null),
  addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
  removeEventListener: (ev, fn) => { docListeners[ev] = (docListeners[ev] || []).filter((f) => f !== fn); }
};
global.window = { location: { hostname: 'ediai.ru' }, focus: () => {} };

const mem = {};
global.localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = v; },
  removeItem: (k) => { delete mem[k]; }
};

// ---------- Мок Notification ----------
let perm = 'granted';
const created = [];
global.Notification = function (title, opts) {
  this.title = title; this.opts = opts; created.push(this);
  this.addEventListener = () => {};
};
Object.defineProperty(global.Notification, 'permission', { get: () => perm });
global.Notification.requestPermission = (cb) => { perm = 'granted'; if (cb) cb('granted'); return Promise.resolve('granted'); };
global.window.Notification = global.Notification; // notify.js смотрит window.Notification

// ---------- Данные ----------
function isoLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}
const now = new Date();
const isoMinAgo = (m) => isoLocal(new Date(now.getTime() - m * 60000));
const isoInMin = (m) => isoLocal(new Date(now.getTime() + m * 60000));

const NODES = [
  { id: 'r1', kind: 'root', parentId: null, title: 'Личное', status: 'active', dueDate: null, remindAt: null },
  { id: 't1', kind: 'task', parentId: 'r1', title: 'Полить рассаду', status: 'active', dueDate: '2026-12-07', remindAt: isoMinAgo(10) },
  { id: 't2', kind: 'task', parentId: 'r1', title: 'Старое напоминание', status: 'active', dueDate: null, remindAt: isoMinAgo(2000) },
  { id: 't3', kind: 'task', parentId: 'r1', title: 'Уже сделано', status: 'done', dueDate: null, remindAt: isoMinAgo(5) },
  { id: 't4', kind: 'task', parentId: 'r1', title: 'Будущее напоминание', status: 'active', dueDate: null, remindAt: isoInMin(30) }
];
global.PlanStore = { getAll: () => NODES.slice() };

const selected = [];
const ctx = { select: (id) => selected.push(id), dates: { formatRu: (iso) => iso } };
require(ROOT + '/notify.js');
const PN = global.window.PlansNotify;
PN.init(ctx);

let fails = 0;
const assert = (cond, msg) => { if (cond) { console.log('OK   ' + msg); } else { fails++; console.log('FAIL ' + msg); } };
const createdLen = () => created.length;
const dedupe = () => JSON.parse(mem['plans.notify.v1'] || '{}');

// ---------- 1. Разрешение запрашивается при старте ----------
perm = 'granted';
PN.start(); PN.stop();
assert(createdLen() === 1, 'сработавшее напоминание t1 показано браузером');
assert(created[0].title === 'План: Полить рассаду', 'заголовок уведомления содержит задачу');
assert(created[0].opts.body.includes('срок 2026-12-07'), 'тело уведомления содержит срок');
console.log('     (t1: remindAt 10 минут назад → уведомление)');
assert(!!dedupe()['t1'], 'дедупликация: t1 помечен на сегодня');
assert(!dedupe()['t2'] && !dedupe()['t3'] && !dedupe()['t4'],
  'старое (>24ч), выполненное и будущее — не показаны');

// ---------- 2. Повторный тик: дедупликация в течение дня ----------
const before = createdLen();
PN.start(); PN.stop();
assert(createdLen() === before, 'повторный тик в тот же день: дубликата нет');

// ---------- 3. Скрытая вкладка: очередь + плашка при возврате фокуса ----------
NODES.push({ id: 't6', kind: 'task', parentId: 'r1', title: 'Позвонить в банк', status: 'active', dueDate: null, remindAt: isoMinAgo(3) });
global.document.visibilityState = 'hidden';
const before2 = createdLen();
PN.start();
assert(createdLen() === before2 + 1, 'в скрытой вкладке браузерное уведомление всё равно показано');
assert(!lastBanner, 'в скрытой вкладке плашка не показывается');
global.document.visibilityState = 'visible';
(docListeners.visibilitychange || []).forEach((fn) => fn());
assert(!!lastBanner && lastBanner.className === 'notify-banner', 'возврат фокуса: inline-плашка показана');
assert(lastBanner.children[0].children[0].textContent === 'Напоминания', 'плашка: заголовок «Напоминания»');
assert(lastBanner.children[1].textContent.includes('Позвонить в банк') &&
  lastBanner.children[1].textContent.includes(isoMinAgo(3).slice(11, 16)),
  'плашка: пункт с задачей и временем напоминания');
lastBanner.children[1].click();
assert(selected.includes('t6'), 'клик по пункту плашки выбирает узел в дереве');
assert(!lastBanner, 'клик по пункту закрывает плашку');
(docListeners.visibilitychange || []).forEach((fn) => fn());
assert(!lastBanner, 'очередь пуста: повторный focus не рисует плашку заново');
PN.stop();

// ---------- 4. Уведомления запрещены: плашка — резервный канал ----------
perm = 'denied'; // пользователь отклонил запрос разрешения
NODES.push({ id: 't7', kind: 'task', parentId: 'r1', title: 'Оплатить счёт', status: 'active', dueDate: null, remindAt: isoMinAgo(1) });
const before3 = createdLen();
PN.start();
assert(createdLen() === before3, 'без разрешения браузерных уведомлений нет');
assert(!!lastBanner, 'плашка показывается прямо на видимой вкладке (резервный канал)');
lastBanner.children[0].children[1].click(); // «Понятно»
assert(!lastBanner, 'кнопка «Понятно» закрывает плашку');
PN.stop();

// ---------- 5. stop() снимает таймер и слушателя ----------
assert((docListeners.visibilitychange || []).length === 0, 'stop(): слушатель visibilitychange снят');
assert(!lastBanner, 'stop(): плашка убрана');

console.log(fails ? ('\nПРОВАЛЕНО: ' + fails) : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
