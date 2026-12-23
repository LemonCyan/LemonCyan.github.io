// Quant 数据客户端（MarketClient）：解析 /api/quant/:code 的 K 线与指标，格式化 Lightweight Charts 序列。
(function (global) {
  'use strict';

  // 指标（EMA/BIAS/MACD/TD9）由后端 tools/indicators.py 计算，经 /api/quant/:code 的 indicators 返回。
  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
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
  // 网格策略点位提醒：{params, trades:[{date:'YYYYMMDD', side:'B'|'S', price}]}
  // → 只保留 startTime（含）之后的点，并把日期换成 K 线用的 UTC 秒。
  function formatGridTrades(grid, startTime) {
    if (!grid || !Array.isArray(grid.trades)) return null;
    const trades = [];
    for (const t of grid.trades) {
      const ds = String(t.date || '');
      if (!/^\d{8}$/.test(ds)) continue;
      const time = parseDateUtcSec(`${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`);
      const price = toFinite(t.price);
      if (time === null || price === null || time < startTime) continue;
      trades.push({ time, price, side: t.side === 'B' ? 'B' : 'S' });
    }
    return { params: grid.params || null, trades };
  }
  function formatTd9Markers(contexts) {
    const markers = [];
    for (let i = 0; i < contexts.length; i++) {
      const ctx = contexts[i];
      const t = Number(ctx.timestamp);
      if (ctx.td9_buy_setup === 7 || ctx.td9_buy_setup === 9) {
        markers.push({
          time: t,
          position: 'belowBar',
          color: '#a855f7',
          shape: 'circle',
          size: 0,
          text: String(ctx.td9_buy_setup),
        });
      } else if (ctx.td9_sell_setup === 7 || ctx.td9_sell_setup === 9) {
        markers.push({
          time: t,
          position: 'aboveBar',
          color: '#f59e0b',
          shape: 'circle',
          size: 0,
          text: String(ctx.td9_sell_setup),
        });
      }
    }
    return markers;
  }
  // 10 日新高/新低：{date:'YYYYMMDD', side:'H'|'L'} → 主图标记，H 在 K 线上方、L 在下方。
  function formatHighLowMarkers(points, startTime) {
    const markers = [];
    for (const p of points || []) {
      const ds = String(p.date || '');
      if (!/^\d{8}$/.test(ds)) continue;
      const time = parseDateUtcSec(`${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`);
      if (time === null || time < startTime) continue;
      markers.push({
        time,
        position: p.side === 'H' ? 'aboveBar' : 'belowBar',
        color: p.side === 'H' ? '#fb7185' : '#34d399',
        shape: 'circle',
        size: 0,
        text: p.side === 'H' ? 'H' : 'L',
      });
    }
    return markers;
  }
  // 缠论买卖点：{points:[{date,side:'B'|'S',price,types:[1|2|3],confirm}]} → 主图标记。
  // 一类/二类/三类合并到同一个标记上（1B/2B/3B），买点绿字在 K 线下方、卖点红字在上方。
  function formatChanMarkers(chan, startTime) {
    const markers = [];
    if (!chan || !Array.isArray(chan.points)) return markers;
    for (const p of chan.points) {
      const ds = String(p.date || '');
      if (!/^\d{8}$/.test(ds)) continue;
      const time = parseDateUtcSec(`${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`);
      if (time === null || time < startTime) continue;
      const side = p.side === 'B' ? 'B' : 'S';
      const types = Array.isArray(p.types) && p.types.length ? p.types : [];
      const text = types.length
        ? types.map((t) => `${t}${side}`).join('/')
        : side;
      markers.push({
        time,
        position: side === 'B' ? 'belowBar' : 'aboveBar',
        color: side === 'B' ? '#22c55e' : '#ef4444',
        shape: 'circle',
        size: 0,
        text,
      });
    }
    return markers;
  }
  const PATTERN_SHORT = {
    doji: '十',
    dragonfly: '蜻十',
    gravestone: '墓十',
    hammer: '锤',
    hanging_man: '吊',
    inverted_hammer: '倒锤',
    shooting_star: '流星',
    long_lower_shadow: '长下',
    long_upper_shadow: '长上',
    bullish_engulfing: '阳吞',
    bearish_engulfing: '阴吞',
    bullish_harami: '阳孕',
    bearish_harami: '阴孕',
    piercing: '刺透',
    dark_cloud: '乌云',
    tweezers_bottom: '平底',
    tweezers_top: '平顶',
    morning_star: '启明',
    evening_star: '黄昏',
    three_white_soldiers: '三兵',
    three_black_crows: '三鸦',
  };
  // K 线形态：{points:[{date,side:'B'|'S'|'N',price,patterns:[key...],names[...]}]} → 主图标记。
  // 看涨绿字在 K 线下方、看跌红字在上方、中性灰字在上方；同日同向多个形态合并成一条。
  function formatPatternMarkers(pattern, startTime) {
    const markers = [];
    if (!pattern || !Array.isArray(pattern.points)) return markers;
    for (const p of pattern.points) {
      const ds = String(p.date || '');
      if (!/^\d{8}$/.test(ds)) continue;
      const time = parseDateUtcSec(`${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`);
      if (time === null || time < startTime) continue;
      const side = p.side === 'B' || p.side === 'N' ? p.side : 'S';
      const keys = Array.isArray(p.patterns) ? p.patterns : [];
      const text = keys.length ? keys.map((k) => PATTERN_SHORT[k] || k).join('/') : side;
      markers.push({
        time,
        position: side === 'B' ? 'belowBar' : 'aboveBar',
        color: side === 'B' ? '#22c55e' : side === 'S' ? '#ef4444' : '#94a3b8',
        shape: 'circle',
        size: 0,
        text,
      });
    }
    return markers;
  }
  // 缠论线段：{segments:[{start,end,start_price,end_price,direction,confirmed}]}
  // 后端已按 days 裁过起点；这里只把日期换成 K 线用的 UTC 秒。
  function formatChanSegments(chan, startTime) {
    const out = [];
    if (!chan || !Array.isArray(chan.segments)) return out;
    for (const s of chan.segments) {
      const ds = String(s.start || '');
      const de = String(s.end || '');
      if (!/^\d{8}$/.test(ds) || !/^\d{8}$/.test(de)) continue;
      const start = parseDateUtcSec(`${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`);
      const end = parseDateUtcSec(`${de.slice(0, 4)}-${de.slice(4, 6)}-${de.slice(6, 8)}`);
      const startPrice = toFinite(s.start_price);
      const endPrice = toFinite(s.end_price);
      if (start === null || end === null || startPrice === null || endPrice === null) continue;
      if (start < startTime || end < startTime) continue;
      out.push({
        start,
        end,
        start_price: startPrice,
        end_price: endPrice,
        direction: s.direction === 'down' ? 'down' : 'up',
        confirmed: s.confirmed !== false,
      });
    }
    return out;
  }
  const KEEP_BARS = 900;
  // 标的表来自唯一事实源 3.app/assets/symbols.json 的 items（这里是它生成的静态字面量，
  // tests/test_symbols.py 校验两边一致；加标的改 JSON 后同步这里）。
  const ALL_ITEMS = [
    {"code": "TQQQ", "secid": "105.TQQQ", "name": "TQQQ 3x做多纳指", "assetType": "us_etf", "tencent": null, "source": "yahoo", "source_symbol": "TQQQ", "always_fetch": true},
    {"code": "SQQQ", "secid": "105.SQQQ", "name": "SQQQ 3x做空纳指", "assetType": "us_etf", "tencent": null, "source": "yahoo", "source_symbol": "SQQQ", "always_fetch": true},
    {"code": "CLF", "secid": "CL=F", "name": "WTI 原油期货", "assetType": "us_future", "tencent": null, "source": "yahoo", "source_symbol": "CL=F", "always_fetch": true},
    {"code": "GCF", "secid": "GC=F", "name": "COMEX 黄金期货", "assetType": "us_future", "tencent": null, "source": "yahoo", "source_symbol": "GC=F", "always_fetch": true},
    {"code": "899050", "secid": "0.899050", "name": "北证50", "assetType": "index", "tencent": null, "source": "sina", "source_symbol": "bj899050", "always_fetch": false},
    {"code": "510300", "secid": "1.510300", "name": "沪深300ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh510300", "always_fetch": false},
    {"code": "588000", "secid": "1.588000", "name": "科创50ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh588000", "always_fetch": false},
    {"code": "159915", "secid": "0.159915", "name": "创业板ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sz159915", "always_fetch": false},
    {"code": "513130", "secid": "1.513130", "name": "恒生科技ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh513130", "always_fetch": false},
    {"code": "159941", "secid": "0.159941", "name": "纳指ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sz159941", "always_fetch": false},
    {"code": "512800", "secid": "1.512800", "name": "银行ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh512800", "always_fetch": false},
    {"code": "512010", "secid": "1.512010", "name": "医药ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh512010", "always_fetch": false},
    {"code": "515220", "secid": "1.515220", "name": "煤炭ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh515220", "always_fetch": false},
    {"code": "510880", "secid": "1.510880", "name": "红利ETF", "assetType": "cn_etf", "tencent": null, "source": "sina", "source_symbol": "sh510880", "always_fetch": false},
  ];
  const META_BY_CODE = new Map(ALL_ITEMS.map((item) => [item.code.toUpperCase(), item]));
  function toFinite(v) {
    if (v === null || v === undefined || v === '' || v === '-') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function parseDateUtcSec(dateStr) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(dateStr || '').trim());
    if (!m) return null;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000);
  }
  function apiBase() {
    return typeof window !== 'undefined' && window.APP_API_BASE ? String(window.APP_API_BASE).replace(/\/$/, '') : '';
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
      const live = await fetchBackendJson(`${apiBase()}/api/quant/quotes`);
      return Array.isArray(live && live.items) ? live.items : [];
    },
    async getKlineEntry(symbol, days = KEEP_BARS) {
      const meta = this.getSymbolMeta(symbol);
      if (!meta) throw new Error(`未定义的监控标的: ${symbol}`);
      const json = await fetchBackendJson(`${apiBase()}/api/quant/${encodeURIComponent(meta.code)}?days=${days}`);
      const bars = parseBackendBars(json && json.bars);
      if (!bars.length) throw new Error(`后端没有标的 ${meta.code} 的 K 线数据`);
      const contexts = Array.isArray(json && json.indicators) ? json.indicators : [];
      if (!contexts.length) throw new Error(`后端没有标的 ${meta.code} 的指标数据`);
      return {
        bars,
        contexts,
        grid: (json && json.grid) || null,
        chan: (json && json.chan) || null,
        pattern: (json && json.pattern) || null,
        high_low: Array.isArray(json && json.high_low) ? json.high_low : [],
      };
    },
    async getKlinePayload(symbol, { days = 90 } = {}) {
      const meta = this.getSymbolMeta(symbol);
      if (!meta) throw new Error(`未定义的监控标的: ${symbol}`);
      const cap = days > 0 ? Math.max(1, Math.round(days)) : KEEP_BARS;
      // 只向后端要当前要显示的根数（最多 900），90D/300D 不下载整份 900 根。
      const entry = await this.getKlineEntry(meta.code, Math.min(cap, KEEP_BARS));
      let bars = entry.bars;
      let contexts = entry.contexts;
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
        ema_slow: formatSeriesForTv(contexts, 'ema_slow'),
        macd_hist: formatSeriesForTv(contexts, 'macd_hist'),
        td9_markers: formatTd9Markers(contexts),
        high_low_markers: formatHighLowMarkers(entry.high_low, bars.length ? bars[0].time_sec : 0),
        chan_markers: formatChanMarkers(entry.chan, bars.length ? bars[0].time_sec : 0),
        pattern_markers: formatPatternMarkers(entry.pattern, bars.length ? bars[0].time_sec : 0),
        bias60: formatSeriesForTv(contexts, 'bias60'),
      };
      const indicatorContexts = {};
      for (const ctx of contexts) {
        indicatorContexts[ctx.timestamp] = ctx;
      }
      return {
        candles,
        indicators,
        indicator_contexts: indicatorContexts,
        grid: formatGridTrades(entry.grid, bars.length ? bars[0].time_sec : 0),
        chan_segments: formatChanSegments(entry.chan, bars.length ? bars[0].time_sec : 0),
      };
    },
    async scanRecentSignals({ lookback = 3 } = {}) {
      return await fetchBackendJson(`${apiBase()}/api/quant/signals?lookback=${encodeURIComponent(lookback)}`);
    },
  };
  MarketClient.ALL_ITEMS = ALL_ITEMS;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MarketClient;
  }
  global.MarketClient = MarketClient;
})(typeof window !== 'undefined' ? window : globalThis);
