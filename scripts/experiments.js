// Phase 3: one experiment at a time, each in its own shadow book under data/shadow/.
// A shadow book is a replay through the desk's own paper book (or, for the opening range
// test, its own simulator), scored after costs. It never touches a live book, an official
// account or a saved trade. Every trial is written to the registry BEFORE it runs, with
// its hypothesis, rule, metric and pass threshold; the result is appended afterwards.
//   node scripts/experiments.js         run them all, in order
//   node scripts/experiments.js a c     run some
// The stock pool for (a) comes from `node scripts/fetch-bars.mjs --out=pool <tickers>`.
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT, US, read, worldFile } = require("./lib/deskrun");
const S = require("./lib/stats");
const { net } = require("./lib/costs");
const { itemTrade, loadTrades } = require("./lib/tradelog");
const orb = require("./lib/orb-sip");
const registry = require("./registry");
const { writeJson } = require("./lib/store");
const SHADOW = path.join(ROOT, "data", "shadow");
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

// Gross trades -> costs off -> the same numbers as a scoreboard row, plus held-out folds.
function score(gross, trials) {
  const n = gross.map(t => net(t)), s = S.rowStats(n, { trials }), days = [...new Set(n.map(t => t.date))].sort();
  return { n: s.n, days: s.days ?? 0, winRate: s.n ? r2(s.winRate * 100) : null, grossMean: r2(S.mean(n.map(t => t.grossR))), mean: r2(s.mean), sd: r2(s.sd), t: r2(s.t), ci: s.ci ? s.ci.map(r2) : null,
    dsr: s.dsr == null ? null : Math.round(s.dsr * 1000) / 1000, status: s.status, folds: s.n ? rounded(S.cpcv(S.byDay(n), days)) : null, net: n };
}
const rounded = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? r2(v) : v]));
const slim = s => { const { net: _, ...rest } = s; return rest; };
const compact = l => l.map(t => [t.date, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]);
const perDay = (trades, f) => { const o = {}; for (const t of trades) (o[t.date] ||= []).push(t); return Object.entries(o).sort().map(([date, l]) => ({ date, ...f(l) })); };
const sumR = l => l.reduce((s, t) => s + t.r, 0);

// ---- shared replays of the practice books --------------------------------------------
const regimeUS = (market, qqq, date) => {
  const prior = days => Object.keys(days).filter(d => d < date).sort().slice(-10).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
  return TD.marketRegime({ prior: { SPY: prior(market.SPY.days), QQQ: prior(qqq.days) } }, TD.DEFAULT_RULES).regime;
};
const OLD_LIMITS = { rules: { riskPerTradePct: 0.25, maxOpenPositions: 8, maxConsecutiveLosses: 8, dailyLossLimitPct: 3 }, policy: { maxPerGroup: 3 } };
const memo = {};
// Each region's practice book over every stored session, at that region's usual data delay.
function replay(region, { limits = null, lessons = false } = {}) {
  const key = `${region}|${limits ? "old" : "now"}|${lessons}`;
  if (memo[key]) return memo[key];
  const R = require("./replay-book"), qqq = region === "us" ? read(path.join(ROOT, "data", "bars", "QQQ.json")) : null;
  const dates = R.practiceDates(region), history = [], trades = [];
  for (const date of dates) {
    const ls = lessons ? TD.lessons(history, date) : null; // only earlier days
    const b = R.practiceDay(date, region, null, { ...(limits || {}), lesson: ls ? t => TD.lessonFor(ls, t) : undefined });
    const regime = qqq && qqq.days[date] ? regimeUS(R.market, qqq, date) : null;
    for (const it of Object.values(b.items)) {
      if (it.status !== "CLOSED") continue;
      trades.push({ ...itemTrade(b, it, { kind: "shadow", book: `replay-${region}`, market: region, session: region }), regime, cur: "USD" });
      history.push({ date, strategy: it.cand.strategy, side: it.side, m: it.m, r: it.r });
    }
  }
  return (memo[key] = { dates, trades });
}
const REGIONS = ["us", "europe", "asia"];

// ---- the five experiments --------------------------------------------------------------
const EXPERIMENTS = {
  a: {
    name: "US opening range breakout: Stocks in Play against the fixed 20",
    hypothesis: "The 5-minute opening range breakout has a positive net mean R on each day's Stocks in Play, and a higher one than on the desk's fixed 20-stock list.",
    rule: "Zarattini, Barbon and Aziz (2024): top 20 by first-5-minute relative volume (100% or more of its 14-day average; price above $5; 14-day average volume 1M or more; ATR above $0.50). Trade the first candle's direction on a stop order at its high or low, stop 10% of ATR, exit at the close. The fixed list trades the same rule on the desk's 20 tickers every day. Two readings of a stop touched on the entry bar (cautious, lenient).",
    metric: "Net mean R a trade, cautious reading. Day-bootstrap 95% interval of Stocks in Play minus fixed list.",
    threshold: "Stocks in Play meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) and the interval of the difference is above 0.",
    trials: () => ["sip|cautious", "sip|lenient", "fixed20|cautious", "fixed20|lenient"],
    run(trials) {
      const dir = path.join(ROOT, "data", "pool"), files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".json")) : [];
      if (files.length < 50) return { skipped: `the stock pool has ${files.length} files: run scripts/fetch-bars.mjs --out=pool first` };
      const pool = files.map(f => read(path.join(dir, f))).map(x => ({ symbol: x.symbol, days: x.days }));
      const all = [...new Set(pool.flatMap(x => Object.keys(x.days)))].sort().filter(d => pool.filter(x => x.days[d]).length >= pool.length / 2), dates = all.slice(15);
      const pick = { sip: d => orb.stocksInPlay(pool, d), fixed20: orb.fixedList(pool, US) }, out = {}, byTrial = {};
      const asTrade = u => t => ({ ...t, id: `exp-a|${u}|${t.date}|${t.symbol}`, kind: "shadow", book: `exp-a-${u}`, market: "us", session: "us", setup: `orb_5min_${u}`, unit: "R", entryLimit: false,
        notional: 1000 * t.entry / Math.abs(t.entry - t.stop), pnl: 1000 * t.r, cur: "USD" }); // sized to risk $1,000 a trade
      for (const u of Object.keys(pick)) for (const mode of ["cautious", "lenient"]) {
        out[`${u}|${mode}`] = score(orb.run(pool, dates, pick[u], { cautious: mode === "cautious" }).map(asTrade(u)), trials);
        byTrial[`${u}|${mode}`] = slim(out[`${u}|${mode}`]);
      }
      const sip = out["sip|cautious"], fix = out["fixed20|cautious"], days = perDay([...sip.net.map(t => ({ ...t, u: 1 })), ...fix.net.map(t => ({ ...t, u: 0 }))], l => ({ a: l.filter(t => t.u), b: l.filter(t => !t.u) }));
      const gap = S.bootstrapDays(days, ds => S.mean(ds.flatMap(d => d.a).map(t => t.r)) - S.mean(ds.flatMap(d => d.b).map(t => t.r)));
      const exits = l => Object.fromEntries(["stop", "eos"].map(k => [k, l.filter(t => t.exitReason === k).length]));
      return { byTrial, pass: sip.status === "PASS" && gap.ci?.[0] > 0, trades: compact(sip.net),
        summary: { pool: pool.length, sessions: dates.length, from: dates[0], to: dates.at(-1), rows: byTrial, gap: { value: r2(gap.value), ci: gap.ci?.map(r2) }, exits: { sip: exits(sip.net), fixed20: exits(fix.net) },
          meanRvol: r2(S.mean(sip.net.map(t => t.rvol))), costR: { sip: r2(S.mean(sip.net.map(t => t.costR))), fixed20: r2(S.mean(fix.net.map(t => t.costR))) } } };
    },
  },
  b: {
    name: "Europe and Asia: which setups survive a 20-minute entry delay",
    hypothesis: "A setup that only works with instant data stops working when its signal arrives 20 minutes late, as Yahoo's Europe and Asia bars do.",
    rule: "Replay every setup now running in Europe and Asia (official accounts, Focus books, the seven practice methods) at 0 and at 20 minutes of delay, after costs. Then score the whole grid of 224 setups (method x target x window x entry type) at 20 minutes for overfitting.",
    metric: "Net mean R a trade at 20 minutes of delay, with a day-clustered t.",
    threshold: "A setup survives only with 80+ trades, a net mean above 0 and t of 2 or more at 20 minutes. Anything else is not kept on delayed data.",
    setups(region) {
      const st = read(path.join(ROOT, "data", "forward", "state.json")), off = st.world.find(w => w.id === region), P = TD.PRACTICE;
      return [{ label: `official ${off.name}`, v: off.variant, entry: "market" }, { label: `Focus: ${TD.variantId(P.focus[region])}, limit entry`, v: P.focus[region], entry: "limit" },
        ...P.strategies.map(s => ({ label: `practice ${s}`, v: TD.practiceVariant(s), entry: "market" }))];
    },
    trials() { return ["europe", "asia"].flatMap(r => [...this.setups(r).flatMap(s => [0, 20].map(d => `${r}|${s.label}|${d}min`)), `${r}|grid of 224 at 20min`]); },
    run(trials) {
      const D = require("./delay-study"), byTrial = {}, summary = {}, kept = [];
      for (const region of ["europe", "asia"]) {
        const list = D.index[D.GROUPS[region]].map(s => read(worldFile(s))).map(x => ({ symbol: x.symbol, days: x.days }));
        const dates = [...new Set(list.flatMap(x => Object.keys(x.days)))].sort().slice(10), base = dates.map(d => [d, D.baseDay(list, d)]);
        const run = (v, entry, delay) => base.flatMap(([d, f]) => D.runItems(f, d, region, v, entry, delay).map(it => ({ ...itemTrade({ date: d, strategy: v.strategy }, it, { kind: "shadow", book: `exp-b-${region}`, market: region, session: region }), setup: TD.variantId(v) })));
        const taxed = { yes: [], no: [] }; // London, Hong Kong and Seoul charge a transaction tax
        const rows = this.setups(region).map(s => {
          const at0 = score(run(s.v, s.entry, 0), trials), at20 = score(run(s.v, s.entry, 20), trials);
          for (const t of at20.net) taxed[/\.(L|HK|KS)$/.test(t.symbol) ? "yes" : "no"].push(t);
          byTrial[`${region}|${s.label}|0min`] = slim(at0); byTrial[`${region}|${s.label}|20min`] = slim(at20);
          const survives = at20.n >= 80 && at20.mean > 0 && at20.t >= 2;
          if (survives) kept.push(...at20.net);
          return { setup: s.label, at0: slim(at0), at20: slim(at20), survives };
        });
        const variants = {}; let positive = 0, strong = 0, best = null;
        for (const strategy of TD.PRACTICE.strategies) for (const targetR of [null, 1, 2, 3]) for (const window of ["day", "am"]) for (const entry of ["market", "limit"]) {
          const sc = score(run({ ...TD.practiceVariant(strategy), targetR, window }, entry, 20), trials), id = `${strategy}|${targetR ?? "own"}|${window}|${entry}`;
          if (sc.n < 80) continue;
          variants[id] = S.byDay(sc.net);
          if (sc.mean > 0) positive++; if (sc.mean > 0 && sc.t >= 2) strong++;
          if (!best || sc.mean > best.mean) best = { id, n: sc.n, mean: sc.mean, t: sc.t };
        }
        const grid = { scored: Object.keys(variants).length, positive, strong, best, ...rounded(S.cscv(variants, dates)) };
        byTrial[`${region}|grid of 224 at 20min`] = grid;
        const tax = l => ({ n: l.length, grossMean: r2(S.mean(l.map(t => t.grossR))), costR: r2(S.mean(l.map(t => t.costR))), mean: r2(S.mean(l.map(t => t.r))) });
        summary[region] = { sessions: dates.length, from: dates[0], to: dates.at(-1), rows, grid, byTax: { taxed: tax(taxed.yes), untaxed: tax(taxed.no) } };
      }
      return { byTrial, summary, pass: kept.length > 0, trades: compact(kept) };
    },
  },
  c: {
    name: "Regime gate: trade a setup only in regimes where it has paid",
    hypothesis: "Switching a setup off in market regimes where its net mean R was 0 or less on other days raises the US practice book's net mean R on days it has not seen.",
    rule: "US practice replay, current limits. Eight blocks of days, every pair held out in turn (28 splits), one day dropped on each side of a held-out block. On the other days, a setup-and-regime cell with 20+ trades and a net mean of 0 or less is switched off. The shadow book is the walk-forward version: each day uses only earlier days.",
    metric: "Held-out net mean R, gated minus ungated.",
    threshold: "The gated book beats the ungated one in at least 90% of the 28 splits and its median held-out mean is above 0.",
    trials: () => ["us|setup-by-regime gate"],
    run(trials) {
      const { dates, trades: gross } = replay("us"), all = score(gross, trials), tr = all.net, cellOf = t => `${t.setup} in ${t.regime}`;
      const offCells = l => { const c = {}; for (const t of l) { const x = (c[cellOf(t)] ||= { s: 0, n: 0 }); x.s += t.r; x.n++; } return new Set(Object.entries(c).filter(([, x]) => x.n >= 20 && x.s / x.n <= 0).map(([k]) => k)); };
      const bl = S.blocksOf(dates, 8), idx = Object.fromEntries(dates.map((d, i) => [d, i])), splits = [];
      for (const combo of S.combos(8, 2)) {
        const test = new Set(combo.flatMap(b => bl[b])), near = new Set([...test].flatMap(d => [dates[idx[d] - 1], dates[idx[d] + 1]]));
        const off = offCells(tr.filter(t => !test.has(t.date) && !near.has(t.date))), held = tr.filter(t => test.has(t.date)), kept = held.filter(t => !off.has(cellOf(t)));
        if (held.length && kept.length) splits.push({ ungated: S.mean(held.map(t => t.r)), gated: S.mean(kept.map(t => t.r)), kept: kept.length / held.length });
      }
      const med = a => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)], wins = splits.filter(s => s.gated > s.ungated).length / splits.length;
      const forward = tr.filter(t => !offCells(tr.filter(p => p.date < t.date)).has(cellOf(t))), fwd = S.rowStats(forward, { trials });
      const cells = {}; for (const t of tr) { const x = (cells[cellOf(t)] ||= { n: 0, s: 0 }); x.n++; x.s += t.r; }
      const res = { splits: splits.length, gatedWins: r2(wins), medianGated: r2(med(splits.map(s => s.gated))), medianUngated: r2(med(splits.map(s => s.ungated))), keptShare: r2(S.mean(splits.map(s => s.kept))),
        ungated: slim(all), walkForward: { n: fwd.n, mean: r2(fwd.mean), t: r2(fwd.t), ci: fwd.ci?.map(r2), status: fwd.status },
        cells: Object.entries(cells).map(([cell, x]) => ({ cell, n: x.n, mean: r2(x.s / x.n) })).sort((a, b) => b.n - a.n) };
      return { byTrial: { "us|setup-by-regime gate": res }, summary: { sessions: dates.length, from: dates[0], to: dates.at(-1), ...res }, pass: wins >= 0.9 && res.medianGated > 0, trades: compact(forward) };
    },
  },
  d: {
    name: "Coach sizing against fixed sizing, on the same trades",
    hypothesis: "The Coach's size multipliers (half size for traits with a losing record, 1.5x for a winning one) earn more per unit of risk than fixed size.",
    rule: "Walk-forward replay of each practice region with lessons on: each day's lessons read only earlier days. Same trades both ways: the Coach's result is the size-weighted net mean R, fixed sizing is the plain net mean R. The live books since Nov 12 are scored the same way.",
    metric: "Size-weighted net mean R minus plain net mean R, with a day-bootstrap 95% interval.",
    threshold: "The interval is above 0. Otherwise sizing by the book's own short record is not supported and fixed fractional risk stays.",
    trials: () => [...REGIONS.map(r => `${r}|replay`), "live books since 2026-11-12"],
    run(trials) {
      const one = gross => {
        const sc = score(gross, trials), days = perDay(sc.net, l => ({ xr: l.reduce((s, t) => s + t.riskX * t.r, 0), x: l.reduce((s, t) => s + t.riskX, 0), r: sumR(l), n: l.length }));
        const tot = (ds, k) => ds.reduce((s, d) => s + d[k], 0), gap = S.bootstrapDays(days, ds => tot(ds, "xr") / tot(ds, "x") - tot(ds, "r") / tot(ds, "n"));
        return { n: sc.n, days: days.length, resized: sc.net.filter(t => t.riskX !== 1).length, fixedMean: sc.mean, coachMean: r2(tot(days, "xr") / tot(days, "x")), gap: r2(gap.value), ci: gap.ci?.map(r2), pass: gap.ci?.[0] > 0 };
      };
      const byTrial = Object.fromEntries(REGIONS.map(r => [`${r}|replay`, one(replay(r, { lessons: true }).trades)]));
      byTrial["live books since 2026-11-12"] = one(loadTrades().filter(t => ["practice", "focus", "hl"].includes(t.kind) && t.date >= "2026-11-12"));
      return { byTrial, summary: { rows: byTrial }, pass: Object.values(byTrial).every(x => x.pass), trades: compact(score(replay("us", { lessons: true }).trades, trials).net) };
    },
  },
  e: {
    name: "Old practice limits against the doubled limits, on the same signals",
    hypothesis: "The limits doubled on Nov 12 (0.5% risk, 12 positions, 4 a group, 12 losses, 6% day stop) admit extra trades that earn nothing after costs, so they add risk without adding edge.",
    rule: "Replay each practice region twice on the same signals: old limits (0.25% risk, 8 positions, 3 a group, 8 losses, 3% day stop) and the current ones. Lessons off in both. The extra trades are those only the wider limits took.",
    metric: "Net mean R of the extra trades; each book's net result a day in % of equity and its worst day.",
    threshold: "Keep the doubled limits only if the extra trades have a net mean above 0 with t of 2 or more. Otherwise the old limits are the ones supported.",
    trials: () => REGIONS.map(r => `${r}|old vs doubled`),
    run(trials) {
      const byTrial = {}, bySetup = {}, extraAll = [];
      for (const region of REGIONS) {
        const old = score(replay(region, { limits: OLD_LIMITS }).trades, trials), now = score(replay(region).trades, trials), had = new Set(old.net.map(t => t.id));
        const extra = score(replay(region).trades.filter(t => !had.has(t.id)), trials), dates = replay(region).dates;
        const pct = s => { const by = Object.fromEntries(perDay(s.net, l => ({ p: l.reduce((a, t) => a + t.pnl, 0) / TD.PRACTICE.startUsd * 100 })).map(d => [d.date, d.p])), v = dates.map(d => by[d] ?? 0); return { meanDayPct: Math.round(S.mean(v) * 1000) / 1000, worstDayPct: r2(Math.min(...v)), totalPct: r2(S.sum(v)) }; };
        byTrial[`${region}|old vs doubled`] = { sessions: dates.length, old: { ...slim(old), ...pct(old) }, doubled: { ...slim(now), ...pct(now) }, extra: slim(extra), pass: extra.mean > 0 && extra.t >= 2 };
        const setups = {}; for (const t of replay(region).trades) (setups[t.setup] ||= []).push(t);
        bySetup[region] = Object.entries(setups).map(([setup, l]) => ({ setup, ...slim(score(l, trials)) })).sort((a, b) => b.n - a.n);
        extraAll.push(...extra.net);
      }
      return { byTrial, summary: { rows: byTrial, bySetup }, pass: Object.values(byTrial).every(x => x.pass), trades: compact(extraAll) };
    },
  },
};

function runOne(key, { file = registry.FILE, dir = SHADOW } = {}) {
  const e = EXPERIMENTS[key], ids = e.trials().map(t => `exp-${key}|${t}`), known = registry.read(file);
  // Logged before anything runs. A rerun keeps the first registration and appends a new result.
  for (const id of ids) registry.register({ id, family: "experiment", hypothesis: e.hypothesis, rule: e.rule, metric: e.metric, threshold: e.threshold }, file, known);
  const res = e.run(known.size);
  if (!res.skipped) for (const id of ids) registry.record(id, res.byTrial[id.slice(`exp-${key}|`.length)] ?? null, file);
  const book = { id: `exp-${key}`, name: e.name, registeredAt: known.get(ids[0]).registeredAt, hypothesis: e.hypothesis, rule: e.rule, metric: e.metric, threshold: e.threshold,
    generated: new Date().toISOString(), trials: known.size, skipped: res.skipped ?? null, pass: res.skipped ? null : !!res.pass, summary: res.summary ?? null, trades: res.trades ?? [] };
  writeJson(path.join(dir, `exp-${key}.json`), book, 0);
  return book;
}

module.exports = { EXPERIMENTS, runOne, score, replay, OLD_LIMITS, SHADOW };
if (require.main === module) {
  require("./experiment-swing"); require("./experiment-zones"); require("./experiment-zones2"); require("./experiment-setups"); require("./experiment-grid"); require("./experiment-quick"); require("./experiment-green"); require("./experiment-candle"); require("./experiment-flip"); require("./experiment-cost"); require("./experiment-hourly"); require("./experiment-spam"); require("./experiment-scalper"); require("./experiment-retest"); require("./experiment-autogold"); require("./experiment-probgold"); require("./experiment-markets-agree"); // experiments after the first five live in their own files and add themselves
  const want =process.argv.slice(2).filter(a => EXPERIMENTS[a]);
  for (const key of want.length ? want : Object.keys(EXPERIMENTS)) {
    const t = Date.now(), b = runOne(key);
    console.log(`exp-${key} ${b.skipped ? `SKIPPED: ${b.skipped}` : b.pass ? "PASSED its threshold" : "did not pass its threshold"} (${Math.round((Date.now() - t) / 1000)}s, ${b.trades.length} shadow trades)`);
  }
  require("./experiment-notes").write();
}
