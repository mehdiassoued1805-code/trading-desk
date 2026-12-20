// Experiment aa: TJR's model on the markets TJR himself mostly trades, the S&P 500 and the Nasdaq (the user, Nov 30:
// "see what most markets he trades on and let's do the same"). Experiment y's eight TJR versions, unchanged,
// on US500.c and USTEC.c only, entries from 2024-12-01 (M5 starts where the broker's 100,000 bars start, ~2025-07).
// Experiment ab (the user: "back tested for past few years") ran this on all the broker's history at 100,000 bars
// (M15 from 2022-09, M5 from 2025-07). Experiment ac (--all, after the user set Max bars to Unlimited): the same
// from 2020-07-01, where the broker's minute history becomes dense (2020-06-19), with each calendar year shown.
//   node scripts/experiment-tjr-us.js [--all]
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const Y = require("./experiment-2y");
const US = ["US500.c", "USTEC.c"], ALL = process.argv.includes("--all");
const EXP = ALL ? "exp-ac" : "exp-aa", FROM = ALL ? Date.UTC(2020, 6, 1) / 1000 : Date.UTC(2024, 11, 1) / 1000;
const COUNT = ALL ? { M5: 1000000, M15: 400000, H1: 100000, H4: 30000 } : undefined;

const TRIAL = {
  family: "experiment",
  hypothesis: "TJR's sequence earns more than its spread on the S&P 500 and Nasdaq, the markets he trades, even though it lost pooled over 22 markets.",
  rule: `Experiment y's TJR cells (src/tjr.js, M5/M15 entries, 1H/4H liquidity, window or any time, confirm or mid) unchanged, on US500.c and USTEC.c only, entries from ${ALL ? "2020-07-01" : "2024-12-01"}.`,
  metric: "Mean R a trade after spread, pooled over the two markets, older and newer half by entry time, with t; each market and each year shown too.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Eight versions: promising earns a forward demo test only.",
};

function main() {
  const get = Y.getter(COUNT), out = { ran: new Date().toISOString(), markets: US, cells: {} };
  for (const c of Y.CELLS.filter(c => c.family === "TJR")) {
    const id = `${EXP}|${c.id}`; registry.register({ id, ...TRIAL });
    const { all, start } = Y.collect({ ...c, markets: US }, get, FROM), v = Y.verdict(all);
    const each = Object.fromEntries(US.map(s => [s, Y.stats(all.filter(x => x.sym === s))]));
    const years = {}; for (const x of all) (years[new Date(x.t * 1000).getUTCFullYear()] ||= []).push(x);
    const gross = Y.stats(all.map(x => ({ r: x.r + x.cost }))), from = new Date(Math.max(start, FROM) * 1000).toISOString().slice(0, 10);
    out.cells[id] = { from, gross: gross.avg, each, years: Object.fromEntries(Object.entries(years).map(([y, a]) => [y, Y.stats(a)])), ...v };
    registry.record(id, { trades: v.all.n, avg: v.all.avg, unit: "R", from, older: v.older, newer: v.newer, promising: v.promising });
    console.log(`${c.id.padEnd(30)} from ${from} ${String(v.all.n).padStart(5)} trades win ${v.all.win}%  before spread ${gross.avg}R  after ${v.all.avg}R  older ${v.older.avg} newer ${v.newer.avg} t ${v.newer.t} | S&P ${each["US500.c"].n} ${each["US500.c"].avg}R  Nasdaq ${each["USTEC.c"].n} ${each["USTEC.c"].avg}R ${v.promising ? "PROMISING" : ""}`);
    if (ALL) console.log("   by year: " + Object.entries(out.cells[id].years).map(([y, s]) => `${y} ${s.n} ${s.avg >= 0 ? "+" : ""}${s.avg}R`).join("  "));
  }
  fs.writeFileSync(path.join(__dirname, "..", "data", "shadow", `${EXP}.json`), JSON.stringify(out, null, 1));
}

main();
