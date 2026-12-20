// 1. Head Trader: runs the bar-by-bar session loop, collects every agent's
// output, makes the TRADE / NO TRADE call and keeps the book of simulated fills.
(function (root) {
  const TD = root.TD;
  const { O, H, L, C } = TD.BAR;
  const r2 = TD.r2, t = TD.fmtTime;
  const INDEXES = ["SPY", "QQQ"];

  TD.createSession = ({ market, date, watchlist, rules, catalysts = null, startEquity }) => {
    const symbols = [...new Set([...INDEXES, ...watchlist])];
    const ctx = TD.sessionContext(market, date, symbols);
    const clock = ctx.today.SPY.map(b => b[0]);
    const regime = TD.marketRegime(ctx, rules);
    const equity0 = startEquity ?? rules.startEquity;
    const book = { startEquity: equity0, realized: 0, unrealized: 0, open: [], closed: [], consecutiveLosses: 0 };
    const S = {
      date, watchlist, rules, regime, book, i: -1, done: false,
      pending: [], exitsNext: [], decisions: [], equityCurve: [], nextId: 1,
      agentLatest: { market_regime: regime },
    };
    S.agentLatest.head_trader = { agent: "head_trader", time: "pre-open", status: "READY",
      reason: `Regime ${regime.regime}: allowed ${regime.allowed_strategies.join(", ") || "nothing"}` };

    const barAt = (sym, m) => ctx.today[sym].find(b => b[0] === m);
    const viewOf = (sym, m) => {
      const bars = ctx.today[sym].filter(b => b[0] <= m); // nothing after the bar that just closed
      return { bars, vwap: TD.vwapSeries(bars), profile: ctx.profile[sym], prevDay: ctx.prevDay[sym], warmup: ctx.warmup[sym] };
    };

    function closePart(p, shares, price, m, why) {
      const side = p.side === "long" ? 1 : -1;
      const fill = TD.fillPrice(price, -side, rules);
      const fee = TD.commission(shares, rules);
      const gross = (fill - p.entry) * side * shares;
      p.fills.push({ time: t(m), shares, price: fill, why });
      p.pnl += gross - fee; p.fees += fee; p.sharesLeft -= shares;
      book.realized += gross - fee;
      if (p.sharesLeft === 0) {
        book.open = book.open.filter(x => x !== p);
        const r = p.pnl / (p.rPerShare * p.shares);
        const exits = p.fills.filter(f => f.why !== "entry");
        const trade = {
          id: p.id, ticker: p.ticker, side: p.side, setup: p.setup, shares: p.shares,
          entryTime: p.entryTime, entry: p.entry, stop: p.initialStop, target1: p.target1, target2: p.target2,
          exitTime: t(m), exitAvg: r2(exits.reduce((s, f) => s + f.price * f.shares, 0) / p.shares),
          exitReason: why, fills: p.fills, pnl: r2(p.pnl), fees: r2(p.fees), r: r2(r),
          triggeredBy: `chart_scanner ${p.setup}`, agents: p.agents,
        };
        book.closed.push(trade);
        book.consecutiveLosses = trade.pnl < 0 ? book.consecutiveLosses + 1 : 0;
      }
    }

    function manage(p, b, m) {
      const side = p.side === "long" ? 1 : -1;
      const hi = side > 0 ? b[H] : b[L], lo = side > 0 ? b[L] : b[H];
      const beyond = (x, lvl) => (x - lvl) * side >= 0;
      // Stop first when a bar touches both: the conservative assumption.
      if (!beyond(lo, p.stop + side * 0.0001)) {
        const px = beyond(b[O], p.stop) ? p.stop : b[O];
        return closePart(p, p.sharesLeft, px, m, p.t1Hit ? "trailing/breakeven stop" : "stop loss");
      }
      if (!p.t1Hit && beyond(hi, p.target1)) {
        const half = Math.floor(p.sharesLeft / 2);
        if (half > 0) closePart(p, half, p.target1, m, "target 1");
        p.t1Hit = true; p.stop = p.entry;
      }
      if (p.t1Hit && p.sharesLeft > 0 && beyond(hi, p.target2)) return closePart(p, p.sharesLeft, p.target2, m, "target 2");
      if (p.sharesLeft === 0) return;
      p.best = side > 0 ? Math.max(p.best, b[C]) : Math.min(p.best, b[C]);
      p.mfe = Math.max(p.mfe, (hi - p.entry) * side);
      p.barsHeld++;
      if (p.t1Hit) {
        const atr = TD.atr(ctx.warmup[p.ticker].concat(viewOf(p.ticker, m).bars));
        const trail = r2(p.best - side * rules.trailAtr * atr);
        if ((trail - p.stop) * side > 0) p.stop = trail;
      } else if (p.barsHeld >= rules.timeStopBars && p.mfe < 0.5 * p.rPerShare) {
        S.exitsNext.push({ p, why: `time stop: not +0.5R in ${rules.timeStopBars * 5} min` });
      }
    }

    function evaluate(setup, view, m, bookView) {
      const d = { time: t(m + 5), ticker: setup.ticker, setup: setup.setup, confidence: setup.confidence, agents: { scanner: setup } };
      const no = (by, reason) => Object.assign(d, { decision: "NO TRADE", by, reason });
      if (!regime.allowed_strategies.includes(setup.setup))
        return no("market_regime", `${regime.regime.replace("_", " ")} day: ${setup.setup} not allowed`);
      if (regime.min_rel_vol && (setup.rel_vol ?? 0) < regime.min_rel_vol)
        return no("market_regime", `Low-volume day needs rel vol ${regime.min_rel_vol}x, have ${setup.rel_vol}x`);
      if (setup.confidence < rules.minConfidence)
        return no("chart_scanner", `Confidence ${setup.confidence} < ${rules.minConfidence} minimum`);
      const news = d.agents.news = TD.newsCatalyst(setup.ticker, m + 5, catalysts, rules);
      if (news.event_risk?.blackout) return no("news_catalyst", news.reason);
      const entry = d.agents.entry = TD.entryTimer(setup, view, rules);
      if (entry.status !== "TRIGGERED") return no("entry_timer", entry.reason);
      const plan = d.agents.exit = TD.exitPlanner(setup, entry, view, rules);
      if (plan.status !== "PLANNED") return no("exit_planner", plan.reason);
      const risk = d.agents.risk = TD.riskManager(plan, bookView, rules);
      if (risk.decision !== "APPROVE") return no("risk_manager", `Risk Manager veto: ${risk.reason}`);
      return Object.assign(d, { decision: "TRADE", by: "head_trader",
        reason: `${setup.setup} ${setup.ticker} ${risk.shares} sh: all agents agree (conf ${setup.confidence}, ${plan.reward_risk}R)`,
        order: { ticker: setup.ticker, side: setup.side, shares: risk.shares, plan } });
    }

    S.step = () => {
      if (S.done) return S;
      S.i++;
      const m = clock[S.i];
      // Orders decided at the last close fill at this bar's open, plus 1 tick.
      for (const { p, why } of S.exitsNext.splice(0)) {
        const b = barAt(p.ticker, m);
        if (p.sharesLeft > 0 && b) closePart(p, p.sharesLeft, b[O], m, why);
      }
      for (const o of S.pending.splice(0)) {
        const b = barAt(o.ticker, m);
        if (!b) continue;
        const side = o.side === "long" ? 1 : -1, fill = TD.fillPrice(b[O], side, rules);
        const fee = TD.commission(o.shares, rules);
        const pl = o.plan;
        const p = { id: S.nextId++, ticker: o.ticker, side: o.side, setup: o.setup, shares: o.shares, sharesLeft: o.shares,
          entry: fill, entryTime: t(m), stop: pl.stop, initialStop: pl.stop, target1: pl.target1, target2: pl.target2,
          rPerShare: pl.r_per_share, best: fill, mfe: 0, barsHeld: 0, t1Hit: false,
          pnl: -fee, fees: fee, fills: [{ time: t(m), shares: o.shares, price: fill, why: "entry" }], agents: o.agents };
        book.realized -= fee;
        if ((fill - pl.stop) * side <= 0) { // gapped through the stop before we got in
          book.open.push(p); closePart(p, p.shares, b[O], m, "stop loss (gap at entry)"); continue;
        }
        book.open.push(p);
      }
      if (m >= rules.flatBy) {
        for (const p of [...book.open]) closePart(p, p.sharesLeft, barAt(p.ticker, m)?.[O] ?? p.entry, m, `flat by ${t(rules.flatBy)}`);
      } else {
        for (const p of [...book.open]) { const b = barAt(p.ticker, m); if (b) manage(p, b, m); }
      }
      book.unrealized = book.open.reduce((s, p) => {
        const b = viewOf(p.ticker, m).bars.at(-1);
        return s + (b[C] - p.entry) * (p.side === "long" ? 1 : -1) * p.sharesLeft;
      }, 0);

      if (m >= rules.entryStart && m <= rules.entryEnd) {
        const spy = viewOf("SPY", m);
        const spyAbove = spy.bars.at(-1)[C] > spy.vwap.at(-1);
        const cands = [];
        for (const tk of watchlist) {
          const view = { ...viewOf(tk, m), spyAboveVwap: spyAbove };
          if (view.bars.at(-1)?.[0] !== m) continue;
          for (const s of TD.chartScanner(tk, view, rules)) cands.push({ s, view });
        }
        const score = c => c.s.confidence + ((catalysts?.tickers?.[c.s.ticker]?.score) || 0) / 5;
        cands.sort((a, b) => score(b) - score(a));
        for (const { s, view } of cands) {
          const bookView = { ...book, open: book.open.concat(S.pending.map(o => ({ ticker: o.ticker, entry: o.plan.entry_est, sharesLeft: o.shares }))) };
          const d = evaluate(s, view, m, bookView);
          for (const [k, v] of Object.entries(d.agents)) S.agentLatest[{ scanner: "chart_scanner", news: "news_catalyst", entry: "entry_timer", exit: "exit_planner", risk: "risk_manager" }[k]] = v;
          S.agentLatest.head_trader = { agent: "head_trader", time: d.time, status: "RUNNING", decision: d.decision, ticker: d.ticker, reason: d.reason };
          if (d.decision === "TRADE") S.pending.push({ ...d.order, setup: s.setup, agents: { ...d.agents, head: { decision: "TRADE", reason: d.reason } } });
          S.decisions.push({ time: d.time, ticker: d.ticker, setup: d.setup, confidence: d.confidence, decision: d.decision, by: d.by, reason: d.reason,
            steps: Object.fromEntries(Object.entries(d.agents).map(([k, v]) => [k, v.reason])) });
        }
      }
      const eq = book.startEquity + book.realized + book.unrealized;
      S.equityCurve.push({ time: t(m + 5), equity: r2(eq) });
      if (S.i === clock.length - 1) {
        S.done = true;
        S.agentLatest.head_trader = { agent: "head_trader", time: t(m + 5), status: "DONE",
          reason: `Session over: ${book.closed.length} trades, day P&L ${r2(book.realized)}` };
      }
      return S;
    };

    S.runToEnd = () => { while (!S.done) S.step(); return S; };
    S.minute = () => (S.i >= 0 ? clock[S.i] : null);
    S.result = () => TD.sessionResult(S);
    return S;
  };

  TD.computeStats = (trades, curve, startEquity) => {
    const n = trades.length, wins = trades.filter(x => x.pnl > 0).length;
    const pnl = trades.reduce((s, x) => s + x.pnl, 0);
    let peak = startEquity, maxDd = 0;
    for (const pt of curve) { peak = Math.max(peak, pt.equity); maxDd = Math.max(maxDd, peak - pt.equity); }
    return {
      trades: n, wins, losses: n - wins, win_rate: n ? r2(wins / n * 100) : null,
      avg_r: n ? r2(trades.reduce((s, x) => s + x.r, 0) / n) : null,
      expectancy_r: n ? r2(trades.reduce((s, x) => s + x.r, 0) / n) : null,
      expectancy_usd: n ? r2(pnl / n) : null,
      net_pnl: r2(pnl), max_drawdown: r2(maxDd), max_drawdown_pct: r2(maxDd / startEquity * 100),
    };
  };

  TD.sessionResult = S => {
    const trades = S.book.closed;
    return {
      date: S.date, watchlist: S.watchlist, mode: "replay", rules: S.rules, regime: S.regime,
      startEquity: S.book.startEquity, endEquity: r2(S.book.startEquity + S.book.realized),
      trades, decisions: S.decisions.slice(0, 400), equityCurve: S.equityCurve,
      stats: TD.computeStats(trades, S.equityCurve, S.book.startEquity),
      vetoes: S.decisions.filter(d => d.by === "risk_manager").length,
      agentLatest: S.agentLatest,
    };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
