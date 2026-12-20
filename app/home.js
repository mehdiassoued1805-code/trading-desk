// Home: the €50 paper test at a glance, the champion strategy, a live chart,
// what the agents bought and sold, and the agent team working in a star.
(function () {
  const TD = window.TD, App = window.TDApp, el = App.el;
  const $ = id => document.getElementById(id);
  const reduce = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const AGENTS = [["HT", "Head Trader"], ["MR", "Market Regime"], ["CS", "Chart Scanner"], ["NC", "News"], ["ET", "Entry Timer"], ["EP", "Exit Planner"], ["RM", "Risk Manager"], ["CO", "Coach"]];
  const SYMBOLS = [["xyz:NVDA", "NVDA"], ["xyz:AAPL", "AAPL"], ["xyz:AMD", "AMD"], ["xyz:SP500", "S&P 500"], ["xyz:XYZ100", "Nasdaq 100"], ["BTC", "Bitcoin"], ["ETH", "Ether"], ["xyz:SILVER", "Silver"], ["xyz:CL", "Oil"]];
  const TYPES = [["candles", "Candles"], ["heikin", "Heikin-Ashi"], ["ohlc", "Bars"], ["line", "Line"], ["area", "Area"]];
  const H = { state: null, days: {}, symbol: "xyz:NVDA", interval: "5m", type: "candles", bars: null, source: "", err: null, unwatch: null, mcp: undefined, pick: null, visible: false };
  const eur = v => `${v < 0 ? "−" : ""}€${Math.abs(v).toFixed(2)}`;
  const fmtET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  // ---------- star constellation background ----------
  const sky = { stars: [], packets: [], pulse: new Array(8).fill(0), last: 0, spawn: 0 };
  function sizeSky() {
    const cv = $("home-stars"), r = cv.parentElement.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    cv.style.width = r.width + "px"; cv.style.height = r.height + "px";
    sky.w = r.width; sky.h = r.height; sky.dpr = dpr;
    sky.stars = Array.from({ length: Math.round(r.width * r.height / 9000) }, () => ({ x: Math.random() * r.width, y: Math.random() * r.height, r: Math.random() * 1.3 + 0.3, p: Math.random() * 6.28 }));
  }
  function nodes(t) {
    // The star lives in the hero band at the top of Home, above the cards.
    const cx = sky.w * 0.5, cy = 165, R = Math.min(sky.w * 0.42, 190);
    return AGENTS.map((_, k) => {
      const a = t * 0.00004 + k * Math.PI / 4 - Math.PI / 2;
      return { x: cx + Math.cos(a) * R + Math.sin(t * 0.0007 + k) * 9, y: cy + Math.sin(a) * 118 + Math.cos(t * 0.0009 + k * 2) * 7 };
    });
  }
  function drawSky(t) {
    const cv = $("home-stars"), ctx = cv.getContext("2d"), css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const acc = css("--accent"), fg = css("--fg"), muted = css("--muted"), font = css("--mono");
    ctx.setTransform(sky.dpr, 0, 0, sky.dpr, 0, 0); ctx.clearRect(0, 0, sky.w, sky.h);
    for (const s of sky.stars) { ctx.globalAlpha = 0.25 + 0.35 * Math.sin(t * 0.0015 + s.p) ** 2; ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.28); ctx.fill(); }
    const N = nodes(t);
    // The star: each agent hands work to the agent three seats along ({8/3} star polygon).
    ctx.strokeStyle = acc; ctx.lineWidth = 1;
    for (let k = 0; k < 8; k++) { const a = N[k], b = N[(k + 3) % 8]; ctx.globalAlpha = 0.16; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    // Work packets travelling along the star's edges.
    const dt = Math.min(64, t - (sky.last || t)); sky.last = t; sky.spawn -= dt;
    if (sky.spawn <= 0 && sky.packets.length < 14) { const k = Math.floor(Math.random() * 8); sky.packets.push({ from: k, to: (k + 3) % 8, p: 0, v: 0.00035 + Math.random() * 0.00035 }); sky.spawn = 260; }
    for (const pk of sky.packets) {
      pk.p += pk.v * dt; const a = N[pk.from], b = N[pk.to];
      for (let j = 0; j < 6; j++) { const q = Math.max(0, pk.p - j * 0.025); ctx.globalAlpha = (1 - j / 6) * 0.9; ctx.fillStyle = acc; ctx.beginPath(); ctx.arc(a.x + (b.x - a.x) * q, a.y + (b.y - a.y) * q, 2.4 - j * 0.3, 0, 6.28); ctx.fill(); }
      if (pk.p >= 1) sky.pulse[pk.to] = 1;
    }
    sky.packets = sky.packets.filter(p => p.p < 1);
    // The agents.
    N.forEach((n, k) => {
      sky.pulse[k] = Math.max(0, sky.pulse[k] - dt * 0.0016);
      if (sky.pulse[k] > 0) { ctx.globalAlpha = sky.pulse[k] * 0.45; ctx.fillStyle = acc; ctx.beginPath(); ctx.arc(n.x, n.y, 16 + 18 * (1 - sky.pulse[k]), 0, 6.28); ctx.fill(); }
      ctx.globalAlpha = 1; ctx.fillStyle = css("--panel"); ctx.strokeStyle = acc; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(n.x, n.y, 15, 0, 6.28); ctx.fill(); ctx.stroke();
      ctx.fillStyle = fg; ctx.font = `600 10px ${font}`; ctx.textAlign = "center"; ctx.fillText(AGENTS[k][0], n.x, n.y + 3.5);
      ctx.fillStyle = muted; ctx.font = `10px ${font}`; ctx.fillText(AGENTS[k][1], n.x, n.y + 30); ctx.textAlign = "start";
    });
    ctx.globalAlpha = 1;
  }
  function loop(t) {
    if (!H.visible || document.hidden) { H.raf = null; return; }
    drawSky(t); H.raf = requestAnimationFrame(loop);
  }
  function startSky() {
    sizeSky();
    if (reduce()) { drawSky(0); return; }
    if (!H.raf) H.raf = requestAnimationFrame(loop);
  }

  // ---------- market clock ----------
  const HOLIDAYS = { "2026-11-26": 0, "2026-11-27": 780, "2026-12-24": 780, "2026-12-25": 0, "2027-01-01": 0, "2027-01-18": 0, "2027-02-15": 0 };
  function etParts(d) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, wd: p.weekday, mins: Number(p.hour) * 60 + Number(p.minute) };
  }
  function marketClock() {
    const now = new Date(), et = etParts(now);
    const offset = now.getHours() * 60 + now.getMinutes() - et.mins; // your clock minus New York's
    const local = m => { const x = ((m + offset) % 1440 + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
    const close = HOLIDAYS[et.date] ?? 960, trading = !["Sat", "Sun"].includes(et.wd) && close !== 0;
    if (trading && et.mins >= 570 && et.mins < close) {
      const left = close - et.mins;
      return { open: true, text: `US market open · closes in ${Math.floor(left / 60)}h ${left % 60}m (${local(close)} your time)` };
    }
    return { open: false, text: `US market closed · opens 09:30 New York (${local(570)} your time) on the next trading day${et.date in HOLIDAYS ? " · holiday hours today" : ""}` };
  }

  // ---------- the €50 test ----------
  function latestDay() {
    const st = H.state; if (!st) return null;
    const pool = st.days.length ? st.days : st.practice;
    const last = pool.at(-1); return last ? H.days[last.date] || null : null;
  }
  function renderTest() {
    const st = H.state, box = $("home-test");
    if (!st) { box.replaceChildren(el("p", { class: "empty", text: "Loading the €50 test…" })); return; }
    const n = st.days.length, pnl = st.equityEur - st.startEur, pct = pnl / st.startEur * 100;
    const practice = st.practice.reduce((s, d) => s + d.pnlEur, 0);
    box.replaceChildren(
      el("div", { class: "hero-num" }, el("span", { id: "home-eq", text: eur(st.equityEur) }), el("span", { class: "hero-chg " + (pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""), text: `${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} € (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)` })),
      el("p", { class: "hero-sub", text: `Paper account that started at ${eur(st.startEur)}. Day ${n} of ${st.plannedDays}.` }),
      el("div", { class: "dots", "aria-label": `${n} of ${st.plannedDays} test days done` }, Array.from({ length: st.plannedDays }, (_, k) => {
        const d = st.days[k]; return el("span", { class: "dot" + (d ? (d.pnlEur >= 0 ? " win" : " loss") : k === n ? " next" : ""), title: d ? `${d.date}: ${eur(d.pnlEur)}, ${d.trades} trades` : "not run yet" });
      })),
      el("p", { class: "hint", text: n < st.plannedDays
        ? `Each weekday morning, around 10:00 your time, the desk trades the last finished US session's real bars with the champion and adds the result here.`
        : "The 7-day test is complete." }),
      el("p", { class: "hint", text: `Practice week before the test (Oct 27 – Nov 2, same rules): ${practice >= 0 ? "+" : ""}${practice.toFixed(2)} €. ${st.assumptions}` }));
    const eqEl = $("home-eq"); if (!reduce() && !H.counted) { H.counted = true; countUp(eqEl, st.startEur, st.equityEur); }
  }
  function countUp(node, from, to) {
    const t0 = performance.now();
    const f = now => { const p = Math.min(1, (now - t0) / 900); node.textContent = eur(from + (to - from) * (1 - (1 - p) ** 3)); if (p < 1) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  }
  function renderChampion() {
    const st = H.state, box = $("home-champ");
    if (!st) return;
    const b = st.backtest;
    box.replaceChildren(
      el("p", { class: "champ-name", text: st.label }),
      el("div", { class: "split-mini" },
        el("div", {}, el("span", { class: "k", text: "Train · 34 sessions" }), el("span", { class: "v " + (b.train.avg_r > 0 ? "pos" : "neg"), text: `${b.train.avg_r >= 0 ? "+" : ""}${b.train.avg_r}R` }), el("span", { class: "s", text: `${b.train.signals} trades · ${b.train.win_rate}% wins` })),
        el("div", {}, el("span", { class: "k", text: "Unseen · 15 sessions" }), el("span", { class: "v " + (b.test.avg_r > 0 ? "pos" : "neg"), text: `${b.test.avg_r >= 0 ? "+" : ""}${b.test.avg_r}R` }), el("span", { class: "s", text: `${b.test.signals} trades · ${b.test.win_rate}% wins` }))),
      el("p", { class: "hint", text: "Why this one: I tested 240 versions of six published methods. None made money on both the training days and the unseen days, so the desk follows the rule set before looking: the best on the training days. Its unseen result was a loss, which is why these 7 days are a real test, not a sure thing." }));
  }
  function tradeLine(t) {
    const long = t.side === "long";
    return [el("span", { class: "tbadge buy", text: long ? "BUY" : "SELL" }), ` ${t.shares} ${t.ticker} at ${t.entryTime} · $${t.entry}`,
      el("span", { class: "arrow", text: " → " }), el("span", { class: "tbadge " + (long ? "sell" : "buy"), text: long ? "SELL" : "BUY" }),
      ` at ${t.exitTime} · $${t.exit ?? "—"} `, el("span", { class: t.pnlEur >= 0 ? "pos mono" : "neg mono", text: `${t.pnlEur >= 0 ? "+" : ""}${t.pnlEur.toFixed(2)} €` }),
      el("span", { class: "hint", text: ` · ${t.exitReason}` })];
  }
  function renderTrades() {
    const box = $("home-trades"), day = latestDay(); box.replaceChildren();
    if (!day) { box.append(el("p", { class: "empty", text: "No trades yet." })); return; }
    $("home-trades-title").textContent = `What the agents bought and sold · ${day.date}${day.practice ? " (practice, before the test)" : ""}`;
    if (!day.trades.length) box.append(el("p", { class: "empty", text: "No trades that day: no setup passed every agent." }));
    day.trades.forEach((t, k) => box.append(el("button", { class: "trade-line" + (H.pick === k ? " on" : ""), type: "button", onclick: () => { H.pick = H.pick === k ? null : k; renderTrades(); } }, tradeLine(t))));
    const passed = day.decisions.filter(d => d.decision !== "TRADE");
    if (passed.length) box.append(el("p", { class: "hint", text: `Risk Manager said no ${passed.length} time${passed.length > 1 ? "s" : ""}, e.g. ${passed[0].ticker} at ${passed[0].time}: ${passed[0].reason}.` }));
    if (day.tjr) {
      box.append(el("p", { class: "hint", text: `TJR account, same day: ${day.tjr.trades.length} trade${day.tjr.trades.length === 1 ? "" : "s"}, ${eur(day.tjr.pnlEur)}` }));
      day.tjr.trades.forEach(t => box.append(el("div", { class: "trade-line" }, tradeLine(t))));
    }
    const wrap = $("home-trade-chart-wrap");
    if (H.pick == null || !day.trades[H.pick]) { wrap.hidden = true; return; }
    const t = day.trades[H.pick], bars = day.bars?.[t.ticker];
    wrap.hidden = !bars;
    if (bars) {
      $("home-trade-chart-title").textContent = `${t.ticker} · ${day.date} · 5-minute bars`;
      drawCandles($("home-trade-chart"), { bars, vwap: TD.vwapSeries(bars), readout: $("home-trade-readout"),
        trades: [{ side: t.side, entryTime: t.entryTime, entry: t.entry, exitTime: t.exitTime, exitAvg: t.exit ?? bars.at(-1)[4], stop: t.stop, target1: t.target, target2: t.target, pnl: t.pnlEur }] });
    }
  }
  function renderRace() {
    const box = $("home-race"), st = H.state; box.replaceChildren();
    const T = st?.tjr;
    if (!T) { box.append(el("p", { class: "empty", text: "The second account starts on Nov 4." })); return; }
    const sum = ds => ds.reduce((s, d) => s + d.pnlEur, 0);
    const crabelShared = sum(st.days.filter(d => d.date >= T.startDate)), tjrShared = sum(T.days);
    const cell = (name, eq, note, pnl) => el("div", {}, el("span", { class: "k", text: name }), el("span", { class: "v " + (pnl > 0 ? "pos" : pnl < 0 ? "neg" : ""), text: eur(eq) }), el("span", { class: "s", text: note }));
    box.append(el("div", { class: "split-mini accounts" },
      cell("Crabel · main test", st.equityEur, `${st.days.length} days · US stocks · learning rules on · ${crabelShared >= 0 ? "+" : ""}${crabelShared.toFixed(2)} € since Nov 4`, st.equityEur - st.startEur),
      cell("TJR · comparison", T.equityEur, `${T.days.length} days · US stocks · fixed rules · ${tjrShared >= 0 ? "+" : ""}${tjrShared.toFixed(2)} € since Nov 4`, T.equityEur - T.startEur),
      ...(st.world || []).map(a => cell(a.name, a.equityEur, `${a.days.length} days · fixed rules · from Nov 5`, a.equityEur - a.startEur))));
    const recent = (st.world || []).flatMap(a => { const d = a.days.at(-1); return d ? d.trades.map(t => ({ a, d, t })) : []; });
    if (recent.length) box.append(el("div", { class: "trades" }, recent.map(({ a, d, t }) => el("div", { class: "trade-line" },
      el("span", { class: "tbadge " + (t.side === "long" ? "buy" : "sell"), text: t.side === "long" ? "BUY" : "SELL" }), ` ${t.ticker} · ${d.date} · ${t.afterOpen} min after the open, held ${t.heldMin} min `,
      el("span", { class: t.pnlEur >= 0 ? "pos mono" : "neg mono", text: `${t.pnlEur >= 0 ? "+" : ""}${t.pnlEur.toFixed(2)} €` }), el("span", { class: "hint", text: ` · ${t.exitReason} · ${a.group}` })))));
    box.append(el("p", { class: "hint", text: !T.days.length
      ? "TJR's account starts with the Nov 4 session and the Europe and Asia accounts with Nov 5, all to Nov 11. Compare the 'since Nov 4' numbers: Crabel had one extra day."
      : `${tjrShared === crabelShared ? "Level" : tjrShared > crabelShared ? "TJR leads" : "Crabel leads"} after ${T.days.length} shared day${T.days.length === 1 ? "" : "s"}. A few days can't separate skill from luck, so read this as a first look.` }));
  }
  function renderLearning() {
    const box = $("home-learn"), day = latestDay(), st = H.state; box.replaceChildren();
    const c = day?.coach;
    if (!c) { box.append(el("p", { class: "empty", text: "Lessons appear after the first reviewed session." })); return; }
    box.append(el("p", { class: "hint", text: `${day.date}${day.practice ? " (practice)" : ""} · the Coach's notes on every trade:` }));
    for (const j of c.journal.slice(0, 8)) {
      box.append(el("div", { class: "lesson" }, el("span", { class: `pill ${j.tone === "ok" ? "ok" : j.tone === "bad" ? "bad" : j.tone === "info" ? "info" : "idle"}`, text: j.ticker }),
        el("span", {}, el("span", { class: "who", text: `${j.time} · ${j.agent} · ` }), j.text, j.pnlEur != null ? el("span", { class: j.pnlEur >= 0 ? "pos mono" : "neg mono", text: ` ${j.pnlEur >= 0 ? "+" : ""}${j.pnlEur.toFixed(2)} €` }) : "")));
    }
    if (c.journal.length > 8) box.append(el("p", { class: "hint", text: `+${c.journal.length - 8} more notes.` }));
    box.append(el("p", { class: "verdict" + (c.applied ? " changed" : "") }, el("strong", { text: "Coach: " }), c.summary,
      c.proposal ? el("span", { class: "hint", text: ` ${c.proposal.evidence}` }) : ""));
    const hist = st?.ruleHistory || [];
    box.append(el("p", { class: "hint", text: hist.length
      ? `Rule changes so far: ${hist.map(h => `${h.date}: ${h.label} (${h.evidence})`).join(" · ")}`
      : "Rule changes so far: none. A change applies only if it beats the current rules on both halves of every real session so far, and only from the next session." }));
  }
  function renderModel() {
    const box = $("home-model"), m = H.state?.model; box.replaceChildren();
    if (!m) { box.append(el("p", { class: "empty", text: "The model trains before the first test day." })); return; }
    const g = m.gate, pct = x => `${x >= 0 ? "+" : ""}${x}R`;
    box.append(
      el("div", { class: "agent-top" }, el("strong", { text: m.active ? "Filtering trades" : "Watching, not filtering" }),
        el("span", { class: `pill ${m.active ? "ok" : "warn"}`, text: m.active ? "ACTIVE" : "NOT TRUSTED YET" })),
      el("p", { class: "hint", text: `Learns from ${m.trainedOn.examples.toLocaleString()} real signals (${m.trainedOn.sessions} sessions, ${m.trainedOn.winRate}% hit their target) which ones are likely to work, using ${TD.FEATURES?.length || 22} facts known at the signal's bar: volume, gap, trend, RSI, VWAP distance, time, SPY and more.` }),
      el("div", { class: "split-mini" },
        el("div", {}, el("span", { class: "k", text: "Ranking skill, unseen days" }), el("span", { class: "v", text: String(m.oos.auc) }), el("span", { class: "s", text: "0.50 = coin flip, 1.00 = perfect" })),
        el("div", {}, el("span", { class: "k", text: "Filter on unseen days" }), el("span", { class: "v " + (g.second.kept > g.second.all ? "pos" : "neg"), text: `${pct(g.second.all)} → ${pct(g.second.kept)}` }), el("span", { class: "s", text: "average R a trade, all vs kept" }))),
      el("p", { class: "verdict" + (m.active ? " changed" : "") }, m.active
        ? `It beat taking every signal on both unseen halves, so tonight it skips signals expected below ${m.threshold}R.`
        : "It ranks signals a little better than chance, but skipping its low-rated signals didn't improve results on unseen days, so the desk ignores it for now. It retrains each evening with the new day and switches itself on only if it passes."),
      el("p", { class: "hint", text: `Strongest clues: ${m.weights.slice(0, 4).map(w => `${w.feature} (${w.weight > 0 ? "+" : ""}${w.weight})`).join(", ")}. Trained ${new Date(m.trained).toLocaleString()} for ${m.forDate}.` }));
  }
  function renderAgents() {
    const day = latestDay(), st = H.state, box = $("home-agents"); box.replaceChildren();
    const taken = day?.trades.length ?? 0, vetoes = day ? day.decisions.filter(d => d.decision !== "TRADE").length : 0;
    const v = st?.variant || { strategy: "crabel_orb", targetR: null, longOnly: true, window: "day", trend: true };
    const strat = TD.STRATEGIES.find(s => s.id === v.strategy);
    const lines = {
      "Head Trader": day ? `${taken} trade${taken === 1 ? "" : "s"} on ${day.date}` : "Waiting for the first session",
      "Market Regime": `${v.longOnly ? "Long only" : "Long and short"}${v.trend ? ", only on SPY's side of its VWAP" : ", no market filter"}`,
      "Chart Scanner": `Watches 20 tickers for ${strat.trader}'s ${strat.name.toLowerCase()}`,
      "News": "Live headlines and earnings come from Liquid on the Chart Analysis tab",
      "Entry Timer": `Enters on the next bar's open after the signal close${v.window === "am" ? ", first 90 minutes only" : ""}`,
      "Exit Planner": `${v.targetR ? v.targetR + "R target" : "The method's own target"}, flat by 15:55`,
      "Risk Manager": day ? `1% risk per trade · ${vetoes} veto${vetoes === 1 ? "" : "es"} on ${day.date}` : "1% risk per trade, 3% daily stop",
      "Coach": st ? `Writes a lesson after every trade · ${st.ruleHistory?.length || 0} rule change${st.ruleHistory?.length === 1 ? "" : "s"} so far` : "Reviews each day",
    };
    AGENTS.forEach(([code, name]) => box.append(el("div", { class: "mini-agent" }, el("span", { class: "tag-badge", text: code }), el("span", {}, el("strong", { text: name }), el("span", { class: "hint", text: " " + lines[name] })))));
  }

  // ---------- live chart ----------
  function chips(id, list, current, onPick) {
    const box = $(id); box.replaceChildren();
    for (const [v, label] of list) box.append(el("button", { class: "chip", type: "button", "aria-pressed": String(v === current), onclick: () => onPick(v) }, label));
  }
  function renderChartControls() {
    chips("home-syms", SYMBOLS, H.symbol, v => { H.symbol = v; startChart(); });
    chips("home-ints", [["1m", "1m"], ["5m", "5m"], ["15m", "15m"], ["1h", "1h"]], H.interval, v => { H.interval = v; startChart(); });
    chips("home-types", TYPES, H.type, v => { H.type = v; renderChartControls(); sweep(); });
  }
  function sweep() {
    if (!H.bars) { drawPriceChart($("home-chart"), { bars: null }); return; }
    if (reduce()) { drawPriceChart($("home-chart"), { bars: H.bars, type: H.type, readout: $("home-readout") }); return; }
    cancelAnimationFrame(H.sweepRaf); const t0 = performance.now();
    const f = now => { const p = Math.min(1, (now - t0) / 700); drawPriceChart($("home-chart"), { bars: H.bars, type: H.type, reveal: 1 - (1 - p) ** 3, readout: $("home-readout") }); if (p < 1) H.sweepRaf = requestAnimationFrame(f); };
    H.sweepRaf = requestAnimationFrame(f);
  }
  const ERR = { needs_reauth: "Reconnect liquid in claude.ai Settings → Connectors.", server_not_connected: "Add the liquid connector in claude.ai Settings → Connectors.",
    approval_required: "Liquid needs your approval for this page.", not_in_manifest: "Liquid isn't allowed for this page in this view.", server_unavailable: "Liquid didn't answer; it retries in a minute." };
  async function startChart() {
    renderChartControls();
    H.unwatch?.(); H.unwatch = null; H.bars = null; H.err = null;
    if (H.mcp === undefined) H.mcp = await (window.claude?.use?.("mcp") ?? Promise.resolve(null)).catch(() => null);
    if (!H.mcp) return fallbackChart();
    $("home-chart-status").textContent = "Loading Liquid prices…";
    const key = H.symbol + H.interval;
    H.unwatch = H.mcp.watchTool("liquid", "show_chart", { symbol: H.symbol, interval: H.interval, limit: 120 }, ev => {
      if (key !== H.symbol + H.interval) return;
      if (ev.type === "data") {
        const cs = ev.result.payload?.candles || [], first = !H.bars;
        H.bars = cs.map(c => [fmtET.format(new Date(c.timestamp)), +c.open, +c.high, +c.low, +c.close, +c.volume]);
        $("home-chart-status").replaceChildren(el("span", { class: "live-dot", "aria-hidden": "true" }), `Live from Liquid · ${SYMBOLS.find(s => s[0] === H.symbol)?.[1] || H.symbol} · ${H.interval} · times in New York · updates every minute. Stock prices are Liquid perpetual contracts and can differ slightly from the listed stock.`);
        first ? sweep() : drawPriceChart($("home-chart"), { bars: H.bars, type: H.type, readout: $("home-readout") });
      } else {
        $("home-chart-status").replaceChildren(ERR[ev.error.code] || `Liquid call failed (${ev.error.code}).`,
          ["approval_required", "not_in_manifest"].includes(ev.error.code) ? el("button", { class: "btn", type: "button", style: "margin-left:8px", onclick: async () => {
            try { await H.mcp.callTool("liquid", "show_chart", { symbol: H.symbol, interval: H.interval, limit: 120 }); startChart(); } catch (e) { $("home-chart-status").textContent = ERR[e.code] || e.message; } } }, "Allow Liquid") : "");
        if (!H.bars) fallbackChart(true);
      }
    }, { refetchInterval: 60000 });
  }
  async function fallbackChart(keepStatus) {
    const tk = H.symbol.startsWith("xyz:") ? H.symbol.slice(4) : null, yahoo = tk && App.UNIVERSE.includes(tk) ? tk : "NVDA";
    try {
      const d = await App.loadTicker(yahoo), date = Object.keys(d.days).sort().at(-1);
      H.bars = d.days[date].map(b => [TD.fmtTime(b[0]), b[1], b[2], b[3], b[4], b[5]]);
      if (!keepStatus) $("home-chart-status").textContent = `Live prices need the liquid connector in claude.ai. Showing ${yahoo}'s last full session (${date}, Yahoo 5-minute bars) instead.`;
      sweep();
    } catch (e) { $("home-chart-status").textContent = e.message; }
  }

  // ---------- data and lifecycle ----------
  async function loadData() {
    const db = await (window.claude?.use?.("db") ?? Promise.resolve(null)).catch(() => null);
    if (!db) { $("home-test").replaceChildren(el("p", { class: "notice", text: "The €50 test lives in this page's saved data, which this view can't reach. Open the page in claude.ai." })); return; }
    db.doc("forward/state").onSnapshot(s => { H.state = s.exists ? s.data() : null; renderAll(); }, () => {});
    db.collection("forwardDays").onSnapshot(s => { H.days = Object.fromEntries(s.docs.map(x => [x.id, x.data()])); renderAll(); }, () => {});
  }
  function renderAll() { if (!H.visible) return; renderTest(); renderChampion(); renderRace(); renderTrades(); renderLearning(); renderModel(); renderAgents(); }
  function tickClock() { const m = marketClock(); $("home-market").textContent = m.text; $("home-market").className = "market " + (m.open ? "open" : "closed"); }

  let booted = false;
  window.TDHome = {
    enter() {
      H.visible = true;
      if (!booted) { booted = true; loadData(); startChart(); setInterval(tickClock, 30000); }
      tickClock(); renderAll(); startSky(); if (H.bars) sweep();
    },
    leave() { H.visible = false; },
  };
  window.addEventListener("resize", () => { if (H.visible) { sizeSky(); if (reduce()) drawSky(0); if (H.bars) drawPriceChart($("home-chart"), { bars: H.bars, type: H.type, readout: $("home-readout") }); renderTrades(); } });
  document.addEventListener("visibilitychange", () => { if (H.visible && !document.hidden && !reduce() && !H.raf) H.raf = requestAnimationFrame(loop); });
})();
