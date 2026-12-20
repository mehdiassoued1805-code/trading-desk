// Statistics for the evidence gate. Pure functions, no files.
//   rowStats   one scoreboard row from a list of { r, date } (r already net of costs)
//   dsr        Deflated Sharpe Ratio (Bailey & Lopez de Prado 2014)
//   cscv       Probability of Backtest Overfitting by combinatorially symmetric CV
//   cpcv       a fixed rule's result on every combination of held-out day blocks
// Trades on one day share the market's move, so standard errors and the bootstrap
// cluster by date: fifteen breakouts at 09:40 are not fifteen independent trades.
const { TD } = require("./deskrun");

const sum = a => a.reduce((s, x) => s + x, 0);
const mean = a => (a.length ? sum(a) / a.length : null);
const EULER = 0.5772156649;

// Abramowitz & Stegun 7.1.26, error below 1.5e-7.
function normCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2), x = Math.abs(z) / Math.SQRT2;
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}
// Acklam's inverse normal, relative error below 1.2e-9.
function normInv(p) {
  if (!(p > 0 && p < 1)) throw new Error(`normInv needs 0 < p < 1, got ${p}`);
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - 0.02425) return -normInv(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function moments(x) {
  const n = x.length, m = mean(x);
  if (n < 2) return { n, mean: m, sd: null, skew: 0, kurt: 3 };
  const v = sum(x.map(v => (v - m) ** 2)) / (n - 1), sd = Math.sqrt(v), pv = v * (n - 1) / n;
  return { n, mean: m, sd, skew: pv ? sum(x.map(v => (v - m) ** 3)) / n / pv ** 1.5 : 0, kurt: pv ? sum(x.map(v => (v - m) ** 4)) / n / pv ** 2 : 3 };
}

const groups = (x, keys) => { const g = {}; x.forEach((v, i) => (g[keys[i]] ||= []).push(v)); return Object.values(g); };
// Standard error of the mean with whole days as the independent unit.
function clusterSe(x, keys) {
  const n = x.length, m = mean(x), g = groups(x, keys);
  if (g.length < 2) return null;
  return Math.sqrt(g.length / (g.length - 1) * sum(g.map(d => sum(d.map(v => v - m)) ** 2))) / n;
}
// 95% interval of the mean: resample whole days, seeded so a rerun gives the same numbers.
function bootstrapCi(x, keys, { B = 2000, seed = 19 } = {}) {
  const g = groups(x, keys), rand = TD.rng(seed), out = [];
  if (g.length < 2) return null;
  for (let b = 0; b < B; b++) {
    let s = 0, n = 0;
    for (let k = 0; k < g.length; k++) { const d = g[Math.floor(rand() * g.length)]; s += sum(d); n += d.length; }
    out.push(s / n);
  }
  out.sort((p, q) => p - q);
  return [out[Math.floor(0.025 * B)], out[Math.ceil(0.975 * B) - 1]];
}
// The same for any statistic of whole days, such as the gap between two versions of a
// book: days is one item per day, stat(days) the number. Returns { value, ci }.
function bootstrapDays(days, stat, { B = 2000, seed = 19 } = {}) {
  const rand = TD.rng(seed), out = [];
  if (days.length < 2) return { value: days.length ? stat(days) : null, ci: null };
  for (let b = 0; b < B; b++) { const v = stat(days.map(() => days[Math.floor(rand() * days.length)])); if (Number.isFinite(v)) out.push(v); }
  out.sort((p, q) => p - q);
  return { value: stat(days), ci: out.length ? [out[Math.floor(0.025 * out.length)], out[Math.ceil(0.975 * out.length) - 1]] : null };
}
// Largest fall of the running total from its peak, in the same unit as x.
function maxDrawdown(x) {
  let run = 0, peak = 0, dd = 0;
  for (const v of x) { run += v; peak = Math.max(peak, run); dd = Math.max(dd, peak - run); }
  return dd;
}

// The best z-score expected from N tries that all have no edge.
const expMaxZ = N => (N > 1 ? (1 - EULER) * normInv(1 - 1 / N) + EULER * normInv(1 - 1 / (N * Math.E)) : 0);
// Probability the true Sharpe ratio is above zero after allowing for `trials` tries.
// sr is per trade (mean / sd); n is the number of independent observations. Under
// "no edge anywhere", a Sharpe estimate from n observations has variance 1/(n-1).
function dsr({ sr, n, skew = 0, kurt = 3, trials = 1 }) {
  if (!(n > 2) || !Number.isFinite(sr)) return null;
  const den = Math.sqrt(Math.max(1e-9, 1 - skew * sr + (kurt - 1) / 4 * sr * sr));
  return normCdf((sr * Math.sqrt(n - 1) - expMaxZ(trials)) / den);
}

const GATE = { passN: 300, passT: 3, passDsr: 0.95, failN: 150 };
// One scoreboard row. trades: [{ r, date }] oldest first; r is net of costs.
function rowStats(trades, { trials = 1 } = {}) {
  const x = trades.map(t => t.r), keys = trades.map(t => t.date), m = moments(x), n = m.n;
  if (!n) return { n: 0, status: "COLLECTING", needed: GATE.passN };
  const seNaive = m.sd != null ? m.sd / Math.sqrt(n) : null, se = clusterSe(x, keys) ?? seNaive;
  const deff = se && seNaive ? Math.max(1, (se / seNaive) ** 2) : 1, nEff = n / deff;
  const t = se ? m.mean / se : null, sr = m.sd ? m.mean / m.sd : null;
  const d = sr == null ? null : dsr({ sr, n: nEff, skew: m.skew, kurt: m.kurt, trials });
  let needed = null; // trades still to collect before this row could pass, at today's mean and spread
  if (m.mean > 0 && sr) {
    const den = Math.sqrt(Math.max(1e-9, 1 - m.skew * sr + (m.kurt - 1) / 4 * sr * sr));
    const forT = (GATE.passT / sr) ** 2 * deff, forDsr = (((expMaxZ(trials) + normInv(GATE.passDsr) * den) / sr) ** 2 + 1) * deff;
    needed = Math.max(0, Math.ceil(Math.max(GATE.passN, forT, forDsr)) - n);
  } else if (n < GATE.failN) needed = GATE.failN - n; // to a FAIL verdict
  const status = n >= GATE.passN && m.mean > 0 && t >= GATE.passT && d >= GATE.passDsr ? "PASS" : n >= GATE.failN && m.mean <= 0 ? "FAIL" : "COLLECTING";
  return { n, days: new Set(keys).size, winRate: x.filter(v => v > 0).length / n, mean: m.mean, sd: m.sd, t, ci: bootstrapCi(x, keys), maxDd: maxDrawdown(x), dsr: d, deff, trials, needed, status };
}

function combos(n, k) {
  const out = [], pick = (start, cur) => { if (cur.length === k) return out.push(cur); for (let i = start; i < n; i++) pick(i + 1, [...cur, i]); };
  pick(0, []);
  return out;
}
// days: sorted date list. Returns S blocks of consecutive dates.
const blocksOf = (days, S) => Array.from({ length: S }, (_, b) => days.slice(Math.floor(b * days.length / S), Math.floor((b + 1) * days.length / S)));
const cell = (perDay, ds) => { let s = 0, n = 0; for (const d of ds) { const v = perDay[d]; if (v) { s += v.sum; n += v.n; } } return n ? s / n : null; };

// Probability of Backtest Overfitting. variants: { id: { date: { sum, n } } }.
// Every way of choosing half the blocks as "in sample": pick the best variant there,
// then see where it ranks on the other half. PBO is how often it lands in the bottom half.
function cscv(variants, days, S = 8) {
  const ids = Object.keys(variants), bl = blocksOf(days, S), all = [...Array(S).keys()];
  let below = 0, splits = 0; const oos = [];
  for (const is of combos(S, S / 2)) {
    const out = all.filter(b => !is.includes(b)), dIn = is.flatMap(b => bl[b]), dOut = out.flatMap(b => bl[b]);
    const inS = ids.map(id => cell(variants[id], dIn)), outS = ids.map(id => cell(variants[id], dOut));
    const ok = ids.map((_, i) => i).filter(i => inS[i] != null && outS[i] != null);
    if (ok.length < 2) continue;
    const best = ok.reduce((p, i) => (inS[i] > inS[p] ? i : p), ok[0]);
    const rank = ok.filter(i => outS[i] <= outS[best]).length / (ok.length + 1); // 0..1, high is good
    splits++; if (rank <= 0.5) below++; oos.push(outS[best]);
  }
  oos.sort((p, q) => p - q);
  return splits ? { variants: ids.length, blocks: S, splits, pbo: below / splits, oosMedian: oos[Math.floor(oos.length / 2)], oosNegative: oos.filter(v => v < 0).length / oos.length } : null;
}

// A rule with nothing fitted, measured on every combination of k held-out blocks.
// Day trades are flat by the close, so blocks of whole days share no trade.
function cpcv(perDay, days, S = 8, k = 2) {
  const bl = blocksOf(days, S), folds = combos(S, k).map(c => cell(perDay, c.flatMap(b => bl[b]))).filter(v => v != null).sort((p, q) => p - q);
  return folds.length ? { folds: folds.length, positive: folds.filter(v => v > 0).length / folds.length, min: folds[0], median: folds[Math.floor(folds.length / 2)], max: folds.at(-1) } : null;
}
// trades [{ r, date }] -> { date: { sum, n } }
const byDay = trades => { const o = {}; for (const t of trades) { const d = (o[t.date] ||= { sum: 0, n: 0 }); d.sum += t.r; d.n++; } return o; };

module.exports = { GATE, sum, mean, normCdf, normInv, moments, clusterSe, bootstrapCi, bootstrapDays, maxDrawdown, expMaxZ, dsr, rowStats, combos, blocksOf, cscv, cpcv, byDay };
