// The improved decision chain, built on the existing agents and strategies.
//   Market Regime > ATLAS (Chart Scanner) > LUMEN (signal quality) > News check >
//   APOLLO (Entry Timer + Exit Planner) > HYDRA (Risk Manager) > Head Trader > paper fill > Coach
// Every step is a deterministic function of data known at that bar. There is no
// language model anywhere in this chain. LUMEN's score counts passed checks; it is
// not a probability and is never shown as one. HYDRA's veto cannot be overridden.
(function (root) {
  const TD = root.TD;
  const { O, C, V } = TD.BAR;
  const r2 = TD.r2;

  // Settings for the chain. Change them here; each decision records what applied.
  TD.DESK_POLICY = {
    expiryBars: 6,          // APOLLO: a setup not filled within 30 minutes of its signal is dead
    maxChaseR: 0.25,        // APOLLO: cancel if the fill would be this many R past the signal price
    maxDataDelayMin: 30,    // HYDRA: no new entry on data older than this
    maxPerGroup: 2,         // HYDRA: at most this many open positions in one correlated group
    minStopAtr: 0.25,       // LUMEN volatility band: stop distance in ATRs
    maxStopAtr: 4,
    gradeASoft: 3,          // LUMEN: soft checks needed for Grade A, with every hard check passed
    gradeBSoft: 2,          // LUMEN: soft checks needed for Grade B
    evidenceMinTrades: 30,  // LUMEN: trades needed in each research half to count as evidence
  };

  // Stocks that tend to move together. HYDRA caps open positions per group.
  // A judgement made from the sector of each name, not a measured correlation.
  TD.CORR_GROUPS = {
    semis: ["NVDA", "AMD", "AVGO", "MU", "INTC", "SMCI", "ASML.AS"],
    megacap: ["AAPL", "MSFT", "AMZN", "META", "GOOGL", "NFLX", "PLTR", "UBER", "TSLA"],
    crypto: ["COIN", "MARA"],
    banks: ["JPM", "BAC", "ISP.MI", "UCG.MI", "ALV.DE", "HSBA.L", "8306.T", "0005.HK"],
    energy: ["XOM", "ENI.MI", "TTE.PA", "SHEL.L"],
    autos: ["RACE.MI", "STLAM.MI", "7203.T"],
    chinaTech: ["0700.HK", "9988.HK"],
    japanTech: ["6758.T", "9984.T"],
    hlChips: ["xyz:SKHX", "xyz:SMSN", "xyz:TSM", "xyz:ASML"],
    hlIndex: ["xyz:XYZ100", "xyz:SP500", "xyz:KR200", "xyz:JP225"],
    hlCrypto: ["BTC", "ETH", "SOL"],
    hlEnergy: ["xyz:CL", "xyz:BRENTOIL", "xyz:NATGAS"],
    hlMetal: ["xyz:GOLD", "xyz:SILVER", "xyz:PLATINUM", "xyz:COPPER"],
    hlFx: ["xyz:EUR", "xyz:JPY"],
  };
  TD.groupOf = sym => Object.keys(TD.CORR_GROUPS).find(g => TD.CORR_GROUPS[g].includes(sym)) || sym;

  // ---- ATLAS: every signal on a closed bar, with the switch that blocked it ----
  TD.atlasScan = ({ strat, variant, c, symbol, fromIdx = 0, spyAbove = null }) => {
    const out = [], bars = c.bars;
    for (let i = Math.max(strat.minBar, fromIdx); i < bars.length; i++) {
      const m = bars[i][0];
      if (m < 575 || m > 900) continue;
      const s0 = strat.detect(i, c);
      if (!s0) continue;
      const ref = bars[i][C], s = TD.variantSignal(s0, ref, variant);
      out.push({ symbol, i, m, ref, side: s.side, stop: s.stop, target: s.target, note: s.note, blocked: TD.variantBlock(variant, s.side, m, spyAbove) });
    }
    return out;
  };

  // One row of the Market Radar. Reports what the bars say and nothing more.
  TD.atlasRow = ({ symbol, bars, profile, open, fresh, quality, signal = null }) => {
    if (!bars?.length) return { symbol, status: open ? "NO DATA" : "CLOSED", last: null, signal: null };
    const b = bars.at(-1), vw = TD.vwapSeries(bars).at(-1), first = bars[0][O];
    const cum = bars.reduce((s, x) => s + x[V], 0), pace = profile?.cum?.[b[0]];
    const n = Math.min(3, bars.length), orH = Math.max(...bars.slice(0, n).map(x => x[2])), orL = Math.min(...bars.slice(0, n).map(x => x[3]));
    const structure = b[C] > orH ? "above opening range" : b[C] < orL ? "below opening range" : "inside opening range";
    const status = !open ? "CLOSED" : !quality.usable ? "BAD DATA" : fresh.status === "stale" ? "STALE" : fresh.status === "none" ? "NO DATA" : signal ? "SIGNAL" : "SCANNING";
    return { symbol, status, last: b[C], changePct: r2((b[C] / first - 1) * 100), aboveVwap: b[C] > vw, structure, relVol: pace ? r2(cum / pace) : null,
      delayMin: fresh.delayMin, gaps: quality.issues.length, signal };
  };

  // ---- APOLLO: Entry Timer and Exit Planner produce one complete plan ----------
  TD.apolloPlan = ({ cand, account, strategyName, policy }) => {
    const risk = Math.abs(cand.ref - cand.stop), side = cand.side;
    return {
      id: cand.id, instrument: cand.symbol, strategy: strategyName, direction: side > 0 ? "long" : "short", timeframe: "5m",
      entryCondition: policy.entryMode === "limit" ? `Limit at ${cand.ref}: fills only if price trades back there after this signal is received` : `Next bar that opens after this signal is received, within ${policy.maxChaseR}R of ${cand.ref}`,
      entryPrice: cand.ref, entryZone: side > 0 ? [cand.ref, r2(cand.ref + policy.maxChaseR * risk)] : [r2(cand.ref - policy.maxChaseR * risk), cand.ref],
      stop: cand.stop, target: cand.target, rr: risk > 0 && cand.target != null ? r2(Math.abs(cand.target - cand.ref) / risk) : null,
      expiresMin: cand.m + 5 * policy.expiryBars,
      invalidation: [`price trades through ${cand.stop} before the fill`, `no fill by ${TD.fmtTime(cand.m + 5 * policy.expiryBars)} (bar clock)`, `open more than ${policy.maxChaseR}R past ${cand.ref}`, "data goes stale or HYDRA vetoes at fill time"],
      account, riskStatus: "pending",
    };
  };
  TD.planMissing = p => ["instrument", "strategy", "direction", "entryCondition", "entryPrice", "entryZone", "stop", "target", "rr", "timeframe", "expiresMin", "invalidation"]
    .filter(k => p[k] == null || (typeof p[k] === "number" && !Number.isFinite(p[k])) || (Array.isArray(p[k]) && !p[k].length));

  // ---- LUMEN: pass or fail checks, then a documented grade ---------------------
  // Hard checks: strategy, structure, reward:risk, data quality. One failure is Grade C.
  // Soft checks: market confirmation, volume, volatility, historical evidence.
  //   Grade A: all hard checks and at least 3 of 4 soft checks.
  //   Grade B: all hard checks and exactly 2 soft checks.
  //   Grade C: everything else.
  TD.lumen = ({ cand, plan, c, quality, fresh, confirm, evidence, policy, rules }) => {
    const i = cand.i, bars = c.bars, b = bars[i], side = cand.side;
    const vwap = c.vwap[i], atr = c.atr(i);
    const slot = c.profile?.slot?.[b[0]], vol = slot ? b[V] / slot : null;
    const stopAtr = atr > 0 ? Math.abs(cand.ref - cand.stop) / atr : null;
    const chk = (id, label, hard, pass, detail) => ({ id, label, hard, pass: !!pass, detail });
    const checks = [
      chk("strategy", "Matches the strategy", true, !cand.blocked, cand.blocked || "signal allowed by this account's rules"),
      chk("structure", "Structure aligned", true, (b[C] - vwap) * side >= 0, `close ${r2(b[C])} vs VWAP ${r2(vwap)}`),
      chk("rr", "Reward to risk", true, plan.rr != null && plan.rr >= rules.minRewardRisk, `${plan.rr ?? "n/a"}R, needs ${rules.minRewardRisk}R`),
      chk("data", "Data quality", true, quality.usable && fresh.status !== "stale" && fresh.status !== "none", quality.usable ? `${fresh.status}${fresh.delayMin != null ? `, ${fresh.delayMin} min behind` : ""}` : "bad bars in the session"),
      chk("confirm", "Market confirms", false, confirm.ok, confirm.detail),
      chk("volume", "Volume", false, vol != null && vol >= rules.minBarVolRatio, vol != null ? `${r2(vol)}x slot average, needs ${rules.minBarVolRatio}x` : "no volume history"),
      chk("volatility", "Volatility", false, stopAtr != null && stopAtr >= policy.minStopAtr && stopAtr <= policy.maxStopAtr, stopAtr != null ? `stop ${r2(stopAtr)} ATR, band ${policy.minStopAtr}-${policy.maxStopAtr}` : "no ATR"),
      chk("evidence", "Historical evidence", false, !!evidence?.ok, evidence?.detail || "no research on record"),
    ];
    const hardOk = checks.filter(x => x.hard).every(x => x.pass), soft = checks.filter(x => !x.hard && x.pass).length;
    const grade = !hardOk ? "C" : soft >= policy.gradeASoft ? "A" : soft >= policy.gradeBSoft ? "B" : "C";
    return { grade, passed: checks.filter(x => x.pass).length, total: checks.length, checks };
  };

  // Research on record for a variant: positive on both halves with enough trades.
  TD.evidenceFrom = (first, second, minTrades) => {
    if (!first || !second) return { ok: false, detail: "no research on record" };
    const ok = first.signals >= minTrades && second.signals >= minTrades && first.avg_r > 0 && second.avg_r > 0;
    return { ok, detail: `research ${first.avg_r}R (${first.signals}) and ${second.avg_r}R (${second.signals})` };
  };

  // ---- News check --------------------------------------------------------------
  // cal: { known, events: [{ ts, name }], earnings: { TICKER: when } }
  TD.newsCheck = ({ symbol, signalSec, cal, rules }) => {
    if (!cal?.known) return { status: "UNKNOWN", detail: "no calendar for this date, so event risk is unknown" };
    const ev = (cal.events || []).find(e => signalSec >= e.ts - rules.eventBlackoutBefore * 60 && signalSec <= e.ts + rules.eventBlackoutAfter * 60);
    if (ev) return { status: "BLACKOUT", detail: `${ev.name}: no new entries ${rules.eventBlackoutBefore} min before to ${rules.eventBlackoutAfter} min after` };
    if (cal.earnings?.[symbol]) return { status: "BLACKOUT", detail: `${symbol} reports earnings today (${cal.earnings[symbol]})` };
    return { status: "CLEAR", detail: "no scheduled event near this bar" };
  };

  // Why this plan could fail, read straight from the checks. No forecast, no odds.
  TD.failureNotes = ({ lumen, news, plan }) => {
    const notes = lumen.checks.filter(x => !x.pass).map(x => `${x.label}: ${x.detail}`);
    if (news.status !== "CLEAR") notes.push(`News: ${news.detail}`);
    notes.push(`Even a clean setup can lose: a trade through ${plan.stop} is a full -1R`);
    return notes;
  };

  // ---- HYDRA: hard limits. VETO is final; nothing downstream can reverse it -----
  // book: { startEur, realized, streak, open: [{ symbol, notional, unrealized }], pendingSymbols }
  TD.hydra = ({ plan, book, px, fresh, sessionOpen, m, rules, policy }) => {
    const checks = [];
    const add = (id, pass, detail, code = id) => checks.push({ id, pass: !!pass, detail, code });
    const need = [px, plan.stop, plan.target, book?.startEur, book?.realized].every(Number.isFinite) && fresh?.status != null && fresh.status !== "none";
    add("essentials", need, need ? "price, stop, target, equity and data age known" : "an essential input is missing, so no entry");
    const open = book?.open || [], unreal = open.reduce((s, p) => s + (p.unrealized || 0), 0);
    const dayPnl = (book?.realized || 0) + unreal, limit = -rules.dailyLossLimitPct / 100 * (book?.startEur || 0);
    add("data_age", need && fresh.status !== "stale", `data ${fresh?.delayMin ?? "?"} min behind, limit ${policy.maxDataDelayMin}`, "stale");
    add("session", sessionOpen && m <= rules.entryEnd, sessionOpen ? `bar ${TD.fmtTime(m)}, last entry ${TD.fmtTime(rules.entryEnd)}` : "session closed");
    add("daily_loss", dayPnl > limit, `day P&L ${r2(dayPnl)} € with open trades, limit ${r2(limit)} €`);
    add("losing_streak", (book?.streak || 0) < rules.maxConsecutiveLosses, `${book?.streak || 0} losses in a row, stop at ${rules.maxConsecutiveLosses}`);
    add("positions", open.length < rules.maxOpenPositions, `${open.length} open, max ${rules.maxOpenPositions}`);
    const dup = open.some(p => p.symbol === plan.instrument) || (book?.pendingSymbols || []).includes(plan.instrument);
    add("duplicate", !dup, dup ? `already holding or waiting for ${plan.instrument}: no adding` : "no position or order in this ticker");
    const group = TD.groupOf(plan.instrument), inGroup = open.filter(p => TD.groupOf(p.symbol) === group).length;
    add("correlation", inGroup < policy.maxPerGroup, `${inGroup} open in group ${group}, max ${policy.maxPerGroup}`);
    const stopPct = need ? Math.abs(px - plan.stop) / px : NaN;
    add("stop_side", need && (px - plan.stop) * (plan.direction === "long" ? 1 : -1) > 0, `stop ${plan.stop} against entry ${r2(px ?? NaN)}`);
    const equity = (book?.startEur || 0) + (book?.realized || 0), risk = rules.riskPerTradePct / 100 * equity;
    const room = Math.max(0, equity * rules.buyingPowerX - open.reduce((s, p) => s + p.notional, 0));
    const want = risk / stopPct, notional = Math.min(want, room);
    add("buying_power", notional > 0, `room ${r2(room)} €, wanted ${r2(want)} €`);
    const vetoed = checks.filter(x => !x.pass);
    return { decision: vetoed.length ? "VETO" : "PASS", code: vetoed[0]?.code ?? null, reason: vetoed[0]?.detail ?? `Risk ${r2(notional * stopPct)} € on ${r2(notional)} € notional`, checks,
      notional: vetoed.length ? 0 : r2(notional), riskEur: vetoed.length ? 0 : r2(notional * stopPct) };
  };

  // ---- Head Trader (CLAUDE on the diagram): a fixed decision table --------------
  // It can only be stricter than HYDRA: there is no path from VETO to APPROVE.
  TD.HEAD_DECISIONS = { approve: "APPROVE PAPER TRADE", reject: "REJECT TRADE", wait: "WAIT FOR CONFIRMATION", reeval: "REQUEST RE-EVALUATION" };
  TD.headTrader = ({ missing, lumen, news, hydra, requireGrade, retry = false }) => {
    const D = TD.HEAD_DECISIONS, say = (decision, reason) => ({ decision, reason });
    if (missing.length) return say(D.reject, `Plan is incomplete: ${missing.join(", ")}`);
    if (hydra.decision === "VETO") return hydra.code === "stale" && !retry ? say(D.reeval, `Data too old: ${hydra.reason}`) : say(D.reject, `HYDRA veto: ${hydra.reason}`);
    if (news.status === "BLACKOUT") return say(retry ? D.reject : D.wait, news.detail);
    if (lumen.checks.find(x => x.id === "strategy" && !x.pass)) return say(D.reject, "Outside this account's rules");
    if (!requireGrade) return say(D.approve, `Mirror policy: rules passed, Grade ${lumen.grade} recorded`);
    if (lumen.grade === "A") return say(D.approve, `Grade A (${lumen.passed}/${lumen.total} checks), HYDRA passed`);
    if (lumen.grade === "B" && !retry) return say(D.wait, `Grade B (${lumen.passed}/${lumen.total} checks): needs one more confirmation on the next bar`);
    return say(D.reject, `Grade ${lumen.grade} (${lumen.passed}/${lumen.total} checks)`);
  };

  // ---- Practice book ---------------------------------------------------------------
  // A separate high-volume training book for each session (Asia, Europe, US), in
  // dollars, each always sized from $100,000. It runs every method at once so the desk collects evidence faster.
  // Its limits are its own and were doubled on Nov 12 at the user's request: 0.5% risk a
  // trade, 12 positions, 4 in a group, stop after 12 losses in a row or a 6% day loss.
  // `node scripts/replay-book.js --lessons` shows what that did on past sessions: bigger
  // swings, not a better edge. It never touches the four accounts.
  TD.PRACTICE = {
    id: "practice", startUsd: 100000, sessions: { asia: "Asia", europe: "Europe", us: "US" },
    strategies: ["crabel_orb", "raschke_holy_grail", "turtle_soup", "aziz_abcd", "shannon_vwap", "cameron_micro_pullback", "tjr_sweep_fvg"],
    rules: { riskPerTradePct: 0.5, maxOpenPositions: 12, maxConsecutiveLosses: 12, dailyLossLimitPct: 6 },
    // minStopPct: a stop closer than 0.05% of the price sits inside a normal spread.
    policy: { maxPerGroup: 4, minStopPct: 0.05 },
    // Books on near real-time data (US, Hyperliquid) drop a fill more than 5 minutes late.
    realtimeFillMin: 5,
    // Where the Coach's lessons size trades. With the doubled limits they beat no lessons
    // on both halves in Asia and the US, and were mixed in Europe (replay, Nov 12).
    // Europe, the focus books and Hyperliquid switched on too on Nov 12 at the user's request.
    lessons: { asia: true, us: true, europe: true },
    // Delay-tolerant setups from scripts/delay-study.js: positive after spread on both
    // halves at 20 minutes of delay. Run forward beside the volume books, as a test.
    focus: {
      europe: { strategy: "aziz_abcd", targetR: 2, longOnly: false, window: "am", trend: false },
      asia: { strategy: "crabel_orb", targetR: 1, longOnly: false, window: "day", trend: false },
    },
    // The user's decisions of Nov 13, from the vault note Recommendations (evidence:
    // data/scoreboard.json and data/shadow/exp-b, exp-d, exp-e). They change the live
    // books only, from `from` on. Replays and experiments keep the rules above, so every
    // registered result stays reproducible and suspended setups can still be measured.
    applied: {
      from: "2026-11-14",
      // Stock practice and Focus books: the limits of before Nov 12 (experiment e).
      rules: { riskPerTradePct: 0.25, maxOpenPositions: 8, maxConsecutiveLosses: 8, dailyLossLimitPct: 3 }, policy: { maxPerGroup: 3 },
      lessons: false, // Coach sizing off in every book: fixed fractional risk (experiment d)
      // The user's decision of Nov 15 ("Apply it live"): the learner agent (TD.AGENT) sizes every
      // practice, Focus and Hyperliquid book from the trades that book has closed. Not shown to help
      // when it was switched on; the forward lab keeps scoring it against fixed size.
      agent: true,
      // No new entries for these setups in that region's book.
      suspended: {
        us: ["crabel_orb", "shannon_vwap", "aziz_abcd"],
        europe: ["crabel_orb", "shannon_vwap", "turtle_soup", "aziz_abcd", "tjr_sweep_fvg"],
        asia: ["crabel_orb", "shannon_vwap", "turtle_soup", "aziz_abcd"],
        "hl-europe": ["shannon_vwap"],
      },
      focusOff: true, // neither Focus setup survives a 20-minute delay after costs (experiment b)
      // A fill is cancelled when a stopped round trip's costs would pass this share of the risk.
      costStopR: 0.1,
      // The user's decision of Dec 12: the mirror and Grade A books (official rules, paper money) get the same
      // minimum stop from this date; before it, 36 Europe/Asia trades lost 121R net on stops inside their costs.
      mirrorFrom: "2026-12-12",
      taxed: [".L", ".HK", ".KS"], // London, Hong Kong, Seoul: the transaction tax alone is several R a trade
    },
  };
  // ---- Time Machine (after the trader-timemachine skill) --------------------------
  // Before a practice entry, look up how the same method did on earlier days only.
  // history: [{ date, symbol, strategy, r }] from closed trades before today.
  // Rules fixed before any study ran:
  //   "symbol": skip if this method has 8+ past trades on this instrument averaging below 0R.
  //   "method": skip if this method has 20+ past trades in the region averaging below 0R.
  // Both look back 60 calendar days. Too few trades means no opinion: the trade goes ahead.
  // regions: where it is switched on in the live practice books. Set Nov 9 from
  // `node scripts/replay-book.js --timemachine`: only Europe "symbol" beat the plain book
  // in dollars on both halves (6 tries, 2 passes, both Europe, so it may be luck).
  TD.TIME_MACHINE = { lookbackDays: 60, symbol: { min: 8 }, method: { min: 20 }, regions: { europe: "symbol" } };
  TD.timeMachine = (history, { date, symbol, strategy, mode = "symbol" }) => {
    const T = TD.TIME_MACHINE, from = new Date(Date.parse(`${date}T00:00:00Z`) - T.lookbackDays * 864e5).toISOString().slice(0, 10);
    const past = history.filter(h => h.date < date && h.date >= from && h.strategy === strategy && (mode === "method" || h.symbol === symbol));
    const min = T[mode].min, avg = past.length ? past.reduce((s, h) => s + h.r, 0) / past.length : null;
    if (past.length < min) return { ok: true, n: past.length, avgR: avg == null ? null : r2(avg), detail: `${past.length} past trades, needs ${min} to judge` };
    return { ok: avg >= 0, n: past.length, avgR: r2(avg), detail: `${past.length} past trades averaging ${r2(avg)}R${avg < 0 ? ": skipped" : ""}` };
  };

  // ---- Lessons: the practice Coach sizes by the book's own record ----------------
  // history: this book's closed trades [{ date, strategy, side, m, r }]. Days before
  // `date` are split in two by date. A trait (method, side, time of day) with 8+ trades
  // in each half is cut to half risk when both halves average -0.15R or worse, and
  // pressed to 1.5x when both average +0.15R or better. A trade's size is the product of
  // its traits, kept between 0.25x and 2x. Nothing is skipped, so a cut trait keeps
  // trading small and can earn its size back. Practice books only.
  TD.LESSONS = { minPerHalf: 8, edgeR: 0.15, cut: 0.5, press: 1.5, minX: 0.25, maxX: 2 };
  TD.lessonKeys = ({ strategy, side, m }) => [`method ${strategy}`, `side ${side > 0 ? "long" : "short"}`, `time ${m < 660 ? "first 90 min" : m < 780 ? "midday" : "afternoon"}`];
  // keys(trade) names a trade's traits; the forward lab (scripts/forward-lab.js) passes its own.
  TD.lessons = (history, date, keys = TD.lessonKeys) => {
    const L = TD.LESSONS, past = history.filter(h => h.date < date), days = [...new Set(past.map(h => h.date))].sort(), mid = days[Math.floor(days.length / 2)];
    const table = {}, out = {};
    if (days.length < 2) return out;
    for (const h of past) for (const k of keys(h)) { const t = (table[k] ||= [{ n: 0, r: 0 }, { n: 0, r: 0 }])[h.date < mid ? 0 : 1]; t.n++; t.r += h.r; }
    for (const [k, [a, b]] of Object.entries(table)) {
      if (a.n < L.minPerHalf || b.n < L.minPerHalf) continue;
      const ra = a.r / a.n, rb = b.r / b.n;
      out[k] = { x: ra <= -L.edgeR && rb <= -L.edgeR ? L.cut : ra >= L.edgeR && rb >= L.edgeR ? L.press : 1, first: { signals: a.n, avg_r: r2(ra) }, second: { signals: b.n, avg_r: r2(rb) } };
    }
    return out;
  };
  // The size multiplier for one setup, why, and the record of its method for the checklist.
  TD.lessonFor = (lessons, trade) => {
    const L = TD.LESSONS, keys = TD.lessonKeys(trade), hit = keys.filter(k => lessons[k] && lessons[k].x !== 1);
    const x = r2(Math.min(L.maxX, Math.max(L.minX, hit.reduce((p, k) => p * lessons[k].x, 1)))), me = lessons[keys[0]];
    return { x, detail: hit.length ? `${x}x risk: ${hit.map(k => `${k} ${lessons[k].first.avg_r}R (${lessons[k].first.signals}) then ${lessons[k].second.avg_r}R (${lessons[k].second.signals})`).join("; ")}` : "normal risk: no trait has a clear record yet",
      evidence: me ? (e => ({ ok: e.ok, detail: e.detail.replace("research", "this book's record") }))(TD.evidenceFrom(me.first, me.second, L.minPerHalf)) : { ok: false, detail: "this book has too few trades of this method to judge" } };
  };

  // ---- Learner agent: tabular Q-learning, one experience a closed trade ----------
  // State: the trade's method, side and time of day (for the lab's zones: zone type). Action:
  // the size, 0.5x, 1x or 1.5x. Reward: size x the trade's net R, so one number per state is
  // the whole table: q, the value of one unit of size, and Q(state, size) = size x q. After
  // every closed trade q moves a tenth of the way to that trade's result (a plain average for
  // the first ten), so recent trades count more. The result is clipped at 3R either way, or
  // one trade with a tiny stop would rewrite a state. With 8+ experiences, q of -0.15R or
  // worse trades at half size and +0.15R or better at 1.5x. Nothing is skipped, so every
  // state keeps learning. Numbers fixed on Nov 15 before any run. The live books use it from
  // TD.PRACTICE.applied.agent on; scripts/forward-lab.js scores it beside fixed size.
  TD.AGENT = { alpha: 0.1, clip: 3, min: 8, edge: 0.15, cut: 0.5, press: 1.5 };
  TD.agentState = keys => keys.slice(0, 3).join(" · ");
  TD.agentLearn = (Q, state, r) => { const A = TD.AGENT, s = (Q[state] ||= { q: 0, n: 0 }); s.n++; s.q += Math.max(A.alpha, 1 / s.n) * (Math.max(-A.clip, Math.min(A.clip, r)) - s.q); return Q; };
  TD.agentSize = s => { const A = TD.AGENT; return s && s.n >= A.min ? (s.q <= -A.edge ? A.cut : s.q >= A.edge ? A.press : 1) : 1; };
  // The traits of a saved trade (scripts/lib/tradelog.js), read at its signal bar as the live book does.
  TD.tradeKeys = t => TD.lessonKeys({ strategy: t.setup, side: t.side, m: t.signalMin ?? t.entryMin ?? 0 });

  TD.practiceBookId = session => `practice-${session}:all`;
  TD.practiceVariant = strategy => ({ strategy, targetR: null, longOnly: false, window: "day", trend: false });

  // The Coach's gate applied to practice trades, oldest first. A method is paused only
  // if the book without it beats the whole book by 0.03R on both halves of the record,
  // with at least 40 of its trades in each half. At most one change at a time.
  TD.practiceGate = trades => {
    const avg = l => (l.length ? l.reduce((s, x) => s + x.r, 0) / l.length : null);
    const mid = Math.floor(trades.length / 2), A = trades.slice(0, mid), B = trades.slice(mid);
    const ids = [...new Set(trades.map(t => t.strategy))];
    const table = ids.map(id => { const l = trades.filter(t => t.strategy === id); return { strategy: id, trades: l.length, wins: l.filter(t => t.r > 0).length, avgR: r2(avg(l)) }; }).sort((p, q) => q.avgR - p.avgR);
    const tests = ids.map(id => {
      const without = l => avg(l.filter(t => t.strategy !== id)), mine = l => l.filter(t => t.strategy === id).length;
      const gainA = without(A) - avg(A), gainB = without(B) - avg(B);
      return { strategy: id, pass: mine(A) >= 40 && mine(B) >= 40 && gainA >= 0.03 && gainB >= 0.03, gain: Math.min(gainA, gainB), evidence: `Without it: +${r2(gainA)}R and +${r2(gainB)}R a trade on the two halves (${mine(A)} and ${mine(B)} of its trades)` };
    }).filter(x => x.pass).sort((p, q) => q.gain - p.gain);
    return { trades: trades.length, avgR: trades.length ? r2(avg(trades)) : null, table, pause: tests[0] ?? null };
  };

  // ---- Coach ---------------------------------------------------------------------
  // The same gate as the Crabel experiment: at least 0.03R a trade better on both
  // historical halves, with at least 40 trades in each. A pass is a proposal for the
  // user. Nothing applies it, and fixed accounts stay fixed.
  TD.gradeGate = (baseFirst, baseSecond, first, second) => {
    const pass = first.trades >= 40 && second.trades >= 40 && first.avgR >= baseFirst.avgR + 0.03 && second.avgR >= baseSecond.avgR + 0.03;
    return { pass, detail: `${baseFirst.avgR}R to ${first.avgR}R (${first.trades}), ${baseSecond.avgR}R to ${second.avgR}R (${second.trades})` };
  };
  // What keeps repeating across recorded decisions.
  TD.coachPatterns = items => {
    const closed = items.filter(x => x.status === "CLOSED"), tally = list => list.reduce((o, k) => { o[k] = (o[k] || 0) + 1; return o; }, {});
    const avg = l => (l.length ? r2(l.reduce((s, x) => s + x.r, 0) / l.length) : null);
    return { trades: closed.length, avgR: avg(closed), exits: tally(closed.map(x => x.exitReason)), vetoes: tally(items.filter(x => x.hydraCode).map(x => x.hydraCode)),
      byGrade: Object.fromEntries(["A", "B", "C"].map(g => [g, avg(closed.filter(x => x.grade === g))])), avgDelayToFillMin: closed.length ? r2(closed.reduce((s, x) => s + (x.delayToFillMin || 0), 0) / closed.length) : null,
      cancelled: items.filter(x => x.status === "CANCELLED").length, expired: items.filter(x => x.status === "EXPIRED").length };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
