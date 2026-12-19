// 共享数值格式化工具（UMD）：toNum / toPosNum / fmtPrice。
(function (root, factory) {
  var api = factory();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  if (root) {
    root.NumShared = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function toNum(v) {
    if (v === null || v === undefined) return null;
    if (v === '') return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function toPosNum(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean') return null;
    if (typeof v === 'string' && v.trim() === '') return null;
    var n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }

  function fmtPrice(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return '';
    return n >= 100 ? n.toFixed(2) : n.toFixed(3);
  }

  return {
    isNum: isNum,
    toNum: toNum,
    toPosNum: toPosNum,
    fmtPrice: fmtPrice,
  };
});
