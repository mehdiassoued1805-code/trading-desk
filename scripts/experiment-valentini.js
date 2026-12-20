// Experiment ay: Fabio Valentini's order-flow scalp (Chart Fanatics, https://www.youtube.com/watch?v=tvERE-Beu2U) on ten
// years of Nasdaq 100 futures 1-minute bars. Two models: trend (a pullback to the low-volume node of the session's leg
// outside yesterday's value area, in New York) and mean reversion (a failed break back to yesterday's POC, in London),
// entered on a burst of volume at the node. Where he is discretionary the number is our reading, fixed before any result.
// 12 cells = model x session x entry; his playbook is two of them, the rest are controls.
//   node scripts/experiment-valentini.js        registers the cells, runs them, writes data/shadow/exp-ay.json
//   node scripts/experiment-valentini.js --dry  counts only: no result shown, nothing registered or written
// Cached London Strategic Edge bars (data/lse), no network. Nothing here trades.
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const Y = require("./experiment-2y");
const S = require("./lib/stats");
const lse = require("./lib/lse");
const { thirdFriday } = require("./lib/futuresmath");
for (const f of ["core", "indicators", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const EXP = "exp-ay", OUT = path.join(__dirname, "..", "data", "shadow", "exp-ay.json");
const SESSIONS = { ny: { open: 570, from: 575, to: 810, flat: 955 }, london: { open: 180, from: 180, to: 540, flat: 565 } }; // New York minutes
const TICK = 0.25, FULL_DAY = 600, BINS = 24, WINDOW = 10, MAX_LOSSES = 3, RISK_PCT = 0.25;
const COST = { in: 0.225 + 0.5, stop: 0.75, flat: 0.5, target: 0 }, ROUND_TRIP = COST.in + COST.stop; // points a contract; commission is in `in`
const CELLS = ["trend", "reversion"].flatMap(model => ["ny", "london"].flatMap(session => ["lvn+aggr", "lvn+none", "mid+aggr"].map(entry => ({ id: `${EXP}|${model}|${session}|${entry}`, model, session, entry }))));
const PLAYBOOK = [`${EXP}|trend|ny|lvn+aggr`, `${EXP}|reversion|london|lvn+aggr`];
const TRIAL = {
  family: "experiment",
  hypothesis: "Fabio Valentini's order-flow scalp earns more than its costs on Nasdaq 100 futures: pullbacks to a leg's low-volume node with the trend in New York, and failed breaks of yesterday's value area back to its POC in London, entered when a burst of buying shows at the node.",
  rule: "NQ 1-minute bars (London Strategic Edge continuous, not roll-adjusted) 2016-12-19 to 2026-12-12. Balance = previous full Globex day's 70% value area and POC. Trend: a 5-minute close outside the value area; leg = session low to session high beyond the value area. Reversion: a 5-minute close outside, then one back inside; leg = the excursion's low to the high since; target the POC. Leg at least 1.5 ATR(14, 5m). Location = lowest-volume of 24 bins 25-75% up the leg, at most 0.7x the mean bin ('lvn'), or the leg's midpoint ('mid'). The first touch arms 10 bars. Trigger 'aggr' = up close in the bar's upper half, above the bin's bottom, volume 1.5x the last 20 bars; 'none' = the first up close above it. In at the next open (NY 09:35-13:30, London 03:00-09:00), stop 2 ticks under the low since the touch, stop to entry after a new high, trend target = nearest of yesterday's high/low and the last 5 POCs beyond the leg, skipped under 2R (no such level: trail the low of 3 five-minute candles), risk at least 4x the 1.475-point round trip; flat 15:55 / 09:25; 3 losses end the day. Costs 0.225 commission, 0.5 entry, 0.75 stop, 0.5 flat, 0 target, in points. Shorts mirror. The first day of a new contract and days under 600 bars are skipped.",
  metric: "Mean R a trade after costs (also at 0x and 2x), t clustered by day, Deflated Sharpe, older and newer half, each year, and a $100,000 account risking 0.25% a trade.",
  threshold: "PASS = 300+ trades, mean above 0, t 3 or more, Deflated Sharpe 0.95 or more; FAIL = 150+ trades and mean at or below 0. Promising = both halves 100+ trades and mean above 0, newer t 2 or more: a forward paper test only. His playbook = trend|ny|lvn+aggr with reversion|london|lvn+aggr; the other ten cells are controls.",
};

const iso = D => new Date(D * 864e5).toISOString().slice(0, 10);
// Shorts are longs on negated prices: every rule below is written once, for the long side.
const op = (s, b) => s * b[1], cl = (s, b) => s * b[4], hi = (s, b) => (s > 0 ? b[2] : -b[3]), lo = (s, b) => (s > 0 ? b[3] : -b[2]);

// The index in `days` of each new contract's first day. The series always steps at the 18:00 open; steps are near 0 in
// 2020-2022, so they cannot date it, but the old contract's last day is the thinnest of the Friday before expiry week,
// Monday and Tuesday. Within 15% the earlier day wins (Dec 2019: the three were alike, the step was Monday's).
function rollDays(days) {
  const at = new Map(days.map((d, k) => [d.D, k])), out = new Set();
  for (let y = new Date(days[0].D * 864e5).getUTCFullYear(); y <= new Date(days.at(-1).D * 864e5).getUTCFullYear(); y++) for (const m of [2, 5, 8, 11]) {
    const T = thirdFriday(y, m) / 864e5, last = [T - 7, T - 4, T - 3].map(D => at.get(D)).filter(k => k != null && days[k + 1]);
    if (!last.length) continue;
    const thin = Math.min(...last.map(k => days[k].v));
    out.add(last.find(k => days[k].v <= thin * 1.15) + 1);
  }
  return out;
}

// Everything the cells share, computed once. raw: [UTC sec of the bar's start, o, h, l, c, volume].
function prepare(raw) {
  const n = raw.length, min = new Int16Array(n), k5 = new Int32Array(n), vol = new Float64Array(n + 1), days = [];
  const c5 = { t: [], from: [], h: [], l: [], c: [], atr: [] };
  let done = -1, atr = null, prev = null;
  const finish = () => { // a 5-minute candle is known at its close: Wilder's ATR(14) with it
    const k = c5.t.length - 1; if (k === done) return;
    const tr = prev == null ? c5.h[k] - c5.l[k] : Math.max(c5.h[k], prev) - Math.min(c5.l[k], prev);
    atr = atr == null ? tr : (atr * 13 + tr) / 14; c5.atr.push(atr); prev = c5.c[k]; done = k;
  };
  for (let i = 0; i < n; i++) {
    const b = raw[i], t = b[0], ny = TD.nyTime(t), D = ny.min >= 1080 ? ny.day + 1 : ny.day, start = t - t % 300;
    min[i] = ny.min; vol[i + 1] = vol[i] + b[5];
    if (days.at(-1)?.D !== D) days.push({ D, from: i, n: 0, v: 0, hi: -Infinity, lo: Infinity });
    const d = days.at(-1); d.to = i; d.n++; d.v += b[5]; d.hi = Math.max(d.hi, b[2]); d.lo = Math.min(d.lo, b[3]);
    if (c5.t.at(-1) !== start) { if (c5.t.length) finish(); c5.t.push(start); c5.from.push(i); c5.h.push(b[2]); c5.l.push(b[3]); c5.c.push(b[4]); }
    else { const k = c5.t.length - 1; c5.h[k] = Math.max(c5.h[k], b[2]); c5.l[k] = Math.min(c5.l[k], b[3]); c5.c[k] = b[4]; }
    if (t - start === 240) finish();
    k5[i] = done; // the newest candle closed by this bar's close
  }
  const rolls = n ? rollDays(days) : new Set(), full = [];
  let contract = 0;
  days.forEach((d, k) => {
    if (rolls.has(k)) contract++;
    Object.assign(d, { contract, refs: full.slice(-5).reverse() }); // refs[0] = the previous full day
    if (d.n >= FULL_DAY) { Object.assign(d, TD.valueArea(raw.slice(d.from, d.to + 1))); full.push(d); }
  });
  return { raw, min, k5, vol, c5, days, rolls };
}

// Where to buy on the leg A..B (bars aI..bI): the zone's bottom and top, or null.
function locate(raw, s, { A, B, aI, bI }, zone) {
  const w = (B - A) / BINS;
  if (zone === "mid") return { bottom: (A + B) / 2 - w / 2, top: (A + B) / 2 + w / 2 };
  const vol = new Array(BINS).fill(0), bin = p => Math.min(BINS - 1, Math.max(0, Math.floor((p - A) / w)));
  for (let i = aI; i <= bI; i++) {
    const b = raw[i], l = lo(s, b), h = hi(s, b);
    if (h === l) { vol[bin(l)] += b[5]; continue; }
    for (let k = bin(l); k <= bin(h); k++) vol[k] += b[5] * Math.max(0, Math.min(h, A + (k + 1) * w) - Math.max(l, A + k * w)) / (h - l);
  }
  let best = -1;
  for (let k = 0; k < BINS; k++) { const mid = (k + 0.5) / BINS; if (mid >= 0.25 && mid <= 0.75 && (best < 0 || vol[k] <= vol[best] * (1 + 1e-9))) best = k; } // equal but for rounding: nearest B
  return vol[best] <= 0.7 * S.mean(vol) ? { bottom: A + best * w, top: A + (best + 1) * w } : null;
}

// One bar's decision inside an armed window. tick = the caller's { buy30, sell30 } for the bar (contracts in orders of 30+).
const upClose = ({ s, b, bottom }) => cl(s, b) > op(s, b) && cl(s, b) > bottom;
const TRIGGERS = {
  none: upClose,
  aggr: x => upClose(x) && cl(x.s, x.b) - lo(x.s, x.b) >= (hi(x.s, x.b) - lo(x.s, x.b)) / 2 && x.b[5] >= 1.5 * x.avgVol,
  tick30: x => { const [big, against] = x.s > 0 ? [x.tick?.buy30, x.tick?.sell30] : [x.tick?.sell30, x.tick?.buy30]; return upClose(x) && big >= 30 && big > (against || 0); },
};

// One side of one session: is the model's state on, and the leg A..B. candle(k, i) = 5-minute candle k is known at bar i.
function tracker(P, model, s, day) {
  const { raw, c5 } = P, [top, bottom, poc] = s > 0 ? [day.vah, day.val, day.poc] : [-day.val, -day.vah, -day.poc];
  const m = { s, on: false, A: Infinity, aI: -1, B: -Infinity, bI: -1 };
  const newB = (x, i) => Object.assign(m, { B: x, bI: i, loc: undefined, win: null, used: false });
  if (model === "trend") {
    let low = Infinity, lowI = -1;
    m.candle = k => { m.on = s * c5.c[k] > top; };
    m.bar = i => {
      const b = raw[i];
      if (lo(s, b) < low) { low = lo(s, b); lowI = i; }
      if (hi(s, b) > m.B) { newB(hi(s, b), i); m.A = low; m.aI = lowI; }
    };
    m.valid = () => m.on && m.B > top;
    return m;
  }
  let out = -1; // the first bar of the excursion below the value area
  m.candle = (k, i) => {
    const c = s * c5.c[k];
    if (c < bottom) { if (out < 0) out = c5.from[k]; m.on = false; return; }
    if (out >= 0 && c <= top) {
      m.A = Infinity; for (let j = out; j <= i; j++) if (lo(s, raw[j]) < m.A) { m.A = lo(s, raw[j]); m.aI = j; }
      m.B = -Infinity; for (let j = m.aI; j <= i; j++) if (hi(s, raw[j]) > m.B) newB(hi(s, raw[j]), j);
      m.on = m.B < poc;
    }
    out = -1;
  };
  m.bar = i => {
    if (!m.on) return;
    if (hi(s, raw[i]) > m.B) newB(hi(s, raw[i]), i);
    if (lo(s, raw[i]) < m.A || m.B >= poc) m.on = false;
  };
  m.valid = () => m.on;
  return m;
}

// The rule. bars: raw 1-minute bars, or prepare()'s result to share the work between cells. ticks: Map of bar time ->
// { buy30, sell30 } for entry "lvn+tick30". Trades carry gross r, cost (R at 1x) and r = gross - cost; a cost of m times
// gives gross - m * cost. windows: every armed touch, whatever the trigger did, with t0..t1 the seconds a trigger may use.
function valentini(bars, { model = "trend", session = "ny", entry = "lvn+aggr", ticks = null } = {}) {
  const P = bars.days ? bars : prepare(bars), { raw, min, k5, vol, c5, days } = P, H = SESSIONS[session], [zone, trig] = entry.split("+");
  const trades = [], windows = [], n = { days: 0, states: 0, legs: 0, locations: 0, touches: 0, triggers: 0, trades: 0 }, skip = {};
  const no = why => { skip[why] = (skip[why] || 0) + 1; };
  days.forEach((day, j) => {
    const ref = day.refs[0], lastDay = j === days.length - 1;
    if (day.n < FULL_DAY && !lastDay) return no("short day"); // the newest day is still running, not short
    if (!ref) return no("no previous day");
    if (ref.contract !== day.contract) return no("roll day");
    let i = day.from; while (i <= day.to && (min[i] >= 1080 || min[i] < H.open)) i++;
    if (i > day.to || min[i] >= H.flat) return no("no session bars");
    n.days++;
    const openT = raw[i][0] - (min[i] - H.open) * 60, sides = [1, -1].map(s => tracker(P, model, s, ref));
    const levels = [ref.hi, ref.lo, ...day.refs.filter(d => d.contract === day.contract).map(d => d.poc)];
    let pos = null, pend = null, losses = 0;
    const exit = (px, t, why) => {
      const { s, entry, stop0, risk, target } = pos, gross = (px - entry) / risk, cost = (COST.in + (COST[why] ?? COST.stop)) / risk, r = gross - cost;
      trades.push({ t: pos.t, date: iso(day.D), side: s, entry: s * entry, stop: s * stop0, risk, target: target == null ? null : s * target, exit: s * px, exitT: t, why, gross, cost, r });
      if (r < 0) losses++;
      pos = null;
    };
    for (; i <= day.to; i++) {
      const b = raw[i];
      if (pend) {
        const p = pend, e = op(p.s, b), risk = e - p.stop; pend = null;
        if (min[i] < H.from || min[i] > H.to) no("outside entry hours");
        else if (!(risk > 0)) no("open past the stop");
        else if (risk < 4 * ROUND_TRIP) no("risk under 4x costs");
        else if (p.target != null && p.target - e < 2 * risk) no("target under 2R");
        else pos = { ...p, entry: e, stop0: p.stop, risk, t: b[0], why: "stop" };
      }
      if (pos) { // stop first, then target; what this bar teaches moves the stop from the next bar on
        const s = pos.s;
        if (min[i] >= H.flat) exit(op(s, b), b[0], "flat");
        else if (lo(s, b) <= pos.stop) exit(Math.min(op(s, b), pos.stop), b[0], pos.why);
        else if (pos.target != null && hi(s, b) >= pos.target) exit(pos.target, b[0], "target");
        else {
          if (hi(s, b) > pos.B && !pos.free) { pos.free = true; pos.stop = pos.entry; pos.why = "breakeven"; }
          if (pos.free && pos.target == null) {
            const k = k5[i], low = Math.min(...[k, k - 1, k - 2].map(x => (s > 0 ? c5.l[x] : -c5.h[x])));
            if (low > pos.stop) { pos.stop = low; pos.why = "trail"; }
          }
        }
      }
      if (min[i] + 1 > H.to) { if (pos) continue; break; } // the next open is past the entry hours
      for (const m of sides) {
        const was = m.on, s = m.s;
        for (let k = k5[i - 1] + 1; k <= k5[i]; k++) if (c5.t[k] >= openT) m.candle(k, i);
        m.bar(i);
        if (m.on && !was) n.states++;
        if (!m.valid()) { m.win = null; continue; }
        if (i <= m.bI) continue;
        if (m.loc === undefined) {
          n.legs++;
          m.loc = null;
          if (m.B - m.A < 1.5 * c5.atr[k5[m.bI]]) no("leg under 1.5 ATR");
          else if ((m.loc = locate(raw, s, m, zone))) n.locations++;
          else no("no low-volume node");
        }
        if (!m.loc) continue;
        if (!m.win && !m.used && lo(s, b) <= m.loc.top) {
          const beyond = levels.map(x => s * x).filter(x => x > m.B), target = model === "reversion" ? s * ref.poc : beyond.length ? Math.min(...beyond) : null;
          const zoneReal = [s * m.loc.bottom, s * m.loc.top].sort((x, y) => x - y);
          m.used = true; n.touches++;
          m.win = { i, low: Infinity, target, out: { t0: b[0], t1: b[0] + 60, date: iso(day.D), side: s, bottom: zoneReal[0], top: zoneReal[1], a: s * m.A, b: s * m.B, aT: raw[m.aI][0], bT: raw[m.bI][0], target: target == null ? null : s * target, trail: target == null } };
          windows.push(m.win.out);
        }
        const w = m.win; if (!w) continue;
        if (i - w.i >= WINDOW || cl(s, b) < m.A) { m.win = null; continue; }
        w.low = Math.min(w.low, lo(s, b)); w.out.t1 = b[0] + 60;
        if (w.fired || !TRIGGERS[trig]({ s, b, bottom: m.loc.bottom, avgVol: (vol[i] - vol[Math.max(0, i - 20)]) / 20, tick: ticks?.get(b[0]) })) continue;
        w.fired = true; n.triggers++; // one trigger a window, taken or not
        if (losses >= MAX_LOSSES) no("3 losses that day");
        else if (pos) no("already in a trade");
        else pend = { s, stop: w.low - 2 * TICK, target: w.target, B: m.B };
      }
    }
    if (pos && !lastDay) exit(cl(pos.s, raw[day.to]), raw[day.to][0], "flat"); // an early close before the flat minute
    else if (pos) no("open at the end of the data");
  });
  n.trades = trades.length;
  return { trades, windows, counts: n, skip };
}

async function load() {
  const years = Array.from({ length: 9 }, (_, k) => [`${2017 + k}-01-01`, `${2017 + k}-12-31`]), out = [];
  const fetchImpl = () => { throw new Error("NASDAQ100 1m bars are not all in data/lse: download them first"); };
  for (const [from, to] of [["2016-12-19", "2016-12-31"], ...years, ["2026-01-01", "2026-12-12"]]) for (const b of await lse.candles("futures", "NASDAQ100", "1m", from, to, { fetchImpl })) out.push(b);
  return out;
}

const r3 = x => (x == null ? null : +x.toFixed(3));
// The account: 0.25% of equity a trade, booked on the day it closes; a day without a trade is a 0.
function account(trades, dates, m = 1) {
  const by = {}, curve = []; let eq = 100000, peak = eq, dd = 0;
  for (const x of trades) (by[x.date] ||= []).push(x.gross - m * x.cost);
  for (const date of dates) { for (const r of by[date] || []) { eq *= 1 + RISK_PCT / 100 * r; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); } curve.push([date, Math.round(eq * 100) / 100]); }
  const ret = curve.map(([, e], k) => e / (k ? curve[k - 1][1] : 100000) - 1), x = S.moments(ret);
  return { totalPct: +((eq / 1000) - 100).toFixed(2), maxDdPct: +(dd * 100).toFixed(2), sharpe: x.sd ? +(x.mean / x.sd * Math.sqrt(252)).toFixed(2) : 0, curve };
}
function metrics(trades, dates, trials) {
  const all = [...trades].sort((a, b) => a.t - b.t), st = S.rowStats(all, { trials }), { older, newer, promising } = Y.verdict(all), half = all.length >> 1;
  const years = {}; for (const x of all) (years[x.date.slice(0, 4)] ||= []).push(x);
  const at = m => { const rs = all.map(x => x.gross - m * x.cost), won = S.sum(rs.filter(r => r > 0)), lost = -S.sum(rs.filter(r => r < 0)), { curve, ...acct } = account(all, dates, m); return { avgR: r3(S.mean(rs)), profitFactor: lost ? +(won / lost).toFixed(2) : null, ...acct }; };
  const tNewer = S.rowStats(all.slice(half)).t;
  return { trades: st.n, winPct: st.n ? +(st.winRate * 100).toFixed(1) : null, avgR: r3(st.mean), grossR: r3(S.mean(all.map(x => x.gross))), t: st.t == null ? null : +st.t.toFixed(2), ci95: st.ci?.map(r3) ?? null, dsr: r3(st.dsr), status: st.status,
    costs: { "0x": at(0), "1x": at(1), "2x": at(2) }, older, newer: { ...newer, tClustered: r3(tNewer) }, promising: promising && tNewer >= 2, byYear: Object.fromEntries(Object.entries(years).map(([y, a]) => [y, Y.stats(a)])) };
}

async function main(dry = process.argv.includes("--dry")) {
  if (!dry) for (const c of CELLS) registry.register({ id: c.id, ...TRIAL });
  const P = prepare(await load()), dates = P.days.filter(d => d.n >= FULL_DAY && d.refs.length).map(d => iso(d.D));
  console.log(`${P.raw.length} bars, ${P.days.length} Globex days (${P.days.filter(d => d.n < FULL_DAY).length} under ${FULL_DAY} bars), ${P.rolls.size} contract rolls`);
  if (dry) { for (const c of CELLS) { const { counts, skip } = valentini(P, c); console.log(c.id, JSON.stringify(counts), JSON.stringify(skip)); } return; }
  const trials = registry.count(), out = { ran: new Date().toISOString(), video: "https://www.youtube.com/watch?v=tvERE-Beu2U", data: `London Strategic Edge NASDAQ100 1m, ${dates[0]} to ${dates.at(-1)}`, trials, rolls: [...P.rolls].map(k => iso(P.days[k].D)), cells: {}, trades: {} };
  const line = (id, m) => console.log(`${id.padEnd(36)} ${String(m.trades).padStart(5)} trades  win ${m.winPct}%  gross ${m.grossR}R  net ${m.avgR}R  t ${m.t}  DSR ${m.dsr}  return ${m.costs["1x"].totalPct}%  max DD ${m.costs["1x"].maxDdPct}%  older ${m.older.avg} newer ${m.newer.avg}  ${m.status}${m.promising ? " PROMISING" : ""}`);
  for (const c of CELLS) {
    const { trades, windows, counts, skip } = valentini(P, c), m = metrics(trades, dates, trials);
    out.cells[c.id] = { ...m, counts, skip, windows: windows.length };
    if (PLAYBOOK.includes(c.id)) out.trades[c.id] = trades;
    registry.record(c.id, { trades: m.trades, avgR: m.avgR, t: m.t, dsr: m.dsr, status: m.status, older: m.older, newer: m.newer, promising: m.promising });
    line(c.id, m);
  }
  const both = PLAYBOOK.flatMap(id => out.trades[id]).sort((a, b) => a.t - b.t);
  out.playbook = { cells: PLAYBOOK, ...metrics(both, dates, trials), curve: account(both, dates).curve };
  line("playbook (both)", out.playbook);
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { valentini, prepare, locate, rollDays, metrics, account, CELLS, PLAYBOOK, TRIAL };
