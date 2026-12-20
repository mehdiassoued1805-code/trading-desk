// Phase 2: the "ready or not" scoreboard. One row per setup x market x session x kind of
// book, from saved forward trades net of costs. Writes data/scoreboard.json and the vault
// note Trading Desk/Scoreboard.md. Runs after each official daily run (vault-notes.js).
//   PASS        300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more
//   FAIL        150+ trades and a net mean of 0 or less
//   COLLECTING  everything else
// Nothing is called an edge unless it is PASS.
//   node scripts/scoreboard.js          rebuild from the saved files
//   node scripts/scoreboard.js --daily  refresh Hyperliquid costs first, then Costs, Scoreboard and Recommendations
const fs = require("node:fs");
const path = require("node:path");
const { loadTrades, judged, LIVE_KINDS } = require("./lib/tradelog");
const FROM = require("./lib/deskrun").TD.PRACTICE.applied.from;
const { net, loadHl } = require("./lib/costs");
const { rowStats, moments, expMaxZ, normInv, GATE } = require("./lib/stats");
const registry = require("./registry");
const { writeJson } = require("./lib/store");
const ROOT = path.join(__dirname, "..");
const VAULT = path.join(ROOT, "vault", "Trading Desk");
const r2 = x => (x == null ? null : Math.round(x * 100) / 100);

const KIND = { official: "official account", mirror: "mirror book", gradeA: "Grade A book", practice: "practice book", focus: "focus book", hl: "Hyperliquid book", btc: "BTC bot" };
const MARKET = { us: "US stocks", europe: "Europe stocks", asia: "Asia stocks", hl: "Hyperliquid perps", crypto: "Bitcoin" };
const keyOf = t => `${t.kind}|${t.market}|${t.session}|${t.setup}`;

// trades: net trades from costs.net(). trials: how many tries the evidence must allow for.
function build(trades, trials) {
  const by = {};
  for (const t of trades) (by[keyOf(t)] ||= []).push(t);
  const rows = Object.entries(by).map(([key, l]) => {
    l.sort((a, b) => (a.date + (a.entrySec ?? a.entryMin ?? 0)).localeCompare(b.date + (b.entrySec ?? b.entryMin ?? 0)) || 0);
    const s = rowStats(l, { trials }), t0 = l[0];
    return { key, setup: t0.setup, market: MARKET[t0.market], session: t0.session, kind: KIND[t0.kind], unit: t0.unit, from: l[0].date, to: l.at(-1).date,
      n: s.n, days: s.days, winRate: r2(s.winRate * 100), grossMean: r2(l.reduce((a, t) => a + t.grossR, 0) / l.length), mean: r2(s.mean), sd: r2(s.sd), t: r2(s.t),
      ci: s.ci && s.ci.map(r2), maxDd: r2(s.maxDd), dsr: s.dsr == null ? null : Math.round(s.dsr * 1000) / 1000, needed: s.needed, status: s.status };
  });
  const order = { PASS: 0, FAIL: 1, COLLECTING: 2 };
  return rows.sort((a, b) => order[a.status] - order[b.status] || b.n - a.n);
}

// How many trades it takes to confirm an edge of 0.2R, from the real spread of results.
function sampleSize(trades, trials) {
  const inR = trades.filter(t => t.unit === "R"), s = rowStats(inR, { trials }), m = moments(inR.map(t => t.r)), g = moments(inR.map(t => t.grossR));
  const forT = t => Math.ceil((t * m.sd / 0.2) ** 2 * s.deff), sr = 0.2 / m.sd, den = Math.sqrt(1 + (m.kurt - 1) / 4 * sr * sr - m.skew * sr);
  return { trades: inR.length, sd: r2(m.sd), sdGross: r2(g.sd), grossT2: Math.ceil((2 * g.sd / 0.2) ** 2), grossT3: Math.ceil((3 * g.sd / 0.2) ** 2), deff: r2(s.deff), edge: 0.2, t2: forT(2), t3: forT(3), deflated: Math.ceil((((expMaxZ(trials) + normInv(GATE.passDsr) * den) / sr) ** 2 + 1) * s.deff), tAt150: r2(0.2 / (m.sd / Math.sqrt(150 / s.deff))) };
}

function note(sb) {
  const f = v => (v == null ? "—" : v), count = s => sb.rows.filter(r => r.status === s).length, z = sb.sample;
  return [
    "---", "type: trading-scoreboard", `updated: ${sb.generated.slice(0, 10)}`, `pass: ${count("PASS")}`, `fail: ${count("FAIL")}`, `collecting: ${count("COLLECTING")}`, "tags: [trading-desk]", "---", "",
    "# Scoreboard", "", "[[Trading Desk]] · [[Costs]] · [[Experiments]] · [[Recommendations]] · which setups have proved an edge. Forward paper trades only, after estimated costs.", "",
    count("PASS") ? `> [!tip] ${count("PASS")} setup${count("PASS") === 1 ? " has" : "s have"} passed the gate.` : "> [!warning] No setup has an edge yet\n> Nothing has passed the gate. A positive number on a row marked COLLECTING is not evidence.", "",
    `**PASS:** ${GATE.passN}+ trades, net mean above 0, t of ${GATE.passT} or more, Deflated Sharpe ${GATE.passDsr} or more. **FAIL:** ${GATE.failN}+ trades and a net mean of 0 or less. **COLLECTING:** everything else.`, "",
    `The Deflated Sharpe allows for the **${sb.trials} trials** in the registry: with that many tries, some look good by luck. t and the interval treat each day as one cluster, because trades on the same day move together.`, "",
    "| Setup | Market | Session | Book | Trades | Days | Win rate | Mean gross | Mean net | SD | t | 95% interval | Max drawdown | Deflated Sharpe | Still needed | Status |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...sb.rows.map(r => `| ${r.setup} | ${r.market} | ${r.session} | ${r.kind} | ${r.n} | ${r.days} | ${f(r.winRate)}% | ${f(r.grossMean)}${r.unit} | ${f(r.mean)}${r.unit} | ${f(r.sd)} | ${f(r.t)} | ${r.ci ? `${r.ci[0]} to ${r.ci[1]}` : "—"} | ${f(r.maxDd)}${r.unit} | ${f(r.dsr)} | ${r.needed == null ? "—" : r.mean > 0 ? `${r.needed > 99999 ? "100,000+" : r.needed} to pass` : `${r.needed} to a verdict`} | **${r.status}** |`), "",
    "\"Still needed\" assumes the row keeps today's mean and spread: trades to PASS when the net mean is positive, trades to the 150 where a non-positive mean becomes FAIL otherwise.", "",
    "## How many trades prove an edge", "",
    `Across ${z.trades} saved trades, one trade's result has a standard deviation of ${z.sdGross}R before costs and ${z.sd}R after them. Costs are worth many R on trades with a very close stop, which is what widens the spread. Same-day clustering multiplies the trades needed by ${z.deff}. To confirm an edge of ${z.edge}R a trade:`, "",
    `- Before costs: ${z.grossT2} trades for t = 2, ${z.grossT3} for t = 3.`,
    `- After costs: ${z.t2} trades for t = 2, ${z.t3} for t = 3. At 150 trades t would be about ${z.tAt150}.`,
    `- ${z.deflated} trades to clear the Deflated Sharpe bar with ${sb.trials} trials on record.`, "",
    `Rows: ${sb.rows.length}. Trades: ${sb.totalTrades}. Source: \`data/live/books\`, \`data/forward\`, \`btc-bot/data/state.json\`; costs from [[Costs]]; trial count from \`data/registry/trials.jsonl\`. Full numbers: \`data/scoreboard.json\`.`, "",
  ].join("\n");
}

// from: judge the live paper books only on trades from that date (the real desk passes FROM; fixtures pass nothing).
function run({ root = ROOT, write = true, registryFile = registry.FILE, from = null } = {}) {
  const hl = loadHl(path.join(root, "data", "costs")), trades = (from ? judged(loadTrades(root), from) : loadTrades(root)).map(t => net(t, hl));
  // Each row is itself a trial: looking at many rows and keeping the best is a search too.
  const known = registry.read(registryFile);
  for (const key of new Set(trades.map(keyOf))) { const live = from && LIVE_KINDS.includes(key.split("|")[0]); registry.register({ id: `forward|${key}${live ? `|from ${from}` : ""}`, family: "forward", rule: `a scoreboard row: setup, market, session and book${live ? `, trades from ${from} on` : ""}`, source: "scripts/scoreboard.js" }, registryFile, known); }
  const trials = known.size, sb = { generated: new Date().toISOString(), trials, gate: GATE, totalTrades: trades.length, sample: sampleSize(trades, trials), rows: build(trades, trials) };
  if (write) {
    writeJson(path.join(root, "data", "scoreboard.json"), sb, 1);
    if (fs.existsSync(VAULT)) fs.writeFileSync(path.join(VAULT, "Scoreboard.md"), note(sb));
  }
  return sb;
}

// The daily job. Each step is allowed to fail alone: a note is never worth blocking the desk.
function daily() {
  const step = (name, fn) => { try { fn(); } catch (e) { console.log(`${name} skipped: ${e.message}`); } };
  step("cost refresh", () => require("node:child_process").execFileSync(process.execPath, [path.join(__dirname, "fetch-costs.js")], { timeout: 120000, stdio: "ignore" }));
  step("costs note", () => require("./costs-report").run());
  // The forward lab: yesterday's experiment trades and what the learner made of them. Its own process, so a slow fetch cannot hold this one.
  step("forward lab", () => require("node:child_process").execFileSync(process.execPath, [path.join(__dirname, "forward-lab.js")], { timeout: 240000, stdio: "ignore" }));
  let sb; step("scoreboard", () => { sb = run({ from: FROM }); console.log(`scoreboard: ${sb.rows.length} rows, ${sb.rows.filter(r => r.status === "PASS").length} PASS, ${sb.rows.filter(r => r.status === "FAIL").length} FAIL, ${sb.trials} trials`); });
  step("recommendations", () => require("./recommend").run());
  step("council", () => { const m = require("./council").run().meetings.at(-1); console.log(`council: ${m.motions.length} motions, ${m.motions.filter(x => x.passed).length} passed`); }); // the agents decide and apply; nobody is asked
  return sb;
}

module.exports = { run, daily, build, sampleSize, keyOf };
if (require.main === module) {
  const sb = process.argv.includes("--daily") ? daily() : run({ from: FROM });
  if (sb) console.table(sb.rows.map(r => ({ setup: r.setup, market: r.market, session: r.session, book: r.kind, n: r.n, gross: r.grossMean, net: r.mean, t: r.t, dsr: r.dsr, needed: r.needed, status: r.status })));
}
