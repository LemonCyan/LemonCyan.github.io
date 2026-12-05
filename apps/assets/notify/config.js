/* ==========================================================================
 * Bark 推送配置 —— GitHub Actions 通知脚本（3.app/fetch/notify.mjs）的配置源
 *
 * ⚠ 下面 barkKey 是明文：本仓库公开，且 config.js 会随站点发布到 dist/apps/assets/，
 *   等于公开可见。这是有意为之——它只是通知凭证，泄露了就在 Bark App 里重置一把再换这里。
 *   若以后想私密化：把 barkKey 留空，改用环境变量 BARK_KEY（Actions 里配 Secret）。
 * ========================================================================== */
(function (root, factory) {
  var cfg = factory();

  // Node（GitHub Actions 里的脚本用这条）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = cfg;
  }
  // 浏览器（当前浏览器端通知已移除，保留仅为 UMD 兼容）
  if (root) {
    root.BarkConfig = cfg;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  return {
    // Bark 自建服务器
    barkServer: 'https://bark.lemoncyan.cyou',

    // Bark device key（明文，公开仓库；泄露就在 Bark App 里重置一把再换这里）
    barkKey: 'aJAgWwkd9GgySDY9853orw',

    // TD9 需要提醒的计数点位
    td9Levels: [4, 7, 9],

    // 单日涨跌幅提醒阈值（百分比，绝对值）。超过就发。
    moveThresholdPct: 3
  };
});
