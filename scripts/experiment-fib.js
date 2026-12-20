// Experiment am: the "How to Top Tick" Fibonacci pullback (Instagram @_ACETRADES_, WhatsApp clip the user sent on
// Dec 3, 2026), with the stop and target the clip never shows. Seen in the clip: Nasdaq futures on 1-5 minute bars in
// the New York session; after a fast one-way move he draws a Fibonacci from its start (1) to its end (0) with levels
// 0.267 to 0.816 and buys (or sells) the pullback near a level. Rules fixed on Dec 3, before any result:
//   impulse   within today's 09:30-16:00 New York session, a move from a low to a high (or high to low) of at least
//             5 x ATR(14) in at most 24 bars, with the extreme the last bar's high/low still unbroken;
//   armed     once price pulls back 0.236 of the move; a limit order at level f, from the next bar, for 24 bars,
//             cancelled if the extreme is broken first or at 15:30;
//   stop      at the move's start (level 1.0) or 13% of the move beyond it (room for a sweep, his "top tick" idea);
//   target    the extreme (level 0), the 0.272 extension beyond it, or twice the risk;
//   out       stop or target, the stop when a bar touches both or on the fill bar; at 15:55 New York at the close.
// One trade at a time; the entry bar's spread is paid once; skipped if the risk is under 3 spreads.
// Fibonacci level, stop and target: 5 x 2 x 3 = 30 versions a timeframe (M5 since 2014, M1 since 2024). The level
// that "suits it" is picked on the OLDER half of the M5 years only, and judged on the newer half and on US500.c.
//   node scripts/experiment-fib.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, verdict } = require("./experiment-tjr");
const { ny } = require("./lib/ibslive");
const ROOT = path.join(__dirname, "..");
const LEVELS = [0.382, 0.5, 0.618, 0.702, 0.786], STOPS = { "1.0": 1, "1.13": 1.13 }, TARGETS = ["0", "-0.272", "2R"];
const K = 24, IMPULSE_ATR = 5, ARM = 0.236, OPEN = 570, LAST_ENTRY = 930, FLAT = 955; // New York minutes
const TRIAL = {
  family: "experiment",
  hypothesis: "A limit order at a Fibonacci retracement of a fast New York session move, with a stop at or beyond the move's start, earns more than the TenTrade CFD's spread.",
  rule: "scripts/experiment-fib.js as written on Dec 3, 2026: impulse of 5 x ATR(14) in 24 bars or fewer inside 09:30-16:00 NY; armed after a 0.236 pullback; limit at level f for 24 bars, cancelled when the extreme breaks or at 15:30; stop at level 1.0 or 1.13; target level 0, -0.272 or 2R; flat 15:55; the stop on a bar touching both and on the fill bar; entry bar's spread paid; risk under 3 spreads skipped.",
  metric: "Mean R a trade after spread, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades, a mean above 0 and the newer half's t is 2 or more. 60 versions tried; the chosen one is picked on the older half of M5 only, so only its newer half and US500.c count as evidence; promising earns a forward demo test only.",
};

function atr(raw, n = 14) {
  const out = new Array(raw.length).fill(null); let s = 0;
  for (let i = 1; i < raw.length; i++) {
    const [, , h, l] = raw[i], pc = raw[i - 1][4], tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    s += tr; if (i > n) s -= Math.max(raw[i - n][2] - raw[i - n][3], Math.abs(raw[i - n][2] - raw[i - n - 1][4]), Math.abs(raw[i - n][3] - raw[i - n - 1][4]));
    if (i >= n) out[i] = s / n;
  }
  return out;
}

// The newest impulse whose extreme is still unbroken at bar i and that has pulled back ARM of its size, else null.
// lo: the first bar of today's session. Returns { side, start, end, ext, org } (ext = the extreme, org = the start).
function impulse(raw, A, lo, i) {
  let best = null;
  for (const side of [1, -1]) {
    let e = -1; // the extreme: highest high (long) / lowest low (short) of the last K bars before i
    for (let j = Math.max(lo, i - K); j < i; j++) if (e < 0 || (side > 0 ? raw[j][2] >= raw[e][2] : raw[j][3] <= raw[e][3])) e = j;
    if (e < 0) continue;
    const ext = side > 0 ? raw[e][2] : raw[e][3];
    if (side > 0 ? raw[i][2] > ext : raw[i][3] < ext) continue; // broken on this bar
    let o = -1;
    for (let j = Math.max(lo, e - K); j <= e; j++) if (o < 0 || (side > 0 ? raw[j][3] < raw[o][3] : raw[j][2] > raw[o][2])) o = j;
    const org = side > 0 ? raw[o][3] : raw[o][2], size = Math.abs(ext - org);
    if (!A[e] || size < IMPULSE_ATR * A[e] || o >= e) continue;
    const back = side > 0 ? ext - raw[i][3] : raw[i][2] - ext;
    if (back < ARM * size) continue;
    if (!best || e > best.end) best = { side, start: o, end: e, ext, org, size };
  }
  return best;
}

// raw: [UTC sec, o, h, l, c, tick volume, spread in price]; c: { f, stop, target }. Trades { t, side, r, cost } in R.
function trades(raw, c, clock = raw.map(b => ny(b[0]))) {
  const A = atr(raw), out = [];
  let lo = 0, used = -1, order = null, pos = null;
  for (let i = 1; i < raw.length; i++) {
    const k = clock[i], [, o, h, l, cl] = raw[i];
    if (k.day !== clock[i - 1].day || (clock[i - 1].min < OPEN && k.min >= OPEN)) { lo = i; order = null; }
    if (pos) {
      const off = k.min < OPEN || k.min >= 960 || k.day !== pos.day; // a short day ended before 15:55: out at the next open
      const hitS = !off && (pos.side > 0 ? l <= pos.S : h >= pos.S), hitT = !off && (pos.side > 0 ? h >= pos.T : l <= pos.T);
      const px = off ? o : hitS ? pos.S : hitT ? pos.T : k.min >= FLAT ? cl : null;
      if (px != null) { const risk = Math.abs(pos.E - pos.S), cost = pos.spread / risk; out.push({ t: pos.t, side: pos.side, r: pos.side * (px - pos.E) / risk - cost, cost, exit: hitS ? "stop" : hitT ? "target" : "close" }); pos = null; }
      continue;
    }
    if (k.min < OPEN || k.min >= 960) { order = null; continue; }
    if (order) {
      const broke = order.side > 0 ? h > order.ext : l < order.ext;
      const filled = order.side > 0 ? l <= order.E : h >= order.E;
      if (filled && !(broke && (order.side > 0 ? o > order.ext : o < order.ext))) {
        pos = { ...order, t: raw[i][0], day: k.day, spread: raw[i][6] || 0 };
        order = null;
        // the fill bar: its stop counts (the order of prices inside a bar is unknown), its target does not
        if (pos.side > 0 ? l <= pos.S : h >= pos.S) { const risk = Math.abs(pos.E - pos.S), cost = pos.spread / risk; out.push({ t: pos.t, side: pos.side, r: -1 - cost, cost, exit: "stop" }); pos = null; }
        continue;
      }
      if (broke || i >= order.until || k.min >= LAST_ENTRY) order = null;
      if (order) continue;
    }
    if (k.min >= LAST_ENTRY) continue;
    const m = impulse(raw, A, lo, i);
    if (!m || m.end <= used) continue;
    used = m.end;
    const E = m.ext - m.side * c.f * m.size, S = m.ext - m.side * c.stop * m.size;
    const T = c.target === "0" ? m.ext : c.target === "-0.272" ? m.ext + m.side * 0.272 * m.size : E + m.side * 2 * Math.abs(E - S);
    if (Math.abs(E - S) < 3 * (raw[i][6] || 0)) continue;
    if (m.side > 0 ? raw[i][3] <= E : raw[i][2] >= E) continue; // already through the level before the order exists
    order = { side: m.side, ext: m.ext, E, S, T, until: i + 1 + K };
  }
  return out;
}

const cells = () => { const c = []; for (const f of LEVELS) for (const [sn, stop] of Object.entries(STOPS)) for (const target of TARGETS) c.push({ f, stop, sn, target }); return c; };
const id = (tf, sym, c) => `exp-am|fib ${tf} ${sym} f${c.f} stop${c.sn} target${c.target}`;
const fmt = v => `${String(v.n).padStart(5)} tr  win ${String(v.win).padStart(2)}%  ${v.avg >= 0 ? "+" : ""}${v.avg.toFixed(3)}R t ${v.t}`;

function main() {
  const plan = [["M5", "USTEC.c"], ["M1", "USTEC.c"], ["M5", "US500.c"]];
  for (const [tf, sym] of plan) for (const c of cells()) registry.register({ id: id(tf, sym, c), ...TRIAL });
  const res = { ran: new Date().toISOString(), cells: {} };
  for (const [tf, sym] of plan) {
    const raw = bars(sym, tf, 999999), clock = raw.map(b => ny(b[0]));
    console.log(`\n${sym} ${tf}: ${raw.length} bars from ${new Date(raw[0][0] * 1000).toISOString().slice(0, 10)}`);
    for (const c of cells()) {
      const T = trades(raw, c, clock), v = verdict(T), exits = {};
      for (const x of T) exits[x.exit] = (exits[x.exit] || 0) + 1;
      registry.record(id(tf, sym, c), { trades: v.all.n, avg: v.all.avg, older: v.older, newer: v.newer, promising: v.promising, exits });
      res.cells[id(tf, sym, c)] = { tf, sym, ...c, all: v.all, older: v.older, newer: v.newer, promising: v.promising, exits, perMonth: +(T.length / ((raw.at(-1)[0] - raw[0][0]) / 2.63e6)).toFixed(1) };
      console.log(`  f ${String(c.f).padEnd(5)} stop ${c.sn.padEnd(4)} target ${c.target.padEnd(6)} ${fmt(v.all)} | older ${v.older.avg >= 0 ? "+" : ""}${v.older.avg} newer ${v.newer.avg >= 0 ? "+" : ""}${v.newer.avg} t ${v.newer.t}${v.promising ? "  PROMISING" : ""}`);
    }
  }
  // The level that suits it: the best mean R on the OLDER half of USTEC M5 only; its newer half and US500.c are the test.
  const m5 = Object.values(res.cells).filter(x => x.tf === "M5" && x.sym === "USTEC.c").sort((a, b) => b.older.avg - a.older.avg), pick = m5[0];
  const us = res.cells[id("M5", "US500.c", pick)], m1 = res.cells[id("M1", "USTEC.c", pick)];
  res.pick = { f: pick.f, stop: pick.sn, target: pick.target, olderUSTEC: pick.older, newerUSTEC: pick.newer, US500: us.all, M1: m1.all };
  console.log(`\nPicked on USTEC M5's older half: f ${pick.f}, stop ${pick.sn}, target ${pick.target} (older ${pick.older.avg}R t ${pick.older.t})`);
  console.log(`  newer half USTEC M5: ${fmt(pick.newer)}\n  US500.c M5 all years: ${fmt(us.all)}\n  USTEC M1 since 2024: ${fmt(m1.all)}`);
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-fib.json"), JSON.stringify(res, null, 1));
}

if (require.main === module) main();
module.exports = { trades, impulse, atr, cells };
