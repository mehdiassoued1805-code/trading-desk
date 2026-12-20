// Experiment q: the one idea of experiment p that made money in both of its halves (buy when an hour
// closes above the last 100 hours, sell below them, out on a close 2 ATR back from the best), on years
// it has not seen: the demo broker's hourly gold before November 20, 2023. It was noticed after looking
// at 52 variants, so those years are its exam. Same code as p.
//   py -3 scripts/gold_ticks.py old && node scripts/experiments.js q
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const C = require("./experiment-cost");
const FILE = path.join(__dirname, "..", "data", "futures", "XAUUSD_H1_old.json");
const SPREAD = 0.3, SWAP = { long: -0.63, short: 0, per: 3567 }; // today's overnight cost as a share of the price; nothing paid to sellers
const V = (tf, len, k) => ({ tf, kind: "breakout", len, k, way: 1, id: `the ${tf / 60}-hour breakout of ${len} bars|out ${k} ATR back` });
const MAIN = V(60, 100, 2);
// Only MAIN can pass. The rest are its neighbours: luck is a spike, something real is a plateau.
const VARIANTS = [MAIN, V(60, 100, 1.5), V(60, 100, 3), V(60, 50, 2), V(60, 200, 2), V(240, 20, 2), V(240, 100, 2), { ...MAIN, way: -1, id: "the mirror of the first" }];
const r4 = x => Math.round(x * 10000) / 10000;

// The money of an account that risks this share of itself on each round, and its deepest fall.
function grow(rounds, risk, start = 20) {
  let b = start, top = start, dip = 0;
  for (const x of rounds) { b *= Math.max(0, 1 + risk * x.r); top = Math.max(top, b); dip = Math.max(dip, 1 - b / top); }
  return { end: Math.round(b * 100) / 100, dip: r4(dip) };
}
function run(bars, newer) {
  const rows = {}, all = {}, days = new Set(bars.map(b => Math.floor(b[0] / 86400))).size;
  for (const v of VARIANTS) { all[v.id] = C.slow(C.resample(bars, v.tf), v, SWAP, SPREAD); rows[v.id] = C.score(all[v.id], 7, days); }
  const years = {}; for (const x of all[MAIN.id]) (years[new Date(x.t * 1000).getUTCFullYear()] ||= []).push(x.r);
  const seen = newer ? C.slow(C.resample(newer, 60), MAIN, SWAP, SPREAD) : [];
  return { byTrial: rows, pass: rows[MAIN.id].ci?.[0] > 0, trades: [], summary: { main: MAIN.id, bars: bars.length, from: new Date(bars[0][0] * 1000).toISOString().slice(0, 10), to: new Date(bars.at(-1)[0] * 1000).toISOString().slice(0, 10), rows,
    years: Object.fromEntries(Object.entries(years).map(([y, r]) => [y, { n: r.length, sum: r4(r.reduce((a, b) => a + b, 0)), mean: r4(S.mean(r)) }])),
    grow: Object.fromEntries([0.01, 0.02, 0.05].map(g => [g, { old: grow(all[MAIN.id], g), seen: grow(seen, g) }])) } };
}

E.EXPERIMENTS.q = {
  name: "The hourly gold breakout on years it has not seen",
  hypothesis: "Buying gold when an hour closes above its last 100 hours, selling below them, and leaving on a close 2 ATR back from the best, has a positive average round after costs on the years before the data it was noticed in.",
  rule: "The demo broker's hourly XAUUSD bars from 2010 to November 19, 2023. Entry at the next hour's open, $0.30 spread, today's overnight cost for buyers as a share of the price, nothing paid to sellers, one round at a time. ATR of 100 bars.",
  metric: "Average round in units of the distance risked, with the week as the independent unit (bootstrap 95% interval).",
  threshold: "Pass only if the 1-hour breakout of 100 bars, out 2 ATR back, has an interval above 0. The neighbours and the mirror cannot pass.",
  trials: () => VARIANTS.map(v => v.id),
  run() {
    if (!fs.existsSync(FILE)) return { skipped: "no old gold bars: run py -3 scripts/gold_ticks.py old first" };
    const m15 = path.join(path.dirname(FILE), "XAUUSD_M15.json");
    return run(JSON.parse(fs.readFileSync(FILE, "utf8")).bars, fs.existsSync(m15) ? JSON.parse(fs.readFileSync(m15, "utf8")).bars : null);
  },
};
module.exports = { grow, run, MAIN, VARIANTS };
