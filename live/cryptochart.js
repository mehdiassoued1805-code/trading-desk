// The Crypto page's chart (CHART module). Candles, OHLC bars, line, area or Heikin-Ashi; linear or log price scale,
// auto or dragged; indicators you choose, set and colour (on the price or in their own panes, which you can reorder);
// compare with any Binance USDT pair; open interest, funding, liquidations and book depth where Binance publishes them;
// price alerts; drawings (live/cryptodraw.js). Indicators come from scripts/lib/cryptomath.js (served as /cryptomath.js,
// tested in tests/cryptochart.test.js). A refresh only adds bars: zoom, indicators and drawings stay. Read-only.
(() => {
  const { el, nf, px, usd, tUTC, dUTC, note, na, panel, line, C, S, bad, setQ } = CX, PG = CX.page; // PG: the page's settings (crypto or futures)
  const KEY = "td.crypto.chart.v1", TFS = ["1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
  const LVC = { prev: "#9c9ea3", va: "#a99be0", on: "#6aa8ff", or: "#e9a23b", ib: "#4fd1a0" }; // chart level colours by kind
  const closes = b => b.map(x => x.c), up = "rgba(79,209,160,.55)", dn = "rgba(229,85,95,.55)";
  const cpt = v => { if (bad(v)) return "—"; const a = Math.abs(v); return v === 0 ? "0" : a >= 1e9 ? `${nf(v / 1e9, 2)}B` : a >= 1e6 ? `${nf(v / 1e6, 2)}M` : a >= 1e4 ? `${nf(v / 1e3, 1)}K` : a >= 1 ? nf(v, 2) : nf(v, 4); };
  // Value of a [[t, v]] series for each bar: the latest point at or before the bar opens (at = only points inside the bar).
  function byTime(b, s, at) {
    const out = Array(b.length).fill(null); let j = 0;
    for (let i = 0; i < b.length; i++) {
      if (at) { const end = i + 1 < b.length ? b[i + 1].t : Infinity; while (j < s.length && s[j][0] < b[i].t) j++; while (j < s.length && s[j][0] < end) out[i] = s[j++][1]; }
      else { while (j < s.length && s[j][0] <= b[i].t) j++; out[i] = j ? s[j - 1][1] : null; }
    }
    return out;
  }
  const IND = {
    sma: { name: "SMA", main: 1, p: { n: 20 }, color: "#e9a23b", f: (b, p, c) => ({ lines: [{ v: CM.smaN(closes(b), p.n), color: c }] }) },
    ema: { name: "EMA", main: 1, p: { n: 20 }, color: "#6aa8ff", f: (b, p, c) => ({ lines: [{ v: CM.emaN(closes(b), p.n), color: c }] }) },
    bb: { name: "Bollinger", main: 1, p: { n: 20, k: 2 }, color: "#a99be0", f: (b, p, c) => { const x = CM.bollinger(closes(b), p.n, p.k); return { lines: [0, 1, 2].map(j => ({ v: x.map(r => r?.[j] ?? null), color: c, dash: j === 1 ? [] : [3, 3] })) }; } },
    vwap: { name: "VWAP", main: 1, p: {}, color: "#ffffff", f: (b, p, c, d) => (/[smh]$/.test(d.tf) ? { lines: [{ v: CM.vwap(b, PG.vwapKey), color: c, dash: [4, 3] }] } : { off: PG.vwapOff || "VWAP resets at 00:00 UTC: intraday timeframes only" }) },
    ichi: { name: "Ichimoku", main: 1, p: { t: 9, k: 26, b: 52 }, color: "#6aa8ff", f: (b, p, c) => { const I = CM.ichimoku(b, p.t, p.k, p.b, p.k); return { lines: [{ v: I.tenkan, color: c }, { v: I.kijun, color: "#e5555f" }, { v: I.spanA, color: "rgba(79,209,160,.8)", shift: I.shift }, { v: I.spanB, color: "rgba(229,85,95,.8)", shift: I.shift }, { v: closes(b), color: "rgba(169,155,224,.6)", shift: -I.shift }], cloud: [2, 3] }; } },
    vpvr: { name: "Volume profile (visible bars, approx.)", main: 1, p: { rows: 40 }, color: "#e9a23b", f: () => ({ profile: true }) },
    vol: { name: "Volume", p: {}, color: "#9c9ea3", f: b => ({ hist: { v: b.map(x => x.v), col: b.map(x => (x.c >= x.o ? up : dn)) }, zero: true }) },
    rsi: { name: "RSI", p: { n: 14 }, color: "#a99be0", f: (b, p, c) => ({ lines: [{ v: CM.rsi(closes(b), p.n), color: c }], range: [0, 100], levels: [30, 70] }) },
    macd: { name: "MACD", p: { f: 12, s: 26, g: 9 }, color: "#6aa8ff", f: (b, p, c) => { const m = CM.macd(closes(b), p.f, p.s, p.g); return { lines: [{ v: m.macd, color: c }, { v: m.signal, color: "#e9a23b" }], hist: { v: m.hist, col: m.hist.map(x => (x >= 0 ? up : dn)) }, levels: [0] }; } },
    stoch: { name: "Stoch RSI", p: { r: 14, s: 14, k: 3, d: 3 }, color: "#6aa8ff", f: (b, p, c) => { const s = CM.stochRsi(closes(b), p.r, p.s, p.k, p.d); return { lines: [{ v: s.k, color: c }, { v: s.d, color: "#e9a23b" }], range: [0, 100], levels: [20, 80] }; } },
    atr: { name: "ATR", p: { n: 14 }, color: "#e9a23b", f: (b, p, c) => ({ lines: [{ v: CM.atr(b, p.n), color: c }] }) },
    obv: { name: "OBV", p: {}, color: "#6aa8ff", f: (b, p, c) => ({ lines: [{ v: CM.obv(b), color: c }] }) },
    cvd: { name: "CVD (taker buys − sells)", p: {}, color: "#e9a23b", f: (b, p, c) => { let s = 0; return { lines: [{ v: b.map(x => (x.tb == null ? null : (s += 2 * x.tb - x.v))), color: c }], levels: [0] }; } },
    mom: { name: "Momentum", p: { n: 10 }, color: "#4fd1a0", f: (b, p, c) => ({ lines: [{ v: CM.momentum(closes(b), p.n), color: c }], levels: [0] }) },
    oi: { name: "Open interest (USD)", p: {}, color: "#6aa8ff", f: (b, p, c, d) => (Array.isArray(d.oi) ? { lines: [{ v: byTime(b, d.oi), color: c }] } : { off: d.oi?.why || "no open-interest data" }) },
    fund: { name: "Funding rate (%)", p: {}, color: "#e9a23b", f: (b, p, c, d) => { if (!Array.isArray(d.funding)) return { off: d.funding?.why || "no funding data" }; const v = byTime(b, d.funding, true).map(x => (x == null ? null : x * 100)); return { hist: { v, col: v.map(x => (x >= 0 ? up : dn)) }, levels: [0], fmt: x => `${nf(x, 4)}%` }; } },
  };
  const uid = () => Math.random().toString(36).slice(2, 9);
  const mk = (k, extra = {}) => ({ id: uid(), kind: k, on: true, color: IND[k].color, ...IND[k].p, ...extra });
  const DEF = () => ({ type: "candles", log: false, liqs: true, alerts: true, inds: [mk("ema", { n: 20, color: "#e9a23b" }), mk("ema", { n: 50 }), mk("vwap"), mk("vol"), mk("rsi")] });
  const loadCfg = () => { try { const c = { ...DEF(), ...JSON.parse(localStorage.getItem(KEY) || "{}") }; if (!c.inds.every(x => IND[x.kind])) c.inds = DEF().inds; return c; } catch { return DEF(); } }; // drops settings saved in an older shape
  const VIEW = {}; // per symbol|market|tf: { n, off, y } kept while the page is open
  const seen = new Set((() => { try { return JSON.parse(localStorage.getItem("td.crypto.alerts.seen") || "[]"); } catch { return []; } })());
  function heikin(b) { const out = []; b.forEach((x, i) => { const c = (x.o + x.h + x.l + x.c) / 4, o = i ? (out[i - 1].o + out[i - 1].c) / 2 : (x.o + x.c) / 2; out.push({ ...x, o, c, h: Math.max(x.h, o, c), l: Math.min(x.l, o, c) }); }); return out; }
  function toast(text) { const t = el("div", "toast", text); document.body.append(t); setTimeout(() => t.remove(), 9000); try { if (window.Notification?.permission === "granted") new Notification("Crypto alert", { body: text }); } catch {} }
  async function postAlert(body) { const r = await fetch("/crypto/alerts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return r.json(); }

  CX.panels.CHART = (d, root) => {
    const cfg = loadCfg(), st = { d, bars: [], key: null, more: true, loading: false, calc: [], hover: null, mouse: null };
    const saveCfg = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch {} };
    const q = k => S.q.CHART?.[k];
    // ---- controls ----
    const bar1 = el("div", "ctl"), bar2 = el("div", "ctl"), sets = el("details", "chartset"), p = panel(root, "", "s12 chart"), wrap = el("div", "chartwrap"), cv = el("canvas", "c"), alertBox = el("div"), depthBox = el("div");
    root.prepend(bar1, bar2, sets); p.querySelector("h2").remove(); cv.tabIndex = 0; cv.setAttribute("aria-label", "Price chart. Arrow keys pan, plus and minus zoom, Delete removes the selected drawing, Ctrl+Z undoes.");
    const btn = (parent, text, title, on, fn) => { const b = el("button", null, text); b.title = title || ""; if (on != null) b.setAttribute("aria-pressed", String(!!on)); b.onclick = fn; parent.append(b); return b; };
    function controls() {
      bar1.replaceChildren(); if (["spot", "perp"].includes(st.d.market)) { bar1.append(el("small", null, "Market")); for (const [v, t] of [["spot", "Spot"], ["perp", "Perpetual"]]) btn(bar1, t, null, st.d.market === v, () => setQ("market", v)); }
      bar1.append(el("small", null, "Timeframe")); for (const tf of st.d.tfs || TFS) btn(bar1, tf, tf.endsWith("s") ? (st.d.market === "perp" ? "built from the desk's trade stream (since it started, 2 h kept)" : "from Binance spot 1-second candles") : "", st.d.tf === tf, () => setQ("tf", tf));
      bar2.replaceChildren(el("small", null, "Type")); for (const [v, t] of [["candles", "Candles"], ["ohlc", "OHLC"], ["line", "Line"], ["area", "Area"], ["heikin", "Heikin-Ashi"]]) btn(bar2, t, null, cfg.type === v, () => { cfg.type = v; saveCfg(); compute(); controls(); draw(); });
      bar2.append(el("small", null, "Scale")); btn(bar2, "Log", "logarithmic price scale", cfg.log, () => { cfg.log = !cfg.log; saveCfg(); controls(); draw(); }); btn(bar2, "Auto", "fit prices to the visible bars (drag the price axis to set it yourself)", !view().y, () => { view().y = null; controls(); draw(); });
      bar2.append(el("small", null, "Show")); if (st.d.levels) btn(bar2, "Levels", "prior session, overnight range, opening range and initial balance", cfg.levels !== false, () => { cfg.levels = cfg.levels === false; saveCfg(); controls(); draw(); });
      if (st.d.liqs) btn(bar2, "Liquidations", "Binance forced orders seen by the desk's stream (the largest per symbol per second)", cfg.liqs, () => { cfg.liqs = !cfg.liqs; saveCfg(); controls(); draw(); }); if (st.d.alerts) btn(bar2, "Alerts", "price alert lines", cfg.alerts, () => { cfg.alerts = !cfg.alerts; saveCfg(); controls(); draw(); });
      bar2.append(el("small", null, "Compare")); const ci = el("input"); ci.placeholder = PG.cmpHint || "e.g. ETHUSDT"; ci.size = 10; ci.value = q("cmp") || ""; ci.onkeydown = e => { if (e.key === "Enter") { const v = ci.value.trim().toUpperCase(); if (!v || (PG.cmpRe || /^[A-Z0-9]{2,15}USDT$/).test(v)) setQ("cmp", v); else ci.value = ""; } }; bar2.append(ci);
      if (q("cmp")) btn(bar2, "×", "stop comparing", null, () => setQ("cmp", ""));
      bar2.append(el("small", null, "")); btn(bar2, "Fullscreen", "F also toggles it", null, full);
    }
    function settings() {
      const open = sets.open; sets.replaceChildren(el("summary", null, `Indicators (${cfg.inds.filter(x => x.on).length} on) · settings, colours, order`)); sets.open = open;
      cfg.inds.forEach((x, i) => {
        const r = el("div", "ind"), D = IND[x.kind], cb = el("input"); cb.type = "checkbox"; cb.checked = x.on; cb.onchange = () => { x.on = cb.checked; changed(); }; r.append(cb, el("b", null, D.name), el("small", "faint", D.main ? "price" : "own pane"));
        for (const k of Object.keys(D.p)) { const lab = el("label", null, `${k} `), n = el("input"); n.type = "number"; n.min = k === "k" && x.kind === "bb" ? "0.5" : "1"; n.step = k === "k" && x.kind === "bb" ? "0.5" : "1"; n.max = "500"; n.value = x[k]; n.onchange = () => { const v = +n.value; if (v > 0 && v <= 500) { x[k] = v; changed(); } else n.value = x[k]; }; lab.append(n); r.append(lab); }
        const col = el("input"); col.type = "color"; col.value = /^#[0-9a-f]{6}$/i.test(x.color) ? x.color : "#e9a23b"; col.oninput = () => { x.color = col.value; changed(); }; r.append(col);
        btn(r, "↑", "move up (pane order)", null, () => { if (i) { cfg.inds.splice(i - 1, 0, cfg.inds.splice(i, 1)[0]); changed(); } }); btn(r, "↓", "move down", null, () => { if (i < cfg.inds.length - 1) { cfg.inds.splice(i + 1, 0, cfg.inds.splice(i, 1)[0]); changed(); } }); btn(r, "×", "remove", null, () => { cfg.inds.splice(i, 1); changed(); });
        sets.append(r);
      });
      const add = el("div", "ind"), sel = el("select"); for (const [k, D] of Object.entries(IND)) { const o = el("option", null, `${D.name}${D.main ? "" : " (pane)"}`); o.value = k; sel.append(o); }
      add.append(sel); btn(add, "Add", null, null, () => { cfg.inds.push(mk(sel.value)); changed(); }); btn(add, "Reset to default", null, null, () => { cfg.inds = DEF().inds; changed(); }); sets.append(add);
    }
    function changed() { saveCfg(); compute(); settings(); layout(); draw(); }
    // ---- data ----
    const view = () => (VIEW[st.key] ||= { n: Math.min(150, st.bars.length || 150), off: 0, y: null });
    const shown = () => (cfg.type === "heikin" ? st.ha : st.bars);
    function compute() {
      st.ha = heikin(st.bars);
      st.calc = cfg.inds.filter(x => x.on).map(x => { try { return { x, D: IND[x.kind], r: IND[x.kind].f(st.bars, x, x.color, st.d) }; } catch (e) { return { x, D: IND[x.kind], r: { off: e.message } }; } });
      st.panes = st.calc.filter(c => !c.D.main && !c.r.off);
      st.cmp = st.d.cmp?.bars ? new Map(st.d.cmp.bars) : null;
    }
    function take(nd, older) {
      const key = `${nd.sym}|${nd.market}|${nd.tf}`;
      if (older) { const first = st.bars[0]?.t ?? Infinity, add = nd.bars.filter(b => b.t < first); if (!add.length) st.more = false; st.bars = [...add, ...st.bars]; if (nd.cmp?.bars && st.d.cmp?.bars) st.d.cmp.bars = [...nd.cmp.bars.filter(b => b[0] < (st.d.cmp.bars[0]?.[0] ?? Infinity)), ...st.d.cmp.bars]; }
      else if (key !== st.key) { st.key = key; st.bars = nd.bars; st.more = true; st.d = nd; }
      else { const f = nd.bars[0]?.t ?? Infinity, cb = st.d.cmp?.bars; st.bars = [...st.bars.filter(b => b.t < f), ...nd.bars]; st.d = nd; if (cb && nd.cmp?.bars) { const cf = nd.cmp.bars[0]?.[0] ?? Infinity; nd.cmp.bars = [...cb.filter(b => b[0] < cf), ...nd.cmp.bars]; } }
      compute();
    }
    async function older() {
      if (st.loading || !st.more || !st.bars.length) return; st.loading = true;
      try { const qs = new URLSearchParams({ m: "CHART", sym: S.sym, tf: st.d.tf, market: st.d.market, end: String(st.bars[0].t), ...(q("cmp") ? { cmp: q("cmp") } : {}) }); const nd = await (await fetch(`${PG.api}?${qs}`)).json(); if (nd.bars && `${nd.sym}|${nd.market}|${nd.tf}` === st.key) { take(nd, true); draw(); } else st.more = false; }
      catch { st.more = false; } finally { st.loading = false; }
    }
    // ---- geometry ----
    const R = 74, BT = 20, PH = 92;
    const G = { w: 600, mainH: 420, dpr: 1 };
    function layout() {
      const fs = document.fullscreenElement === p, w = wrap.clientWidth - 40 || 600, panes = st.panes?.length || 0;
      G.w = w; G.mainH = fs ? Math.max(260, innerHeight - 90 - panes * PH - BT) : 420; G.dpr = devicePixelRatio || 1;
      const h = G.mainH + panes * PH + BT; cv.style.height = `${h}px`; cv.style.width = `${w}px`; cv.width = Math.round(w * G.dpr); cv.height = Math.round(h * G.dpr); G.h = h;
    }
    const W = () => G.w - R;
    function frame() {
      const b = shown(), v = view(), n = Math.max(10, v.n), start = b.length - v.off - n, bw = W() / n, X = i => (i - start + 0.5) * bw, I = x => start + x / bw - 0.5;
      let lo, hi;
      if (v.y) [lo, hi] = v.y;
      else { const vis = b.slice(Math.max(0, Math.floor(start)), Math.max(0, Math.ceil(start + n))); lo = Math.min(...vis.map(x => x.l)); hi = Math.max(...vis.map(x => x.h)); if (!isFinite(lo)) { lo = b.at(-1)?.l ?? 0; hi = b.at(-1)?.h ?? 1; } const pad = (hi - lo) * 0.07 || hi * 0.001 || 1; lo -= pad; hi += pad; }
      const log = cfg.log && lo > 0, f = log ? Math.log : x => x, inv = log ? Math.exp : x => x, T = 8, MH = G.mainH - 4;
      const Y = pr => T + (1 - (f(pr) - f(lo)) / (f(hi) - f(lo) || 1)) * (MH - T), P = y => inv(f(lo) + (1 - (y - T) / (MH - T)) * (f(hi) - f(lo)));
      return { b, n, start, bw, X, I, lo, hi, Y, P, log };
    }
    const step = () => { const b = st.bars; return b.length > 1 ? b.at(-1).t - b.at(-2).t || 60000 : 60000; };
    function tOf(i) { const b = st.bars; if (!b.length) return Date.now(); const k = Math.floor(i); if (k >= 0 && k < b.length - 1) return b[k].t + (i - k) * (b[k + 1].t - b[k].t); if (k < 0) return b[0].t + i * step(); return b.at(-1).t + (i - b.length + 1) * step(); }
    function iOf(t) { const b = st.bars; if (!b.length) return 0; if (t <= b[0].t) return (t - b[0].t) / step(); if (t >= b.at(-1).t) return b.length - 1 + (t - b.at(-1).t) / step(); let a = 0, z = b.length - 1; while (z - a > 1) { const m = (a + z) >> 1; if (b[m].t <= t) a = m; else z = m; } return a + (t - b[a].t) / (b[z].t - b[a].t || 1); }
    // ---- drawing ----
    let F = null;
    function draw() {
      const g = cv.getContext("2d"); g.setTransform(G.dpr, 0, 0, G.dpr, 0, 0); g.clearRect(0, 0, G.w, G.h); g.font = "11px Inter, sans-serif"; g.lineWidth = 1;
      if (!st.bars.length) { g.fillStyle = C.faint; g.fillText(st.d.note || "No bars yet.", 10, 24); return; }
      F = frame(); const { b, start, n, bw, X, Y, lo, hi } = F, i0 = Math.max(0, Math.floor(start)), i1 = Math.min(b.length, Math.ceil(start + n) + 1), MW = W();
      if (start < 30 && st.more) older();
      // grid and price axis
      g.strokeStyle = C.line; g.fillStyle = C.faint; g.textAlign = "left";
      const ticks = 7; for (let k = 0; k <= ticks; k++) { const y = 8 + (G.mainH - 12) * k / ticks, pr = F.P(y); g.beginPath(); g.moveTo(0, y); g.lineTo(MW, y); g.stroke(); g.fillText(px(pr), MW + 6, y + 4); }
      timeAxis(g);
      g.save(); g.beginPath(); g.rect(0, 0, MW, G.mainH); g.clip();
      // overlays under price: cloud and profile
      for (const c of st.calc) if (c.D.main && c.r.cloud) cloud(g, c.r);
      for (const c of st.calc) if (c.D.main && c.r.profile) profile(g, c.x);
      // price
      const t = cfg.type;
      if (t === "line" || t === "area") { g.beginPath(); for (let i = i0; i < i1; i++) (i === i0 ? g.moveTo : g.lineTo).call(g, X(i), Y(b[i].c)); g.strokeStyle = C.accent; g.lineWidth = 1.6; g.stroke(); if (t === "area") { g.lineTo(X(i1 - 1), G.mainH); g.lineTo(X(i0), G.mainH); g.closePath(); const gr = g.createLinearGradient(0, 0, 0, G.mainH); gr.addColorStop(0, "rgba(233,162,59,.35)"); gr.addColorStop(1, "rgba(233,162,59,0)"); g.fillStyle = gr; g.fill(); } g.lineWidth = 1; }
      else for (let i = i0; i < i1; i++) { const x = b[i], cx = X(i), u = x.c >= x.o, bodyW = Math.max(1, bw * 0.7); g.strokeStyle = g.fillStyle = u ? C.up : C.down; g.globalAlpha = x.open ? 0.5 : 1; g.beginPath(); g.moveTo(cx, Y(x.h)); g.lineTo(cx, Y(x.l));
        if (t === "ohlc") { g.moveTo(cx - bodyW / 2, Y(x.o)); g.lineTo(cx, Y(x.o)); g.moveTo(cx, Y(x.c)); g.lineTo(cx + bodyW / 2, Y(x.c)); g.stroke(); }
        else { g.stroke(); g.fillRect(cx - bodyW / 2, Math.min(Y(x.o), Y(x.c)), bodyW, Math.max(1, Math.abs(Y(x.o) - Y(x.c)))); } g.globalAlpha = 1; }
      // indicator lines on the price
      for (const c of st.calc) if (c.D.main && c.r.lines) for (const l of c.r.lines) series(g, l, Y, i0, i1, X);
      if (cfg.levels !== false) for (const L of st.d.levels || []) { const y = Y(L.p); if (y < 0 || y > G.mainH) continue; g.strokeStyle = g.fillStyle = LVC[L.kind] || C.muted; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(0, y); g.lineTo(MW, y); g.stroke(); g.setLineDash([]); g.textAlign = "right"; g.fillText(`${L.label} ${px(L.p)}`, MW - 4, y - 3); g.textAlign = "left"; }
      if (st.cmp) compare(g);
      if (cfg.liqs && st.d.liqs) for (const L of st.d.liqs) { const i = iOf(L.t); if (i < start - 1 || i > start + n) continue; const r = Math.min(9, 2 + Math.sqrt(L.usd / 2e4)); g.fillStyle = L.side === "long" ? "rgba(229,85,95,.8)" : "rgba(79,209,160,.8)"; g.beginPath(); g.arc(X(i), Y(L.price), r, 0, 7); g.fill(); }
      try { CX.drawTools?.render(g); } catch (e) { console.error("drawing layer:", e); } // a drawing bug must not blank the chart
      g.restore();
      if (cfg.alerts) for (const a of st.d.alerts || []) { const y = Y(a.price); if (y < 0 || y > G.mainH) continue; g.strokeStyle = a.hit ? C.faint : C.accent; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(0, y); g.lineTo(MW, y); g.stroke(); g.setLineDash([]); g.fillStyle = a.hit ? "#2a2b2f" : C.accent; g.fillRect(MW, y - 8, R, 16); g.fillStyle = a.hit ? C.muted : "#000"; g.fillText(`${a.hit ? "hit" : "alert"} ${px(a.price)}`, MW + 3, y + 4); }
      // last price and the time left in the forming bar
      const last = st.bars.at(-1), ly = Y(last.c); g.strokeStyle = last.c >= last.o ? C.up : C.down; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, ly); g.lineTo(MW, ly); g.stroke(); g.setLineDash([]);
      g.fillStyle = last.c >= last.o ? C.up : C.down; g.fillRect(MW, ly - 9, R, last.open ? 30 : 18); g.fillStyle = "#000"; g.fillText(px(last.c), MW + 4, ly + 4);
      if (last.open) { const s = Math.max(0, Math.round((last.t + step() - Date.now()) / 1000)); g.fillText(s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`, MW + 4, ly + 17); }
      panes(g, i0, i1);
      crosshair(g); legend(g);
    }
    function series(g, l, Y, i0, i1, X, sh = l.shift || 0) { g.strokeStyle = l.color; g.lineWidth = l.w || 1.3; g.setLineDash(l.dash || []); g.beginPath(); let on = false; for (let i = Math.max(0, i0 - Math.max(0, sh)); i < Math.min(l.v.length, i1 - Math.min(0, sh)); i++) { const v = l.v[i]; if (v == null) { on = false; continue; } const x = X(i + sh), y = Y(v); on ? g.lineTo(x, y) : g.moveTo(x, y); on = true; } g.stroke(); g.setLineDash([]); g.lineWidth = 1; }
    function cloud(g, r) { const { X, Y, start, n } = F, a = r.lines[r.cloud[0]], z = r.lines[r.cloud[1]], sh = a.shift || 0; for (let i = Math.max(1, Math.floor(start - sh) - 1); i < Math.min(a.v.length, start + n - sh + 1); i++) { const a0 = a.v[i - 1], a1 = a.v[i], z0 = z.v[i - 1], z1 = z.v[i]; if ([a0, a1, z0, z1].some(v => v == null)) continue; g.fillStyle = a1 >= z1 ? "rgba(79,209,160,.10)" : "rgba(229,85,95,.10)"; g.beginPath(); g.moveTo(X(i - 1 + sh), Y(a0)); g.lineTo(X(i + sh), Y(a1)); g.lineTo(X(i + sh), Y(z1)); g.lineTo(X(i - 1 + sh), Y(z0)); g.closePath(); g.fill(); } }
    function profile(g, x) { const { b, start, n, Y } = F, vis = b.slice(Math.max(0, Math.floor(start)), Math.ceil(start + n)), pr = CM.candleProfile(vis, x.rows || 40); if (!pr) return; const m = Math.max(...pr.v), poc = pr.v.indexOf(m), MW = W(); pr.v.forEach((v, j) => { const y0 = Y(pr.lo + j * pr.step), y1 = Y(pr.lo + (j + 1) * pr.step), len = v / m * MW * 0.22; g.fillStyle = j === poc ? "rgba(233,162,59,.45)" : "rgba(233,162,59,.16)"; g.fillRect(MW - len, Math.min(y0, y1) + 0.5, len, Math.max(1, Math.abs(y1 - y0) - 1)); }); }
    function compare(g) {
      const { b, start, n, X, Y } = F, i0 = Math.max(0, Math.ceil(start)); let base = null, cb = null;
      for (let i = i0; i < b.length && i < start + n; i++) { const c = st.cmp.get(st.bars[i].t); if (c != null) { base = st.bars[i].c; cb = c; break; } }
      if (base == null) return; g.strokeStyle = "#ff8fd8"; g.lineWidth = 1.4; g.beginPath(); let on = false;
      for (let i = i0; i < Math.min(b.length, start + n + 1); i++) { const c = st.cmp.get(st.bars[i].t); if (c == null) { on = false; continue; } const y = Y(base * c / cb); on ? g.lineTo(X(i), y) : g.moveTo(X(i), y); on = true; }
      g.stroke(); g.lineWidth = 1; st.cmpBase = { base, cb };
    }
    function panes(g, i0, i1) {
      const { X } = F, MW = W();
      st.panes.forEach((c, k) => {
        const top = G.mainH + k * PH, h = PH - 6, vals = []; for (const l of c.r.lines || []) for (let i = i0; i < i1; i++) if (l.v[i] != null) vals.push(l.v[i]); if (c.r.hist) for (let i = i0; i < i1; i++) if (c.r.hist.v[i] != null) vals.push(c.r.hist.v[i]);
        let [a, z] = c.r.range || [Math.min(...vals), Math.max(...vals)]; if (c.r.zero || c.r.hist) { a = Math.min(a, 0); z = Math.max(z, 0); } if (!isFinite(a)) { a = 0; z = 1; } if (a === z) { a -= 1; z += 1; }
        const SY = v => top + 4 + (1 - (v - a) / (z - a)) * (h - 4); c.SY = SY; c.top = top;
        g.strokeStyle = "rgba(255,255,255,.14)"; g.beginPath(); g.moveTo(0, top); g.lineTo(G.w, top); g.stroke();
        for (const lv of c.r.levels || []) { g.strokeStyle = C.line; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, SY(lv)); g.lineTo(MW, SY(lv)); g.stroke(); g.setLineDash([]); }
        g.save(); g.beginPath(); g.rect(0, top, MW, h + 4); g.clip();
        if (c.r.hist) for (let i = i0; i < i1; i++) { const v = c.r.hist.v[i]; if (v == null) continue; g.fillStyle = c.r.hist.col[i]; const y0 = SY(0), y1 = SY(v); g.fillRect(X(i) - F.bw * 0.35, Math.min(y0, y1), Math.max(1, F.bw * 0.7), Math.max(1, Math.abs(y1 - y0))); }
        for (const l of c.r.lines || []) series(g, l, SY, i0, i1, X);
        g.restore();
        g.fillStyle = C.faint; g.fillText((c.r.fmt || cpt)(z), MW + 6, top + 12); g.fillText((c.r.fmt || cpt)(a), MW + 6, top + h);
      });
    }
    function timeAxis(g) {
      // Labels land on round UTC times (every 15 min, 4 h, 1 day, month...) about 110 px apart.
      const { start, n, bw, X } = F, b = st.bars, y = G.h - 6, want = 110 / bw * step(), M1 = 6e4, H1 = 36e5, D1 = 864e5;
      const nice = [1e3, 2e3, 5e3, 1e4, 15e3, 3e4, M1, 2 * M1, 5 * M1, 10 * M1, 15 * M1, 30 * M1, H1, 2 * H1, 3 * H1, 4 * H1, 6 * H1, 12 * H1, D1, 2 * D1, 7 * D1, 14 * D1].find(x => x >= want), months = Math.ceil(want / (30 * D1));
      const key = t => (nice ? Math.floor(t / nice) : Math.floor((new Date(t).getUTCFullYear() * 12 + new Date(t).getUTCMonth()) / months));
      const fmt = t => (t % D1 === 0 ? (nice && nice < D1 ? dUTC(t).slice(5, 10) : dUTC(t).slice(0, 10)) : nice < M1 ? tUTC(t) : tUTC(t).slice(0, 5));
      g.fillStyle = C.faint; g.textAlign = "center";
      for (let i = Math.max(1, Math.floor(start)); i < Math.min(b.length, start + n); i++) { if (key(b[i].t) === key(b[i - 1].t)) continue; const x = X(i); if (x < 20 || x > W() - 30) continue; g.strokeStyle = "rgba(255,255,255,.04)"; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, G.h - BT); g.stroke(); g.fillText(fmt(b[i].t), x, y); }
      g.textAlign = "left";
    }
    function idxAt(x) { return Math.round(F.I(x)); }
    function crosshair(g) {
      const m = st.mouse; if (!m || m.x > W()) return; const i = idxAt(m.x), x = F.X(i), MW = W();
      g.strokeStyle = "rgba(255,255,255,.28)"; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, G.h - BT); if (m.y < G.mainH) { g.moveTo(0, m.y); g.lineTo(MW, m.y); } g.stroke(); g.setLineDash([]);
      if (m.y < G.mainH) { g.fillStyle = "#33353b"; g.fillRect(MW, m.y - 9, R, 18); g.fillStyle = C.fg; g.fillText(px(F.P(m.y)), MW + 4, m.y + 4); }
      const tl = /[dwM]$/.test(st.d.tf) ? dUTC(tOf(i)).slice(0, 10) : `${dUTC(tOf(i)).slice(5)}${/s$/.test(st.d.tf) ? tUTC(tOf(i)).slice(5) : ""}`; g.fillStyle = "#33353b"; const tw = g.measureText(tl).width + 10; g.fillRect(x - tw / 2, G.h - BT + 2, tw, 16); g.fillStyle = C.fg; g.textAlign = "center"; g.fillText(tl, x, G.h - 6); g.textAlign = "left";
    }
    function legend(g) {
      const b = shown(), i = st.mouse && st.mouse.x <= W() ? Math.min(b.length - 1, Math.max(0, idxAt(st.mouse.x))) : b.length - 1, x = b[i]; if (!x) return;
      const prev = b[i - 1], chg = prev ? (x.c / prev.c - 1) * 100 : null, sym = PG.short(S.sym);
      const parts = [[`${sym} · ${st.d.market} · ${st.d.tf}${cfg.type === "heikin" ? " · Heikin-Ashi" : ""}   `, C.fg], [`O ${px(x.o)}  H ${px(x.h)}  L ${px(x.l)}  C ${px(x.c)}  `, x.c >= x.o ? C.up : C.down], [chg == null ? "" : `${chg >= 0 ? "+" : ""}${nf(chg, 2)}%  `, chg >= 0 ? C.up : C.down], [`V ${cpt(st.bars[i]?.v)}${x.open ? "  forming" : ""}`, C.muted]];
      g.fillStyle = "rgba(12,13,15,.35)"; g.fillRect(4, 4, Math.min(W() - 8, 640), 18 + 14 * st.calc.filter(c => c.D.main).length + (st.cmp ? 14 : 0));
      let cx = 8; for (const [t, col] of parts) { g.fillStyle = col; g.fillText(t, cx, 17); cx += g.measureText(t).width; }
      let y = 31;
      for (const c of st.calc.filter(c => c.D.main)) { g.fillStyle = c.x.color; const ps = Object.keys(c.D.p).map(k => c.x[k]).join(" "); g.fillText(`${c.D.name} ${ps}${c.r.off ? ` — ${c.r.off}` : c.r.lines ? "  " + c.r.lines.slice(0, 3).map(l => px(l.v[i - (l.shift || 0)])).join("  ") : ""}`, 8, y); y += 14; }
      if (st.cmp && st.cmpBase) { const cv2 = st.cmp.get(st.bars[i]?.t); g.fillStyle = "#ff8fd8"; g.fillText(`${st.d.cmp.sym}  ${px(cv2)}  ${cv2 != null ? `${nf((cv2 / st.cmpBase.cb - 1) * 100, 2)}% vs ${nf((st.bars[i].c / st.cmpBase.base - 1) * 100, 2)}% (${sym}) since the first visible bar` : ""}`, 8, y); }
      for (const c of st.panes) { const vs = c.r.lines ? c.r.lines.map(l => (c.r.fmt || cpt)(l.v[i])).join("  ") : (c.r.fmt || cpt)(c.r.hist.v[i]); g.fillStyle = c.x.color; g.fillText(`${c.D.name} ${Object.keys(c.D.p).map(k => c.x[k]).join(" ")}  ${vs}`, 6, c.top + 13); }
    }
    // ---- interaction ----
    const pos = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    let drag = null;
    const host = { sym: () => S.sym, pt: (x, y, snap) => { let i = F.I(x), p = F.P(y); if (snap) { const k = Math.round(i), b = shown()[k]; if (b) { const z = [b.o, b.h, b.l, b.c].reduce((a, q) => (Math.abs(F.Y(q) - y) < Math.abs(F.Y(a) - y) ? q : a)); if (Math.abs(F.Y(z) - y) < 14) { i = k; p = z; } } /* weak magnet: only near a price */ } return { t: Math.round(tOf(i)), p: +p.toPrecision(8) }; }, xy: pt => [F.X(iOf(pt.t)), F.Y(pt.p)], W, mainH: () => G.mainH, redraw: () => draw(), alert: async price => { if (!st.d.alerts) return toast("Price alerts work on the Crypto page only."); const r = await postAlert({ action: "add", sym: S.sym, price }); if (r.error) toast(`Alert not set: ${r.error}`); else { toast(`Alert set: ${S.sym.replace("USDT", "")} ${r.alert.dir} ${px(price)}`); try { if (window.Notification?.permission === "default") Notification.requestPermission(); } catch {} (st.d.alerts ||= []).push(r.alert); alerts(); draw(); } } };
    CX.drawTools = CX.Draw ? CX.Draw(host) : null;
    cv.onpointerdown = e => { cv.focus(); if (!F) return; const m = pos(e); if (m.x > W() && m.y < G.mainH) { drag = { axis: true, y: m.y, v: [F.lo, F.hi] }; return cv.setPointerCapture(e.pointerId); } if (m.y < G.mainH && CX.drawTools?.down(e, m.x, m.y)) { cv.setPointerCapture(e.pointerId); return draw(); } drag = { x: m.x, y: m.y, off: view().off, v: view().y && [...view().y] }; cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = e => {
      const m = pos(e); st.mouse = m; const v = view();
      if (drag?.axis) { const k = Math.exp((m.y - drag.y) / 120), mid = (drag.v[0] + drag.v[1]) / 2, half = (drag.v[1] - drag.v[0]) / 2 * k; v.y = [mid - half, mid + half]; controls(); }
      else if (drag) { v.off = Math.round(Math.max(-Math.round(v.n * 0.5), Math.min(st.bars.length - 10, drag.off + (m.x - drag.x) / F.bw))); if (drag.v) { const d = F.P(drag.y) - F.P(m.y); v.y = [drag.v[0] + d, drag.v[1] + d]; } }
      else if (CX.drawTools?.move(e, m.x, m.y)) { /* drawing preview */ }
      cv.style.cursor = m.x > W() ? "ns-resize" : CX.drawTools?.cursor(m.x, m.y) || "crosshair"; draw();
    };
    cv.onpointerup = e => { const m = pos(e); if (!drag) CX.drawTools?.up(e, m.x, m.y); drag = null; draw(); };
    cv.onpointerleave = () => { st.mouse = null; draw(); };
    cv.onwheel = e => { e.preventDefault(); const m = pos(e), v = view(); if (m.x > W()) { const k = e.deltaY > 0 ? 1.1 : 0.9, mid = (F.lo + F.hi) / 2, half = (F.hi - F.lo) / 2 * k; v.y = [mid - half, mid + half]; controls(); return draw(); } const keep = F.I(m.x), n = Math.round(Math.min(Math.max(st.bars.length, 50) * 1.2, Math.max(12, v.n * (e.deltaY > 0 ? 1.12 : 0.89)))), bw = W() / n; v.n = n; v.off = Math.round(Math.max(-Math.round(n * 0.5), st.bars.length - n - (keep + 0.5 - m.x / bw))); draw(); };
    cv.ondblclick = e => { const m = pos(e), v = view(); if (m.x > W()) { v.y = null; controls(); return draw(); } if (CX.drawTools?.dbl(m.x, m.y)) return draw(); v.n = Math.min(150, st.bars.length); v.off = 0; v.y = null; controls(); draw(); };
    cv.onkeydown = e => { const v = view(); if (CX.drawTools?.key(e)) { e.preventDefault(); return draw(); } if (e.key === "ArrowLeft" || e.key === "ArrowRight") { v.off = Math.max(-20, v.off + (e.key === "ArrowLeft" ? 1 : -1) * Math.max(1, Math.round(v.n / 20))); } else if (e.key === "+" || e.key === "=" || e.key === "-") { v.n = Math.max(12, Math.round(v.n * (e.key === "-" ? 1.15 : 0.87))); } else if (e.key === "f" || e.key === "F") full(); else return; e.preventDefault(); draw(); };
    function full() { if (document.fullscreenElement) document.exitFullscreen(); else p.requestFullscreen?.().catch(() => {}); }
    document.onfullscreenchange = () => { layout(); draw(); };
    // ---- below the chart: alerts and depth ----
    function alerts() {
      if (!st.d.alerts) return alertBox.replaceChildren();
      const list = st.d.alerts, box = el("div"); box.append(el("h3", null, "Price alerts"));
      for (const a of list.filter(a => a.hit && !seen.has(a.id))) { seen.add(a.id); toast(`${a.sym.replace("USDT", "")} traded ${a.dir === "above" ? "at or above" : "at or below"} ${px(a.price)} (${px(a.hitPrice)} at ${tUTC(a.hit)} UTC)${a.note ? ` — ${a.note}` : ""}`); }
      try { localStorage.setItem("td.crypto.alerts.seen", JSON.stringify([...seen].slice(-300))); } catch {}
      if (!list.length) box.append(el("p", "note", "None. Pick the bell tool on the left and click a price, or type one: "));
      for (const a of list) { const r = el("div", "alertrow"); r.append(el("span", a.hit ? "faint" : "warn", `${a.dir} ${px(a.price)}`), el("span", "faint", a.hit ? `hit ${dUTC(a.hit)} UTC at ${px(a.hitPrice)}` : `set ${dUTC(a.at)} UTC at ${px(a.from)}`)); btn(r, "×", "delete this alert", null, async () => { await postAlert({ action: "del", id: a.id }); st.d.alerts = list.filter(x => x.id !== a.id); alerts(); draw(); }); box.append(r); }
      const form = el("div", "alertrow"), inp = el("input"); inp.type = "number"; inp.step = "any"; inp.placeholder = "price"; form.append(inp); btn(form, "Add alert", "rings once when the perpetual trades through this price", null, () => { const v = +inp.value; if (v > 0) host.alert(v); }); if (list.some(a => a.hit)) btn(form, "Clear hit", null, null, async () => { await postAlert({ action: "clear", sym: S.sym }); st.d.alerts = list.filter(a => !a.hit); alerts(); draw(); }); box.append(form);
      box.append(el("p", "note", "Checked every 2 s on the server against the Binance perpetual's trades (so a wick counts), while the desk runs. A toast and a browser notification tell you here; nothing is ordered."));
      alertBox.replaceChildren(box);
    }
    function depth() {
      if (!("depth" in st.d)) return depthBox.replaceChildren();
      const dd = st.d.depth; depthBox.replaceChildren(el("h3", null, "Order book depth ±1% (Binance perpetual)"));
      if (!dd) return note(depthBox, "No book sampled yet (the desk samples it every 10 s).");
      line(depthBox, [{ pts: [...dd.bids].reverse(), color: C.up, label: "bids $" }, { pts: dd.asks, color: C.down, label: "asks $" }], { h: 150, xfmt: px, yfmt: usd });
      note(depthBox, `Cumulative notional from the mid outward; sampled ${tUTC(dd.t)} UTC. A wall can be pulled before it trades.`);
    }
    // ---- assemble ----
    const tools = CX.drawTools?.toolbar || el("div");
    wrap.append(tools, cv); p.append(wrap); const under = el("div", "under"); under.append(alertBox, depthBox); root.append(under);
    const foot = el("p", "note"); root.append(foot);
    function footer() { foot.textContent = [st.d.note, "Exchange candles in UTC; a forming candle is drawn faint. Indicators use only past bars; Ichimoku's spans are drawn 26 bars ahead and its lagging line 26 back, as defined. The volume profile spreads each bar's volume evenly over its range (an approximation). Drag to pan (older bars load as you go), wheel to zoom, drag or wheel the price axis to scale, double-click it for auto."].filter(Boolean).join(" "); }
    take(d); controls(); settings(); layout(); draw(); alerts(); depth(); footer();
    addEventListener("resize", () => { if (cv.isConnected) { layout(); draw(); } });
    CX.live ||= {};
    CX.live.CHART = { update(nd) { if (!cv.isConnected) return false; take(nd); controls(); alerts(); depth(); footer(); layout(); draw(); return true; } };
  };
})();
