// The forward-only paper book. It moves through bars in time order and only ever
// appends: a decision made on a bar is never recomputed. A fill uses the open of the
// first bar that STARTED after the signal was received, so delayed data can never buy
// at a price that was already gone. Book state is plain JSON, so it survives restarts.
(function (root) {
  const TD = root.TD;
  const { O, H, L, C } = TD.BAR;
  const r2 = TD.r2;
  const DONE = new Set(["CLOSED", "EXPIRED", "CANCELLED", "REJECTED", "FILTERED"]);

  TD.newBook = ({ date, account, name, policy, requireGrade, startEur, strategy, variantId }) => ({
    v: 1, date, account, name, policy, requireGrade, startEur, strategy, variantId, dataMode: "delayed",
    realized: 0, streak: 0, items: {}, done: {}, regime: null,
  });

  const bookView = (book, except) => {
    const items = Object.values(book.items).filter(x => x.id !== except);
    return { startEur: book.startEur, realized: book.realized, streak: book.streak,
      open: items.filter(x => x.status === "OPEN").map(x => ({ symbol: x.symbol, notional: x.notional, unrealized: x.unrealized || 0 })),
      pendingSymbols: items.filter(x => x.status === "PENDING" || x.status === "WAIT").map(x => x.symbol) };
  };
  const stamp = (item, stage, status, detail, at) => item.trace.push({ stage, status, detail, at: new Date(at * 1000).toISOString() });

  function closeItem(book, it, px, m, reason, atSec, tick) {
    const exit = r2(px - it.side * tick), ret = (exit / it.entry - 1) * it.side;
    it.status = "CLOSED"; it.exit = exit; it.exitMin = m; it.exitReason = reason; it.exitSec = atSec;
    it.pnlEur = r2(ret * it.notional); it.unrealized = 0;
    it.r = r2((exit - it.entry) * it.side / Math.abs(it.entry - it.plan.stop));
    book.realized = r2(book.realized + it.pnlEur);
    book.streak = it.pnlEur < 0 ? book.streak + 1 : 0;
    stamp(it, "paper", reason, `Closed at ${exit}, ${it.pnlEur} €, ${it.r}R`, atSec);
    stamp(it, "coach", it.pnlEur > 0 ? "ok" : "review", TD.bookLesson(it), atSec);
  }

  // Stop before target when a bar touches both. A gap through the stop exits at the open.
  function checkExit(book, it, b, m, start, rules, tick) {
    if (m >= rules.flatBy) return closeItem(book, it, b[O], m, "end of session", start, tick);
    const lo = it.side > 0 ? b[L] : b[H], hi = it.side > 0 ? b[H] : b[L];
    if ((lo - it.plan.stop) * it.side <= 0) closeItem(book, it, (b[O] - it.plan.stop) * it.side < 0 ? b[O] : it.plan.stop, m, "stop", start, tick);
    else if ((hi - it.plan.target) * it.side >= 0) closeItem(book, it, it.plan.target, m, "target", start, tick);
    else it.unrealized = r2((b[C] / it.entry - 1) * it.side * it.notional);
  }

  TD.bookLesson = it => {
    if (it.exitReason === "target") return "Reached the target as planned.";
    if (it.exitReason === "stop") return it.exitMin - it.entryMin <= 10 ? "Stopped within two bars: the setup failed at once." : "Stopped later: the move faded before the target.";
    return it.pnlEur >= 0 ? "Closed at the session end without reaching the target." : "Closed at the session end on a loss.";
  };

  // One pass over the bars not yet processed. feed: { symbol: { bars, ts: { minute: startSec }, c,
  // scan: candidate list from ATLAS, quality(i), } }. env: { recvAt(barStartSec), sessionOpen,
  // finished, confirm(side, m), evidence, news(symbol, sec), rules, policy, strategyName }.
  TD.bookStep = (book, feed, env) => {
    const { rules, policy } = env, tick = rules.tick;
    const minutes = [...new Set(Object.values(feed).flatMap(f => f.bars.map(b => b[0])))].sort((a, b) => a - b);
    for (const m of minutes) {
      for (const [sym, f] of Object.entries(feed)) {
        if (m <= (book.done[sym] ?? -1)) continue;
        const i = f.index[m]; if (i == null) continue;
        const b = f.bars[i], start = f.ts[m], recv = env.recvAt(start);
        // 1. Exits first, so a position closing on this bar frees its slot.
        for (const it of Object.values(book.items)) {
          if (it.symbol !== sym || it.status !== "OPEN") continue;
          checkExit(book, it, b, m, start, rules, tick);
        }
        // 2. Orders waiting for a fill: only a bar that started after receipt counts.
        for (const it of Object.values(book.items)) {
          if (it.symbol !== sym || it.status !== "PENDING" || m <= it.m) continue;
          if (m > it.plan.expiresMin) { it.status = "EXPIRED"; stamp(it, "paper", "expired", `No tradable bar before ${TD.fmtTime(it.plan.expiresMin)}`, recv); continue; }
          if (start < it.receivedAt) continue;
          fill(book, it, b, m, start, recv, f, env, tick);
        }
        // 3. Setups held for one more bar.
        for (const it of Object.values(book.items)) {
          if (it.symbol === sym && it.status === "WAIT" && m > it.m) decide(book, it, i, m, f, env, true);
        }
        // 4. New signals on this closed bar.
        for (const cand of f.scan.filter(x => x.i === i)) {
          const id = TD.candidateId(book, cand);
          if (book.items[id]) continue; // idempotent across restarts
          const it = { id, symbol: sym, side: cand.side, m, status: "NEW", cand: { ...cand, id }, trace: [], receivedAt: recv, signalSec: start + 300 };
          book.items[id] = it;
          stamp(it, "regime", book.regime?.label || "unknown", book.regime?.detail || "no regime data", recv);
          stamp(it, "atlas", "signal", `${cand.note} at ${cand.ref}`, recv);
          if (cand.blocked) { it.status = "FILTERED"; stamp(it, "atlas", "filtered", cand.blocked, recv); continue; }
          decide(book, it, i, m, f, env, false);
        }
        book.done[sym] = m;
      }
    }
    if (env.finished) for (const it of Object.values(book.items)) {
      if (it.status === "OPEN") {
        const f = feed[it.symbol], b = f?.bars.at(-1);
        if (b) closeItem(book, it, b[C], b[0], "end of session", f.ts[b[0]] + 300, tick);
      } else if (it.status === "PENDING" || it.status === "WAIT") { it.status = "EXPIRED"; stamp(it, "paper", "expired", "Session ended first", it.receivedAt); }
    }
    return book;
  };

  // A lesson scales this setup's risk; without one the rules pass through untouched.
  const sized = (rules, it) => it.riskX && it.riskX !== 1 ? { ...rules, riskPerTradePct: rules.riskPerTradePct * it.riskX } : rules;

  function decide(book, it, i, m, f, env, retry) {
    const { rules, policy } = env, cand = { ...it.cand, i: retry ? i : it.cand.i };
    const recv = env.recvAt(f.ts[m]), fresh = TD.freshness(f.ts[m], recv, policy.maxDataDelayMin);
    const quality = f.quality(i);
    const plan = it.plan || TD.apolloPlan({ cand: it.cand, account: book.account, strategyName: it.cand.strategyName ?? env.strategyName, policy });
    const missing = TD.planMissing(plan);
    // Practice books only: the Coach's lesson sets the size and fills the evidence check.
    const lesson = env.lesson ? env.lesson({ strategy: it.cand.strategy, side: it.side, m: it.m }) : null;
    if (lesson) it.riskX = lesson.x;
    const lumen = TD.lumen({ cand, plan, c: f.c, quality, fresh, confirm: env.confirm(it.side, m), evidence: lesson ? lesson.evidence : env.evidence, policy, rules });
    const news = env.news(it.symbol, f.ts[m] + 300);
    const hydra = TD.hydra({ plan, book: bookView(book, it.id), px: plan.entryPrice, fresh, sessionOpen: env.sessionOpen, m, rules: sized(rules, it), policy });
    const head = TD.headTrader({ missing, lumen, news, hydra, requireGrade: book.requireGrade, retry });
    Object.assign(it, { plan, grade: lumen.grade, score: `${lumen.passed}/${lumen.total}`, lumen: lumen.checks, head: head.decision, reason: head.reason, hydraCode: hydra.code });
    plan.riskStatus = hydra.decision;
    plan.risks = TD.failureNotes({ lumen, news, plan });
    stamp(it, "lumen", `Grade ${lumen.grade}`, `${lumen.passed}/${lumen.total} checks passed`, recv);
    stamp(it, "news", news.status, news.detail, recv);
    stamp(it, "apollo", missing.length ? "incomplete" : "planned", missing.length ? `Missing ${missing.join(", ")}` : `Entry ${plan.entryPrice}, stop ${plan.stop}, target ${plan.target}, ${plan.rr}R`, recv);
    if (lesson && !retry) stamp(it, "coach", lesson.x === 1 ? "normal size" : lesson.x < 1 ? "size cut" : "size pressed", lesson.detail, recv);
    stamp(it, "hydra", hydra.decision, hydra.reason, recv);
    stamp(it, "head", head.decision, head.reason, recv);
    if (head.decision === TD.HEAD_DECISIONS.approve) { it.status = "PENDING"; it.receivedAt = recv; }
    else if (head.decision === TD.HEAD_DECISIONS.reject) it.status = "REJECTED";
    else if (retry) { it.status = "REJECTED"; }
    else { it.status = "WAIT"; }
  }

  function fill(book, it, b, m, start, recv, f, env, tick) {
    const { rules, policy } = env, side = it.side, plan = it.plan;
    // Limit entry for delayed data: never chase. Wait for a bar that trades back through
    // the signal price, and fill there, or at a better open.
    const limit = policy.entryMode === "limit", ref = plan.entryPrice;
    if (limit && ((side > 0 ? b[L] : b[H]) - ref) * side > -tick) return;
    const px = limit ? ((b[O] - ref) * side < 0 ? r2(b[O]) : ref) : r2(b[O] + side * tick);
    const planR = Math.abs(plan.entryPrice - plan.stop), chase = (px - plan.entryPrice) * side / planR;
    if ((px - plan.stop) * side <= 0) { it.status = "CANCELLED"; stamp(it, "paper", "cancelled", `Opened at ${px}, beyond the stop`, recv); return; }
    if ((px - plan.target) * side >= 0) { it.status = "CANCELLED"; stamp(it, "paper", "cancelled", `Opened at ${px}, past the target`, recv); return; }
    if (chase > policy.maxChaseR) { it.status = "CANCELLED"; stamp(it, "paper", "cancelled", `Opened ${r2(chase)}R past the signal, limit ${policy.maxChaseR}R`, recv); return; }
    // Optional, off unless the policy sets them (the practice books do):
    const stopPct = Math.abs(px - plan.stop) / px * 100, late = (start - it.signalSec) / 60;
    // A number is the spread rule; a function gives each instrument the stop its costs need.
    const perSymbol = typeof policy.minStopPct === "function", minStop = perSymbol ? policy.minStopPct(it.symbol) : policy.minStopPct;
    if (minStop && stopPct < minStop) { it.status = "CANCELLED"; stamp(it, "paper", "cancelled", `Stop only ${r2(stopPct)}% from the fill: ${perSymbol ? "too close for its costs" : "inside a normal spread"}, min ${minStop}%`, recv); return; }
    if (policy.maxFillDelayMin != null && late > policy.maxFillDelayMin) { it.status = "CANCELLED"; stamp(it, "paper", "cancelled", `Fill would come ${r2(late)} min after the signal, limit ${policy.maxFillDelayMin}`, recv); return; }
    // HYDRA checks again with the real price: the book may have changed since approval.
    const fresh = TD.freshness(start, recv, policy.maxDataDelayMin);
    const h = TD.hydra({ plan, book: bookView(book, it.id), px, fresh, sessionOpen: env.sessionOpen, m: it.m, rules: sized(rules, it), policy }); // the entry cutoff applies to the signal bar
    stamp(it, "hydra", h.decision, `At fill: ${h.reason}`, recv);
    if (h.decision === "VETO") { it.status = "REJECTED"; it.reason = `HYDRA veto at fill: ${h.reason}`; return; }
    Object.assign(it, { status: "OPEN", entry: px, entryMin: m, entrySec: start, notional: h.notional, riskEur: h.riskEur, unrealized: 0, delayToFillMin: r2((start - it.signalSec) / 60) });
    stamp(it, "paper", "filled", `Filled at ${px} on the ${TD.fmtTime(m)} bar, ${h.notional} € notional, ${it.delayToFillMin} min after the signal bar closed`, recv);
    checkExit(book, it, b, m, start, rules, tick); // the fill bar itself can already hit the stop
  }

  TD.candidateId = (book, c) => `${book.date}|${book.account}|${book.policy}|${c.symbol}|${c.m}|${c.side > 0 ? "L" : "S"}${c.strategy ? `|${c.strategy}` : ""}`;

  // Counts for the funnel. Every number is a count of recorded decisions.
  TD.funnel = book => {
    const all = Object.values(book.items), by = f => all.filter(f).length;
    const graded = all.filter(x => x.grade);
    return {
      signals: all.length, matched: by(x => x.status !== "FILTERED"),
      gradeA: by(x => x.grade === "A"), gradeB: by(x => x.grade === "B"), gradeC: by(x => x.grade === "C"),
      vetoed: graded.filter(x => x.hydraCode).length,
      approved: by(x => x.head === TD.HEAD_DECISIONS.approve), filled: by(x => x.entry != null), closed: by(x => x.status === "CLOSED"),
      open: by(x => x.status === "OPEN"), waiting: by(x => x.status === "WAIT" || x.status === "PENDING"),
    };
  };
  TD.bookEquity = book => r2(book.startEur + book.realized + Object.values(book.items).reduce((s, x) => s + (x.status === "OPEN" ? x.unrealized || 0 : 0), 0));
  TD.bookFinished = book => Object.values(book.items).every(x => DONE.has(x.status));

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
