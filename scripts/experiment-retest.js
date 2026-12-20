// Experiment t: signal 2 of GoldScalper (experiment s), unchanged, on days that did not exist when it was
// chosen. Rules in docs/GoldScalper-retest.md. Until its window is over it gives the number of trades only.
//   py -3 scripts/gold_ticks_full.py 110 && node --max-old-space-size=8000 scripts/experiments.js t
const E = require("./experiments");
const X = require("./experiment-scalper");
const SIG = "overlap", VERSION = { t: 1.5, s: 1, mins: 60, n: 30 }, NEW = "2026-11-24", EARLIEST = "2027-01-29", NEED = 300, HOLIDAYS = ["2026-12-25", "2027-01-01"];
const ID = "signal 2 unchanged|new days from 2026-11-24";

// Whether the window is over: the index of its last day, or why it is not. `counts` is trades a day.
function windowEnd(names, counts) {
  const have = new Set(names), last = names.at(-1);
  for (let t = Date.parse(NEW); t <= Date.parse(last); t += 86400e3) {
    const d = new Date(t).toISOString().slice(0, 10), w = new Date(t).getUTCDay();
    if (w > 0 && w < 6 && !have.has(d) && !HOLIDAYS.includes(d)) return { wait: `the ticks of ${d} are missing: run py -3 scripts/gold_ticks_full.py 110` };
  }
  let n = 0;
  for (let i = 0; i < names.length; i++) { n += counts[i]; if (names[i] >= EARLIEST && n >= NEED) return { end: i }; }
  return { wait: `${n} of ${NEED} trades by ${last}; not looked at before ${EARLIEST} and ${NEED} trades` };
}
function run() {
  const list = X.names("9999"), fresh = list.findIndex(d => d >= NEW);
  if (fresh < 0) return { skipped: `no new days yet (from ${NEW})` };
  const days = list.map(X.loadDay), B = X.build(days), p80 = X.spreads(days), byDay = days.map((q, i) => (p80[i] ? X.day(q, B, p80[i], SIG, VERSION) : [])), w = windowEnd(list, byDay.map(d => d.length));
  if (w.wait) return { skipped: w.wait };
  const warm = p80.findIndex(Boolean), all = byDay.slice(warm, w.end + 1), newer = byDay.slice(fresh, w.end + 1), old = byDay.slice(warm, fresh), A = X.score(all), N = X.score(newer), wrong = X.wrong(B, SIG, VERSION, all.flat());
  const marks = { trades: A.n >= NEED, average: A.mean > 0 && A.ci?.[0] > 0, profitFactor: N.pf >= 1.15, days: A.daysUp >= 0.5, direction: wrong === 0 }, pass = Object.values(marks).every(Boolean);
  return { byTrial: { [ID]: { all: A, newer: N, wrong, marks } }, pass, trades: [], summary: { from: list[warm], fresh: list[fresh], to: list[w.end], all: A, newer: N, old: X.score(old), wrong, marks } };
}

E.EXPERIMENTS.t = {
  name: "GoldScalper signal 2, unchanged, on new days",
  hypothesis: "The overlap breakout that made money in both parts of experiment s without passing has a positive average trade after all costs when days that did not exist then are added.",
  rule: "docs/GoldScalper-retest.md: the same version and code as in experiment s, new days from November 24, 2026, looked at once, on the first day from January 29, 2027 with 300 trades or more, old and new.",
  metric: "Average trade in dollars on a constant $10,000, the day as the independent unit (bootstrap 95% interval); profit factor of the new days; share of days won; wrong-direction entries.",
  threshold: "At least 300 trades; average and its interval above 0; profit factor of at least 1.15 on the new days; at least 50% of the days won; no wrong-direction entry.",
  trials: () => [ID],
  run,
};
module.exports = { windowEnd, VERSION, SIG };
