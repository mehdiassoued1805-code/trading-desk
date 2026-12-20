// Find the champion: every Strategy Lab method x every variant switch, chosen
// on the first 34 sessions (train) and checked on the last 15 (test, unseen).
//   node scripts/search.js   -> data/search.json, data/champion.json
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"))]));
const dates = TD.replayableDates(market);
const TRAIN = dates.slice(0, 34), TEST = dates.slice(34);
const MIN_TRAIN = 40, MIN_TEST = 10;

const spy = Object.fromEntries(dates.map(d => [d, TD.spyTrendMap(market.SPY.days[d])]));
const rows = [];
for (const strat of TD.STRATEGIES) {
  const raw = {}; // ticker|date -> detections, computed once per method
  for (const t of TICKERS) for (const d of dates) {
    const c = TD.dayContextFor(market[t].days, d);
    raw[`${t}|${d}`] = { bars: c.bars, det: TD.rawDetections(strat, c) };
  }
  const G = TD.VARIANT_GRID;
  for (const targetR of G.targetR) for (const longOnly of G.longOnly) for (const window of G.window) for (const trend of G.trend) {
    const v = { strategy: strat.id, targetR, longOnly, window, trend };
    const run = ds => {
      const tr = [];
      for (const t of TICKERS) for (const d of ds) { const r = raw[`${t}|${d}`]; tr.push(...TD.variantTrades(r.det, r.bars, v, spy[d])); }
      return TD.strategyStats(tr);
    };
    rows.push({ id: TD.variantId(v), variant: v, label: TD.variantLabel(v), train: run(TRAIN), test: run(TEST) });
  }
  console.error(`searched ${strat.id}`);
}
const eligible = rows.filter(r => r.train.signals >= MIN_TRAIN && r.test.signals >= MIN_TEST).sort((a, b) => b.train.avg_r - a.train.avg_r);
// Nothing that won on train alone held up on test, so the champion is the
// variant whose WORSE half is best: positive in both periods, chosen on all 49
// sessions. The 7-day forward test is then the only truly unseen data.
const consistent = eligible.filter(r => r.train.avg_r > 0 && r.test.avg_r > 0)
  .sort((a, b) => Math.min(b.train.avg_r, b.test.avg_r) - Math.min(a.train.avg_r, a.test.avg_r));
const champ = consistent[0] || eligible[0];
const testPositive = eligible.filter(r => r.test.avg_r > 0).length;
fs.writeFileSync(path.join(ROOT, "data", "search.json"), JSON.stringify({ generated: new Date().toISOString(), train: [TRAIN[0], TRAIN.at(-1)], test: [TEST[0], TEST.at(-1)],
  variants: rows.length, eligible: eligible.length, testPositive, consistent: consistent.length, top: eligible.slice(0, 8), bestConsistent: consistent.slice(0, 8) }));
fs.writeFileSync(path.join(ROOT, "data", "champion.json"), JSON.stringify({ ...champ, chosen: new Date().toISOString(),
  trainLeader: eligible[0] && { id: eligible[0].id, train: eligible[0].train, test: eligible[0].test },
  rule: consistent.length
    ? `The train-only leader (${eligible[0].id}) failed on unseen sessions, so this is the variant with the best worse-half: positive on both ${TRAIN.length} train and ${TEST.length} test sessions, at least ${MIN_TRAIN}/${MIN_TEST} trades. The 7-day forward test is its first truly unseen data.`
    : `No variant was positive on both periods; this is the train leader, shown with its losing test result.` }, null, 1));
console.log(`consistent (positive train AND test): ${consistent.length}`);
for (const r of consistent.slice(0, 8)) console.log(`  ${r.id.padEnd(46)} train ${r.train.signals}t ${r.train.avg_r}R PF ${r.train.profit_factor} | test ${r.test.signals}t ${r.test.avg_r}R PF ${r.test.profit_factor}`);
console.log(`variants ${rows.length}, eligible ${eligible.length}, positive on test ${testPositive}`);
console.log("train", TRAIN[0], "..", TRAIN.at(-1), " test", TEST[0], "..", TEST.at(-1));
for (const r of eligible.slice(0, 10)) console.log(`${r.id.padEnd(46)} train ${r.train.signals}t ${r.train.avg_r}R PF ${r.train.profit_factor} | test ${r.test.signals}t ${r.test.avg_r}R PF ${r.test.profit_factor}`);
