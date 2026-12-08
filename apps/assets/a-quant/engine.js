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

    // 5. Alpha 因子 (Bias-144)
    // 5.1 EMA144 长趋势偏离度 (Bias-144)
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
  // PART 2: 后端 API 数据接入（前端只做显示，取数/缓存全部在 4.server）
  // ═══════════════════════════════════════════════════════════════════════════

  const MAX_SCAN_CONCURRENCY = 6;   // 批量信号扫描的并发控制
  const KEEP_BARS = 320;            // 与后端 a-quant.json 的 KEEP_BARS 保持一致

  /**
   * 监控标的的唯一事实源。
   * 顺序即页面默认顺序；secid 仅作为历史字段保留（前端已不直连行情源）。
   */
  const ALL_ITEMS = [
    // 美股 ETF（仅保留 TQQQ；SPY / SQQQ 已于 2026-12 按用户要求移除）
    { code: 'TQQQ',   secid: '105.TQQQ',  name: 'TQQQ 3x做多纳指', assetType: 'us_etf', tencent: null },
    // A股指数与ETF
    // 北证50：腾讯只回 1 根日线，等于没有备用源，故 tencent 填 null（前端已不直连）。
    { code: '899050', secid: '0.899050',  name: '北证50',           assetType: 'index',  tencent: null },
    { code: '510300', secid: '1.510300',  name: '沪深300ETF',       assetType: 'cn_etf', tencent: 'sh510300' },
    { code: '159915', secid: '0.159915',  name: '创业板ETF',        assetType: 'cn_etf', tencent: 'sz159915' },
    { code: '513130', secid: '1.513130',  name: '恒生科技ETF',      assetType: 'cn_etf', tencent: 'sh513130' },
    { code: '159941', secid: '0.159941',  name: '纳指ETF',          assetType: 'cn_etf', tencent: 'sz159941' },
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

  /** 后端 API 基址（由 a-quant.html 在加载 engine.js 之前写入 window.APP_API_BASE）。 */
  function apiBase() {
    return (typeof window !== 'undefined' && window.APP_API_BASE)
      ? String(window.APP_API_BASE).replace(/\/$/, '')
      : '';
  }

  /** 后端 compact bar [YYYYMMDD, open, high, low, close, volume] → 内部 bar 对象（升序）。 */
  function parseBackendBars(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const out = [];
    for (const b of rawBars) {
      if (!Array.isArray(b) || b.length < 6) continue;
      const ds = String(b[0]);
      if (!/^\d{8}$/.test(ds)) continue;
      const iso = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
      const timeSec = parseDateUtcSec(iso);
      const open = toFinite(b[1]);
      const close = toFinite(b[4]);
      const high = toFinite(b[2]);
      const low = toFinite(b[3]);
      const volume = toFinite(b[5]);
      if (timeSec === null || close === null || close <= 0) continue;
      out.push({
        time_sec: timeSec,
        date: iso,
        open: open !== null && open > 0 ? open : close,
        high: Math.max(high !== null ? high : close, open !== null ? open : close, close),
        low: Math.min(low !== null ? low : close, open !== null ? open : close, close),
        close,
        volume: volume !== null && volume >= 0 ? volume : 0,
      });
    }
    return out.sort((x, y) => x.time_sec - y.time_sec);
  }

  async function fetchBackendJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`后端接口异常 HTTP ${res.status}: ${url}`);
    return res.json();
  }

  const MarketClient = {
    getSymbolMeta(symbol) {
      if (!symbol) return null;
      return META_BY_CODE.get(String(symbol).trim().toUpperCase()) || null;
    },

    /**
     * 左侧行情列表：每次页面打开/刷新时取一次后端全量数据，不做缓存、不轮询。
     * 价格 / 涨跌 / 多周期涨幅都由后端 K 线在显示层计算。
     */
    async fetchWatchlistQuotes() {
      const json = await fetchBackendJson(`${apiBase()}/api/quant`);
      const map = (json && json.data) || {};
      const items = ALL_ITEMS.map((meta) => {
        const bars = parseBackendBars(map[meta.code] || []);
        const last = bars.length ? bars[bars.length - 1] : null;
        const prev = bars.length > 1 ? bars[bars.length - 2] : null;
        const price = last ? last.close : 0;
        const prevClose = prev ? prev.close : 0;
        const change = prevClose > 0 ? round2(((price - prevClose) / prevClose) * 100) : 0;
        const open = last ? last.open : price;
        const openChg = open > 0 && price > 0 ? round2(((price - open) / open) * 100) : change;
        const multi = computeMultiPeriodChanges(bars, price);
        return {
          code: meta.code,
          name: meta.name || meta.code,
          price,
          open,
          change_pct: change,
          open_change_pct: openChg,
          chg_3d: multi.chg_3d,
          chg_5d: multi.chg_5d,
          chg_20d: multi.chg_20d,
          high: last ? last.high : 0,
          low: last ? last.low : 0,
          volume: last ? last.volume : 0,
          trade_date: last ? last.date.replace(/-/g, '') : '',
          quote_time: null,
          iopv: null,
          premium_pct: null,
          pe_ttm: null,
          pb: null,
        };
      });
      items.sort((a, b) => b.change_pct - a.change_pct);
      return items;
    },

    /**
     * 单个标的 K 线：每次现取后端 /api/quant/:code?days=320。
     * 前端不缓存、不直连任何行情源；指标计算属于显示框架的一部分。
     */
    async getKlineEntry(symbol) {
      const meta = this.getSymbolMeta(symbol);
      if (!meta) throw new Error(`未定义的监控标的: ${symbol}`);
      const json = await fetchBackendJson(`${apiBase()}/api/quant/${encodeURIComponent(meta.code)}?days=${KEEP_BARS}`);
      const bars = parseBackendBars(json && json.bars);
      if (!bars.length) throw new Error(`后端没有标的 ${meta.code} 的 K 线数据`);
      return { bars, contexts: calculateAllIndicators(bars) };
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

