(function (global) {
  'use strict';

  /**
   * PlansApi — тонкий HTTP-клиент API «Будущих планов» (этап 4).
   *
   * - Основной адрес API — ediai.ru. На своём домене запросы идут на
   *   относительный путь /api/index.php?route=... («план D», same-origin);
   *   на статичных зеркалах (GitHub Pages и др.) — на абсолютный адрес
   *   https://ediai.ru/api/index.php?route=... через CORS-allow-list сервера.
   * - Токен хранится в localStorage (plans.auth.v1) и передаётся заголовком
   *   Authorization: Bearer (nginx его пробрасывает; ?token= не используется —
   *   он попадал бы в логи веб-сервера).
   * - Ошибки нормализуются в ApiError {status, code, message, serverNode},
   *   чтобы слой синхронизации различал 401 / 404 / 409 / 422 / 429 и сеть.
   * - Файл не зависит от DOM — можно тестировать в Node (нужен fetch и
   *   глобальный localStorage-шим).
   */

  var AUTH_KEY = 'plans.auth.v1';
  // На своём домене (ediai.ru и поддомены) — относительный путь (same-origin);
  // везде (зеркала GitHub Pages, тесты в Node) — абсолютный адрес живого сервера.
  var API_HOST = 'https://ediai.ru';
  var pageHost = (typeof global.location === 'object' && global.location !== null)
    ? String(global.location.hostname)
    : '';
  var BASE = /(^|\.)ediai\.ru$/.test(pageHost)
    ? '/api/index.php?route='
    : API_HOST + '/api/index.php?route=';
  var DEFAULT_TIMEOUT_MS = 15000;

  function ApiError(status, code, message, serverNode) {
    this.name = 'ApiError';
    this.status = status || 0;
    this.code = code || 'unknown';
    this.message = message || 'Ошибка запроса.';
    this.serverNode = serverNode || null;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.isNetwork = function () { return this.status === 0; };

  // ---------- Токен ----------

  function getStorage() {
    try {
      return global.localStorage || null;
    } catch (e) {
      return null; // приватный режим и т.п. — токен только в памяти сессии
    }
  }

  function getAuth() {
    var storage = getStorage();
    if (!storage) return null;
    try {
      var raw = storage.getItem(AUTH_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || parsed.token === '') return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function saveAuth(auth) {
    var storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(AUTH_KEY, JSON.stringify(auth));
    } catch (e) { /* ignore */ }
  }

  function clearAuth() {
    var storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(AUTH_KEY);
    } catch (e) { /* ignore */ }
  }

  /** Токен есть и его локальный срок не вышел (expiresAt — ISO-строка сервера). */
  function hasToken() {
    var auth = getAuth();
    if (!auth) return false;
    if (auth.expiresAt) {
      var t = Date.parse(auth.expiresAt);
      if (!isNaN(t) && t <= Date.now()) return false;
    }
    return true;
  }

  // ---------- Базовый запрос ----------

  function request(route, opts) {
    opts = opts || {};
    var auth = getAuth();
    var headers = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && auth.token) headers['Authorization'] = 'Bearer ' + auth.token;

    var ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    var timer = null;
    if (ctrl) {
      timer = setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || DEFAULT_TIMEOUT_MS);
    }

    return fetch(BASE + route, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl ? ctrl.signal : undefined,
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (resp) {
      if (timer) clearTimeout(timer);
      return parseResponse(resp);
    }, function () {
      if (timer) clearTimeout(timer);
      // Сеть, таймаут или CORS — для клиента это одно и то же
      throw new ApiError(0, 'network', 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.');
    });
  }

  function parseResponse(resp) {
    return resp.json().then(function (data) {
      if (resp.ok) return data;
      throw new ApiError(
        resp.status,
        data && data.error,
        (data && data.message) || 'Ошибка сервера (HTTP ' + resp.status + ').',
        data && data.serverNode
      );
    }, function () {
      // Тело не JSON
      if (resp.ok) return null;
      throw new ApiError(resp.status, 'bad_response', 'Сервер вернул неожиданный ответ (HTTP ' + resp.status + ').');
    });
  }

  // ---------- Методы API ----------

  /** Вход. При успехе токен сохраняется и используется во всех запросах. */
  function login(username, password, remember) {
    return request('auth/login', {
      method: 'POST',
      body: { username: username, password: password, remember: !!remember }
    }).then(function (data) {
      saveAuth({
        token: data.token,
        expiresAt: data.expiresAt,
        username: (data.user && data.user.username) || username
      });
      return data;
    });
  }

  /** Отзыв токена на сервере. Ошибки не критичны: локально токен всё равно сотрут. */
  function logout() {
    return request('auth/logout', { method: 'POST' });
  }

  /** Всё дерево: {nodes: [...], serverTime}. opts.timeoutMs — короткая проба
   *  связи (автоофлайн при белых списках, 7.12.2026). */
  function fetchPlans(opts) {
    return request('plans', opts || {});
  }

  /** Создание узла: {parentId, kind, title, status?, dueDate?, remindAt?} -> узел сервера. */
  function createNode(payload) {
    return request('plans/nodes', { method: 'POST', body: payload });
  }

  /** Изменение узла: patch + updatedAt (оптимистическая блокировка). */
  function updateNode(id, patch) {
    return request('plans/nodes/' + encodeURIComponent(id), { method: 'PATCH', body: patch });
  }

  /** Удаление узла (дети каскадом). */
  function deleteNode(id) {
    return request('plans/nodes/' + encodeURIComponent(id), { method: 'DELETE' });
  }

  global.PlansApi = {
    ApiError: ApiError,
    getAuth: getAuth,
    saveAuth: saveAuth,
    clearAuth: clearAuth,
    hasToken: hasToken,
    login: login,
    logout: logout,
    fetchPlans: fetchPlans,
    createNode: createNode,
    updateNode: updateNode,
    deleteNode: deleteNode
  };
})(typeof window !== 'undefined' ? window : globalThis);
