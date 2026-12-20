// Experiment s: GoldScalper 2.0, the user's specification of Nov 25. Pass mark, signals and tuning rounds
// are in docs/GoldScalper-pass-mark.md, written before this ran. Every tick of the broker's ECN gold.
//   py -3 scripts/gold_ticks_full.py 250 && node --max-old-space-size=8000 scripts/experiments.js s
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const DIR = path.join(process.env.LOCALAPPDATA || "", "trading-desk-ticks", "XAUUSD.ecn");
const TICK = 0.01, COMMISSION = 0, LATENCY = 250, BALANCE = 10000, RISK = 0.0025, DAY_LOSS = 0.02, PER_HOUR = 10, PAUSE = 300e3, WARM = 10, HOLD = 0.3, FROM = "2026-06-24", TO = "2026-11-23";
const DAY = 86400e3, MIN = 60e3, H = 3600e3;
const SIGNALS = {
  breakout: { name: "1. Trend breakout, 5-minute", tf: 5, n: 20, hours: [10, 19] },
  overlap: { name: "2. Overlap breakout, 1-minute", tf: 1, n: 30, hours: [15, 18] },
  pullback: { name: "3. Pullback", tf: 5, n: 20, hours: [9, 20] },
  failed: { name: "4. Failed breakout", tf: 5, n: 20, hours: [3, 22] },
  quiet: { name: "5. Quiet-hours return", tf: 5, n: 2, hours: [1.5, 9] },
};
const ROUND1 = [1.5, 3].flatMap(t => [2 / 3, 1].map(s => ({ t, s, mins: 60 })));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const id = (sig, v) => `${sig}|n ${v.n}, target ${v.t} ATR, stop ${r4(v.s)} of it, ${v.mins} min`;
const iso = t => new Date(t).toISOString().slice(0, 19).replace("T", " ");

// A day's ticks: time in ms, bid, ask.
function loadDay(name) {
  const b = fs.readFileSync(path.join(DIR, `${name}.bin`)), n = b.length / 12, u = new Uint32Array(b.buffer, b.byteOffset, n * 3), f = new Float32Array(b.buffer, b.byteOffset, n * 3), q = { start: Date.parse(`${name}T00:00:00Z`), t: new Uint32Array(n), b: new Float32Array(n), a: new Float32Array(n) };
  for (let i = 0; i < n; i++) { q.t[i] = u[i * 3]; q.b[i] = f[i * 3 + 1]; q.a[i] = f[i * 3 + 2]; }
  return q;
}
// Bid candles of `mins` minutes over all the days: a candle with no tick does not exist.
function candles(days, mins) {
  const out = [], w = mins * MIN;
  for (const q of days) for (let i = 0; i < q.t.length; i++) {
    const s = Math.floor((q.start + q.t[i]) / w) * w, p = q.b[i], c = out.at(-1);
    if (c && c.t === s) { if (p > c.h) c.h = p; if (p < c.l) c.l = p; c.c = p; } else out.push({ t: s, end: s + w, o: p, h: p, l: p, c: p });
  }
  return out;
}
function ema(bars, n) { const k = 2 / (n + 1), out = []; bars.forEach((b, i) => out.push(i ? out[i - 1] + (b.c - out[i - 1]) * k : b.c)); return out; }
function trueRange(bars) { return bars.map((b, i) => (i ? Math.max(b.h, bars[i - 1].c) - Math.min(b.l, bars[i - 1].c) : b.h - b.l)); }
function rolling(x, n) { let s = 0; return x.map((v, i) => { s += v; if (i >= n) s -= x[i - n]; return i >= n - 1 ? s / n : null; }); }
// Everything the signals read. Each value at i uses candles up to i only.
function build(days) {
  const m1 = candles(days, 1), m5 = candles(days, 5), h1 = candles(days, 60), tr = trueRange(m5), emas = new Map();
  return { m1, m5, h1, atr: rolling(tr, 14), atrDay: rolling(tr, 288), h1ema: ema(h1, 50), ema5: n => { if (!emas.has(n)) emas.set(n, ema(m5, n)); return emas.get(n); } };
}
// The last candle of a list that had closed at time t.
function lastClosed(bars, t) { let lo = 0, hi = bars.length; while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m].end <= t) lo = m + 1; else hi = m; } return lo - 1; }
function extremes(bars, i, n) { let hi = -Infinity, lo = Infinity; for (let j = i - n; j < i; j++) { if (bars[j].h > hi) hi = bars[j].h; if (bars[j].l < lo) lo = bars[j].l; } return { hi, lo }; }

// The ONE function that gives the direction: 1 BUY, -1 SELL, 0 NONE, from candles closed by `at`, the time
// the signal candle closed. With a fresh price it also asks whether that price still agrees.
function direction(B, sig, n, at, price) {
  const cfg = SIGNALS[sig], bars = cfg.tf === 1 ? B.m1 : B.m5, i = lastClosed(bars, at), k = cfg.tf === 1 ? lastClosed(B.m5, at) : i, g = lastClosed(B.h1, at), none = { dir: 0 };
  if (i < Math.max(60, n + 1) || k < 288 || g < 50 || bars[i].end !== at) return none;
  const hour = (at % DAY) / H, bar = bars[i], atr = B.atr[k];
  if (hour < cfg.hours[0] || hour >= cfg.hours[1]) return none;
  const trend = Math.sign(B.h1[g].c - B.h1ema[g]), ok = (dir, level, above) => (dir && (price == null || (above ? price > level : price < level)) ? { dir, level, atr, trend, close: bar.c } : none);
  if (sig === "breakout" || sig === "overlap") {
    if (atr < B.atrDay[k]) return none;
    const x = extremes(bars, i, n);
    return bar.c > x.hi && trend > 0 ? ok(1, x.hi, true) : bar.c < x.lo && trend < 0 ? ok(-1, x.lo, false) : none;
  }
  if (sig === "pullback") {
    const e = B.ema5(n), was = Math.sign(bars[i - 1].c - e[i - 1]), now = Math.sign(bar.c - e[i]);
    return trend && now === trend && was === -trend ? ok(trend, e[i], trend > 0) : none;
  }
  if (sig === "failed") {
    const x = extremes(bars, i, n), up = bar.h > x.hi && bar.c < x.hi, down = bar.l < x.lo && bar.c > x.lo;
    return up && !down ? ok(-1, x.hi, false) : down && !up ? ok(1, x.lo, true) : none;
  }
  const e = B.ema5(20)[i];
  return bar.c > e + n * atr ? ok(-1, e, true) : bar.c < e - n * atr ? ok(1, e, false) : none;
}
// The 80th percentile of the spread for each hour of a day, from the 10 days before it.
function spreads(days) {
  const hist = days.map(q => { const h = Array.from({ length: 24 }, () => new Uint32Array(501)); for (let i = 0; i < q.t.length; i++) h[Math.floor(q.t[i] / H)][Math.min(500, Math.round((q.a[i] - q.b[i]) * 100))]++; return h; });
  return days.map((_, d) => (d < WARM ? null : Array.from({ length: 24 }, (_, h) => {
    const sum = new Float64Array(501); let total = 0;
    for (let j = d - WARM; j < d; j++) for (let k = 0; k < 501; k++) { sum[k] += hist[j][h][k]; total += hist[j][h][k]; }
    let c = 0; for (let k = 0; k < 501; k++) { c += sum[k]; if (total && c >= 0.8 * total) return k / 100; }
    return 0;
  })));
}
function tickAt(q, ms) { let lo = 0, hi = q.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (q.t[m] < ms) lo = m + 1; else hi = m; } return lo; }

// One day of one version. Returns its trades, with what the log of the robot would hold.
function day(q, B, p80, sig, v, skipped = {}) {
  const cfg = SIGNALS[sig], bars = cfg.tf === 1 ? B.m1 : B.m5, trades = [], skip = k => { skipped[k] = (skipped[k] || 0) + 1; };
  let free = 0, day$ = 0, losses = 0;
  const entries = [];
  for (let i = lastClosed(bars, q.start) + 1; i < bars.length && bars[i].end <= q.start + DAY; i++) {
    const at = bars[i].end, ms = at - q.start;
    if (ms < free || ms >= 23 * H) continue;
    const signal = direction(B, sig, v.n, at);
    if (!signal.dir) continue;
    if (day$ <= -DAY_LOSS * BALANCE) { skip("daily limit"); continue; }
    while (entries.length && entries[0] <= ms - H) entries.shift();
    if (entries.length >= PER_HOUR) { skip("10 an hour"); continue; }
    const k = tickAt(q, ms);
    if (k >= q.t.length || q.t[k] > ms + MIN) { skip("signal too old"); continue; }
    const spread = q.a[k] - q.b[k], target = v.t * signal.atr, stop = v.s * target;
    if (spread > p80[Math.floor(q.t[k] / H)] + 1e-6) { skip("spread above its 80th percentile"); continue; }
    if (target < 3 * (spread + COMMISSION + 2 * TICK)) { skip("target under 3 times the cost"); continue; }
    const again = direction(B, sig, v.n, at, q.b[k]); // the fresh look right before sending
    if (again.dir !== signal.dir || Math.abs(q.b[k] - signal.close) > target / 4) { skip("price no longer agrees"); continue; }
    const oz = Math.floor(BALANCE * RISK / (stop + spread + 2 * TICK));
    if (oz < 1) { skip("too small to size"); continue; }
    const f = tickAt(q, q.t[k] + LATENCY);
    if (f >= q.t.length) { skip("no fill"); continue; }
    const side = again.dir, px = side > 0 ? q.a[f] + TICK : q.b[f] - TICK, until = q.t[f] + v.mins * MIN;
    let j = f + 1, out = null, why = null;
    for (; j < q.t.length && !why; j++) {
      const quote = side > 0 ? q.b[j] : q.a[j], gain = side * (quote - px);
      if (gain >= target) { out = px + side * target; why = "target"; }
      else if (gain <= -stop) { out = quote; why = "stop"; }
      else if (q.t[j] >= until) { out = quote; why = "time"; }
      else if (q.t[j] >= 23 * H + 50 * MIN) { out = quote; why = "day end"; }
    }
    if (!why) { j = q.t.length; out = side > 0 ? q.b[j - 1] : q.a[j - 1]; why = "last tick"; }
    const x = j - 1, usd = (side * (out - side * TICK - px) - COMMISSION) * oz;
    trades.push({ t: q.start + q.t[f], end: q.start + q.t[x], usd, oz, cost: (spread / 2 + (q.a[x] - q.b[x]) / 2 + 2 * TICK + COMMISSION) * oz, why, bar: at, dir: signal.dir, order: side > 0 ? "BUY" : "SELL", bid: q.b[k], px: r4(px), close: r4(signal.close), level: r4(signal.level), trend: signal.trend, atr: r4(signal.atr) });
    entries.push(q.t[k]); day$ += usd; free = q.t[x];
    losses = usd > 0 ? 0 : losses + 1;
    if (losses >= 2) { free += PAUSE; losses = 0; }
  }
  return trades;
}
function score(byDay) {
  const all = byDay.flat(), win = all.filter(x => x.usd > 0), loss = all.filter(x => x.usd <= 0), sum = l => l.reduce((s, x) => s + x.usd, 0), active = byDay.filter(d => d.length), m = all.length ? S.bootstrapDays(byDay, ds => S.mean(ds.flat().map(x => x.usd))) : { value: null, ci: null };
  return { n: all.length, perDay: r4(all.length / byDay.length), wonShare: r4(win.length / (all.length || 1)), avgWin: r4(S.mean(win.map(x => x.usd))), avgLoss: r4(S.mean(loss.map(x => x.usd))), cost: r4(S.mean(all.map(x => x.cost))), mean: r4(m.value), ci: m.ci?.map(r4) ?? null, total: r4(sum(all)), pf: loss.length ? r4(sum(win) / -sum(loss)) : null, days: active.length, daysUp: active.length ? r4(active.filter(d => sum(d) > 0).length / active.length) : null, oz: r4(S.mean(all.map(x => x.oz))), why: all.reduce((o, x) => ({ ...o, [x.why]: (o[x.why] || 0) + 1 }), {}) };
}
// Each entry against the direction function asked again with every later candle taken away.
function wrong(B, sig, v, trades) {
  let bad = 0;
  for (const x of trades) {
    const cut = { ...B, m1: B.m1.slice(0, lastClosed(B.m1, x.bar) + 1), m5: B.m5.slice(0, lastClosed(B.m5, x.bar) + 1), h1: B.h1.slice(0, lastClosed(B.h1, x.bar) + 1) };
    if (direction(cut, sig, v.n, x.bar, x.bid).dir !== (x.order === "BUY" ? 1 : -1)) bad++;
  }
  return bad;
}
function names(to = TO) { return fs.existsSync(DIR) ? fs.readdirSync(DIR).map(n => n.slice(0, 10)).filter(n => n >= FROM && n <= to).sort() : []; }
function variants() {
  const out = [];
  for (const sig of Object.keys(SIGNALS)) {
    const n = SIGNALS[sig].n, others = sig === "quiet" ? [1.5, 3] : [n / 2, n * 2];
    for (const v of ROUND1) { out.push([sig, { ...v, n }]); for (const m of others) for (const mins of [30, 120]) out.push([sig, { ...v, n: m, mins }]); }
  }
  return out; // every version round 2 may reach, so that all are registered before any runs
}
function run() {
  const list = names(), days = list.map(loadDay), B = build(days), p80 = spreads(days), half = days.length - Math.round(days.length * HOLD), byTrial = {}, rows = {};
  for (const sig of Object.keys(SIGNALS)) {
    const n = SIGNALS[sig].n, tuned = [], tryOne = v => { const d = days.slice(WARM, half).map((q, i) => day(q, B, p80[WARM + i], sig, v)), s = score(d); byTrial[id(sig, v)] = { older: s }; tuned.push({ v, s, d }); return { v, s }; };
    const best = l => l.filter(x => x.s.n >= 100).sort((a, b) => b.s.mean - a.s.mean)[0];
    for (const v of ROUND1) tryOne({ ...v, n });
    const first = best(tuned);
    if (first) for (const m of sig === "quiet" ? [1.5, 3] : [n / 2, n * 2]) for (const mins of [30, 120]) tryOne({ ...first.v, n: m, mins });
    const pick = best(tuned);
    if (!pick) { rows[sig] = { name: SIGNALS[sig].name, pass: false, none: true, tuned: tuned.map(x => ({ id: id(sig, x.v), ...x.s })) }; continue; }
    // The newest 30%, looked at once.
    const skipped = {}, newer = days.slice(half).map((q, i) => day(q, B, p80[half + i], sig, pick.v, skipped)), all = [...pick.d, ...newer], trades = all.flat(), A = score(all), N = score(newer), bad = wrong(B, sig, pick.v, trades);
    const marks = { trades: A.n >= 300, average: A.mean > 0 && A.ci?.[0] > 0, profitFactor: N.pf >= 1.15, days: A.daysUp >= 0.5, direction: bad === 0 };
    rows[sig] = { name: SIGNALS[sig].name, id: id(sig, pick.v), version: pick.v, all: A, newer: N, older: pick.s, wrong: bad, skipped, marks, pass: Object.values(marks).every(Boolean), tuned: tuned.map(x => ({ id: id(sig, x.v), ...x.s })), log: ["BUY", "SELL"].flatMap(o => trades.filter(x => x.order === o).slice(0, 3)).map(x => ({ ...x, t: iso(x.t), end: iso(x.end), bar: iso(x.bar) })) };
    byTrial[id(sig, pick.v)] = { ...byTrial[id(sig, pick.v)], all: A, newer: N, marks, wrong: bad };
  }
  return { byTrial, pass: Object.values(rows).some(r => r.pass), trades: [], summary: { days: days.length, older: half, warm: WARM, from: list[0], cut: list[half], to: list.at(-1), rows } };
}

E.EXPERIMENTS.s = {
  name: "GoldScalper 2.0: five fast signals that must earn three times their cost",
  hypothesis: "One of five fast signals on ECN gold, taken only when the target is at least three times the cost, with a stop no larger than the target, has a positive average trade after all costs.",
  rule: "docs/GoldScalper-pass-mark.md: every tick of XAUUSD.ecn, June 24 to November 23, 2026; fills 1 tick worse and a quarter of a second late; two tuning rounds a signal on the older 70% of the days, the newest 30% looked at once.",
  metric: "Average trade in dollars on a constant $10,000, the day as the independent unit (bootstrap 95% interval); profit factor; share of days won; wrong-direction entries.",
  threshold: "At least 300 trades; average and its interval above 0; profit factor of at least 1.15 on the newest 30%; at least 50% of the days won; no wrong-direction entry.",
  trials: () => variants().map(([sig, v]) => id(sig, v)),
  run() { return names().length ? run() : { skipped: "no ticks: run py -3 scripts/gold_ticks_full.py 250 first" }; },
};
module.exports = { SIGNALS, names, loadDay, build, candles, direction, spreads, day, score, wrong, lastClosed, variants, run };
