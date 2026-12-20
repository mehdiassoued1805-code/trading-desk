// Gold Buttons' exits, replayed: every real round (the trades one press opened, same second and side) on the gold
// demo's own prices, second by second (data/futures/XAUUSD.ecn_1s.bin from scripts/gold_ticks.py), with the
// robot's AUTO exit rules (mt5/GoldButtons.mq5 ExitWhy) and any other exit settings. Results are $ of gold per
// ounce, bid/ask included, so a round's lot does not matter. The money limits (AutoWinMoney, AutoLossMoney) depend
// on the lot and are left out. Read only: it changes no robot; a better setting is a proposal for the user.
const fs = require("node:fs");
const S = require("./stats");

// The robot's settings today (GoldButtons 1.22 inputs), in the exit form's names.
const CURRENT = { give_back: 0.6, stall_sec: 20, stop_move: 2, cap_move: 3, minutes: 5 };
const RANGE = { give_back: [0.05, 5], stall_sec: [0, 600], stop_move: [0.2, 20], cap_move: [0.2, 30], minutes: [0, 240] };
const SCHEMA = { type: "object", additionalProperties: false, required: ["variants"], properties: {
  variants: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", additionalProperties: false, required: ["why", ...Object.keys(RANGE)],
    properties: { why: { type: "string" }, give_back: { type: "number" }, stall_sec: { type: "integer" }, stop_move: { type: "number" }, cap_move: { type: "number" }, minutes: { type: "integer" } } } } } };

// The trust boundary: a variant is used only with every setting a number inside its range.
function check(v) {
  const x = {};
  for (const [k, [lo, hi]] of Object.entries(RANGE)) { const n = +v?.[k]; if (!Number.isFinite(n) || n < lo || n > hi) return { ok: false, why: `${k} must be ${lo}-${hi}` }; x[k] = k === "stall_sec" || k === "minutes" ? Math.round(n) : +n.toFixed(2); }
  return { ok: true, exits: x };
}
const key = x => Object.keys(RANGE).map(k => `${k} ${x[k]}`).join(", ");

// rows of [server time uint32, bid float32, ask float32]; off: the server clock's lead over UTC in seconds.
function ticks(file, off = 0) {
  const buf = fs.readFileSync(file), n = Math.floor(buf.length / 12), t = new Float64Array(n), b = new Float64Array(n), a = new Float64Array(n);
  for (let i = 0; i < n; i++) { t[i] = buf.readUInt32LE(i * 12) - off; b[i] = buf.readFloatLE(i * 12 + 4); a[i] = buf.readFloatLE(i * 12 + 8); }
  return { t, b, a, n };
}
const at = (T, s) => { let lo = 0, hi = T.n; while (lo < hi) { const m = (lo + hi) >> 1; if (T.t[m] < s) lo = m + 1; else hi = m; } return lo; }; // first second >= s

// Trades opened in the same second on the same side are one press: one round.
function rounds(trades) {
  const by = new Map();
  for (const t of trades) { const k = `${t.t}|${t.side}`; const r = by.get(k) || { t: t.t, out: t.out, side: t.side, trades: 0, money: 0 }; r.trades++; r.money += t.money; r.out = Math.max(r.out, t.out); by.set(k, r); }
  return [...by.values()].sort((a, b) => a.t - b.t);
}

// One round with these exits: the move in $ of gold at the exit, and which rule closed it. null when prices are missing.
function replay(T, r, x, maxSec = 14400) {
  let i = at(T, r.t);
  if (i >= T.n || T.t[i] - r.t > 5) return null;
  const px = r.side > 0 ? T.a[i] : T.b[i], t0 = T.t[i];
  let best = null, peakAt = t0;
  for (; i < T.n && T.t[i] - t0 <= maxSec; i++) {
    if (i && T.t[i] - T.t[i - 1] > 3600) return null; // a weekend or a gap: no honest price path
    const gain = r.side * ((r.side > 0 ? T.b[i] : T.a[i]) - px), now = T.t[i];
    if (best == null || gain > best) { best = gain; peakAt = now; }
    const why = gain <= -x.stop_move ? "loss limit" : gain >= x.cap_move ? "win cap" : gain <= best - x.give_back ? (best > 0 ? "gave back" : "wrong way")
      : x.stall_sec > 0 && best > 0 && now - peakAt >= x.stall_sec ? "stalled" : x.minutes > 0 && now - t0 >= x.minutes * 60 ? "time" : "";
    if (why) return { gain, why, sec: now - t0 };
  }
  return null;
}
// The round's move second by second for its first `sec` seconds, from its entry price.
function path(T, r, sec) {
  let i = at(T, r.t); const out = [];
  if (i >= T.n || T.t[i] - r.t > 5) return out;
  const px = r.side > 0 ? T.a[i] : T.b[i], t0 = T.t[i];
  for (; i < T.n && T.t[i] - t0 <= sec; i++) out.push(r.side * ((r.side > 0 ? T.b[i] : T.a[i]) - px));
  return out;
}
// What the round really did: the move from its open to its close on the same prices.
function actual(T, r) {
  const i = at(T, r.t), j = at(T, r.out);
  if (i >= T.n || j >= T.n || T.t[i] - r.t > 5 || T.t[j] - r.out > 5) return null;
  return { gain: r.side * ((r.side > 0 ? T.b[j] : T.a[j]) - (r.side > 0 ? T.a[i] : T.b[i])), sec: r.out - r.t };
}

const r3 = v => (v == null || !Number.isFinite(v) ? null : +v.toFixed(3));
const day = s => new Date(s * 1000).toISOString().slice(0, 10);
function summary(rows) {
  const g = rows.map(x => x.gain), losers = rows.filter(x => x.gain < 0), why = {};
  for (const x of rows) { const w = (why[x.why || "?"] ||= { rounds: 0, sum: 0 }); w.rounds++; w.sum += x.gain; }
  for (const w of Object.values(why)) { w.mean = r3(w.sum / w.rounds); delete w.sum; }
  return { rounds: rows.length, mean: r3(S.mean(g)), win: Math.round(rows.filter(x => x.gain > 0).length / (rows.length || 1) * 100), losers: losers.length, lossMean: r3(S.mean(losers.map(x => x.gain))), avgSec: Math.round(S.mean(rows.map(x => x.sec))), byExit: why };
}
// One exit setting against the current one on the same rounds: the paired difference a round, days as the unit.
function compare(T, R, x, base) {
  const rows = [], diffs = [], days = [];
  for (const r of R) { const v = replay(T, r, x), b = base.get(r); if (!v || !b) continue; rows.push(v); diffs.push(v.gain - b.gain); days.push(day(r.t)); }
  const h = Math.floor(diffs.length / 2), m = S.mean(diffs), se = S.clusterSe(diffs, days), t = se ? m / se : 0;
  return { exits: x, ...summary(rows), better: r3(m), t: r3(t), p: r3(2 * (1 - S.normCdf(Math.abs(t)))), olderBetter: r3(S.mean(diffs.slice(0, h))), newerBetter: r3(S.mean(diffs.slice(h))), days: new Set(days).size };
}

module.exports = { CURRENT, RANGE, SCHEMA, check, key, ticks, rounds, replay, path, actual, summary, compare };
