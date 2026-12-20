// Chart Analysis view: one ticker's chart read by the indicators, the
// Strategy Lab's methods and the Time Machine. Replay uses the fetched Yahoo
// bars; Live reads Liquid's candles through the viewer's liquid connector
// (read-only market data tools only — this page never places orders).
(function () {
  const TD = window.TD, App = window.TDApp;
  const $ = id => document.getElementById(id);
  const el = App.el;
  const UNIVERSE = App.UNIVERSE;
  const LIVE_SYMBOLS = ["xyz:NVDA", "xyz:AAPL", "xyz:AMD", "xyz:SP500", "xyz:XYZ100", "xyz:JP225", "BTC", "ETH", "SOL", "xyz:GOLD", "xyz:SILVER", "xyz:PLATINUM", "xyz:COPPER", "xyz:CL", "xyz:BRENTOIL", "xyz:NATGAS", "xyz:EUR", "xyz:JPY"];
  const TAGS = { crabel_orb: "CR", raschke_holy_grail: "HG", turtle_soup: "TS", aziz_abcd: "AB", shannon_vwap: "VW", cameron_micro_pullback: "MP", tjr_sweep_fvg: "TJ" };
  const A = {
    src: "replay", ticker: "NVDA", date: null, asof: null, overlays: new Set(["vwap", "ema9", "ema20"]), strats: new Set(TD.STRATEGIES.map(s => s.id)),
    symbol: "xyz:NVDA", interval: "5m", live: null, liveErr: null, unwatch: null, unwatchInd: null, liqInd: null, liqIndErr: null,
    news: null, earnings: null, newsErr: null, earnErr: null, backtest: null, selected: null, tm: null, mcp: undefined, view: null,
    type: "candles", show: new Set(["swings", "bos", "sweeps", "zones", "fvg", "fvgPast", "levels", "va", "trades", "szones", "ztrades"]), win: null,
    subs: new Set(["vol", "rsi", "macd"]), rtSymbol: "NVDA", rtTf: "5m", rt: null, rtErr: null, rtTimer: null, rtSession: "us", trades: null,
  };
  const SUBS = [["vol", "Volume"], ["rsi", "RSI 14"], ["macd", "MACD 12,26,9"]];
  const TYPES = [["candles", "Candles"], ["heikin", "Heikin-Ashi"], ["ohlc", "OHLC bars"], ["line", "Line"], ["area", "Area"]];
  const MARKS = [["swings", "Swings HH/HL/LH/LL"], ["bos", "BOS / CHoCH"], ["sweeps", "Liquidity sweeps"], ["zones", "Supply & demand"], ["fvg", "Fair value gaps"], ["fvgPast", "Past FVGs (filled)"], ["levels", "Key levels"], ["va", "Value area"], ["trades", "Desk trades"], ["szones", "Session zones"], ["ztrades", "Zone trades (test)"]];
  // Real-time timeframes: page label -> yahoo-bars.json interval and minutes per bar (0 = daily or longer).
  const TFS = { "5s": { iv: "1m", min: 1 / 12 }, "1m": { iv: "1m", min: 1 }, "5m": { iv: "5m", min: 5 }, "15m": { iv: "15m", min: 15 }, "1h": { iv: "1h", min: 60 }, "4h": { iv: "4h", min: 240 },
    "1D": { iv: "1d", min: 0 }, "1W": { iv: "1wk", min: 0 }, "1M": { iv: "1mo", min: 0 } };
  const fmtET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fmtDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", month: "2-digit", day: "2-digit" });

  // ---------- data ----------
  async function replayData() {
    const [days] = await Promise.all([App.loadTicker(A.ticker).then(d => d.days), App.loadTicker("SPY"), App.loadTicker("QQQ")]);
    const all = days[A.date];
    if (!all) throw new Error(`No ${A.ticker} bars for ${A.date}`);
    const k = A.asof == null ? all.length - 1 : Math.min(A.asof, all.length - 1);
    const bars = all.slice(0, k + 1);
    const prior = Object.keys(days).filter(d => d < A.date).sort().slice(-10).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
    const ctx = TD.strategyContext({ bars, prior, profile: TD.slotProfile(prior.map(p => p.bars)) });
    const regime = TD.marketRegime(TD.sessionContext(App.st.market, A.date, ["SPY", "QQQ"]), TD.DEFAULT_RULES);
    const priorDays = Object.keys(days).filter(d => d < A.date).sort().slice(-20).map(d => days[d]);
    const or = bars.slice(0, 3), pv = ctx.prev, levels = [];
    const Z = TD.sessionZones(Object.keys(days).filter(d => d < A.date).sort().map(d => TD.daySummary(days[d])), all[0][1]); // needs 21 earlier sessions
    if (pv) levels.push({ price: pv.high, label: "PDH", tone: "muted" }, { price: pv.low, label: "PDL", tone: "muted" }, { price: pv.close, label: "PDC", tone: "muted", dash: [2, 4] });
    if (or.length === 3) levels.push({ price: Math.max(...or.map(x => x[2])), label: "OR high", tone: "accent" }, { price: Math.min(...or.map(x => x[3])), label: "OR low", tone: "accent" });
    if (bars.length > 1) levels.push({ price: Math.max(...bars.map(x => x[2])), label: "Day high", tone: "up", dash: [1, 3] }, { price: Math.min(...bars.map(x => x[3])), label: "Day low", tone: "down", dash: [1, 3] });
    return { bars, all, ctx, prior, regime, priorDays, levels, zoneNow: Z, szones: Z ? Z.zones.map(z => ({ ...z, i0: 0, i1: bars.length - 1 })) : [], ztrades: Z ? TDZoneStudy.trades(Z.zones, bars, 0, bars.length < all.length, A.ticker) : [], label: i => TD.fmtTime(bars[i][0]), slots: 78, time: i => Date.parse(`${A.date}T00:00:00Z`) / 1000 + bars[i][0] * 60, tz: "America/New_York",
      title: `${A.ticker} · ${A.date} · 5m · as of ${TD.fmtTime(bars[k][0] + 5)} ET`, source: "Yahoo Finance 5-minute bars (unofficial)" };
  }
  // Real time: Yahoo bars through the local desk (live.js /yahoo-bars.json), 1 minute
  // to 1 month, refreshed every 5 seconds. 5-second bars have no free source, so
  // the page builds them from the latest price it reads every 5 seconds; they start
  // when you open them. Only on http://localhost:8124/app/.
  // Clock times are the ticker's own exchange time (New York, London, Frankfurt, Tokyo, Hong Kong, Seoul).
  const exch = () => TDSessions.exchange(A.rtSymbol), fmts = {};
  const ny = (t, tz = exch()[0]) => {
    const f = (fmts[tz] ||= new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }));
    const p = Object.fromEntries(f.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, sec: +p.second };
  };
  const px = p => +p.toFixed(TD.pxDigits(p)), toRow = b => [ny(b[0]).min, px(b[1]), px(b[2]), px(b[3]), px(b[4]), b[5]]; // Yahoo sends floats like 334.6499938964844
  // Exchange wall-clock time written as UTC seconds, so the chart's axis reads exchange time.
  const nyStamp = (t, tz) => { const n = ny(t, tz); return Date.parse(`${n.date}T00:00:00Z`) / 1000 + n.min * 60 + n.sec; };
  // Four-hour candles from 1-hour bars, counted from the exchange's open.
  function fourHour(raw) {
    const out = [];
    for (const b of raw) {
      const n = ny(b[0]), key = `${n.date}|${Math.floor((n.min - exch()[1]) / 240)}`, c = out.at(-1);
      if (c?.key === key) { c.b[2] = Math.max(c.b[2], b[2]); c.b[3] = Math.min(c.b[3], b[3]); c.b[4] = b[4]; c.b[5] += b[5]; }
      else out.push({ key, b: [...b] });
    }
    return out.map(x => x.b);
  }
  // Yahoo adds a live-price row after the current week's or month's bar; fold it into that bar.
  function onePerPeriod(raw, tf) {
    const key = t => { const d = ny(t).date; if (tf === "1M") return d.slice(0, 7); const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
    const out = [];
    for (const b of raw) {
      const c = out.at(-1);
      if (c && key(c[0]) === key(b[0])) { c[2] = Math.max(c[2], b[2]); c[3] = Math.min(c[3], b[3]); c[4] = b[4]; c[5] = Math.max(c[5], b[5]); }
      else out.push([...b]);
    }
    return out;
  }
  const isPerp = s => TDSessions.list.hyperliquid.symbols.includes(s);
  // Any ticker's bars on the chart's timeframe, for My Practice's every-ticker scan (5s has no history: 1m).
  // shortcut: 4h candles and clock times use the open chart's exchange, right for tickers of the same session.
  async function scanBars(sym) {
    const tf = A.rtTf === "5s" ? "1m" : A.rtTf, q = await (await fetch(`../${isPerp(sym) ? "hl-bars" : "yahoo-bars"}.json?symbol=${encodeURIComponent(sym)}&interval=${TFS[tf].iv}`, { cache: "no-store" })).json();
    if (q.error || !q.bars?.length) return null;
    return (tf === "4h" ? fourHour(q.bars) : ["1W", "1M"].includes(tf) ? onePerPeriod(q.bars, tf) : q.bars).map(toRow);
  }
  // A link like #analysis?symbol=xyz:NATGAS opens that market's real-time chart, with the desk's trades on it.
  const linked = () => new URLSearchParams(location.hash.split("?")[1] || "").get("symbol");
  // ...and &tf=4h picks the timeframe (the Start my day checklist links this way).
  const openLinked = () => { const tf = new URLSearchParams(location.hash.split("?")[1] || "").get("tf"); if (TFS[tf]) A.rtTf = tf; return !!linked() && openSymbol(linked()); };
  function openSymbol(sym) {
    const sess = Object.keys(TDSessions.list).find(k => TDSessions.list[k].symbols.includes(sym));
    if (!sess) return false;
    A.rtSession = sess; A.rtSymbol = sym; A.selected = null; fillRtSymbols();
    return true;
  }
  A.ticks = {};
  // Session zones (engine/zones.js) are built from earlier sessions: one-hour bars, about 60 sessions back.
  // A futures session opens at 18:00 New York, so its day runs six hours ahead of the clock.
  const skey = t => ny(/=F$/.test(A.rtSymbol) ? t + 21600 : t).date;
  async function loadZoneHistory() {
    const sym = A.rtSymbol;
    if (A.zh?.sym === sym && Date.now() - A.zh.at < 1800000) return;
    A.zh = { sym, at: Date.now(), sessions: [] };
    try {
      const q = await (await fetch(`../${isPerp(sym) ? "hl-bars" : "yahoo-bars"}.json?symbol=${encodeURIComponent(sym)}&interval=1h`, { cache: "no-store" })).json();
      if (A.rtSymbol === sym && q.bars) { A.zh.sessions = TD.zoneSessions(q.bars, b => skey(b[0])); render(); }
    } catch { /* no history, no zones */ }
  }
  async function loadRt() {
    const want = `${A.rtSymbol}|${A.rtTf}`, tf = TFS[A.rtTf];
    loadZoneHistory();
    try {
      const r = await fetch(`../${isPerp(A.rtSymbol) ? "hl-bars" : "yahoo-bars"}.json?symbol=${encodeURIComponent(A.rtSymbol)}&interval=${tf.iv}`, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 404 ? "restart" : String(r.status));
      const q = await r.json();
      if (want !== `${A.rtSymbol}|${A.rtTf}` || A.src !== "rt") return;
      if (q.error) throw Object.assign(new Error(q.error), { far: true }); // the desk answered; its source (Yahoo or Hyperliquid) did not
      let raw;
      if (A.rtTf === "5s") {
        // One 5-second bucket per price reading; volume is the change in the day's total.
        const T = (A.ticks[A.rtSymbol] ||= { bars: [], lastVol: null, lastTime: null });
        if (q.price != null && q.priceTime && q.priceTime !== T.lastTime) {
          const t = Math.floor(q.priceTime / 5) * 5, v = T.lastVol == null || q.volume == null ? 0 : Math.max(0, q.volume - T.lastVol), c = T.bars.at(-1);
          if (c?.[0] === t) { c[2] = Math.max(c[2], q.price); c[3] = Math.min(c[3], q.price); c[4] = q.price; c[5] += v; }
          else T.bars.push([t, c ? c[4] : q.price, Math.max(q.price, c ? c[4] : q.price), Math.min(q.price, c ? c[4] : q.price), q.price, v]);
          T.lastTime = q.priceTime; if (T.bars.length > 2000) T.bars.shift();
        }
        if (q.volume != null) T.lastVol = q.volume;
        // No free source has 5-second history: today's session before the first tick is shown as 1-minute bars.
        const day = q.bars.length ? ny(q.bars.at(-1)[0]).date : null, first = T.bars[0]?.[0] ?? Infinity;
        const back = q.bars.filter(b => ny(b[0]).date === day && b[0] + 60 <= first);
        A.backfill = back.length;
        raw = back.concat(T.bars);
        if (!raw.length) throw new Error("ticks");
      } else raw = A.rtTf === "4h" ? fourHour(q.bars) : ["1W", "1M"].includes(A.rtTf) ? onePerPeriod(q.bars, A.rtTf) : q.bars;
      if (!raw.length) throw new Error("no bars");
      // The prior session's close, from the intraday bars in this response (5s uses the 1m bars).
      const days = q.bars.map(b => ny(b[0]).date), lastDay = days.at(-1), prevIdx = days.findLastIndex(d => d !== lastDay);
      const now = Date.now() / 1000, isOpen = q.period ? now >= q.period.start && now < q.period.end : null;
      A.rt = { isOpen, bars: raw.map(toRow), ts: raw.map(b => b[0]), at: Date.now(), dayPrev: TFS[A.rtTf].min > 0 && prevIdx >= 0 ? q.bars[prevIdx][4] : null, price: q.price };
      A.rtErr = q.note || null; // Yahoo failed and the desk sent Alpaca or London Strategic Edge bars: say so
      A.rtSrc = q.source || null;
    } catch (e) {
      const src = isPerp(A.rtSymbol) ? "Hyperliquid" : "Yahoo";
      A.rtErr = e.far ? `${src} did not answer the desk (${e.message}). Check this PC's internet; the chart tries again every 5 seconds.`
        : e.message === "ticks" ? `Building 5-second bars for ${A.rtSymbol} from the live price. They only move while its exchange is open.`
        : e.message === "no bars" ? `${src} has no ${A.rtTf} bars for ${A.rtSymbol}.`
        : e.message === "restart" ? "The desk is running older code: choose Restart engine in the Trading Desk tray menu (or Desk menu, Ctrl+Shift+R), then reload this page."
        : /fetch|NetworkError|Failed/i.test(e.message) ? "Real time needs the local desk: open http://localhost:8124/app/ with scripts/live.js running." : `${src}: ${e.message}`;
      if (e.message !== "ticks") A.rt = A.rt?.sym === want ? A.rt : null;
    }
    if (A.rt) A.rt.sym = want;
    render();
  }
  function startRt() { stopRt(); A.rt = null; A.rtErr = null; loadRt(); loadTrades(A.rtSymbol); A.rtTimer = setInterval(loadRt, 5000); A.tradeTimer = setInterval(() => loadTrades(A.rtSymbol), 60000); }
  function stopRt() { clearInterval(A.rtTimer); clearInterval(A.tradeTimer); A.rtTimer = A.tradeTimer = null; }
  // The desk's paper trades on this ticker (every book, every day), for the stop/target boxes.
  async function loadTrades(sym) {
    try { const r = await fetch(`../trades.json?symbol=${encodeURIComponent(sym)}`, { cache: "no-store" }); A.trades = { sym, list: r.ok ? await r.json() : [] }; }
    catch { A.trades = { sym, list: [] }; }
    render();
  }
  function tradeBoxes(d, sel) {
    const sym = A.src === "rt" ? A.rtSymbol : A.src === "replay" ? A.ticker : null, tz = A.src === "rt" ? exch()[0] : "America/New_York";
    // "Desk trades" off hides the books' trades; a signal you click still draws its box.
    return TDSessions.tradeBoxes(d, sel, A.show.has("trades") && !A.practice && A.trades?.sym === sym ? A.trades.list : [], t => nyStamp(t, tz));
  }
  const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  function rtData() {
    const R = A.practice ? TDPractice.cut(A.rt) : A.rt; if (!R) return null; // My Practice can hide the newest bars
    const bars = R.bars, ctx = TD.strategyContext({ bars, session: false, rollingVwap: 78 }), tf = TFS[A.rtTf], intraday = tf.min > 0;
    // Key levels for intraday charts: prior day, today's opening range and range.
    const dates = R.ts.map(t => ny(t).date), today = dates.at(-1), byDay = d => bars.filter((_, i) => dates[i] === d);
    const T = byDay(today), prevDay = [...new Set(dates)].filter(d => d < today).at(-1), Pd = intraday && prevDay ? byDay(prevDay) : [];
    const levels = [];
    if (Pd.length) levels.push({ price: Math.max(...Pd.map(b => b[2])), label: "PDH", tone: "muted" }, { price: Math.min(...Pd.map(b => b[3])), label: "PDL", tone: "muted" }, { price: Pd.at(-1)[4], label: "PDC", tone: "muted", dash: [2, 4] });
    const open = exch()[1], orBars = intraday && tf.min <= 15 ? T.filter(b => b[0] >= open && b[0] < open + 15) : [];
    if (orBars.length) levels.push({ price: Math.max(...orBars.map(b => b[2])), label: "OR high", tone: "accent" }, { price: Math.min(...orBars.map(b => b[3])), label: "OR low", tone: "accent" });
    if (intraday && T.length > 1) levels.push({ price: Math.max(...T.map(b => b[2])), label: "Day high", tone: "up", dash: [1, 3] }, { price: Math.min(...T.map(b => b[3])), label: "Day low", tone: "down", dash: [1, 3] });
    const lab = i => { const n = ny(R.ts[i]); return A.rtTf === "5s" ? `${hhmm(n.min)}:${String(n.sec).padStart(2, "0")}` : intraday ? `${n.date.slice(5)} ${hhmm(n.min)}` : A.rtTf === "1M" ? n.date.slice(0, 7) : n.date; };
    // Value area (70% of volume) of the previous session and of today so far: VAH, POC, VAL.
    const va = [];
    for (const [B, pre, dev] of [[Pd, "prev ", false], [intraday && tf.min <= 60 ? T : [], "", true]]) { const p = B.length > 1 && TD.valueArea(B); if (p) va.push({ price: p.vah, label: pre + "VAH", dev }, { price: p.poc, label: pre + "POC", dev, poc: true }, { price: p.val, label: pre + "VAL", dev }); }
    const last = bars.at(-1), prevClose = intraday ? Pd.at(-1)?.[4] ?? R.dayPrev : bars.at(-2)?.[4];
    // Open on the latest session in full (with a little of the one before), at least 150 bars.
    const firstToday = dates.indexOf(today), viewFrom = intraday ? Math.max(0, Math.min(firstToday - 10, bars.length - 150)) : Math.max(0, bars.length - 150);
    const chgLabel = { "1W": "on the prior week", "1M": "on the prior month" }[A.rtTf] || "on prior close";
    // Session zones: one set for each of the last 8 sessions on the chart, from the sessions before it only.
    const szones = [], ztrades = []; let zoneNow = null;
    if (intraday && tf.min <= 60 && A.zh?.sym === A.rtSymbol && A.zh.sessions.length) {
      const keys = R.ts.map(skey);
      for (const s of TD.zoneSessions(bars, (_, i) => keys[i]).slice(-8)) {
        if (!s.i0) continue; // the first loaded session may start part-way through: its open is unknown
        const Z = TD.sessionZones(A.zh.sessions.filter(x => x.key < s.key).slice(-270), s.open);
        if (Z) { for (const z of Z.zones) szones.push({ ...z, i0: s.i0, i1: s.i1 }); ztrades.push(...TDZoneStudy.trades(Z.zones, bars.slice(s.i0, s.i1 + 1), s.i0, s.i1 === bars.length - 1 && Date.now() / 1000 - R.ts.at(-1) < tf.min * 120 + 900, A.rtSymbol)); } // still running if its last bar is recent (Yahoo can lag 15 minutes)
        zoneNow = Z;
      }
    }
    return { bars, all: bars, ctx, prior: [], regime: null, priorDays: [], slots: 0, levels, va, viewFrom, szones, ztrades, zoneNow, ts: R.ts, isOpen: R.isOpen, label: lab, time: i => nyStamp(R.ts[i]), tz: intraday ? exch()[0] : null,
      live: { price: R.price ?? last[4], chg: prevClose ? (R.price ?? last[4]) / prevClose - 1 : null, chgLabel, lastBar: intraday ? new Date(R.ts.at(-1) * 1000).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : lab(bars.length - 1), mine: intraday, at: R.at },
      title: `${A.rtSymbol} · ${A.rtTf} · real time · ${bars.length} bars`,
      source: A.rtTf === "5s" ? "5-second bars built on this page from Yahoo's latest price, read every 5 seconds since you opened this chart (unofficial, can lag). Paper only: nothing here places orders."
        : `${isPerp(A.rtSymbol) ? "Hyperliquid perpetual-contract" : "Yahoo"} ${tf.iv} bars${isPerp(A.rtSymbol) ? " (near real time; tracks the market but is not the exchange contract)" : " (unofficial, can lag)"}, refreshed every 5 seconds${A.rtTf === "4h" ? "; 4-hour candles are built from 1-hour bars" : ""}. Paper only: nothing here places orders.` };
  }
  function liveData() {
    const L = A.live; if (!L) return null;
    const closed = L.bars.slice(0, -1); // the last Liquid candle is still forming
    const ctx = TD.strategyContext({ bars: closed, session: false, rollingVwap: 78 });
    return { bars: closed, all: closed, ctx, prior: [], regime: null, priorDays: [], ts: L.ts, slots: closed.length,
      label: i => { const d = new Date(L.ts[i]); return fmtET.format(d); }, time: i => nyStamp(L.ts[i] / 1000, "America/New_York"), tz: "America/New_York",
      title: `${A.symbol} · Liquid · ${A.interval} · ${closed.length} closed candles`, source: "Liquid candles (perpetual contract prices; a stock perp can differ from the listed stock)" };
  }

  // ---------- Liquid (read-only) ----------
  function liquidMessage(e) {
    const m = {
      needs_reauth: "Liquid needs reconnecting: claude.ai Settings → Connectors → liquid.",
      server_not_connected: "Add the liquid connector in claude.ai Settings → Connectors to see live data here.",
      selection_required: "You have more than one liquid connector: choose one when claude.ai asks.",
      not_in_manifest: "Liquid isn't allowed for this page in this view.",
      approval_required: "Liquid needs your approval for this page.",
      blocked_by_policy: "Your organization's policy blocks this Liquid tool.",
      server_unavailable: "Liquid didn't answer just now. It retries on the next refresh.",
      tool_error: `Liquid reported an error: ${e.message}`,
      not_granted: "This view can't reach connectors.", capability_disabled: "This view can't reach connectors.",
    };
    return m[e.code] || `Liquid call failed (${e.code}).`;
  }
  const needsApproval = e => e && ["approval_required", "not_in_manifest"].includes(e.code);
  async function getMcp() {
    if (A.mcp === undefined) A.mcp = await (window.claude?.use?.("mcp") ?? Promise.resolve(null)).catch(() => null);
    return A.mcp;
  }
  function toBars(payload) {
    const cs = payload?.candles || [];
    return { bars: cs.map(c => { const d = new Date(c.timestamp), [hh, mm] = fmtET.format(d).split(":").map(Number);
      return [hh * 60 + mm, +c.open, +c.high, +c.low, +c.close, +c.volume]; }), ts: cs.map(c => c.timestamp) };
  }
  async function startLive() {
    stopLive();
    const mcp = await getMcp();
    if (!mcp) { A.liveErr = { code: "not_granted", message: "" }; render(); return; }
    A.live = null; A.liveErr = null; A.liqInd = null; A.liqIndErr = null; render();
    const input = { symbol: A.symbol, interval: A.interval, limit: 200 };
    A.unwatch = mcp.watchTool("liquid", "show_chart", input, ev => {
      if (ev.type === "data") { A.live = { ...toBars(ev.result.payload), storedAt: ev.result.cache?.storedAt || Date.now() }; A.liveErr = null; A.selected = null; }
      else { A.liveErr = ev.error; if (["needs_reauth", "server_not_connected", "blocked_by_policy", "approval_required", "not_in_manifest"].includes(ev.error.code)) A.live = null; }
      render();
    }, { refetchInterval: 60000 });
    A.unwatchInd = mcp.watchTool("liquid", "get_technical_indicators", { symbol: A.symbol, interval: A.interval }, ev => {
      if (ev.type === "data") { A.liqInd = ev.result.payload; A.liqIndErr = null; } else A.liqIndErr = ev.error;
      render();
    }, { refetchInterval: 60000 });
  }
  function stopLive() { A.unwatch?.(); A.unwatchInd?.(); A.unwatch = A.unwatchInd = null; }
  async function allowLiquid() { // one call from a click, so claude.ai can ask
    const mcp = await getMcp(); if (!mcp) return;
    try { await mcp.callTool("liquid", "show_chart", { symbol: A.symbol, interval: A.interval, limit: 200 }); startLive(); }
    catch (e) { A.liveErr = e; render(); }
  }
  async function loadText(tool, input, key) {
    const mcp = await getMcp(); if (!mcp) { A[key + "Err"] = { code: "not_granted" }; render(); return; }
    A[key] = "loading"; render();
    try { const r = await mcp.callTool("liquid", tool, input, { cache: { staleTime: 300000, gcTime: 600000 } }); A[key] = { text: r.payload?.text ?? String(r.payload ?? ""), at: r.cache?.storedAt || Date.now() }; A[key + "Err"] = null; }
    catch (e) { A[key] = null; A[key + "Err"] = e; }
    render();
  }
  async function searchSymbols(q) {
    const mcp = await getMcp(); if (!mcp) return;
    try {
      const r = await mcp.callTool("liquid", "search_markets", { query: q }, { cache: { staleTime: 600000, gcTime: 600000 } });
      const found = (r.payload?.markets || []).map(m => m.symbol);
      $("a-symbol").replaceChildren(...[...new Set([...found, ...LIVE_SYMBOLS])].map(s => el("option", { value: s }, s)));
      if (found[0]) { A.symbol = found[0]; $("a-symbol").value = found[0]; startLive(); }
      else $("a-status").textContent = `Liquid has no market matching "${q}".`;
    } catch (e) { $("a-status").textContent = liquidMessage(e); }
  }

  // ---------- analysis ----------
  function chartRead(d) {
    const { bars, ctx } = d, i = bars.length - 1, b = bars[i], I = TD.indicators(bars, d.ctx.session ? {} : { rollingVwap: 78 });
    const v = TD.fmtPx, out = [];
    const e9 = ctx.ema9(i), e20 = ctx.ema20(i), vw = ctx.vwap[i], adx = ctx.adx(i), rsi = ctx.rsi(i), atr = ctx.atr(i);
    const upT = b[4] > e20 && b[4] > vw && e9 > e20, dnT = b[4] < e20 && b[4] < vw && e9 < e20;
    out.push(["Trend", upT ? "ok" : dnT ? "bad" : "idle", `${upT ? "Up" : dnT ? "Down" : "Mixed"}: close ${b[4]} vs EMA20 ${v(e20)} and ${d.ctx.session ? "session" : "rolling"} VWAP ${v(vw)}; EMA9 ${v(e9)} ${e9 > e20 ? "above" : "below"} EMA20`]);
    out.push(["Strength", adx > 25 ? "ok" : "idle", `ADX ${v(adx)}: ${adx == null ? "not enough bars" : adx > 25 ? "trending" : adx < 20 ? "ranging, trend methods weak" : "weak trend"} (+DI ${v(ctx.pdi(i))}, -DI ${v(ctx.ndi(i))})`]);
    const h = I.macdHist, hp = h[i - 1];
    out.push(["Momentum", rsi > 70 || rsi < 30 ? "warn" : "idle", `RSI ${v(rsi)}${rsi > 70 ? " overbought" : rsi < 30 ? " oversold" : ""}; MACD histogram ${v(h[i])} ${h[i] > hp ? "rising" : "falling"}`]);
    const bw = I.bbMid[i] ? (I.bbUp[i] - I.bbLo[i]) / I.bbMid[i] * 100 : null;
    const bws = I.bbMid.map((m, k) => (m ? (I.bbUp[k] - I.bbLo[k]) / m : null)).filter(x => x != null).slice(-40);
    const squeeze = bw != null && bws.length > 20 && bw / 100 <= Math.min(...bws) * 1.05;
    out.push(["Volatility", squeeze ? "warn" : "idle", `ATR ${v(atr)} (${atr ? v(atr / b[4] * 100) : "—"}% of price); Bollinger width ${v(bw)}%${squeeze ? ": a squeeze, near its 40-bar low" : ""}`]);
    const anomalies = I.volZ.map((z, k) => [z, k]).filter(([z]) => z != null && Math.abs(z) > 2.5);
    let volLine = `Last bar volume z-score ${v(I.volZ[i])}; ${anomalies.length} anomal${anomalies.length === 1 ? "y" : "ies"} today (|z| > 2.5)`;
    if (ctx.profile) { const cum = bars.reduce((s, x) => s + x[5], 0), avg = ctx.profile.cum[b[0]]; if (avg) volLine = `Relative volume ${v(cum / avg)}x the 10-day pace. ` + volLine; }
    out.push(["Volume", anomalies.length ? "warn" : "idle", volLine]);
    if (d.ctx.session) {
      const or = bars.slice(0, 3), hod = Math.max(...bars.map(x => x[2])), lod = Math.min(...bars.map(x => x[3]));
      out.push(["Levels", "info", `Prior day H ${v(ctx.prev?.high)} L ${v(ctx.prev?.low)} C ${v(ctx.prev?.close)}; opening range ${Math.min(...or.map(x => x[3]))}–${Math.max(...or.map(x => x[2]))}; day range ${lod}–${hod}`]);
      out.push(["Market", "info", `SPY regime: ${d.regime.reason}`]);
    }
    if (d.zoneNow) {
      const Z = d.zoneNow, name = z => `${z.label} ${v(z.lo)}–${v(z.hi)}`, inside = Z.zones.find(z => b[4] >= z.lo && b[4] <= z.hi);
      const above = Z.zones.filter(z => z.lo > b[4]).sort((p, q) => p.lo - q.lo)[0], below = Z.zones.filter(z => z.hi < b[4]).sort((p, q) => q.hi - p.hi)[0];
      out.push(["Session zones", "info", `Set at the session open ${v(Z.open)} from earlier sessions only, so they never repaint; 1σ = ${v(Z.sigma)}. ${inside ? `Price is inside ${name(inside)}. ` : ""}${above ? `Next above: ${name(above)}. ` : ""}${below ? `Next below: ${name(below)}. ` : ""}Tested (Experiments, G and H): price turned at these bands no more often than at random bands of the same width, and neither fading them nor the corrected rules passed after costs (see the panel under the chart). Treat them as a map of the usual range, not a signal.`]);
    }
    return out;
  }
  function signalsFor(d) {
    const out = [];
    TD.finePrices = true; // small prices (copper, EUR/USD, yen) keep their decimals on this page only
    try {
      for (const s of TD.STRATEGIES) {
        if (!A.strats.has(s.id)) continue;
        if (s.needsSession && !d.ctx.session) continue;
        for (const x of TD.strategySignals(s, d.ctx, { entryStart: d.ctx.session ? 575 : -1, entryEnd: d.ctx.session ? 900 : 9999 })) out.push({ ...x, tag: TAGS[s.id], name: s.name, trader: s.trader });
      }
    } finally { TD.finePrices = false; }
    return out.sort((a, b) => a.i - b.i);
  }

  // ---------- render ----------
  function render() {
    if ($("view-analysis").hidden) return;
    const live = A.src === "live", rt = A.src === "rt";
    $("a-replay-ctl").hidden = A.src !== "replay"; $("a-live-ctl").hidden = !live; $("a-rt-ctl").hidden = !rt;
    const d = live ? liveData() : rt ? rtData() : A.view;
    const status = $("a-status");
    if (rt) {
      status.className = A.rtErr ? "notice" : "hint";
      status.textContent = A.rtErr || (A.rtTf === "5s" && A.rt ? `5-second view: today's session up to when you opened it is ${A.backfill} one-minute bars (no free source has 5-second history); after that a new bar forms every 5 seconds from the live price. ${A.rt.isOpen === false ? `${A.rtSymbol}'s exchange is closed now, so the price isn't moving.` : "Yahoo's price can lag by up to 15 minutes."}` : A.rt ? `Real time from ${isPerp(A.rtSymbol) ? "Hyperliquid (perpetual contract, near real time)" : A.rtSrc === "lse-live" ? "London Strategic Edge (CME trades, front month)" : "Yahoo"} through the local desk, refreshed every 5 seconds. Scroll on the chart to zoom, drag to pan, double-click to jump back to the newest bar.` : "Loading bars…");
    }
    if (live) {
      if (A.liveErr) {
        status.replaceChildren(liquidMessage(A.liveErr), needsApproval(A.liveErr) ? el("button", { class: "btn", type: "button", onclick: allowLiquid, style: "margin-left:8px" }, "Allow Liquid") : "");
        status.className = "notice";
      } else if (A.live) { status.className = "hint"; status.replaceChildren(el("span", { class: "live-dot", "aria-hidden": "true" }), `Live from Liquid, refreshed every minute. Last update ${new Date(A.live.storedAt).toLocaleTimeString()}. Signals are for study only: nothing here places orders.`); }
      else { status.className = "hint"; status.textContent = A.live ? `Live from Liquid, refreshed every minute. Last update ${new Date(A.live.storedAt).toLocaleTimeString()}. Signals are for study only: nothing here places orders.` : "Loading Liquid candles…"; }
    }
    if (!d) { drawBig($("achart"), { bars: [], type: A.type }); renderSide(null); renderLiveBar(null); TDZoneStudy.render($("a-zs"), el, null); if (A.practice) TDPractice.update(null); return; }
    $("a-title").textContent = d.title; $("a-source").textContent = d.source;
    const sigs = signalsFor(d);
    if (A.selected && !sigs.some(s => s.i === A.selected.i && s.strategy === A.selected.strategy)) A.selected = null;
    const sel = A.selected ? sigs.find(s => s.i === A.selected.i && s.strategy === A.selected.strategy) : null;
    const ind = TD.indicators(d.bars, d.ctx.session ? {} : { rollingVwap: 78 });
    const S = TD.structure(d.bars, { k: 5 }); // a swing is the extreme of 11 bars: fewer, clearer swings, breaks and zones than k 3
    const mine = A.practice ? TDPractice.update(rt ? { ...d, S } : null, { sym: A.rtSymbol, tf: A.rtTf, session: A.rtSession, rerender: render, load: scanBars, open: sym => { if (openSymbol(sym)) { renderChips(); startRt(); } } }) : null; // my own trades and the plan, in place of the desk's
    A.lastDraw = { bars: d.bars, ind: d.ctx.session ? { ...ind, vwap: d.ctx.vwap } : ind, slots: d.slots, signals: sigs, selected: sel,
      overlays: { vwap: A.overlays.has("vwap"), ema9: A.overlays.has("ema9"), ema20: A.overlays.has("ema20"), bb: A.overlays.has("bb") }, label: d.label, tz: d.tz, readout: $("a-readout"),
      type: A.type, show: Object.fromEntries(MARKS.map(([k]) => [k, A.show.has(k)])), structure: S, subs: Object.fromEntries(SUBS.map(([k]) => [k, A.subs.has(k)])), levels: (d.levels || []).concat(mine ? TDPractice.marks().levels : []),
      time: d.time, seconds: A.src === "rt" && A.rtTf === "5s", trades: tradeBoxes(d, sel).concat(mine || (A.show.has("ztrades") ? d.ztrades || [] : [])), onClick: mine && TDPractice.click, va: d.va, viewFrom: d.viewFrom, szones: (d.szones || []).concat(mine ? TDPractice.marks().szones : []) };
    renderLiveBar(d);
    const key = [A.src, A.ticker, A.date, A.symbol, A.interval, A.rtSymbol, A.rtTf].join("|");
    const fresh = key !== A.drawnKey; A.drawnKey = key;
    drawBig($("achart"), { ...A.lastDraw, key });
    $("a-read").className = fresh ? "stagger" : "";
    renderSignals(d, sigs, sel); renderSide(d); TDZoneStudy.render($("a-zs"), el, d);
  }
  // Price header above the chart: last price, change on the prior close, freshness.
  function renderLiveBar(d) {
    const box = $("a-live"); if (!box) return;
    const L = d?.live || (d && { price: d.bars.at(-1)[4], chg: d.ctx.prev?.close ? d.bars.at(-1)[4] / d.ctx.prev.close - 1 : null, lastBar: d.label(d.bars.length - 1) });
    if (!L) { box.replaceChildren(); return; }
    const pos = L.chg == null ? "" : L.chg >= 0 ? "pos" : "neg";
    box.replaceChildren(
      el("span", { class: "lb-sym", text: A.src === "rt" ? A.rtSymbol : A.src === "live" ? A.symbol : A.ticker }),
      el("span", { class: "lb-px mono " + pos, text: TD.fmtPx(L.price) }),
      L.chg == null ? "" : el("span", { class: "mono " + pos, text: `${L.chg >= 0 ? "+" : "−"}${Math.abs(L.chg * 100).toFixed(2)}% ${L.chgLabel || "on prior close"}` }),
      el("span", { class: "hint" }, A.src === "replay" ? "" : el("span", { class: "live-dot", "aria-hidden": "true" }),
        A.src === "replay" ? `Replay, bar ${L.lastBar} ET` : `Last bar ${L.lastBar} ${L.mine ? "your time" : A.src === "rt" ? exch()[2] : "ET"}${L.at ? ` · updated ${new Date(L.at).toLocaleTimeString()}` : ""}`),
      structureSummary());
  }
  function structureSummary() {
    const s = A.lastDraw?.structure; if (!s) return "";
    const lastBreak = s.breaks.at(-1), t = s.trend > 0 ? "up" : s.trend < 0 ? "down" : "unclear";
    return el("span", { class: `pill ${s.trend > 0 ? "ok" : s.trend < 0 ? "bad" : "idle"}`, title: "From the last break of structure on this chart" },
      `Structure ${t}${lastBreak ? ` · last ${lastBreak.kind} ${lastBreak.dir > 0 ? "up" : "down"} at ${TD.fmtPx(lastBreak.price)}` : ""}`);
  }
  function renderSignals(d, sigs, sel) {
    const body = $("a-sig-body"); body.replaceChildren();
    if (!sigs.length) { body.append(el("tr", {}, el("td", { colspan: 8, class: "empty", text: "No strategy signal on this chart yet." }))); return; }
    for (const s of sigs) {
      const r = s.result, outcome = r.status === "closed" ? `${r.reason} ${r.r >= 0 ? "+" : ""}${r.r}R` : r.status === "open" ? "still open" : "next bar pending";
      const k = `${A.drawnKey}|${s.strategy}|${s.i}`, isNew = !A.seenSig?.has(k);
      (A.seenSig ||= new Set()).add(k);
      body.append(el("tr", { class: "clickable" + (s === sel ? " sel" : "") + (isNew ? " row-in" : ""), tabindex: 0, onclick: () => { A.selected = s; A.tm = null; render(); } },
        el("td", { text: d.label(s.i) }), el("td", { text: `${s.tag} · ${s.trader}` }), el("td", { text: s.side }), el("td", { text: s.ref }),
        el("td", { text: s.stop }), el("td", { text: s.target }), el("td", { class: r.r > 0 ? "pos" : r.r < 0 ? "neg" : "", text: outcome }),
        el("td", { class: "wrap", text: s.note })));
    }
  }
  function renderSide(d) {
    const read = $("a-read"); read.replaceChildren();
    if (d) for (const [k, tone, text] of chartRead(d)) read.append(el("div", { class: "read-row" }, el("span", { class: `pill ${tone}`, text: k }), el("span", { text })));
    // Time Machine
    const tm = $("a-tm"); tm.replaceChildren();
    const sel = A.selected;
    if (!sel) tm.append(el("p", { class: "empty", text: "Pick a signal in the table to replay its odds." }));
    else if (!d?.ctx.session) tm.append(el("p", { class: "empty", text: "The Time Machine needs past sessions at the same time of day, so it runs on Replay data only." }));
    else {
      tm.append(el("p", { class: "agent-out", text: `${sel.name} (${sel.trader}), ${sel.side} at ${sel.ref}, stop ${sel.stop}, target ${sel.target}, signal at ${d.label(sel.i)}.` }));
      if (!A.tm) tm.append(el("button", { class: "btn primary", type: "button", onclick: () => {
        A.tm = TD.timeMachine({ bars: d.bars, i: sel.i, signal: { side: sel.side === "long" ? 1 : -1, stop: sel.stop, target: sel.target }, priorDays: d.priorDays, n: 10000, seed: 19 });
        A.tmFresh = true; render(); } }, "Run 10,000 replays"));
      else {
        const t = A.tm, grow = A.tmFresh ? " grow-in" : ""; A.tmFresh = false;
        tm.append(el("div", { class: "odds" + (grow ? " fade-in" : "") }, ...[["Target first", t.target_first, "ok"], ["Stop first", t.stop_first, "bad"], ["Neither by 15:55", t.neither, "idle"]].map(([k, p, tone]) =>
          el("div", { class: "odds-row" }, el("span", { text: k }), el("span", { class: "bar" }, el("i", { class: tone + grow, style: `width:${p}%` })), el("span", { class: "mono", text: p + "%" })))),
        el("p", { class: "hint", text: `Average ${t.avg_r >= 0 ? "+" : ""}${t.avg_r}R per replay. ${t.n.toLocaleString()} sessions rebuilt from ${t.lookback_days} prior days of this stock's own 5-minute bars at the same times (seed ${t.seed}, repeatable). A simulation, not a prediction: news, halts and earnings can do what those days never did.` }));
      }
    }
    renderLiquid(d);
  }
  function renderLiquid(d) {
    const box = $("a-liquid"); box.replaceChildren();
    if (A.src === "live") {
      const L = A.liqInd, ours = d ? TD.indicators(d.bars, { rollingVwap: 78 }) : null, i = d ? d.bars.length - 1 : 0;
      if (A.liqIndErr) box.append(el("p", { class: "notice", text: liquidMessage(A.liqIndErr) }));
      else if (L?.indicators) {
        const f = TD.fmtPx;
        const rows = [["RSI 14", L.indicators.rsi14, ours?.rsi[i]], ["EMA 20", L.indicators.ema?.ema20, ours?.ema20[i]], ["MACD", L.indicators.macd?.macd, ours?.macd[i]], ["ATR 14", L.indicators.atr14, ours?.atr[i]], ["VWAP", L.indicators.vwap?.value, ours?.vwap[i]]];
        box.append(el("div", { class: "tbl-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Indicator" }), el("th", { text: "Liquid" }), el("th", { text: "This page" }))),
          el("tbody", {}, rows.map(([k, a, b]) => el("tr", {}, el("td", { text: k }), el("td", { text: f(a) }), el("td", { text: f(b) })))))),
          el("p", { class: "hint", text: `Liquid computes on ${L.candlesUsed} candles including the forming one${L.vwap ? "" : ""}, with a ${L.indicators.vwap?.window || "rolling"} VWAP; this page uses the ${d?.bars.length || 0} closed candles it loaded and a 78-bar VWAP, so small gaps are expected.` }));
      } else box.append(el("p", { class: "empty", text: "Waiting for Liquid's indicator values…" }));
    } else box.append(el("p", { class: "hint", text: "Switch the source to Live to compare this page's indicators with Liquid's own, on live candles." }));
    const section = (title, key, tool, input) => {
      const v = A[key], err = A[key + "Err"];
      box.append(el("div", { class: "panel-head" }, el("h3", { class: "agent-role", text: title }),
        el("button", { class: "btn", type: "button", onclick: () => loadText(tool, input, key) }, v && v !== "loading" ? "Refresh" : "Load from Liquid")));
      if (err) box.append(el("p", { class: "notice", text: liquidMessage(err) }));
      else if (v === "loading") box.append(el("p", { class: "empty", text: "Loading…" }));
      else if (v) {
        const ul = el("ul", { class: "liq-list" });
        for (const line of v.text.split("\n").map(s => s.trim()).filter(Boolean)) {
          const m = line.match(/^(\d+\.\s*)?(.*?)\s*\((https?:\/\/[^)]+)\)\s*$/);
          ul.append(el("li", {}, m ? el("a", { href: m[3], target: "_blank", rel: "noopener noreferrer" }, m[2]) : line));
        }
        box.append(ul, el("p", { class: "hint", text: `From Liquid, ${new Date(v.at).toLocaleString()}.` }));
      }
    };
    section("Headlines and unusual activity", "news", "get_news", {});
    section("Earnings this week", "earnings", "upcoming_earnings", { window: "week" });
  }
  function renderPlaybook() {
    const box = $("a-playbook"); box.replaceChildren();
    const bt = A.backtest;
    box.className = "playbook" + (bt && !A.pbShown ? " stagger" : ""); if (bt) A.pbShown = true;
    if (bt) $("a-bt-note").textContent = `Backtest: every method on ${bt.tickers.length} tickers, ${bt.days} sessions (${bt.from} to ${bt.to}) of real 5-minute bars from ${bt.source || "Yahoo"}, entry on the next bar's open with 1 tick slippage each way, stop first when a bar touches both, flat by 15:55. No commissions. The rules are simplified readings of each method, not the authors' exact systems, and nobody named here endorses them.`;
    for (const s of TD.STRATEGIES) {
      const r = bt?.strategies.find(x => x.id === s.id), st = r?.stats;
      const on = A.strats.has(s.id);
      box.append(el("article", { class: "play" },
        el("div", { class: "agent-top" }, el("span", { class: "tag-badge", text: TAGS[s.id] }), el("span", { class: "agent-name", text: s.name }),
          el("button", { class: "chip", type: "button", "aria-pressed": String(on), onclick: () => { on ? A.strats.delete(s.id) : A.strats.add(s.id); renderPlaybook(); renderChips(); render(); } }, on ? "On chart" : "Off")),
        el("div", { class: "agent-role", text: `${s.trader} · ${s.source}` }),
        el("ol", { class: "rules" }, s.rules.map(x => el("li", { text: x }))),
        st ? el("div", { class: "coach-stats" }, ...[["Signals", st.signals], ["Win rate", st.win_rate == null ? "—" : st.win_rate + "%"], ["Average R", st.avg_r ?? "—"], ["Profit factor", st.profit_factor ?? "—"], ["Long avg R", r.long.avg_r ?? "—"], ["Short avg R", r.short.avg_r ?? "—"]]
          .map(([k, v]) => el("div", {}, el("span", { text: k }), el("span", { class: "mono " + (typeof v === "number" && k.includes("R") ? (v > 0 ? "pos" : v < 0 ? "neg" : "") : ""), text: String(v) })))) : el("p", { class: "empty", text: "Backtest loading…" }),
        st && r.best.length ? el("p", { class: "hint", text: `Best: ${r.best.map(b => `${b.ticker} ${b.avg_r}R (${b.signals})`).join(", ")}. Worst: ${r.worst.map(b => `${b.ticker} ${b.avg_r}R (${b.signals})`).join(", ")}.` }) : null,
        r?.indexes ? el("p", { class: "hint", text: `On SPY and QQQ, the closest match to the index futures this method is taught on: ${r.indexes.signals} trades, ${r.indexes.win_rate}% wins, ${r.indexes.avg_r}R average.` }) : null,
        s.needsSession ? el("p", { class: "hint", text: "Needs a regular session (open and prior close), so it runs on Replay only." }) : null));
    }
  }
  // All markets: every method on every market group, on one scale.
  function renderWorld(w) {
    const heads = w.groups[0].methods.map(m => m.trader.split(" ")[0] + (m.id === "turtle_soup" ? " TS" : m.id === "raschke_holy_grail" ? " HG" : ""));
    $("a-world").replaceChildren(
      el("thead", {}, el("tr", {}, el("th", { text: "Market" }), heads.map(h => el("th", { text: h })), el("th", { text: "Held up" }))),
      el("tbody", {}, w.groups.map(g => el("tr", {}, el("td", { class: "wrap", text: `${g.group} (${g.instruments.length})` }),
        g.methods.map(m => {
          const s = m.all, thin = s.signals < 30;
          return el("td", { class: (thin ? "thin " : "") + (s.avg_r > 0 ? "pos" : s.avg_r < 0 ? "neg" : ""), title: `${s.signals} trades, ${s.win_rate ?? "—"}% wins`, text: s.avg_r == null ? "—" : `${s.avg_r > 0 ? "+" : ""}${s.avg_r}` });
        }),
        el("td", { text: `${g.consistent.length} of ${w.tested}` })))));
    const best = w.groups.filter(g => g.consistent.length).map(g => ({ g, c: g.consistent[0] }));
    $("a-world-best").replaceChildren(...best.map(({ g, c }) => {
      const [strategy, target, side, window] = c.id.split("|"), s = TD.STRATEGIES.find(x => x.id === strategy);
      return el("p", { class: "verdict" }, el("strong", { text: `${g.group}: ` }), `${s.name} (${s.trader}), ${target === "own" ? "its own target" : target + "R target"}, ${side === "long" || ["aziz_abcd", "cameron_micro_pullback"].includes(strategy) ? "long only" : "both sides"}, ${window === "am" ? "first 90 minutes" : "all day"}: `,
        el("span", { class: "mono", text: `${c.first.avg_r >= 0 ? "+" : ""}${c.first.avg_r}R on ${c.first.signals} trades, then ${c.second.avg_r >= 0 ? "+" : ""}${c.second.avg_r}R on ${c.second.signals}` }));
    }));
  }

  function fillRtSymbols() { $("a-rt-symbol").replaceChildren(...TDSessions.list[A.rtSession].symbols.map(t => el("option", { value: t }, TDSessions.names[t] ? `${t} · ${TDSessions.names[t]}` : t))); $("a-rt-symbol").value = A.rtSymbol; }
  function renderChips() {
    const chipSet = (box, items, on, set) => $(box).replaceChildren(...items.map(([k, label]) => el("button", { class: "chip", type: "button", "aria-pressed": String(on(k)), onclick: () => { set(k); renderChips(); render(); } }, label)));
    chipSet("a-type", TYPES, k => A.type === k, k => { A.type = k; });
    chipSet("a-marks", MARKS.filter(([k]) => !A.practice || !/trades/.test(k)), k => A.show.has(k), k => { A.show.has(k) ? A.show.delete(k) : A.show.add(k); });
    chipSet("a-subs", SUBS, k => A.subs.has(k), k => { A.subs.has(k) ? A.subs.delete(k) : A.subs.add(k); });
    chipSet("a-rt-sess", Object.entries(TDSessions.list).map(([k, v]) => [k, v.label]), k => A.rtSession === k, k => { A.rtSession = k; A.rtSymbol = TDSessions.list[k].symbols[0]; fillRtSymbols(); A.selected = null; startRt(); });
    chipSet("a-rt-tf", Object.keys(TFS).map(k => [k, k]), k => A.rtTf === k, k => { A.rtTf = k; startRt(); });
    const ov = $("a-overlays"); ov.replaceChildren();
    for (const [k, label] of [["vwap", "VWAP"], ["ema9", "EMA 9"], ["ema20", "EMA 20"], ["bb", "Bollinger 20,2"]])
      ov.append(el("button", { class: "chip", type: "button", "aria-pressed": String(A.overlays.has(k)), onclick: () => { A.overlays.has(k) ? A.overlays.delete(k) : A.overlays.add(k); renderChips(); render(); } }, label));
    const sc = $("a-strats"); sc.replaceChildren();
    for (const s of TD.STRATEGIES)
      sc.append(el("button", { class: "chip", type: "button", "aria-pressed": String(A.strats.has(s.id)), title: `${s.name} (${s.trader})`, onclick: () => { A.strats.has(s.id) ? A.strats.delete(s.id) : A.strats.add(s.id); renderChips(); renderPlaybook(); render(); } }, `${TAGS[s.id]} ${s.trader.split(" ")[0]}`));
  }

  async function refreshReplay() {
    $("a-status").className = "hint"; $("a-status").textContent = "Loading bars…";
    if (A.trades?.sym !== A.ticker) loadTrades(A.ticker);
    try { A.view = await replayData(); $("a-status").textContent = "Replay: the chart, the read and the signals use only bars up to the as-of time. Move the slider to step through the day."; }
    catch (e) { A.view = null; $("a-status").className = "notice"; $("a-status").textContent = e.message; }
    const n = App.st.market[A.ticker]?.days?.[A.date]?.length || 78;
    $("a-asof").max = n - 1; if (A.asof == null) $("a-asof").value = n - 1;
    $("a-asof-label").textContent = A.view ? TD.fmtTime(A.view.bars.at(-1)[0] + 5) + " ET" : "";
    A.tm = null; render();
  }

  // ---------- views and boot ----------
  function showView(name) {
    // My Practice is the analysis view in practice mode: the same chart, with the trade ticket and the journal.
    const analysis = name === "analysis" || name === "practice";
    A.practice = name === "practice"; $("view-analysis").classList.toggle("practice", A.practice);
    for (const v of ["home", "desk", "analysis"]) $("view-" + v).hidden = v !== (analysis ? "analysis" : name);
    for (const v of ["home", "desk", "analysis", "practice"]) $("tab-" + v).setAttribute("aria-current", String(v === name));
    if (A.practice) TDPractice.enter(); else TDPractice.leave();
    if (A.practice && !A.practiceSeen) { A.practiceSeen = true; A.show.delete("szones"); } // a clean chart to trade on: the session bands stay one click away
    if (A.practice && A.booted && A.src !== "rt") { stopLive(); A.src = "rt"; $("asrc-rt").checked = true; } // own trades need the real-time bars
    if (analysis) { if (!A.booted) bootAnalysis(); else { renderChips(); if (A.src === "rt") startRt(); render(); } } else { stopLive(); stopRt(); }
    if (name === "desk") App.render();
    if (name === "home") window.TDHome?.enter(); else window.TDHome?.leave();
    if (!analysis && A.src === "live") A.resumeLive = true;
    if (analysis && A.resumeLive) { A.resumeLive = false; startLive(); }
  }
  const go = name => { history.replaceState(null, "", "#" + name); showView(name); };
  async function bootAnalysis() {
    A.booted = true;
    $("a-ticker").replaceChildren(...UNIVERSE.map(t => el("option", { value: t }, t))); $("a-ticker").value = A.ticker;
    $("a-symbol").replaceChildren(...LIVE_SYMBOLS.map(s => el("option", { value: s }, s)));
    fillRtSymbols();
    $("a-rt-symbol").onchange = e => { A.rtSymbol = e.target.value; A.selected = null; startRt(); };
    $("achart").addEventListener("dblclick", () => window.resetBigView?.());
    await App.ready;
    const dates = TD.replayableDates(App.st.market);
    A.date = dates.at(-1);
    $("a-date").replaceChildren(...dates.slice().reverse().map(d => el("option", { value: d }, d))); $("a-date").value = A.date;
    $("a-ticker").onchange = e => { A.ticker = e.target.value; A.asof = null; A.selected = null; refreshReplay(); };
    $("a-date").onchange = e => { A.date = e.target.value; A.asof = null; A.selected = null; refreshReplay(); };
    $("a-asof").oninput = e => { A.asof = Number(e.target.value); refreshReplay(); };
    $("a-symbol").onchange = e => { A.symbol = e.target.value; startLive(); };
    $("a-interval").onchange = e => { A.interval = e.target.value; startLive(); };
    $("a-search-form").addEventListener("submit", e => { e.preventDefault(); const q = $("a-search").value.trim(); if (q) searchSymbols(q); });
    document.querySelectorAll('input[name="asrc"]').forEach(r => (r.onchange = () => {
      A.src = r.value; A.selected = null; A.tm = null;
      stopLive(); stopRt();
      if (A.src === "live") startLive(); else if (A.src === "rt") startRt(); else refreshReplay();
      render();
    }));
    renderChips(); renderPlaybook(); TDZoneStudy.load(render);
    fetch("backtest.json").then(r => (r.ok ? r.json() : null)).then(b => { A.backtest = b; renderPlaybook(); }).catch(() => {});
    fetch("world-results.json").then(r => (r.ok ? r.json() : null)).then(w => w && renderWorld(w)).catch(() => {});
    // Served by the local desk: open on the real-time feed. Elsewhere (claude.ai) start on replay.
    if (/^(localhost|127.0.0.1)$/.test(location.hostname) || A.practice) { openLinked(); A.src = "rt"; $("asrc-rt").checked = true; startRt(); render(); } else refreshReplay();
  }
  $("tab-home").onclick = () => go("home");
  $("tab-desk").onclick = () => go("desk");
  $("tab-analysis").onclick = () => go("analysis");
  $("tab-practice").onclick = () => go("practice");
  $("a-full").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $("achart").closest(".big-chart").requestFullscreen()).catch(() => {});
  $("home-go-desk").onclick = () => go("desk");
  $("home-go-analysis").onclick = () => go("analysis");
  window.addEventListener("resize", () => render());
  const hashView = () => ({ "#desk": "desk", "#analysis": "analysis", "#practice": "practice" }[location.hash.split("?")[0]]);
  showView(hashView() || "home");
  // A #practice (or #desk, #analysis) link opens that tab even when the page is already loaded, as the app menu does.
  window.addEventListener("hashchange", () => { if (A.booted && openLinked()) { A.src = "rt"; $("asrc-rt").checked = true; showView(hashView() || "analysis"); } else if (hashView()) showView(hashView()); });
})();
