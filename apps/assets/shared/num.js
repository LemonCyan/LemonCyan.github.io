/* ==========================================================================
 * 数值口径的唯一事实源 —— 3.app 下所有「把数据里的值当成数字」的地方都走这里
 *
 * 为什么必须集中：
 *   重构前同名函数散落在 6 处（b-etf.html 的 fin、engine.js 的 isFiniteNum、
 *   notify.mjs 的 finOrNull、rule-etf-share.js 的 fin、sources.mjs 的 toNum/toPosNum），
 *   名字一样但语义**不一样**，改一处漏一处就会出现「页面显示 60 分位、通知发 64 分位」
 *   这种查不出源头的不一致。
 *
 * ⚠ 下面三个名字是三种**不同**语义，不许互相替代，更不许合并成一个：
 *   isNum(v)    严格判断，只认「已经是 number 且有限」，不做任何转换。
 *               全局 isFinite(null) === true、Number('') === 0，所以「看着有兜底」的
 *               写法会把缺失值当成 0 混进统计（erp 那批假 0 就是这么一路传下去的）。
 *   toNum(v)    强制转换，返回 number | null；null / '' / 非数字串 → null。
 *               用于「数据源给的是字符串，但确实要算」的场合（通知规则读 JSON）。
 *   toPosNum(v) 强制转换且必须 > 0，其余一律 null。用于份额、价格、收益率这类
 *               天然为正的量：0 在这里是「没有数据」，不是「数值是零」。
 *
 * fmtPct 故意**不**放进来：现存三种不同语义（b-etf.html 无符号 1 位小数、
 * notify/rule-quant-move 带符号 2 位、terminal.js ×100 后带符号），
 * 合并只会让其中两处显示变样。展示格式属于各自的展示层，不进入数值口径库。
 *
 * 引入方式（UMD，与 assets/notify/config.js 同一套写法）：
 *   浏览器  <script src="./assets/shared/num.js"></script>   → window.NumShared
 *   Node    require('./assets/shared/num.js')                → module.exports
 *   注意：stats.js / share.js 依赖本文件，浏览器里必须排在它们之前。
 * ========================================================================== */
(function (root, factory) {
  var api = factory();

  // Node（3.app/fetch/*.mjs 与 GitHub Actions 里的脚本走这条）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  // 浏览器
  if (root) {
    root.NumShared = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  /** 严格数值判断：只认 number 类型的有限值，不做任何转换。 */
  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  /**
   * 强制转数字，无效一律 null。
   *
   * 与旧的 finOrNull（notify.mjs）和 fin（rule-etf-share.js）**逐位等价**，
   * 包括它们对 null 与 '' 的特判，所以替换后通知文案不会有一个字符的变化。
   *
   * 这里刻意没有排除布尔值（Number(true) === 1），因为旧实现也没有：
   * fetch 层 sources.mjs 里另有一个更严的 toNum（bool → null），那是
   * 「解析外部数据源」层的要求，与「展示 / 统计」层不是同一件事。
   * 把它们并成一个会让其中一层的语义被悄悄改掉——这正是本次重构要避免的坑。
   */
  function toNum(v) {
    if (v === null || v === undefined) return null;
    if (v === '') return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * 强制转正数：缺失、非数字、0 与负数一律 null。
   * 口径与 fetch/lib/sources.mjs 的 toPosNum 一致（含 bool → null）。
   */
  function toPosNum(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean') return null;
    if (typeof v === 'string' && v.trim() === '') return null;
    var n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }

  /**
   * 价格展示：≥100 用两位小数，否则三位。
   *
   * 三份旧实现（notify.mjs、rule-quant-move.js、rule-quant-td9.js）逐字相同，
   * 加上 notify.mjs 里还有一处内联的同样三元表达式，一共 4 份，所以合并。
   *
   * ⚠ 保留原行为：Number(null) === 0、Number('') === 0，因此传 null / '' 得到的是
   * '0.000' 而不是 ''。看着别扭，但「字段缺失」在通知里变成 '0.000' 与变成空白
   * 是两种不同的故障表现，改掉会连带改动已发出的文案格式，不顺手"修"。
   */
  function fmtPrice(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return '';
    return n >= 100 ? n.toFixed(2) : n.toFixed(3);
  }

  return {
    isNum: isNum,
    toNum: toNum,
    toPosNum: toPosNum,
    fmtPrice: fmtPrice
  };
});
