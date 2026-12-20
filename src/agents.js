// The specialist agents. Each one has one job and returns a fixed JSON shape:
// { agent, time, status, ...fields, reason }. None of them sees a bar after
// the one that just closed.
(function (root) {
  const TD = root.TD;
  const { H, L, C, V } = TD.BAR;
  const r2 = TD.r2, t = TD.fmtTime;

  // ---- 2. Market Regime: classifies the day before the open ---------------
  TD.marketRegime = (ctx, rules) => {
    const idx = ["SPY", "QQQ"].map(s => {
      const p = ctx.prior[s];
      const closes = p.map(d => d.close);
      const sma = closes.reduce((a, b) => a + b, 0) / closes.length;
      const ranges = p.map(d => (d.high - d.low) / d.close);
      const avgRange = ranges.reduce((a, b) => a + b, 0) / ranges.length;
      const avgVol = p.slice(0, -1).reduce((a, d) => a + d.volume, 0) / Math.max(1, p.length - 1);
      const last = p.at(-1);
      return {
        symbol: s, prev_close: last.close, prev_high: last.high, prev_low: last.low,
        sma10: r2(sma), trend_pct: r2(((last.close - sma) / sma) * 100),
        five_day_change_pct: r2(((last.close - closes.at(-6)) / closes.at(-6)) * 100),
        avg_range_pct: r2(avgRange * 100), last_range_pct: r2(ranges.at(-1) * 100),
        last_volume_ratio: r2(last.volume / avgVol),
      };
    });
    const spy = idx[0], qqq = idx[1];
    let regime, why;
    if (spy.last_range_pct > 1.5 * spy.avg_range_pct || spy.avg_range_pct > 1.8) {
      regime = "volatile"; why = `SPY range ${spy.last_range_pct}% vs ${spy.avg_range_pct}% average`;
    } else if (spy.last_volume_ratio < 0.7) {
      regime = "low_volume"; why = `SPY volume ${spy.last_volume_ratio}x its 10-day average`;
    } else if (Math.abs(spy.trend_pct) > 1 && Math.sign(spy.trend_pct) === Math.sign(qqq.trend_pct)
               && Math.sign(spy.five_day_change_pct) === Math.sign(spy.trend_pct)) {
      regime = spy.trend_pct > 0 ? "trending_up" : "trending_down";
      why = `SPY ${spy.trend_pct}% vs its 10-day average, QQQ ${qqq.trend_pct}%, 5-day ${spy.five_day_change_pct}%`;
    } else {
      regime = "ranging"; why = `SPY within ${Math.abs(spy.trend_pct)}% of its 10-day average`;
    }
    const allowedBy = {
      trending_up: ["ORB_LONG", "VWAP_RECLAIM", "BULL_FLAG"],
      trending_down: ["ORB_SHORT", "VWAP_REJECT", "BEAR_FLAG"],
      ranging: ["VWAP_RECLAIM", "VWAP_REJECT"],
      volatile: ["ORB_LONG", "ORB_SHORT"],
      low_volume: ["ORB_LONG", "ORB_SHORT"],
    };
    const allowed = allowedBy[regime].filter(s => !rules.disabledSetups.includes(s));
    return {
      agent: "market_regime", time: "pre-open", status: "DONE", regime,
      confidence: regime === "ranging" ? 55 : 70,
      key_levels: idx, allowed_strategies: allowed,
      min_rel_vol: regime === "low_volume" ? 2 : 0,
      reason: `${regime.replace("_", " ")}: ${why}`,
    };
  };

  // ---- 3. Chart Scanner: setups that fired on the bar that just closed -----
  TD.chartScanner = (ticker, view, rules) => {
    const bars = view.bars, i = bars.length - 1, b = bars[i];
    const n = rules.openingRangeBars;
    if (i < n) return [];
    const or = bars.slice(0, n);
    const orH = Math.max(...or.map(x => x[H])), orL = Math.min(...or.map(x => x[L]));
    const vw = view.vwap;
    const atr = TD.atr(view.warmup.concat(bars));
    const cumVol = bars.reduce((s, x) => s + x[V], 0);
    const relVol = view.profile.cum[b[0]] ? cumVol / view.profile.cum[b[0]] : null;
    const hod = Math.max(...bars.map(x => x[H])), lod = Math.min(...bars.map(x => x[L]));
    const levels = {
      or_high: orH, or_low: orL, vwap: r2(vw[i]), hod, lod,
      pdh: view.prevDay?.high ?? null, pdl: view.prevDay?.low ?? null, atr: r2(atr),
    };
    const found = [];
    const closes = bars.map(x => x[C]);
    const after = closes.slice(n, i);
    if (b[C] > orH && after.every(c => c <= orH)) found.push({ setup: "ORB_LONG", level: orH, base: 55 });
    if (b[C] < orL && after.every(c => c >= orL)) found.push({ setup: "ORB_SHORT", level: orL, base: 55 });
    if (i >= 4) {
      const prev3 = [1, 2, 3].map(k => closes[i - k] - vw[i - k]);
      if (b[C] > vw[i] && prev3.every(d => d < 0)) found.push({ setup: "VWAP_RECLAIM", level: r2(vw[i]), base: 50 });
      if (b[H] >= vw[i] && b[C] < vw[i] && prev3.every(d => d < 0)) found.push({ setup: "VWAP_REJECT", level: r2(vw[i]), base: 50 });
    }
    // Flags: a pole of at least 2 ATR inside 3-6 bars, then 2-5 bars holding
    // within half of it, then a close through the flag's edge.
    for (let fl = 2; fl <= 5 && i - fl - 3 >= 0; fl++) {
      const flag = bars.slice(i - fl, i);
      const pole = bars.slice(Math.max(0, i - fl - 6), i - fl);
      const fH = Math.max(...flag.map(x => x[H])), fL = Math.min(...flag.map(x => x[L]));
      const pH = Math.max(...pole.map(x => x[H])), pL = Math.min(...pole.map(x => x[L]));
      const up = pole.findIndex(x => x[L] === pL) < pole.findIndex(x => x[H] === pH);
      if (pH - pL < 2 * atr) continue;
      if (up && fH <= pH && fL >= pH - 0.5 * (pH - pL) && b[C] > fH) {
        found.push({ setup: "BULL_FLAG", level: fH, base: 50, flagLow: fL, flagHigh: fH }); break;
      }
      if (!up && fL >= pL && fH <= pL + 0.5 * (pH - pL) && b[C] < fL) {
        found.push({ setup: "BEAR_FLAG", level: fL, base: 50, flagLow: fL, flagHigh: fH }); break;
      }
    }
    return found.map(f => {
      const side = TD.SETUP_SIDE[f.setup];
      let conf = f.base;
      if (relVol) conf += TD.clamp((relVol - 1) * 15, -15, 20);
      if (view.spyAboveVwap != null) conf += (view.spyAboveVwap === (side > 0)) ? 10 : -10;
      const body = Math.abs(b[C] - b[1]) / Math.max(0.01, b[H] - b[L]);
      conf += body > 0.6 ? 5 : 0;
      return {
        agent: "chart_scanner", time: t(b[0] + 5), ticker, setup: f.setup, side: side > 0 ? "long" : "short",
        timeframe: "5m", trigger_level: r2(f.level), key_levels: { ...levels, ...(f.flagLow ? { flag_low: f.flagLow, flag_high: f.flagHigh } : {}) },
        rel_vol: relVol ? r2(relVol) : null, confidence: Math.round(TD.clamp(conf, 0, 100)),
        reason: `${f.setup} on ${ticker}: 5m close ${b[C]} through ${r2(f.level)}, rel vol ${relVol ? r2(relVol) + "x" : "n/a"}`,
      };
    });
  };

  // ---- 4. News & Catalyst Monitor ------------------------------------------
  TD.newsCatalyst = (ticker, mins, catalysts, rules) => {
    if (!catalysts) {
      return { agent: "news_catalyst", time: t(mins), ticker, status: "NO_DATA", catalyst_score: null,
        items: [], event_risk: null, reason: "No news or calendar data was gathered for this date (unverified)" };
    }
    const tk = catalysts.tickers?.[ticker] || { score: null, items: [] };
    let risk = null;
    for (const ev of catalysts.events || []) {
      const [hh, mm] = ev.time.split(":").map(Number), em = hh * 60 + mm;
      if (mins >= em - rules.eventBlackoutBefore && mins <= em + rules.eventBlackoutAfter) {
        risk = { blackout: true, event: ev.name, at: ev.time,
          rule: `no new entries ${rules.eventBlackoutBefore} min before to ${rules.eventBlackoutAfter} min after` };
      }
    }
    return { agent: "news_catalyst", time: t(mins), ticker, status: risk ? "EVENT_RISK" : "OK",
      catalyst_score: tk.score, items: tk.items.slice(0, 3), event_risk: risk,
      reason: risk ? `${risk.event} at ${risk.at} ET: ${risk.rule}` : tk.items.length
        ? `catalyst ${tk.score}/100: ${tk.items[0].text}`
        : tk.score == null ? `No event risk now; ticker news unavailable (${catalysts.ticker_note || "not gathered"})` : "no ticker-specific catalyst found" };
  };

  // ---- 5. Entry Timer --------------------------------------------------------
  TD.entryTimer = (setup, view, rules) => {
    const b = view.bars.at(-1), side = setup.side === "long" ? 1 : -1;
    const slotAvg = view.profile.slot[b[0]];
    const volRatio = slotAvg ? b[V] / slotAvg : null;
    const atr = setup.key_levels.atr;
    const ext = (b[C] - setup.trigger_level) * side / Math.max(atr, 0.01);
    const base = { agent: "entry_timer", time: setup.time, ticker: setup.ticker, setup: setup.setup,
      trigger: { price: b[C], candle: `5m close ${side > 0 ? ">" : "<"} ${setup.trigger_level}`,
        volume: `bar volume >= ${rules.minBarVolRatio}x 10-day slot average (actual ${volRatio ? r2(volRatio) + "x" : "n/a"})` } };
    if (volRatio == null || volRatio < rules.minBarVolRatio)
      return { ...base, status: "REJECTED", reason: `Volume ${volRatio ? r2(volRatio) : "n/a"}x slot average, needs ${rules.minBarVolRatio}x` };
    if (ext > rules.maxExtensionAtr)
      return { ...base, status: "REJECTED", reason: `Close is ${r2(ext)} ATR past the level, max ${rules.maxExtensionAtr}: chasing` };
    return { ...base, status: "TRIGGERED", reason: `Closed ${side > 0 ? "above" : "below"} ${setup.trigger_level} on ${r2(volRatio)}x volume` };
  };

  // ---- 6. Exit Planner -------------------------------------------------------
  TD.exitPlanner = (setup, entry, view, rules) => {
    const side = setup.side === "long" ? 1 : -1, k = setup.key_levels, e = TD.fillPrice(entry.trigger.price, side, rules);
    const recent = view.bars.slice(-(rules.vwapStopBars || 3));
    let stop;
    if (setup.setup.startsWith("ORB")) {
      stop = rules.orbStop === "or_far" ? (side > 0 ? k.or_low : k.or_high) : (k.or_high + k.or_low) / 2;
    } else if (setup.setup.startsWith("VWAP")) {
      stop = side > 0 ? Math.min(...recent.map(x => x[L])) - rules.tick : Math.max(...recent.map(x => x[H])) + rules.tick;
    } else {
      stop = side > 0 ? k.flag_low - rules.tick : k.flag_high + rules.tick;
    }
    stop = r2(stop);
    const risk = (e - stop) * side;
    const base = { agent: "exit_planner", time: setup.time, ticker: setup.ticker, entry_est: e, stop };
    if (risk <= 0) return { ...base, status: "NO_TRADE", reason: `Stop ${stop} is on the wrong side of entry ${e}` };
    if (risk < Math.max(0.1 * k.atr, 4 * rules.tick))
      return { ...base, status: "NO_TRADE", reason: `Stop only ${r2(risk)} away: tighter than noise (0.1 ATR)` };
    const t1 = r2(e + side * rules.target1R * risk), t2 = r2(e + side * rules.target2R * risk);
    // A key level between entry and target 1 caps the reward we can plan on.
    const blockers = [["prior-day high", k.pdh], ["prior-day low", k.pdl], ["high of day", k.hod], ["low of day", k.lod]]
      .filter(([, p]) => p != null && (p - e) * side > rules.tick && (p - t1) * side < 0);
    const nearest = blockers.sort((a, b) => Math.abs(a[1] - e) - Math.abs(b[1] - e))[0];
    const rr = nearest ? Math.abs(nearest[1] - e) / risk : rules.target1R;
    const plan = { ...base, target1: t1, target2: t2, r_per_share: r2(risk), reward_risk: r2(rr),
      trailing: `after target 1: half off, stop to breakeven, trail ${rules.trailAtr} ATR behind best close`,
      time_stop: `exit if not +0.5R within ${rules.timeStopBars * 5} min; flat by ${t(rules.flatBy)}` };
    if (rr < rules.minRewardRisk)
      return { ...plan, status: "NO_TRADE", reason: `Reward ${r2(rr)}R < ${rules.minRewardRisk}R: ${nearest[0]} ${nearest[1]} is in the way` };
    return { ...plan, status: "PLANNED", reason: `Stop ${stop} (${r2(risk)}/sh), T1 ${t1}, T2 ${t2}, ${r2(rr)}R to T1` };
  };

  // ---- 7. Risk Manager (veto cannot be overridden) ---------------------------
  TD.riskManager = (plan, book, rules) => {
    const base = { agent: "risk_manager", time: plan.time, ticker: plan.ticker };
    const dayPnl = book.realized + book.unrealized;
    const limit = -rules.dailyLossLimitPct / 100 * book.startEquity;
    const veto = reason => ({ ...base, decision: "VETO", shares: 0, risk_dollars: 0, reason });
    if (dayPnl <= limit) return veto(`Daily loss limit hit: day P&L ${r2(dayPnl)} <= ${r2(limit)} (-${rules.dailyLossLimitPct}%)`);
    if (book.consecutiveLosses >= rules.maxConsecutiveLosses) return veto(`${book.consecutiveLosses} losses in a row: done for the day`);
    if (book.open.length >= rules.maxOpenPositions) return veto(`${book.open.length} positions open, max ${rules.maxOpenPositions}`);
    if (book.open.some(p => p.ticker === plan.ticker)) return veto(`Already in ${plan.ticker}: no adding or averaging down`);
    const equity = book.startEquity + dayPnl;
    const riskBudget = rules.riskPerTradePct / 100 * equity;
    let shares = Math.floor(riskBudget / plan.r_per_share);
    const used = book.open.reduce((s, p) => s + p.entry * p.sharesLeft, 0);
    const room = Math.floor(Math.max(0, equity * rules.buyingPowerX - used) / plan.entry_est);
    let note = "";
    if (shares > room) { shares = room; note = ` (cut to ${room} by ${rules.buyingPowerX}x buying power)`; }
    if (shares < 1) return veto(`Size rounds to 0 shares at ${r2(plan.r_per_share)} risk/share`);
    return { ...base, decision: "APPROVE", shares, risk_dollars: r2(shares * plan.r_per_share),
      reason: `${shares} sh x ${r2(plan.r_per_share)} = ${r2(shares * plan.r_per_share)} risk (${rules.riskPerTradePct}% of ${r2(equity)})${note}` };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
