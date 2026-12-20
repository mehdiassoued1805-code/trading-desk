// The big Chart Analysis chart on TradingView's Lightweight Charts (v5): price in
// the chosen type with overlays, then volume, RSI and MACD panes. Updates go
// through setData on live series, so a refresh repaints in place (no flicker),
// and zoom, pan and the crosshair are the library's own. Each pane under the price
// (volume, RSI, MACD) is built only while it is switched on, so the price gets the room. Zones, fair value gaps
// and breaks of structure are drawn on a canvas laid over the price pane.
// Times are New York wall-clock seconds written as UTC, so the axis reads NY time.
(function () {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const rgba = (c, a) => { const m = /^#([0-9a-f]{6})$/i.exec(c); if (!m) return c; const v = parseInt(m[1], 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`; };
  let C = null;
  // Chart times are the exchange's wall clock written as UTC (o.tz says which zone); intraday axes are shown in this
  // computer's own time instead. Display only: bar times, drawings and trade boxes keep the exchange stamps.
  const wall = (tz, s) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(s * 1000)).map(x => [x.type, x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000; };
  const real = (tz, t) => { let r = t - (wall(tz, t) - t); return t - (wall(tz, r) - r); }; // wall clock in tz -> the real instant
  const F = { d: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }), t: new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    s: new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }), x: new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) };
  // type: the library's tick kind (0-2 a new year, month or day, 3 a time, 4 with seconds); 9 the crosshair label.
  function mine(t, type) {
    const tz = C?.o?.tz;
    if (!tz) return type === 9 ? new Date(t * 1000).toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "2-digit" }) : null;
    const d = new Date(real(tz, t) * 1000);
    return (type === 9 ? F.x : type <= 2 ? F.d : type === 4 ? F.s : F.t).format(d);
  }

  function make(box, sk) {
    const LW = window.LightweightCharts, line = "rgba(160,220,235,.18)";
    try { C?.chart.remove(); } catch { /* its box was already emptied */ }
    box.replaceChildren(); box.style.position = "relative";
    const chart = LW.createChart(box, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: css("--muted"), fontFamily: css("--sans"), fontSize: 11, attributionLogo: false, panes: { separatorColor: line, separatorHoverColor: rgba(css("--accent"), 0.3) } },
      grid: { vertLines: { color: "rgba(160,220,235,.06)" }, horzLines: { color: "rgba(160,220,235,.06)" } },
      crosshair: { mode: LW.CrosshairMode.Normal },
      localization: { timeFormatter: t => mine(t, 9) },
      rightPriceScale: { borderColor: line }, timeScale: { borderColor: line, timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 8, minBarSpacing: 2, maxBarSpacing: 18, tickMarkFormatter: (t, type) => mine(t, type) }, // zooming in stops at readable candles, not giant blocks
    });
    const overlay = document.createElement("canvas");
    overlay.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;z-index:3";
    box.append(overlay);
    const up = css("--up"), down = css("--down"), acc = css("--accent"), warn = css("--warn"), violet = css("--violet"), muted = css("--muted");
    const lineOpts = (color, w = 1.5, style = 0) => ({ color, lineWidth: w, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const s = {
      vwap: chart.addSeries(LW.LineSeries, lineOpts(acc, 2)), ema9: chart.addSeries(LW.LineSeries, lineOpts(warn)), ema20: chart.addSeries(LW.LineSeries, lineOpts(violet)),
      bbUp: chart.addSeries(LW.LineSeries, lineOpts(muted, 1, 2)), bbLo: chart.addSeries(LW.LineSeries, lineOpts(muted, 1, 2)),
    }, on = sk.split(","), stretch = [6];
    let pane = 0;
    if (on.includes("vol")) { s.vol = chart.addSeries(LW.HistogramSeries, { priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false }, ++pane); stretch.push(1.1); }
    if (on.includes("rsi")) {
      s.rsi = chart.addSeries(LW.LineSeries, { ...lineOpts(acc), lastValueVisible: true }, ++pane); stretch.push(1.3);
      for (const v of [30, 70]) s.rsi.createPriceLine({ price: v, color: "rgba(160,220,235,.3)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    }
    if (on.includes("macd")) {
      s.hist = chart.addSeries(LW.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, ++pane);
      s.macd = chart.addSeries(LW.LineSeries, lineOpts(acc, 1.3), pane); s.sig = chart.addSeries(LW.LineSeries, lineOpts(warn, 1.3), pane); stretch.push(1.3);
    }
    const panes = chart.panes(); stretch.forEach((f, i) => panes[i]?.setStretchFactor(f));
    C = { chart, box, overlay, s, sk, price: null, type: null, markers: null, lines: [], key: null, o: null };
    const redraw = () => drawOverlay();
    chart.timeScale().subscribeVisibleLogicalRangeChange(redraw);
    chart.timeScale().subscribeSizeChange(redraw);
    chart.subscribeClick(p => { if (p.point && !p.paneIndex) C.o?.onClick?.(C.price.coordinateToPrice(p.point.y)); }); // My Practice: pick a stop or a target
    chart.subscribeCrosshairMove(p => {
      const o = C.o; if (!o?.readout) return;
      const i = p.logical == null ? null : Math.round(p.logical), b = o.bars[i];
      if (!b) { o.readout.textContent = "Hover the chart for a bar's values."; return; }
      const f = TD.fmtPx, I = o.ind;
      o.readout.textContent = `${o.label(i)}  O ${b[1]}  H ${b[2]}  L ${b[3]}  C ${b[4]}  Vol ${Math.round(b[5]).toLocaleString()}  VWAP ${f(I.vwap[i])}  EMA20 ${f(I.ema20[i])}  RSI ${f(I.rsi[i])}  ADX ${f(I.adx[i])}`;
    });
  }

  function setType(type) {
    if (C.type === type && C.price) return;
    const LW = window.LightweightCharts, up = css("--up"), down = css("--down"), acc = css("--accent");
    if (C.price) { C.markers?.detach?.(); C.chart.removeSeries(C.price); C.lines = []; }
    C.digits = null; // the new series starts on the default format
    C.price = type === "line" ? C.chart.addSeries(LW.LineSeries, { color: acc, lineWidth: 2 })
      : type === "area" ? C.chart.addSeries(LW.AreaSeries, { lineColor: acc, topColor: rgba(acc, 0.32), bottomColor: rgba(acc, 0), lineWidth: 2 })
      : type === "ohlc" ? C.chart.addSeries(LW.BarSeries, { upColor: up, downColor: down, thinBars: false })
      : C.chart.addSeries(LW.CandlestickSeries, { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false });
    C.markers = LW.createSeriesMarkers(C.price, []);
    C.type = type;
  }

  window.drawBig = (box, o) => {
    if (!window.LightweightCharts) { box.textContent = "The chart library didn't load (cdn.jsdelivr.net)."; return; }
    const sk = ["vol", "rsi", "macd"].filter(k => (o.subs || { vol: 1, rsi: 1, macd: 1 })[k]).join(",");
    if (!C || C.box !== box || !box.contains(C.overlay) || C.sk !== sk) {
      const keep = C?.box === box && C.key === o.key ? C.chart.timeScale().getVisibleLogicalRange() : null; // a pane switched on or off keeps the zoom
      make(box, sk); if (keep) { C.key = o.key; C.keep = keep; }
    }
    C.o = o;
    const bars = o.bars || [];
    if (!bars.length) { setType(o.type); C.price.setData([]); for (const k in C.s) C.s[k].setData([]); C.key = null; drawOverlay(); return; }
    setType(o.type);
    const up = css("--up"), down = css("--down"), acc = css("--accent"), warn = css("--warn"), violet = css("--violet"), muted = css("--muted");
    // Strictly rising times: a repeated stamp moves on by a second.
    const T = []; bars.forEach((_, i) => { const t = o.time(i); T.push(i && t <= T[i - 1] ? T[i - 1] + 1 : t); });
    const shown = o.type === "heikin" ? TD.heikinAshi(bars) : bars, I = o.ind;
    C.price.setData(o.type === "line" || o.type === "area" ? bars.map((b, i) => ({ time: T[i], value: b[4] })) : shown.map((b, i) => ({ time: T[i], open: b[1], high: b[2], low: b[3], close: b[4] })));
    const ser = (vals, on = true) => (on ? vals.map((v, i) => (v == null ? { time: T[i] } : { time: T[i], value: v })) : []);
    const ov = o.overlays || {};
    // Axis and labels get as many decimals as the price needs (the library's default is 2).
    const dg = TD.pxDigits(bars.at(-1)[4]), pf = { priceFormat: { type: "price", precision: dg, minMove: 10 ** -dg } };
    if (C.digits !== dg) { for (const x of [C.price, C.s.vwap, C.s.ema9, C.s.ema20, C.s.bbUp, C.s.bbLo]) x.applyOptions(pf); C.digits = dg; }
    C.s.vwap.setData(ser(I.vwap, ov.vwap)); C.s.ema9.setData(ser(I.ema9, ov.ema9)); C.s.ema20.setData(ser(I.ema20, ov.ema20));
    C.s.bbUp.setData(ser(I.bbUp, ov.bb)); C.s.bbLo.setData(ser(I.bbLo, ov.bb));
    C.s.vol?.setData(bars.map((b, i) => ({ time: T[i], value: b[5], color: I.volZ[i] != null && Math.abs(I.volZ[i]) > 2.5 ? warn : rgba(b[4] >= b[1] ? up : down, 0.45) })));
    C.s.rsi?.setData(ser(I.rsi));
    C.s.hist?.setData(I.macdHist.map((v, i) => (v == null ? { time: T[i] } : { time: T[i], value: v, color: rgba(v >= 0 ? up : down, 0.5) })));
    C.s.macd?.setData(ser(I.macd)); C.s.sig?.setData(ser(I.macdSignal));

    // Markers: swing labels and strategy signals.
    const sh = o.show || {}, S = o.structure, mk = [];
    // A swing still forming in the newest bars (not yet confirmed by k bars after it) shows faded with a "?".
    if (S && sh.swings) for (const w of [...S.swings.slice(-40), ...(S.forming || [])]) { const c = w.label === "HH" || w.label === "HL" ? up : w.label === "LH" || w.label === "LL" ? down : muted;
      mk.push({ time: T[w.i], position: w.type === "high" ? "aboveBar" : "belowBar", shape: "circle", size: 0.4, color: w.forming ? rgba(c, 0.55) : c, text: w.forming ? `${w.label}?` : w.label }); }
    for (const g of o.signals || []) mk.push({ time: T[g.i], position: g.side === "long" ? "belowBar" : "aboveBar", shape: g.side === "long" ? "arrowUp" : "arrowDown", color: g === o.selected ? css("--fg") : acc, text: g.tag });
    C.markers.setMarkers(mk.filter(m => m.time != null).sort((a, b) => a.time - b.time));

    // Price lines: key levels, and the selected signal's stop and target.
    for (const l of C.lines) C.price.removePriceLine(l);
    C.lines = [];
    const tone = t => (t === "up" ? up : t === "down" ? down : t === "accent" ? acc : muted);
    // Value area: the previous session's solid, today's developing one dashed; the POC thicker.
    if (sh.va) for (const L of o.va || []) C.lines.push(C.price.createPriceLine({ price: L.price, color: rgba(violet, L.dev ? 0.6 : 0.9), lineWidth: L.poc ? 2 : 1, lineStyle: L.dev ? 2 : 0, axisLabelVisible: true, title: L.label }));
    if (sh.levels) for (const L of o.levels || []) C.lines.push(C.price.createPriceLine({ price: L.price, color: rgba(tone(L.tone), 0.7), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: L.label }));

    // A new chart opens on its newest bars; a refresh of the same chart keeps the view.
    if (o.key !== C.key) {
      const n = bars.length;
      if (o.viewFrom != null) C.chart.timeScale().setVisibleLogicalRange({ from: o.viewFrom, to: n + 6 });
      else if (n > 200) C.chart.timeScale().setVisibleLogicalRange({ from: n - 160, to: n + 6 }); else C.chart.timeScale().fitContent();
      C.key = o.key;
    }
    if (C.keep) { C.chart.timeScale().setVisibleLogicalRange(C.keep); C.keep = null; }
    C.chart.applyOptions({ timeScale: { secondsVisible: !!o.seconds } });
    requestAnimationFrame(drawOverlay);
  };
  window.bigChartData = () => C?.o ?? null; // what the chart is showing, for the trade reasons below it
  window.resetBigView = () => { if (C?.o) { C.key = null; window.drawBig(C.box, C.o); } };

  // Zones, fair value gaps and breaks of structure, over the price pane only.
  function drawOverlay() {
    if (!C) return;
    const { chart, overlay, box } = C, o = C.o, dpr = window.devicePixelRatio || 1;
    const w = box.clientWidth, h = box.clientHeight;
    overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr); overlay.style.width = w + "px"; overlay.style.height = h + "px";
    const g = overlay.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const S = o?.structure, sh = o?.show || {};
    if (!S || !o.bars?.length || !C.price) { window.TDDrawLayer?.(g); return; } // My Practice drawings still show on a chart without structure
    const ts = chart.timeScale(), paneH = chart.paneSize(0).height, plotW = w - chart.priceScale("right").width();
    const X = i => ts.logicalToCoordinate(i), Y = p => C.price.priceToCoordinate(p), end = o.bars.length - 1, half = Math.max(1, (X(1) - X(0)) / 2 || 2);
    g.save(); g.beginPath(); g.rect(0, 0, plotW, paneH); g.clip();
    const up = css("--up"), down = css("--down"), violet = css("--violet"), mono = css("--mono");
    const taken = []; // label rectangles drawn so far: a label that would land on one is left out, so they never stack into a smear
    const box2 = (i0, i1, lo, hi, color, fillA, label) => {
      const x0 = X(i0), x1 = X(i1), y0 = Y(hi), y1 = Y(lo);
      if ([x0, x1, y0, y1].some(v => v == null) || x1 + half < 0) return; // scrolled off to the left: no label pile at the edge
      g.fillStyle = rgba(color, fillA); g.fillRect(x0 - half, y0, x1 - x0 + 2 * half, y1 - y0);
      g.strokeStyle = rgba(color, fillA * 4); g.setLineDash([4, 3]); g.lineWidth = 1; g.strokeRect(x0 - half + .5, y0 + .5, x1 - x0 + 2 * half - 1, y1 - y0 - 1); g.setLineDash([]);
      if (!label) return;
      g.font = `600 10px ${mono}`; const lx = Math.max(4, x0 - half + 4), ly = y1 - y0 >= 14 ? y0 + 11 : y0 - 3, lw = g.measureText(label).width; // a thin box gets its label above it, not over the candles
      if (taken.some(r => lx < r[0] + r[2] + 4 && r[0] < lx + lw + 4 && Math.abs(ly - r[1]) < 12)) return;
      taken.push([lx, ly, lw]); g.fillStyle = rgba(color, 0.9); g.fillText(label, lx, ly);
    };
    // Session zones, under everything else: sigma bands grey, the usual high blue, the usual low red, the pivot violet.
    if (sh.szones) for (const z of o.szones || []) box2(z.i0, z.i1, z.lo, z.hi, { hod: css("--accent"), lod: down, pivot: violet }[z.kind] || css("--muted"), z.kind === "sigma" ? 0.07 : 0.16, z.label);
    if (sh.zones) for (const z of S.zones) box2(z.from, z.end ?? end, z.lo, z.hi, z.kind === "demand" ? up : down, z.end == null ? 0.15 : 0.05, z.kind === "demand" ? "Demand" : "Supply");
    // Open gaps first, then filled ones newest first, so where labels would collide the one that matters keeps its label.
    if (sh.fvg) for (const f of S.gaps) box2(f.from, end, f.lo, f.hi, violet, 0.13, f.dir > 0 ? "FVG ↑" : "FVG ↓");
    if (sh.fvgPast) for (const f of [...(S.filled || [])].reverse()) box2(f.from, f.end, f.lo, f.hi, violet, 0.07, X(f.from) > half ? (f.dir > 0 ? "FVG ↑ filled" : "FVG ↓ filled") : ""); // no label once its start is scrolled off: they would pile up at the edge
    // Trade boxes: green from entry to target, red from entry to stop, from entry to exit.
    for (const t of o.trades || []) {
      const x0 = X(t.i0), x1 = X(t.i1), ye = Y(t.entry), yt = t.target == null ? ye : Y(t.target), ys = Y(t.stop); // a zone break has no target
      if ([x0, x1, ye, yt, ys].some(v => v == null) || x1 + half < 0) continue; // scrolled off to the left: no label pile at the edge
      const L = x0 - half, W = Math.max(x1 - x0 + 2 * half, 6);
      for (const [y, c, a] of [[yt, up, 0.22], [ys, down, 0.22]]) {
        g.fillStyle = rgba(c, a); g.fillRect(L, Math.min(ye, y), W, Math.abs(y - ye));
        g.strokeStyle = rgba(c, 0.85); g.lineWidth = 1; g.strokeRect(L + .5, Math.min(ye, y) + .5, W - 1, Math.abs(y - ye) - 1);
      }
      g.strokeStyle = css("--fg"); g.lineWidth = 1.5; g.beginPath(); g.moveTo(L, ye); g.lineTo(L + W, ye); g.stroke();
      if (t.exit != null && Y(t.exit) != null) { g.fillStyle = t.win == null ? css("--fg") : t.win ? up : down; g.beginPath(); g.arc(x1, Y(t.exit), 3.5, 0, 7); g.fill(); }
      // A target or stop past the top or bottom of the pane: an arrow at the edge says the box goes on.
      g.fillStyle = css("--fg"); g.font = `600 11px ${mono}`;
      for (const y of [yt, ys]) if (y < 0 || y > paneH) g.fillText(y < 0 ? "▲" : "▼", L + W / 2 - 4, y < 0 ? 12 : paneH - 4);
      g.font = `600 10.5px ${mono}`; const tw = g.measureText(t.label).width + 8, ty = Math.min(Math.max(Math.min(yt, ys) - 4, 16), paneH - 4);
      const lx = Math.max(4, Math.min(L, plotW - tw - 4)); // keep the label inside the chart, across and up and down
      g.fillStyle = rgba(css("--bg"), 0.85); g.fillRect(lx, ty - 12, tw, 15);
      g.fillStyle = t.win == null ? css("--fg") : t.win ? up : down; g.fillText(t.label, lx + 4, ty);
    }
    // Liquidity sweeps: from the swing whose stops were taken to the bar that wicked through and closed back.
    if (sh.sweeps) for (const w of S.sweeps || []) {
      const x0 = X(w.from), x1 = X(w.i), y = Y(w.price), c = css("--warn");
      if ([x0, x1, y].some(v => v == null)) continue;
      g.strokeStyle = c; g.lineWidth = 1.2; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = c; g.beginPath(); g.arc(x1, y, 3, 0, 7); g.fill();
      g.font = `600 10px ${mono}`; g.fillText(`Sweep ${w.dir > 0 ? "↑" : "↓"}`, x1 + 5, y + (w.dir > 0 ? 12 : -5));
    }
    if (sh.bos) for (const b of S.breaks) {
      const x0 = X(b.from), x1 = X(b.i), y = Y(b.price), c = b.dir > 0 ? up : down;
      if ([x0, x1, y].some(v => v == null)) continue;
      g.strokeStyle = c; g.lineWidth = 1.2; g.setLineDash(b.kind === "CHoCH" ? [2, 3] : []);
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = c; g.font = `600 10px ${mono}`; const tw = g.measureText(b.kind).width;
      g.fillText(b.kind, (x0 + x1) / 2 - tw / 2, y + (b.dir > 0 ? -5 : 12));
    }
    g.restore();
    window.TDDrawLayer?.(g); // My Practice: your own drawings (app/practicecoach.js)
  }
  window.bigChartApi = () => C; // the chart, its series and overlay, for the practice drawing tools
  window.bigChartRedraw = () => drawOverlay();
})();
