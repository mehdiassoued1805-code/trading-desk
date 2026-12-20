// Experiment j: trend following (time-series momentum) on the TenTrade demo's 18 markets, built after the
// replay showed every 5-minute method losing (ABCD -0.12R, VWAP -0.14R, Turtle Soup -0.11R a trade, in
// both halves) and no filter fixing them. Rules and the pass test are registered before anything runs.
//   node scripts/experiment-trend.js        fetches the broker's bars through scripts/mt5_bridge.py
// Writes data/shadow/exp-j.json and records the result in the trial registry. Nothing here trades.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const registry = require("./registry");

const ROOT = path.join(__dirname, "..");
const MARKETS = ["USTEC.c", "JP225.c", "ES35.c", "DJ30.c", "DE40.c", "HK50.c", "XAUUSD", "UKOIL.c", "USOIL.c",
  "Chainlink", "LTCUSD", "BTCUSD", "Ethereum", "USDZAR", "USDNOK", "USDSEK", "EURNOK", "USDJPY"];
const RULES = { look: 100, fast: 50, slow: 200, atrN: 14, mult: 3 };
const FRAMES = { trend_h1: { tf: "H1", count: 30000 }, trend_d1: { tf: "D1", count: 5000 } };
const TRIAL = {
  family: "experiment",
  hypothesis: "Trend following (time-series momentum: Moskowitz, Ooi and Pedersen 2012; the Turtle breakout) earns more than it pays in spread on the TenTrade demo's 18 markets, where every 5-minute method lost.",
  rule: "Long when the close is above the highest close of the 100 bars before it and EMA 50 is above EMA 200; short on the mirror. Enter at the next bar's open. Stop 3 x ATR(14) from the entry, then trailing 3 x ATR behind the best close, never loosened; out when a bar touches it (at the stop, or at the open after a gap). No target. One position a market at a time. Cost: the entry bar's spread, in R. Variants: 1-hour bars and daily bars, rules fixed, nothing tuned.",
  metric: "Mean R a trade after spread, pooled over the 18 markets, in the older and the newer half of the trades (by entry time), with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0, and the newer half's t is 2 or more. Promising earns a forward demo test, not a live one; the desk's PASS gate (300+ trades, t 3+, Deflated Sharpe 0.95+) still applies.",
};

const ema = (xs, n) => { const k = 2 / (n + 1), out = []; xs.forEach((x, i) => out.push(i ? out[i - 1] + k * (x - out[i - 1]) : x)); return out; };
// Wilder ATR on [t, o, h, l, c, v, spread] bars.
function atr(bars, n) {
  const out = [];
  bars.forEach((b, i) => { const tr = i ? Math.max(b[2], bars[i - 1][4]) - Math.min(b[3], bars[i - 1][4]) : b[2] - b[3]; out.push(i < n ? (i ? (out[i - 1] * i + tr) / (i + 1) : tr) : (out[i - 1] * (n - 1) + tr) / n); });
  return out;
}
// The rule, shared with the live forward test (scripts/lib/trendlive.js): closes, the two averages and ATR,
// and the side a close at bar i signals (1 long, -1 short, 0 none).
const lines = (bars, { fast, slow, atrN } = RULES) => { const c = bars.map(b => b[4]); return { c, E1: ema(c, fast), E2: ema(c, slow), A: atr(bars, atrN) }; };
function signal({ c, E1, E2 }, i, look = RULES.look) {
  if (i < look) return 0;
  const prior = c.slice(i - look, i);
  return c[i] > Math.max(...prior) && E1[i] > E2[i] ? 1 : c[i] < Math.min(...prior) && E1[i] < E2[i] ? -1 : 0;
}
// Every closed trade on one market. A signal at bar i's close enters at bar i+1's open; the stop known after
// bar i is tested against bar i+1, so nothing looks ahead. A position still open at the end is left out.
function trendTrades(bars, rules = RULES) {
  const { look, slow, mult } = rules, L = lines(bars, rules), A = L.A, c = L.c, out = [];
  let pos = null;
  for (let i = Math.max(look, slow); i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      const s = pos.side;
      if (s > 0 ? b[3] <= pos.stop : b[2] >= pos.stop) {
        const exit = s > 0 ? Math.min(b[1], pos.stop) : Math.max(b[1], pos.stop);
        out.push({ t: pos.t, side: s, r: (exit - pos.entry) * s / pos.risk - pos.costR, costR: pos.costR, bars: i - pos.i });
        pos = null;
      } else if (rules.tp && (s > 0 ? b[2] >= pos.entry + rules.tp * pos.risk : b[3] <= pos.entry - rules.tp * pos.risk)) {
        // optional take-profit at rules.tp x the risk (a bar touching the stop too counts as the stop, above)
        const T = pos.entry + s * rules.tp * pos.risk, exit = s > 0 ? Math.max(b[1], T) : Math.min(b[1], T);
        out.push({ t: pos.t, side: s, r: (exit - pos.entry) * s / pos.risk - pos.costR, costR: pos.costR, bars: i - pos.i, tp: true });
        pos = null;
      } else {
        pos.best = s > 0 ? Math.max(pos.best, b[4]) : Math.min(pos.best, b[4]);
        pos.stop = s > 0 ? Math.max(pos.stop, pos.best - mult * A[i]) : Math.min(pos.stop, pos.best + mult * A[i]);
      }
      continue;
    }
    if (i >= bars.length - 1) break;
    const side = signal(L, i, look);
    if (!side) continue;
    const n = bars[i + 1], risk = mult * A[i];
    if (!(risk > 0)) continue;
    pos = { i: i + 1, t: n[0], side, entry: n[1], stop: n[1] - side * risk, risk, best: n[1], costR: (n[6] || 0) / risk };
  }
  return out;
}
const stats = a => { const n = a.length, avg = n ? a.reduce((s, x) => s + x.r, 0) / n : 0, sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x.r - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avg: +avg.toFixed(3), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, win: n ? Math.round(a.filter(x => x.r > 0).length / n * 100) : 0, cost: n ? +(a.reduce((s, x) => s + x.costR, 0) / n).toFixed(3) : 0 }; };
// Pooled, split into older and newer halves by entry time; promising per the registered threshold.
function verdict(trades) {
  const all = [...trades].sort((a, b) => a.t - b.t), h = Math.floor(all.length / 2), older = stats(all.slice(0, h)), newer = stats(all.slice(h));
  return { all: stats(all), older, newer, promising: older.n >= 100 && newer.n >= 100 && older.avg > 0 && newer.avg > 0 && newer.t >= 2 };
}

function main() {
  const out = { ran: new Date().toISOString(), rules: RULES, variants: {} };
  for (const [key, f] of Object.entries(FRAMES)) registry.register({ id: `exp-j|${key}`, ...TRIAL });
  for (const [key, f] of Object.entries(FRAMES)) {
    const q = JSON.parse(execFileSync("py", ["-3", path.join(__dirname, "mt5_bridge.py"), "bars", JSON.stringify({ syms: MARKETS, count: f.count, tf: f.tf })], { maxBuffer: 512 * 2 ** 20 }));
    if (!q.ok) throw new Error(q.reason);
    const per = {}, all = [];
    for (const sym of MARKETS) {
      const bars = q.markets[sym]?.bars; if (!bars) continue;
      const tr = trendTrades(bars).map(x => ({ ...x, sym }));
      per[sym] = { bars: bars.length, from: new Date(bars[0][0] * 1000).toISOString().slice(0, 10), ...stats(tr) };
      all.push(...tr);
    }
    const v = verdict(all);
    out.variants[key] = { tf: f.tf, ...v, markets: per };
    registry.record(`exp-j|${key}`, { trades: v.all.n, avgR: v.all.avg, older: v.older, newer: v.newer, promising: v.promising });
  }
  fs.mkdirSync(path.join(ROOT, "data", "shadow"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-j.json"), JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  const out = main();
  for (const [k, v] of Object.entries(out.variants)) {
    console.log(`\n${k} (${v.tf}): ${v.all.n} trades, ${v.all.win}% won, avg ${v.all.avg}R after ${v.all.cost}R spread, t ${v.all.t} -> ${v.promising ? "PROMISING" : "not promising"}`);
    console.log(`  older half ${JSON.stringify(v.older)}\n  newer half ${JSON.stringify(v.newer)}`);
    for (const [s, m] of Object.entries(v.markets)) console.log(`  ${s.padEnd(10)} since ${m.from}  ${String(m.n).padStart(4)} trades  ${String(m.win).padStart(3)}% won  avg ${m.avg >= 0 ? "+" : ""}${m.avg}R  t ${m.t}`);
  }
}
module.exports = { trendTrades, verdict, stats, lines, signal, RULES };
