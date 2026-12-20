// Experiment of: real order flow on Bitcoin (the user's request on Nov 30). Binance USD-M futures BTCUSDT candles
// carry the taker-buy volume, so each candle's delta (aggressive buys minus aggressive sells) is real, not tick volume.
// Three classic order-flow reads, on 5 and 15 minutes, entries from 2024-12-01:
//   absorption  - a new 24-candle low with heavy selling (delta <= -10% of volume) that closes in its upper half; mirror short
//   divergence  - a new 24-candle low while cumulative delta is above where it was at the previous low; mirror short
//   momentum    - a close beyond the 24-candle high with delta >= +20% of volume and volume >= 1.5x average; mirror short
// Entry at the next open, stop beyond the signal candle, target 1.5R, out after 24 candles. One trade at a time.
// Cost: Binance futures taker fee 0.05% each side. shortcut: funding is left out, add it if a cell ever looks promising.
//   node scripts/experiment-orderflow.js        (downloads once into data/orderflow/, then only the new candles)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict, stats } = require("./experiment-2y");
const FROM = Date.UTC(2024, 11, 1) / 1000, WARM = 3 * 86400, FEE = 0.0005, N = 24, TARGET = 1.5;
const FILE = path.join(__dirname, "..", "data", "orderflow", "BTCUSDT-5m.json");

// Candles as [t (s), open, high, low, close, volume, taker-buy volume].
async function download() {
  let bars = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : [];
  let start = bars.length ? (bars.at(-1)[0] + 300) * 1000 : (FROM - WARM) * 1000;
  for (;;) {
    const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=1500&startTime=${start}`);
    if (!res.ok) throw new Error(`Binance answered ${res.status}`);
    const rows = (await res.json()).filter(k => k[6] < Date.now()); // closed candles only
    if (!rows.length) break;
    bars.push(...rows.map(k => [k[0] / 1000, +k[1], +k[2], +k[3], +k[4], +k[5], +k[9]]));
    start = rows.at(-1)[0] + 300000;
    if (rows.length < 1500) break;
    await new Promise(r => setTimeout(r, 250));
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(bars));
  return bars;
}

function resample(bars, sec) {
  const out = [];
  for (const b of bars) {
    const t = b[0] - b[0] % sec, o = out.at(-1);
    if (o && o[0] === t) { o[2] = Math.max(o[2], b[2]); o[3] = Math.min(o[3], b[3]); o[4] = b[4]; o[5] += b[5]; o[6] += b[6]; }
    else out.push([t, b[1], b[2], b[3], b[4], b[5], b[6]]);
  }
  return out;
}

const delta = b => 2 * b[6] - b[5];
// Each rule: at closed candle i, 1 (buy), -1 (sell) or 0, given the candles and their cumulative delta.
const RULES = {
  absorption(b, i) {
    const x = b[i], lo = Math.min(...b.slice(i - N, i).map(y => y[3])), hi = Math.max(...b.slice(i - N, i).map(y => y[2]));
    const d = delta(x) / x[5], pos = x[2] > x[3] ? (x[4] - x[3]) / (x[2] - x[3]) : 0.5;
    if (x[3] < lo && d <= -0.1 && pos >= 0.5) return 1;
    if (x[2] > hi && d >= 0.1 && pos <= 0.5) return -1;
    return 0;
  },
  divergence(b, i, cvd) {
    const prev = b.slice(i - N, i), x = b[i];
    const kl = prev.reduce((k, y, j) => (y[3] < prev[k][3] ? j : k), 0), kh = prev.reduce((k, y, j) => (y[2] > prev[k][2] ? j : k), 0);
    if (x[3] < prev[kl][3] && cvd[i] > cvd[i - N + kl]) return 1;
    if (x[2] > prev[kh][2] && cvd[i] < cvd[i - N + kh]) return -1;
    return 0;
  },
  momentum(b, i) {
    const prev = b.slice(i - N, i), x = b[i], avg = prev.reduce((s, y) => s + y[5], 0) / N, d = delta(x) / x[5];
    if (x[5] < 1.5 * avg) return 0;
    if (x[4] > Math.max(...prev.map(y => y[2])) && d >= 0.2) return 1;
    if (x[4] < Math.min(...prev.map(y => y[3])) && d <= -0.2) return -1;
    return 0;
  },
};

function trades(b, rule) {
  const cvd = []; let sum = 0;
  for (const x of b) cvd.push(sum += delta(x));
  const out = [];
  for (let i = N; i + 1 < b.length; i++) {
    const s = rule(b, i, cvd); if (!s) continue;
    const entry = b[i + 1][1], stop = s > 0 ? b[i][3] : b[i][2], risk = s * (entry - stop);
    if (!(risk > 0)) continue;
    const target = entry + s * TARGET * risk; let r = null, j = i + 1;
    for (; j < Math.min(b.length, i + 1 + N); j++) {
      if (s > 0 ? b[j][3] <= stop : b[j][2] >= stop) { r = -1; break; } // the stop first when both are inside one candle
      if (s > 0 ? b[j][2] >= target : b[j][3] <= target) { r = TARGET; break; }
    }
    j = Math.min(j, b.length - 1);
    if (r == null) r = s * (b[j][4] - entry) / risk;
    const cost = 2 * FEE * entry / risk;
    out.push({ t: b[i + 1][0], side: s, r: r - cost, cost });
    i = j; // one trade at a time
  }
  return out;
}

const TRIAL = {
  family: "experiment",
  hypothesis: "Real order flow (Binance BTCUSDT futures taker delta) gives absorption, divergence or momentum entries that earn more than the taker fees.",
  rule: "scripts/experiment-orderflow.js: three rules (absorption, cumulative-delta divergence, delta momentum), 24-candle lookback, entry next open, stop beyond the signal candle, 1.5R target, 24-candle time stop, one trade at a time, on 5 and 15 minutes, entries from 2024-12-01.",
  metric: "Mean R a trade after 0.05% taker fee each side, older and newer half by entry time, with t; the mean before fees is shown too.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Six cells: promising earns a forward paper test only.",
};

async function main() {
  const five = await download(), sets = { M5: five, M15: resample(five, 900) };
  console.log(`BTCUSDT futures: ${five.length} five-minute candles from ${new Date(five[0][0] * 1000).toISOString().slice(0, 10)} to ${new Date(five.at(-1)[0] * 1000).toISOString().slice(0, 16)}`);
  const out = { ran: new Date().toISOString(), cells: {} };
  for (const [name, rule] of Object.entries(RULES)) for (const [tf, b] of Object.entries(sets)) {
    const id = `exp-of|${name}|${tf}`; registry.register({ id, ...TRIAL });
    const t = trades(b, rule).filter(x => x.t >= FROM), v = verdict(t), gross = stats(t.map(x => ({ r: x.r + x.cost })));
    out.cells[id] = { gross: gross.avg, ...v };
    registry.record(id, { trades: v.all.n, avg: v.all.avg, unit: "R", older: v.older, newer: v.newer, promising: v.promising });
    console.log(`${(name + " " + tf).padEnd(16)} ${String(v.all.n).padStart(6)} trades  win ${v.all.win}%  before fees ${gross.avg}R  after ${v.all.avg}R (fees ${v.all.cost}R)  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t} ${v.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(__dirname, "..", "data", "shadow", "exp-of.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { RULES, trades, resample, delta };
