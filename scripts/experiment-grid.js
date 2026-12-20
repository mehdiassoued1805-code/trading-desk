// Experiment k: the TikTok gold grid robot (rules in lib/gridbook.js), replayed on one-minute
// gold futures bars: a new $20 account every ten minutes, until it is wiped or ten times up.
//   node scripts/experiment-grid.js --fetch    add the last month of 1-minute GC=F bars (Yahoo)
//   node scripts/experiments.js k
// In a game without an edge and without costs, every dollar put in gives one dollar back on
// average, however it is sized (1 chance in 10 to make ten times the money). So the test is the
// average given back for each dollar. Selling instead of buying is the same robot mirrored: if
// both lose, the direction is not the reason.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const G = require("./lib/gridbook");
const { writeJson } = require("./lib/store");
const FILE = path.join(__dirname, "..", "data", "futures", "GC_1m.json");
const EVERY = 10; // minutes between new accounts
const VARIANTS = [1.5, 3, 6].flatMap(wipe => [1, -1].map(side => ({ id: `${side > 0 ? "buy" : "sell"}|wiped by $${wipe}`, rules: { wipe, side } })));
const r3 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);

// One account from bar i on. bars: [t, o, h, l, c]. worst: the bar's bad end comes first (true)
// or its good end (false); the truth is between the two.
function attempt(bars, i, rules, worst) {
  const A = G.fresh(rules), side = A.rules.side;
  let last = bars[i][1], end = null, j = i;
  for (; j < bars.length && !end; j++) {
    const [, o, h, l, c] = bars[j], seq = (side > 0) === worst ? [l, h, c] : [h, l, c];
    let done = G.move(A, last, o); last = o; // a gap between two bars ends a round at its level at best
    if (done === "wiped" || done === "won") { end = done; break; }
    G.add(A, o); done = G.tick(A, o);
    if (done === "wiped") { end = done; break; }
    for (const p of seq) { done = G.move(A, last, p); last = p; if (done === "wiped" || done === "won") { end = done; break; } }
  }
  const back = end === "wiped" ? 0 : end ? A.balance : G.equity(A, last);
  return { date: new Date(bars[i][0] * 1000).toISOString().slice(0, 10), end: end || "open", back, best: A.best, rounds: A.rounds, minutes: (bars[Math.min(j, bars.length - 1)][0] - bars[i][0]) / 60 };
}
function score(bars, rules, worst) {
  const l = []; for (let i = 0; i < bars.length - 1; i += EVERY) l.push(attempt(bars, i, rules, worst));
  const by = {}; for (const a of l) (by[a.date] ||= []).push(a);
  const start = { ...G.RULES, ...rules }.start, back = S.bootstrapDays(Object.values(by), ds => { const all = ds.flat(); return S.mean(all.map(a => a.back)) / start; });
  const share = f => r3(l.filter(f).length / l.length), mins = l.filter(a => a.end === "wiped").map(a => a.minutes).sort((a, b) => a - b);
  return { n: l.length, days: Object.keys(by).length, wiped: share(a => a.end === "wiped"), won: share(a => a.end === "won"), open: share(a => a.end === "open"), doubled: share(a => a.best >= 2 * start),
    perDollar: r3(back.value), ci: back.ci?.map(r3) ?? null, medianMinutes: mins.length ? Math.round(mins[mins.length >> 1]) : null, best: Math.round(Math.max(...l.map(a => a.best))) };
}
function run(trials, bars) {
  const byTrial = {}, rows = {};
  for (const v of VARIANTS) {
    const worst = score(bars, v.rules, true), kind = score(bars, v.rules, false);
    byTrial[v.id] = rows[v.id] = { worst, kind, pass: worst.ci?.[0] > 1 };
  }
  const free = { worst: score(bars, { spread: 0 }, true), kind: score(bars, { spread: 0 }, false) }; // no spread: what the robot's shape gives by itself
  const day = t => new Date(t * 1000).toISOString().slice(0, 10);
  return { byTrial, pass: Object.values(rows).some(r => r.pass), trades: [], summary: { bars: bars.length, from: day(bars[0][0]), to: day(bars.at(-1)[0]), open: bars[0][1], close: bars.at(-1)[4], rows, free } };
}

E.EXPERIMENTS.k = {
  name: "The TikTok gold grid robot: many buys, no stop loss, all the money each round",
  hypothesis: "The robot in the video gives back more than it is given: buying gold again and again with the whole account and closing the round at 1.5 times the balance has a positive expected result after a realistic spread.",
  rule: "One-minute GC=F bars. A new $20 account every 10 minutes. Each round: one buy a minute, up to 8 (whole ounces, at least 1), sized so that with all of them open a move of $1.5, $3 or $6 against empties the account; no stop; close all at an open profit of 1.5 times the balance; wiped at zero. An account ends wiped or at 10 times its start; accounts still open at the end of the data count at their equity. Spread $0.20 an ounce (assumed). Each size bought and, mirrored, sold. The path inside a bar is taken both ways: the bad end first, and the good end first.",
  metric: "Average dollars given back for each dollar put in, with the day as the independent unit (bootstrap 95% interval). A game without an edge gives 1.",
  threshold: "Pass only if the interval is above 1 with the bad end of each bar first. A pass earns a longer paper run, not real money.",
  trials: () => VARIANTS.map(v => v.id),
  run(trials) {
    if (!fs.existsSync(FILE)) return { skipped: "no one-minute gold bars: run node scripts/experiment-grid.js --fetch first" };
    return run(trials, JSON.parse(fs.readFileSync(FILE, "utf8")).bars);
  },
};

// Yahoo keeps 30 days of one-minute bars: each run adds what is new to what is saved.
async function fetchBars() {
  const have = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")).bars : [], by = new Map(have.map(b => [b[0], b])), now = Math.floor(Date.now() / 1000);
  for (const back of [21, 14, 7, 0]) {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&period1=${now - (back + 7) * 86400}&period2=${now - back * 86400}`, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${r.status} from Yahoo`);
    const x = (await r.json()).chart.result[0], q = x.indicators.quote[0];
    x.timestamp.forEach((t, i) => { const b = [t, q.open[i], q.high[i], q.low[i], q.close[i]]; if (t % 60 === 0 && b.every(Number.isFinite)) by.set(t, b); }); // off-minute rows are the live last price, not a bar
    await new Promise(f => setTimeout(f, 1200));
  }
  const bars = [...by.values()].sort((a, b) => a[0] - b[0]);
  writeJson(FILE, { symbol: "GC=F", source: "Yahoo Finance chart API, 1-minute bars, unofficial", fetched: new Date().toISOString(), format: ["t", "o", "h", "l", "c"], bars }, 0);
  return bars;
}

module.exports = { attempt, score, run, VARIANTS };
if (require.main === module && process.argv.includes("--fetch")) fetchBars().then(b => console.log(`${b.length} one-minute gold bars, ${new Date(b[0][0] * 1000).toISOString()} to ${new Date(b.at(-1)[0] * 1000).toISOString()}`));
