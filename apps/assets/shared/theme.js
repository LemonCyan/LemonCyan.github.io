/* ==========================================================================
 * 站点主题的「唯一事实源读取 + 单向派生」—— 3.app 下所有跟随站点明暗的 app 都走这里
 *
 * 为什么必须集中：
 *   3.app/README.md 的约定是：站点的唯一事实源是 <body data-scheme="dark|light">
 *   （顶栏那一个主题按钮写它，同时写 localStorage['site-scheme']），app 不要自建一套。
 *   但重构前 i-md.html 有 updateSiteTheme()、j-mermaid.html 有 getSiteScheme() +
 *   updateRootTheme()，各自读 body、各自兜底、各自挂 MutationObserver，兜底默认值还不一样
 *   （两处都写死 'dark'）。这种「第二事实源」不会报错，只会让某天只改一处时
 *   两个 app 的明暗跟站点对不上，且没人能一眼看出哪边是对的。
 *
 * ⚠ data-theme 是**纯派生值 / 呈现层**，不是事实源：
 *   两套 CSS 的深浅色令牌挂在 .md-root[data-theme="dark"] / .mm-root[data-theme="dark"]
 *   上，所以 applyTo() 仍然要把 scheme 写进根元素的 data-theme。
 *   但这个属性只允许**从 body[data-scheme] 单向同步过来**：
 *   本文件里没有任何一处写 body.dataset.scheme 或 localStorage['site-scheme']。
 *   谁想改主题就去改 body[data-scheme]（顶栏按钮），不要在这里加写回逻辑 ——
 *   一旦反向写回，就又变成两个事实源互相覆盖。
 *
 * 引入方式（UMD，与 assets/notify/config.js、assets/shared/num.js 同一套写法）：
 *   浏览器  <script src="./assets/shared/theme.js"></script>   → window.SiteTheme
 *   Node    require('./assets/shared/theme.js')                → module.exports
 *           （Node 里没有 document/localStorage，getScheme() 只会返回 'light'，
 *             放出来只是为了和同目录其它 shared 模块保持同一种写法）
 * ========================================================================== */
(function (root, factory) {
  var api = factory();

  // Node（保持与 num.js / share.js / config.js 一致的导出习惯）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  // 浏览器
  if (root) {
    root.SiteTheme = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  // 站点顶栏按钮写的那两个位置，键名固定，不要另起
  var SCHEME_ATTR = 'data-scheme';
  var SCHEME_STORAGE_KEY = 'site-scheme';

  // 最末一层兜底。用 'light' 而不是 'dark'：
  // 没有 body[data-scheme] 只可能出现在「脱离站点单独打开 html」这种场景，
  // 那时没有任何信号说明用户偏好深色，选浅色不会把浅底页面误判成深色
  // （反过来的误判会让深色文字落在深色底上，直接不可读）。
  var FALLBACK_SCHEME = 'light';

  /** 只认 'light' / 'dark'，其余（含 null、''、'auto'）一律返回 null。 */
  function normalizeScheme(value) {
    var s = String(value == null ? '' : value).toLowerCase();
    return s === 'dark' || s === 'light' ? s : null;
  }

  function hasDocument() {
    return typeof document !== 'undefined' && document && document.body;
  }

  /**
   * 当前站点明暗。只读，永不写入。
   *
   * 优先级：
   *   1. document.body.dataset.scheme —— 唯一事实源，顶栏按钮写的就是它
   *   2. localStorage['site-scheme']  —— 回退：站点外壳脚本还没把属性写上去时（首帧）
   *   3. 'light'
   */
  function getScheme() {
    if (hasDocument()) {
      var fromBody = normalizeScheme(document.body.getAttribute(SCHEME_ATTR));
      if (fromBody) return fromBody;
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        var saved = normalizeScheme(localStorage.getItem(SCHEME_STORAGE_KEY));
        if (saved) return saved;
      }
    } catch (e) {
      // 隐私模式 / 禁 cookie 时 getItem 会抛，忽略即可，继续走兜底
    }
    return FALLBACK_SCHEME;
  }

  /**
   * 订阅站点明暗变化。
   *
   * - 注册时**立即**同步调用一次 fn(scheme)：
   *   调用方不用再单独写一次「初始化时也跑一遍」，少一处漏掉的机会。
   * - 之后用 MutationObserver 盯 body 的 data-scheme 属性（只有这一个属性）。
   * - 返回 disconnect()，调用方在销毁时用它解绑；没有 MutationObserver 的旧环境
   *   返回一个空函数，调用方无需判空。
   */
  function onSchemeChange(fn) {
    if (typeof fn !== 'function') return function () {};

    // 先同步跑一次，保证首屏就有正确的 data-theme（避免闪一下默认色）
    fn(getScheme());

    var observer = null;
    var stopped = false;
    if (typeof MutationObserver !== 'undefined' && hasDocument()) {
      observer = new MutationObserver(function () {
        // stopped 判断：MutationObserver.disconnect() 之后本不该再有回调（规范会丢弃
        // 已排队但未派发的记录），但不同引擎/极简 DOM 实现并不都保证这一点。
        // 加一个布尔判断，让「disconnect 之后一定不再回调」成为本模块自己的承诺，
        // 而不是依赖宿主实现。
        if (stopped) return;
        // 不读 mutation 记录，直接重取：getScheme 的优先级判断只有一份
        fn(getScheme());
      });
      observer.observe(document.body, { attributes: true, attributeFilter: [SCHEME_ATTR] });
    }

    return function disconnect() {
      stopped = true;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };
  }

  /**
   * 把 scheme 写到 el 的 data-theme 上 —— 这是**呈现层**，不是事实源。
   *
   * 存在的原因：两套样式表用 .md-root[data-theme="dark"] / .mm-root[data-theme="dark"]
   * 选令牌，改选择器要动几百行 CSS，风险远大于保留这一个派生属性。
   * 所以这里只做「往下写」，不做任何「往上写回」：本函数不碰 body、不碰 localStorage。
   *
   * scheme 传空时自动取 getScheme()，省掉调用方 `applyTo(el, SiteTheme.getScheme())`。
   * 返回实际写进去的值，便于调用方顺手复用（例如按明暗决定 mermaid 主题）。
   */
  function applyTo(el, scheme) {
    if (!el) return null;
    var next = normalizeScheme(scheme) || getScheme();
    // dataset 在真实浏览器里一定存在；兜底 setAttribute 是为了兼容极简 DOM 实现
    if (el.dataset) {
      el.dataset.theme = next;
    } else {
      el.setAttribute('data-theme', next);
    }
    return next;
  }

  return {
    getScheme: getScheme,
    onSchemeChange: onSchemeChange,
    applyTo: applyTo,
    // 常量也导出，调用方判断 / 调试时不用再自己抄一遍字符串
    FALLBACK_SCHEME: FALLBACK_SCHEME
  };
});
