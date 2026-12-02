/* ==========================================================================
 * ETF 份额口径的唯一事实源 —— 「最新份额是哪条」与「较上一交易日申还是赎」
 *
 * 为什么必须集中：
 *   这两段逻辑重构前有三份副本（3.app/fetch/notify.mjs 与
 *   assets/notify/rule-etf-share.js 各一份，语义还略有差别）。它们是**通知文案**的
 *   生成处：同一份数据在 GitHub Actions 和浏览器里必须产出逐字相同的句子，
 *   否则「手机上收到的」和「打开页面看到的」会不一致，而这种不一致没有任何报错。
 *
 * 与 stats.js 的分工：
 *   stats.js 管「数值在窗口里排第几」（纯统计）；
 *   本文件管「哪条记录算最新份额」和「文案怎么写」（数据选取 + 展示）。
 *   两者都依赖 num.js，所以浏览器里 num.js 必须最先加载。
 *
 * 引入方式（UMD，同 assets/notify/config.js）：
 *   浏览器  <script src="./assets/shared/num.js"></script>
 *           <script src="./assets/shared/share.js"></script>   → window.ShareShared
 *   Node    require('./assets/shared/share.js')                → module.exports
 * ========================================================================== */
(function (root, factory) {
  // 同 stats.js：浏览器读 window.NumShared，Node 走同目录 require，
  // 两种都试，避免依赖调用方的加载顺序。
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
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (num) {
  'use strict';

  /**
   * 从 records 里取最后一条「同时具备日期与正份额」的记录。
   *
   * 为什么不能直接取 records[records.length - 1]：
   *   份额由交易所清算后公布，比点位晚一天。末尾常常是「今天点位已更新、
   *   份额还是 null」的行。直接取末条会得到 v=null，再被当成「份额没变」
   *   而漏掉真正的更新；往前找才是正确语义。
   *
   * 为什么要求 v > 0：
   *   0 在份额里表示「没有数据」而不是「份额为零」（清算份额不可能为 0）。
   *   用 toPosNum 一并挡掉 null / '' / 非数字 / 负数。
   *
   * @returns {{date:string, v:number, m5:number, records:Array, idx:number}|null}
   *   idx 是这条记录在原数组里的下标——flowNote 靠它往前找上一交易日，
   *   所以返回整个 records 与 idx，而不是只返回 {date, v}。
   */
  function latestShareRecord(records) {
    if (!Array.isArray(records)) return null;
    for (var i = records.length - 1; i >= 0; i--) {
      var r = records[i];
      if (!r) continue;
      var d = String(r.date || '');
      var v = num.toPosNum(r.v);
      if (d && v !== null) {
        return { date: d, v: v, m5: Number(r.m5), records: records, idx: i };
      }
    }
    return null;
  }

  /**
   * 相对上一个有份额数据的交易日的变动，给通知补一句「申购还是赎回」。
   *
   * @param {Object} rec latestShareRecord() 的返回值（需要 rec.records 与 rec.idx）
   * @returns {string} 一句话；没有可比的前值时返回 ''（调用方用 filter(Boolean) 去掉）
   *
   * 口径说明（改了就会和页面图表对不上）：
   *   - 比较对象是**上一个有份额数据的交易日**，跳过缺失日。周末/节假日之后那条
   *     实际跨了几天，这是数据本身的性质，不是文案错误。
   *   - |ΔV| > 2% 才标注「属明显申购/赎回」，与页面图表判定申赎事件用的是同一阈值。
   *   - 文案写「较昨日」而不是「较前一交易日」：通知是给人快速扫一眼的，
   *     口语化的「昨日」更短。
   *
   * 单位换算直接算亿份（v 的单位是万份），不再拼出「亿份」再 replace 掉——
   * 那种写法一改单位就出错。
   */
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
    flowNote: flowNote
  };
});
