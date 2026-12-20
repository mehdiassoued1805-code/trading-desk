// Experiment u: TJR's model (src/tjr.js) on 22 TenTrade demo markets, every timeframe mix, so each rule's
// timeframe is chosen by evidence (the user, Nov 30: "see the timelines that needed for every rule").
// 24 versions, registered before anything runs: entry candles 1m/5m/15m x liquidity from 1H/4H x
// London/New York window or any time x confirmation candle or a limit at the gap's middle.
//   node scripts/experiment-tjr.js          fetches the broker's bars (cached for the day), runs, records
// Writes data/shadow/exp-u.json and the registry. Read-only towards the broker: nothing here trades.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const registry = require("./registry");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const ROOT = path.join(__dirname, "..");
const MARKETS = ["USTEC.c", "US500.c", "DJ30.c", "DE40.c", "ES35.c", "JP225.c", "HK50.c", "XAUUSD", "XAGUSD", "UKOIL.c", "USOIL.c",
  "BTCUSD", "Ethereum", "LTCUSD", "Chainlink", "EURUSD", "GBPUSD", "USDJPY", "USDZAR", "USDNOK", "USDSEK", "EURNOK"];
const EXEC = { M1: 60, M5: 300, M15: 900 }, HTF = { H1: 3600, H4: 14400 };
const VARIANTS = Object.keys(EXEC).flatMap(e => Object.keys(HTF).flatMap(h => [true, false].flatMap(k => ["confirm", "mid"].map(entry => ({ id: `${e}|${h}|${k ? "window" : "any time"}|${entry}`, exec: e, htf: h, killzone: k, entry })))));
const TRIAL = {
  family: "experiment",
  hypothesis: "TJR's sequence (liquidity sweep, break of structure, fair value gap, confirmation) earns more than its spread on the TenTrade demo's markets, on at least one mix of timeframes.",
  rule: "src/tjr.js with TD.TJR_DEFAULTS: liquidity = previous New York day high/low, Asia (20:00-24:00 NY) and London (02:00-05:00 NY) high/low, higher-timeframe swing highs/lows (k=2, 5 days), each counted only on its side of the price; sweep = trades through and closes back; BOS within 12 candles by a candle with body >= half its range closing beyond the extreme of the 6 candles before the sweep; latest 3-candle gap between the sweep and the candle after the break; entry within 24 candles: confirm = candle into the gap closing back out its way, next open; mid = limit at the gap middle. Stop at the sweep wick, target the nearest untouched liquidity >= 1R else 2R, flat at 16:00 NY or after 96 candles, one trade at a time per market, the entry candle's spread paid once. Window = sweeps 03:00-11:00 NY only.",
  metric: "Mean R a trade after spread, pooled over 22 markets, in the older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0, and the newer half's t is 2 or more. 24 versions are tried: one may pass by luck, so a promising one earns a forward demo test, not trust.",
};
const CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");

// One market's bars on one timeframe, from the broker, kept for the day so reruns are quick.
function bars(sym, tf, count = 99000) {
  const file = path.join(CACHE, `${sym}_${tf}.json`), today = new Date().toISOString().slice(0, 10);
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (c.day === today && (c.count || 99000) >= count) return c.count > count ? c.bars.slice(-count) : c.bars; } catch { /* not cached yet */ }
  const q = JSON.parse(execFileSync("py", ["-3", path.join(__dirname, "mt5_bridge.py"), "bars", JSON.stringify({ syms: [sym], count, tf })], { maxBuffer: 512 * 2 ** 20, timeout: 600000 }));
  if (!q.ok) throw new Error(q.reason);
  const b = q.markets[sym]?.bars || [];
  fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ day: today, count, bars: b }));
  return b;
}
const stats = a => { const n = a.length, avg = n ? a.reduce((s, x) => s + x.r, 0) / n : 0, sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x.r - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avg: +avg.toFixed(3), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, win: n ? Math.round(a.filter(x => x.r > 0).length / n * 100) : 0, cost: n ? +(a.reduce((s, x) => s + x.cost, 0) / n).toFixed(3) : 0 }; };
function verdict(trades) {
  const all = [...trades].sort((a, b) => a.t - b.t), h = Math.floor(all.length / 2), older = stats(all.slice(0, h)), newer = stats(all.slice(h));
  return { all: stats(all), older, newer, promising: older.n >= 100 && newer.n >= 100 && older.avg > 0 && newer.avg > 0 && newer.t >= 2 };
}
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
// How long each step took, in minutes, and which liquidity and which hour of New York did best.
function timeline(trades) {
  const by = (key) => { const g = {}; for (const t of trades) (g[key(t)] ||= []).push(t); return Object.fromEntries(Object.entries(g).map(([k, a]) => [k, stats(a)])); };
  return { sweepToBos: median(trades.map(t => (t.bosT - t.sweepT) / 60)), bosToEntry: median(trades.map(t => (t.t - t.bosT) / 60)), entryToExit: median(trades.map(t => (t.exitT - t.t) / 60)),
    byLevel: by(t => t.level.replace(/^\d+H /, "HTF ")), byHour: by(t => `${String(Math.floor(TD.nyTime(t.sweepT).min / 60)).padStart(2, "0")}h NY`), byExit: by(t => t.why) };
}

// node scripts/experiment-tjr.js M1 M15   runs only those entry timeframes and keeps the other results in the file.
function main(only = process.argv.slice(2)) {
  for (const v of VARIANTS) registry.register({ id: `exp-u|${v.id}`, ...TRIAL });
  const run = only.length ? VARIANTS.filter(v => only.includes(v.exec)) : VARIANTS, file = path.join(ROOT, "data", "shadow", "exp-u.json");
  const kept = only.length ? (() => { try { return JSON.parse(fs.readFileSync(file, "utf8")).variants; } catch { return {}; } })() : {};
  const out = { ran: new Date().toISOString(), markets: MARKETS, variants: kept }, data = {};
  for (const sym of MARKETS) for (const tf of [...new Set(run.flatMap(v => [v.exec, v.htf]))]) { try { (data[sym] ||= {})[tf] = bars(sym, tf, tf === "H4" ? 30000 : 99000); } catch (e) { console.log(sym, tf, e.message); } }
  for (const v of run) {
    const all = [], per = {};
    for (const sym of MARKETS) {
      const ex = data[sym]?.[v.exec], hi = data[sym]?.[v.htf];
      if (!ex?.length || !hi?.length) continue;
      const tr = TD.tjr(ex, hi, HTF[v.htf], { killzone: v.killzone, entry: v.entry }).trades.map(t => ({ ...t, sym }));
      per[sym] = { from: new Date(ex[0][0] * 1000).toISOString().slice(0, 10), ...stats(tr) };
      all.push(...tr);
    }
    const vd = verdict(all);
    out.variants[v.id] = { ...v, ...vd, timeline: timeline(all), markets: per };
    registry.record(`exp-u|${v.id}`, { trades: vd.all.n, avgR: vd.all.avg, older: vd.older, newer: vd.newer, promising: vd.promising });
    console.log(`${v.id.padEnd(32)} ${String(vd.all.n).padStart(6)} trades  win ${String(vd.all.win).padStart(2)}%  avg ${vd.all.avg >= 0 ? "+" : ""}${vd.all.avg}R (spread ${vd.all.cost}R)  older ${vd.older.avg}  newer ${vd.newer.avg} t ${vd.newer.t}  ${vd.promising ? "PROMISING" : ""}`);
  }
  fs.mkdirSync(path.join(ROOT, "data", "shadow"), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) main();
module.exports = { VARIANTS, verdict, timeline, bars, MARKETS };
