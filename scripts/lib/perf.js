// Performance of a daily return series, shared by the research scripts (research-lse-strategy.js, research-lse-futures.js).
//   stats(returns) -> { days, sharpe, annReturn, annVol, maxDD, total }   (Sharpe annualised with 252 days, risk-free 0)
//   bootGap(a, b) -> P(Sharpe of a minus Sharpe of b > 0) and its 95% interval, stationary block bootstrap on paired days
const mean = a => a.reduce((s, x) => s + x, 0) / a.length, sd = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const sharpe = a => (sd(a) ? (mean(a) / sd(a)) * Math.sqrt(252) : 0);
function stats(a) {
  let eq = 1, peak = 1, dd = 0; for (const r of a) { eq *= 1 + r; peak = Math.max(peak, eq); dd = Math.min(dd, eq / peak - 1); }
  const yrs = a.length / 252;
  return { days: a.length, sharpe: +sharpe(a).toFixed(2), annReturn: +((eq ** (1 / yrs) - 1) * 100).toFixed(1), annVol: +(sd(a) * Math.sqrt(252) * 100).toFixed(1), maxDD: +(dd * 100).toFixed(1), total: +((eq - 1) * 100).toFixed(1) };
}
const rng = seed => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// Stationary block bootstrap (Politis and Romano) of the Sharpe gap on paired days.
function bootGap(a, b, { reps = 5000, block = 10, seed = 42 } = {}) {
  const r = rng(seed), n = a.length, gaps = [];
  for (let i = 0; i < reps; i++) {
    const x = [], y = []; let j = Math.floor(r() * n);
    for (let t = 0; t < n; t++) { if (t && r() < 1 / block) j = Math.floor(r() * n); else if (t) j = (j + 1) % n; x.push(a[j]); y.push(b[j]); }
    gaps.push(sharpe(x) - sharpe(y));
  }
  gaps.sort((p, q) => p - q);
  return { pAbove0: +(gaps.filter(g => g > 0).length / reps).toFixed(3), ci95: [+gaps[Math.floor(reps * 0.025)].toFixed(2), +gaps[Math.floor(reps * 0.975)].toFixed(2)] };
}
module.exports = { mean, sd, sharpe, stats, rng, bootGap };
