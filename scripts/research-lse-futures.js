// Strategy search on 10 years of London Strategic Edge daily futures bars, held-out test, costs, baseline.
//   node scripts/research-lse-futures.js          train years only: every candidate and the pick
//   node scripts/research-lse-futures.js --test   the frozen pick and every candidate on the test years, once
// Data: the LSE continuous futures cached by lse.candles in data/lse (futures_<SYM>_1d_2016-12-14_2026-12-11.json), read only.
// Fixed before any result was seen (2026-12-12):
//   rolls   LSE's continuous futures are NOT roll-adjusted: a roll is a price step at a session open. A session's return is
//           close to close, except in the calendar windows where the index, bond and currency futures roll (checked on the
//           data: 31 to 39 of 41 windows hold a gap above the 95th percentile of other gaps), where it is open to close, so the
//           step is dropped. Metals keep their small steps (a bias of about the interest rate a year in favour of longs).
//           Energy (monthly steps, often large, no fixed window), grains and livestock are left out.
//           (First design used open to close every session; changed before any strategy was run, because the gaps hold real
//           moves: the S&P 500 future lost about 17% over weekends in 2017-2022 and gold gained about 38% in its gaps.)
//   split   train sessions to 2022-12-31, test from 2023-01-01 (to 2026-12-10); the test is never used to choose.
//   timing  a position is set from sessions up to the one that just closed and held through the next session (in at its open).
//   costs   per side: equity index, rates and FX 1 bp, metals 2 bp, on every change of position; plus each roll as one round
//           trip of the position (4 a year for index, rates, FX; 6 for metals). Futures returns are
//           already returns over cash, so no financing is added.
//   scale   every candidate is scaled by one constant so that its train-period volatility equals the baseline's (returns
//           and drawdowns comparable; Sharpe unchanged).
//   metric, pass bar and pick rule: as in scripts/research-lse-strategy.js (net Sharpe vs buy-and-hold; on the test above it,
//           above it at double costs, bootstrap P(gap > 0) >= 0.90; pick = best train Sharpe among those beating the baseline).
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { stats, bootGap } = require("./lib/perf");

const ROOT = path.join(__dirname, "..");
const SRC = sym => path.join(ROOT, "data", "lse", `futures_${sym}_1d_2016-12-14_2026-12-11.json`);
const CHOICE = path.join(ROOT, "data", "research-lse-futures-choice.json"), OUT = path.join(ROOT, "data", "research-lse-futures.json");
const GROUPS = { index: ["SP500", "NASDAQ100", "DOW", "RUSSELL2000"], rates: ["US2Y", "US5Y", "US10Y", "US30Y"], fx: ["EURUSD", "GBPUSD", "JPYUSD", "AUDUSD", "CADUSD", "CHFUSD", "NZDUSD", "MXNUSD"],
  metals: ["GOLD", "SILVER", "COPPER", "PLATINUM", "PALLADIUM"] };
const COST = { index: 1e-4, rates: 1e-4, fx: 1e-4, metals: 2e-4 }, ROLLS = { index: 4, rates: 4, fx: 4, metals: 6 };
const MKTS = Object.values(GROUPS).flat(), groupOf = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, l]) => l.map(s => [s, g])));
const TRAIN_END = "2022-12-31", TEST_START = "2023-01-01";

// ---- data: session date -> return, per market ---------------------------------------------------
// A session's date is its trade date: it opens the evening before (18:00 New York), so the start time plus 7 hours.
const tradeDate = t => new Date((t + 7 * 3600) * 1000).toISOString().slice(0, 10);
const Q = [3, 6, 9, 12], ROLL_WINDOW = { // trade dates where the front contract may change (index: 2nd Thursday; FX: before the 3rd Wednesday;
  index: (m, d) => Q.includes(m) && d >= 6 && d <= 18, fx: (m, d) => Q.includes(m) && d >= 5 && d <= 18, // bonds: before first notice day)
  rates: (m, d) => (Q.includes(m + 1) && d >= 20) || (Q.includes(m) && d <= 3), metals: () => false };
const R = {};
for (const s of MKTS) {
  R[s] = new Map(); const bars = JSON.parse(fs.readFileSync(SRC(s), "utf8")), inRoll = ROLL_WINDOW[groupOf[s]];
  bars.forEach((b, i) => { if (!(b[1] > 0) || !i) return; const d = tradeDate(b[0]), m = +d.slice(5, 7), day = +d.slice(8, 10);
    R[s].set(d, inRoll(m, day) ? b[4] / b[1] - 1 : b[4] / bars[i - 1][4] - 1); });
}
const dates = [...new Set(MKTS.flatMap(s => [...R[s].keys()]))].sort().filter(d => R.SP500.has(d)); // the S&P 500 future's sessions
const ret = (s, k) => R[s].get(dates[k]) ?? 0; // a market closed that session (holiday) earns nothing

// Trailing figures known at the close of session k (sessions k-n+1..k).
const trail = (s, k, n, f) => { let a = 0, m = 0; for (let j = Math.max(0, k - n + 1); j <= k; j++) if (R[s].has(dates[j])) { a = f(a, R[s].get(dates[j])); m++; } return [a, m]; };
const vol = (s, k, n = 60) => { const [q, m] = trail(s, k, n, (a, r) => a + r * r); return m >= n * 0.8 ? Math.sqrt(q / m) : null; };
const growth = (s, k, n) => { const [g, m] = trail(s, k, n, (a, r) => a + Math.log(1 + r)); return m >= n * 0.8 ? g : null; };

// ---- candidates: weights[k][market] set at the close of session k, earning session k+1 ------------
// Time-series momentum (Moskowitz, Ooi and Pedersen 2012): each market long if up over the lookback, short if down,
// sized to the same risk (1 / its 60-session volatility), averaged over the markets that have a signal.
function tsmom(L) {
  return dates.map((d, k) => { const w = {}, live = MKTS.filter(s => vol(s, k) && growth(s, k, L) != null);
    for (const s of live) w[s] = Math.sign(growth(s, k, L)) / vol(s, k) / live.length; return live.length ? w : null; });
}
// The stock study's train pick, unchanged: one index future, weight = min(1.5, its train-average volatility / the last 22 sessions').
function volManaged(s) {
  const tv = Math.sqrt(dates.reduce((a, d, k) => (d <= TRAIN_END && R[s].has(d) ? [a[0] + R[s].get(d) ** 2, a[1] + 1] : a), [0, 0]).reduce((q, m) => q / m));
  return dates.map((d, k) => { const v = vol(s, k, 22); return v ? { [s]: Math.min(1.5, tv / v) } : null; });
}
// Long every market at the same risk, always: the passive version of the momentum portfolio, as a second reference.
const riskParity = () => dates.map((d, k) => { const w = {}, live = MKTS.filter(s => vol(s, k)); for (const s of live) w[s] = 1 / vol(s, k) / live.length; return live.length ? w : null; });
const hold = s => dates.map(() => ({ [s]: 1 }));

// Net return of session k+1 from the weights set at k, after trading and roll costs.
function netSeries(W, costMult = 1) {
  return dates.map((d, k) => {
    if (!k || !W[k - 1]) return null;
    const w = W[k - 1], prev = W[k - 2] || {};
    let r = 0; for (const s in w) { const g = groupOf[s], c = COST[g] * costMult; r += w[s] * ret(s, k) - c * (Math.abs(w[s]) * ROLLS[g] * 2 / 252); }
    for (const s of new Set([...Object.keys(w), ...Object.keys(prev)])) r -= COST[groupOf[s]] * costMult * Math.abs((w[s] || 0) - (prev[s] || 0));
    return r;
  });
}
const CANDIDATES = [
  ...[63, 126, 252].map(L => ({ id: `tsmom|${L}`, what: `all ${MKTS.length} markets, long if up over the last ${L} sessions and short if down, each at the same risk`, W: () => tsmom(L), base: "SP500" })),
  { id: "volmanaged|SP500|N22|L1.5", what: "S&P 500 future, weight = min(1.5, train-average volatility / last 22 sessions' volatility)", W: () => volManaged("SP500"), base: "SP500" },
  { id: "volmanaged|NASDAQ100|N22|L1.5", what: "Nasdaq 100 future, the same rule", W: () => volManaged("NASDAQ100"), base: "NASDAQ100" },
];

// ---- run -------------------------------------------------------------------------------------
const inTrain = d => d <= TRAIN_END, inTest = d => d >= TEST_START;
const bh = Object.fromEntries(["SP500", "NASDAQ100"].map(s => [s, netSeries(hold(s))]));
const rp = netSeries(riskParity());
const test = process.argv.includes("--test");
for (const c of CANDIDATES) registry.register({ id: `lse-futures|${c.id}`, family: "lse-search", hypothesis: `${c.id} beats buy-and-hold ${c.base} futures on net Sharpe out of sample`, rule: `${c.what}. LSE daily continuous futures, close-to-close returns with roll gaps dropped, costs per side 1-2 bp plus rolls. Train to ${TRAIN_END}, test from ${TEST_START}.`, metric: "net Sharpe vs baseline Sharpe", threshold: "test: above baseline, also at 2x costs, bootstrap P(gap>0) >= 0.90" });

const pairs = (S, B, keep) => { const s = [], b = []; dates.forEach((d, k) => { if (keep(d) && S[k] != null && B[k] != null) { s.push(S[k]); b.push(B[k]); } }); return { s, b }; };
const sdOf = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
const rows = CANDIDATES.map(c => {
  const W = c.W(), raw = netSeries(W), tr = pairs(raw, bh[c.base], inTrain), scale = sdOf(tr.b) / sdOf(tr.s); // one constant from the train years
  const S = raw.map(v => (v == null ? null : v * scale)), S2 = netSeries(W, 2).map(v => (v == null ? null : v * scale));
  return { c, S, S2, scale };
});
console.log(`Data: ${MKTS.length} LSE continuous futures, ${dates.length} S&P 500 sessions ${dates[0]}..${dates.at(-1)}.`);
console.log(`\nTRAIN ..${TRAIN_END}  (net Sharpe | ann. return | max drawdown)   vs buy-and-hold of the baseline future`);
const train = rows.map(({ c, S, scale }) => { const p = pairs(S, bh[c.base], inTrain); return { id: c.id, what: c.what, baseline: `buy-and-hold ${c.base}`, scale: +scale.toFixed(3), train: stats(p.s), baseTrain: stats(p.b) }; });
for (const t of train) console.log(`${t.id.padEnd(30)} ${String(t.train.sharpe).padStart(6)} ${String(t.train.annReturn).padStart(6)}% ${String(t.train.maxDD).padStart(6)}%   | ${t.baseline}: ${t.baseTrain.sharpe}, ${t.baseTrain.annReturn}%, ${t.baseTrain.maxDD}%`);
const rpTrain = stats(pairs(rp, bh.SP500, inTrain).s); console.log(`(reference) long-only equal risk, all markets: Sharpe ${rpTrain.sharpe}`);

if (!test) {
  const pick = train.filter(t => t.train.sharpe > t.baseTrain.sharpe).sort((a, b) => b.train.sharpe - a.train.sharpe)[0] || null;
  fs.writeFileSync(CHOICE, JSON.stringify({ chosenAt: new Date().toISOString(), rule: "highest train net Sharpe among candidates beating their baseline on train", pick: pick?.id ?? null, train }, null, 1));
  console.log(`\nPick (train only): ${pick ? pick.id : "none beats its baseline on train"}. Frozen in ${path.relative(ROOT, CHOICE)}. Now run with --test, once.`);
} else {
  const choice = JSON.parse(fs.readFileSync(CHOICE, "utf8"));
  console.log(`\nTEST ${TEST_START}..  (net Sharpe | ann. return | max drawdown | Sharpe at 2x costs | P(gap>0), 95% CI)   vs baseline`);
  const res = rows.map(({ c, S, S2 }) => {
    const p = pairs(S, bh[c.base], inTest), p2 = pairs(S2, bh[c.base], inTest), st = stats(p.s), bt = stats(p.b), s2 = stats(p2.s), boot = bootGap(p.s, p.b);
    const works = st.sharpe > bt.sharpe && s2.sharpe > bt.sharpe && boot.pAbove0 >= 0.9 && st.annReturn > 0;
    registry.record(`lse-futures|${c.id}`, { trainSharpe: train.find(t => t.id === c.id).train.sharpe, testSharpe: st.sharpe, baseTestSharpe: bt.sharpe, testSharpe2xCost: s2.sharpe, pGapAbove0: boot.pAbove0, works });
    const r = { id: c.id, what: c.what, baseline: `buy-and-hold ${c.base}`, test: st, baseTest: bt, test2xCost: s2, boot, works, picked: c.id === choice.pick };
    console.log(`${(r.picked ? "* " : "  ") + r.id.padEnd(30)} ${String(st.sharpe).padStart(6)} ${String(st.annReturn).padStart(6)}% ${String(st.maxDD).padStart(6)}%  2x ${String(s2.sharpe).padStart(5)}  P ${boot.pAbove0} [${boot.ci95.join(", ")}]  | ${r.baseline}: ${bt.sharpe}, ${bt.annReturn}%, ${bt.maxDD}%  ${works ? "WORKS" : ""}`);
    return r;
  });
  const rpTest = stats(pairs(rp, bh.SP500, inTest).s); console.log(`(reference) long-only equal risk, all markets: Sharpe ${rpTest.sharpe}`);
  const p = res.find(r => r.picked);
  console.log(`\nThe pick (${choice.pick ?? "none"}) ${p ? (p.works ? "meets" : "does NOT meet") : "-"} the test bar.`);
  fs.writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), trainEnd: TRAIN_END, testStart: TEST_START, markets: MKTS, costs: COST, pick: choice.pick, train, test: res, reference: { riskParityTrain: rpTrain, riskParityTest: rpTest } }, null, 1));
}
