// Strategy variants and the champion's paper day. A variant is one Strategy
// Lab method plus four switches: target size, long-only, entry window and a
// market-trend filter (only trade the side SPY is on, relative to its VWAP).
(function (root) {
  const TD = root.TD;
  const { C } = TD.BAR;
  const r2 = TD.r2;

  TD.VARIANT_GRID = {
    targetR: [null, 1, 1.5, 2, 3],   // null keeps the method's own target
    longOnly: [false, true],
    window: ["day", "am"],           // am = entries 09:35-11:00 only
    trend: [false, true],
  };
  TD.variantId = v => `${v.strategy}|${v.targetR ?? "own"}|${v.longOnly ? "long" : "both"}|${v.window}|${v.trend ? "trend" : "any"}`;
  TD.variantLabel = v => {
    const s = TD.STRATEGIES.find(x => x.id === v.strategy);
    return `${s.name} (${s.trader}) · ${v.targetR ? v.targetR + "R target" : "its own target"} · ${v.longOnly ? "long only" : "long and short"} · ${v.window === "am" ? "first 90 minutes" : "09:35-15:00"}${v.trend ? " · only with the SPY trend" : ""}`;
  };

  // Every bar where the method fires, before any filter (one detect pass).
  TD.rawDetections = (strat, c) => {
    const out = [];
    for (let i = strat.minBar; i < c.bars.length - 1; i++) {
      const m = c.bars[i][0];
      if (m < 575 || m > 900) continue;
      const s = strat.detect(i, c);
      if (s) out.push({ i, m, s });
    }
    return out;
  };

  // Why a variant's switches refuse a signal, or null if they allow it.
  TD.variantBlock = (v, side, m, spyAbove) => {
    if (v.window === "am" && m > 660) return "after the morning window";
    if (v.longOnly && side < 0) return "long-only rule";
    if (v.trend && spyAbove && spyAbove[m] != null && (side > 0) !== spyAbove[m]) return "against the SPY trend";
    return null;
  };
  // The variant's target replaces the method's own when it sets one.
  TD.variantSignal = (s0, ref, v) => (v.targetR ? { ...s0, target: r2(ref + s0.side * (ref - s0.stop) * s0.side * v.targetR) } : s0);

  // Apply one variant's switches to the raw detections of one ticker-day.
  TD.variantTrades = (raw, bars, v, spyAbove, simOpts = {}) => {
    const out = []; let busy = -1;
    for (const { i, m, s: s0 } of raw) {
      if (i <= busy) continue;
      if (TD.variantBlock(v, s0.side, m, spyAbove)) continue;
      const s = TD.variantSignal(s0, bars[i][C], v);
      const res = TD.simulateSignal(bars, i, s, simOpts);
      if (res.status === "skipped") continue;
      out.push({ i, m, side: s.side, stop: s.stop, target: s.target, note: s.note, result: res });
      busy = res.status === "closed" ? res.exitIdx : bars.length;
    }
    return out;
  };

  // SPY above its session VWAP at each bar close: the trend filter's input.
  TD.spyTrendMap = spyBars => {
    const vw = TD.vwapSeries(spyBars), map = {};
    spyBars.forEach((b, k) => { map[b[0]] = b[C] > vw[k]; });
    return map;
  };

  // The champion's paper day on a small euro account. The Risk Manager's rules
  // apply in time order across the watchlist: 1% risk per trade (fractional
  // shares), at most 3 open positions, no second position in the same ticker,
  // stop after a 3% day loss or 3 losses in a row, 4x intraday buying power.
  // tieBreak: how signals on the same bar are ordered. "relVol" puts the stock
  // most in play first (volume so far vs its 10-day pace); "alpha" is the old A-Z order.
  TD.championDay = ({ market, date, watchlist, variant, equityEur, eurusd, rules = TD.DEFAULT_RULES, model = null, tieBreak = "alpha" }) => {
    const strat = TD.STRATEGIES.find(s => s.id === variant.strategy);
    const spyAbove = TD.spyTrendMap(market.SPY.days[date]);
    const spy = model && TD.spyContext ? TD.spyContext(market, date) : null;
    const cands = [];
    for (const t of watchlist) {
      const days = market[t]?.days; if (!days?.[date]) continue;
      const c = TD.dayContextFor(days, date);
      for (const x of TD.variantTrades(TD.rawDetections(strat, c), c.bars, variant, spyAbove)) {
        // The trained filter scores each signal with what was known at its bar.
        if (spy) { const f = TD.signalFeatures(c, x.i, x, strat.id, spy), p = TD.predictLogistic(model.model, f); x.prob = TD.r2(p); x.ev = TD.r2(TD.expectedR(p, f)); }
        let cum = 0; for (let k = 0; k <= x.i; k++) cum += c.bars[k][TD.BAR.V];
        const pace = c.profile?.cum?.[x.m];
        x.relVol = pace ? r2(cum / pace) : null;
        cands.push({ ticker: t, ...x });
      }
    }
    cands.sort((a, b) => a.m - b.m || (tieBreak === "relVol" ? (b.relVol ?? 0) - (a.relVol ?? 0) : 0) || a.ticker.localeCompare(b.ticker));
    const taken = [], decisions = [];
    const startUsd = equityEur * eurusd;
    for (const x of cands) {
      const entryMin = x.result.entryMin, exitMin = x.result.exitMin ?? 960;
      // A position that exits during this bar is still open at its open.
      const closedBefore = taken.filter(t => t.exitMin < entryMin);
      const realized = closedBefore.reduce((s, t) => s + t.pnlUsd, 0);
      const open = taken.filter(t => t.entryMin <= entryMin && t.exitMin >= entryMin);
      let streak = 0; for (const t of [...closedBefore].sort((a, b) => a.exitMin - b.exitMin)) streak = t.pnlUsd < 0 ? streak + 1 : 0;
      const when = TD.fmtTime(x.m + 5);
      const veto = reason => decisions.push({ time: when, ticker: x.ticker, side: x.side > 0 ? "long" : "short", decision: "NO TRADE", by: "risk_manager", reason, relVol: x.relVol });
      if (model?.active && x.ev != null && x.ev < model.threshold) {
        decisions.push({ time: when, ticker: x.ticker, side: x.side > 0 ? "long" : "short", decision: "NO TRADE", by: "model",
          reason: `Model: ${Math.round(x.prob * 100)}% chance of the target, expected ${x.ev}R, below its ${model.threshold}R bar` });
        continue;
      }
      if (realized <= -rules.dailyLossLimitPct / 100 * startUsd) { veto(`Daily loss limit: ${r2(realized / eurusd)} € today`); continue; }
      if (streak >= rules.maxConsecutiveLosses) { veto(`${streak} losses in a row: done for the day`); continue; }
      if (open.length >= rules.maxOpenPositions) { veto(`${open.length} positions open, max ${rules.maxOpenPositions}`); continue; }
      if (open.some(t => t.ticker === x.ticker)) { veto(`Already in ${x.ticker}: no adding`); continue; }
      const equityUsd = startUsd + realized;
      const rps = Math.abs(x.result.entry - x.stop);
      let shares = Math.floor((rules.riskPerTradePct / 100 * equityUsd / rps) * 1e4) / 1e4;
      const room = Math.max(0, equityUsd * rules.buyingPowerX - open.reduce((s, t) => s + t.entry * t.shares, 0));
      if (shares * x.result.entry > room) shares = Math.floor(room / x.result.entry * 1e4) / 1e4;
      if (shares <= 0) { veto("No buying power left"); continue; }
      const closed = x.result.status === "closed";
      const exitPx = closed ? x.result.exit : null;
      const pnlUsd = closed ? (exitPx - x.result.entry) * x.side * shares : 0;
      taken.push({ ticker: x.ticker, side: x.side > 0 ? "long" : "short", shares, entry: x.result.entry, entryMin, entryTime: TD.fmtTime(entryMin),
        exit: exitPx, exitMin, exitTime: TD.fmtTime(exitMin), exitReason: x.result.reason || "open at the close", stop: x.stop, target: x.target,
        r: x.result.r ?? null, pnlUsd: r2(pnlUsd), pnlEur: r2(pnlUsd / eurusd), why: x.note, prob: x.prob ?? null, ev: x.ev ?? null, relVol: x.relVol });
      decisions.push({ time: when, ticker: x.ticker, side: x.side > 0 ? "long" : "short", decision: "TRADE", by: "head_trader",
        reason: `${x.note}; ${shares} sh, risk ${r2(shares * rps / eurusd)} €` });
    }
    const pnlEur = r2(taken.reduce((s, t) => s + t.pnlEur, 0));
    return { date, variant: TD.variantId(variant), label: TD.variantLabel(variant), eurusd, startEur: r2(equityEur), endEur: r2(equityEur + pnlEur),
      pnlEur, trades: taken, decisions, stats: TD.strategyStats(taken.map(t => ({ result: { status: "closed", r: t.r ?? 0 } }))) };
  };

  // A paper day on a world market (data/world: normalised prices, bar minutes
  // counted from each session's open). Same limits as the US accounts; profit is
  // the trade's R times 1% of the euro equity, so no currency conversion is needed.
  // inProgress: the session is still running, so last-bar flattening is off and
  // undecided trades stay open (exit null, P&L 0) instead of being dropped.
  TD.regionDay = ({ instruments, date, variant, equityEur, rules = TD.DEFAULT_RULES, inProgress = false }) => {
    const strat = TD.STRATEGIES.find(s => s.id === variant.strategy), cands = [];
    for (const inst of instruments) {
      if (!inst.days[date]) continue;
      const c = TD.dayContextFor(inst.days, date);
      for (const x of TD.variantTrades(TD.rawDetections(strat, c), c.bars, variant, null, { flatLast: !inProgress })) {
        if (x.result.status !== "closed" && !(inProgress && x.result.status === "open")) continue;
        let cum = 0; for (let k = 0; k <= x.i; k++) cum += c.bars[k][TD.BAR.V];
        const pace = c.profile?.cum?.[x.m];
        cands.push({ ticker: inst.symbol, relVol: pace ? r2(cum / pace) : 0, ...x });
      }
    }
    cands.sort((a, b) => a.m - b.m || b.relVol - a.relVol || a.ticker.localeCompare(b.ticker));
    const taken = []; let vetoes = 0;
    for (const x of cands) {
      const entryMin = x.result.entryMin, exitMin = x.result.exitMin ?? 9999, isOpen = x.result.status === "open";
      const closed = taken.filter(t => t.exitMin < entryMin), open = taken.filter(t => t.entryMin <= entryMin && t.exitMin >= entryMin);
      const realized = closed.reduce((s, t) => s + t.pnlEur, 0);
      let streak = 0; for (const t of [...closed].sort((a, b) => a.exitMin - b.exitMin)) streak = t.pnlEur < 0 ? streak + 1 : 0;
      if (realized <= -rules.dailyLossLimitPct / 100 * equityEur || streak >= rules.maxConsecutiveLosses
        || open.length >= rules.maxOpenPositions || open.some(t => t.ticker === x.ticker)) { vetoes++; continue; }
      const equity = equityEur + realized, risk = rules.riskPerTradePct / 100 * equity;
      const stopPct = Math.abs(x.result.entry - x.stop) / x.result.entry;
      const room = Math.max(0, equity * rules.buyingPowerX - open.reduce((s, t) => s + t.notional, 0));
      const notional = Math.min(risk / stopPct, room);
      if (notional <= 0) { vetoes++; continue; }
      taken.push({ ticker: x.ticker, side: x.side > 0 ? "long" : "short", entryMin, exitMin, afterOpen: entryMin - 570, heldMin: exitMin - entryMin,
        notional: r2(notional), r: x.result.r ?? null, pnlEur: isOpen ? 0 : r2(x.result.r * risk * (notional / (risk / stopPct))),
        exitReason: isOpen ? "open" : x.result.reason, why: x.note, entry: x.result.entry, exit: x.result.exit ?? null, stop: x.stop, target: x.target });
    }
    const pnlEur = r2(taken.reduce((s, t) => s + t.pnlEur, 0));
    return { date, startEur: r2(equityEur), endEur: r2(equityEur + pnlEur), pnlEur, trades: taken, vetoes };
  };

  // ---------- learning: a lesson per trade, at most one validated change per day ----------
  TD.neighborVariants = v => [
    ...TD.VARIANT_GRID.targetR.filter(t => t !== v.targetR).map(t => ({ ...v, targetR: t })),
    { ...v, window: v.window === "am" ? "day" : "am" }, { ...v, trend: !v.trend }, { ...v, longOnly: !v.longOnly },
  ];

  // Average R of a variant over some sessions, reusing one detect pass per method.
  TD.variantStats = (market, tickers, dates, v, cache = {}) => {
    const strat = TD.STRATEGIES.find(s => s.id === v.strategy), trades = [];
    for (const d of dates) {
      const spy = cache[`spy|${d}`] ||= TD.spyTrendMap(market.SPY.days[d]);
      for (const t of tickers) {
        if (!market[t]?.days?.[d]) continue;
        const k = `${v.strategy}|${t}|${d}`;
        const raw = cache[k] ||= (() => { const c = TD.dayContextFor(market[t].days, d); return { bars: c.bars, det: TD.rawDetections(strat, c) }; })();
        trades.push(...TD.variantTrades(raw.det, raw.bars, v, spy));
      }
    }
    return TD.strategyStats(trades);
  };

  const mins = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  TD.tradeLesson = (t, dayBars) => {
    const held = mins(t.exitTime) - mins(t.entryTime), long = t.side === "long";
    const later = dayBars.filter(b => b[0] > t.exitMin && b[0] < 955).some(b => long ? b[2] >= t.target : b[3] <= t.target);
    if (t.exitReason === "target") return { agent: "Exit Planner", tone: "ok", text: "Hit the target: the breakout ran as planned." };
    if (t.exitReason === "stop" && later) return { agent: "Exit Planner", tone: "bad", text: "Stopped out, then price reached the target later: the stop was too close for this move." };
    if (t.exitReason === "stop" && held <= 10) return { agent: "Chart Scanner", tone: "bad", text: `${held ? `Stopped within ${held} minutes` : "Stopped in the same 5-minute bar it entered"}: the breakout failed straight away.` };
    if (t.exitReason === "stop") return { agent: "Entry Timer", tone: "bad", text: `Stopped after ${held} minutes: the move faded before reaching the target.` };
    return t.pnlEur >= 0
      ? { agent: "Exit Planner", tone: "idle", text: "Closed up at 15:55 without reaching the target: a nearer target would have banked it." }
      : { agent: "Exit Planner", tone: "bad", text: "Held to 15:55 and closed down: a time stop would have cut it sooner." };
  };

  // The Coach's daily review. A change is proposed only if it beats the current
  // rules on BOTH halves of every session so far by at least 0.03R a trade,
  // with 40+ trades in each half: one day's luck can't move the rules.
  TD.forwardCoach = ({ market, tickers, day, variant, dates, cache = {} }) => {
    const journal = day.trades.map(t => ({ ticker: t.ticker, time: t.entryTime, pnlEur: t.pnlEur, ...TD.tradeLesson(t, market[t.ticker].days[day.date]) }));
    for (const d of day.decisions.filter(x => x.decision !== "TRADE"))
      journal.push({ ticker: d.ticker, time: d.time, agent: "Risk Manager", tone: "info", text: `Said no: ${d.reason}.` });
    const half = Math.floor(dates.length / 2), A = dates.slice(0, half), B = dates.slice(half);
    const base = { a: TD.variantStats(market, tickers, A, variant, cache), b: TD.variantStats(market, tickers, B, variant, cache) };
    const tested = TD.neighborVariants(variant).map(v => ({ variant: v, a: TD.variantStats(market, tickers, A, v, cache), b: TD.variantStats(market, tickers, B, v, cache) }));
    const pass = tested.filter(x => x.a.signals >= 40 && x.b.signals >= 40 && x.a.avg_r >= base.a.avg_r + 0.03 && x.b.avg_r >= base.b.avg_r + 0.03)
      .sort((p, q) => Math.min(q.a.avg_r - base.a.avg_r, q.b.avg_r - base.b.avg_r) - Math.min(p.a.avg_r - base.a.avg_r, p.b.avg_r - base.b.avg_r));
    const best = pass[0];
    const losses = journal.filter(j => j.tone === "bad").length;
    return {
      date: day.date, journal, tested: tested.length, sessions: dates.length,
      base: { first: base.a, second: base.b },
      proposal: best ? { from: TD.variantId(variant), to: TD.variantId(best.variant), variant: best.variant, label: TD.variantLabel(best.variant),
        evidence: `On ${A.length} earlier sessions ${base.a.avg_r}R → ${best.a.avg_r}R a trade; on the ${B.length} later ones ${base.b.avg_r}R → ${best.b.avg_r}R.` } : null,
      summary: `${day.trades.length} trade${day.trades.length === 1 ? "" : "s"}, ${losses} mistake${losses === 1 ? "" : "s"} logged. ` + (best
        ? "One change beat the current rules on both halves of the history, so it applies from the next session."
        : `Tested ${tested.length} single changes on ${dates.length} sessions: none beat the current rules on both halves, so the rules stay.`),
    };
  };

  // Context for one ticker on one day, from prior sessions only.
  TD.dayContextFor = (days, date) => {
    const prior = Object.keys(days).filter(d => d < date).sort().slice(-10).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
    return TD.strategyContext({ bars: days[date], prior, profile: TD.slotProfile(prior.map(p => p.bars)) });
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
