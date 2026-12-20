// Experiment aw: emir's "framework" trade (TikTok @44emirr, "stop trading one strategy", watched Dec 8 2026; the user:
// "Test the rule first"). His example: a two-day balance, a daily VWAP on the chart, the break out of the balance,
// then the pullback, long where VWAP and a value-area edge meet, which "gives you more of a bias of trading this
// further" than trading "only the levels" or "only the VWAP". The video shows one chart and no record, so the rule
// below is my reading of it, fixed before it runs. Three entries on the same breakout and pullback, so the claim
// itself is tested (C beats A and B), and two exits (2R, or hold to the close as "trading further").
// Same creator as experiment x (his VWAP band scalp, which lost before costs).
//   node scripts/experiment-framework.js   (cached demo-broker bars from experiment-tjr.js; nothing here trades)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const Y = require("./experiment-2y");
const { profile } = require("./experiment-vwap");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const ROOT = path.join(__dirname, ".."), CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");
const US = ["US500.c", "USTEC.c"], FROM = Date.UTC(2020, 6, 1) / 1000, EXP = "exp-aw";
const OPEN = 570, CLOSE = 960, LAST_BREAK = 900, LAST_ENTRY = 930, FLAT = 955; // New York minutes
const ARMS = { A: "balance edge only", B: "VWAP only", C: "VWAP + value-area edge" };
const VARIANTS = Object.keys(ARMS).flatMap(arm => ["2R", "close"].map(exit => ({ id: `${arm} ${ARMS[arm]}|exit ${exit}`, arm, exit })));
const TRIAL = {
  family: "experiment",
  hypothesis: "After a breakout from a two-day balance, a pullback entry where the session VWAP meets a value-area edge (emir's 'framework') earns more than its spread on the S&P 500 and Nasdaq, and more than entering at the balance edge alone or at VWAP alone.",
  rule: "US500.c and USTEC.c 5-minute bars, cash session 09:30-16:00 NY, entries from 2020-07-01. Balance = 70% value area (tick volume spread over each candle's range, 100 bins) of the two previous cash sessions together. Breakout = first close above its high (long) or below its low (short) from 09:30 to 15:00. Then, until 15:30, a candle that trades back to the entry level and closes on the breakout side is the signal; in at the next open; one trade a market a day. Entry level: A = the broken balance edge; B = session VWAP (tick volume, from 09:30); C = session VWAP, only while it is within 0.25 ATR(14) of today's developing value area low or high or the broken balance edge. Levels, VWAP and ATR are as of the previous candle's close. Stop 1 ATR beyond the level; skipped if the risk is under 3 spreads or the open is past the stop. Exit '2R': target 2R, else flat 15:55; exit 'close': stop or flat 15:55. A candle reaching stop and target counts the stop. The entry candle's spread paid once.",
  metric: "Mean R a trade after spread, pooled over the two markets, older and newer half by entry time, with t; C minus A and C minus B on the same exit; each market and year.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Six versions: promising earns a forward demo test only. The framework claim holds only if C is promising and above both A and B.",
};

// raw: [UTC sec, o, h, l, c, tick volume, spread in price]. Returns trades { t, side, r, cost }.
function framework(raw, { arm = "C", exit = "2R", from = 0 } = {}) {
  const trades = [], days = [];
  let atr = null, prevClose = null;
  const atrAt = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) { // ATR(14), Wilder, over every candle
    const b = raw[i], tr = prevClose == null ? b[2] - b[3] : Math.max(b[2], prevClose) - Math.min(b[3], prevClose);
    atr = atr == null ? tr : (atr * 13 + tr) / 14; atrAt[i] = atr; prevClose = b[4];
    const ny = TD.nyTime(b[0]);
    if (ny.min < OPEN || ny.min >= CLOSE) continue;
    if (days.at(-1)?.day !== ny.day) days.push({ day: ny.day, idx: [] });
    days.at(-1).idx.push(i);
  }
  for (let k = 2; k < days.length; k++) {
    const today = days[k].idx;
    if (raw[today[0]][0] < from) continue;
    const bal = profile([...days[k - 2].idx, ...days[k - 1].idx].map(i => raw[i]));
    if (!bal) continue;
    let pv = 0, vv = 0, vwap = null, dev = null, brk = 0, pos = null, done = false;
    const seen = [];
    for (let j = 0; j < today.length; j++) {
      const i = today[j], b = raw[i], min = TD.nyTime(b[0]).min, last = j === today.length - 1;
      if (pos) { // stop first, then target, then the flat time
        const s = pos.side;
        if (s > 0 ? b[3] <= pos.stop : b[2] >= pos.stop) close(pos, pos.stop);
        else if (pos.target != null && (s > 0 ? b[2] >= pos.target : b[3] <= pos.target)) close(pos, pos.target);
        else if (min >= FLAT || last) close(pos, b[4]);
      }
      // The signal on this candle uses VWAP, the developing value area and ATR as of the previous close.
      if (!pos && !done && brk && vwap != null && min < LAST_ENTRY && !last) {
        const a = atrAt[i - 1], edge = brk > 0 ? bal.vah : bal.val;
        let L = arm === "A" ? edge : vwap;
        if (arm === "C" && !(dev && [dev.val, dev.vah, edge].some(x => Math.abs(x - vwap) <= 0.25 * a))) L = null;
        if (L != null && (brk > 0 ? b[3] <= L && b[4] > L : b[2] >= L && b[4] < L)) {
          const nb = raw[today[j + 1]], entry = nb[1], stop = L - brk * a, risk = brk * (entry - stop), spread = nb[6] || b[6] || 0;
          if (risk > 0 && risk > 3 * spread) { pos = { side: brk, entry, stop, risk, spread, t: nb[0], target: exit === "2R" ? entry + brk * 2 * risk : null }; done = true; }
        }
      }
      if (!brk && min < LAST_BREAK) brk = b[4] > bal.vah ? 1 : b[4] < bal.val ? -1 : 0;
      const tp = (b[2] + b[3] + b[4]) / 3, v = Math.max(1, b[5] || 1);
      pv += tp * v; vv += v; vwap = pv / vv; seen.push(b);
      if (seen.length >= 6) dev = profile(seen);
    }
    function close(p, px) { trades.push({ t: p.t, side: p.side, r: (p.side * (px - p.entry) - p.spread) / p.risk, cost: p.spread / p.risk }); pos = null; }
  }
  return trades;
}

function cached(sym, tf) {
  const file = path.join(CACHE, `${sym}_${tf}.json`);
  if (!fs.existsSync(file)) throw new Error(`no cached ${sym} ${tf}: run node scripts/experiment-tjr-us.js --all first`);
  return JSON.parse(fs.readFileSync(file, "utf8")).bars;
}
const group = (trades, key) => { const g = {}; for (const x of trades) (g[key(x)] ||= []).push(x); return Object.fromEntries(Object.entries(g).sort().map(([k, a]) => [k, Y.stats(a)])); };

function main() {
  for (const v of VARIANTS) registry.register({ id: `${EXP}|${v.id}`, ...TRIAL });
  const data = Object.fromEntries(US.map(s => [s, cached(s, "M5")]));
  const out = { ran: new Date().toISOString(), markets: US, from: "2020-07-01", data: Object.fromEntries(US.map(s => [s, `M5 to ${new Date(data[s].at(-1)[0] * 1000).toISOString().slice(0, 10)}`])), cells: {} };
  for (const v of VARIANTS) {
    const all = US.flatMap(s => framework(data[s], { arm: v.arm, exit: v.exit, from: FROM }).map(x => ({ ...x, sym: s })));
    const vd = Y.verdict(all);
    out.cells[v.id] = { ...vd, bySym: group(all, x => x.sym), byYear: group(all, x => new Date(x.t * 1000).getUTCFullYear()), beforeSpread: Y.stats(all.map(x => ({ r: x.r + x.cost }))).avg };
    registry.record(`${EXP}|${v.id}`, { trades: vd.all.n, avgR: vd.all.avg, older: vd.older, newer: vd.newer, promising: vd.promising });
    console.log(`${v.id.padEnd(40)} ${String(vd.all.n).padStart(5)} trades win ${String(vd.all.win).padStart(2)}%  before spread ${out.cells[v.id].beforeSpread}R  after ${vd.all.avg}R  older ${vd.older.avg} newer ${vd.newer.avg} t ${vd.newer.t} ${vd.promising ? "PROMISING" : ""}`);
  }
  for (const exit of ["2R", "close"]) {
    const c = k => out.cells[VARIANTS.find(v => v.arm === k && v.exit === exit).id].all.avg;
    out[`gap ${exit}`] = { "C-A": +(c("C") - c("A")).toFixed(3), "C-B": +(c("C") - c("B")).toFixed(3) };
    console.log(`exit ${exit}: C minus A ${out[`gap ${exit}`]["C-A"]}R, C minus B ${out[`gap ${exit}`]["C-B"]}R`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-aw.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { framework, VARIANTS, TRIAL };
