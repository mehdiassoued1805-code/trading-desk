// Experiment z: why the fast strategies lose to the spread, and does skipping expensive trades fix it?
// Same cells and window as experiment y. For each R cell: the mean before spread (gross) and after (net), then
// the pre-registered fix: take only trades whose spread costs at most MAX of the risk (stop distance).
//   node scripts/experiment-spread.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const Y = require("./experiment-2y");
const MAX = 0.1;

const TRIAL = {
  family: "experiment",
  hypothesis: "The desk's strategies lose mostly because the spread is large next to their stop; trades where the spread is small next to the stop earn more than their costs.",
  rule: `Experiment y's R cells and window (entries from 2024-12-01), unchanged, keeping only trades whose spread cost is at most ${MAX}R.`,
  metric: "Mean R a trade after spread, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. About 40 cells: one may pass by luck, so promising earns a forward demo test only.",
};

// Splits a cell's trades into the before-spread picture and the cheap-trades filter.
function split(trades, max = MAX) {
  const gross = trades.map(x => ({ ...x, r: x.r + x.cost }));
  return { gross: Y.stats(gross), net: Y.stats(trades), cheap: Y.verdict(trades.filter(x => x.cost <= max)), share: trades.length ? trades.filter(x => x.cost <= max).length / trades.length : 0 };
}

function main() {
  const cells = Y.CELLS.filter(c => c.unit === "R");
  for (const c of cells) registry.register({ id: `exp-z|${c.id}`, ...TRIAL });
  const get = Y.getter(), out = { ran: new Date().toISOString(), max: MAX, cells: {} };
  for (const c of cells) {
    const s = split(Y.collect(c, get).all), k = s.cheap;
    out.cells[c.id] = s;
    registry.record(`exp-z|${c.id}`, { trades: k.all.n, avg: k.all.avg, unit: "R", older: k.older, newer: k.newer, promising: k.promising });
    console.log(`${c.id.padEnd(36)} before spread ${String(s.gross.avg).padStart(7)}R  after ${String(s.net.avg).padStart(7)}R  | cheap ${String(Math.round(s.share * 100)).padStart(3)}% of trades: ${String(k.all.n).padStart(5)}  avg ${String(k.all.avg).padStart(7)}R  older ${k.older.avg}  newer ${k.newer.avg} t ${k.newer.t} ${k.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(__dirname, "..", "data", "shadow", "exp-z.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { split, MAX };
