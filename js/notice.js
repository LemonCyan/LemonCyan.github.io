/* 桌面右下角公告卡：只在「本次会话第一次进入首页」时出现一次，超时自动关闭，也可手动关闭。
   纯前端、无依赖，样式见 /css/notice.css。 */
(function () {
  'use strict';

  var AUTO_CLOSE_MS = 10000;   // 自动关闭时间；设 0 表示不自动关闭
  var TITLE = '十二条生活原则';
  var OK_TEXT = '知道了';

  // 显示时机（按需求收敛，只留一条规则）：
  //   1. 只在首页出现 —— 文章页 / 目录页 / 3.app 页一律不弹；
  //   2. 本次会话只出现一次 —— 从首页点进别的链接、再点回首页、刷新首页，都不再弹。
  // 想改成"每次打开首页都弹"，把 SEEN_STORAGE 设为 'memory'；
  // 想改成"整个浏览器只弹一次"（永不再出现），设为 'local'。
  var SEEN_KEY = 'notice-seen';
  var SEEN_STORAGE = 'session';   // session | memory | local

  // 首页判定：优先看模板给的 body[data-page="home"]（layout.html 里 isHome 时输出），
  // 拿不到标记时退回 URL 判断，兼容 / 与 /index.html 两种写法。
  function isHomePage() {
    var body = document.body;
    if (body && body.getAttribute('data-page') === 'home') return true;
    if (body && body.hasAttribute('data-page')) return false;
    var p = location.pathname.replace(/index\.html?$/i, '');
    return p === '/' || p === '';
  }

  function store() {
    try {
      if (SEEN_STORAGE === 'local') return window.localStorage;
      if (SEEN_STORAGE === 'session') return window.sessionStorage;
    } catch (e) {}
    return null;
  }

  function alreadySeen() {
    var s = store();
    try { return !!(s && s.getItem(SEEN_KEY) === '1'); } catch (e) { return false; }
  }

  function markSeen() {
    var s = store();
    try { if (s) s.setItem(SEEN_KEY, '1'); } catch (e) {}
  }

  function shouldShow() {
    return isHomePage() && !alreadySeen();
  }

  var ITEMS = [
    '每天写作，把想法写清楚',
    '身体放在第一位：睡够、运动、定期体检',
    '只做一件能复利十年的事，并持续交付',
    '把 AI 当同事用，同时守住判断力和品味',
    '至少存够一年生活费，再去冒险',
    '长期投资低成本指数，少碰杠杆',
    '每年学一项和本行无关的硬技能',
    '维护五到十段深交，主动联系',
    '作品公开，让机会来找你',
    '少看新闻，多读原著',
    '每年复盘一次，砍掉三件不再值得做的事',
    '对家人多花时间，别等以后'
  ];

  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function mount() {
    if (document.querySelector('.notice')) return; // 防止重复注入
    if (!shouldShow()) return;                     // 非首页 / 本次会话已弹过 → 不打扰

    // 立即记下「已弹过」：即使这张卡马上被手动关掉，本次会话后续页面也不再出现。
    markSeen();

    var card = el('aside', 'notice');
    card.setAttribute('role', 'complementary');
    card.setAttribute('aria-label', TITLE);

    /* ----- 标题行 ----- */
    var head = el('div', 'notice-head');
    head.appendChild(el('span', 'notice-title', TITLE));

    var timer = el('span', 'notice-timer');
    timer.setAttribute('aria-hidden', 'true');
    var close = el('button', 'notice-close', '\u00d7');
    close.type = 'button';
    close.title = '关闭';
    close.setAttribute('aria-label', '关闭公告');
    head.appendChild(timer);
    head.appendChild(close);
    card.appendChild(head);

    /* ----- 正文列表 ----- */
    var body = el('div', 'notice-body');
    var list = el('ol', 'notice-list');
    ITEMS.forEach(function (text, i) {
      var li = el('li');
      li.appendChild(el('span', 'notice-n', String(i + 1)));
      li.appendChild(el('span', 'notice-t', text));
      list.appendChild(li);
    });
    body.appendChild(list);
    card.appendChild(body);

    /* ----- 底部手动关闭 ----- */
    var foot = el('div', 'notice-foot');
    var ok = el('button', 'notice-ok', OK_TEXT);
    ok.type = 'button';
    foot.appendChild(ok);
    card.appendChild(foot);

    /* ----- 倒计时进度条 ----- */
    var bar = el('div', 'notice-progress');
    var fill = el('span', 'notice-progress-fill');
    bar.appendChild(fill);
    card.appendChild(bar);

    document.body.appendChild(card);

    /* ================= 关闭逻辑 ================= */
    var closed = false;
    var paused = false;
    var remaining = AUTO_CLOSE_MS;
    var tickId = 0;
    var endTime = Date.now() + remaining;

    function dismiss() {
      if (closed) return;
      closed = true;
      stopClock();
      document.removeEventListener('keydown', onKey, true);
      if (reduced.matches) {
        card.remove();
        return;
      }
      card.dataset.leaving = 'true';
      card.addEventListener('animationend', function () { card.remove(); }, { once: true });
      // 兜底：animationend 偶发不触发时也能收尾
      setTimeout(function () { if (card.isConnected) card.remove(); }, 600);
    }

    close.addEventListener('click', dismiss);
    ok.addEventListener('click', dismiss);

    // Esc 关闭。用捕获阶段 + stopPropagation，保证 Esc 先关「最上层」的这张卡，
    // 不会顺带把 window-manager 里正在打开的搜索窗口一起关掉。
    function onKey(e) {
      if (e.key !== 'Escape' || closed) return;
      e.stopPropagation();
      dismiss();
    }
    document.addEventListener('keydown', onKey, true);

    /* ================= 倒计时（基于绝对时间，杜绝累积误差与跳秒） ================= */
    function paint() {
      var left = Math.max(0, remaining);
      var sec = Math.ceil(left / 1000);
      timer.textContent = sec + 's' + (paused ? ' (已暂停)' : '');
      var ratio = AUTO_CLOSE_MS > 0 ? left / AUTO_CLOSE_MS : 1;
      fill.style.transform = 'scaleX(' + ratio + ')';
      card.dataset.paused = paused ? 'true' : 'false';
    }

    function tick() {
      if (closed || paused) return;
      var now = Date.now();
      remaining = Math.max(0, endTime - now);
      paint();
      if (remaining <= 0) {
        remaining = 0;
        dismiss();
      }
    }

    function startClock() {
      if (closed || AUTO_CLOSE_MS <= 0 || tickId) return;
      endTime = Date.now() + remaining;
      tickId = window.setInterval(tick, 100);
    }

    function stopClock() {
      if (tickId) { clearInterval(tickId); tickId = 0; }
    }

    /* 悬停暂停：悬停/阅读时暂停倒计时，移开时精准恢复（基于绝对时间） */
    var holds = { hover: false, focus: false, hidden: false };

    function syncPaused() {
      var next = holds.hover || holds.focus || holds.hidden;
      if (next === paused) return;
      if (next) {
        // 进入暂停态：固定保存此刻剩余的毫秒数
        remaining = Math.max(0, endTime - Date.now());
      } else {
        // 恢复计时：以当前时间为新基准加上剩余毫秒，消除停滞期间的时间漂移
        endTime = Date.now() + remaining;
      }
      paused = next;
      paint();
    }
    function hold(kind, on) {
      holds[kind] = on;
      syncPaused();
    }

    card.addEventListener('pointerenter', function () { hold('hover', true); });
    card.addEventListener('pointerleave', function () {
      holds.hover = false;
      holds.focus = false; // 鼠标移开时同时解除焦点状态，避免点击卡片内部滚动物料后导致 focus 永久残留卡死
      syncPaused();
    });
    card.addEventListener('focusin', function () { hold('focus', true); });
    card.addEventListener('focusout', function (e) {
      if (!card.contains(e.relatedTarget)) hold('focus', false);
    });
    // 标签页切到后台时也停下，回来重新计时（避免"切回来就已关闭"）
    document.addEventListener('visibilitychange', function () {
      hold('hidden', !!document.hidden);
    });

    paint();
    if (AUTO_CLOSE_MS > 0) startClock(); else timer.textContent = '';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
