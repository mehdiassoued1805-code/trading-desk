// Experiment ar: "Beat the Market: An Effective Intraday Momentum Strategy for S&P500 ETF (SPY)" (Zarattini, Aziz and
// Barbon, Swiss Finance Institute 24-97, 2024; SPY 2007-2024, Sharpe 1.33 net of costs). The user, Dec 3, 2026, after
// the Judas swing failed: "delete the strategy and look for another one". Rules from the paper's section 3:
//  - sigma(HH:MM) = mean over the previous 14 days of |Close(HH:MM) / Open(09:30) - 1|
//  - UpperBound = max(Open, yesterday's 16:00 Close) * (1 + sigma), LowerBound = min(Open, Close) * (1 - sigma)
//  - only at HH:00 and HH:30 from 10:00: long above the upper bound, short below the lower; a cross to the other side
//    flips; stop (paper's final version) when the price crosses max(UpperBound, VWAP) for a long, min(LowerBound,
//    VWAP) for a short, VWAP from 09:30 only; everything out at 16:00. Fills at the half-hour price.
// Here on the TenTrade demo's US500.c (the S&P 500) and USTEC.c (Nasdaq) 5-minute bars since 2014, the bar's own spread
// paid once a trade. Sizing is left out: a trade's result is its % move, which is what sizing scales. Nothing trades.
//   node scripts/experiment-noise.js     (reads the 5-minute bars cached by the earlier experiments)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-tjr");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;
const ROOT = path.join(__dirname, ".."), CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");
const T = 0, O = 1, H = 2, L = 3, C = 4, V = 5, SP = 6;
const MARKETS = ["US500.c", "USTEC.c"];
const CHECKS = Array.from({ length: 13 }, (_, k) => 600 + 30 * k); // 10:00 .. 16:00 New York
const VARIANTS = [{ id: "band stop", vwap: false }, { id: "band + VWAP stop", vwap: true }];
const TRIAL = {
  family: "experiment",
  hypothesis: "Zarattini, Aziz and Barbon's noise-area intraday momentum (SPY 2007-2024, Sharpe 1.33) earns more than the TenTrade demo's spread on the S&P 500 and Nasdaq CFDs.",
  rule: "scripts/experiment-noise.js: 5-minute bars of US500.c and USTEC.c since 2014, New York time. sigma(HH:MM) = mean of |Close(HH:MM)/Open(09:30) - 1| over the previous 14 full days; upper = max(Open, previous 16:00 close) x (1 + sigma), lower = min(...) x (1 - sigma). At HH:00 and HH:30 from 10:00 to 15:30: long above the upper, short below the lower, flip on a cross to the other side; stop when the price is back under the upper (band stop) or under max(upper, VWAP from 09:30) (band + VWAP stop), mirrored for shorts, checked only at the half hours; all out at 16:00. Fills at the half-hour close; the spread of the bar ending there paid once a trade.",
  metric: "Mean % a trade after spread, pooled over both markets, older and newer half by entry time, with t; daily Sharpe of the 100%-size version shown against the paper's.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. 2 versions (the paper's two stops). Promising earns a forward demo test only.",
};

// Each full New York day: the 09:30 open, the close and VWAP at every check, the 16:00 close and the spread there.
function days(bars) {
  const out = [];
  let d = null;
  const done = () => { if (d && d.open != null && CHECKS.every(m => d.at[m])) out.push(d); };
  for (const b of bars) {
    const n = TD.nyTime(b[T]);
    if (!d || d.day !== n.day) { done(); d = { day: n.day, t: b[T], open: null, at: {}, pv: 0, v: 0 }; }
    if (n.min < 570 || n.min >= 960) continue;
    if (n.min === 570) d.open = b[O];
    if (d.open == null) continue;
    const vol = b[V] || 1;
    d.pv += (b[H] + b[L] + b[C]) / 3 * vol; d.v += vol;
    const end = n.min + 5; // the bar ending at a check gives that check's price
    if (CHECKS.includes(end)) d.at[end] = { c: b[C], vwap: d.pv / d.v, sp: b[SP] || 0, t: b[T] + 300 };
  }
  done();
  return out;
}

// Every trade on one market; with the paper's rules above.
function trades(list, o) {
  const out = [];
  for (let x = 15; x < list.length; x++) {
    const d = list[x], prev = list[x - 1].at[960].c, past = list.slice(x - 14, x);
    let pos = null;
    const close = (k, why) => { const p = d.at[k]; out.push({ t: pos.t, day: d.day, side: pos.side, r: pos.side * (p.c / pos.entry - 1) * 100 - pos.cost, cost: pos.cost, why }); pos = null; };
    for (const k of CHECKS) {
      const p = d.at[k], sigma = past.reduce((s, q) => s + Math.abs(q.at[k].c / q.open - 1), 0) / 14;
      const up = Math.max(d.open, prev) * (1 + sigma), lo = Math.min(d.open, prev) * (1 - sigma);
      if (k === 960) { if (pos) close(k, "16:00"); break; }
      if (pos) {
        const stop = pos.side > 0 ? (o.vwap ? Math.max(up, p.vwap) : up) : (o.vwap ? Math.min(lo, p.vwap) : lo);
        if (pos.side > 0 ? p.c < stop : p.c > stop) close(k, "stop");
      }
      const side = p.c > up ? 1 : p.c < lo ? -1 : 0;
      if (side && !pos) pos = { side, t: p.t, entry: p.c, cost: p.sp / p.c * 100 };
    }
  }
  return out;
}

// Daily Sharpe of the 100%-size version: every full day counts, a day without a trade earns 0.
function sharpe(tr, nDays) {
  const by = {};
  for (const t of tr) by[t.day] = (by[t.day] || 0) + t.r / 100;
  const r = [...Object.values(by), ...Array(Math.max(0, nDays - Object.keys(by).length)).fill(0)];
  const m = r.reduce((s, x) => s + x, 0) / r.length, sd = Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1));
  return { sharpe: +(m / sd * Math.sqrt(252)).toFixed(2), yearly: +(m * 252 * 100).toFixed(1) };
}

function main() {
  for (const v of VARIANTS) registry.register({ id: `exp-ar|${v.id}`, ...TRIAL });
  const data = Object.fromEntries(MARKETS.map(s => [s, days(JSON.parse(fs.readFileSync(path.join(CACHE, `${s}_M5.json`), "utf8")).bars)]));
  const out = { ran: new Date().toISOString(), markets: Object.fromEntries(MARKETS.map(s => [s, { days: data[s].length, from: new Date(data[s][0].t * 1000).toISOString().slice(0, 10) }])), variants: {} };
  console.log(JSON.stringify(out.markets));
  for (const v of VARIANTS) {
    const per = {}, all = [], years = {};
    for (const s of MARKETS) {
      const tr = trades(data[s], v).map(x => ({ ...x, sym: s }));
      per[s] = { ...verdict(tr).all, ...sharpe(tr, data[s].length - 15) };
      all.push(...tr);
    }
    for (const t of all) (years[new Date(t.t * 1000).getUTCFullYear()] ||= []).push(t);
    const vd = verdict(all);
    out.variants[v.id] = { ...v, ...vd, markets: per, years: Object.fromEntries(Object.entries(years).map(([y, a]) => [y, verdict(a).all])) };
    registry.record(`exp-ar|${v.id}`, { trades: vd.all.n, avgPct: vd.all.avg, win: vd.all.win, older: vd.older, newer: vd.newer, promising: vd.promising, markets: per });
    console.log(`\n${v.id}: ${vd.all.n} trades, ${vd.all.win}% won, ${vd.all.avg}% a trade after ${vd.all.cost}% spread, t ${vd.all.t} | older ${vd.older.avg} (t ${vd.older.t}) newer ${vd.newer.avg} (t ${vd.newer.t})${vd.promising ? "  PROMISING" : ""}`);
    for (const [s, m] of Object.entries(per)) console.log(`  ${s.padEnd(8)} ${m.n} trades ${m.avg}% t ${m.t}  100% size: ${m.yearly}% a year, Sharpe ${m.sharpe}`);
    console.log("  by year: " + Object.entries(out.variants[v.id].years).map(([y, a]) => `${y} ${a.avg}`).join("  "));
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-ar.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { days, trades, CHECKS };
