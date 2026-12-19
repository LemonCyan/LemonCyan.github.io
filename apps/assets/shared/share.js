// 共享的 ETF 份额摘要工具（UMD）：latestShareRecord / flowNote。
(function (root, factory) {
  var num = null;
  if (root && root.NumShared) {
    num = root.NumShared;
  } else if (typeof require === 'function') {
    try {
      num = require('./num.js');
    } catch (e) {
      num = null;
    }
  }
  if (!num) throw new Error('share.js 需要先加载 num.js（window.NumShared 或同目录 require）');

  var api = factory(num);

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ShareShared = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function (num) {
  'use strict';

  function latestShareRecord(records) {
    if (!Array.isArray(records)) return null;
    for (var i = records.length - 1; i >= 0; i--) {
      var r = records[i];
      if (!r) continue;
      var d = String(r.date || '');
      var v = num.toPosNum(r.v);
      if (d && v !== null) {
        return { date: d, v: v, records: records, idx: i };
      }
    }
    return null;
  }

  function flowNote(rec) {
    if (!rec || !Array.isArray(rec.records)) return '';
    var records = rec.records;
    var idx = Number(rec.idx);
    if (!Number.isFinite(idx)) return '';

    for (var j = idx - 1; j >= 0; j--) {
      var p = num.toPosNum(records[j] && records[j].v);
      if (p === null) continue;
      var delta = rec.v - p;
      var pct = (delta / p) * 100;
      var word = delta > 0 ? '申购' : '赎回';
      var mark = Math.abs(pct) > 2 ? '（超过 2%，属明显' + word + '）' : '';
      var yi = delta / 10000;
      var sign = yi > 0 ? '+' : '';
      return '较昨日 ' + sign + yi.toFixed(2) + ' 亿份（' + pct.toFixed(2) + '%）' + word + mark;
    }
    return '';
  }

  return {
    latestShareRecord: latestShareRecord,
    flowNote: flowNote,
  };
});
