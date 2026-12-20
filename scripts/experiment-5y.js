// Experiments aj and ak: the two rules that looked good on two years, on as much history as there is (the user,
// Dec 2: "test for past 5 years or more to make sure", and the breakout on other charts than gold).
//   aj  the hourly breakout (GoldTrend's rule, slow() in experiment-cost.js: an hour that closes beyond the last 100
//       hours, out when an hour closes 2 ATR back from the best close) on all 22 markets of the main TenTrade demo,
//       every hourly bar MetaTrader has (gold and FX from 2010, US indices from 2014, the rest from 2021-22).
//   ak  Connors' RSI(2) (experiment w's code) on the real indices' daily closes from Yahoo since 2000, with the
//       TenTrade CFD's spread and overnight swap of today as a share of the price.
// Costs: today's median spread in price units (larger, as a share of the price, when prices were lower) and the
// broker's swap per night now (points, or yearly interest for crypto), scaled to the price of the day.
//   node scripts/experiment-5y.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, MARKETS } = require("./experiment-tjr");
const { verdict } = require("./experiment-2y");
const C = require("./experiment-cost");
const I = require("./experiment-ideas");
const ROOT = path.join(__dirname, "..");
const year = t => new Date(t * 1000).getUTCFullYear();

// Swap per night from MetaTrader's symbol settings (read Dec 2, 2026): [mode, long, short, point, price now].
// mode 1: points; 5: % a year of the price; 0: none charged (seen: Ethereum closed overnight with swap 0).
const SWAP = {
  "USTEC.c": [1, -70, 100, 0.01, 27330], "US500.c": [1, -20, 2, 0.01, 7395], "DJ30.c": [1, -100, 20, 0.01, 51159], "DE40.c": [1, -600, 1, 0.01, 25812],
  "ES35.c": [1, -550, 0, 0.01, 19672], "JP225.c": [1, -1600, -1600, 0.01, 61093], "HK50.c": [1, -700, 0, 0.01, 22653], XAUUSD: [1, -63, 25, 0.01, 3661],
  XAGUSD: [1, -13, 2, 0.001, 44.53], "UKOIL.c": [1, 135, -285, 0.001, 97.98], "USOIL.c": [1, 17, -59, 0.001, 88.14], BTCUSD: [5, -20, -20, 0, 59190],
  Ethereum: [0, 0, 0, 0, 1658], LTCUSD: [5, -20, -20, 0, 41.81], Chainlink: [0, 0, 0, 0, 8.91], EURUSD: [1, -8, 3, 1e-5, 1.0837], GBPUSD: [1, -4, -2, 1e-5, 1.3012],
  USDJPY: [1, 6, -19, 0.001, 160.83], USDZAR: [1, -270, 53, 1e-5, 17.364], USDNOK: [1, -27, -1, 1e-5, 9.816], USDSEK: [1, 20, -100, 1e-5, 10.327], EURNOK: [1, -90, 30, 1e-5, 10.638],
};
// slow()'s swap: price units a night at `per`, scaled by price / per.
function swapOf(sym) {
  const [mode, long, short, point, now] = SWAP[sym];
  const unit = mode === 1 ? point : mode === 5 ? now / 100 / 360 : 0;
  return { long: long * unit, short: short * unit, per: now };
}
const median = xs => { const s = xs.filter(x => x > 0).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

function breakout(raw, sym, tp = 0) {
  const spread = median(raw.slice(-6000).map(b => b[6] || 0)); // about the last year
  return C.slow(raw, { kind: "breakout", len: 100, k: 2, way: 1, tp }, swapOf(sym), spread).map(x => ({ t: x.t, r: x.r, cost: x.usd ? spread * x.r / x.usd : 0, tp: x.tp }));
}

// Yahoo's daily bars for an index, [t, o, h, l, c, v, spread], from 2000.
const YAHOO = { "US500.c": "^GSPC", "USTEC.c": "^NDX", "DJ30.c": "^DJI", "DE40.c": "^GDAXI", "JP225.c": "^N225", "HK50.c": "^HSI", "ES35.c": "^IBEX" };
async function yahoo(ticker, spreadPct) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=946684800&period2=${Math.floor(Date.now() / 1000)}&interval=1d`;
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Yahoo answered HTTP ${r.status} for ${ticker}`);
  const j = (await r.json()).chart.result[0], q = j.indicators.quote[0], out = [];
  j.timestamp.forEach((t, i) => { if ([q.open[i], q.high[i], q.low[i], q.close[i]].every(x => x > 0)) out.push([t, q.open[i], q.high[i], q.low[i], q.close[i], q.volume[i] || 0, q.open[i] * spreadPct]); });
  return out;
}

const TRIAL = {
  aj: { family: "experiment", hypothesis: "The hourly 100-bar breakout (GoldTrend robot) earns more than spread and swap on markets of the main TenTrade demo, on every hourly bar MetaTrader has.",
    rule: "slow() of experiment-cost.js unchanged: a closed hour beyond the high/low of the 100 hours before it, in at the next open, out at the next open after an hour closes 2 x ATR(100) back from the best close. One trade at a time. Today's median spread in price units, swap from the broker's settings scaled to the day's price, nights counted by calendar day.",
    metric: "Mean R a trade (R = 2 ATR at entry) after costs, per market and pooled, older and newer half by entry time, with t; mean by year.",
    threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. 22 markets plus the pool: one may pass by luck, so promising earns a forward demo test only." },
  ak: { family: "experiment", hypothesis: "Connors' RSI(2), which passed on the TenTrade demo's own history (experiment w), also earns after the CFD costs on the real indices since 2000, through 2000-02, 2008 and 2020.",
    rule: "experiment-ideas.js rsi2() unchanged: above SMA200 and RSI(2) < 10 buy at the next open, out at the next open after a close above SMA5. Yahoo daily bars of ^GSPC ^NDX ^DJI ^GDAXI ^N225 ^HSI ^IBEX from 2000-01-01; the TenTrade CFD's median spread over its last year and today's long swap, both as a share of the price.",
    metric: "Mean % a trade after costs, per index and pooled, older and newer half, with t; mean by year.",
    threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more (pooled); per index the same with fewer trades reported, not judged." },
};
const byYear = trades => { const g = {}; for (const x of trades) (g[year(x.t)] ||= []).push(x.r); return Object.fromEntries(Object.entries(g).map(([y, a]) => [y, { n: a.length, avg: +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(3) }])); };

async function main() {
  const ids = [...MARKETS.map(s => `exp-aj|breakout H1|${s}`), "exp-aj|breakout H1|pooled", ...Object.keys(YAHOO).map(s => `exp-ak|rsi2 D1 since 2000|${s}`), "exp-ak|rsi2 D1 since 2000|pooled"];
  for (const id of ids) registry.register({ id, ...TRIAL[id.slice(4, 6)] });
  const out = { ran: new Date().toISOString(), breakout: {}, rsi2: {} };
  const save = (part, key, trades, extra) => { const v = verdict(trades); out[part][key] = { ...extra, ...v, years: byYear(trades) }; registry.record(`exp-${part === "breakout" ? "aj|breakout H1" : "ak|rsi2 D1 since 2000"}|${key}`, { trades: v.all.n, avg: v.all.avg, older: v.older, newer: v.newer, promising: v.promising, ...extra }); return v; };
  const line = (k, v, from) => console.log(`${k.padEnd(10)} from ${from} ${String(v.all.n).padStart(5)} trades  win ${String(v.all.win).padStart(2)}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg} (cost ${v.all.cost})  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}  ${v.promising ? "PROMISING" : ""}`);

  console.log("Hourly breakout, R a trade after costs:");
  const pool = [];
  for (const sym of MARKETS) {
    let raw; try { raw = bars(sym, "H1", 99000); } catch (e) { console.log(sym, e.message); continue; }
    if (raw.length < 1200) { console.log(sym, "too few bars"); continue; }
    const t = breakout(raw, sym), from = new Date(raw[0][0] * 1000).toISOString().slice(0, 10);
    line(sym, save("breakout", sym, t, { from, span: +((raw.at(-1)[0] - raw[0][0]) / 31557600).toFixed(1) }), from); pool.push(...t);
  }
  line("pooled", save("breakout", "pooled", pool, {}), "-");

  console.log("\nRSI(2) on the indices since 2000, % a trade after costs:");
  const all = [];
  for (const [sym, ticker] of Object.entries(YAHOO)) {
    const d1 = bars(sym, "D1", 5000).slice(-260), spreadPct = median(d1.map(b => (b[6] || 0) / b[1])), [, long, , point, now] = SWAP[sym];
    let raw; try { raw = await yahoo(ticker, spreadPct); } catch (e) { console.log(sym, e.message); continue; }
    const t = I.rsi2(raw, sym, px => -long * point / now * px), from = new Date(raw[0][0] * 1000).toISOString().slice(0, 10); // swap_long is negative: a cost
    line(sym, save("rsi2", sym, t, { ticker, from, spreadPct: +(spreadPct * 100).toFixed(4) }), from); all.push(...t);
  }
  line("pooled", save("rsi2", "pooled", all, {}), "-");
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-5y.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { breakout, swapOf, yahoo, median, SWAP, YAHOO };
