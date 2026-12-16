(function (global) {
  'use strict';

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
    const emaFast = ewmSpan(close, EMA_FAST_PERIOD);
    const emaSlow = ewmSpan(close, EMA_SLOW_PERIOD);
    const vol5 = rollingMean(volume, VOL5_PERIOD, 1);
    const vol60 = rollingMean(volume, VOL60_PERIOD, 1);
    const macdEmaFast = ewmSpan(close, MACD_FAST);
    const macdEmaSlow = ewmSpan(close, MACD_SLOW);
    const dif = new Float64Array(n);
    for (let i = 0; i < n; i++) dif[i] = macdEmaFast[i] - macdEmaSlow[i];
    const dea = ewmSpan(dif, MACD_SIGNAL);
    const macdHist = new Float64Array(n);
    for (let i = 0; i < n; i++) macdHist[i] = dif[i] - dea[i];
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
    const td9BuySetup = new Int8Array(n);
    const td9SellSetup = new Int8Array(n);
    const td9PerfectBuy = new Uint8Array(n);
    const td9PerfectSell = new Uint8Array(n);
    let buyCount = 0;
    let sellCount = 0;
    for (let i = 0; i < n; i++) {
      if (i < TD9_LOOKBACK) continue;
      if (close[i] < close[i - TD9_LOOKBACK]) {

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
    const ema144 = ewmSpan(close, EMA_TREND_144);
    const spreadEma144 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      spreadEma144[i] = (close[i] - ema144[i]) / (ema144[i] + 1e-8);
    }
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

  const MAX_SCAN_CONCURRENCY = 6;
  const KEEP_BARS = 320;
  const ALL_ITEMS = [
    { code: 'TQQQ',   secid: '105.TQQQ',  name: 'TQQQ 3x做多纳指', assetType: 'us_etf', tencent: null },
    { code: '899050', secid: '0.899050',  name: '北证50',           assetType: 'index',  tencent: null },
    { code: '510300', secid: '1.510300',  name: '沪深300ETF',       assetType: 'cn_etf', tencent: 'sh510300' },
    { code: '588000', secid: '1.588000',  name: '科创50ETF',        assetType: 'cn_etf', tencent: 'sh588000' },
    { code: '159915', secid: '0.159915',  name: '创业板ETF',        assetType: 'cn_etf', tencent: 'sz159915' },
    { code: '513130', secid: '1.513130',  name: '恒生科技ETF',      assetType: 'cn_etf', tencent: 'sh513130' },
    { code: '159941', secid: '0.159941',  name: '纳指ETF',          assetType: 'cn_etf', tencent: 'sz159941' },
    { code: '512800', secid: '1.512800',  name: '银行ETF',          assetType: 'cn_etf', tencent: 'sh512800' },
    { code: '512010', secid: '1.512010',  name: '医药ETF',          assetType: 'cn_etf', tencent: 'sh512010' },
    { code: '515220', secid: '1.515220',  name: '煤炭ETF',          assetType: 'cn_etf', tencent: 'sh515220' },
    { code: '159934', secid: '0.159934',  name: '黄金ETF',          assetType: 'cn_etf', tencent: 'sz159934' },
    { code: '510880', secid: '1.510880',  name: '红利ETF',          assetType: 'cn_etf', tencent: 'sh510880' },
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
  function apiBase() {
    return (typeof window !== 'undefined' && window.APP_API_BASE)
      ? String(window.APP_API_BASE).replace(/\/$/, '')
      : '';
  }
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

    const sep = url.indexOf('?') >= 0 ? '&' : '?';
    const res = await fetch(`${url}${sep}_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`后端接口异常 HTTP ${res.status}: ${url}`);
    return res.json();
  }
  const MarketClient = {
    getSymbolMeta(symbol) {
      if (!symbol) return null;
      return META_BY_CODE.get(String(symbol).trim().toUpperCase()) || null;
    },
    async fetchWatchlistQuotes() {
      try {
        const live = await fetchBackendJson(`${apiBase()}/api/quant/quotes`);
        if (live && Array.isArray(live.items) && live.items.length > 0) return live.items;
      } catch (e) {
        console.warn('实时行情接口不可用，回退到日线快照:', e);
      }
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
        }
      });
      return hits;
    },
  };
  MarketClient.ALL_ITEMS = ALL_ITEMS;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MarketClient;
  }
  global.MarketClient = MarketClient;
})(typeof window !== 'undefined' ? window : globalThis);
