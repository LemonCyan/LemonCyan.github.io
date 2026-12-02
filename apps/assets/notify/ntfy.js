/* ==========================================================================
 * ntfy 推送底座 —— 3.app 下所有 app 共用
 *
 * 目的：让任意一个 app 在「条件成立」时，用一行调用把消息推到手机。
 *   Ntfy.sendSignal({ app:'quant', title:'TD9 买入', message:'510300 …' });
 *
 * 配置分两层：
 *   config.js    服务器 / topic / 令牌 / 规则默认开关 —— 跟仓库走，前端与 GitHub Actions 共用
 *   localStorage 启用、演练、冷却、规则开关 —— 只影响这台浏览器
 *
 * 怎么引入：放进 app 的 <head> 里，config.js 必须在 ntfy.js 之前：
 *   <script src="./assets/notify/config.js"></script>
 *   <script src="./assets/notify/ntfy.js"></script>
 *   放 head 的原因：构建器会把 body 里的本地 <script src> 剥掉、改到文档末尾
 *   再注入，而 body 里的**内联**脚本仍留在原位，于是内联代码会比库先执行，
 *   顶层直接调用 Ntfy 会拿到 undefined。放 head 就没有这个时序问题。
 *
 * 设计约束（都是踩过的坑，别改）：
 *   1. 永不抛异常。推送失败不能连累 app 的主流程，所有错误都转成返回值。
 *   2. 永不阻塞。全部返回 Promise，调用方可以不 await。
 *   3. 冷却去重。静态站每次跳页都是整页重载，没有冷却就会一次信号刷十条。
 *   4. 有降级路径。fetch 被 CORS 拦时退回 <img> GET，那条不受 CORS 约束。
 * ========================================================================== */
(function (global) {
  'use strict';

  var VERSION = '20261201_2';

  var LS_CONFIG = 'ntfy.config';
  var LS_DEDUP = 'ntfy.dedup';
  var LS_SEEN = 'ntfy.seen';
  var LS_LOG = 'ntfy.log';

  var DEFAULTS = {
    server: 'https://ntfy.sh',
    topic: '',
    token: '',
    enabled: true,
    dryRun: false,
    cooldownMin: 30,
    // 每条已接入的规则单独开关，键名与 c-notify 页上的 id 一致
    rules: { quant: true, etf: true, move: true }
  };

  /* 连接参数（服务器 / topic / 令牌 / 规则默认值）的唯一事实源是 config.js，
     它同时被 GitHub Actions 的脚本读取，两端才能发到同一个 topic。
     这里只做「兜底读取」：万一 config.js 没加载，退回上面的 DEFAULTS。 */
  var FILE_CONFIG = (global.NtfyConfig && typeof global.NtfyConfig === 'object')
    ? global.NtfyConfig : null;

  var DEDUP_TTL_MS = 7 * 24 * 3600 * 1000; // 冷却记录保留 7 天，过期自动清
  var LOG_MAX = 40;
  var TIMEOUT_MS = 10000;
  /* ---------------- localStorage 安全封装 ----------------
     隐私模式 / 禁用存储时 localStorage 会直接抛异常，
     所以每一次读写都必须包起来，失败就退化成「本次会话内有效」。 */
  var memory = {}; // 存储不可用时的兜底

  function readJSON(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      if (raw == null) return key in memory ? memory[key] : fallback;
      return JSON.parse(raw);
    } catch (e) {
      return key in memory ? memory[key] : fallback;
    }
  }

  function writeJSON(key, value) {
    memory[key] = value;
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- 配置 ----------------
     分三层，优先级从高到低：
       1. config.js     连接参数（server/topic/token）与规则默认开关 —— 跟仓库走，两端共用
       2. localStorage  本机的开关覆盖（启用/演练/冷却/规则开关）—— 只影响这台浏览器
       3. DEFAULTS      代码里的兜底

     为什么 topic 不允许 localStorage 覆盖：
       页面上要把 topic 作为**只读**展示（能看不能改），而且 Actions 用的是 config.js 里的值。
       如果本机还能改 topic，就会出现「页面发到一个 topic、Actions 发到另一个」，
       手机上得订阅两个频道才收得全——这正是要避免的混乱。 */

  function fileConfig() {
    var f = FILE_CONFIG || {};
    return {
      server: normalizeServer(f.server),
      topic: String(f.topic || '').trim(),
      token: String(f.token || '').trim(),
      rules: (f.rules && typeof f.rules === 'object') ? f.rules : null
    };
  }

  function config() {
    var saved = readJSON(LS_CONFIG, {}) || {};
    var file = fileConfig();

    // 连接参数一律以 config.js 为准，localStorage 不得覆盖
    var out = {
      server: file.server,
      topic: file.topic,
      token: file.token
    };

    // 行为开关允许本机覆盖
    out.cooldownMin = saved.cooldownMin === undefined ? DEFAULTS.cooldownMin : Number(saved.cooldownMin);
    if (!isFinite(out.cooldownMin) || out.cooldownMin < 0) out.cooldownMin = DEFAULTS.cooldownMin;
    out.enabled = saved.enabled === undefined ? DEFAULTS.enabled : !!saved.enabled;
    out.dryRun = saved.dryRun === undefined ? DEFAULTS.dryRun : !!saved.dryRun;

    // rules 默认值优先取 config.js，再被本机覆盖逐键合并
    var baseRules = file.rules || DEFAULTS.rules;
    var savedRules = (saved && saved.rules && typeof saved.rules === 'object') ? saved.rules : {};
    var rules = {};
    for (var r in DEFAULTS.rules) {
      var def = baseRules[r] === undefined ? DEFAULTS.rules[r] : !!baseRules[r];
      rules[r] = savedRules[r] === undefined ? def : !!savedRules[r];
    }
    out.rules = rules;
    return out;
  }

  function configure(patch) {
    var next = config();
    if (patch) {
      for (var k in patch) {
        if (patch[k] === undefined) continue;

        // 连接参数是只读的：静默忽略，避免调用方误以为改成功了。
        // 要改请改 3.app/assets/notify/config.js 并重新发布。
        if (k === 'server' || k === 'topic' || k === 'token') continue;

        if (k === 'rules') {
          // 逐键合并，允许只传 { rules: { quant: false } } 而不清掉其它规则
          var rp = patch.rules || {};
          for (var r in rp) {
            if (rp[r] !== undefined) next.rules[r] = !!rp[r];
          }
        } else if (k === 'enabled' || k === 'dryRun' || k === 'cooldownMin') {
          next[k] = patch[k];
        }
      }
    }
    // 只落盘允许本机覆盖的键
    writeJSON(LS_CONFIG, {
      enabled: !!next.enabled,
      dryRun: !!next.dryRun,
      cooldownMin: Number(next.cooldownMin),
      rules: (function () {
        var o = {};
        for (var rr in next.rules) o[rr] = !!next.rules[rr];
        return o;
      })()
    });
    return config();
  }

  /* 单条规则的开关状态；没登记过的规则按开启处理 */
  function ruleEnabled(name) {
    var c = config();
    if (!name) return true;
    return c.rules[name] !== false;
  }

  function normalizeServer(v) {
    var s = String(v || '').trim() || DEFAULTS.server;
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s.replace(/\/+$/, '');
  }

  /* ---------------- 冷却去重 ----------------
     同一个 key 在 cooldownMin 分钟内只发一次。
     去重表按时间戳存，读取时顺手清掉过期项。 */

  function dedupRead() {
    var map = readJSON(LS_DEDUP, {});
    if (!map || typeof map !== 'object') map = {};
    var now = Date.now();
    var dirty = false;
    for (var k in map) {
      if (typeof map[k] !== 'number' || now - map[k] > DEDUP_TTL_MS) {
        delete map[k];
        dirty = true;
      }
    }
    if (dirty) writeJSON(LS_DEDUP, map);
    return map;
  }

  function dedupMark(key) {
    var map = dedupRead();
    map[key] = Date.now();
    writeJSON(LS_DEDUP, map);
  }

  function clearCooldown() {
    writeJSON(LS_DEDUP, {});
  }

  /* ---------------- 内容指纹去重（once） ----------------
     与上面的「冷却」是两种不同语义，别混用：

       cooldown  按时间窗抑制重复，窗口过了还会再发 —— 适合「每半小时最多提醒一次」。
       once      按内容指纹抑制重复，同一份内容永远只发一次 —— 适合「新数据到了才通知」。

     「每日申购份额更新就通知」必须用 once：它要的是「这份数据我通知过了」，
     而不是「距上次通知不到 30 分钟」。用冷却会漏报，或在重开页面时重复报。

     指纹表按 key 存 { fp, at }，同样 7 天过期。 */

  function fingerprint(v) {
    // 稳定的短哈希（FNV-1a 变体）。只用于判等，不用于安全用途。
    var s = String(v == null ? '' : v);
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(16) + ':' + s.length;
  }

  function seenRead() {
    var map = readJSON(LS_SEEN, {});
    if (!map || typeof map !== 'object') map = {};
    var now = Date.now();
    var dirty = false;
    for (var k in map) {
      var e = map[k];
      if (!e || typeof e.at !== 'number' || now - e.at > DEDUP_TTL_MS) {
        delete map[k];
        dirty = true;
      }
    }
    if (dirty) writeJSON(LS_SEEN, map);
    return map;
  }

  function clearSeen() {
    writeJSON(LS_SEEN, {});
  }

  /* ---------------- 发送记录 ----------------
     只留最近 LOG_MAX 条，配置页读它来展示「最近发送」。 */

  function pushLog(entry) {
    var arr = readJSON(LS_LOG, []);
    if (!Array.isArray(arr)) arr = [];
    arr.unshift(entry);
    if (arr.length > LOG_MAX) arr.length = LOG_MAX;
    writeJSON(LS_LOG, arr);
  }

  function log() {
    var arr = readJSON(LS_LOG, []);
    return Array.isArray(arr) ? arr : [];
  }

  function clearLog() {
    writeJSON(LS_LOG, []);
  }

  /* ---------------- 降级发送：GET + <img> ----------------
     跨域 <img> 的加载不走 CORS 检查，服务端收到请求就会推送。
     代价是读不到响应，无法判断成功与否，只能算「尽力送达」。 */

  function beaconSend(cfg, payload) {
    try {
      var q = [];
      function add(name, value) {
        if (value !== undefined && value !== null && value !== '') {
          q.push(name + '=' + encodeURIComponent(value));
        }
      }
      add('title', payload.title);
      add('message', payload.message);
      add('priority', payload.priority);
      add('tags', payload.tags ? payload.tags.join(',') : '');
      add('click', payload.click);
      add('icon', payload.icon);
      add('auth', cfg.token);

      var url = cfg.server + '/' + encodeURIComponent(cfg.topic) + '/publish' +
        (q.length ? '?' + q.join('&') : '');
      var img = new global.Image();
      img.src = url;
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- 主入口 ---------------- */

  function result(ok, skipped, extra) {
    var r = { ok: !!ok };
    if (skipped) r.skipped = skipped;
    if (extra) {
      for (var k in extra) r[k] = extra[k];
    }
    return r;
  }

  /**
   * 发一条通知。
   * @param {Object} opts
   *   title      标题（可中文）
   *   message    正文
   *   app        来源 app id，参与去重 key
   *   key        去重 key，缺省用 app + title + message 拼
   *   priority   1~5，默认 3
   *   tags       ['warning'] 这类 ntfy 标签
   *   click      点击通知跳转的地址
   *   icon       通知图标 URL
   *   cooldownMin 覆盖全局冷却分钟数；0 表示不去重
   * @returns {Promise<{ok:boolean, skipped?:string, error?:string}>}
   *   skipped 取值：disabled（被关掉）/ unconfigured（没填 topic）/
   *                cooldown（冷却中）/ dry-run（演练模式）/
   *                http（服务端拒绝，带 status）/ error（网络失败）
   */
  function send(opts) {
    opts = opts || {};
    var cfg = config();

    if (!cfg.enabled) return Promise.resolve(result(false, 'disabled'));
    if (!cfg.topic) return Promise.resolve(result(false, 'unconfigured'));

    var title = opts.title == null ? '' : String(opts.title);
    var message = opts.message == null ? '' : String(opts.message);
    var key = String(opts.key || [opts.app || '', title, message].join('|'));

    var cdMin = opts.cooldownMin != null ? Number(opts.cooldownMin) : cfg.cooldownMin;
    if (!isFinite(cdMin) || cdMin < 0) cdMin = 0;
    if (cdMin > 0) {
      var last = dedupRead()[key];
      if (last && Date.now() - last < cdMin * 60000) {
        return Promise.resolve(result(false, 'cooldown', { key: key, lastAt: last }));
      }
    }

    var payload = { topic: cfg.topic, message: message };
    if (title) payload.title = title;
    if (opts.priority) payload.priority = Number(opts.priority);
    if (opts.tags) payload.tags = [].concat(opts.tags);
    if (opts.click) payload.click = String(opts.click);
    if (opts.icon) payload.icon = String(opts.icon);
    if (opts.actions) payload.actions = opts.actions;
    if (opts.markdown != null) payload.markdown = !!opts.markdown;

    if (cfg.dryRun) {
      pushLog({ at: Date.now(), ok: false, skipped: 'dry-run', title: title, message: message });
      return Promise.resolve(result(false, 'dry-run', { payload: payload }));
    }

    var headers = { 'Content-Type': 'application/json' };
    if (cfg.token) headers.Authorization = 'Bearer ' + cfg.token;

    var ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
    }, TIMEOUT_MS);

    var init = {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload),
      cache: 'no-store',
      keepalive: true
    };
    if (ctrl) init.signal = ctrl.signal;

    // 用 .then(onOk, onNetworkError) 的双参形式，而不是 .then().catch()：
    // 后者会把 onOk 里抛出的异常也送进 catch，于是一个「服务器回了 403」会被
    // 误当成网络故障去走 <img> 降级，而 <img> 读不到响应，最终谎报成功。
    return global.fetch(cfg.server + '/', init).then(function (res) {
      clearTimeout(timer);

      /* ---- 服务器有回应 ---- */
      if (!res.ok) {
        // 4xx/5xx 说明请求确实到达了服务端，只是被拒绝（token 错、topic 不存在、
        // 超配额…）。此时退回 <img> 会被同样拒绝，绝不能当成成功。
        var httpMsg = 'HTTP ' + res.status;
        pushLog({
          at: Date.now(), ok: false, error: httpMsg, title: title, message: message
        });
        return result(false, 'http', { error: httpMsg, status: res.status });
      }

      return res.json().catch(function () { return {}; }).then(function (json) {
        dedupMark(key);
        pushLog({
          at: Date.now(), ok: true, via: 'fetch',
          title: title, message: message, id: (json && json.id) || ''
        });
        return result(true, null, { id: (json && json.id) || '' });
      });
    }, function (err) {
      /* ---- 网络层失败：断网 / CORS 预检被拦 / 超时 ---- */
      clearTimeout(timer);
      var msg = String((err && err.message) || err || 'unknown');

      // 请求根本没送达，退回 <img>。跨域 <img> 不走 CORS 检查，服务端收到就会推送。
      // Content-Type: application/json 会触发预检，预检失败时请求确实没发出去，
      // 所以这里退回不会造成「已经发成功又重复发一次」。
      if (beaconSend(cfg, payload)) {
        dedupMark(key);
        pushLog({
          at: Date.now(), ok: true, via: 'beacon', title: title, message: message
        });
        return result(true, null, { via: 'beacon' });
      }

      pushLog({
        at: Date.now(), ok: false, error: msg, title: title, message: message
      });
      return result(false, 'error', { error: msg });
    });
  }

  /* 语义化别名：在「条件成立」处调用，读起来更顺 */
  function sendSignal(opts) {
    return send(opts);
  }

  /**
   * 内容变了才发：同一个 key，指纹不变就跳过，变了就发。
   *
   * 用于「新数据到了才通知」——例如 b-etf 的每日申购份额：
   *   Ntfy.once({
   *     key: 'etf:share:csi300',
   *     fingerprint: latestDate + '|' + v,   // 数据内容，变了自己就会发
   *     title: '申购数据已更新',
   *     message: '2026-12-01 清算份额 11.2 亿份'
   *   });
   *
   * 与 send 的 cooldown 区别见上方注释：这是「内容指纹」语义，不是时间窗。
   * 注意 once 内部把 cooldownMin 置 0 交给指纹判定，避免两道闸门互相干扰。
   *
   * @returns {Promise<{ok:boolean, skipped?:string}>}
   *   skipped 在原有取值外多一个 unchanged（指纹没变，什么都没发）
   */
  function once(opts) {
    opts = opts || {};
    var key = String(opts.key || '');
    if (!key) return send(opts);

    var fp = fingerprint(opts.fingerprint != null ? opts.fingerprint
      : [opts.title, opts.message].join('|'));

    var map = seenRead();
    var prev = map[key];
    if (prev && prev.fp === fp) {
      return Promise.resolve(result(false, 'unchanged', { key: key, fp: fp }));
    }

    var patched = {};
    for (var k in opts) patched[k] = opts[k];
    patched.cooldownMin = 0; // 指纹已负责去重，时间窗会互相打架

    return send(patched).then(function (r) {
      /* 只在「确实发出去了」之后才落指纹。
         这个顺序很关键：如果在发送前就记，那么用户还没配 topic 时打开页面，
         指纹已经被写死，等他配好 topic 回来，当天的信号会被判成「已发过」
         而永远收不到——这是本实现最早版本的真实 bug，测试里复现过。

         反过来，「发送失败就不记」意味着下次打开会重试。对每日数据类通知
         这是正确的：失败本身就是「还没通知到」，应该再试。
         只有 skipped=unchanged 之外的失败（网络、HTTP 错误）才落到这里。 */
      if (r && r.ok) {
        var m = seenRead();
        m[key] = { fp: fp, at: Date.now() };
        writeJSON(LS_SEEN, m);
      }
      return r;
    });
  }

  /* ---------------- 杂项 ---------------- */

  function status() {
    var cfg = config();
    return {
      configured: !!cfg.topic,
      enabled: cfg.enabled,
      dryRun: cfg.dryRun,
      server: cfg.server,
      topic: cfg.topic,
      hasToken: !!cfg.token,
      cooldownMin: cfg.cooldownMin,
      rules: cfg.rules
    };
  }

  /* 生成随机 topic：ntfy 公开 topic 的 topic 名就是唯一凭证，越长越难猜 */
  function randomTopic(len) {
    var n = Math.max(12, Math.min(64, Number(len) || 32));
    var alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    var out = '';
    var buf = new Uint8Array(n);
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(buf);
      for (var i = 0; i < n; i++) out += alphabet[buf[i] % alphabet.length];
    } else {
      for (var j = 0; j < n; j++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return out;
  }

  global.Ntfy = {
    version: VERSION,
    config: config,
    configure: configure,
    status: status,
    ruleEnabled: ruleEnabled,
    send: send,
    sendSignal: sendSignal,
    once: once,
    fingerprint: fingerprint,
    randomTopic: randomTopic,
    log: log,
    clearLog: clearLog,
    clearCooldown: clearCooldown,
    clearSeen: clearSeen
  };
})(window);
