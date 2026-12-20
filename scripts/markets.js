// Do any markets suit these methods better than US stocks? Runs every method on
// every market group on one scale (data/world, 0.01% slippage each way), and every
// variant on both halves of the history: node scripts/markets.js
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const WORLD = path.join(ROOT, "data", "world"), BARS = path.join(ROOT, "data", "bars");
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));
const groups = {};
for (const [g, syms] of Object.entries(read(path.join(WORLD, "index.json"))))
  groups[g] = syms.map(s => read(path.join(WORLD, `${s.replace(/[^A-Za-z0-9.-]/g, "_")}.json`)));
// US stocks on the same scale as everything else: first close = 100.
const US = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
groups["US stocks"] = US.map(s => {
  const d = read(path.join(BARS, `${s}.json`)), first = Object.keys(d.days).sort()[0], k = 100 / d.days[first][0][4];
  const days = Object.fromEntries(Object.entries(d.days).map(([date, bars]) => [date, bars.map(b => [b[0], TD.r2(b[1] * k), TD.r2(b[2] * k), TD.r2(b[3] * k), TD.r2(b[4] * k), b[5]])]));
  return { symbol: s, days };
});

const SIM = { flatLast: true };
const MIN_HALF = 30;
const rows = [];
for (const [group, instruments] of Object.entries(groups)) {
  const allDates = [...new Set(instruments.flatMap(x => Object.keys(x.days).sort().slice(10)))].sort();
  const mid = allDates[Math.floor(allDates.length / 2)];
  const out = { group, instruments: instruments.map(x => x.symbol), sessions: allDates.length, methods: [], consistent: [] };
  for (const strat of TD.STRATEGIES) {
    const raw = [];
    for (const inst of instruments) for (const d of Object.keys(inst.days).sort().slice(10)) {
      const c = TD.dayContextFor(inst.days, d);
      raw.push({ d, bars: c.bars, det: TD.rawDetections(strat, c) });
    }
    const run = v => {
      const a = [], b = [];
      for (const r of raw) (r.d < mid ? a : b).push(...TD.variantTrades(r.det, r.bars, v, null, SIM));
      return { all: TD.strategyStats(a.concat(b)), first: TD.strategyStats(a), second: TD.strategyStats(b) };
    };
    const G = TD.VARIANT_GRID;
    const plain = run({ strategy: strat.id, targetR: null, longOnly: false, window: "day", trend: false });
    out.methods.push({ id: strat.id, trader: strat.trader, ...plain });
    for (const targetR of G.targetR) for (const longOnly of G.longOnly) for (const window of G.window) {
      const v = { strategy: strat.id, targetR, longOnly, window, trend: false }, s = run(v);
      if (s.first.signals >= MIN_HALF && s.second.signals >= MIN_HALF && s.first.avg_r > 0 && s.second.avg_r > 0)
        out.consistent.push({ id: TD.variantId(v), first: s.first, second: s.second, all: s.all });
    }
  }
  out.consistent.sort((p, q) => Math.min(q.first.avg_r, q.second.avg_r) - Math.min(p.first.avg_r, p.second.avg_r));
  rows.push(out);
  const line = out.methods.map(m => `${m.id.split("_")[0].slice(0, 7)} ${m.all.avg_r ?? "-"}R(${m.all.signals})`).join("  ");
  console.log(`${group.padEnd(14)} ${line}`);
  console.log(`  both halves positive, ${MIN_HALF}+ trades each: ${out.consistent.length} of 140`);
  for (const c of out.consistent.slice(0, 3)) console.log(`    ${c.id.padEnd(44)} ${c.first.signals}t ${c.first.avg_r}R | ${c.second.signals}t ${c.second.avg_r}R`);
}
fs.writeFileSync(path.join(ROOT, "data", "world-results.json"), JSON.stringify({ generated: new Date().toISOString(), tested: 140, minHalf: MIN_HALF, groups: rows }));
