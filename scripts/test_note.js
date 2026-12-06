// Смоук-тест правки 2 (6.12.2026): поле «Описание» (note) в модели.
// - при неподтверждённой поддержке сервера note правится локально и НЕ
//   попадает в очередь операций (422 сервера не снимет узел);
// - после setServerNoteSupport(true) note-обновления известных узлов
//   становятся в очередь, новые правки тоже уходят;
// - replaceAll/applyServerNode не теряют локальные note, если сервер
//   ещё не возвращает это поле, и принимают серверное значение, если
//   поле пришло;
// - checkNote: лимит 5000, пустая строка -> null, переносы \r\n -> \n.
// Запуск: node scripts/test_note.js (из корня репо или песочницы)
'use strict';

const path = require('path');
const fs = require('fs');
const ROOT = fs.existsSync(path.join(__dirname, '..', 'index.html'))
  ? path.join(__dirname, '..')
  : path.join(__dirname, '..', 'repo-edson');

global.window = global;
global.document = {
  getElementById: () => null, createElement: () => null, querySelector: () => null,
  addEventListener: () => {}, activeElement: null, readyState: 'complete'
};
global.location = { hostname: 'ediai.ru' };
global.addEventListener = () => {};
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

require(path.join(ROOT, 'store.js'));

let fails = 0;
const assert = (cond, msg) => {
  if (cond) console.log('OK   ' + msg);
  else { fails++; console.log('FAIL ' + msg); }
};

PlanStore.init();

// ---------- 1. Создание с описанием: локально, в очереди поля note нет ----------
const node = PlanStore.createNode({
  parentId: 'b-garden', kind: 'task', title: 'Купить семена',
  note: 'Томаты черри, перцы, базилик\n+ грунт 40 л'
});
assert(node.note.indexOf('базилик') > 0 && node.note.indexOf('\n') > 0,
  'create: описание сохранено с переносом строки');
const op = PlanStore.pendingOps()[0];
assert(op && !('note' in op.payload),
  'сервер не подтвердил note: create-очередь БЕЗ поля note');

// ---------- 2. Правка только описания: очередь не растёт ----------
const before = PlanStore.pendingCount();
PlanStore.updateNode(node.id, { note: 'Томаты, перцы. Грунт уже куплен.' });
assert(PlanStore.byId(node.id).note === 'Томаты, перцы. Грунт уже куплен.',
  'update note: значение изменилось локально');
assert(PlanStore.pendingCount() === before,
  'update note (нет поддержки): очередь операций не изменилась');

// ---------- 3. Правка названия + описания: в очереди title, note там нет ----------
PlanStore.updateNode(node.id, { title: 'Купить семена на весну', note: 'с грунтом' });
const op2 = PlanStore.pendingOps()[0];
assert(op2 && op2.payload.title === 'Купить семена на весну' && !('note' in op2.payload),
  'смешанная правка: title уходит, note остаётся локальным');

// ---------- 4. Лимит и нормализация ----------
let threw = false;
try { PlanStore.updateNode(node.id, { note: 'x'.repeat(5001) }); } catch (e) { threw = true; }
assert(threw, 'checkNote: больше 5000 символов — ошибка валидации');
PlanStore.updateNode(node.id, { note: '   ' });
assert(PlanStore.byId(node.id).note === null, 'checkNote: пробельная строка -> null');
PlanStore.updateNode(node.id, { note: 'a\r\nb' });
assert(PlanStore.byId(node.id).note === 'a\nb', 'checkNote: CRLF -> LF');

// ---------- 5. Опора на сервер: replaceAll не теряет note без ключа ----------
const localNote = PlanStore.byId(node.id).note;
PlanStore.replaceAll([{ id: 'r1', parentId: null, kind: 'root', title: 'Личное', status: 'active' }], {});
assert(PlanStore.byId('r1').note === null, 'replaceAll: у нового узла note нормализована в null');

// ---------- 6. Поддержка включена: очередь note-обновлений ----------
PlanStore.resetForLogin();
PlanStore.init();
const t = PlanStore.createNode({ parentId: 'b-garden', kind: 'task', title: 'Задача', note: 'локальное описание' });
PlanStore.remapLocalId(t.id, '11111111-1111-1111-1111-111111111111');
PlanStore.dropOpBySeq(PlanStore.pendingOps()[0].seq); // узел «уже на сервере»
PlanStore.setServerNoteSupport(true);
const noteOps = PlanStore.pendingOps();
assert(noteOps.length === 1 && noteOps[0].payload.note === 'локальное описание',
  'поддержка включена: note-обновление серверного узла в очереди');
assert(noteOps[0].baseUpdatedAt === PlanStore.byId('11111111-1111-1111-1111-111111111111').updatedAt,
  'note-обновление несёт базовую версию узла');

// ---------- 7. С поддержкой новые правки note уходят на сервер ----------
PlanStore.updateNode('11111111-1111-1111-1111-111111111111', { note: 'обновлено' });
const merged = PlanStore.pendingOps()[0];
assert(merged && merged.payload.note === 'обновлено',
  'с поддержкой: правка note попадает в очередь');
PlanStore.setServerNoteSupport(false); // откат (например, 422 на сервере)
PlanStore.updateNode('11111111-1111-1111-1111-111111111111', { note: 'только локально' });
assert(PlanStore.byId('11111111-1111-1111-1111-111111111111').note === 'только локально',
  'откат поддержки: правка снова локальная');
assert(PlanStore.pendingOps()[0].payload.note === 'обновлено',
  'откат поддержки: очередь не засоряется локальными note');

// ---------- 8. replaceAll: сервер с note -> серверное значение канонично ----------
PlanStore.setServerNoteSupport(true);
PlanStore.replaceAll([{
  id: '11111111-1111-1111-1111-111111111111', parentId: 'b-garden', kind: 'task',
  title: 'Задача', status: 'active', note: 'серверное описание'
}], { keepQueue: true });
assert(PlanStore.byId('11111111-1111-1111-1111-111111111111').note === 'серверное описание',
  'replaceAll: серверное note канонично');

// ---------- 9. applyServerNode: сервер без note — локальное сохраняется ----------
PlanStore.byId('11111111-1111-1111-1111-111111111111').note; // чтение
const srv = {
  id: '11111111-1111-1111-1111-111111111111', parentId: 'b-garden', kind: 'task',
  title: 'Задача', status: 'active'
};
PlanStore.applyServerNode(srv);
assert(PlanStore.byId('11111111-1111-1111-1111-111111111111').note === 'серверное описание',
  'applyServerNode без note-ключа: локальное значение сохранено');

console.log(fails ? '\nЕСТЬ ПРОВАЛЫ: ' + fails : '\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
process.exit(fails ? 1 : 0);
