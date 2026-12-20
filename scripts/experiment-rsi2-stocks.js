// Experiment ad: Connors' RSI(2) on all of the TenTrade demo's stock CFDs (117 US, 11 EU), the user's Nov 30 ask for
// "at least 3 good trades a day" without leaving the slow rule that held up on the indices. The rule is
// experiment w's rsi2() unchanged (daily close above its SMA200 and RSI(2) < 10, in at the next open, out at the
// open after a close above SMA5, one trade at a time per stock); cost = the entry candle's spread plus the demo's
// swap of 10% a year on the price for every night held. shortcut: dividends are left out (a long CFD is credited
// them, so longs look slightly worse than they are).
//   py -3 scripts/symbol_info.py > data/shadow/stock-info.json && node scripts/experiment-rsi2-stocks.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars } = require("./experiment-tjr");
const I = require("./experiment-ideas");
const Y = require("./experiment-2y");
const ROOT = path.join(__dirname, "..");
const FROM = Date.UTC(2020, 6, 1) / 1000;

const TRIAL = {
  family: "experiment",
  hypothesis: "Connors' RSI(2) earns more than the demo's spread and swap on its stock CFDs, at about 3 or more trades a day across them.",
  rule: "experiment-ideas.js rsi2() unchanged on every 'US Stocks' and 'EU Stocks' symbol of the MT5 demo, daily candles, entries from 2020-07-01; cost = entry spread + swap per night from symbol_info.py (mode 5: swap_long % a year of the price / 360).",
  metric: "Mean % of price a trade after costs, pooled over all stocks, older and newer half by entry time, with t; trades per trading day and positions open at once.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. One cell, rule fixed before running: promising earns a forward demo test only.",
};

// Night cost in price from the symbol's swap: mode 5 (interest on the current price) is all the demo's stocks use.
const nightOf = s => s.swap_mode === 5 ? p => -s.swap_long / 100 / 360 * p : () => { throw new Error(`swap mode ${s.swap_mode} not handled`); };

// Trades a trading day and positions open at once, from entry (t) and exit (out) times.
function load(trades) {
  const days = new Set(), open = {};
  for (const x of trades) { days.add(Math.floor(x.t / 86400)); for (let d = Math.floor(x.t / 86400); d < Math.floor(x.out / 86400); d++) open[d] = (open[d] || 0) + 1; }
  const span = trades.length ? Math.max(...trades.map(x => x.t)) - Math.min(...trades.map(x => x.t)) : 0, weekdays = span / 86400 * 5 / 7;
  const o = Object.values(open);
  return { perDay: weekdays ? trades.length / weekdays : 0, daysWithTrade: days.size, avgOpen: o.length ? o.reduce((a, b) => a + b, 0) / (weekdays || 1) : 0, maxOpen: o.length ? Math.max(...o) : 0 };
}

function main() {
  const info = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "shadow", "stock-info.json"), "utf8"));
  if (!info.ok) throw new Error(info.reason);
  registry.register({ id: "exp-ad|rsi2 stocks|D1", ...TRIAL });
  const all = [], per = {};
  for (const [sym, s] of Object.entries(info.symbols)) {
    let raw; try { raw = bars(sym, "D1", 5000); } catch (e) { console.log(sym, e.message); continue; }
    const t = I.rsi2(raw, sym, nightOf(s)).filter(x => x.t >= FROM).map(x => ({ ...x, sym }));
    per[sym] = Y.stats(t); all.push(...t);
  }
  const v = Y.verdict(all), L = load(all), years = {};
  for (const x of all) (years[new Date(x.t * 1000).getUTCFullYear()] ||= []).push(x);
  registry.record("exp-ad|rsi2 stocks|D1", { trades: v.all.n, avg: v.all.avg, unit: "%", older: v.older, newer: v.newer, promising: v.promising, perDay: +L.perDay.toFixed(2) });
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-ad.json"), JSON.stringify({ ran: new Date().toISOString(), ...v, load: L, years: Object.fromEntries(Object.entries(years).map(([y, a]) => [y, Y.stats(a)])), per }, null, 1));
  console.log(`${Object.keys(per).length} stocks, ${v.all.n} trades from 2020-07-01, win ${v.all.win}%, avg ${v.all.avg}% a trade (costs ${v.all.cost}%), older ${v.older.avg}% newer ${v.newer.avg}% t ${v.newer.t} ${v.promising ? "PROMISING" : "not promising"}`);
  console.log(`about ${L.perDay.toFixed(1)} new trades a weekday; ${L.avgOpen.toFixed(1)} open on an average day, at most ${L.maxOpen}`);
  console.log("by year: " + Object.entries(years).map(([y, a]) => { const s = Y.stats(a); return `${y} ${s.n} ${s.avg >= 0 ? "+" : ""}${s.avg}%`; }).join("  "));
  const ranked = Object.entries(per).filter(([, s]) => s.n >= 20).sort((a, b) => a[1].avg - b[1].avg);
  console.log(`stocks with 20+ trades: ${ranked.length}, positive ${ranked.filter(([, s]) => s.avg > 0).length}; worst ${ranked.slice(0, 3).map(([k, s]) => `${k} ${s.avg}%`).join(", ")}; best ${ranked.slice(-3).map(([k, s]) => `${k} ${s.avg}%`).join(", ")}`);
}

if (require.main === module) main();
module.exports = { load, nightOf };
