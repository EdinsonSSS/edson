// Смоук-тест правки 7.12.2026: автоофлайн без входа (режимы белых списков).
// - boot без валидного токена: короткая проба сервера; сеть молчит —
//   интерфейс открывается офлайн (без экрана «Вход»), плашка в меню;
// - офлайн-правки без логина встают в очередь; runSync не выкидывает
//   на вход, а checkLink при появлении связи предлагает войти в плашке;
// - экран входа: сетевая ошибка показывает кнопку «Работать офлайн»;
// - prepareForLogin: очередь и её узлы переживают вход (в отличие от
//   resetForLogin при выходе), после логина sync доигрывает очередь.
// Запуск: node scripts/test_offline.js (из корня репо или песочницы)
'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

// ---------- Стабы DOM ----------
function makeEl(tag) {
  const el = {
    tagName: tag, children: [], listeners: {}, className: '', textContent: '',
    value: '', hidden: false, disabled: false, dataset: {}, type: '',
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    appendChild(c) { this.children.push(c); return c; },
    contains() { return false; },
    focus() {}, select() {},
    querySelector() { return null; },
    remove() {}
  };
  Object.defineProperty(el, 'innerHTML', { set() { el.children = []; }, get() { return ''; } });
  return el;
}

const ids = ['editor-empty', 'editor-form', 'date-fields',
  'field-title', 'field-status', 'field-due', 'field-remind', 'field-note',
  'editor-warn', 'btn-save', 'btn-delete', 'tree',
  'tree-add-task', 'tree-add-branch', 'sync-status', 'sync-bar', 'btn-sync',
  'btn-logout', 'btn-login', 'app-shell', 'login-screen', 'login-form',
  'login-username', 'login-password', 'login-remember', 'login-submit',
  'login-error', 'login-offline',
  'tree-toggle', 'tree-panel', 'tasks-search', 'tasks-section',
  'tasks-status', 'current-groups',
  'btn-export', 'btn-import', 'import-file'];
const els = {};
ids.forEach((id) => { els[id] = makeEl('div'); });

const menuNav = makeEl('nav');
menuNav.className = 'site-menu';
const menuList = makeEl('ul'); // список пунктов, куда app.js кладёт плашку
menuList.className = 'site-menu__list';

// ---------- Фейковый сервер и переключаемые режимы сети ----------
const ROOT_ID = '11111111-1111-4111-8111-111111111111';
let serverNodes = [
  { id: ROOT_ID, parentId: null, kind: 'root', title: 'Личное', status: 'active',
    note: null, updatedAt: '2026-12-07T08:00:00Z' }
];
let uuidSeq = 0;
const nextUuid = () => {
  uuidSeq += 1;
  return 'dddddddd-0000-4000-8000-' + String(uuidSeq).padStart(12, '0');
};
const nowStamp = () => '2026-12-07T09:00:00Z';

let hasToken = false;
let netMode = 'network'; // 'network' | 'unauth' | 'ok'
function apiErr(status) {
  return {
    name: 'ApiError', status: status,
    message: status === 0 ? 'Нет связи с сервером.' : 'Нужен токен.',
    isNetwork() { return this.status === 0; }
  };
}

global.PlansApi = {
  hasToken: () => hasToken,
  getAuth: () => (hasToken ? { username: 'edson' } : null),
  fetchPlans: () => {
    if (netMode === 'network') return Promise.reject(apiErr(0));
    if (netMode === 'unauth') return Promise.reject(apiErr(401));
    return Promise.resolve({ nodes: serverNodes.map((n) => Object.assign({}, n)),
      serverTime: nowStamp() });
  },
  login: () => {
    if (netMode === 'network') return Promise.reject(apiErr(0));
    if (netMode === 'unauth') return Promise.reject(apiErr(401));
    hasToken = true;
    return Promise.resolve({ token: 'tok', expiresAt: null, user: { username: 'edson' } });
  },
  logout: () => Promise.resolve({}),
  clearAuth: () => { hasToken = false; },
  saveAuth: () => {},
  createNode: (payload) => {
    const node = { id: nextUuid(), parentId: payload.parentId, kind: payload.kind,
      title: payload.title, note: payload.note || null,
      status: payload.status || 'active', updatedAt: nowStamp() };
    serverNodes.push(node);
    return Promise.resolve(Object.assign({}, node));
  },
  updateNode: (id, patch) => {
    const n = serverNodes.find((x) => x.id === id);
    if (!n) return Promise.reject({ name: 'ApiError', status: 404, message: 'нет узла' });
    Object.assign(n, patch, { updatedAt: nowStamp() });
    delete n.updatedAt_base;
    return Promise.resolve(Object.assign({}, n));
  },
  deleteNode: (id) => {
    serverNodes = serverNodes.filter((n) => n.id !== id);
    return Promise.resolve({});
  }
};
global.PlansNotify = { init: () => {}, start: () => {}, stop: () => {} };

global.window = global;
global.document = {
  getElementById: (id) => els[id] || null,
  createElement: (tag) => makeEl(tag),
  querySelector: (sel) => (sel === '#site-menu .site-menu' ? menuNav :
    sel === '#site-menu .site-menu__list' ? menuList : null),
  addEventListener: () => {},
  activeElement: null,
  readyState: 'complete',
  visibilityState: 'visible'
};
global.location = { hostname: 'edinsonsss.github.io' };
global.addEventListener = () => {};
global.confirm = () => true;
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

require(path.join(ROOT, 'store.js'));
require(path.join(ROOT, 'editor.js'));
require(path.join(ROOT, 'tree.js'));
require(path.join(ROOT, 'tasks.js'));
require(path.join(ROOT, 'sync.js'));
require(path.join(ROOT, 'io.js'));
require(path.join(ROOT, 'app.js'));

let fails = 0;
const assert = (cond, msg) => {
  if (cond) console.log('OK   ' + msg);
  else { fails++; console.log('FAIL ' + msg); }
};
const waitFor = async (cond, tries) => {
  for (let i = 0; i < (tries || 60); i++) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};
const submitLogin = () => {
  els['login-form'].listeners.submit.forEach((fn) => fn({ preventDefault() {} }));
};

const run = async () => {
  // ---------- 1. Boot без токена, сеть молчит (белые списки) ----------
  assert(await waitFor(() => els['app-shell'].hidden === false && els['login-screen'].hidden === true),
    'boot: проба не прошла — интерфейс открыт офлайн, экран «Вход» скрыт');
  assert(els['sync-bar'].hidden === false,
    'boot: плашка офлайна видна в меню без входа');
  assert(els['sync-status'].textContent.indexOf('Офлайн-режим без входа') !== -1,
    'boot: статус «Офлайн-режим без входа…»');
  assert(els['btn-login'].hidden === false && els['btn-logout'].hidden === true,
    'boot: в плашке «Войти» видна, «Выйти» (сброс очереди!) скрыта');

  // ---------- 2. Офлайн-правки без логина: очередь ----------
  PlanStore.replaceAll([{ id: ROOT_ID, parentId: null, kind: 'root', title: 'Личное',
    status: 'active', updatedAt: '2026-12-07T08:00:00Z' }]);
  const task = PlanStore.createNode({ parentId: ROOT_ID, kind: 'task', title: 'Офлайн-задача' });
  PlanStore.updateNode(ROOT_ID, { title: 'Личное и дом' }); // реальное изменение — отдельная update-операция
  assert(PlanStore.pendingCount() === 2,
    'офлайн без входа: create+update встали в очередь');
  assert(els['sync-status'].textContent.indexOf('в очереди: 2') !== -1,
    'плашка показывает число накопленных правок');

  // ---------- 3. runSync без токена не выкидывает на вход ----------
  netMode = 'network';
  PlansSync.runSync();
  await new Promise((r) => setTimeout(r, 60));
  assert(els['login-screen'].hidden === true && els['app-shell'].hidden === false,
    'runSync без токена: пользователь остаётся в офлайн-интерфейсе');
  assert(PlanStore.pendingCount() === 2, 'runSync без токена: очередь не тронута');

  // ---------- 4. Связь появилась — плашка предлагает войти ----------
  netMode = 'unauth'; // сервер ответил 401: ediai.ru достижим
  await PlansSync.checkLink();
  assert(els['sync-status'].textContent.indexOf('Связь с сервером есть') !== -1,
    'checkLink: ответ сервера (401) — «Связь с сервером есть…»');
  assert(els['login-screen'].hidden === true,
    'checkLink: автоперехода на вход нет — решение за пользователем');

  // ---------- 5. Кнопка «Войти» в плашке ----------
  els['btn-login'].listeners.click.forEach((fn) => fn({}));
  assert(els['login-screen'].hidden === false && els['app-shell'].hidden === true,
    '«Войти» в плашке открывает экран входа');
  assert(els['sync-bar'].hidden === true, 'на экране входа плашка скрыта');

  // ---------- 6. Сетевая ошибка входа — кнопка «Работать офлайн» ----------
  netMode = 'network';
  submitLogin();
  assert(await waitFor(() => els['login-offline'].hidden === false),
    'вход при недоступном сервере: появилась кнопка «Работать офлайн»');
  assert(els['login-error'].textContent.indexOf('Нет связи с сервером') !== -1,
    'вход при недоступном сервере: понятный текст ошибки');

  // ---------- 7. «Работать офлайн» возвращает в интерфейс ----------
  els['login-offline'].listeners.click.forEach((fn) => fn({}));
  assert(els['app-shell'].hidden === false && els['login-screen'].hidden === true,
    '«Работать офлайн»: интерфейс открыт, очередь цела');
  assert(PlanStore.pendingCount() === 2, 'после возврата в офлайн очередь: 2 операции');

  // ---------- 8. prepareForLogin: очередь переживает вход ----------
  PlanStore.prepareForLogin();
  assert(PlanStore.pendingCount() === 2,
    'prepareForLogin: очередь офлайн-правок не стёрта');
  assert(!!PlanStore.byId(ROOT_ID),
    'prepareForLogin: корень (родитель локальных созданий) сохранился');

  // ---------- 9. Успешный вход: очередь доигрывается на сервере ----------
  netMode = 'ok';
  submitLogin();
  assert(await waitFor(() => PlanStore.pendingCount() === 0),
    'после входа sync доиграл очередь (create+update ушли в базу)');
  const serverTask = serverNodes.find((n) => n.title === 'Офлайн-задача');
  assert(!!serverTask, 'офлайн-задача создана на сервере (новый UUID)');
  assert(!!PlanStore.byId(serverTask.id),
    'локальный id перемаплен на серверный, узел в дереве');
  assert(await waitFor(() => els['sync-status'].textContent.indexOf('Синхронизировано') !== -1),
    'плашка: «Синхронизировано» после успешного входа');
  assert(els['btn-logout'].hidden === false && els['btn-login'].hidden === true,
    'с токеном: «Выйти» видна, «Войти» скрыта');

  // ---------- 10. Контракты файлов ----------
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert(html.includes('id="btn-login"') && html.includes('id="login-offline"'),
    'index.html: кнопки «Войти» (плашка) и «Работать офлайн» (экран входа)');
  const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert(appSrc.includes('probeServerThenMaybeOffline') &&
    appSrc.includes('enterOfflineWithoutLogin') &&
    appSrc.includes('PlanStore.prepareForLogin()'),
    'app.js: проба при загрузке, автоофлайн, prepareForLogin при входе');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8');
  assert(syncSrc.includes('startOfflineProbes') && syncSrc.includes('checkLink'),
    'sync.js: периодические пробы связи без токена');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'api.js'), 'utf8');
  assert(apiSrc.includes('function fetchPlans(opts)'),
    'api.js: fetchPlans принимает opts (timeoutMs пробы)');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert(css.includes('.login-offline-btn'),
    'styles.css: стиль кнопки «Работать офлайн»');

  PlansSync.stopOfflineProbes();
  PlansSync.stopPeriodic();
  console.log(fails ? '\nЕСТЬ ПРОВАЛЫ: ' + fails : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
  process.exit(fails ? 1 : 0);
};

run().catch(function (err) {
  console.error('ТЕСТ УПАЛ:', err);
  process.exit(1);
});
