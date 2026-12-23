// Quant 终端的主界面逻辑：自选列表、K 线图、指标图与交互。
(function () {
  'use strict';
  const DAY_RANGES = [90, 300, 900];
  function formatPrice(val) {
    if (val === null || val === undefined || val === '') return '--';
    const n = Number(val);
    if (isNaN(n)) return '--';
    if (Math.abs(n) >= 1000) {
      return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    return n.toFixed(Math.abs(n) >= 100 ? 2 : Math.abs(n) >= 1 ? 3 : 4);
  }
  function escapeHtml(str) {
    return String(str ?? '').replace(
      /[&<>"']/g,
      (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m],
    );
  }
  function fmtV(v, p = 2) {
    return v !== null && v !== undefined && !isNaN(v) ? Number(v).toFixed(p) : '--';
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
  const ALPHA_SUB_FACTORS = {
    bias: {
      name: 'Bias',
      zeroCenter: true,
      fields: [{ key: 'bias60', label: 'Bias60', color: '#38bdf8' }],
    },
  };
  // 网格策略点位提醒：和 TD9 的 7/9 一样画在 K 线外侧（买 ▲ 在最低价下方，卖 ▼ 在最高价上方），
  // 不再按信号价压在 K 线上。用 bottom 层绘制，TD9 的 7/9（normal 层）与 K 线都画在它上面，
  // 重叠时 7/9 仍在三角形上面。三角形在 K 线外侧，不会被蜡烛实体挡住。
  function createGridPrimitive() {
    let series = null;
    let chart = null;
    let requestUpdate = null;
    let visible = true;
    let trades = [];
    let bars = new Map();

    const GAP = 1; // 三角尖与 K 线最高/最低价之间的像素间隔

    function drawMark(ctx, x, y, t) {
      ctx.beginPath();
      if (t.side === 'B') {
        ctx.moveTo(x, y - 5.5);
        ctx.lineTo(x + 5, y + 4);
        ctx.lineTo(x - 5, y + 4);
        ctx.closePath();
        ctx.fillStyle = '#38bdf8';
      } else {
        ctx.moveTo(x, y + 5.5);
        ctx.lineTo(x + 5, y - 4);
        ctx.lineTo(x - 5, y - 4);
        ctx.closePath();
        ctx.fillStyle = '#f59e0b';
      }
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(11,14,20,0.9)';
      ctx.stroke();
    }

    const renderer = {
      draw(target) {
        if (!visible || !series || !chart || !trades.length) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const ts = chart.timeScale();
          for (const t of trades) {
            const x = ts.timeToCoordinate(t.time);
            if (x === null) continue;
            const bar = bars.get(t.time);
            let y;
            if (bar) {
              // 买 ▲：底边在下、尖朝上，贴在最低价下方；卖 ▼：贴在最高价上方。
              const edge = series.priceToCoordinate(t.side === 'B' ? bar.low : bar.high);
              if (edge === null) continue;
              y = t.side === 'B' ? edge + GAP + 5.5 : edge - GAP - 5.5;
            } else {
              y = series.priceToCoordinate(t.price);
            }
            if (y === null) continue;
            if (x < -8 || x > mediaSize.width + 8 || y < -16 || y > mediaSize.height + 16) continue;
            drawMark(ctx, x, y, t);
          }
        });
      },
    };

    const views = [{ renderer: () => renderer, zOrder: () => 'bottom' }];
    return {
      attached(param) {
        series = param.series;
        chart = param.chart;
        requestUpdate = param.requestUpdate;
      },
      detached() {
        series = null;
        chart = null;
        requestUpdate = null;
      },
      paneViews() {
        return views;
      },
      setData(grid, candles) {
        trades = grid && Array.isArray(grid.trades) ? grid.trades : [];
        bars = new Map();
        for (const c of candles || []) bars.set(c.time, c);
        if (requestUpdate) requestUpdate();
      },
      setVisible(next) {
        visible = next !== false;
        if (requestUpdate) requestUpdate();
      },
    };
  }
  // 缠论线段：橙色向上、蓝色向下；最后一段未确认时用虚线。
  // 用和网格点位一样的 Lightweight Charts primitive，直接画在时间/价格坐标里。
  function createSegPrimitive() {
    let series = null;
    let chart = null;
    let requestUpdate = null;
    let visible = true;
    let segments = [];

    const renderer = {
      draw(target) {
        if (!visible || !series || !chart || !segments.length) return;
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const ts = chart.timeScale();
          for (const s of segments) {
            const x1 = ts.timeToCoordinate(s.start);
            const x2 = ts.timeToCoordinate(s.end);
            if (x1 === null || x2 === null) continue;
            const y1 = series.priceToCoordinate(s.start_price);
            const y2 = series.priceToCoordinate(s.end_price);
            if (y1 === null || y2 === null) continue;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = s.direction === 'up' ? '#f59e0b' : '#38bdf8';
            ctx.lineWidth = 2;
            ctx.globalAlpha = s.confirmed ? 0.95 : 0.55;
            ctx.setLineDash(s.confirmed ? [] : [6, 4]);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
          ctx.setLineDash([]);
        });
      },
    };

    const views = [{ renderer: () => renderer, zOrder: () => 'normal' }];
    return {
      attached(param) {
        series = param.series;
        chart = param.chart;
        requestUpdate = param.requestUpdate;
      },
      detached() {
        series = null;
        chart = null;
        requestUpdate = null;
      },
      paneViews() {
        return views;
      },
      setData(list) {
        segments = Array.isArray(list) ? list : [];
        if (requestUpdate) requestUpdate();
      },
      setVisible(next) {
        visible = next !== false;
        if (requestUpdate) requestUpdate();
      },
    };
  }

  const ChartController = {
    mainChart: null,
    subChart1: null,
    candleSeries: null,
    gridPrimitive: null,
    segPrimitive: null,
    sub1BaseSeries: null,
    mainLineSeries: {},
    sub1SeriesMap: {},
    sub1FactorSeries: {},
    candleCloseMap: new Map(),
    indicatorContextsMap: new Map(),
    rawData: null,
    lastHoverTime: null,
    isCrosshairSyncing: false,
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
      this.gridPrimitive = createGridPrimitive();
      this.candleSeries.attachPrimitive(this.gridPrimitive);
      this.segPrimitive = createSegPrimitive();
      this.candleSeries.attachPrimitive(this.segPrimitive);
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
    applyRange(target, range, key) {
      if (!target || !range) return;
      this._suppress[key] = { from: range.from, to: range.to };
      target.timeScale().setVisibleLogicalRange({ from: range.from, to: range.to });
      requestAnimationFrame(() => {
        this._suppress[key] = null;
      });
    },
    _isSelfEcho(sup, range) {
      if (!sup) return false;
      const span = Math.max(Math.abs(range.to - range.from), 1);
      const tol = Math.min(Math.max(span * 0.002, 1e-3), 0.35);
      return Math.abs(sup.from - range.from) <= tol && Math.abs(sup.to - range.to) <= tol;
    },
    setupTimeSync() {
      this.mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (!range) return;
        if (this._isSelfEcho(this._suppress.main, range)) return;
        this.applyRange(this.subChart1, range, 'sub');
      });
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
      if (this.gridPrimitive) this.gridPrimitive.setData(data.grid || { params: null, trades: [] }, candles);
      if (this.segPrimitive) this.segPrimitive.setData(data.chan_segments || []);
      this.refreshGrid();
      this.refreshSegments();
      this.mainChart.timeScale().fitContent();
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
        try {
          this.mainChart.removeSeries(s);
        } catch (_) {}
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
        addLine('ema_slow', indicators.ema_slow, '#e040fb');
      }
    },
    renderSubIndicators(indicators) {
      if (!this.subChart1) return;
      Object.values(this.sub1SeriesMap).forEach((s) => {
        try {
          this.subChart1.removeSeries(s);
        } catch (_) {}
      });
      this.sub1SeriesMap = {};
      Object.values(this.sub1FactorSeries)
        .flat()
        .forEach((s) => {
          try {
            this.subChart1.removeSeries(s);
          } catch (_) {}
        });
      this.sub1FactorSeries = {};
      const layer = App.state.layerVisible;
      const isMacdVisible = layer.MACD !== false;
      this.subChart1.priceScale('right').applyOptions({ visible: false });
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
          scaleMargins: { top: 0.1, bottom: 0.1 },
          visible: false,
        });
        hist.setData(
          indicators.macd_hist.map((i) => ({
            time: i.time,
            value: i.value,
            color: i.value >= 0 ? 'rgba(41, 182, 246, 0.35)' : 'rgba(255, 167, 38, 0.35)',
          })),
        );
        this.sub1SeriesMap.macd_hist = hist;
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
        ...(layer.HL !== false && inds?.high_low_markers ? inds.high_low_markers : []),
        ...(layer.CHAN !== false && inds?.chan_markers ? inds.chan_markers : []),
        ...(layer.PATTERN !== false && inds?.pattern_markers ? inds.pattern_markers : []),
      ].sort((a, b) => Number(a.time) - Number(b.time));
      this.candleSeries.setMarkers(markers);
      const chanLegend = document.getElementById('chanLegend');
      if (chanLegend) chanLegend.style.display = layer.CHAN !== false ? '' : 'none';
      const patternLegend = document.getElementById('patternLegend');
      if (patternLegend) patternLegend.style.display = layer.PATTERN !== false ? '' : 'none';
    },
    refreshGrid() {
      const visible = App.state.layerVisible.GRID !== false;
      if (this.gridPrimitive) this.gridPrimitive.setVisible(visible);
      const legend = document.getElementById('gridLegend');
      if (legend) legend.style.display = visible ? '' : 'none';
    },
    refreshSegments() {
      const visible = App.state.layerVisible.SEG !== false;
      if (this.segPrimitive) this.segPrimitive.setVisible(visible);
      const legend = document.getElementById('segLegend');
      if (legend) legend.style.display = visible ? '' : 'none';
    },
    toggleLayer(key) {
      const layer = App.state.layerVisible;
      layer[key] = !layer[key];
      const chip = document.getElementById('chip_' + key);
      if (chip) chip.classList.toggle('active', layer[key]);
      if (key === 'TD9' || key === 'HL' || key === 'CHAN' || key === 'PATTERN') {
        this.refreshMarkers();
        return;
      }
      if (key === 'GRID') {
        this.refreshGrid();
        return;
      }
      if (key === 'SEG') {
        this.refreshSegments();
        return;
      }
      if (this.rawData && this.rawData.indicators) {
        this.renderMainLines(this.rawData.indicators);
      }
    },
    toggleSubLayer(key) {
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
        this.sub1FactorSeries[factorKey].forEach((s) => {
          try {
            this.subChart1.removeSeries(s);
          } catch (_) {}
        });
        delete this.sub1FactorSeries[factorKey];
      }
      const candles = this.rawData?.candles || [];
      const scaleId = 'scale_' + factorKey;
      this.subChart1.priceScale(scaleId).applyOptions({
        visible: false,
        autoScale: true,
        scaleMargins: { top: 0.1, bottom: 0.1 },
      });
      const seriesList = [];
      for (const field of meta.fields) {
        const factorData = [];
        for (let i = 0; i < candles.length; i++) {
          const t = candles[i].time;
          const ctx = this.indicatorContextsMap.get(Number(t));
          if (ctx && ctx[field.key] !== undefined && ctx[field.key] !== null && !isNaN(ctx[field.key])) {
            factorData.push({ time: t, value: Number(ctx[field.key]) });
          }
        }
        if (!factorData.length) continue;
        const s = this.subChart1.addLineSeries({
          priceScaleId: scaleId,
          color: field.color,
          lineWidth: 1.5,
          visible: true,
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: true,
          autoscaleInfoProvider: meta.zeroCenter ? this._makeZeroCenteredAutoscale(1.15) : undefined,
        });
        s.setData(factorData);
        seriesList.push(s);
      }
      if (!seriesList.length) return null;
      this.sub1FactorSeries[factorKey] = seriesList;
      return seriesList;
    },
    toggleFactor(factorKey) {
      const meta = ALPHA_SUB_FACTORS[factorKey];
      if (!meta || !this.subChart1) return;
      const activeFactors = App.state.activeFactors;
      activeFactors[factorKey] = !activeFactors[factorKey];
      if (activeFactors[factorKey]) {
        this._createFactorSeries(factorKey);
      } else if (this.sub1FactorSeries[factorKey]) {
        this.sub1FactorSeries[factorKey].forEach((s) => {
          try {
            this.subChart1.removeSeries(s);
          } catch (_) {}
        });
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
          items.push(
            `<span class="sub-leg-item"><span class="sub-leg-dot" style="background:${col};"></span><span class="sub-leg-lbl">MACD柱:</span><span class="sub-leg-val font-mono" style="color:${col};">${txt}</span></span>`,
          );
        }
      }
      Object.entries(App.state.activeFactors).forEach(([k, isActive]) => {
        if (!isActive) return;
        const meta = ALPHA_SUB_FACTORS[k];
        if (!meta) return;
        meta.fields.forEach((field) => {
          const v = ctx ? ctx[field.key] : null;
          const txt = v !== null && v !== undefined && !isNaN(v) ? fmtPct(v, 2) : '--';
          items.push(
            `<span class="sub-leg-item"><span class="sub-leg-dot" style="background:${field.color};"></span><span class="sub-leg-lbl">${field.label}:</span><span class="sub-leg-val font-mono" style="color:${field.color};">${txt}</span></span>`,
          );
        });
      });
      el.innerHTML = items.join('');
    },
    resize() {
      const mainEl = document.getElementById('tv_chart');
      const subEl = document.getElementById('tv_sub1');
      let resized = false;
      if (this.mainChart && mainEl && mainEl.clientWidth > 0 && mainEl.clientHeight > 0) {
        this.mainChart.applyOptions({ width: mainEl.clientWidth, height: mainEl.clientHeight });
        resized = true;
      }
      if (this.subChart1 && subEl && subEl.clientWidth > 0 && subEl.clientHeight > 0) {
        this.subChart1.applyOptions({ width: subEl.clientWidth, height: subEl.clientHeight });
        resized = true;
      }
      if (resized) {
        requestAnimationFrame(() => {
          if (!this.mainChart || !this.subChart1) return;
          const range = this.mainChart.timeScale().getVisibleLogicalRange();
          this.applyRange(this.subChart1, range, 'sub');
        });
      }
    },
    setupResizeObserver() {
      if (typeof ResizeObserver === 'undefined') return;
      if (this._sizeObserver) return;
      const targets = [document.getElementById('tv_chart'), document.getElementById('tv_sub1')].filter(Boolean);
      if (!targets.length) return;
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
        if (!raf) raf = requestAnimationFrame(flush);
      });
      targets.forEach((el) => this._sizeObserver.observe(el));
    },
  };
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
      } catch (e) {
        console.warn('Watchlist 行情更新异常:', e);
      }
    },
    startWatchlistPolling() {
      if (this.watchlistPollingTimer) clearInterval(this.watchlistPollingTimer);
      this.watchlistPollingTimer = setInterval(() => {
        this.loadWatchlistQuotes();
      }, 600000);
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
      container.innerHTML = list
        .map((item) => {
          const symStr = item.code || '';
          const symKey = symStr.toUpperCase();
          const isActive = symKey === currentSym;
          const chgVal = num(item.change_pct);
          const pillClass =
            chgVal > 0 ? 'card-change-pill pos' : chgVal < 0 ? 'card-change-pill neg' : 'card-change-pill zero';
          const priceText = formatPrice(num(item.price));
          const fmtChg = fmtPctDirect(chgVal);
          const displayName = item.name || symStr;
          const openChgVal = item.open_change_pct;
          const hasOpenChg = openChgVal !== null && openChgVal !== undefined && !isNaN(Number(openChgVal));
          const pillTip =
            `相对昨收实际涨跌: ${fmtChg}` +
            (hasOpenChg ? `&#10;日内实体走势 (基准今开): ${fmtPctDirect(Number(openChgVal))}` : '');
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
            if (dir === 'short') {
              dirEmoji = '🔴';
              dirLabel = '空';
              sigBadgeCls = 'card-signal-badge short';
            } else if (dir === 'conflict') {
              dirEmoji = '⚡';
              dirLabel = '冲';
              sigBadgeCls = 'card-signal-badge conflict';
            }
            const sources = Array.isArray(latest.sources) && latest.sources.length > 0 ? latest.sources : [];
            const srcLabel = sources.length > 0 ? `(${sources.join('+')})` : '';
            const srcTitle = sources.length > 0 ? ` title="触发信号来源: ${escapeHtml(sources.join(', '))}"` : '';
            const barText = latest.bar_offset === 0 ? '最新K线' : `前${latest.bar_offset}根`;
            signalBadgeHtml = `<span class="${sigBadgeCls}"${srcTitle}>${dirEmoji}${dirLabel}${srcLabel} · ${barText}</span>`;
          }
          const renderPeriodTag = (val, lbl, daysText) => {
            if (val === null || val === undefined || isNaN(val)) return '';
            const n = num(val);
            const cls = n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero';
            const tip = `近${daysText}涨跌幅: ${fmtPctDirect(n)}`;
            return `<span class="card-period-item ${cls}" title="${tip}"><span class="p-lbl">${lbl}</span><span class="p-val">${fmtPctDirect(n, 1)}</span></span>`;
          };
          const tag5d = renderPeriodTag(item.chg_5d, '5d', '5日');
          const tag20d = renderPeriodTag(item.chg_20d, '20d', '20日');
          const tag60d = renderPeriodTag(item.chg_60d, '60d', '60日');
          const multiChgHtml =
            tag5d || tag20d || tag60d ? `<div class="card-multi-chg">${tag5d}${tag20d}${tag60d}</div>` : '';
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
        })
        .join('');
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
      const nextDays = DAY_RANGES.includes(Number(days)) ? Number(days) : 90;
      if (App.state.days === nextDays) return;
      App.state.days = nextDays;
      App.syncDaysButtonStates();
      this.fetchKlineAndRender();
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
      } catch (e) {
        console.debug('批量信号扫描异常:', e);
      } finally {
        this._isScanning = false;
      }
    },
  };
  const App = {
    state: {
      symbol: '510300',
      days: 90,
      layerVisible: {
        EMA: true,
        TD9: true,
        HL: true,
        GRID: true,
        CHAN: true,
        SEG: true,
        PATTERN: true,
        MACD: true,
      },
      activeFactors: {
        bias: true,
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
            if (DAY_RANGES.includes(days)) {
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
      const currentDays = DAY_RANGES.includes(this.state.days) ? this.state.days : 90;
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
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          MarketController.loadWatchlistQuotes();
        }
      });
      await MarketController.init();
      await this.switchSymbol(this.state.symbol);
    },
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => {
      App.init();
    });
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createGridPrimitive };
  }
})();
