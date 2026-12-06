# Портал «Планы и задачи» (Edson)

Локальная-first страница планов: дерево «Раздел → Направление → Задача»,
редактор с полем «Описание», лента «Текущие задачи» (в левой колонке под
деревом), напоминания браузера.
Чистый HTML+JS без фреймворков; данные живут в `localStorage` и
синхронизируются с API на ediai.ru (репо `edson-api`, приватный). Офлайн
правки уходят в очередь операций и доотправляются после восстановления
связи. Плашка входа/синхронизации живёт в панели меню, а не над контентом.

- GitHub Pages: <https://edinsonsss.github.io/edson/>
- Прод (AdminVPS, document-root `public_html`): <https://ediai.ru/>

## Структура

| Файл | Назначение |
|---|---|
| `index.html` | страница портала (в корне, `plans/` больше нет) |
| `store.js` | данные: кэш `plans.cache.v1`, очередь операций `plans.queue.v1`, CRUD |
| `api.js` | HTTP-клиент, bearer-токен, BASE (same-origin на ediai.ru, абс. на Pages) |
| `sync.js` | проигрывание очереди, ребейз 409, фоновая синхронизация 60 с |
| `tree.js` | дерево: «＋/✕» в строке, счётчики «готово/всего», клавиатура, фокус в названии при создании |
| `editor.js` | форма узла: «Описание» (note), даты только у задач (у разделов/направлений блок дат скрыт), мягкая валидация |
| `tasks.js` | «Текущие задачи» (левая колонка под деревом): группы по срокам, фильтры, поиск по названию и описанию, «Готово» |
| `notify.js` | напоминания по `remindAt`: таймер 1 мин, дедуп 1/день, плашка |
| `app.js` | каркас: UI-состояние, вход/выход, сборка модулей, плашка синхронизации в меню |
| `menu.css`, `menu.js` | общее меню сайта |
| `styles.css` | стили, тёмная тема авто, мобильная шторка 720/480px |
| `scripts/` | смоук-тесты этапов (node, без зависимостей) |

## Тесты

```bash
node scripts/test_stage6.js    # редактор: валидация, «Готово» (18 проверок)
node scripts/test_stage7.js    # лента: группы, фильтры, поиск (18 проверок)
node scripts/test_stage8.js    # напоминания: каналы, дедуп, плашка (19)
node scripts/test_stage9.js    # мобильная адаптация: контракт styles.css (14)
node scripts/test_fix_dates.js # правка 6.12: даты при создании, скрытие блока дат, сохранение kind (14)
node scripts/test_note.js      # правка 6.12: поле «Описание», локальный режим, авто-включение (16)
node scripts/test_menubar.js   # правка 6.12: плашка в меню, поиск по описанию, раскладка (22)
```

## Поле «Описание» (note) — статус синхронизации

Клиент готов, бэкенд (`edson-api`) ждёт миграции `note TEXT NULL` и правок
`src/plans.php` (см. пакет в `download/edson-api-note/` при подготовке —
спецификация и PHP-фрагменты). Пока сервер не возвращает `note` у узлов в
`GET /plans`, описания хранятся **только в этом браузере** и на сервер не
отправляются (очередь операций не засоряется, 422 исключён). Как только
сервер начнёт возвращать `note`, клиент сам включит синхронизацию: поставит
в очередь описания существующих узлов и отправит новые правки. Если сервер
отклонит `note` (422), поддержка автоматически откатится в локальный режим.

## Деплой на GitHub Pages

Автоматический: push в `main` → Pages пересобирает. Ничего делать не нужно.

## Деплой на сервер ediai.ru

AdminVPS, ispmanager, PHP 8.5+, MySQL на localhost, document-root `public_html`,
root-доступа и Node нет. Из рабочей копии на сервере:

```bash
cd ~/src/edson && git pull origin main
# одноразово (портал больше не в подпапке):
rm -rf ~/www/ediai.ru/public_html/plans
# файлы портала (без .git и тестов; БЕЗ --delete, чтобы не тронуть api/):
rsync -av --exclude='.git' --exclude='.sourcecraft' --exclude='scripts' \
  ~/src/edson/ ~/www/ediai.ru/public_html/
```

`public_html/api/` — это отдельный приватный репо `edson-api`, его rsync
не затрагивает. Файл-лимит: JS-модули этапов 5–9 — ≤ 300 строк
(`store.js` и `styles.css` — исторические исключения).

## API (репо `edson-api`)

- `POST /api/index.php?route=/auth/login` — bearer-токен (remember → 30 дней),
- `POST /api/index.php?route=/auth/logout`, `GET …route=/plans`,
- `POST/PATCH/DELETE …route=/plans/nodes` — операции над узлами;
- коды 401/404/409/422/429; CORS allow-list: `ediai.ru`, `edinsonsss.github.io`.

## Пользователь: создание и сброс пароля

Пароли хранятся bcrypt-хэшем (см. миграции `edson-api/sql/migrations/`,
точные имена таблиц и полей — там же; ниже условно `users`).

```bash
# на сервере: сгенерировать хэш
php -r "echo password_hash('НОВЫЙ-ПАРОЛЬ', PASSWORD_DEFAULT), PHP_EOL;"
```

```sql
-- создание пользователя:
INSERT INTO users (username, password_hash) VALUES ('edson', '<хэш>');
-- сброс пароля:
UPDATE users SET password_hash = '<хэш>' WHERE username = 'edson';
```

## Бэкап БД (cron с ротацией 14 дней)

```bash
crontab -e
# 03:10 ежедневно, дамп в ~/backups, старше 14 дней — удалить:
10 3 * * * mysqldump -uDB_USER -p"DB_PASS" DB_NAME | gzip > ~/backups/edson-$(date +\%F).sql.gz && find ~/backups -name 'edson-*.sql.gz' -mtime +14 -delete
```

(`DB_USER`/`DB_PASS`/`DB_NAME` — из конфига `edson-api`; каталог `~/backups`
создать заранее. В ispmanager бэкапы настраиваются и через панель.)

## Хранилище браузера (localStorage)

| Ключ | Содержимое |
|---|---|
| `plans.cache.v1` | кэш дерева узлов (включая `note` — описание узла) |
| `plans.queue.v1` | несинхронизированные операции (без `note`, пока сервер его не принимает) |
| `plans.ui.v1` | раскрытые узлы, выбор |
| `plans.notify.v1` | показанные напоминания (дедупликация) |

При странных состояниях: выйти → DevTools → Application → Local Storage →
удалить ключи `plans.*` → войти заново (дерево придёт с сервера).
