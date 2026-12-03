

(function () {
  'use strict';

  const DEFAULT_CONFIG = {
    containerId: 'site-menu',
    ariaLabel: 'Главное меню',
    brand: null, // { label: 'Название', href: 'index.html' }
    items: [
      { label: 'Главная',   href: 'https://edson.sourcecraft.site/' },
      { label: 'Вклады', href: 'https://edson.sourcecraft.site/vklad' },
      { label: 'Бонды',      href: 'https://edson.sourcecraft.site/bonds' },
      { label: 'Контакты',  href: 'contacts.html' }
    ]
  };

  const config = Object.assign({}, DEFAULT_CONFIG, window.MENU_CONFIG || {});

  function isCurrent(href) {
    try {
      const current = window.location.pathname.replace(/\/+$/, '');
      const target = new URL(href, window.location.href).pathname.replace(/\/+$/, '');
      return current === target;
    } catch (e) {
      return false;
    }
  }

  function buildMenu() {
    const nav = document.createElement('nav');
    nav.className = 'site-menu';
    nav.setAttribute('aria-label', config.ariaLabel);

    if (config.brand && config.brand.label) {
      const brand = document.createElement('a');
      brand.className = 'site-menu__brand';
      brand.href = config.brand.href || '/';
      brand.textContent = config.brand.label;
      nav.appendChild(brand);
    }

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'site-menu__toggle';
    toggle.setAttribute('aria-label', 'Открыть меню');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'site-menu-list');
    toggle.innerHTML = '<span></span>';
    nav.appendChild(toggle);

    const list = document.createElement('ul');
    list.className = 'site-menu__list';
    list.id = 'site-menu-list';

    config.items.forEach(function (item) {
      const li = document.createElement('li');
      li.className = 'site-menu__item';

      const a = document.createElement('a');
      a.className = 'site-menu__link';
      a.href = item.href;
      a.textContent = item.label;

      if (isCurrent(item.href)) {
        a.classList.add('is-active');
        a.setAttribute('aria-current', 'page');
      }

      li.appendChild(a);
      list.appendChild(li);
    });

    nav.appendChild(list);

    function setOpen(open) {
      nav.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    }

    toggle.addEventListener('click', function () {
      setOpen(!nav.classList.contains('is-open'));
    });

    list.addEventListener('click', function (e) {
      if (e.target.closest('.site-menu__link')) setOpen(false);
    });

    document.addEventListener('click', function (e) {
      if (!nav.contains(e.target) && nav.classList.contains('is-open')) setOpen(false);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.classList.contains('is-open')) {
        setOpen(false);
        toggle.focus();
      }
    });

    return nav;
  }

  function init() {
    const container = document.getElementById(config.containerId);
    if (!container) {
      console.warn('[menu.js] Контейнер #' + config.containerId + ' не найден.');
      return;
    }
    container.innerHTML = '';
    container.appendChild(buildMenu());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

