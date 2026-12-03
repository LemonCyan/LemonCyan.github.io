/* ==========================================================================
 * 规则：a-quant 的 TD9 买/卖 4/7/9 点位提醒
 *
 * 需求：当日 TD9 计数走到 4 / 7 / 9 时各发一条通知。
 *   4 = setup 起步，7 = 接近完成，9 = 完成（九转），完美 9 单独标注 P9。
 *
 * 为什么是 4/7/9 而不是 1~9 全发：九转的计数是连续的，1/2/3 几乎每周都有，
 * 全发等于噪音；4/7/9 是市场公认的三个观察点。
 *
 * 语义边界（重要）：
 *   - 只看**当日**（最后一根 K 线），不回补历史，不会因为首次打开就刷出 300 条。
 *   - 同一标的同一天同一计数只发一次，靠 Ntfy.once 的内容指纹去重。
 *   - 计数方向买/卖分开记，key 里带方向，所以「买 4」和「卖 4」互不影响。
 *
 * 引入方式：在 a-quant.html 的 <head> 里，紧跟 ntfy.js 之后。
 * ========================================================================== */
(function (global) {
  'use strict';

  var RULE = 'quant';
  var LEVELS = [4, 7, 9];

  function ready() {
    return global.Ntfy && global.MarketClient;
  }

  /* 从 contexts 里取最后一根，判断它是否落在 4/7/9 上。
     买计数与卖计数互斥（engine.js 里一方递增另一方清零），
     但这里仍分别判断，防御异常数据。 */
  function pickLevels(ctx) {
    var out = [];
    if (!ctx) return out;

    var buy = Number(ctx.td9_buy_setup) || 0;
    var sell = Number(ctx.td9_sell_setup) || 0;

    if (LEVELS.indexOf(buy) >= 0) {
      out.push({ dir: 'buy', n: buy, perfect: !!ctx.td9_perfect_buy });
    }
    if (LEVELS.indexOf(sell) >= 0) {
      out.push({ dir: 'sell', n: sell, perfect: !!ctx.td9_perfect_sell });
    }
    return out;
  }

  function dirLabel(dir) {
    return dir === 'buy' ? '买入' : '卖出';
  }

  /* 计数语义说明：4/7 是过程点，9 是完成点，完美 9 是最强形态 */
  function levelNote(item) {
    if (item.n === 9) return item.perfect ? '完美九转（P9）' : '九转完成';
    if (item.n === 7) return '接近完成（7）';
    return '计数起步（4）';
  }

  /* 价格展示：有 assets/shared/num.js 时用共享实现，没有时用下面这段同字面兜底。
     （原来这里、rule-quant-move.js、notify.mjs 各有一份逐字相同的副本。）

     为什么保留兜底、而不是硬依赖：
       本文件由 a-quant.html 的 head 直接引用，加载顺序由那个 html 决定。
       若 num.js 还没引入（页面尚未更新 / 浏览器缓存了旧 html），
       NumShared 就是 undefined，此时宁可退回同一套实现，
       也不能让「收盘」那一行变成空白——通知发出去就收不回了。
       兜底与共享版逐字相同，所以两条路径的行为完全一致。 */
  var NumShared = global.NumShared;

  function fmtPrice(v) {
    if (NumShared) return NumShared.fmtPrice(v);
    var n = Number(v);
    if (!isFinite(n)) return '';
    return n >= 100 ? n.toFixed(2) : n.toFixed(3);
  }

  /**
   * 扫描已缓存的标的，命中 4/7/9 就发通知。
   * 由 a-quant 的行情扫描流程在拿到 hitMap 后调用。
   *
   * 为什么不用 scanRecentSignals 返回的 hitMap：
   *   那个函数只报「计数 === 9」的标的（extractRecentAlerts 的判定），
   *   而本规则还要 4 和 7，信息不够。所以直接读 _klineCache 里的 contexts，
   *   那里有完整的 td9_buy_setup / td9_sell_setup 序列。
   *
   * 只读缓存、不发请求：没有缓存的标的说明页面还没加载过它，
   * 强行拉会让「打开页面」变成「给 12 个标的各发一次网络请求」。
   *
   * @param {Object} client  MarketClient 实例，缺省取 window.MarketClient
   * @returns {Promise<Array>} 已发出的通知结果列表
   */
  function run(client) {
    if (!ready()) return Promise.resolve([]);
    if (!global.Ntfy.ruleEnabled(RULE)) return Promise.resolve([]);

    var mc = client || global.MarketClient;
    var items = (mc && mc.ALL_ITEMS) || [];
    var jobs = [];

    items.forEach(function (meta) {
      var code = String(meta.code || '');
      if (!code) return;

      var cached = null;
      try {
        cached = mc._klineCache && mc._klineCache.get(code);
      } catch (e) {
        cached = null;
      }
      if (!cached || !Array.isArray(cached.contexts) || !cached.contexts.length) return;

      var last = cached.contexts[cached.contexts.length - 1];
      if (!last) return;

      var hits = pickLevels(last);
      if (!hits.length) return;

      var dateStr = String(last.time_str || '');
      var price = fmtPrice(last.close);

      hits.forEach(function (hit) {
        var perfect = hit.n === 9 && hit.perfect;
        /* 标题带上数据日期：TD9 判定的是**日线收盘**，不是盘中实时值。
            不带日期的话，半夜收到「TD9 卖出 4」无法判断是今天的还是补发的——
            2026-12-03 05:44 那批就是这么让人以为出了新信号（其实是 12-02 收盘）。
            正文里本来就有日期，但手机锁屏上只显示标题，所以标题必须自带。 */
        var title = 'TD9 ' + dirLabel(hit.dir) + ' ' + hit.n +
          (dateStr ? ' · ' + dateStr : '') +
          (perfect ? ' · 完美' : '');

        var lines = [
          (meta.name || code) + '（' + code + '）',
          'TD9 ' + dirLabel(hit.dir) + '计数 ' + hit.n + ' · ' + levelNote(hit),
          '日期 ' + dateStr + (price ? ' · 收盘 ' + price : ''),
          hit.n === 9
            ? '九转完成，是完整信号，可结合趋势判断'
            : '计数进行中，尚未完成九转'
        ];

        jobs.push(global.Ntfy.once({
          app: RULE,
          // 指纹含日期与计数：同一天同一计数只发一次；换一天或计数变了就再发
          key: 'td9:' + code + ':' + hit.dir + ':' + hit.n + ':' + dateStr,
          fingerprint: [dateStr, hit.dir, hit.n, price, perfect ? 1 : 0].join('|'),
          title: title,
          message: lines.join('\n'),
          priority: hit.n === 9 ? 4 : 3,
          tags: [hit.dir === 'buy' ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
          click: global.location ? global.location.href : ''
        }));
      });
    });

    if (!jobs.length) return Promise.resolve([]);
    return Promise.all(jobs);
  }

  global.NtfyRules = global.NtfyRules || {};
  global.NtfyRules.quantTd9 = {
    rule: RULE,
    levels: LEVELS,
    run: run,
    // 供配置页展示与测试
    describe: 'a-quant · TD9 买/卖 4/7/9 点位'
  };
})(window);
