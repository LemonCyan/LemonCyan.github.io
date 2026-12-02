/* ==========================================================================
 * 分位统计的唯一事实源 —— 「当前值在这段窗口的有效样本里排第几」
 *
 * 为什么必须集中：
 *   同一套分位算法重构前有 4 份副本（b-etf.html、notify.mjs、rule-etf-share.js、
 *   c-notify.html 的 pctOf），任何一份的窗口口径或分母口径漂移，都会让
 *   「页面上看到 60 分位、手机通知收到 64 分位」——这种不一致极难排查，
 *   因为两处都"看起来对"。
 *
 * 参数化（不读全局 state）是本文件的核心约束：
 *   页面里的窗口来自用户点选的区间（state.range → RANGE_DAYS），而通知跑在
 *   GitHub Actions 里，没有页面也没有用户选择，必须由调用方把 days 传进来。
 *   所以这里只认 (records, pick, days) 三个入参，绝不引用任何全局状态。
 *
 * 三个函数共用一条口径，改动时必须三个一起看：
 *   1. 窗口用 records.slice(-days)，取最后 n 条 record，**不是**按自然日截断
 *      （数据里周末与节假日没有 record，按自然日截会得到长度不定的窗口）
 *   2. 当前值从**全部 records** 末尾往前找，不是从窗口里找
 *      （末尾几条可能是 null，比如 PB 按月打点、份额当天还没公布）
 *   3. 分母是**有效样本数**，不是窗口内记录总数
 *
 * 引入方式（UMD，同 assets/notify/config.js）：
 *   浏览器  <script src="./assets/shared/num.js"></script>
 *           <script src="./assets/shared/stats.js"></script>   → window.StatsShared
 *   Node    require('./assets/shared/stats.js')                → module.exports
 *   stats.js 依赖 num.js（浏览器的加载顺序不能颠倒）。
 * ========================================================================== */
(function (root, factory) {
  // 浏览器里 num.js 已挂到 window.NumShared；Node 里走 require。
  // 这里两种都试，是为了让同一个文件在两端都能独立跑通，不依赖调用方的加载顺序。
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
  if (!num) throw new Error('stats.js 需要先加载 num.js（window.NumShared 或同目录 require）');

  var api = factory(num);

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.StatsShared = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (num) {
  'use strict';

  var toNum = num.toNum;

  /**
   * 取一条序列里最后一个有效值。
   *
   * 为什么必须往前找而不是直接取 records[last]：
   *   周频/月频字段（PB、份额）会让最后几条 record 是 null，
   *   直接取末尾会把「本月还没公布」当成「没有数据」，卡片显示 '--'。
   *
   * 返回的是**转换后的 number**（不是原始值）：后续比较大小、算分位都按数字走，
   * 免得混进字符串再做隐式转换。
   */
  function lastValid(records, pick) {
    if (!Array.isArray(records)) return null;
    for (var i = records.length - 1; i >= 0; i--) {
      var v = toNum(pick(records[i]));
      if (v !== null) return v;
    }
    return null;
  }

  /**
   * 在给定窗口内算分位：当前值在窗口有效样本里「≤ 它」的占比（0~100）。
   *
   * @param {Array} records 全量记录（升序，末条最新）
   * @param {Function} pick 取字段：pick(record) → 原始值
   * @param {number} [days] 窗口长度（交易日根数）。<=0 或省略 = 全量窗口。
   * @returns {number|null} 保留两位小数的百分比；样本为空或无当前值时 null
   *
   * 注意 days 的语义是「最后 n 条 record」而不是「最近 n 个自然日」，
   * 与页面上 RANGES 的 125/250/750/1250 完全对应（6M/1Y/3Y/5Y 交易日）。
   */
  function pctInRange(records, pick, days) {
    if (!Array.isArray(records) || !records.length) return null;

    var sub = days > 0 ? records.slice(-days) : records;
    var vals = [];
    for (var i = 0; i < sub.length; i++) {
      var v = toNum(pick(sub[i]));
      if (v !== null) vals.push(v);
    }
    if (!vals.length) return null;

    // 当前值从全量记录里取（不是 sub）：窗口只是比较的样本池，
    // 「当前值」永远是最新那个有效观测，与窗口选择无关。
    var cur = lastValid(records, pick);
    if (cur === null) return null;

    var le = 0;
    for (var k = 0; k < vals.length; k++) {
      if (vals[k] <= cur) le++;
    }
    return Number(((le / vals.length) * 100).toFixed(2));
  }

  /**
   * 把一条原始序列转成「分位序列」，用于画曲线。
   *
   * @param {Array} rows 已按当前窗口切好的记录（调用方负责 slice）
   * @param {Function} pick 取字段
   * @returns {Array<number|null>} 与 rows 等长；无效观测点给 null 以便图上断线
   *
   * 为什么 rows 由调用方切、不在这里切：
   *   页面画曲线和卡片算分位必须用同一份窗口样本，而窗口在调用方手里
   *   （页面是 state.range，通知是固定的 ERP_WINDOW_DAYS）。在这里再切一次
   *   就等于把窗口口径复制成两份，早晚会漂移。
   *
   * 曲线最后一点严格等于 pctInRange 的结果——前提是调用方传的是同一个窗口。
   */
  function percentileSeries(rows, pick) {
    if (!Array.isArray(rows)) return [];

    var vals = [];
    for (var i = 0; i < rows.length; i++) {
      var v = toNum(pick(rows[i]));
      if (v !== null) vals.push(v);
    }
    if (!vals.length) {
      return rows.map(function () { return null; });
    }

    return rows.map(function (r) {
      var cur = toNum(pick(r));
      if (cur === null) return null;
      var le = 0;
      for (var k = 0; k < vals.length; k++) {
        if (vals[k] <= cur) le++;
      }
      return Number(((le / vals.length) * 100).toFixed(2));
    });
  }

  return {
    lastValid: lastValid,
    pctInRange: pctInRange,
    percentileSeries: percentileSeries
  };
});
