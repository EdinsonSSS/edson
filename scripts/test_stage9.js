// Смоук-тест этапа 9: мобильная адаптация.
// Критерии плана: шторка дерева (720px), цели нажатий ≥ 40px на тач-экране,
// empty-state, prefers-reduced-motion. Проверяем контракт styles.css и
// связку app.js (закрытие шторки при выборе узла) / index.html (кнопка шторки).
// Запуск: из корня репо — node scripts/test_stage9.js (или из песочницы)
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');
const css = fs.readFileSync(ROOT + '/styles.css', 'utf8');
const html = fs.readFileSync(ROOT + '/index.html', 'utf8');
const app = fs.readFileSync(ROOT + '/app.js', 'utf8');

let fails = 0;
const assert = (cond, msg) => { if (cond) { console.log('OK   ' + msg); } else { fails++; console.log('FAIL ' + msg); } };

// ---------- Шторка дерева ----------
assert(css.includes('@media (max-width: 720px)'), 'styles.css: блок мобильной версии 720px');
assert(css.includes('.panel-tree.is-drawer-open { transform: translateX(0); }'),
  'шторка: класс is-drawer-open раскрывает панель');
assert(html.includes('id="tree-toggle"') && html.includes('class="panel panel-tree" id="tree-panel"'),
  'index.html: кнопка шторки и панель дерева на месте');
assert(app.includes("classList.toggle('is-drawer-open')") &&
  app.includes("panel.classList.contains('is-drawer-open')"),
  'app.js: кнопка открывает шторку, выбор узла её закрывает');
assert(css.includes('.tree-toggle { display: none; }'),
  'на десктопе кнопка шторки скрыта');

// ---------- Цели нажатий (внутри блока 720px) ----------
const m720 = css.slice(css.indexOf('@media (max-width: 720px)'), css.indexOf('@media (max-width: 480px)'));
assert(m720.includes('.tree-row { min-height: 40px;'), 'цели нажатий: строка дерева ≥ 40px');
assert(m720.includes('.node-btn { width: 28px; height: 28px;'), 'цели нажатий: кнопки строк увеличены');
assert(m720.includes('.tree-actions { display: inline-flex; }'),
  'цели нажатий: кнопки «＋/✕» видны без hover (тач-экран)');
assert(m720.includes('.btn-small { min-height: 36px;'), 'цели нажатий: кнопки sync-бара и «Готово» ≥ 36px');
assert(m720.includes('min-height: 44px;'), 'цель нажатия: сама кнопка шторки ≥ 44px');

// ---------- Empty-state ----------
assert(/\.current-empty \{[\s\S]*?dashed[\s\S]*?\}/.test(css), 'empty-state: «Нет задач» оформлен пунктирной рамкой');
assert(/\.editor-empty \{[\s\S]*?dashed[\s\S]*?\}/.test(css), 'empty-state: панель редактора оформлена пунктирной рамкой');

// ---------- Reduced motion и узкие экраны ----------
assert(css.includes('@media (prefers-reduced-motion: reduce)') &&
  /\.panel-tree \{ transition: none; \}/.test(css.slice(css.indexOf('prefers-reduced-motion'))),
  'prefers-reduced-motion: анимация шторки отключена');
assert(css.includes('@media (max-width: 480px)'), '390px: отдельная подгонка под узкие экраны');

console.log(fails ? ('\nПРОВАЛЕНО: ' + fails) : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
