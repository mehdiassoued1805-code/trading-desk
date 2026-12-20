// Strategy search on London Strategic Edge 5-minute bars (data/lse/bars, read only), held-out test, costs, baseline.
//   node scripts/research-lse-strategy.js          train period only: every candidate, the pick, nothing from the test years
//   node scripts/research-lse-strategy.js --test   the pick (frozen in data/research-lse-choice.json by the train run) and
//                                                  every other candidate on the test years, once, against buy-and-hold
// Fixed before any result was seen (2026-12-12):
//   split   train 2021-12-13..2024-12-31, test 2025-01-02..2026-12-11 (chronological; the test is never used to choose)
//   costs   per side 1.5 bp on QQQ, 3 bp on the stocks; leverage pays 6% a year; a short pays 0.3% a year to borrow
//   signal  uses bars up to the one closing at 15:50 New York; a trade at "the close" fills at the 16:00 close (market-on-close
//           orders are taken until 15:50); at "the open" at the 9:30 open. No bar after the signal is read. Dividends ignored.
//   metric  annualised Sharpe of daily net returns (risk-free 0, which counts a strategy's idle cash as earning nothing).
//   works   on the test years: net Sharpe above buy-and-hold's, still above it at double costs, and a stationary block
//           bootstrap (mean block 10 days, 5,000 draws, seed 42) puts P(Sharpe gap > 0) at 0.90 or more.
//   pick    on the train years only: the candidate with the highest net Sharpe among those beating their own baseline there.
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");

const ROOT = path.join(__dirname, "..");
const BARS = path.join(ROOT, "data", "lse", "bars");
const CHOICE = path.join(ROOT, "data", "research-lse-choice.json"), OUT = path.join(ROOT, "data", "research-lse-strategy.json");
const STOCKS = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD"];
const TRAIN = ["2021-12-13", "2024-12-31"], TEST = ["2025-01-02", "2026-12-11"];
const COST = { QQQ: 1.5e-4, stock: 3e-4 }, LEVER = 0.06 / 252, BORROW = 0.003 / 252;

// ---- data: one row a day per symbol ----------------------------------------------------------
// o = 9:30 open, c = 16:00 close, sig = 15:50 price (close of the bar starting 15:45), p10 = 10:00 price, p1530 = 15:30 open,
// rv = sum of squared 5-minute log returns from the open to 15:50 (what is known when the close order goes in).
function daily(sym) {
  const x = JSON.parse(fs.readFileSync(path.join(BARS, `${sym}.json`), "utf8")), out = new Map();
  for (const [d, b] of Object.entries(x.days)) {
    const at = m => b.find(r => r[0] === m), s = at(945), t10 = at(595), t1530 = at(930);
    if (!s || !t10 || !t1530) continue; // a day with a hole where a signal is read is left out
    let rv = 0, prev = b[0][1];
    for (const r of b) { if (r[0] > 945) break; rv += Math.log(r[4] / prev) ** 2; prev = r[4]; }
    out.set(d, { o: b[0][1], c: b.at(-1)[4], sig: s[4], p10: t10[4], p1530: t1530[1], rv });
  }
  return out;
}
const syms = ["QQQ", ...STOCKS], D = Object.fromEntries(syms.map(s => [s, daily(s)]));
const dates = [...D.QQQ.keys()].filter(d => syms.every(s => D[s].has(d))).sort(); // days every file has
// Day k's returns, from day k-1's figures (so day 0 has none).
const R = dates.map((d, k) => k ? Object.fromEntries(syms.map(s => { const a = D[s].get(dates[k - 1]), b = D[s].get(d);
  return [s, { cc: b.c / a.c - 1, on: b.o / a.c - 1, last30: b.p1530 ? b.c / b.p1530 - 1 : 0, early: b.p10 / a.c - 1, dayToSig: b.sig / a.c - 1, rv: b.rv }]; })) : null);
const inPeriod = (d, [a, b]) => d >= a && d <= b;

// ---- candidates: each returns net daily returns (index k = return earned on day k) and the matching baseline --------
const bhQQQ = k => R[k].QQQ.cc, bhStocks = k => STOCKS.reduce((s, x) => s + R[k][x].cc, 0) / STOCKS.length;
const trainRv = (() => { const v = dates.map((d, k) => (k && inPeriod(d, TRAIN) ? R[k].QQQ.rv : null)).filter(x => x != null); return v.reduce((a, b) => a + b, 0) / v.length; })();

function volManaged(N, L, costMult = 1) {
  // Weight held from day k's close to day k+1's close: target / recent volatility, from 5-minute bars up to 15:50.
  const w = dates.map((d, k) => { if (k < N) return null; let s = 0; for (let j = k - N + 1; j <= k; j++) s += R[j].QQQ.rv; return Math.min(L, Math.sqrt(trainRv / (s / N))); });
  return k => { const wp = w[k - 1], wpp = w[k - 2] ?? wp; if (wp == null) return null;
    return wp * R[k].QQQ.cc - COST.QQQ * costMult * Math.abs(wp - (wpp ?? 0)) - Math.max(0, wp - 1) * LEVER; };
}
const overnightQQQ = (costMult = 1) => k => R[k].QQQ.on - 2 * COST.QQQ * costMult;
const overnightStocks = (costMult = 1) => k => STOCKS.reduce((s, x) => s + R[k][x].on, 0) / STOCKS.length - 2 * COST.stock * costMult;
// Gao, Han, Li and Zhou (2018): the move from the prior close to 10:00 sets the side for the last half hour.
const intradayMomentum = (costMult = 1) => k => Math.sign(R[k].QQQ.early) * R[k].QQQ.last30 - (R[k].QQQ.early ? 2 * COST.QQQ * costMult : 0);
// Short-term reversal: at 15:50, long the 2 weakest of the 8 since yesterday's close, short the 2 strongest, 0.5 each,
// filled at the close; out at the next close ("cc") or the next open ("on"). A full round trip every day.
function reversal(hold, costMult = 1) {
  const picks = dates.map((d, k) => { if (!k) return null; const s = [...STOCKS].sort((a, b) => R[k][a].dayToSig - R[k][b].dayToSig); return { long: s.slice(0, 2), short: s.slice(-2) }; });
  return k => { const p = picks[k - 1]; if (!p) return null; const g = x => R[k][x][hold];
    return 0.5 * (g(p.long[0]) + g(p.long[1])) - 0.5 * (g(p.short[0]) + g(p.short[1])) - 4 * COST.stock * costMult - BORROW; };
}

const CANDIDATES = [
  ...[5, 10, 22].flatMap(N => [1, 1.5].map(L => ({ id: `volmanaged|QQQ|N${N}|L${L}`, what: `QQQ, weight = min(${L}, train-average volatility / volatility of the last ${N} days from 5-minute bars), set at each close`, make: m => volManaged(N, L, m), base: bhQQQ, baseName: "buy-and-hold QQQ" }))),
  { id: "overnight|QQQ", what: "QQQ bought at the close, sold at the next open", make: overnightQQQ, base: bhQQQ, baseName: "buy-and-hold QQQ" },
  { id: "overnight|8 stocks", what: "the 8 stocks, equal weight, bought at the close, sold at the next open", make: overnightStocks, base: bhStocks, baseName: "buy-and-hold of the 8 stocks, equal weight" },
  { id: "intraday-momentum|QQQ", what: "QQQ, 15:30 to 16:00, long if it is up from the prior close at 10:00, short if down", make: intradayMomentum, base: bhQQQ, baseName: "buy-and-hold QQQ" },
  { id: "reversal|8 stocks|to close", what: "long the 2 weakest, short the 2 strongest of the 8 at 15:50, held to the next close", make: m => reversal("cc", m), base: bhStocks, baseName: "buy-and-hold of the 8 stocks, equal weight" },
  { id: "reversal|8 stocks|to open", what: "long the 2 weakest, short the 2 strongest of the 8 at 15:50, held to the next open", make: m => reversal("on", m), base: bhStocks, baseName: "buy-and-hold of the 8 stocks, equal weight" },
];

// ---- statistics: scripts/lib/perf.js -------------------------------------------------------------
const { stats, bootGap } = require("./lib/perf");

function series(c, period, costMult = 1) {
  const f = c.make(costMult), s = [], b = [];
  dates.forEach((d, k) => { if (!k || !inPeriod(d, period)) return; const v = f(k); if (v == null || !Number.isFinite(v)) return; s.push(v); b.push(c.base(k)); });
  return { s, b };
}

// ---- run -------------------------------------------------------------------------------------
const test = process.argv.includes("--test");
for (const c of CANDIDATES) registry.register({ id: `lse-search|${c.id}`, family: "lse-search", hypothesis: `${c.id} beats ${c.baseName} on net Sharpe out of sample`, rule: `${c.what}. Costs per side QQQ 1.5 bp, stocks 3 bp. Train ${TRAIN.join("..")}, test ${TEST.join("..")}, LSE 5m bars.`, metric: "net Sharpe vs baseline Sharpe", threshold: "test: above baseline, also at 2x costs, bootstrap P(gap>0) >= 0.90" });

console.log(`Data: ${dates.length} days every file has, ${dates[0]}..${dates.at(-1)}; QQQ and ${STOCKS.join(", ")}.`);
const train = CANDIDATES.map(c => { const { s, b } = series(c, TRAIN); return { id: c.id, what: c.what, baseline: c.baseName, train: stats(s), baseTrain: stats(b) }; });
console.log(`\nTRAIN ${TRAIN.join("..")}  (net Sharpe | ann. return | max drawdown)   vs baseline`);
for (const t of train) console.log(`${t.id.padEnd(30)} ${String(t.train.sharpe).padStart(6)} ${String(t.train.annReturn).padStart(6)}% ${String(t.train.maxDD).padStart(6)}%   | ${t.baseline}: ${t.baseTrain.sharpe}, ${t.baseTrain.annReturn}%, ${t.baseTrain.maxDD}%`);

if (!test) {
  const eligible = train.filter(t => t.train.sharpe > t.baseTrain.sharpe).sort((a, b) => b.train.sharpe - a.train.sharpe);
  const pick = eligible[0] || null;
  fs.writeFileSync(CHOICE, JSON.stringify({ chosenAt: new Date().toISOString(), rule: "highest train net Sharpe among candidates beating their baseline on train", pick: pick?.id ?? null, train }, null, 1));
  console.log(`\nPick (train only): ${pick ? pick.id : "none beats its baseline on train"}. Frozen in ${path.relative(ROOT, CHOICE)}. Now run with --test, once.`);
} else {
  const choice = JSON.parse(fs.readFileSync(CHOICE, "utf8"));
  if (fs.existsSync(OUT)) console.log("\nNote: a test run already exists; this repeats it with the same frozen pick (same data, same numbers).");
  const rows = CANDIDATES.map(c => {
    const { s, b } = series(c, TEST), d2 = series(c, TEST, 2), st = stats(s), bt = stats(b), boot = bootGap(s, b);
    const works = st.sharpe > bt.sharpe && stats(d2.s).sharpe > bt.sharpe && boot.pAbove0 >= 0.9 && st.annReturn > 0;
    registry.record(`lse-search|${c.id}`, { trainSharpe: train.find(t => t.id === c.id).train.sharpe, testSharpe: st.sharpe, baseTestSharpe: bt.sharpe, testSharpe2xCost: stats(d2.s).sharpe, pGapAbove0: boot.pAbove0, works });
    return { id: c.id, what: c.what, baseline: c.baseName, test: st, baseTest: bt, test2xCost: stats(d2.s), boot, works, picked: c.id === choice.pick };
  });
  console.log(`\nTEST ${TEST.join("..")}  (net Sharpe | ann. return | max drawdown | Sharpe at 2x costs | P(gap>0), 95% CI of gap)   vs baseline`);
  for (const r of rows) console.log(`${(r.picked ? "* " : "  ") + r.id.padEnd(30)} ${String(r.test.sharpe).padStart(6)} ${String(r.test.annReturn).padStart(6)}% ${String(r.test.maxDD).padStart(6)}%  2x ${String(r.test2xCost.sharpe).padStart(5)}  P ${r.boot.pAbove0} [${r.boot.ci95.join(", ")}]  | ${r.baseline}: ${r.baseTest.sharpe}, ${r.baseTest.annReturn}%, ${r.baseTest.maxDD}%  ${r.works ? "WORKS" : ""}`);
  const p = rows.find(r => r.picked);
  console.log(`\nThe pick (${choice.pick ?? "none"}) ${p ? (p.works ? "meets" : "does NOT meet") : "-"} the test bar.`);
  fs.writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), split: { TRAIN, TEST }, costs: COST, pick: choice.pick, train, test: rows }, null, 1));
}
