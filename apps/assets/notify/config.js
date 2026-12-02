/* ==========================================================================
 * ntfy 连接配置 —— 前端与 GitHub Actions 共用的唯一事实源
 *
 * 为什么要单独一个文件：
 *   之前 topic 存在浏览器的 localStorage 里，只有「这台机器的这个浏览器」知道。
 *   GitHub Actions 在 runner 里跑，读不到任何人的 localStorage，
 *   于是必须有一份**跟着仓库走**的配置，两端才能发到同一个 topic。
 *
 * 为什么可以直接明文写在这里：
 *   这个仓库是公开的，3.app 下的源码会被原样发布到 Pages。
 *   topic 名本身在前端就是可见的（能订阅就能读全部通知），
 *   所以把它藏进 Secret 并不能提高安全性，只是让 Actions 多一步配置。
 *   真正的防护是：用 32 位随机串当 topic，别人猜不到。
 *
 *   如果你的通知内容敏感，改成走 GitHub Secret：
 *   在这个文件里把 topic 留空，Actions 用 env NTFY_TOPIC 覆盖即可
 *   （scripts/notify-actions.mjs 已支持该覆盖）。
 *
 * 引入方式：
 *   浏览器  <script src="./assets/notify/config.js"></script>
 *   Node    require('./assets/notify/config.js')  → UMD，同 engine.js
 * ========================================================================== */
(function (root, factory) {
  var cfg = factory();

  // Node（GitHub Actions 里的脚本用这条）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = cfg;
  }
  // 浏览器
  if (root) {
    root.NtfyConfig = cfg;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  return {
    // ntfy 服务器。自建就换成自己的域名，例如 https://ntfy.example.com
    server: 'https://ntfy.sh',

    // topic：32 位随机串，就是收通知的唯一凭证。
    // 页面上只读展示，不允许编辑——改这里要改源码再发布。
    topic: 'Magpie',

    // 访问令牌。公开服务 + 公开 topic 时为 null。
    // 若改成私有 topic，把令牌放 GitHub Secret 并用 env 覆盖，不要写在这里。
    token: null,

    // 两条规则的默认开关（页面上的开关可以覆盖，但只影响本机浏览器）
    rules: {
      quant: true,   // a-quant · TD9 买/卖 4/7/9
      etf: true,     // b-etf · 每日申购份额更新
      move: true     // a-quant · 单日涨跌幅超阈值
    },

    // TD9 需要提醒的计数点位
    td9Levels: [4, 7, 9],

    // 单日涨跌幅提醒阈值（百分比，绝对值）。超过就发。
    moveThresholdPct: 3
  };
});
