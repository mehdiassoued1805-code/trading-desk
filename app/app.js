// Trading Desk page: runs replay sessions in the browser with the same engine
// the tests use, saves each finished session to the artifact's database, and
// lets you approve or reject the Coach's rule changes.
(function () {
  const TD = window.TD;
  const UNIVERSE = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
  const DEFAULT_WATCH = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "XOM", "PLTR", "COIN", "MU"];
  const AGENTS = [
    ["head_trader", "Head Trader", "Runs the loop, makes the TRADE / NO TRADE call"],
    ["market_regime", "Market Regime", "Classifies the day before the open"],
    ["chart_scanner", "Chart Scanner", "Finds setups on the watchlist"],
    ["news_catalyst", "News & Catalyst", "Event risk and ticker catalysts"],
    ["entry_timer", "Entry Timer", "Exact trigger, or a one-line rejection"],
    ["exit_planner", "Exit Planner", "Stop, targets, trail and time stop"],
    ["risk_manager", "Risk Manager", "Sizing and the veto"],
    ["coach", "Coach / Journal", "Reviews the session, proposes rule changes"],
  ];
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v != null) n.setAttribute(k, v);
    }
    kids.flat().forEach(c => c != null && n.append(c.nodeType ? c : document.createTextNode(String(c))));
    return n;
  };
  const money = v => (v == null ? "—" : `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const signed = v => (v == null ? "—" : `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`);
  const cls = v => (v > 0 ? "pos" : v < 0 ? "neg" : "");

  const st = {
    market: {}, dates: [], catalystDates: [], watch: [...DEFAULT_WATCH], S: null, timer: null, catalysts: null,
    db: null, sessions: [], proposals: {}, rulesDoc: null, view: null, chartTicker: null, decFilter: "all",
    openTrade: null, writeBlocked: false, freshAgents: new Set(),
  };
  let markReady;
  const ready = new Promise(r => (markReady = r));

  // ---------- motion ----------
  const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  st.barProgress = 1; st.seen = new Set(); st.lastTrades = { date: null, n: 0 };
  const ease = p => 1 - (1 - p) ** 3;
  // The bar that just closed grows in over most of the step interval.
  function animateBar() {
    cancelAnimationFrame(st.raf);
    if (reduceMotion()) { st.barProgress = 1; return; }
    const dur = Math.min(320, Number($("speed").value) * 0.75), t0 = performance.now();
    const frame = now => {
      const p = Math.min(1, (now - t0) / dur);
      st.barProgress = ease(p);
      const d = current();
      if (d?.live) { renderChart(d); renderEquity(d); }
      if (p < 1) st.raf = requestAnimationFrame(frame); else st.barProgress = 1;
    };
    st.raf = requestAnimationFrame(frame);
  }
  function tweenNum(node, to, fmt) {
    const from = node._v ?? to; node._v = to;
    cancelAnimationFrame(node._raf);
    if (reduceMotion() || from === to) { node.textContent = fmt(to); return; }
    node.textContent = fmt(from);
    const t0 = performance.now();
    const f = now => { const p = Math.min(1, (now - t0) / 420); node.textContent = fmt(from + (to - from) * ease(p)); if (p < 1) node._raf = requestAnimationFrame(f); };
    node._raf = requestAnimationFrame(f);
  }
  function replay(node, cls) { node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls); }
  const isNew = key => (st.seen.has(key) ? false : (st.seen.add(key), true));

  async function loadTicker(sym) {
    if (st.market[sym]) return st.market[sym];
    const r = await fetch(`bars/${sym}.json`);
    if (!r.ok) throw new Error(`Couldn't load ${sym} bars (HTTP ${r.status})`);
    return (st.market[sym] = await r.json());
  }
  async function loadCatalysts(date) {
    if (!st.catalystDates.includes(date)) return null;
    const r = await fetch(`catalysts/${date}.json`);
    return r.ok ? r.json() : null;
  }
  const activeRules = () => ({ ...TD.DEFAULT_RULES, ...(st.rulesDoc?.rules || {}) });
  const savedSorted = () => [...st.sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const status = (msg, warn) => { const s = $("status"); s.textContent = msg; s.className = warn ? "notice" : "hint"; };

  // ---------- controls ----------
  function renderWatch() {
    const box = $("watchlist"); box.replaceChildren();
    for (const t of UNIVERSE) {
      box.append(el("button", { class: "chip", type: "button", "aria-pressed": String(st.watch.includes(t)), disabled: st.S ? "" : null,
        onclick: () => { st.watch = st.watch.includes(t) ? st.watch.filter(x => x !== t) : [...st.watch, t]; renderWatch(); syncButtons(); } }, t));
    }
    const n = st.watch.length;
    $("wl-count").textContent = `(${n} selected${n < 10 || n > 20 ? ", choose 10–20" : ""})`;
  }
  function syncButtons() {
    const running = !!st.timer, has = !!st.S, done = st.S?.done, ok = st.watch.length >= 10 && st.watch.length <= 20 && st.dates.length;
    const live = !!st.livePaper; // live paper drives itself: Reset stops it
    $("start").disabled = live || running || done || !ok;
    $("start").textContent = has && !done ? "Resume" : "Start";
    $("pause").disabled = !running;
    $("step").disabled = live || running || done || !ok;
    $("reset").disabled = !has && !live;
    $("date").disabled = has || live;
  }
  async function ensureSession() {
    if (st.S) return st.S;
    const date = $("date").value;
    status(`Loading real bars for ${st.watch.length + 2} tickers…`);
    await Promise.all(["SPY", "QQQ", ...st.watch].map(loadTicker));
    st.catalysts = await loadCatalysts(date);
    const last = savedSorted()[0];
    st.S = TD.createSession({ market: st.market, date, watchlist: [...st.watch], rules: activeRules(), catalysts: st.catalysts,
      startEquity: last ? last.endEquity : undefined });
    st.view = { kind: "live" }; st.chartTicker = st.watch[0]; st.openTrade = null;
    status(`Replaying ${date} bar by bar. Agents see only bars that have closed.${st.catalysts ? "" : " No news or calendar data was gathered for this date: the News agent says so on every call."}`);
    renderWatch();
    return st.S;
  }
  function stepOnce() {
    const S = st.S; if (!S || S.done) return;
    const before = JSON.stringify(S.agentLatest);
    S.step();
    st.freshAgents = new Set(Object.keys(S.agentLatest).filter(k => JSON.stringify(S.agentLatest[k]) !== JSON.stringify(JSON.parse(before)[k])));
    if (S.done) finish();
    st.barProgress = reduceMotion() ? 1 : 0;
    render();
    animateBar();
  }
  async function onStart() {
    try { await ensureSession(); } catch (e) { status(e.message, true); return; }
    clearInterval(st.timer);
    st.timer = setInterval(() => { stepOnce(); if (st.S?.done) { clearInterval(st.timer); st.timer = null; syncButtons(); } }, Number($("speed").value));
    syncButtons();
  }
  function onPause() { clearInterval(st.timer); st.timer = null; syncButtons(); status("Paused. Step moves one 5-minute bar."); }
  async function onStep() { try { await ensureSession(); } catch (e) { status(e.message, true); return; } stepOnce(); syncButtons(); }
  function onReset() {
    if (st.livePaper) { $("mode-replay").checked = true; stopLivePaper(); }
    clearInterval(st.timer); st.timer = null; st.S = null; st.view = st.sessions.length ? { kind: "saved", id: savedSorted()[0].id } : null;
    renderWatch(); syncButtons(); render(); status("Reset. Pick a date and watchlist, then Start.");
  }

  // ---------- live paper (local desk only) ----------
  // Today's session through the same engine as a replay, on the bars the local desk
  // has fetched so far. Every 30 s it re-reads them; when a new 5-minute bar has
  // closed it rebuilds the session from the open (same rules, same result) and shows it.
  const LOCAL = /^(localhost|127.0.0.1)$/.test(location.hostname);
  const nyDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  async function liveTick() {
    try {
      for (const s of ["SPY", "QQQ", ...st.watch]) delete st.market[s];
      await Promise.all(["SPY", "QQQ", ...st.watch].map(loadTicker));
    } catch (e) { status(`Live paper: couldn't read the desk's bars (${e.message}). Retrying in 30 seconds.`, true); return; }
    if (!st.livePaper) return;
    st.dates = TD.replayableDates(st.market);
    const today = nyDate(), bars = st.market.SPY.days[today];
    if (!bars?.length) {
      const now = new Date(), nyNow = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
      const open = new Date(new Date(nyNow).setHours(9, 30, 0, 0) + (now - nyNow)); // 09:30 New York in this computer's time
      status(`Live paper is on and waiting for the US open: 09:30 New York, ${open.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} your time. It checks the desk's feed every 30 seconds and starts by itself.`);
      return;
    }
    if (st.S && st.liveBars === bars.length) return;
    st.liveBars = bars.length;
    st.catalysts = await loadCatalysts(today);
    const S = TD.createSession({ market: st.market, date: today, watchlist: [...st.watch], rules: activeRules(), catalysts: st.catalysts, startEquity: savedSorted()[0]?.endEquity });
    S.runToEnd();
    const over = bars.at(-1)[0] >= 955;
    if (!over) S.done = false; // the day isn't over: more bars are coming
    st.S = S; st.view = { kind: "live" }; st.chartTicker = st.watch.includes(st.chartTicker) ? st.chartTicker : st.watch[0];
    $("date").value = today; renderWatch(); syncButtons(); render();
    const stats = S.result().stats;
    if (over) { stopLivePaper(); S.done = true; finish(); return; }
    status(`Live paper · ${today} · ${bars.length} bars so far, last closed ${TD.fmtTime(bars.at(-1)[0] + 5)} ET · ${stats.trades} trades. Agents see only closed bars; paper fills only. Checks for a new bar every 30 seconds.`);
  }
  function startLivePaper() {
    clearInterval(st.timer); st.timer = null; st.S = null;
    st.livePaper = true; st.liveBars = 0; syncButtons();
    status("Live paper: reading today's bars from the local desk…");
    liveTick(); st.liveTimer = setInterval(liveTick, 30000);
  }
  function stopLivePaper() { st.livePaper = false; clearInterval(st.liveTimer); st.liveTimer = null; syncButtons(); }

  // ---------- finishing and saving ----------
  async function finish() {
    const S = st.S, res = S.result();
    res.coach = TD.coachReview(res, st.market, st.catalysts);
    res.catalystsGathered = !!st.catalysts;
    res.calendar = st.catalysts?.events || [];
    const id = `${res.date}_${Date.now()}`;
    st.lastLive = { ...res, id, createdAt: new Date().toISOString() };
    status(`Session over. ${res.stats.trades} trades, P&L ${signed(res.stats.net_pnl)}. Saving…`);
    if (!st.db) { status("Session over. It isn't saved: this view has no database access.", true); return; }
    try {
      await st.db.collection("sessions").doc(id).set(st.lastLive);
      for (const p of res.coach.proposals) {
        await st.db.collection("proposals").doc(`${id}-${p.id.split("-").pop()}`).set({ ...p, id: `${id}-${p.id.split("-").pop()}`, sessionId: id, date: res.date, status: "pending" });
      }
      status(`Session ${res.date} saved. Review the Coach's proposals on the right.`);
      st.S = null; st.view = { kind: "saved", id }; renderWatch(); syncButtons();
    } catch (e) {
      st.writeBlocked = true;
      status(e.code === "quota_exceeded" ? "Not saved: this dashboard's storage is full. Delete old sessions to save new ones." : `Not saved: ${e.message}`, true);
    }
  }
  async function decide(p, verdict) {
    if (!st.db) return;
    try {
      const at = new Date().toISOString();
      await st.db.collection("proposals").doc(p.id).set({ ...p, status: verdict, decidedAt: at });
      if (verdict === "approved") {
        const cur = activeRules(), next = TD.applyProposal(cur, p);
        const changed = {}; for (const k of Object.keys(TD.DEFAULT_RULES)) if (JSON.stringify(next[k]) !== JSON.stringify(TD.DEFAULT_RULES[k])) changed[k] = next[k];
        await st.db.doc("rules/active").set({ rules: changed, version: (st.rulesDoc?.version || 0) + 1, updatedAt: at,
          changes: [...(st.rulesDoc?.changes || []), { proposal: p.id, rule: p.rule, from: cur[p.rule], to: p.to, at }] });
      }
    } catch (e) { st.writeBlocked = true; status(`Couldn't record that: ${e.message}`, true); render(); }
  }

  // ---------- what the page shows ----------
  function current() {
    if (st.view?.kind === "live" && st.S?.done && st.lastLive?.date === st.S.date) {
      return { ...st.lastLive, live: false, open: [], equity: st.lastLive.endEquity }; // finished but not saved
    }
    if (st.view?.kind === "live" && st.S) {
      const S = st.S, m = S.minute(), res = S.result();
      return { ...res, live: true, minute: m, open: S.book.open, unrealized: S.book.unrealized,
        equity: S.book.startEquity + S.book.realized + S.book.unrealized, coach: null };
    }
    const doc = st.view?.kind === "saved" ? st.sessions.find(s => s.id === st.view.id) || (st.lastLive?.id === st.view.id ? st.lastLive : null) : null;
    return doc ? { ...doc, live: false, open: [], equity: doc.endEquity } : null;
  }
  function render() {
    const d = current();
    const clock = d?.live ? (d.minute != null ? TD.fmtTime(d.minute + 5) : "09:30") : d ? "Closed" : "--:--";
    if ($("clock").textContent !== clock) { $("clock").textContent = clock; if (d?.live) replay($("clock"), "tick"); }
    renderKpis(d); renderAgents(d); renderChart(d); renderEquity(d); renderDaily(); renderOpen(d); renderTrades(d); renderDecisions(d); renderCoach(d); renderSessions();
  }
  function renderKpis(d) {
    const set = (id, v, c, s) => { $(id).textContent = v; $(id).className = "v " + (c || ""); if (s != null) $(id + "-s").textContent = s; };
    if (!d) { ["k-eq", "k-pnl", "k-win", "k-exp", "k-dd"].forEach(id => { $(id)._v = undefined; set(id, "—"); }); return; }
    const pnl = d.equity - d.startEquity, s = d.stats;
    set("k-eq", "", "", `simulated · started ${money(d.startEquity)}`); tweenNum($("k-eq"), d.equity, money);
    set("k-pnl", "", cls(pnl), `${d.date}${d.live && d.open.length ? " · incl. unrealized" : ""}`); tweenNum($("k-pnl"), pnl, signed);
    // Flash the P&L tile when a trade closes, in that trade's colour.
    if (st.lastTrades.date !== d.date) st.lastTrades = { date: d.date, n: d.trades.length };
    else if (d.trades.length > st.lastTrades.n) {
      st.lastTrades.n = d.trades.length;
      if (d.live && !reduceMotion()) replay($("k-pnl").parentElement, d.trades.at(-1).pnl >= 0 ? "flash-up" : "flash-down");
    }
    set("k-win", s.win_rate == null ? "—" : `${s.win_rate}%`, "", `${s.wins} of ${s.trades} closed trades`);
    set("k-exp", s.expectancy_r == null ? "—" : `${s.expectancy_r >= 0 ? "+" : ""}${s.expectancy_r}R`, cls(s.expectancy_r), s.expectancy_usd == null ? "per trade" : `${signed(s.expectancy_usd)} per trade`);
    set("k-dd", "", s.max_drawdown > 0 ? "neg" : "", `${s.max_drawdown_pct}% from the day's peak`); tweenNum($("k-dd"), s.max_drawdown, money);
  }
  function pillFor(key, o) {
    if (!o) return ["idle", "WAITING"];
    const v = o.decision || o.status;
    const map = { TRADE: "ok", APPROVE: "ok", TRIGGERED: "ok", PLANNED: "ok", OK: "ok", DONE: "info", RUNNING: "info", READY: "info",
      "NO TRADE": "idle", VETO: "bad", REJECTED: "bad", NO_TRADE: "bad", EVENT_RISK: "warn", NO_DATA: "warn" };
    if (key === "chart_scanner") return ["info", o.setup || "SCANNING"];
    if (key === "market_regime") return ["info", (o.regime || "").toUpperCase().replace("_", " ")];
    return [map[v] || "info", v];
  }
  function renderAgents(d) {
    const box = $("agents"); box.replaceChildren();
    const latest = { ...(d?.agentLatest || {}), coach: d?.coach || null };
    for (const [key, name, role] of AGENTS) {
      const o = latest[key];
      const [tone, label] = pillFor(key, o);
      const conf = o?.confidence ?? (key === "head_trader" && o?.ticker ? d.decisions?.at(-1)?.confidence : null);
      box.append(el("article", { class: "agent" + (d?.live && st.freshAgents.has(key) ? " fresh" : "") },
        el("div", { class: "agent-top" }, el("span", { class: "agent-name", text: name }), el("span", { class: `pill ${tone}`, text: label })),
        el("div", { class: "agent-role", text: role + (o?.time ? ` · ${o.time}${/\d/.test(o.time) ? " ET" : ""}` : "") }),
        el("div", { class: "agent-out", text: o ? (o.ticker && key !== "head_trader" ? `${o.ticker}: ` : "") + o.reason : key === "coach" ? "Reviews the session after the close." : "No output yet." }),
        conf != null ? el("div", { class: "conf" }, "Confidence", el("span", { class: "bar" }, el("i", { style: `width:${conf}%` })), String(conf)) : null,
        o ? el("details", {}, el("summary", { text: "Latest JSON output" }), el("pre", { text: JSON.stringify(o, null, 2) })) : null));
    }
  }
  function renderChart(d) {
    const tabs = $("chart-tabs"); tabs.replaceChildren();
    if (!d) { drawCandles($("candles"), { bars: [] }); $("chart-title").textContent = "—"; return; }
    const traded = [...new Set([...d.trades.map(t => t.ticker), ...d.open.map(p => p.ticker)])];
    if (!st.chartTicker || !d.watchlist.includes(st.chartTicker)) st.chartTicker = traded[0] || d.watchlist[0];
    for (const t of d.watchlist) {
      tabs.append(el("button", { class: "chip", type: "button", "aria-pressed": String(t === st.chartTicker), onclick: () => { st.chartTicker = t; render(); } },
        t + (traded.includes(t) ? " •" : "")));
    }
    const sym = st.chartTicker;
    $("chart-title").textContent = `${sym} · ${d.date} · 5m`;
    const data = st.market[sym]?.days?.[d.date];
    if (!data) {
      drawCandles($("candles"), { bars: [] });
      loadTicker(sym).then(render).catch(e => status(e.message, true));
      return;
    }
    const bars = d.live ? data.filter(b => b[0] <= d.minute) : data;
    drawCandles($("candles"), { bars, vwap: TD.vwapSeries(bars), trades: d.trades.filter(t => t.ticker === sym), open: d.open.filter(p => p.ticker === sym), readout: $("readout"),
      progress: d.live ? st.barProgress : 1 });
  }
  const renderEquity = d => drawEquity($("equity"), d?.equityCurve || [], d?.startEquity || 0, $("eq-readout"), d?.live ? st.barProgress : 1);
  function renderDaily() {
    const ss = [...st.sessions].sort((a, b) => (a.date + a.createdAt < b.date + b.createdAt ? -1 : 1))
      .map(s => ({ date: s.date, pnl: s.endEquity - s.startEquity, trades: s.stats.trades }));
    drawDaily($("daily"), ss, $("dp-readout"));
  }
  function renderOpen(d) {
    const body = $("open-body"); body.replaceChildren();
    if (!d) return body.append(el("tr", {}, el("td", { colspan: 8, class: "empty", text: "No session." })));
    if (!d.open.length) return body.append(el("tr", {}, el("td", { colspan: 8, class: "empty", text: d.live ? "Flat." : "Flat: every position closed by 15:55." })));
    for (const p of d.open) {
      const bar = st.market[p.ticker].days[d.date].filter(b => b[0] <= d.minute).at(-1);
      const u = (bar[4] - p.entry) * (p.side === "long" ? 1 : -1) * p.sharesLeft;
      body.append(el("tr", {}, el("td", { text: p.ticker }), el("td", { text: p.side }), el("td", { text: p.sharesLeft }), el("td", { text: p.entry }),
        el("td", { text: p.stop }), el("td", { text: p.target1 + (p.t1Hit ? " ✓" : "") }), el("td", { text: p.target2 }), el("td", { class: cls(u), text: signed(u) })));
    }
  }
  function renderTrades(d) {
    const body = $("trade-body"); body.replaceChildren();
    if (!d || !d.trades.length) return body.append(el("tr", {}, el("td", { colspan: 11, class: "empty", text: d ? "No closed trades yet." : "No session." })));
    for (const t of d.trades) {
      const key = `${d.date}-${t.id}`;
      body.append(el("tr", { class: "clickable" + (isNew(`t|${d.id || "live"}|${key}`) ? " row-in" : ""), tabindex: 0, onclick: () => { st.openTrade = st.openTrade === key ? null : key; st.chartTicker = t.ticker; render(); } },
        el("td", { text: t.id }), el("td", { text: t.ticker }), el("td", { text: t.setup }), el("td", { text: t.side }), el("td", { text: t.shares }),
        el("td", { text: `${t.entryTime} @ ${t.entry}` }), el("td", { text: `${t.exitTime} @ ${t.exitAvg}` }),
        el("td", { class: cls(t.r), text: `${t.r >= 0 ? "+" : ""}${t.r}R` }), el("td", { class: cls(t.pnl), text: signed(t.pnl) }),
        el("td", { text: t.exitReason }), el("td", { text: t.triggeredBy })));
      if (st.openTrade === key) {
        const names = { scanner: "Chart Scanner", news: "News & Catalyst", entry: "Entry Timer", exit: "Exit Planner", risk: "Risk Manager", head: "Head Trader" };
        body.append(el("tr", { class: "detail" }, el("td", { colspan: 11 }, el("div", { class: "why" },
          Object.entries(names).flatMap(([k, n]) => [el("b", { text: n }), el("span", { text: t.agents[k]?.reason || "—" })]),
          el("b", { text: "Fills" }), el("span", { text: t.fills.map(f => `${f.time} ${f.why} ${f.shares} @ ${f.price}`).join(" · ") + ` · fees ${money(t.fees)}` })))));
      }
    }
  }
  function renderDecisions(d) {
    const body = $("dec-body"); body.replaceChildren();
    const list = (d?.decisions || []).filter(x => st.decFilter === "all" || x.decision === st.decFilter).slice(-300).reverse();
    if (!list.length) return body.append(el("tr", {}, el("td", { colspan: 7, class: "empty", text: "No decisions yet." })));
    for (const x of list) {
      body.append(el("tr", { class: d.live && isNew(`d|${d.date}|${x.time}|${x.ticker}|${x.setup}`) ? "row-in" : null }, el("td", { text: x.time }), el("td", { text: x.ticker }), el("td", { text: x.setup }), el("td", { text: x.confidence }),
        el("td", { class: x.decision === "TRADE" ? "pos" : "", text: x.decision }), el("td", { text: x.by.replace("_", " ") }), el("td", { class: "wrap", text: x.reason })));
    }
  }
  function renderCoach(d) {
    const box = $("coach"); box.replaceChildren();
    const c = d?.coach;
    box.className = c && isNew(`c|${d.id || d.date}`) ? "stagger" : "";
    const rules = activeRules();
    const changed = Object.keys(TD.DEFAULT_RULES).filter(k => JSON.stringify(rules[k]) !== JSON.stringify(TD.DEFAULT_RULES[k]));
    if (!c) box.append(el("p", { class: "empty", text: d?.live ? "The Coach reviews the session after the close." : "Run a session to get a review." }));
    else {
      const s = c.stats;
      box.append(el("p", { class: "agent-out", text: `${c.date}: ${c.reason}.` }),
        el("div", { class: "coach-stats" }, ...[["Win rate", s.win_rate == null ? "—" : s.win_rate + "%"], ["Average R", s.avg_r ?? "—"], ["Expectancy", s.expectancy_usd == null ? "—" : signed(s.expectancy_usd)], ["Max drawdown", money(s.max_drawdown)]]
          .map(([k, v]) => el("div", {}, el("span", { text: k }), el("span", { class: "mono", text: v })))));
      const m = Object.entries(c.mistakes_by_agent).filter(([, v]) => v.length);
      box.append(el("div", { class: "mistakes" }, el("h3", { text: "Mistakes by agent" }),
        m.length ? m.map(([k, v]) => el("div", {}, el("strong", { text: AGENTS.find(a => a[0] === k)[1] }), el("ul", {}, v.map(x => el("li", { text: x }))))) : el("p", { class: "empty", text: "None found." })));
      box.append(el("h3", { class: "agent-role", text: `Proposed rule changes (${c.proposals.length} of max 3)` }));
      for (const p0 of c.proposals) {
        const pid = d.id ? `${d.id}-${p0.id.split("-").pop()}` : p0.id;
        const p = st.proposals[pid] || { ...p0, id: pid };
        const pending = p.status === "pending";
        const can = pending && st.db && !st.writeBlocked && !d.live;
        box.append(el("div", { class: "prop" },
          el("div", { class: "agent-top" }, el("span", { class: "prop-rule", text: `${p.rule}: ${JSON.stringify(p.from)} → ${JSON.stringify(p.to)}` }),
            el("span", { class: `pill ${p.status === "approved" ? "ok" : p.status === "rejected" ? "bad" : "warn"}`, text: p.status.toUpperCase() })),
          el("div", { class: "agent-role", text: `For the ${AGENTS.find(a => a[0] === p.agent)[1]}` }),
          el("div", { class: "prop-ev", text: p.evidence }),
          pending ? el("div", { class: "btns" },
            el("button", { class: "btn primary", type: "button", disabled: can ? null : "", onclick: () => decide(p, "approved") }, "Approve"),
            el("button", { class: "btn", type: "button", disabled: can ? null : "", onclick: () => decide(p, "rejected") }, "Reject")) : null));
      }
    }
    box.append(el("h3", { class: "agent-role", text: `Rules for the next session${st.rulesDoc ? ` · version ${st.rulesDoc.version}` : " · defaults"}` }),
      el("p", { class: "mono", style: "font-size:12px;margin:0", text: changed.length ? changed.map(k => `${k}: ${JSON.stringify(rules[k])}`).join(" · ") : "No approved changes yet." }));
  }
  function renderSessions() {
    const box = $("sessions"); box.replaceChildren();
    if (st.S) box.append(el("button", { class: "sess", type: "button", "aria-current": String(st.view?.kind === "live"), onclick: () => { st.view = { kind: "live" }; render(); } },
      el("span", { class: "mono", text: st.S.date }), el("span", { text: st.S.done ? "Finished, saving…" : "Replay in progress" }), el("span", { class: "pill info", text: "LIVE" })));
    for (const s of savedSorted()) {
      const pnl = s.endEquity - s.startEquity;
      box.append(el("button", { class: "sess", type: "button", "aria-current": String(st.view?.kind === "saved" && st.view.id === s.id), onclick: () => { st.view = { kind: "saved", id: s.id }; st.openTrade = null; render(); } },
        el("span", { class: "mono", text: s.date }), el("span", { text: `${s.stats.trades} trades · ${s.regime.regime.replace("_", " ")}` }), el("span", { class: "mono " + cls(pnl), text: signed(pnl) })));
    }
    if (!st.S && !st.sessions.length) box.append(el("p", { class: "empty", text: st.db ? "No saved sessions yet. Run one and it appears here." : "Saved sessions need database access, which this view doesn't have." }));
  }

  // ---------- boot ----------
  async function boot() {
    $("start").onclick = onStart; $("pause").onclick = onPause; $("step").onclick = onStep; $("reset").onclick = onReset;
    $("speed").onchange = () => { if (st.timer) onStart(); };
    document.querySelectorAll('input[name="decf"]').forEach(r => (r.onchange = () => { st.decFilter = r.value; render(); }));
    if (LOCAL) { // served by the local desk, which has today's bars
      const live = $("mode-live"); live.disabled = false; live.closest("label").classList.remove("off"); live.closest("label").title = "Today's session, updated as each 5-minute bar closes";
      live.onchange = () => live.checked && startLivePaper();
      $("mode-replay").onchange = () => { if ($("mode-replay").checked && st.livePaper) { stopLivePaper(); onReset(); } };
    }
    renderWatch(); syncButtons(); render();
    try {
      const [spy, idx] = await Promise.all([loadTicker("SPY"), fetch("catalysts/index.json").then(r => (r.ok ? r.json() : { dates: [] }))]);
      st.catalystDates = idx.dates || [];
      st.dates = TD.replayableDates(st.market);
      // Served by the local live desk, the newest day may still be running. Same session engine, bars so far only.
      const running = dt => location.pathname.startsWith("/app") && st.market.SPY.days[dt].at(-1)[0] < 955;
      $("date").replaceChildren(...st.dates.slice().reverse().map(dt => el("option", { value: dt }, `${dt}${running(dt) ? " · LIVE PAPER, bars so far" : ""}${st.catalystDates.includes(dt) ? " · news gathered" : ""}`)));
    } catch (e) { status(`Couldn't load the price data: ${e.message}`, true); }
    markReady();
    syncButtons();

    const db = await window.claude?.use?.("db").catch(() => null);
    if (!db) { st.db = null; status(location.pathname.startsWith("/app") ? "Local Live Paper mode: the newest date uses today's bars so far, through the same engine as every replay. Nothing is saved here." : "This view has no database access: replays run, but nothing is saved.", true); render(); return; }
    st.db = db;
    let loaded = false;
    const timer = setTimeout(() => { if (!loaded) status("Saved sessions can't be reached yet. Replays still run.", true); }, 10000);
    db.collection("sessions").orderBy("createdAt", "desc").limit(60).onSnapshot(snap => {
      if (!snap.metadata.fromCache) { loaded = true; clearTimeout(timer); }
      st.sessions = snap.docs.map(x => ({ id: x.id, ...x.data() }));
      if (!st.view && st.sessions.length) st.view = { kind: "saved", id: savedSorted()[0].id };
      render();
    }, e => { clearTimeout(timer); status(`Saved sessions unavailable (${e.code}).`, true); });
    db.collection("proposals").onSnapshot(snap => { st.proposals = Object.fromEntries(snap.docs.map(x => [x.id, { id: x.id, ...x.data() }])); render(); }, () => {});
    db.doc("rules/active").onSnapshot(snap => { st.rulesDoc = snap.exists ? snap.data() : null; render(); }, () => {});
  }
  window.addEventListener("resize", () => { if (!$("view-desk").hidden) render(); });
  window.TDApp = { el, UNIVERSE, loadTicker, st, render, ready };
  boot();
})();
