// 8. Coach / Journal: reviews a finished session and proposes at most 3 rule
// changes. The review may look at the whole day, because the session is over.
(function (root) {
  const TD = root.TD;
  const { H, L } = TD.BAR;
  const r2 = TD.r2;
  const mins = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

  TD.coachReview = (result, market, catalysts = null) => {
    const R = result.rules, trades = result.trades;
    const mistakes = { market_regime: [], chart_scanner: [], news_catalyst: [], entry_timer: [], exit_planner: [], risk_manager: [] };
    const reachedLater = (tr, level) => {
      const side = tr.side === "long" ? 1 : -1;
      return market[tr.ticker].days[result.date]
        .filter(b => b[0] >= mins(tr.exitTime) && b[0] < R.flatBy)
        .some(b => ((side > 0 ? b[H] : b[L]) - level) * side >= 0);
    };
    const ev = { chased: [], tightStop: [], earlyTimeStop: [], lowConf: [], nearEvent: [] };
    for (const tr of trades) {
      const held = mins(tr.exitTime) - mins(tr.entryTime);
      const loss = tr.pnl < 0;
      if (loss && tr.exitReason.startsWith("stop loss") && held <= 10) ev.chased.push(tr);
      if (tr.exitReason.startsWith("stop loss") && reachedLater(tr, tr.target1)) ev.tightStop.push(tr);
      if (tr.exitReason.startsWith("time stop") && reachedLater(tr, tr.target1)) ev.earlyTimeStop.push(tr);
      if (loss && tr.agents.scanner.confidence < R.minConfidence + 10) ev.lowConf.push(tr);
      if (loss && catalysts?.events?.some(e => Math.abs(mins(e.time) - mins(tr.entryTime)) <= 30)) ev.nearEvent.push(tr);
    }
    const tag = tr => `#${tr.id} ${tr.ticker} ${tr.setup} ${tr.r}R`;
    ev.chased.forEach(tr => mistakes.entry_timer.push(`${tag(tr)}: stopped within 10 min of entry, entry was late`));
    ev.tightStop.forEach(tr => mistakes.exit_planner.push(`${tag(tr)}: stopped out, then price reached target 1 (${tr.target1}) later`));
    ev.earlyTimeStop.forEach(tr => mistakes.exit_planner.push(`${tag(tr)}: time stop, then price reached target 1 later`));
    ev.lowConf.forEach(tr => mistakes.chart_scanner.push(`${tag(tr)}: confidence ${tr.agents.scanner.confidence} setup lost`));
    ev.nearEvent.forEach(tr => mistakes.news_catalyst.push(`${tag(tr)}: entered within 30 min of a scheduled event and lost`));
    const bySetup = {};
    for (const tr of trades) (bySetup[tr.setup] ||= []).push(tr);
    const deadSetups = Object.entries(bySetup).filter(([, ts]) => ts.length >= 2 && ts.every(x => x.pnl < 0));
    deadSetups.forEach(([s, ts]) => mistakes.market_regime.push(`${s} allowed on a ${result.regime.regime} day: 0 for ${ts.length}`));
    const vetoes = result.decisions.filter(d => d.by === "risk_manager");
    if (vetoes.length) mistakes.risk_manager.push(`Not a mistake: ${vetoes.length} veto(es), e.g. "${vetoes[0].reason}"`);
    const volRejects = result.decisions.filter(d => d.by === "entry_timer" && d.reason.startsWith("Volume")).length;

    const cands = [];
    if (ev.tightStop.some(x => x.setup.startsWith("ORB")) && R.orbStop === "or_mid")
      cands.push({ agent: "exit_planner", rule: "orbStop", from: "or_mid", to: "or_far", weight: ev.tightStop.length,
        evidence: `${ev.tightStop.length} stop-outs later reached target 1: ${ev.tightStop.map(tag).join(", ")}` });
    const vwapTight = ev.tightStop.filter(x => x.setup.startsWith("VWAP"));
    if (vwapTight.length >= 2 && (R.vwapStopBars || 3) < 8)
      cands.push({ agent: "exit_planner", rule: "vwapStopBars", from: R.vwapStopBars || 3, to: (R.vwapStopBars || 3) + 2, weight: vwapTight.length,
        evidence: `${vwapTight.length} VWAP stop-outs later reached target 1: ${vwapTight.map(tag).join(", ")}` });
    if (ev.chased.length >= 2)
      cands.push({ agent: "entry_timer", rule: "maxExtensionAtr", from: R.maxExtensionAtr, to: r2(Math.max(0.2, R.maxExtensionAtr - 0.2)), weight: ev.chased.length,
        evidence: `${ev.chased.length} trades stopped within 10 min: ${ev.chased.map(tag).join(", ")}` });
    if (ev.lowConf.length >= 2)
      cands.push({ agent: "chart_scanner", rule: "minConfidence", from: R.minConfidence, to: Math.min(90, R.minConfidence + 10), weight: ev.lowConf.length,
        evidence: `${ev.lowConf.length} losers had confidence under ${R.minConfidence + 10}: ${ev.lowConf.map(tag).join(", ")}` });
    if (ev.earlyTimeStop.length)
      cands.push({ agent: "exit_planner", rule: "timeStopBars", from: R.timeStopBars, to: R.timeStopBars + 6, weight: ev.earlyTimeStop.length,
        evidence: `${ev.earlyTimeStop.length} time-stopped trade(s) later reached target 1: ${ev.earlyTimeStop.map(tag).join(", ")}` });
    for (const [s, ts] of deadSetups)
      cands.push({ agent: "market_regime", rule: "disabledSetups", from: R.disabledSetups, to: [...R.disabledSetups, s], weight: ts.length,
        evidence: `${s} went 0 for ${ts.length}: ${ts.map(tag).join(", ")}` });
    if (!trades.length && volRejects >= 5 && R.minBarVolRatio > 1.0)
      cands.push({ agent: "entry_timer", rule: "minBarVolRatio", from: R.minBarVolRatio, to: r2(Math.max(1.0, R.minBarVolRatio - 0.2)), weight: volRejects / 5,
        evidence: `No trades; ${volRejects} triggers rejected for volume` });
    const proposals = cands.sort((a, b) => b.weight - a.weight).slice(0, 3)
      .map((c, k) => ({ id: `${result.date}-${k + 1}`, agent: c.agent, rule: c.rule, from: c.from, to: c.to, evidence: c.evidence, status: "pending" }));

    return {
      agent: "coach", date: result.date, status: "DONE", stats: result.stats,
      mistakes_by_agent: mistakes, proposals,
      reason: proposals.length ? `${proposals.length} rule change(s) proposed for the next session`
        : trades.length ? "Not enough evidence for a rule change yet" : "No trades to review",
    };
  };

  TD.applyProposal = (rules, p) => ({ ...rules, [p.rule]: p.to });

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
