(function (global) {
  'use strict';

  /**
   * PlansNotify — напоминания браузера (этап 8).
   *
   * - Разрешение Notification запрашивается после входа (app.js → start).
   * - Таймер раз в минуту ищет активные задачи с remindAt, время которого
   *   наступило (datetime-local «YYYY-MM-DDTHH:MM», сравнение строк).
   * - Дедупликация в течение дня: localStorage plans.notify.v1 хранит
   *   { nodeId: 'YYYY-MM-DD' }; напоминание старше 24 часов не показывается
   *   (чтобы старые напоминания не срабатывали каждый день заново).
   * - Каналы: браузерное уведомление (если разрешено; клик — выбор узла)
   *   и inline-плашка внутри страницы: напоминания, сработавшие, пока
   *   вкладка была скрыта, показываются при возврате фокуса; плашка —
   *   также резервный канал, если браузерные уведомления запрещены.
   */

  const DEDUPE_KEY = 'plans.notify.v1';
  const CHECK_PERIOD_MS = 60000;    // таймер раз в минуту
  const FRESH_WINDOW_MS = 86400000; // напоминание живёт сутки с момента remindAt

  let ctx = null;
  let timer = null;
  let missed = []; // напоминания, сработавшие в скрытой вкладке

  function supported() {
    return typeof global.Notification !== 'undefined';
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  /** Локальное время в формате datetime-local: 'YYYY-MM-DDTHH:MM'. */
  function isoLocal(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function dayStamp(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  // ---------- Разрешение браузера ----------

  function ensurePermission() {
    if (!supported() || Notification.permission !== 'default') return;
    try {
      const res = Notification.requestPermission(function () { /* колбэк-форма */ });
      if (res && typeof res.then === 'function') res.catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  // ---------- Дедупликация: одно напоминание в день ----------

  function loadDedupe() {
    try {
      const raw = localStorage.getItem(DEDUPE_KEY);
      const map = raw ? JSON.parse(raw) : {};
      return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
    } catch (e) {
      return {};
    }
  }

  function saveDedupe(map, today) {
    // Хранить только сегодняшний день: карта не растёт, план «раз в день»
    const fresh = {};
    Object.keys(map).forEach(function (id) {
      if (map[id] === today) fresh[id] = today;
    });
    try {
      localStorage.setItem(DEDUPE_KEY, JSON.stringify(fresh));
    } catch (e) { /* ignore */ }
  }

  // ---------- Поиск сработавших напоминаний ----------

  /** Активные задачи, remindAt которых наступил и ещё не устарел (≤ 24 ч). */
  function dueTasks(now) {
    const isoNow = isoLocal(now);
    const oldest = isoLocal(new Date(now.getTime() - FRESH_WINDOW_MS));
    return PlanStore.getAll().filter(function (n) {
      if (n.kind !== 'task' || n.status !== 'active' || !n.remindAt) return false;
      return n.remindAt <= isoNow && n.remindAt > oldest;
    });
  }

  /** Отобрать ещё не показанные сегодня напоминания и пометить их. */
  function claimTasks(now) {
    const today = dayStamp(now);
    const map = loadDedupe();
    const fresh = dueTasks(now).filter(function (n) { return map[n.id] !== today; });
    if (!fresh.length) return [];
    fresh.forEach(function (n) { map[n.id] = today; });
    saveDedupe(map, today);
    return fresh;
  }

  // ---------- Каналы: браузерное уведомление и inline-плашка ----------

  function fireBrowser(tasks) {
    if (!supported() || Notification.permission !== 'granted') return;
    tasks.forEach(function (n) {
      try {
        const note = new Notification('План: ' + n.title, {
          tag: 'plans-' + n.id + '-' + dayStamp(new Date()),
          body: 'Напоминание' + (n.dueDate ? ' · срок ' + ctx.dates.formatRu(n.dueDate) : '')
        });
        note.addEventListener('click', function () {
          global.focus();
          ctx.select(n.id);
        });
      } catch (e) { /* ignore */ }
    });
  }

  function bannerEl() {
    return document.querySelector('.notify-banner');
  }

  function hideBanner() {
    const el = bannerEl();
    if (el) el.remove();
  }

  /** Inline-плашка со списком напоминаний; клик по пункту — выбор узла. */
  function showBanner(tasks) {
    if (!tasks.length) return;
    hideBanner();
    const shell = document.getElementById('app-shell');
    if (!shell) return;

    const box = document.createElement('div');
    box.className = 'notify-banner';

    const head = document.createElement('div');
    head.className = 'notify-banner-head';
    const title = document.createElement('strong');
    title.textContent = 'Напоминания';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn btn-small';
    clear.textContent = 'Понятно';
    clear.addEventListener('click', hideBanner);
    head.appendChild(title);
    head.appendChild(clear);
    box.appendChild(head);

    tasks.forEach(function (n) {
      const item = document.createElement('div');
      item.className = 'notify-item';
      item.textContent = n.title +
        ' · ' + String(n.remindAt).slice(11, 16) +
        (n.dueDate ? ' · срок ' + ctx.dates.formatRu(n.dueDate) : '');
      item.addEventListener('click', function () {
        ctx.select(n.id);
        hideBanner();
      });
      box.appendChild(item);
    });

    shell.insertBefore(box, shell.firstChild);
  }

  function onVisibility() {
    if (document.visibilityState === 'visible' && missed.length) {
      showBanner(missed);
      missed = [];
    }
  }

  // ---------- Таймер раз в минуту ----------

  function tick() {
    const tasks = claimTasks(new Date());
    if (!tasks.length) return;
    if (document.visibilityState === 'visible') {
      // Плашка показывается и при видимом табе, если уведомления запрещены
      if (!supported() || Notification.permission !== 'granted') showBanner(tasks);
    } else {
      missed = missed.concat(tasks);
    }
    fireBrowser(tasks);
  }

  function start() {
    if (timer) return;
    ensurePermission();
    tick();
    timer = setInterval(tick, CHECK_PERIOD_MS);
    document.addEventListener('visibilitychange', onVisibility);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    document.removeEventListener('visibilitychange', onVisibility);
    missed = [];
    hideBanner();
  }

  global.PlansNotify = {
    init: function (context) { ctx = context; },
    start: start,
    stop: stop,
    ensurePermission: ensurePermission
  };
})(typeof window !== 'undefined' ? window : globalThis);
