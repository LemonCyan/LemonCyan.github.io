/* ==========================================================================
 * 规则：b-etf 每日申购份额更新提醒
 *
 * 需求：只要获取到新的申购份额数据，就发一条通知。
 *
 * 判定依据（读 data/b-etf.json，与页面同源）：
 *   panels.csi300.block.indices.HS300.records  ← 沪深300 卡片
 *   panels.hstech.block.indices.HSTECH.records ← 恒生科技卡片
 * 每条 record 里：
 *   date  交易日 'YYYY-MM-DD'
 *   v     沪市 5 只 ETF 清算份额合计（万份）——这就是「申购份额」
 *   m5    基金规模（亿元）= Σ(清算份额 × 单位净值)
 * 份额只在沪深300 卡片上有（恒生科技是港市，没有沪深清算份额），
 * 所以实际只有 csi300 这一条会产生通知。
 *
 * 为什么用 once 而不是 send：
 *   「新数据到了才通知」是**内容**语义，不是**时间**语义。
 *   用时间冷却会在数据没变时重开页面又报一次，或者数据变了但还在冷却期内漏报。
 *   指纹取 date + v，只要这两样没变，无论刷新多少次都不发。
 *
 * 为什么不在页面里直接调 fetch 后发：
 *   页面每次打开都会 fetch 一次 b-etf.json。若不加指纹，一天会报几十次。
 *   这里只认「最新的 date/v 组合」，天然幂等。
 *
 * 引入方式：在 b-etf.html 的 <head> 里，紧跟 ntfy.js 之后。
 *   ⚠ 依赖 3 个共享模块，必须排在**本文件之前**（顺序不能颠倒）：
 *     <script src="./assets/shared/num.js"></script>
 *     <script src="./assets/shared/stats.js"></script>
 *     <script src="./assets/shared/share.js"></script>
 *   分位算法与份额文案都收进了这三个文件（与 GitHub Actions 共用同一份源码），
 *   本文件不再自带副本。缺了它们就整条规则静默跳过（见 ready()），不会报错。
 * ========================================================================== */
(function (global) {
  'use strict';

  var RULE = 'etf';
  var DATA_URL = './data/b-etf.json';

  /* ERP 分位的统计窗口（交易日根数）。
     必须与页面 b-etf.html 的 RANGES 对齐，否则通知里的分位和页面上看到的对不上：
       { key:'6m', days:125 } { key:'1y', days:250 } { key:'3y', days:750 } { key:'5y', days:1250 }

     为什么固定用 250（1Y）而不是跟随页面的 state.range：
       通知是离线发的（GitHub Actions 里没有页面，也没有用户选的区间），
       必须选一个确定的窗口。1Y 是估值判断最常用的跨度；6M 太短、5Y 又太钝。
       窗口口径不写进正文（通知只留一行分位数值），但**代码注释里必须记清楚**，
       否则以后没人知道这个分位是按多长的窗口算的。

     为什么不能直接用 summary 里的 pe_percentiles / pb_percentiles：
       那几组是按 3y/5y/10y/all 预算的固定窗口，而且**没有 ERP 的分位**——
       ERP 分位一直是页面用 pctInRange() 现算的（records[].erp 有值，分位没有落盘）。 */
  var ERP_WINDOW_DAYS = 250;

  /* 分位 / 份额文案的唯一事实源在 assets/shared/ 下（num → stats → share，加载顺序不能颠倒）。
     本文件不再保留任何本地副本：页面通知与 Actions 通知必须是同一段代码的产物，
     否则「手机上收到的」和「打开页面看到的」会不一致，而且这种不一致没有任何报错。 */
  var Stats = global.StatsShared;
  var Share = global.ShareShared;

  /* shared 没加载成功就整条规则静默跳过：通知是附加功能，
     绝不能因为缺一个脚本就让 b-etf 页面本身出问题。 */
  function ready() {
    return !!(Stats && Share);
  }

  /**
   * 分位算法在 assets/shared/stats.js（StatsShared.pctInRange），这里直接取用不转发。
   *
   * 三处必须一致的细节（改动时要连 stats.js 一起看，否则数字会和页面对不上）：
   *   1. 窗口用 slice(-n)，取最后 n 条 record（不是按自然日截断）
   *   2. 当前值从**全部** records 往前找，不是从窗口里找（末尾可能是 null）
   *   3. 分母是**有效样本数**，不是窗口内记录总数
   */
  var pctInRange = Stats ? Stats.pctInRange : null;

  /* 从 records 里取最后一条同时具备 date 与 v 的记录，实现见 assets/shared/share.js。
     它额外返回 records 与 idx，因为 flowNote 要靠 idx 往前找上一交易日。 */
  var latestShareRecord = Share ? Share.latestShareRecord : null;

  /* 与上一个有份额数据的交易日相比的变动，给通知补一句「申还是赎」。
     页面里的图表用 |ΔV| > 2% 判定申赎事件，这里沿用同一口径。

     文案写「较昨日」而不是「较前一交易日」：通知是给人快速扫一眼的，
     口语化的「昨日」比「前一交易日」短且不绕。
     注意口径上它取的是**上一个有份额数据的交易日**（跳过缺失日），
     周末/节假日之后那一条实际跨了几天，这是数据本身的性质，不是文案错误。 */
  var flowNote = Share ? Share.flowNote : null;

  function collectFrom(json) {
    var out = [];
    var panels = (json && json.panels) || {};

    [['csi300', 'HS300'], ['hstech', 'HSTECH']].forEach(function (pair) {
      var panelKey = pair[0];
      var indexKey = pair[1];
      var p = panels[panelKey];
      var blk = p && p.block && p.block.indices && p.block.indices[indexKey];
      if (!blk) return;

      var rec = latestShareRecord(blk.records);
      if (!rec) return; // 该卡片没有份额数据（恒生科技就是这种）

      out.push({
        panel: panelKey,
        indexKey: indexKey,
        name: blk.name || indexKey,
        code: blk.code || '',
        rec: rec,
        records: blk.records,
        updatedAt: (p.block.meta && p.block.meta.updated_at) || ''
      });
    });

    return out;
  }

  /**
   * 拉一次 b-etf.json，对每份新的份额数据发一条通知。
   * @param {Object} [opts]
   *   url  自定义数据地址（默认 ./data/b-etf.json）
   * @returns {Promise<Array>} 结果列表；无新数据时为空数组
   */
  function run(opts) {
    opts = opts || {};
    if (!global.Ntfy) return Promise.resolve([]);
    if (!ready()) {
      // shared 脚本没加载（例如旧缓存的页面）：跳过而不是抛异常，见 ready() 的注释
      if (global.console && console.debug) {
        console.debug('[ntfy] ETF 份额通知跳过：assets/shared/{num,stats,share}.js 未加载');
      }
      return Promise.resolve([]);
    }
    if (!global.Ntfy.ruleEnabled(RULE)) return Promise.resolve([]);

    var url = opts.url || DATA_URL;

    return global.fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        var found = collectFrom(json);
        if (!found.length) return [];

        var jobs = found.map(function (item) {
          var rec = item.rec;

          /* ERP 分位：用份额数据同一张卡片的 records 现算。
             只有沪深300 有 ERP（fetch 侧把债基腿合并进了它的 records），
             恒生科技没有 erp 字段，pctInRange 会返回 null，这里自动跳过。 */
          var erpPct = pctInRange(item.records, function (r) { return r.erp; }, ERP_WINDOW_DAYS);

          var erpLine = '';
          if (erpPct !== null) {
            // 只报分位数值。窗口口径固定为 ERP_WINDOW_DAYS（近 1 年），
            // 不写进正文是为了让通知保持一行、手机锁屏上一眼能读完。
            erpLine = 'ERP 分位 ' + erpPct.toFixed(2) + '%';
          }

          var lines = [
            item.name + (item.code ? '（' + item.code + '）' : ''),
            flowNote(rec),
            erpLine,
            '数据日 ' + rec.date
          ].filter(Boolean);

          return global.Ntfy.once({
            app: RULE,
            // 指纹含日期与份额值：只要这两样没变，刷新多少次都不发。
            // 刻意**不含** ERP 分位：分位会随窗口和历史数据重算而微调，
            // 把它放进指纹会导致「份额没变、只是分位算出来差 0.01」就重发一条。
            key: 'etf:share:' + item.indexKey,
            fingerprint: [rec.date, rec.v].join('|'),
            title: 'ETF 申购份额更新 · ' + rec.date,
            message: lines.join('\n'),
            priority: 3,
            tags: ['moneybag'],
            click: global.location ? global.location.href : ''
          });
        });

        return Promise.all(jobs);
      })
      .catch(function (err) {
        // 数据没抓到就什么都不发，绝不因为抓取失败而误报
        if (global.console && console.debug) {
          console.debug('[ntfy] ETF 份额通知跳过：', (err && err.message) || err);
        }
        return [];
      });
  }

  global.NtfyRules = global.NtfyRules || {};
  global.NtfyRules.etfShare = {
    rule: RULE,
    run: run,
    // 供配置页与测试使用
    _latestShareRecord: latestShareRecord,
    _collectFrom: collectFrom,
    _pctInRange: pctInRange,
    _erpWindowDays: ERP_WINDOW_DAYS,
    describe: 'b-etf · 每日申购份额更新（含 ERP 分位）'
  };
})(window);
