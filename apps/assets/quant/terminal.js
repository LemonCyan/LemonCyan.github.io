/**
 * LemonCyan Quant Terminal - 终端交互与渲染控制核心 (terminal.js)
 * 收拢工具函数、Alpha 因子配置与文档、TradingView 图表引擎、行情雷达控制及应用生命周期。
 */

(function () {
  'use strict';

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 1: 内部格式化与判定工具函数
  // ═══════════════════════════════════════════════════════════════════════════

  function formatPrice(val) {
    if (val === null || val === undefined || val === '') return '--';
    const n = Number(val);
    if (isNaN(n)) return '--';
    if (Math.abs(n) >= 1000) {
      return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    return n.toFixed(Math.abs(n) >= 100 ? 2 : (Math.abs(n) >= 1 ? 3 : 4));
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function fmtV(v, p = 2) {
    return (v !== null && v !== undefined && !isNaN(v)) ? Number(v).toFixed(p) : '--';
  }

  function fmtPct(v, p = 2) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    const n = Number(v) * 100;
    return `${n >= 0 ? '+' : ''}${n.toFixed(p)}%`;
  }

  function fmtPctDirect(v, p = 2) {
    if (v === null || v === undefined || isNaN(v)) return '--';
    const n = Number(v);
    return `${n > 0 ? '+' : ''}${n.toFixed(p)}%`;
  }

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function fmtNum(v, p = 4) {
    return (v !== null && v !== undefined && !isNaN(v)) ? Number(v).toFixed(p) : '--';
  }

  function formatAxisDate(time) {
    if (time === null || time === undefined || time === '') return '--';
    let year, month, day;
    if (typeof time === 'number') {
      const d = new Date(time * 1000);
      year = d.getUTCFullYear();
      month = d.getUTCMonth() + 1;
      day = d.getUTCDate();
    } else if (time instanceof Date) {
      year = time.getFullYear();
      month = time.getMonth() + 1;
      day = time.getDate();
    } else if (typeof time === 'object' && time.year && time.month && time.day) {
      year = time.year;
      month = time.month;
      day = time.day;
    } else if (typeof time === 'string') {
      const match = time.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (match) {
        year = parseInt(match[1], 10);
        month = parseInt(match[2], 10);
        day = parseInt(match[3], 10);
      } else {
        const d = new Date(time);
        if (!isNaN(d.getTime())) {
          year = d.getFullYear();
          month = d.getMonth() + 1;
          day = d.getDate();
        } else {
          return time;
        }
      }
    } else {
      return String(time);
    }
    const yy = String(year).slice(-2);
    return `${yy}/${month}/${day}`;
  }

  function premiumClass(prem) {
    if (prem >= 5.0) return 'c-rose';
    if (prem >= 2.5) return 'c-amber';
    return prem < 0 ? 'c-emerald' : 'c-muted';
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 2: Alpha 因子副图配置
  // ═══════════════════════════════════════════════════════════════════════════

  const ALPHA_SUB_FACTORS = {
    spread_ema_144: {
      name: 'Bias-144',
      color: '#4ade80',
      zeroCenter: true,
      fmt: (v) => fmtPct(v, 2),
    },
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 3: TradingView Lightweight Charts 图表控制器
  // ═══════════════════════════════════════════════════════════════════════════

  const ChartController = {
    mainChart: null,
    subChart1: null,
    candleSeries: null,
    sub1BaseSeries: null,
    mainLineSeries: {},
    sub1SeriesMap: {},
    sub1FactorSeries: {},
    candleCloseMap: new Map(),
    indicatorContextsMap: new Map(),
    rawData: null,
    lastHoverTime: null,
    isCrosshairSyncing: false,
    /** 时间轴同步的自赋值抑制表：{ main: {from,to}|null, sub: {from,to}|null } */
    _suppress: { main: null, sub: null },

    init() {
      const mainContainer = document.getElementById('tv_chart');
      const subContainer = document.getElementById('tv_sub1');
      if (!mainContainer || !subContainer) return;

      const commonOptions = {
        layout: {
          background: { color: '#0b0e14' },
          textColor: '#8492a6',
          fontFamily: 'Inter, sans-serif',
          fontSize: 11,
        },
        localization: {
          locale: 'zh-CN',
          dateFormat: 'yyyy-MM-dd',
          timeFormatter: (time) => formatAxisDate(time),
        },
        grid: {
          vertLines: { color: '#161d2a' },
          horzLines: { color: '#161d2a' },
        },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal,
          vertLine: { color: '#38bdf8', width: 1, style: 3, labelBackgroundColor: '#181f2c' },
          horzLine: { color: '#38bdf8', width: 1, style: 3, labelBackgroundColor: '#181f2c' },
        },
        leftPriceScale: { visible: false },
        rightPriceScale: {
          visible: true,
          borderColor: '#232b3b',
          minimumWidth: 78,
        },
        timeScale: {
          borderColor: '#232b3b',
          timeVisible: false,
          secondsVisible: false,
          // rightOffset 必须是 0：两张图各自保留 N 根空白时，主图 fitContent 得到
          // [-6, 199]、副图同样的区间却因为初始化时机不同而错位，表现就是「上下不对称」。
          // 归零后两图区间语义一致，同步逻辑才可靠。
          rightOffset: 0,
          barSpacing: 6,
          minBarSpacing: 0.5,
          tickMarkFormatter: (time) => formatAxisDate(time),
        },
      };

      this.mainChart = LightweightCharts.createChart(mainContainer, {
        ...commonOptions,
        rightPriceScale: {
          ...commonOptions.rightPriceScale,
          scaleMargins: { top: 0.02, bottom: 0.01 },
          autoScale: true,
        },
      });

      this.candleSeries = this.mainChart.addCandlestickSeries({
        upColor: '#089981',
        downColor: '#f23645',
        borderUpColor: '#089981',
        borderDownColor: '#f23645',
        wickUpColor: '#089981',
        wickDownColor: '#f23645',
      });

      this.subChart1 = LightweightCharts.createChart(subContainer, {
        ...commonOptions,
        rightPriceScale: {
          ...commonOptions.rightPriceScale,
          scaleMargins: { top: 0.1, bottom: 0.1 },
        },
      });

      this.sub1BaseSeries = this.subChart1.addLineSeries({
        color: 'rgba(0, 0, 0, 0)',
        lineWidth: 1,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null,
      });

      this.setupTimeSync();
      this.setupCrosshair();
      this.setupResizeObserver();
    },

    /**
     * 双图时间轴双向同步。
     *
     * 防回环用「自赋值抑制」而不是简单布尔锁：
     *   布尔锁在 rAF 里释放，但 LWC 的区间回调可能在 rAF 之后才触发，
     *   那时锁已释放、又收到自己刚写进去的区间 → 再往回调 → 抖动。
     * 这里改成：写入前记下目标图应有的区间，回调里发现收到的区间与它一致就忽略。
     *
     * ⚠ 这里**不做任何区间夹取**：两张图数据根数完全相同，原样同步即可。
     * 夹取会让 to 被钉死在 max 上，导致「主图平移、副图缩放」。
     */
    applyRange(target, range, key) {
      if (!target || !range) return;
      this._suppress[key] = { from: range.from, to: range.to };
      target.timeScale().setVisibleLogicalRange({ from: range.from, to: range.to });
      requestAnimationFrame(() => { this._suppress[key] = null; });
    },

    /**
     * 收到的区间是否就是「我们刚写进去的」。
     *
     * 容差不能用 1e-6：LWC 的 from/to 由「宽度 / barSpacing」推导，
     * 两图时间轴宽度差 1 像素就会差到 1e-3 量级，1e-6 等于精确相等，抑制形同虚设。
     * 也不能用跨度百分比（如 1%）：那会宽到能吞掉用户真实的「拖动 1 根」。
     * 取「跨度的 0.2%，上限 0.35 根」——下限吸收像素级误差，上限严格小于 1 根。
     */
    _isSelfEcho(sup, range) {
      if (!sup) return false;
      const span = Math.max(Math.abs(range.to - range.from), 1);
      const tol = Math.min(Math.max(span * 0.002, 1e-3), 0.35);
      return Math.abs(sup.from - range.from) <= tol && Math.abs(sup.to - range.to) <= tol;
    },

    setupTimeSync() {
      // 主图 → 副图
      this.mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range) return;
        if (this._isSelfEcho(this._suppress.main, range)) return;
        this.applyRange(this.subChart1, range, 'sub');
      });

      // 副图 → 主图
      this.subChart1.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range) return;
        if (this._isSelfEcho(this._suppress.sub, range)) return;
        this.applyRange(this.mainChart, range, 'main');
      });
    },

    setupCrosshair() {
      const syncCross = (src, tgt, isSrcMain) => {
        src.subscribeCrosshairMove((param) => {
          if (this.isCrosshairSyncing) return;
          this.isCrosshairSyncing = true;
          try {
            const time = param && param.time ? param.time : null;
            if (!time) {
              tgt.clearCrosshairPosition();
            } else {
              const targetSeries = isSrcMain ? this.sub1BaseSeries : this.candleSeries;
              if (targetSeries) {
                let price = 0;
                if (!isSrcMain && this.candleCloseMap.has(time)) {
                  price = this.candleCloseMap.get(time) ?? 0;
                }
                tgt.setCrosshairPosition(price, time, targetSeries);
              }
            }

            if (time && this.candleCloseMap.has(time)) {
              this.updateSubChartLegend(time);
            } else if (!time) {
              const candles = this.rawData?.candles;
              if (candles?.length) {
                this.updateSubChartLegend(candles[candles.length - 1].time);
              }
            }
          } catch (e) {
            console.warn('Crosshair sync error:', e);
          } finally {
            this.isCrosshairSyncing = false;
          }
        });
      };

      syncCross(this.mainChart, this.subChart1, true);
      syncCross(this.subChart1, this.mainChart, false);

      [document.getElementById('tv_chart'), document.getElementById('tv_sub1')].forEach((w) => {
        if (!w) return;
        w.addEventListener('mouseleave', () => {
          if (this.mainChart) this.mainChart.clearCrosshairPosition();
          if (this.subChart1) this.subChart1.clearCrosshairPosition();
          const candles = this.rawData?.candles;
          if (candles?.length) {
            this.updateSubChartLegend(candles[candles.length - 1].time);
          }
        });
      });
    },

    render(data) {
      if (!data || !this.mainChart) return;
      this.rawData = data;

      const candles = data.candles || [];
      this.candleCloseMap.clear();
      candles.forEach((c) => {
        this.candleCloseMap.set(c.time, c.close);
      });

      this.indicatorContextsMap.clear();
      if (data.indicator_contexts) {
        Object.entries(data.indicator_contexts).forEach(([k, ctx]) => {
          this.indicatorContextsMap.set(Number(k), ctx);
        });
      }

      this.candleSeries.setData(candles);
      const baseTimeline = candles.map((c) => ({ time: c.time, value: 0 }));
      if (this.sub1BaseSeries) this.sub1BaseSeries.setData(baseTimeline);

      this.renderMainLines(data.indicators);
      this.renderSubIndicators(data.indicators);

      this.mainChart.timeScale().fitContent();
      // fitContent 的区间要等一帧才稳定。同步读 getVisibleLogicalRange() 拿到的可能是
      // 尚未收敛的脏值，直接喂给副图会让两图错位（表现就是「上下不对称」）。
      // ⚠ 必须走 applyRange（带 _suppress 登记），不能裸调 setVisibleLogicalRange：
      // 否则这次写入会触发副图回调、又反向写回主图，防回环在最关键的路径上失效。
      requestAnimationFrame(() => {
        if (!this.mainChart || !this.subChart1) return;
        const range = this.mainChart.timeScale().getVisibleLogicalRange();
        this.applyRange(this.subChart1, range, 'sub');
      });

      this.refreshMarkers();
    },

    renderMainLines(indicators) {
      if (!indicators || !this.mainChart) return;
      Object.values(this.mainLineSeries).forEach((s) => {
        try { this.mainChart.removeSeries(s); } catch (_) {}
      });
      this.mainLineSeries = {};

      const addLine = (key, data, color, options = {}) => {
        if (!data || !data.length) return;
        const s = this.mainChart.addLineSeries({
          color,
          lineWidth: 2,
          visible: true,
          lastValueVisible: false,
          priceLineVisible: false,
          autoscaleInfoProvider: () => null,
          ...options,
        });
        s.setData(data);
        this.mainLineSeries[key] = s;
      };

      const layer = App.state.layerVisible;
      if (layer.EMA !== false) {
        addLine('ema_fast', indicators.ema_fast, '#ffb74d');
        addLine('ema_slow', indicators.ema_slow, '#e040fb');
      }
    },

    renderSubIndicators(indicators) {
      if (!this.subChart1) return;

      Object.values(this.sub1SeriesMap).forEach((s) => {
        try { this.subChart1.removeSeries(s); } catch (_) {}
      });
      this.sub1SeriesMap = {};

      Object.values(this.sub1FactorSeries).forEach((s) => {
        try { this.subChart1.removeSeries(s); } catch (_) {}
      });
      this.sub1FactorSeries = {};

      const layer = App.state.layerVisible;
      const isMacdVisible = layer.MACD !== false;
      const isRsiVisible = layer.RSI !== false;

      this.subChart1.priceScale('right').applyOptions({
        scaleMargins: { top: 0.10, bottom: 0.10 },
        visible: true,
        borderVisible: true,
        borderColor: '#232b3b',
      });

      if (indicators && indicators.rsi && indicators.rsi.length) {
        const rsi = this.subChart1.addLineSeries({
          priceScaleId: 'right',
          color: '#e040fb',
          lineWidth: 1.5,
          visible: isRsiVisible,
          lastValueVisible: isRsiVisible,
          priceLineVisible: false,
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
          autoscaleInfoProvider: () => ({
            priceRange: { minValue: 0, maxValue: 100 },
          }),
        });
        rsi.setData(indicators.rsi);
        this.sub1SeriesMap.rsi = rsi;
      }

      if (indicators && indicators.macd_hist && indicators.macd_hist.length) {
        const hist = this.subChart1.addHistogramSeries({
          priceScaleId: 'macd_hist_scale',
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
          lastValueVisible: false,
          priceLineVisible: false,
          visible: isMacdVisible,
          autoscaleInfoProvider: this._makeZeroCenteredAutoscale(1.15),
        });
        hist.priceScale().applyOptions({
          scaleMargins: { top: 0.10, bottom: 0.10 },
          visible: false,
        });
        hist.setData(indicators.macd_hist.map((i) => ({
          time: i.time,
          value: i.value,
          color: i.value >= 0 ? 'rgba(41, 182, 246, 0.35)' : 'rgba(255, 167, 38, 0.35)',
        })));
        this.sub1SeriesMap.macd_hist = hist;
      }

      // ── TD9 计数进程曲线 (买 1~9 / 卖 1~9) ──
      // 计数是 0~9 的整数阶梯，与 RSI(0~100) 量纲不同，必须独立价格轴，
      // 否则会被 RSI 的 0~100 自动缩放压成贴地的一条直线。
      if (layer.td9_count !== false && indicators
        && indicators.td9_buy_count && indicators.td9_buy_count.length) {
        const stepType = LightweightCharts.LineType?.WithSteps ?? 1;
        const addCountLine = (key, data, color) => {
          if (!data || !data.length) return;
          const s = this.subChart1.addLineSeries({
            priceScaleId: 'td9_count_scale',
            color,
            lineWidth: 1,
            lineType: stepType,
            visible: true,
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
            priceFormat: { type: 'price', precision: 0, minMove: 1 },
            autoscaleInfoProvider: () => ({
              priceRange: { minValue: 0, maxValue: 9.5 },
            }),
          });
          s.setData(data);
          this.sub1SeriesMap[key] = s;
        };
        this.subChart1.priceScale('td9_count_scale').applyOptions({
          visible: false,
          autoScale: true,
          scaleMargins: { top: 0.05, bottom: 0.05 },
        });
        addCountLine('td9_buy_count', indicators.td9_buy_count, 'rgba(168, 85, 247, 0.85)');
        addCountLine('td9_sell_count', indicators.td9_sell_count, 'rgba(245, 158, 11, 0.85)');
      }

      Object.entries(App.state.activeFactors).forEach(([factorKey, isActive]) => {
        if (isActive) this._createFactorSeries(factorKey);
      });

      this.syncFactorUIState();

      const candles = this.rawData?.candles || [];
      if (candles.length) {
        this.updateSubChartLegend(candles[candles.length - 1].time);
      }
    },

    refreshMarkers() {
      if (!this.candleSeries) return;
      const inds = this.rawData?.indicators;
      const layer = App.state.layerVisible;
      const markers = [
        ...(layer.TD9 !== false && inds?.td9_markers ? inds.td9_markers : []),
      ].sort((a, b) => Number(a.time) - Number(b.time));
      this.candleSeries.setMarkers(markers);
    },

    toggleLayer(key) {
      const layer = App.state.layerVisible;
      layer[key] = !layer[key];
      const chip = document.getElementById('chip_' + key);
      if (chip) chip.classList.toggle('active', layer[key]);

      if (key === 'TD9') {
        this.refreshMarkers();
        return;
      }

      if (this.rawData && this.rawData.indicators) {
        this.renderMainLines(this.rawData.indicators);
      }
    },

    toggleSubLayer(key) {
      // Alpha 因子走独立的 series 管理，与 MACD / RSI 共用同一套按钮交互
      if (ALPHA_SUB_FACTORS[key]) {
        this.toggleFactor(key);
        return;
      }

      const layer = App.state.layerVisible;
      layer[key] = !layer[key];
      const chip = document.getElementById('subchip_' + key);
      if (chip) chip.classList.toggle('active', layer[key]);

      if (key === 'MACD') {
        const vis = layer.MACD !== false;
        if (this.sub1SeriesMap.macd_hist) {
          this.sub1SeriesMap.macd_hist.applyOptions({ visible: vis });
        }
      } else if (key === 'RSI') {
        const vis = layer.RSI !== false;
        if (this.sub1SeriesMap.rsi) {
          this.sub1SeriesMap.rsi.applyOptions({ visible: vis, lastValueVisible: vis });
        }
      } else if (key === 'td9_count') {
        const vis = layer.td9_count !== false;
        ['td9_buy_count', 'td9_sell_count'].forEach((k) => {
          if (this.sub1SeriesMap[k]) this.sub1SeriesMap[k].applyOptions({ visible: vis });
        });
      }
      this.updateSubChartLegend(this.lastHoverTime);
    },

    _makeZeroCenteredAutoscale(margin = 1.15) {
      return (original) => {
        const res = original ? original() : null;
        if (!res || !res.priceRange) return res;
        const min = res.priceRange.minValue;
        const max = res.priceRange.maxValue;
        if (min === undefined || max === undefined || isNaN(min) || isNaN(max)) return res;
        const maxAbs = Math.max(Math.abs(min), Math.abs(max), 0.0001);
        return {
          priceRange: { minValue: -maxAbs * margin, maxValue: maxAbs * margin },
        };
      };
    },

    _createFactorSeries(factorKey) {
      const meta = ALPHA_SUB_FACTORS[factorKey];
      if (!meta || !this.subChart1) return null;

      if (this.sub1FactorSeries[factorKey]) {
        try { this.subChart1.removeSeries(this.sub1FactorSeries[factorKey]); } catch (_) {}
        delete this.sub1FactorSeries[factorKey];
      }

      const candles = this.rawData?.candles || [];
      const factorData = [];
      for (let i = 0; i < candles.length; i++) {
        const t = candles[i].time;
        const ctx = this.indicatorContextsMap.get(Number(t));
        if (ctx && ctx[factorKey] !== undefined && ctx[factorKey] !== null && !isNaN(ctx[factorKey])) {
          factorData.push({ time: t, value: Number(ctx[factorKey]) });
        }
      }
      if (!factorData.length) return null;

      const scaleId = 'scale_' + factorKey;
      const s = this.subChart1.addLineSeries({
        priceScaleId: scaleId,
        color: meta.color,
        lineWidth: 1.5,
        visible: true,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
        autoscaleInfoProvider: meta.zeroCenter ? this._makeZeroCenteredAutoscale(1.15) : undefined,
      });
      this.subChart1.priceScale(scaleId).applyOptions({
        visible: false,
        autoScale: true,
        scaleMargins: { top: 0.10, bottom: 0.10 },
      });
      s.setData(factorData);
      this.sub1FactorSeries[factorKey] = s;
      return s;
    },

    toggleFactor(factorKey) {
      const meta = ALPHA_SUB_FACTORS[factorKey];
      if (!meta || !this.subChart1) return;

      const activeFactors = App.state.activeFactors;
      activeFactors[factorKey] = !activeFactors[factorKey];

      if (activeFactors[factorKey]) {
        this._createFactorSeries(factorKey);
      } else if (this.sub1FactorSeries[factorKey]) {
        try { this.subChart1.removeSeries(this.sub1FactorSeries[factorKey]); } catch (_) {}
        delete this.sub1FactorSeries[factorKey];
      }

      this.syncFactorUIState();
      this.updateSubChartLegend(this.lastHoverTime);
    },

    syncFactorUIState() {
      const activeFactors = App.state.activeFactors;

      Object.keys(ALPHA_SUB_FACTORS).forEach((k) => {
        const chip = document.getElementById('subchip_' + k);
        if (chip) chip.classList.toggle('active', !!activeFactors[k]);
      });
    },

    updateSubChartLegend(time) {
      const el = document.getElementById('subChartLegend');
      if (!el) return;

      if (time !== undefined && time !== null) {
        this.lastHoverTime = time;
      } else if (this.lastHoverTime !== null) {
        time = this.lastHoverTime;
      } else if (this.rawData?.candles?.length) {
        time = this.rawData.candles[this.rawData.candles.length - 1].time;
        this.lastHoverTime = time;
      }

      if (!time) {
        el.innerHTML = '';
        return;
      }

      const ctx = this.indicatorContextsMap.get(Number(time));
      const layer = App.state.layerVisible;
      const items = [];

      if (layer.MACD !== false) {
        const histVal = ctx ? ctx.macd_hist : null;
        if (histVal !== null && histVal !== undefined && !isNaN(histVal)) {
          const n = Number(histVal);
          const col = n >= 0 ? '#38bdf8' : '#ffa726';
          const txt = (n >= 0 ? '+' : '') + n.toFixed(3);
          items.push(`<span class="sub-leg-item"><span class="sub-leg-dot" style="background:${col};"></span><span class="sub-leg-lbl">MACD柱:</span><span class="sub-leg-val font-mono" style="color:${col};">${txt}</span></span>`);
        }
      }

      if (layer.RSI !== false) {
        const rsiVal = ctx ? ctx.rsi : null;
        if (rsiVal !== null && rsiVal !== undefined && !isNaN(rsiVal)) {
          items.push(`<span class="sub-leg-item"><span class="sub-leg-dot" style="background:#e040fb;"></span><span class="sub-leg-lbl">RSI(12):</span><span class="sub-leg-val font-mono" style="color:#e040fb;">${Number(rsiVal).toFixed(1)}</span></span>`);
        }
      }

      if (layer.td9_count !== false && ctx) {
        const buyN = Number(ctx.td9_buy_setup) || 0;
        const sellN = Number(ctx.td9_sell_setup) || 0;
        const perfectBuy = !!ctx.td9_perfect_buy;
        const perfectSell = !!ctx.td9_perfect_sell;
        let td9Txt = '无计数 ⚪';
        let td9Col = '#8492a6';
        if (buyN > 0) {
          td9Txt = `${perfectBuy ? '完美' : ''}买 ${buyN}${buyN === 9 ? ' ★' : ''} 🟢`;
          td9Col = '#a855f7';
        } else if (sellN > 0) {
          td9Txt = `${perfectSell ? '完美' : ''}卖 ${sellN}${sellN === 9 ? ' ★' : ''} 🔴`;
          td9Col = '#f59e0b';
        }
        items.push(`<span class="sub-leg-item"><span class="sub-leg-dot" style="background:${td9Col};"></span><span class="sub-leg-lbl">TD9:</span><span class="sub-leg-val font-mono" style="color:${td9Col};">${td9Txt}</span></span>`);
      }

      Object.entries(App.state.activeFactors).forEach(([k, isActive]) => {
        if (!isActive) return;
        const meta = ALPHA_SUB_FACTORS[k];
        if (!meta) return;
        const v = ctx ? ctx[k] : null;
        const txt = (v !== null && v !== undefined && !isNaN(v)) ? meta.fmt(v) : '--';
        items.push(`<span class="sub-leg-item"><span class="sub-leg-dot" style="background:${meta.color};"></span><span class="sub-leg-lbl">${meta.name}:</span><span class="sub-leg-val font-mono" style="color:${meta.color};">${txt}</span></span>`);
      });

      el.innerHTML = items.join('');
    },

    resize() {
      const mainEl = document.getElementById('tv_chart');
      const subEl = document.getElementById('tv_sub1');
      // 宽高都要 > 0 才重排：容器被折叠/隐藏时 applyOptions(0) 会让图表彻底塌掉，
      // 而不会在下次显示时自动恢复。
      let resized = false;
      if (this.mainChart && mainEl && mainEl.clientWidth > 0 && mainEl.clientHeight > 0) {
        this.mainChart.applyOptions({ width: mainEl.clientWidth, height: mainEl.clientHeight });
        resized = true;
      }
      if (this.subChart1 && subEl && subEl.clientWidth > 0 && subEl.clientHeight > 0) {
        this.subChart1.applyOptions({ width: subEl.clientWidth, height: subEl.clientHeight });
        resized = true;
      }

      // 尺寸变了就重新对齐一次两图。
      // `lockVisibleTimeRangeOnResize` 默认 false，applyOptions 改宽高会改变可见跨度；
      // 两张图各自独立重算（右轴最小宽度 78 + 容器宽度，哪怕只差 1px 就会算出不同区间）。
      // 之前没有任何兜底，靠「两容器都是 width:100%」恰好一致才没露馅，属于巧合性正确。
      if (resized) {
        requestAnimationFrame(() => {
          if (!this.mainChart || !this.subChart1) return;
          const range = this.mainChart.timeScale().getVisibleLogicalRange();
          this.applyRange(this.subChart1, range, 'sub');
        });
      }
    },

    // 修复「拖动窗口缩放 / 点展开后 K 线主图不跟着变尺寸」：
    // 之前只在 window.resize 上挂了一个节流回调，但 quant 是嵌在 .app-window 里的，
    // 拖窗口右下角缩放、点展开/还原、切换最小化都只改 .app-window 的尺寸，
    // window 本身尺寸没变 → 永远不触发 resize 事件 → 画布停在旧尺寸。
    // 这里改用 ResizeObserver 直接盯绘图容器自己的盒子：不管是哪种原因导致容器
    // 变胖变瘦都会通知，与触发原因完全解耦，也不会漏掉 CSS 驱动的布局变化。
    setupResizeObserver() {
      if (typeof ResizeObserver === 'undefined') return;
      if (this._sizeObserver) return;

      const targets = [
        document.getElementById('tv_chart'),
        document.getElementById('tv_sub1'),
      ].filter(Boolean);
      if (!targets.length) return;

      // 记住上一次生效的盒子尺寸：ResizeObserver 首帧必然回调一次，
      // 且 applyOptions 之后仍可能再来一次，靠它把「尺寸真变了」筛出来，
      // 避免反复重排（重排会重置时间轴右侧留白，肉眼表现为图来回抖）。
      this._lastBox = new Map();
      let raf = 0;

      const flush = () => {
        raf = 0;
        this.resize();
      };

      this._sizeObserver = new ResizeObserver((entries) => {
        let changed = false;
        for (const entry of entries) {
          const box = entry.contentRect;
          const w = Math.round(box.width);
          const h = Math.round(box.height);
          const prev = this._lastBox.get(entry.target);
          if (!prev || prev.w !== w || prev.h !== h) {
            this._lastBox.set(entry.target, { w, h });
            changed = true;
          }
        }
        if (!changed) return;
        // 拖拽缩放时每帧都会回调，用 rAF 合并成一帧一次重排
        if (!raf) raf = requestAnimationFrame(flush);
      });

      targets.forEach((el) => this._sizeObserver.observe(el));
    },
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 4: 行情列表控制器
  // ═══════════════════════════════════════════════════════════════════════════

  const MarketController = {
    watchlistItems: [],
    watchlistPollingTimer: null,
    _isScanning: false,
    signalMap: {},

    async init() {
      await this.loadWatchlistQuotes();
      this.startWatchlistPolling();
    },

    async loadWatchlistQuotes() {
      try {
        this.watchlistItems = await window.MarketClient.fetchWatchlistQuotes();
        this.renderSidebarList();
        this.fetchSignalsInBackground();

        /* 涨跌幅提醒：与 TD9 分开跑。
           fetchWatchlistQuotes 有 10 分钟缓存，这里不会额外发请求。
           不 await：通知耗时不该拖慢行情刷新。 */
        if (window.NtfyRules && window.NtfyRules.quantMove) {
          window.NtfyRules.quantMove.run(window.MarketClient);
        }
      } catch (e) {
        console.warn('Watchlist 行情更新异常:', e);
      }
    },

    renderSidebarList() {
      const container = document.getElementById('sidebarList');
      if (!container) return;

      const list = this.watchlistItems.slice().sort((a, b) => num(b.change_pct) - num(a.change_pct));
      if (list.length === 0) {
        container.innerHTML = '<div class="panel-empty-tip">暂无标的</div>';
        return;
      }

      const currentSym = (App.state.symbol || '').toUpperCase();
      container.innerHTML = list.map((item) => {
        const symStr = item.code || '';
        const symKey = symStr.toUpperCase();
        const isActive = symKey === currentSym;

        const chgVal = num(item.change_pct);
        const pillClass = chgVal > 0 ? 'card-change-pill pos' : (chgVal < 0 ? 'card-change-pill neg' : 'card-change-pill zero');
        const priceText = formatPrice(num(item.price));
        const fmtChg = fmtPctDirect(chgVal);
        const displayName = item.name || symStr;

        // 主展示为「相对昨收实际涨跌」；tooltip 额外给出「基准今开的日内实体走势」作补充。
        const openChgVal = item.open_change_pct;
        const hasOpenChg = openChgVal !== null && openChgVal !== undefined && !isNaN(Number(openChgVal));
        const pillTip = `相对昨收实际涨跌: ${fmtChg}`
          + (hasOpenChg ? `&#10;日内实体走势 (基准今开): ${fmtPctDirect(Number(openChgVal))}` : '');

        let extraTag = '';
        if (item.premium_pct !== null && item.premium_pct !== undefined) {
          const prem = Number(item.premium_pct);
          if (!isNaN(prem) && Math.abs(prem) >= 0.05) {
            extraTag = `<span class="card-tag ${premiumClass(prem)}">${fmtPctDirect(prem)}溢</span>`;
          }
        } else if (Number.isFinite(Number(item.pe_ttm)) && Number(item.pe_ttm) > 0) {
          extraTag = `<span class="card-tag c-cyan">PE ${fmtV(item.pe_ttm, 1)}</span>`;
        }

        const symSafe = escapeHtml(symStr);
        const nameSafe = escapeHtml(displayName);

        const signals = this.signalMap[symKey] || [];
        let signalBadgeHtml = '';
        if (signals.length > 0) {
          const latest = signals.reduce((a, b) => (a.bar_offset <= b.bar_offset ? a : b));
          const dir = latest.direction;
          let dirEmoji = '🟢';
          let dirLabel = '多';
          let sigBadgeCls = 'card-signal-badge long';
          if (dir === 'short') { dirEmoji = '🔴'; dirLabel = '空'; sigBadgeCls = 'card-signal-badge short'; }
          else if (dir === 'conflict') { dirEmoji = '⚡'; dirLabel = '冲'; sigBadgeCls = 'card-signal-badge conflict'; }

          const sources = Array.isArray(latest.sources) && latest.sources.length > 0 ? latest.sources : [];
          const srcLabel = sources.length > 0 ? `(${sources.join('+')})` : '';
          const srcTitle = sources.length > 0 ? ` title="触发信号来源: ${escapeHtml(sources.join(', '))}"` : '';
          const barText = latest.bar_offset === 0 ? '最新K线' : `前${latest.bar_offset}根`;
          signalBadgeHtml = `<span class="${sigBadgeCls}"${srcTitle}>${dirEmoji}${dirLabel}${srcLabel} · ${barText}</span>`;
        }

        const renderPeriodTag = (val, lbl, daysText) => {
          if (val === null || val === undefined || isNaN(val)) return '';
          const n = num(val);
          const cls = n > 0 ? 'pos' : (n < 0 ? 'neg' : 'zero');
          const tip = `近${daysText}涨跌幅: ${fmtPctDirect(n)}`;
          return `<span class="card-period-item ${cls}" title="${tip}"><span class="p-lbl">${lbl}</span><span class="p-val">${fmtPctDirect(n, 1)}</span></span>`;
        };

        const tag3d = renderPeriodTag(item.chg_3d, '3d', '3日');
        const tag5d = renderPeriodTag(item.chg_5d, '5d', '5日');
        const tag20d = renderPeriodTag(item.chg_20d, '20d', '20日');
        const multiChgHtml = (tag3d || tag5d || tag20d)
          ? `<div class="card-multi-chg">${tag3d}${tag5d}${tag20d}</div>`
          : '';

        return `
          <div class="symbol-card ${isActive ? 'active' : ''}" data-action="selectSymbol" data-symbol="${symSafe}">
            <div class="card-top-row">
              <div class="card-sym-row">
                <span class="card-sym">${symSafe}</span>
                ${signalBadgeHtml}
                ${extraTag}
              </div>
              <span class="card-price">${priceText}</span>
            </div>
            <div class="card-bottom-row">
              <span class="card-name" title="${nameSafe}">${nameSafe}</span>
              <div class="card-change-row">
                ${multiChgHtml}
                <span class="${pillClass}" title="${pillTip}">${fmtChg}</span>
              </div>
            </div>
          </div>
        `;
      }).join('');
    },

    async fetchKlineAndRender() {
      const seq = ++this._klineSeq;
      const sym = App.state.symbol;
      const days = App.state.days;

      try {
        const data = await window.MarketClient.getKlinePayload(sym, { days });
        if (seq !== this._klineSeq || sym !== App.state.symbol) return;

        ChartController.render(data);
      } catch (e) {
        console.error('获取 K 线渲染异常:', e);
      }
    },
    _klineSeq: 0,

    setDays(days) {
      const nextDays = Number(days) === 300 ? 300 : 90;
      if (App.state.days === nextDays) return;
      App.state.days = nextDays;
      App.syncDaysButtonStates();
      this.fetchKlineAndRender();
    },

    startWatchlistPolling() {
      if (this.watchlistPollingTimer) clearInterval(this.watchlistPollingTimer);
      this.watchlistPollingTimer = setInterval(() => {
        this.loadWatchlistQuotes();
      }, 600000);
    },

    async fetchSignalsInBackground() {
      if (this._isScanning) return;
      this._isScanning = true;
      try {
        const symbols = (this.watchlistItems || []).map((i) => i.code).filter(Boolean);
        if (symbols.length === 0) return;

        const hitMap = await window.MarketClient.scanRecentSignals({ lookback: 3 });

        symbols.forEach((sym) => {
          const key = sym.toUpperCase();
          if (hitMap[key]) {
            this.signalMap[key] = hitMap[key];
          } else {
            delete this.signalMap[key];
          }
        });

        this.renderSidebarList();

        /* TD9 推送：4/7/9 三个点位各发一条。
           放在 renderSidebarList 之后，先保证界面已经画出来——
           通知是附带动作，绝不能挡住或拖慢首屏。
           不 await：推送失败与耗时都不该影响行情刷新节奏。
           run() 内部自己读 _klineCache，只处理已缓存的标的，不会再发网络请求。 */
        if (window.NtfyRules && window.NtfyRules.quantTd9) {
          window.NtfyRules.quantTd9.run(window.MarketClient);
        }
      } catch (e) {
        console.debug('批量信号扫描异常:', e);
      } finally {
        this._isScanning = false;
      }
    },
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 5: 应用全局状态与统一事件生命周期调度
  // ═══════════════════════════════════════════════════════════════════════════

  const App = {
    state: {
      // 默认标的：沪深300ETF。必须存在于 engine.js 的 ALL_ITEMS 里，
      // 否则首屏会抛「未定义的监控标的」。
      symbol: '510300',
      days: 90,
      layerVisible: {
        EMA: true,
        TD9: true,
        MACD: true,
        RSI: true,
        td9_count: true,
      },
      activeFactors: {
        spread_ema_144: true,
      },
    },

    _resizeTimer: null,

    triggerChartResize(delay = 240) {
      if (this._resizeTimer) clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => {
        this._resizeTimer = null;
        ChartController.resize();
      }, delay);
    },

    async switchSymbol(symbol) {
      if (!symbol) return;
      this.state.symbol = symbol;

      MarketController.renderSidebarList();
      await MarketController.fetchKlineAndRender();
    },

    setupEventDelegation() {
      document.addEventListener('click', (e) => {
        const target = e.target.closest('[data-action]');
        if (!target) return;

        switch (target.dataset.action) {
          case 'selectSymbol': {
            const sym = target.dataset.symbol;
            if (sym) this.switchSymbol(sym);
            break;
          }
          case 'toggleLayer':
            ChartController.toggleLayer(target.dataset.layer);
            break;
          case 'toggleSubLayer':
            ChartController.toggleSubLayer(target.dataset.layer);
            break;
          case 'setDays': {
            const days = Number(target.dataset.days);
            if (days === 90 || days === 300) {
              MarketController.setDays(days);
            }
            break;
          }
        }
      });
    },

    syncLayerButtonStates() {
      Object.entries(this.state.layerVisible).forEach(([k, v]) => {
        const chip = document.getElementById('chip_' + k) || document.getElementById('subchip_' + k);
        if (chip) chip.classList.toggle('active', v !== false);
      });
    },

    syncDaysButtonStates() {
      const currentDays = this.state.days === 300 ? 300 : 90;
      document.querySelectorAll('#chartDaysSelector [data-days]').forEach((btn) => {
        const active = Number(btn.dataset.days) === currentDays;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    },

    async init() {
      this.setupEventDelegation();
      this.syncLayerButtonStates();
      this.syncDaysButtonStates();

      ChartController.init();

      window.addEventListener('resize', () => {
        this.triggerChartResize(60);
      });

      if (window.__quantDataReady) {
        try { await window.__quantDataReady; } catch (_) { /* 基线缺失时走原有的兜底/报错路径 */ }
      }

      await MarketController.init();
      await this.switchSymbol(this.state.symbol);
    },
  };

  window.addEventListener('DOMContentLoaded', () => {
    App.init();
  });
})();

