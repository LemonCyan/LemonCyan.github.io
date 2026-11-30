/**
 * LemonCyan Quant Terminal - 纯前端数据引擎 (engine.js)
 * 集成指标与 Alpha 因子因果安全计算、东方财富单源行情拉取、分层缓存与并发扫描。
 */

(function (global) {
  'use strict';

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 1: 统一技术指标与五大维度 Alpha 因子计算引擎
  // ═══════════════════════════════════════════════════════════════════════════

  const EMA_FAST_PERIOD = 20;
  const EMA_SLOW_PERIOD = 60;
  const VOL5_PERIOD = 5;
  const VOL60_PERIOD = 60;

  const MACD_FAST = 12;
  const MACD_SLOW = 26;
  const MACD_SIGNAL = 9;

  const RSI_PERIOD = 12;

  const TD9_SETUP_COUNT = 9;
  const TD9_LOOKBACK = 4;

  const GK_VOL_PERIOD = 14;

  const EMA_TREND_144 = 144;

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function cleanNumericArray(arr, fallbackZero = false) {
    const n = arr.length;
    const out = new Float64Array(n);
    let lastValid = NaN;
    for (let i = 0; i < n; i++) {
      const v = Number(arr[i]);
      if (Number.isFinite(v)) {
        lastValid = v;
        out[i] = v;
      } else if (Number.isFinite(lastValid)) {
        out[i] = lastValid;
      } else {
        out[i] = fallbackZero ? 0.0 : NaN;
      }
    }
    return out;
  }

  function ewmAlpha(arr, alpha, minPeriods = 1) {
    const n = arr.length;
    const out = new Float64Array(n);
    let ema = NaN;
    let count = 0;
    const oneMinusA = 1.0 - alpha;

    for (let i = 0; i < n; i++) {
      const x = arr[i];
      if (Number.isFinite(x)) {
        count += 1;
        ema = Number.isFinite(ema) ? (alpha * x + oneMinusA * ema) : x;
        out[i] = count >= minPeriods ? ema : NaN;
      } else {
        out[i] = count >= minPeriods ? ema : NaN;
      }
    }
    return out;
  }

  function ewmSpan(arr, span, minPeriods = 1) {
    return ewmAlpha(arr, 2.0 / (span + 1.0), minPeriods);
  }

  function rollingMean(arr, window, minPeriods = 1) {
    const n = arr.length;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const start = Math.max(0, i - window + 1);
      let sum = 0.0;
      let count = 0;
      for (let j = start; j <= i; j++) {
        const v = arr[j];
        if (Number.isFinite(v)) {
          sum += v;
          count += 1;
        }
      }
      out[i] = count >= minPeriods ? sum / count : NaN;
    }
    return out;
  }

  function rollingStd(arr, window, minPeriods = 2) {
    const n = arr.length;
    const out = new Float64Array(n);
    const effMin = Math.max(1, minPeriods);
    for (let i = 0; i < n; i++) {
      const start = Math.max(0, i - window + 1);
      let sum = 0.0;
      let count = 0;
      for (let j = start; j <= i; j++) {
        const v = arr[j];
        if (Number.isFinite(v)) {
          sum += v;
          count += 1;
        }
      }
      if (count < effMin || count < 2) {
        out[i] = NaN;
        continue;
      }
      const mean = sum / count;
      let sq = 0.0;
      for (let j = start; j <= i; j++) {
        const v = arr[j];
        if (Number.isFinite(v)) {
          const d = v - mean;
          sq += d * d;
        }
      }
      out[i] = Math.sqrt(sq / (count - 1));
    }
    return out;
  }

  function calculateAllIndicators(bars) {
    if (!Array.isArray(bars) || bars.length === 0) return [];

    const n = bars.length;
    const open = cleanNumericArray(bars.map((b) => b.open ?? b.close));
    const high = cleanNumericArray(bars.map((b) => b.high ?? b.close));
    const low = cleanNumericArray(bars.map((b) => b.low ?? b.close));
    const close = cleanNumericArray(bars.map((b) => b.close));
    const volume = cleanNumericArray(bars.map((b) => b.volume ?? 0.0), true);

    // 1. 经典均线与均量
    const emaFast = ewmSpan(close, EMA_FAST_PERIOD);
    const emaSlow = ewmSpan(close, EMA_SLOW_PERIOD);
    const vol5 = rollingMean(volume, VOL5_PERIOD, 1);
    const vol60 = rollingMean(volume, VOL60_PERIOD, 1);

    // 2. MACD (12, 26, 9)
    const macdEmaFast = ewmSpan(close, MACD_FAST);
    const macdEmaSlow = ewmSpan(close, MACD_SLOW);
    const dif = new Float64Array(n);
    for (let i = 0; i < n; i++) dif[i] = macdEmaFast[i] - macdEmaSlow[i];
    const dea = ewmSpan(dif, MACD_SIGNAL);
    const macdHist = new Float64Array(n);
    for (let i = 0; i < n; i++) macdHist[i] = dif[i] - dea[i];

    // 3. RSI(12) 相对强弱指标
    const gain = new Float64Array(n);
    const loss = new Float64Array(n);
    gain[0] = NaN;
    loss[0] = NaN;
    for (let i = 1; i < n; i++) {
      const d = close[i] - close[i - 1];
      gain[i] = d > 0 ? d : 0.0;
      loss[i] = d < 0 ? -d : 0.0;
    }
    const avgGain = ewmAlpha(gain, 1.0 / RSI_PERIOD, RSI_PERIOD);
    const avgLoss = ewmAlpha(loss, 1.0 / RSI_PERIOD, RSI_PERIOD);
    const rsi = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const ag = avgGain[i];
      const al = avgLoss[i];
      if (!Number.isFinite(ag) || !Number.isFinite(al)) {
        rsi[i] = 50.0;
      } else if (ag === 0.0 && al === 0.0) {
        rsi[i] = 50.0;
      } else if (al === 0.0) {
        rsi[i] = 100.0;
      } else if (ag === 0.0) {
        rsi[i] = 0.0;
      } else {
        const rs = ag / al;
        rsi[i] = 100.0 - 100.0 / (1.0 + rs);
      }
    }

    // 4. TD9 神奇九转
    const td9BuySetup = new Int8Array(n);
    const td9SellSetup = new Int8Array(n);
    const td9PerfectBuy = new Uint8Array(n);
    const td9PerfectSell = new Uint8Array(n);
    let buyCount = 0;
    let sellCount = 0;
    for (let i = 0; i < n; i++) {
      if (i < TD9_LOOKBACK) continue;
      if (close[i] < close[i - TD9_LOOKBACK]) {
        // 计数到 9 即完成一次 setup，之后**重新从 1 起算**。
        // 不能写成 Math.min(buyCount+1, 9)：一旦到 9 就永久饱和，
        // 持续下跌里每根都满足 === 9，标记和信号全部失真
        // （实测 4800 根里有 547 根被判成 9，最长连续 23 根）。
        buyCount = buyCount >= TD9_SETUP_COUNT ? 1 : buyCount + 1;
        sellCount = 0;
      } else if (close[i] > close[i - TD9_LOOKBACK]) {
        sellCount = sellCount >= TD9_SETUP_COUNT ? 1 : sellCount + 1;
        buyCount = 0;
      } else {
        buyCount = 0;
        sellCount = 0;
      }
      td9BuySetup[i] = buyCount;
      td9SellSetup[i] = sellCount;

      if (i >= 8) {
        if (buyCount === TD9_SETUP_COUNT) {
          const min67 = Math.min(low[i - 3], low[i - 2]);
          if (low[i] <= min67 || low[i - 1] <= min67) td9PerfectBuy[i] = 1;
        }
        if (sellCount === TD9_SETUP_COUNT) {
          const max67 = Math.max(high[i - 3], high[i - 2]);
          if (high[i] >= max67 || high[i - 1] >= max67) td9PerfectSell[i] = 1;
        }
      }
    }

    // 5. Alpha 因子 (GK-Vol / Bias-144)
    // 5.1 Garman-Klass 极值微观波动率 (GKYZ)
    const sqrtAnn = Math.sqrt(252);
    const gkFactor = 2.0 * Math.log(2.0) - 1.0;
    const gkyzInstant = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const cPrev = i > 0 ? close[i - 1] : open[0];
      const ov = Math.log(open[i] / (cPrev + 1e-8));
      const hl = Math.log(high[i] / (low[i] + 1e-8));
      const co = Math.log(close[i] / (open[i] + 1e-8));
      gkyzInstant[i] = ov * ov + 0.5 * hl * hl - gkFactor * co * co;
    }
    const gkyzRoll = rollingMean(gkyzInstant, GK_VOL_PERIOD, 3);
    const gkyzVol14 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      gkyzVol14[i] = (Number.isFinite(gkyzRoll[i]) ? Math.sqrt(Math.max(gkyzRoll[i], 0.0)) : 0.0) * sqrtAnn;
    }

    // 5.2 EMA144 长趋势偏离度 (Bias-144)
    const ema144 = ewmSpan(close, EMA_TREND_144);
    const spreadEma144 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      spreadEma144[i] = (close[i] - ema144[i]) / (ema144[i] + 1e-8);
    }

    // 6. 组装全量特征上下文列表 (每根 Bar 含 prev_* 对比项)
    const contexts = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const curClose = close[i];
      const prevClose = i >= 1 ? close[i - 1] : null;
      const changePct = (prevClose !== null && prevClose > 0)
        ? ((curClose - prevClose) / prevClose) * 100.0
        : 0.0;

      contexts[i] = {
        timestamp: Number(b.time_sec),
        time_str: String(b.date || b.time_sec),
        change_pct: changePct,
        close: curClose,
        ema_fast: emaFast[i],
        ema_slow: emaSlow[i],
        vol5: vol5[i],
        vol60: vol60[i],
        macd_hist: macdHist[i],
        rsi: rsi[i],
        td9_buy_setup: td9BuySetup[i],
        td9_sell_setup: td9SellSetup[i],
        td9_perfect_buy: Boolean(td9PerfectBuy[i]),
        td9_perfect_sell: Boolean(td9PerfectSell[i]),
        prev_close: prevClose,
        prev_macd_hist: i >= 1 ? macdHist[i - 1] : null,
        garman_klass_vol_14: gkyzVol14[i],
        spread_ema_144: spreadEma144[i],
      };
    }

    return contexts;
  }

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  function formatSeriesForTv(contexts, field) {
    const out = [];
    for (let i = 0; i < contexts.length; i++) {
      const ctx = contexts[i];
      const v = ctx?.[field];
      if (isFiniteNum(v)) {
        out.push({ time: Number(ctx.timestamp), value: round4(v) });
      }
    }
    return out;
  }

  function formatTd9CountSeries(contexts, field) {
    // TD9 计数进程曲线：买/卖各自一条 0~9 的连续序列。
    // 0 表示该方向计数被打断（另一方向接管或十字星重置），直接画 0
    // 而不是跳过该点，否则折线会在断点处被错误地连成一条斜线。
    const out = [];
    for (let i = 0; i < contexts.length; i++) {
      const ctx = contexts[i];
      const v = Number(ctx?.[field]);
      if (Number.isFinite(v)) {
        out.push({ time: Number(ctx.timestamp), value: v });
      }
    }
    return out;
  }

  function formatTd9Markers(contexts) {
    const markers = [];
    for (let i = 0; i < contexts.length; i++) {
      const ctx = contexts[i];
      const t = Number(ctx.timestamp);
      if (ctx.td9_buy_setup === 9) {
        markers.push({
          time: t,
          position: 'belowBar',
          color: '#a855f7',
          shape: 'circle',
          size: 0,
          text: ctx.td9_perfect_buy ? 'P9' : '9',
        });
      } else if (ctx.td9_sell_setup === 9) {
        markers.push({
          time: t,
          position: 'aboveBar',
          color: '#f59e0b',
          shape: 'circle',
          size: 0,
          text: ctx.td9_perfect_sell ? 'P9' : '9',
        });
      }
    }
    return markers;
  }

  // 左侧自选列表的信号徽标：仅由 TD9 九转计数触发。
  // RSI 顶底背离曾是一个信号源，但主图 R 标记移除后它只剩徽标作用，
  // 与副图 RSI 曲线语义重复，故整体下线（背离计算也已一并剪除）。
  function extractRecentAlerts(contexts, lookback = 3) {
    if (!Array.isArray(contexts) || contexts.length === 0) return [];

    const total = contexts.length;
    const lb = Math.max(1, Math.min(lookback, 10));
    const startIdx = Math.max(0, total - lb);
    const hits = [];

    for (let i = total - 1; i >= startIdx; i--) {
      const ctx = contexts[i];
      if (!ctx) continue;

      const isBuy9 = ctx.td9_buy_setup === 9;
      const isSell9 = ctx.td9_sell_setup === 9;
      if (!isBuy9 && !isSell9) continue;

      // 同一根 K 线买 9 与卖 9 理论上互斥（计数会被对方清零），
      // 这里仍保留 conflict 分支作为防御，避免异常数据下静默丢信号。
      let direction = 'long';
      if (isBuy9 && isSell9) direction = 'conflict';
      else if (isSell9) direction = 'short';

      hits.push({
        bar_offset: total - 1 - i,
        direction,
        sources: ['TD9'],
      });
    }

    return hits;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 2: 东方财富单源行情拉取、分层缓存与并发扫描客户端
  // ═══════════════════════════════════════════════════════════════════════════

  const EM_ULIST_URL = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
  const EM_KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
  // 腾讯备用源：东财 kline 间歇性连接重置时兜底。
  // 该接口带 access-control-allow-origin: *，浏览器可直连，无需代理。
  const TENCENT_KLINE_URL = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';

  const HISTORY_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时历史 K 线基线
  const QUOTE_CACHE_TTL_MS = 10 * 60 * 1000;        // 10 分钟实时现价与估值缓存
  const MAX_SCAN_CONCURRENCY = 6;                   // 浏览器同源并发控制
  const KLINE_RETRY = 4;                            // K 线接口间歇性重置，重试次数
  const TENCENT_RETRY = 2;                          // 备用源重试次数（它比东财稳定）
  const KEEP_BARS = 320;                            // 与 a-quant.mjs 的 KEEP_BARS 保持一致
  /**
   * 备用源有效性闸门：腾讯对北证50（bj899050）只回 1 根日线，
   * 拿它当序列会把主图打成一根蜡烛。少于这个根数一律视为该源对该标的无效，
   * 交给内联基线兜底（基线有完整 320 根）。
   */
  const TENCENT_MIN_BARS = 20;

  /**
    * 读基线（由 a-quant.html 从 data/a-quant.json 载入到 window.QUANT_DATA）。
   * 结构：{ code: [ [YYYYMMDD, open, high, low, close, volume], ... ] }
   * 转成与 cleanKlineStrings 一致的 bar 对象数组。
   * 基线缺失或格式异常时返回空数组，调用方会退回「报错」路径。
   */
  function readQuantBaseline(code) {
    try {
      const g = typeof window !== 'undefined' ? window : globalThis;
      const raw = g.QUANT_DATA;
      if (!raw || !raw.data) return [];
      const bars = raw.data[String(code)];
      if (!Array.isArray(bars) || !bars.length) return [];
      const out = [];
      for (const b of bars) {
        if (!Array.isArray(b) || b.length < 6) continue;
        const ds = String(b[0]);
        if (!/^\d{8}$/.test(ds)) continue;
        const iso = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
        const timeSec = parseDateUtcSec(iso);
        const open = toFinite(b[1]);
        const high = toFinite(b[2]);
        const low = toFinite(b[3]);
        const close = toFinite(b[4]);
        const volume = toFinite(b[5]);
        if (timeSec === null || !(close > 0)) continue;
        out.push({
          time_sec: timeSec,
          date: iso,
          open: open > 0 ? open : close,
          high: high > 0 ? high : close,
          low: low > 0 ? low : close,
          close,
          volume: volume >= 0 ? volume : 0,
        });
      }
      return out.sort((a, b) => a.time_sec - b.time_sec);
    } catch (_) {
      return [];
    }
  }

  /**
   * 监控标的的唯一事实源。
   * `tencent` 是腾讯 fqkline 的代码，东财失败时用它兜底；填 null 表示腾讯不覆盖该标的
   * （美股三个只有东财有，腾讯 fqkline 对它们的代码口径不同，不纳入本轮兜底）。
   * `fetch/a-quant.mjs` 直接读这份表（Node 侧 require engine.js），不要再另抄一份。
   * 顺序即页面默认顺序，改这里时确保 code 与 secid 的后半段一致。
   */
  const ALL_ITEMS = [
    // 美股 ETF（仅保留这三个）
    { code: 'SPY',    secid: '107.SPY',   name: 'SPY 标普500',     assetType: 'us_etf', tencent: null },
    { code: 'TQQQ',   secid: '105.TQQQ',  name: 'TQQQ 3x做多纳指', assetType: 'us_etf', tencent: null },
    { code: 'SQQQ',   secid: '105.SQQQ',  name: 'SQQQ 3x做空纳指', assetType: 'us_etf', tencent: null },
    // A股指数与ETF
    // 北证50：腾讯只回 1 根日线，等于没有备用源，故填 null；
    // TENCENT_MIN_BARS 闸门是第二重保险，防止将来腾讯口径变化又把单根蜡烛画出来。
    { code: '899050', secid: '0.899050',  name: '北证50',           assetType: 'index',  tencent: null },
    { code: '510300', secid: '1.510300',  name: '沪深300ETF',       assetType: 'cn_etf', tencent: 'sh510300' },
    { code: '159915', secid: '0.159915',  name: '创业板ETF',        assetType: 'cn_etf', tencent: 'sz159915' },
    { code: '513130', secid: '1.513130',  name: '恒生科技ETF',      assetType: 'cn_etf', tencent: 'sh513130' },
    { code: '159941', secid: '0.159941',  name: '纳指ETF',          assetType: 'cn_etf', tencent: 'sz159941' },
    { code: '159612', secid: '0.159612',  name: '标普500ETF',       assetType: 'cn_etf', tencent: 'sz159612' },
    { code: '512800', secid: '1.512800',  name: '银行ETF',          assetType: 'cn_etf', tencent: 'sh512800' },
    { code: '512010', secid: '1.512010',  name: '医药ETF',          assetType: 'cn_etf', tencent: 'sh512010' },
    { code: '515220', secid: '1.515220',  name: '煤炭ETF',          assetType: 'cn_etf', tencent: 'sh515220' },
    { code: '159934', secid: '0.159934',  name: '黄金ETF',          assetType: 'cn_etf', tencent: 'sz159934' },
    { code: '510880', secid: '1.510880',  name: '红利ETF',          assetType: 'cn_etf', tencent: 'sh510880' },
    // LOF（深市上市开放式基金，交易规则同 ETF，但申赎机制不同）
    { code: '161129', secid: '0.161129',  name: '原油LOF易方达',    assetType: 'cn_lof', tencent: 'sz161129' },
  ];

  const META_BY_CODE = new Map(ALL_ITEMS.map((item) => [item.code.toUpperCase(), item]));

  function toFinite(v) {
    if (v === null || v === undefined || v === '' || v === '-') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function parseDateUtcSec(dateStr) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(dateStr || '').trim());
    if (!m) return null;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000);
  }

  function cleanKlineStrings(rawLines) {
    if (!Array.isArray(rawLines) || rawLines.length === 0) return [];
    const byTime = new Map();

    for (const line of rawLines) {
      const parts = String(line || '').split(',');
      if (parts.length < 6) continue;
      const dateStr = parts[0].trim();
      const timeSec = parseDateUtcSec(dateStr);
      const close = toFinite(parts[2]);
      if (timeSec === null || close === null || close <= 0) continue;

      const openRaw = toFinite(parts[1]);
      const highRaw = toFinite(parts[3]);
      const lowRaw = toFinite(parts[4]);
      const volRaw = toFinite(parts[5]);

      const open = openRaw !== null && openRaw > 0 ? openRaw : close;
      const high = Math.max(highRaw ?? close, open, close);
      const low = Math.min(lowRaw ?? close, open, close);
      const volume = volRaw !== null && volRaw >= 0 ? volRaw : 0.0;

      byTime.set(timeSec, { time_sec: timeSec, date: dateStr, open, high, low, close, volume });
    }

    return Array.from(byTime.values()).sort((a, b) => a.time_sec - b.time_sec);
  }

  function computeMultiPeriodChanges(bars, curPrice) {
    if (!Array.isArray(bars) || bars.length === 0 || !(curPrice > 0)) {
      return { chg_3d: null, chg_5d: null, chg_20d: null };
    }
    const n = bars.length;
    const calc = (offset) => {
      if (n < offset + 1) return null;
      const refClose = bars[n - 1 - offset]?.close;
      return refClose > 0 ? round2(((curPrice - refClose) / refClose) * 100) : null;
    };
    return {
      chg_3d: calc(3),
      chg_5d: calc(5),
      chg_20d: calc(20),
    };
  }

  function buildValuation(meta, row, price) {
    if (!meta || !row) return null;
    // cn_etf 与 cn_lof 都有 IOPV（基金份额参考净值）与实时折溢价，口径一致：
    // LOF 是深市上市开放式基金，交易规则同 ETF，只是申赎机制不同，
    // 所以这里和 ETF 共用同一套估值字段。
    if (meta.assetType === 'cn_etf' || meta.assetType === 'cn_lof') {
      const iopvRaw = toFinite(row.f441);
      const iopv = iopvRaw !== null && iopvRaw > 0 ? iopvRaw : null;
      const premiumPct = iopv && price > 0 ? round2(((price - iopv) / iopv) * 100) : null;
      return { symbol: meta.code, is_etf: true, iopv, premium_pct: premiumPct, pe_ttm: null, pb: null };
    }
    if (meta.assetType === 'us_stock') {
      const peRaw = toFinite(row.f115);
      const pbRaw = toFinite(row.f23);
      return {
        symbol: meta.code,
        is_etf: false,
        iopv: null,
        premium_pct: null,
        pe_ttm: peRaw !== null && peRaw > 0 ? peRaw : null,
        pb: pbRaw !== null && pbRaw > 0 ? pbRaw : null,
      };
    }
    return null;
  }

  /**
   * 腾讯 fqkline 响应 → bar 数组。
   * 原始字段顺序是 date, open, close, high, low, volume —— **close 在第 3 位**，
   * 与东财一致，但与脚本内部统一的 [date, open, high, low, close, volume] 不同，别搞混。
   * `qfqday`（前复权）优先，退化时用 `day`。
   */
  function parseTencentKline(json, tencentCode) {
    const node = json?.data?.[tencentCode];
    const arr = node?.qfqday || node?.day;
    if (!Array.isArray(arr) || !arr.length) return [];

    const out = [];
    for (const a of arr) {
      if (!Array.isArray(a) || a.length < 6) continue;
      const ds = String(a[0]).replace(/-/g, '');
      if (!/^\d{8}$/.test(ds)) continue;
      const iso = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
      const timeSec = parseDateUtcSec(iso);
      const open = toFinite(a[1]);
      const close = toFinite(a[2]);
      const high = toFinite(a[3]);
      const low = toFinite(a[4]);
      const volume = toFinite(a[5]);
      if (timeSec === null || !(close > 0)) continue;

      out.push({
        time_sec: timeSec,
        date: iso,
        open: open !== null && open > 0 ? open : close,
        high: Math.max(high ?? close, open ?? close, close),
        low: Math.min(low ?? close, open ?? close, close),
        close,
        volume: volume !== null && volume >= 0 ? volume : 0,
      });
    }
    return out.sort((x, y) => x.time_sec - y.time_sec);
  }

  /**
   * 腾讯备用源拉取。只在东财 KLINE_RETRY 次都失败后调用。
   * 返回空数组表示「该源对此标的不可用」（未配置 / 请求失败 / 根数不足闸门），
   * 调用方据此继续走内联基线，绝不能用残缺序列覆盖主图。
   */
  async function fetchTencentBars(tencentCode) {
    if (!tencentCode) return [];
    const url = `${TENCENT_KLINE_URL}?param=${tencentCode},day,,,${KEEP_BARS},qfq`;

    for (let attempt = 0; attempt < TENCENT_RETRY; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bars = parseTencentKline(await res.json(), tencentCode);
        if (bars.length >= TENCENT_MIN_BARS) return bars;
        // 拿到了但不够根数：这个标的腾讯不覆盖，重试也没意义，直接放弃。
        console.warn(`[quant] 腾讯源对 ${tencentCode} 只回 ${bars.length} 根，不足 ${TENCENT_MIN_BARS} 根，视为不可用`);
        return [];
      } catch (e) {
        if (attempt < TENCENT_RETRY - 1) {
          await new Promise((r) => setTimeout(r, 600 + attempt * 600));
        }
      }
    }
    return [];
  }

  async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (idx < items.length) {
        const cur = idx++;
        results[cur] = await worker(items[cur], cur);
      }
    });
    await Promise.all(workers);
    return results;
  }

  const MarketClient = {
    _watchlistCache: null,       // { expiresAt, items, byCode }
    _watchlistInflight: null,
    _klineCache: new Map(),      // code -> { historyExpiresAt, quoteExpiresAt, bars, contexts }
    _klineInflight: new Map(),   // code -> Promise

    getSymbolMeta(symbol) {
      if (!symbol) return null;
      return META_BY_CODE.get(String(symbol).trim().toUpperCase()) || null;
    },

    async fetchWatchlistQuotes() {
      const now = Date.now();
      if (this._watchlistCache && now < this._watchlistCache.expiresAt) {
        return this._watchlistCache.items;
      }
      if (this._watchlistInflight) {
        return this._watchlistInflight;
      }

      const task = (async () => {
        const secids = ALL_ITEMS.map((it) => it.secid).join(',');
        const fields = 'f2,f3,f5,f12,f14,f15,f16,f17,f18,f23,f115,f441';
        const url = `${EM_ULIST_URL}?fltt=2&fields=${fields}&secids=${encodeURIComponent(secids)}`;

        const res = await fetch(url);
        if (!res.ok) throw new Error(`东方财富批量行情接口异常 (HTTP ${res.status})`);
        const json = await res.json();
        const diffs = json?.data?.diff || [];

        const rowByEmCode = new Map();
        for (const row of diffs) {
          if (row && row.f12 !== undefined) {
            rowByEmCode.set(String(row.f12).toUpperCase(), row);
          }
        }

        const byCode = new Map();
        const items = ALL_ITEMS.map((meta) => {
          const emCode = meta.secid.split('.')[1].toUpperCase();
          const row = rowByEmCode.get(emCode);

          const prevClose = toFinite(row?.f18) ?? 0.0;
          let price = toFinite(row?.f2);
          if (price === null || price <= 0) price = prevClose;

          let open = toFinite(row?.f17);
          if (open === null || open <= 0) open = price;

          const high = toFinite(row?.f15) ?? price;
          const low = toFinite(row?.f16) ?? price;
          const volume = toFinite(row?.f5) ?? 0.0;

          const f3Val = toFinite(row?.f3);
          // 相对昨收的实际涨跌幅（东财 f3 直接就是这个口径）
          const prevCloseChg = f3Val !== null
            ? round2(f3Val)
            : (prevClose > 0 && price > 0 ? round2(((price - prevClose) / prevClose) * 100) : 0.0);

          // 日内实体走势（基准今开）：只作为卡片 tooltip 的补充说明，
          // 不参与排序与主展示——主展示统一用相对昨收的实际涨跌。
          const openChg = open > 0 && price > 0
            ? round2(((price - open) / open) * 100)
            : prevCloseChg;

          const val = buildValuation(meta, row, price);
          const cachedKline = this._klineCache.get(meta.code);
          const multiChg = cachedKline?.bars?.length
            ? computeMultiPeriodChanges(cachedKline.bars, price)
            : { chg_3d: null, chg_5d: null, chg_20d: null };

          const item = {
            code: meta.code,
            name: meta.name || String(row?.f14 || meta.code),
            price,
            open,
            change_pct: prevCloseChg,
            open_change_pct: openChg,
            chg_3d: multiChg.chg_3d,
            chg_5d: multiChg.chg_5d,
            chg_20d: multiChg.chg_20d,
            high,
            low,
            volume,
            iopv: val?.iopv ?? null,
            premium_pct: val?.premium_pct ?? null,
            pe_ttm: val?.pe_ttm ?? null,
            pb: val?.pb ?? null,
          };
          byCode.set(meta.code, item);
          return item;
        });

        // 按相对昨收的实际涨跌幅排序
        items.sort((a, b) => b.change_pct - a.change_pct);
        this._watchlistCache = {
          expiresAt: Date.now() + QUOTE_CACHE_TTL_MS,
          items,
          byCode,
        };
        return items;
      })();

      this._watchlistInflight = task;
      try {
        return await task;
      } finally {
        if (this._watchlistInflight === task) this._watchlistInflight = null;
      }
    },

    _syncLiveQuoteToBars(bars, quote) {
      if (!bars?.length || !quote || !(quote.price > 0) || !(quote.open > 0)) return false;
      const last = bars[bars.length - 1];
      const sameOpen = last.open > 0 && Math.abs(last.open - quote.open) / quote.open < 1e-4;
      if (!sameOpen) return false;

      const changed = last.close !== quote.price || quote.high > last.high || quote.low < last.low;
      last.close = quote.price;
      last.high = Math.max(last.high, quote.price, quote.high || quote.price);
      last.low = Math.min(last.low, quote.price, quote.low || quote.price);
      if (quote.volume > last.volume) last.volume = quote.volume;
      return changed;
    },

    async getKlineEntry(symbol) {
      const meta = this.getSymbolMeta(symbol);
      if (!meta) throw new Error(`未定义的监控标的: ${symbol}`);

      const now = Date.now();
      const cached = this._klineCache.get(meta.code);
      if (cached && now < cached.historyExpiresAt) {
        if (now >= cached.quoteExpiresAt) {
          try {
            await this.fetchWatchlistQuotes();
            const liveQuote = this._watchlistCache?.byCode?.get(meta.code);
            if (liveQuote && this._syncLiveQuoteToBars(cached.bars, liveQuote)) {
              cached.contexts = calculateAllIndicators(cached.bars);
            }
            cached.quoteExpiresAt = Date.now() + QUOTE_CACHE_TTL_MS;
          } catch (_) {
            // 现价刷新失败时继续使用历史基线
          }
        }
        return cached;
      }

      if (this._klineInflight.has(meta.code)) {
        return this._klineInflight.get(meta.code);
      }

      const task = (async () => {
        const url = `${EM_KLINE_URL}?secid=${encodeURIComponent(meta.secid)}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=1000`;

        /* 这个接口会间歇性连接重置：实测同一标的连测两次一次 FAIL 一次 OK。
           失败率随时间是浮动的（某次实测 15 个标的 13 个能一次拿到，另一次 15/15 全成功），
           所以必须重试，不能一次失败就放弃。 */
        let bars = [];
        let lastErr = null;
        for (let attempt = 0; attempt < KLINE_RETRY && !bars.length; attempt++) {
          try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`东方财富 K 线接口异常 (${meta.code}, HTTP ${res.status})`);
            const json = await res.json();
            bars = cleanKlineStrings(json?.data?.klines);
          } catch (e) {
            lastErr = e;
          }
          if (!bars.length && attempt < KLINE_RETRY - 1) {
            await new Promise((r) => setTimeout(r, 700 + attempt * 600));
          }
        }

        // 第二层：腾讯 fqkline 备用源（仅配置了 meta.tencent 的 A 股指数/ETF/LOF）。
        // 它自带 CORS，浏览器可直连；根数不足 TENCENT_MIN_BARS 时 fetchTencentBars 会返回空。
        if (!bars.length && meta.tencent) {
          bars = await fetchTencentBars(meta.tencent);
          if (bars.length) {
            console.warn(`[quant] ${meta.code} 东财拉取失败，已切腾讯备用源（${bars.length} 根）`);
          }
        }

        // 第三层：退回 JSON 基线（fetch/a-quant.mjs 抓的那份），保证页面必定有图。
        if (!bars.length) {
          const fallback = readQuantBaseline(meta.code);
          if (fallback.length) {
            bars = fallback;
            console.warn(`[quant] ${meta.code} 在线 K 线拉取失败，已回退到内嵌基线（${bars.length} 根）`);
          }
        }
        if (!bars.length) {
          throw new Error(`未拉取到标的 ${meta.code} 的有效 K 线数据${lastErr ? '：' + lastErr.message : ''}`);
        }

        const liveQuote = this._watchlistCache?.byCode?.get(meta.code);
        if (liveQuote) this._syncLiveQuoteToBars(bars, liveQuote);

        const contexts = calculateAllIndicators(bars);
        const entry = {
          historyExpiresAt: Date.now() + HISTORY_CACHE_TTL_MS,
          quoteExpiresAt: Date.now() + QUOTE_CACHE_TTL_MS,
          bars,
          contexts,
        };
        this._klineCache.set(meta.code, entry);

        if (liveQuote) {
          const multiChg = computeMultiPeriodChanges(bars, liveQuote.price || bars[bars.length - 1].close);
          Object.assign(liveQuote, multiChg);
        }

        return entry;
      })();

      this._klineInflight.set(meta.code, task);
      try {
        return await task;
      } finally {
        if (this._klineInflight.get(meta.code) === task) {
          this._klineInflight.delete(meta.code);
        }
      }
    },

    async getKlinePayload(symbol, { days = 90 } = {}) {
      const meta = this.getSymbolMeta(symbol);
      if (!meta) throw new Error(`未定义的监控标的: ${symbol}`);

      const entry = await this.getKlineEntry(meta.code);
      let bars = entry.bars;
      let contexts = entry.contexts;

      const cap = days > 0 ? Math.max(1, Math.round(days)) : bars.length;
      if (bars.length > cap) {
        const sliceStart = bars.length - cap;
        bars = bars.slice(sliceStart);
        contexts = contexts.slice(sliceStart);
      }

      const candles = bars.map((b) => ({
        time: b.time_sec,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }));

      const indicators = {
        ema_fast: formatSeriesForTv(contexts, 'ema_fast'),
        ema_slow: formatSeriesForTv(contexts, 'ema_slow'),
        rsi: formatSeriesForTv(contexts, 'rsi'),
        macd_hist: formatSeriesForTv(contexts, 'macd_hist'),
        td9_markers: formatTd9Markers(contexts),
        td9_buy_count: formatTd9CountSeries(contexts, 'td9_buy_setup'),
        td9_sell_count: formatTd9CountSeries(contexts, 'td9_sell_setup'),
      };

      const indicatorContexts = {};
      for (const ctx of contexts) {
        indicatorContexts[ctx.timestamp] = ctx;
      }

      return {
        candles,
        indicators,
        indicator_contexts: indicatorContexts,
      };
    },

    async scanRecentSignals({ lookback = 3 } = {}) {
      const hits = {};
      await runWithConcurrency(ALL_ITEMS, MAX_SCAN_CONCURRENCY, async (meta) => {
        try {
          const entry = await this.getKlineEntry(meta.code);
          const alerts = extractRecentAlerts(entry.contexts, lookback);
          if (alerts.length > 0) hits[meta.code.toUpperCase()] = alerts;
        } catch (_) {
          // 单个标的网络抖动时跳过，不阻塞其余标的扫描
        }
      });
      return hits;
    },
  };

  // 标的表是唯一事实源，一并导出：fetch/a-quant.mjs 在 Node 里 require 本文件，
  // 直接用这份定义抓数，避免「engine.js 加了个标的、脚本里忘了镜像」导致该标的没有基线。
  // 挂成 MarketClient.ALL_ITEMS 而不是改 module.exports 的形状，浏览器侧不受影响。
  MarketClient.ALL_ITEMS = ALL_ITEMS;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MarketClient;
  }
  global.MarketClient = MarketClient;
})(typeof window !== 'undefined' ? window : globalThis);

