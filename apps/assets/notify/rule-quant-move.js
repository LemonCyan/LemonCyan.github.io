/* ==========================================================================
 * 规则：a-quant 单日涨跌幅超阈值提醒
 *
 * 需求：任一标的当日涨跌幅绝对值超过 3%，就发一条通知。
 *
 * 数据来源：MarketClient.fetchWatchlistQuotes()
 *   它一次请求（东财 ulist.np）就拿到全部 12 个标的的 change_pct，
 *   口径是「相对昨收」，与左侧列表上显示的数字完全一致
 *   （engine.js 里 prevCloseChg，优先取东财 f3 字段）。
 *
 * 为什么单独一条规则、而不是塞进 TD9：
 *   两者触发条件正交——TD9 看的是连续 9 天的形态，这条看的是单日波动。
 *   一个标的可能只满足其一，合并会让「关掉其中一个」变得不可能。
 *
 * 去重：key 含标的代码 + 日期 + 方向（涨/跌），
 *   同一天同一标的同一方向只发一次；盘中幅度变化不再重复打扰。
 * ========================================================================== */
(function (global) {
  'use strict';

  var RULE = 'move';
  var DEFAULT_THRESHOLD = 3;

  function threshold() {
    var c = (global.NtfyConfig && global.NtfyConfig.moveThresholdPct);
    var n = Number(c);
    return isFinite(n) && n > 0 ? n : DEFAULT_THRESHOLD;
  }

  function fmtPct(v) {
    var n = Number(v);
    if (!isFinite(n)) return '';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  /* 价格展示：有 assets/shared/num.js 时用共享实现，没有时用下面这段同字面兜底。
     （原来这里、rule-quant-td9.js、notify.mjs 各有一份逐字相同的副本。）

     为什么保留兜底、而不是硬依赖：
       本文件由 a-quant.html 的 head 直接引用，加载顺序由那个 html 决定。
       若 num.js 还没引入（页面尚未更新 / 浏览器缓存了旧 html），
       NumShared 就是 undefined，此时宁可退回同一套实现，
       也不能让「现价」那一行变成空白——通知发出去就收不回了。
       兜底与共享版逐字相同，所以两条路径的行为完全一致。 */
  var NumShared = global.NumShared;

  function fmtPrice(v) {
    if (NumShared) return NumShared.fmtPrice(v);
    var n = Number(v);
    if (!isFinite(n)) return '';
    return n >= 100 ? n.toFixed(2) : n.toFixed(3);
  }

  /* 今天日期 YYYYMMDD —— 仅作为「行情没给交易日」时的兜底。 */
  function today() {
    var d = new Date();
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return '' + d.getFullYear() + (m < 10 ? '0' + m : m) + (day < 10 ? '0' + day : day);
  }

  /* 去重维度用**行情自己的交易日**（engine.js 由 f124 换算的 trade_date），
     拿不到才退回本地日历日。

     为什么不能一直用日历日：收盘价是一个交易日一份，而北京日历日和交易日
     的边界不重合——美股要等到北京次日凌晨才收盘。用日历日做 key，
     同一根收盘跨过零点就会被当成新行情重发一次。
     2026-12-03 05:44 那条「原油LOF +4.03%」正是这么重复出来的：
     它与前一天 23:48 那条数值完全相同（现价 1.909、日内 1.880~1.916），
     只因日期从 20261202 变成 20261203 就又发了一遍。 */
  function tradeDate(item) {
    var d = String((item && item.trade_date) || '');
    return /^\d{8}$/.test(d) ? d : today();
  }

  /**
   * 拉一次实时行情，对涨跌幅超阈值的标的发通知。
   * @param {Object} [client] MarketClient 实例，缺省取 window.MarketClient
   * @returns {Promise<Array>} 结果列表
   */
  function run(client) {
    if (!global.Ntfy) return Promise.resolve([]);
    if (!global.Ntfy.ruleEnabled(RULE)) return Promise.resolve([]);

    var mc = client || global.MarketClient;
    if (!mc || typeof mc.fetchWatchlistQuotes !== 'function') return Promise.resolve([]);

    var limit = threshold();

    return mc.fetchWatchlistQuotes()
      .then(function (items) {
        if (!Array.isArray(items) || !items.length) return [];

        var jobs = [];

        items.forEach(function (it) {
          if (!it) return;
          var pct = Number(it.change_pct);
          if (!isFinite(pct)) return;
          if (Math.abs(pct) < limit) return;

          var code = String(it.code || '');
          if (!code) return;
          var up = pct > 0;
          var date = tradeDate(it);

          var lines = [
            (it.name || code) + '（' + code + '）',
            '单日' + (up ? '上涨' : '下跌') + ' ' + fmtPct(pct) +
              '（阈值 ±' + limit + '%）',
            '现价 ' + fmtPrice(it.price) +
              (isFinite(Number(it.open)) ? ' · 今开 ' + fmtPrice(it.open) : ''),
            isFinite(Number(it.high)) && isFinite(Number(it.low))
              ? '日内 ' + fmtPrice(it.low) + ' ~ ' + fmtPrice(it.high)
              : ''
          ].filter(Boolean);

          jobs.push(global.Ntfy.once({
            app: RULE,
            // 同一天、同一标的、同一方向只发一次：盘中继续扩大不再重复打扰
            key: 'move:' + code + ':' + (up ? 'up' : 'down') + ':' + date,
            fingerprint: [date, code, up ? 'up' : 'down'].join('|'),
            title: (it.name || code) + ' ' + fmtPct(pct),
            message: lines.join('\n'),
            // 涨跌幅越大越紧急：≥2 倍阈值提到 4
            priority: Math.abs(pct) >= limit * 2 ? 4 : 3,
            tags: [up ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
            click: global.location ? global.location.href : ''
          }));
        });

        return Promise.all(jobs);
      })
      .catch(function (err) {
        // 行情拉取失败就什么都不发，绝不因为取数失败而误报
        if (global.console && console.debug) {
          console.debug('[ntfy] 涨跌幅提醒跳过：', (err && err.message) || err);
        }
        return [];
      });
  }

  global.NtfyRules = global.NtfyRules || {};
  global.NtfyRules.quantMove = {
    rule: RULE,
    threshold: threshold,
    run: run,
    describe: 'a-quant · 单日涨跌幅超阈值'
  };
})(window);
