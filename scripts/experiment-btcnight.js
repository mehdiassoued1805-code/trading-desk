// Experiment as: Bitcoin's after-hours seasonality (Padysak and Vojtko 2022, "Seasonality, Trend-following, and Mean
// reversion in Bitcoin"; Quantpedia: long BTC 22:00-24:00 UTC, later 21:00-23:00 UTC, about 33-40% a year on 2015-2022
// hourly data). The user, Dec 3, 2026: "look for another one". The broker's hourly bars start in January 2022, after the
// paper's sample, so this is an out-of-sample check. Ethereum is added as a second market (not in the paper; its CFD
// has no swap). Costs: the entry bar's spread, and the broker's swap when the hold crosses the rollover (17:00 New York,
// where MetaTrader servers on New York close roll). Nothing here trades.
//   node scripts/experiment-btcnight.js     (reads the hourly bars cached by the earlier experiments)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-tjr");
const { swapOf } = require("./experiment-5y");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;
const ROOT = path.join(__dirname, ".."), CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");
const VARIANTS = ["BTCUSD", "Ethereum"].flatMap(sym => [21, 22].map(h => ({ id: `${sym} ${h}:00-${h + 2}:00 UTC`, sym, h })));
const TRIAL = {
  family: "experiment",
  hypothesis: "Holding Bitcoin for the two hours after the US stock close (21:00-23:00 or 22:00-24:00 UTC), which earned 33-40% a year in 2015-2022 per Padysak and Vojtko, still earns more than the TenTrade CFD's spread and swap since 2022.",
  rule: "scripts/experiment-btcnight.js: every day, buy at the open of the hourly bar starting at 21:00 (or 22:00) UTC and sell at the close of the next hourly bar, when both bars exist and follow each other. Cost: the entry bar's spread once, plus one night's swap (BTCUSD -20% a year of the price / 360, Ethereum 0) when 17:00 New York falls inside the hold. BTCUSD (the paper) and Ethereum (added). Hourly bars of the demo broker since 2022-01.",
  metric: "Mean % a trade after spread and swap, older and newer half by entry time, with t; % a year at full size.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. 4 versions. Promising earns a forward demo test only.",
};

// Every trade on one market's hourly bars [t, o, h, l, c, v, spread].
function trades(bars, h, sw) {
  const out = [];
  for (let i = 0; i + 1 < bars.length; i++) {
    const a = bars[i], b = bars[i + 1];
    if (new Date(a[0] * 1000).getUTCHours() !== h || b[0] !== a[0] + 3600) continue;
    const ny0 = TD.nyTime(a[0]), ny1 = TD.nyTime(b[0] + 3600), roll = ny0.day === ny1.day ? ny0.min <= 1020 && 1020 < ny1.min : ny0.min <= 1020 || 1020 < ny1.min;
    const swap = roll ? -sw.long / sw.per * 100 : 0, spread = (a[6] || 0) / a[1] * 100;
    out.push({ t: a[0], r: (b[4] / a[1] - 1) * 100 - spread - swap, gross: (b[4] / a[1] - 1) * 100, cost: spread + swap, roll });
  }
  return out;
}

function main() {
  for (const v of VARIANTS) registry.register({ id: `exp-as|${v.id}`, ...TRIAL });
  const out = { ran: new Date().toISOString(), variants: {} };
  for (const v of VARIANTS) {
    const bars = JSON.parse(fs.readFileSync(path.join(CACHE, `${v.sym}_H1.json`), "utf8")).bars, sw = swapOf(v.sym);
    const tr = trades(bars, v.h, sw), vd = verdict(tr), gross = tr.reduce((s, x) => s + x.gross, 0) / tr.length, years = {};
    for (const t of tr) (years[new Date(t.t * 1000).getUTCFullYear()] ||= []).push(t);
    const perYear = Object.fromEntries(Object.entries(years).map(([y, a]) => [y, +a.reduce((s, x) => s + x.r, 0).toFixed(1)]));
    out.variants[v.id] = { ...v, ...vd, grossAvg: +gross.toFixed(4), rolled: tr.filter(x => x.roll).length, perYear, from: new Date(bars[0][0] * 1000).toISOString().slice(0, 10) };
    registry.record(`exp-as|${v.id}`, { trades: vd.all.n, avgPct: vd.all.avg, grossAvgPct: +gross.toFixed(4), win: vd.all.win, older: vd.older, newer: vd.newer, promising: vd.promising, perYear });
    console.log(`${v.id.padEnd(26)} ${vd.all.n} trades since ${out.variants[v.id].from}, ${vd.all.win}% won, ${gross.toFixed(3)}% before costs, ${vd.all.avg}% after ${vd.all.cost}% (t ${vd.all.t}) | older ${vd.older.avg} newer ${vd.newer.avg} (t ${vd.newer.t}) | % a year: ${JSON.stringify(perYear)}${vd.promising ? "  PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-as.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { trades, VARIANTS };
