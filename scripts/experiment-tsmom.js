// Experiment at: monthly time-series momentum (Moskowitz, Ooi and Pedersen 2012, "Time series momentum", JFE; Hurst,
// Ooi and Pedersen 2017, "A Century of Evidence on Trend-Following Investing"). The user, Dec 3, 2026: "yes look for a
// slower one" after intraday ideas lost to the CFD spread. At each month's last close, every market is held long if
// its past return is positive and short if negative, for one month, sized to 10% a year of volatility (63-day daily
// volatility, leverage capped at 5). Two versions: the 12-month signal (MOP 2012), and the average of the 1, 3 and
// 12-month signals (HOP 2017). Real index, futures and FX history from Yahoo since 2000 for the TenTrade demo's markets,
// with the CFD's spread (median of its recent hourly bars) paid when a position changes side and the broker's swap
// (today's settings) for every night held. Nothing here trades.
//   node scripts/experiment-tsmom.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-tjr");
const { swapOf, yahoo, median } = require("./experiment-5y");
const ROOT = path.join(__dirname, ".."), CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");
const MARKETS = { "US500.c": "^GSPC", "USTEC.c": "^NDX", "DJ30.c": "^DJI", "DE40.c": "^GDAXI", "JP225.c": "^N225", "HK50.c": "^HSI", "ES35.c": "^IBEX",
  XAUUSD: "GC=F", XAGUSD: "SI=F", "UKOIL.c": "BZ=F", "USOIL.c": "CL=F", EURUSD: "EURUSD=X", GBPUSD: "GBPUSD=X", USDJPY: "JPY=X", USDZAR: "ZAR=X",
  USDNOK: "NOK=X", USDSEK: "SEK=X", EURNOK: "EURNOK=X", BTCUSD: "BTC-USD" };
const VARIANTS = [{ id: "12-month signal", looks: [12] }, { id: "1+3+12-month signal", looks: [1, 3, 12] }];
const TARGET = 0.10, CAP = 5;
const TRIAL = {
  family: "experiment",
  hypothesis: "Monthly time-series momentum (Moskowitz, Ooi and Pedersen 2012; Hurst, Ooi and Pedersen 2017) earns more than the TenTrade CFDs' spread and swap on their 19 markets' real history since 2000.",
  rule: "scripts/experiment-tsmom.js: Yahoo daily closes since 2000 of the real index, front future or FX rate behind each of 19 TenTrade CFDs. At each month's last close: signal = sign of the past 12-month return (or the average sign of the 1, 3 and 12-month returns, a position of that size), held to the next month's last close; size = 10% a year / annualized volatility of the last 63 daily returns, capped at 5x. Costs: the CFD's median spread as % of price (its recent hourly bars) times the change in position; the broker's swap of Dec 2, 2026 per night held, as % of the price, times the size, long or short.",
  metric: "Mean % a market-month (at 10% a year of volatility) after costs, pooled over markets, older and newer half by month, with t; the equal-risk portfolio's yearly return and Sharpe.",
  threshold: "Promising only if both halves have 100+ market-months and a mean above 0 and the newer half's t is 2 or more. 2 versions. Promising earns a forward demo test only.",
};

// The CFD's typical spread as a share of its price, from the newest cached bars the earlier tests fetched.
function spreadPct(sym) {
  for (const tf of ["H1", "M15", "M5"]) {
    try { const b = JSON.parse(fs.readFileSync(path.join(CACHE, `${sym}_${tf}.json`), "utf8")).bars.slice(-6000); return median(b.map(x => (x[6] || 0) / x[4])); } catch { /* try the next */ }
  }
  throw new Error(`no cached bars for ${sym}'s spread`);
}

// Month-end rows from daily bars [t, o, h, l, c]: { t, c, vol } with vol the annualized 63-day volatility.
function months(daily) {
  const out = [], ret = daily.map((b, i) => i ? Math.log(b[4] / daily[i - 1][4]) : 0);
  daily.forEach((b, i) => {
    const m = new Date(b[0] * 1000).toISOString().slice(0, 7), next = daily[i + 1] && new Date(daily[i + 1][0] * 1000).toISOString().slice(0, 7);
    if (m === next || i < 63) return;
    const r = ret.slice(i - 62, i + 1), mu = r.reduce((s, x) => s + x, 0) / r.length;
    out.push({ t: b[0], m, c: b[4], vol: Math.sqrt(r.reduce((s, x) => s + (x - mu) ** 2, 0) / (r.length - 1) * 252) });
  });
  return out;
}

// Every market-month on one market: r in % of the account at 10% a year of volatility, after costs.
function trades(rows, looks, cost) {
  const out = [];
  let prev = 0;
  for (let i = Math.max(...looks); i + 1 < rows.length; i++) {
    const a = rows[i], b = rows[i + 1], sig = looks.reduce((s, k) => s + Math.sign(a.c / rows[i - k].c - 1), 0) / looks.length;
    const size = sig * Math.min(CAP, TARGET / (a.vol || Infinity)), nights = Math.round((b.t - a.t) / 86400);
    const swap = (size > 0 ? cost.swapLong : cost.swapShort) * Math.abs(size) * nights, spread = cost.spread * Math.abs(size - prev) * 100;
    if (size) out.push({ t: a.t, m: a.m, side: Math.sign(size), r: size * (b.c / a.c - 1) * 100 + swap - spread, cost: spread - swap });
    prev = size;
  }
  return out;
}

// The equal-risk portfolio: each month the mean of the markets held; yearly % and Sharpe.
function portfolio(all) {
  const by = {};
  for (const t of all) (by[t.m] ||= []).push(t.r);
  const ms = Object.keys(by).sort(), r = ms.map(m => by[m].reduce((s, x) => s + x, 0) / by[m].length), mu = r.reduce((s, x) => s + x, 0) / r.length;
  const sd = Math.sqrt(r.reduce((s, x) => s + (x - mu) ** 2, 0) / (r.length - 1)), years = {};
  ms.forEach((m, i) => { years[m.slice(0, 4)] = +((years[m.slice(0, 4)] || 0) + r[i]).toFixed(1); });
  return { months: r.length, yearly: +(mu * 12).toFixed(2), sharpe: +(mu / sd * Math.sqrt(12)).toFixed(2), years };
}

async function main() {
  for (const v of VARIANTS) registry.register({ id: `exp-at|${v.id}`, ...TRIAL });
  const data = {};
  for (const [sym, tk] of Object.entries(MARKETS)) {
    try {
      const sw = swapOf(sym);
      data[sym] = { rows: months(await yahoo(tk, 0)), cost: { spread: spreadPct(sym), swapLong: sw.long / sw.per * 100, swapShort: sw.short / sw.per * 100 } };
    } catch (e) { console.log(`${sym}: ${e.message}`); }
  }
  console.log(Object.entries(data).map(([s, d]) => `${s} ${d.rows[0]?.m} spread ${(d.cost.spread * 100).toFixed(3)}%`).join(" | "));
  const out = { ran: new Date().toISOString(), variants: {} };
  for (const v of VARIANTS) {
    const per = {}, all = [];
    for (const [s, d] of Object.entries(data)) { const tr = trades(d.rows, v.looks, d.cost).map(x => ({ ...x, sym: s })); per[s] = verdict(tr).all; all.push(...tr); }
    const vd = verdict(all), pf = portfolio(all);
    out.variants[v.id] = { ...v, ...vd, portfolio: pf, markets: per };
    registry.record(`exp-at|${v.id}`, { trades: vd.all.n, avgPct: vd.all.avg, older: vd.older, newer: vd.newer, promising: vd.promising, portfolio: { yearly: pf.yearly, sharpe: pf.sharpe } });
    console.log(`\n${v.id}: ${vd.all.n} market-months, ${vd.all.win}% won, ${vd.all.avg}% each after ${vd.all.cost}% costs (t ${vd.all.t}) | older ${vd.older.avg} (t ${vd.older.t}) newer ${vd.newer.avg} (t ${vd.newer.t})${vd.promising ? "  PROMISING" : ""}`);
    console.log(`  portfolio: ${pf.yearly}% a year, Sharpe ${pf.sharpe} over ${pf.months} months | by year: ${Object.entries(pf.years).map(([y, x]) => `${y} ${x}`).join("  ")}`);
    console.log("  markets: " + Object.entries(per).map(([s, m]) => `${s} ${m.avg} (t ${m.t})`).join(", "));
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-at.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { months, trades, portfolio };
