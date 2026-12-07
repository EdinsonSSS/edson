// Смоук-тест правки 3 (6.12.2026): плашка входа/синхронизации в панели меню.
// - app.js переносит #sync-bar внутрь nav.site-menu (панель меню);
// - renderBar: без токена плашка скрыта, с токеном видна и показывает
//   «имя · статус»;
// - sync.js определяет поддержку note по GET /plans (все узлы с полем);
// - контракт index.html/styles.css: textarea описания, блок дат в одной
//   строке (только у задач), «Текущие задачи» слева под деревом,
//   стили плашки в меню (десктоп + мобильная строка).
// Запуск: node scripts/test_menubar.js (из корня репо или песочницы)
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
  'btn-logout', 'btn-login', 'login-offline', 'app-shell', 'login-screen', 'login-form', 'login-username',
  'login-password', 'login-remember', 'login-submit', 'login-error',
  'tree-toggle', 'tree-panel', 'tasks-search', 'tasks-section',
  'tasks-status', 'current-groups',
  'btn-export', 'btn-import', 'import-file'];
const els = {};
ids.forEach((id) => { els[id] = makeEl('div'); });

const menuNav = makeEl('nav');
menuNav.className = 'site-menu';
const menuList = makeEl('ul'); // список пунктов, куда app.js кладёт плашку
menuList.className = 'site-menu__list';

let hasToken = true;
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
global.location = { hostname: 'ediai.ru' };
global.addEventListener = () => {};
global.confirm = () => true;
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const SERVER_NODES = [
  { id: '11111111-1111-1111-1111-111111111111', parentId: null, kind: 'root',
    title: 'Личное', status: 'active', note: null },
  { id: '22222222-2222-2222-2222-222222222222', parentId: '11111111-1111-1111-1111-111111111111',
    kind: 'branch', title: 'Огород', status: 'active', note: '' }
];
global.PlansApi = {
  hasToken: () => hasToken,
  getAuth: () => ({ username: 'edson' }),
  fetchPlans: () => Promise.resolve({ nodes: SERVER_NODES, serverTime: '2026-12-06T10:00:00Z' })
};
global.PlansNotify = { init: () => {}, start: () => {}, stop: () => {} };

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

const run = async () => {
  // app.js при init сам запускает runSync — ждём его завершения (GET -> replaceAll)
  const waitFor = async (cond, tries) => {
    for (let i = 0; i < (tries || 50); i++) {
      if (cond()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };

  // ---------- 1. Плашка перенесена в панель меню ----------
  const syncLi = menuList.children.find((li) => li.children.indexOf(els['sync-bar']) !== -1);
  assert(!!syncLi && String(syncLi.className).indexOf('site-menu__sync') !== -1,
    'app.js: #sync-bar перенесён внутрь списка пунктов меню (site-menu__list)');
  assert(els['app-shell'].children.indexOf(els['sync-bar']) === -1,
    'app.js: из app-shell плашка убрана');

  // ---------- 2. С токеном плашка видна, статус с именем пользователя ----------
  assert(await waitFor(() => !!PlanStore.byId('22222222-2222-2222-2222-222222222222')),
    'sync: после GET дерево заменено серверными узлами');
  assert(els['sync-bar'].hidden === false, 'renderBar: с токеном плашка видна');
  assert(els['sync-status'].textContent.indexOf('edson · ') === 0,
    'renderBar: статус начинается с имени пользователя');
  assert(els['sync-status'].textContent.indexOf('Синхронизировано') !== -1,
    'renderBar: статус «Синхронизировано» после успешного GET');

  // ---------- 3. Определение поддержки note по ответу сервера ----------
  assert(PlanStore.serverNoteSupport() === true,
    'sync: сервер вернул note у всех узлов — поддержка включена');
  assert(PlanStore.byId('22222222-2222-2222-2222-222222222222').note === '',
    'sync: значение note из ответа сервера сохранено');

  // ---------- 4. Без токена плашка скрыта ----------
  hasToken = false;
  PlansSync.renderBar();
  assert(els['sync-bar'].hidden === true, 'renderBar: без токена плашка скрыта');

  // ---------- 4a. Поиск по названию И по описанию (tasks.js) ----------
  hasToken = true;
  const q = PlanStore.createNode({ parentId: '11111111-1111-1111-1111-111111111111',
    kind: 'task', title: 'Полить рассаду', note: 'Следить за влажностью грунта' });
  PlanStore.updateNode(q.id, { status: 'active' });
  function searchFinds(term, expect) {
    els['tasks-search'].value = term;
    els['tasks-search'].listeners.input.forEach(function (fn) { fn({ target: els['tasks-search'] }); });
    let found = false;
    (function walk(node) {
      if (node.textContent && node.textContent.indexOf(expect) !== -1) found = true;
      node.children.forEach(walk);
    })(els['current-groups']);
    return found;
  }
  assert(searchFinds('полить', 'Полить рассаду'), 'поиск: находит по названию');
  assert(searchFinds('влажностью', 'Полить рассаду'), 'поиск: находит по описанию');
  assert(!searchFinds('несуществующее', 'Полить рассаду'), 'поиск: по несуществующему задач нет');
  els['tasks-search'].value = '';
  els['tasks-search'].listeners.input.forEach(function (fn) { fn({ target: els['tasks-search'] }); });

  // ---------- 5. Контракт index.html ----------
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert(html.includes('id="sync-bar"'), 'index.html: у плашки есть id="sync-bar"');
  assert(html.includes('<textarea id="field-note"'), 'index.html: textarea описания');
  assert(html.includes('id="date-fields"'), 'index.html: блок дат в одной строке (id="date-fields")');
  assert(!html.includes('editor-heading') && !html.includes('kind-badge'),
    'index.html: верхняя строчка «Задача — название» убрана');
  assert(!html.includes('dates-hint'),
    'index.html: подсказка про даты убрана (блок дат скрывается целиком)');
  assert(html.includes('class="left-column"') &&
    html.indexOf('id="tree-panel"') < html.indexOf('id="current-panel"') &&
    html.indexOf('id="current-panel"') < html.indexOf('id="editor-panel"'),
    'index.html: «Текущие задачи» слева под деревом, редактор справа');

  // ---------- 6. Контракт styles.css ----------
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert(css.includes('.site-menu .sync-bar'), 'styles.css: компактный вид плашки в меню');
  assert(css.includes('flex: 1 0 100%') && css.includes('.site-menu__sync'),
    'styles.css: на мобильном плашка — внутри гамбургера, отдельной строкой');
  assert(css.includes('#editor-form textarea'), 'styles.css: стили textarea описания');
  assert(css.includes('.field-row') && css.includes('.left-column'),
    'styles.css: строка дат в две колонки и левая колонка с задачами');

  // ---------- 7. Офлайн и import/export (правка 7.12.2026) ----------
  assert(html.includes('id="btn-export"') && html.includes('id="btn-import"') &&
    html.includes('id="import-file"'),
    'index.html: кнопки «Экспорт»/«Импорт» и скрытый file-input');
  assert(html.indexOf('<script src="io.js" defer></script>') !== -1 &&
    html.indexOf('io.js') < html.indexOf('app.js'),
    'index.html: io.js подключён до app.js');
  assert(typeof PlansIO === 'object' && typeof PlansIO.importText === 'function',
    'io.js: модуль PlansIO загружен');
  assert(els['btn-export'].listeners.click && els['btn-export'].listeners.click.length === 1 &&
    els['btn-import'].listeners.click && els['btn-import'].listeners.click.length === 1,
    'PlansIO.init: кнопки экспорта/импорта привязаны к обработчикам');
  const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert(appSrc.includes("addEventListener('offline'") && appSrc.includes('PlansSync.markOffline()'),
    'app.js: потеря связи сразу отражается в плашке (offline -> markOffline)');
  assert(appSrc.includes('PlansIO.init(ctx)'), 'app.js: PlansIO встроен в сборку модулей');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8');
  assert(syncSrc.includes('reconcileImportedCreates'),
    'sync.js: импорт без дубликатов (сверка UUID create-операций с сервером)');
  assert(css.includes('flex-wrap') && css.includes('.panel-actions'),
    'styles.css: четыре кнопки шапки переносятся на узкой колонке');

  PlansSync.stopPeriodic();
  console.log(fails ? '\nЕСТЬ ПРОВАЛЫ: ' + fails : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
  process.exit(fails ? 1 : 0);
};

run().catch(function (err) {
  console.error('ТЕСТ УПАЛ:', err);
  process.exit(1);
});
