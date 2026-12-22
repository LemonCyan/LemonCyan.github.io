// 共享 API 基址（UMD）：显式 window.APP_API_BASE 优先；本地走 8780，其它走线上后端。
(function (root) {
  'use strict';

  function resolveApiBase() {
    var explicit = root && root.APP_API_BASE ? String(root.APP_API_BASE).trim() : '';
    if (explicit) return explicit.replace(/\/+$/, '');
    var host = (root && root.location && root.location.hostname) || '';
    if (host === '127.0.0.1' || host === 'localhost') return 'http://127.0.0.1:8780';
    return 'https://blogapi.lemoncyan.cyou';
  }

  if (root) {
    root.resolveApiBase = resolveApiBase;
    // engine.js 的 apiBase() 直接读 window.APP_API_BASE，这里统一落值。
    root.APP_API_BASE = resolveApiBase();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { resolveApiBase: resolveApiBase };
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
