// 共享主题工具（UMD）：读取并切换 data-scheme，监听 prefers-color-scheme。
(function (root, factory) {
  var api = factory();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  if (root) {
    root.SiteTheme = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEME_ATTR = 'data-scheme';
  var SCHEME_STORAGE_KEY = 'site-scheme';

  var FALLBACK_SCHEME = 'light';

  function normalizeScheme(value) {
    var s = String(value == null ? '' : value).toLowerCase();
    return s === 'dark' || s === 'light' ? s : null;
  }

  function hasDocument() {
    return typeof document !== 'undefined' && document && document.body;
  }

  function getScheme() {
    if (hasDocument()) {
      var fromBody = normalizeScheme(document.body.getAttribute(SCHEME_ATTR));
      if (fromBody) return fromBody;
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        var saved = normalizeScheme(localStorage.getItem(SCHEME_STORAGE_KEY));
        if (saved) return saved;
      }
    } catch (e) {}
    return FALLBACK_SCHEME;
  }

  function onSchemeChange(fn) {
    if (typeof fn !== 'function') return function () {};

    fn(getScheme());

    var observer = null;
    var stopped = false;
    if (typeof MutationObserver !== 'undefined' && hasDocument()) {
      observer = new MutationObserver(function () {
        if (stopped) return;

        fn(getScheme());
      });
      observer.observe(document.body, { attributes: true, attributeFilter: [SCHEME_ATTR] });
    }

    return function disconnect() {
      stopped = true;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };
  }

  function applyTo(el, scheme) {
    if (!el) return null;
    var next = normalizeScheme(scheme) || getScheme();

    if (el.dataset) {
      el.dataset.theme = next;
    } else {
      el.setAttribute('data-theme', next);
    }
    return next;
  }

  return {
    getScheme: getScheme,
    onSchemeChange: onSchemeChange,
    applyTo: applyTo,

    FALLBACK_SCHEME: FALLBACK_SCHEME,
  };
});
