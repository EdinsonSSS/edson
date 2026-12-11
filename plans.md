# Edson — планер (рабочий файл проекта)

> Опорный документ для дальнейшей разработки. Обновлять при существенных правках.

## 1. Текущая ситуация (10.12.2026)

- **Что это:** персональный планер «Планы и задачи»: дерево «Раздел → Направление → Задача», редактор с описанием (note), лента «Текущие задачи», напоминания браузера, экспорт/импорт JSON.
- **Два репо:** фронтенд `EdinsonSSS/edson` (публичный, GitHub Pages) + бэкенд `EdinsonSSS/edson-api` (приватный, PHP+MySQL на ediai.ru).
- **Хостинг:** фронт — https://edinsonsss.github.io/edson/ и прод https://ediai.ru/ (AdminVPS, ispmanager, document-root `public_html`, PHP 8.5+, MySQL localhost, без Node/SSH-root); API — `public_html/api/` (тот же origin, CORS не нужен; Pages — по CORS allow-list).
- **Последние правки фронтенда (7–9.12):** офлайн-режим доведён до конца — автоофлайн без входа (проба сервера 5 с при загрузке), очередь правок переживает логин (`prepareForLogin`), экспорт/импорт JSON (объединение по id, идемпотентно, защита от дубликатов), плашка синхронизации в меню. Последний коммит — «Update menu.js» (9.12).
- **Последние правки бэкенда (4–6.12):** CORS allow-list, UTC-сессия БД, «план D» (корневой `index.php` → `public/index.php`, маршруты через `?route=`), поле `note` (миграция `0001_note_column.sql`, поддержка в `plans.php` GET/POST/PATCH).
- **Статус note:** код готов с обеих сторон; фронт сам включает синхронизацию описаний, когда сервер начинает возвращать `note` (после применения миграции 0001 на живой БД). На живой базе проверить: `DESCRIBE plan_nodes;`.
- **Известное ограничение:** в чистом браузере без кэша корневые разделы создаёт только сервер — первое включение нового устройства требует одного входа при наличии связи.
- **Правка 10.12.2026:** автостатус направлений и корней (`effectiveStatus`, ручная смена запрещена), корневой раздел не редактируется (подсказка вместо формы), фильтр дерева «только в работе» с кнопкой «Показать все» (состояние в `plans.ui.v1`), направления выделены цветом. Тест: `scripts/test_auto_status.js` (28). tree.js — 332 строки (лимит 300 превышал и раньше — 307).

## 2. Стеки

| Слой | Стек |
|---|---|
| Фронтенд | Vanilla HTML+CSS+JS (ES-модули, без фреймворков и сборки), localStorage, GitHub Pages |
| Бэкенд | PHP 8.5+, без фреймворков (`src/*.php`), Apache/nginx, «план D» `?route=` |
| БД | MySQL (PDO, UTC), миграции вручную `sql/migrations/` |
| Auth | bcrypt, bearer-токены (SHA-256 в БД, 12 ч / 30 дней remember), rate-limit 5/15 мин |
| Тесты | Node-смоук без зависимостей (`edson/scripts/test_*.js`, ~9 файлов) |
| Деплой | Pages: push в main; сервер: `git pull` + rsync (без `--delete`, исключая `.git/.sourcecraft/scripts`) |

## 3. Структура

### edson (фронтенд, корень сайта)
```
index.html        — страница портала
store.js          — данные: кэш plans.state.v1, очередь plans.queue.v1, CRUD (41 КБ, исключение из лимита)
api.js            — HTTP-клиент, bearer, BASE (same-origin / абсолютный на Pages)
sync.js           — проигрывание очереди, ребейз 409, фон 60 с, сверка с сервером
io.js             — экспорт/импорт JSON (plans-ГГГГ-ММ-ДД_ЧЧ-ММ.json)
tree.js           — дерево: +/✕, счётчики, клавиатура
editor.js         — форма узла: крошки, статус, «Описание», даты у задач
tasks.js          — лента «Текущие задачи»: группы по срокам, фильтры, поиск
notify.js         — напоминания remindAt: таймер 1 мин, дедуп 1/день
app.js            — каркас: UI-состояние, вход/выход, online/offline
menu.css/menu.js  — общее меню сайта; styles.css — тема, мобильная шторка 720/480
scripts/          — node-смоук-тесты этапов 6–9 + правок (dates/note/menubar/io/offline)
```
Лимит: файлы этапов 5–9 ≤ 300 строк (`store.js`, `styles.css` — исключения).

### edson-api (бэкенд)
```
index.php          — тонкая точка входа «плана D» → public/index.php
public/index.php   — единая точка входа всех маршрутов /api/*
public/.htaccess   — rewrite + передача Authorization (Apache)
src/http.php       — JSON-ответы, тело, разбор маршрута, CORS
src/db.php         — PDO, config.php, UTC-сессия
src/auth.php       — вход, bearer-токены, защита от перебора
src/plans.php      — CRUD дерева, оптимистическая блокировка (409), note
schema.sql         — таблицы portal_users, api_tokens, login_attempts, plan_nodes + корни «Личное»/«Работа»
sql/migrations/    — 0001_note_column.sql (note TEXT NULL)
config.example.php — образец; реальный config.php вне репо
scripts/           — create_user.php (CLI), web_setup.php (веб-настройка без SSH)
```

## 4. API (шпаргалка)

- `POST /api/index.php?route=/auth/login|logout`, `GET …/plans`, `GET …/plans/export`
- `POST/PATCH/DELETE …/plans/nodes[/{id}]` — узлы; `note` ≤ 5000; даты `YYYY-MM-DD`, `remindAt` `YYYY-MM-DDTHH:MM`; PATCH требует серверный `updatedAt`.
- Коды: 401/404/409 (конфликт версии, в `serverNode` актуальный узел)/422/429. Токен: `Authorization: Bearer` или `?token=` fallback.

## 5. Ключевые решения (не ломать)

- Local-first: правки всегда в localStorage, очередь операций доигрывается в базу, затем `GET /plans` канонизирует.
- 409 → ребейз локальных правок поверх серверных.
- Автоофлайн без входа: сеть молчит при загрузке → интерфейс сразу офлайн без логина; «Выйти» скрыта (сбросила бы очередь).
- Корни дерева («Личное»/«Работа») — якоря: создаёт только сервер, импорт их пропускает.
- Операции в очереди не содержат `note`, пока сервер его не подтверждает (защита от 422; авто-откат в локальный режим при 422).
- `public_html/api/` — отдельный репо, rsync фронта его не трогает.
