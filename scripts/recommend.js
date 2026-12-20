// Phase 4: recommendations, each with its evidence row. Writes the vault note
// Trading Desk/Recommendations.md from data/scoreboard.json and the shadow books.
// It only writes a note: no rule, limit or book is changed here. The agents' council
// (scripts/council.js) reads the same scoreboard and applies suspensions by itself.
//   node scripts/recommend.js
const fs = require("node:fs");
const path = require("node:path");
const { tradeCost, loadHl } = require("./lib/costs");
const ROOT = path.join(__dirname, "..");
const VAULT = path.join(ROOT, "vault", "Trading Desk");
const J = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch { return null; } };
const f = v => (v == null ? "—" : v), ci = c => (c ? `${c[0]} to ${c[1]}` : "—");
const MIN_EARLY = 30; // forward trades before "clearly negative" is said of a row

// Round-trip cost in bps of the worst ordinary case: market entry, stopped out.
const stopCost = (market, symbol, hl) => tradeCost({ market, symbol, side: 1, exitReason: "stop", entryLimit: false, entrySec: 0, exitSec: 0 }, hl).total;

function build(sb = J("data/scoreboard.json"), exp = Object.fromEntries("abcdef".split("").map(k => [k, J(`data/shadow/exp-${k}.json`)])), hl = loadHl()) {
  if (!sb) return null;
  const row = (what, where, source, s, unit = "R") => ({ what, where, source, n: s.n, mean: s.mean, t: s.t, ci: s.ci, unit });
  const pass = sb.rows.filter(r => r.status === "PASS");
  const suspend = [];
  const FROZEN = ["official account", "mirror book", "Grade A book"]; // tied to the four official accounts: never recommended for change
  for (const r of sb.rows.filter(r => !FROZEN.includes(r.kind))) {
    if (r.status === "FAIL") suspend.push({ ...row(r.setup, `${r.market}, ${r.session}, ${r.kind}`, "forward trades, data/scoreboard.json", r, r.unit), why: "FAIL: 150+ trades and a net mean of 0 or less" });
    else if (r.n >= MIN_EARLY && r.ci && r.ci[1] < 0) suspend.push({ ...row(r.setup, `${r.market}, ${r.session}, ${r.kind}`, "forward trades, data/scoreboard.json", r, r.unit), why: `not yet a FAIL (${r.n} of 150 trades), but the whole 95% interval is below 0` });
  }
  for (const [region, rows] of Object.entries(exp.e?.summary?.bySetup || {})) for (const s of rows.filter(s => s.status === "FAIL"))
    suspend.push({ ...row(s.setup, `${region} stocks, practice book`, "replay, data/shadow/exp-e.json", s), why: "replay FAIL: 150+ trades and a net mean of 0 or less after costs" });
  for (const [region, r] of Object.entries(exp.b?.summary || {})) for (const x of r.rows.filter(x => !x.survives && x.at20.n >= 80 && !x.setup.startsWith("official")))
    suspend.push({ ...row(x.setup, `${region} stocks at 20 min delay`, "replay, data/shadow/exp-b.json", x.at20), why: "does not survive a 20-minute entry delay after costs" });
  const flagged = new Set(suspend.filter(s => s.source.startsWith("forward")).map(s => `${s.what}|${s.where}`));
  const collect = sb.rows.filter(r => r.status === "COLLECTING" && !flagged.has(`${r.setup}|${r.market}, ${r.session}, ${r.kind}`));
  const stops = [["US stocks", "us", "AAPL"], ["Europe stocks, no tax (Frankfurt, Paris, Milan, Amsterdam)", "europe", "SAP.DE"], ["London stocks", "europe", "SHEL.L"], ["Tokyo stocks", "asia", "7203.T"], ["Hong Kong stocks", "asia", "0700.HK"], ["Seoul stocks", "asia", "005930.KS"],
    ["Hyperliquid BTC", "hl", "BTC"], ["Hyperliquid S&P 500 (growth mode)", "hl", "xyz:SP500"], ["Hyperliquid gold (full fee)", "hl", "xyz:GOLD"]]
    .map(([name, market, sym]) => { const bps = stopCost(market, sym, hl); return { name, bps: Math.round(bps * 10) / 10, minStopPct: Math.round(bps) / 10 }; });
  return { generated: new Date().toISOString(), sb, exp, pass, suspend, collect, stops };
}

// A: TD.PRACTICE.applied, the decisions already in force. Printed from the config, so the note cannot claim more than the desk does.
function note(d, A = null) {
  const { sb, exp, pass, suspend, collect, stops } = d, E = k => exp[k] && !exp[k].skipped ? exp[k] : null;
  const inForce = A ? ["## Applied", "", `In force in the live practice, Focus and Hyperliquid books from ${A.from}, on your decision. The four official accounts are untouched. Since Nov 15 the agents' council applies further suspensions by itself after each daily run: see [[Council]].`, "",
    ...Object.entries(A.suspended).map(([region, l]) => `- Suspended in ${region}: ${l.join(", ")}`),
    ...(A.focusOff ? ["- Both Focus books take no new entries"] : []),
    `- Stock practice limits: ${A.rules.riskPerTradePct}% risk, ${A.rules.maxOpenPositions} positions, ${A.policy.maxPerGroup} a group, ${A.rules.maxConsecutiveLosses} losses, ${A.rules.dailyLossLimitPct}% day stop`,
    ...(A.lessons ? [] : [`- Coach sizing off${A.agent ? "" : ": the same risk on every trade"}`]),
    ...(A.agent ? ["- Learner agent on (your decision of Nov 15): each trade is sized 0.5x, 1x or 1.5x from the trades its book has closed. It was not shown to help when switched on; [[Forward Lab]] keeps scoring it against fixed size"] : []),
    `- Minimum stop: a fill is cancelled when a stopped round trip's costs would pass ${A.costStopR}R (the table at the bottom)`,
    `- No new entries in stocks ending ${A.taxed.join(", ")}`, ""] : [];
  const ev = s => `| ${String(s.what).replace(/\|/g, " / ")} | ${s.where} | ${s.n} | ${f(s.mean)}${s.unit} | ${f(s.t)} | ${ci(s.ci)} | ${s.why} | ${s.source} |`;
  const limits = [];
  if (E("e")) for (const [k, x] of Object.entries(E("e").summary.rows))
    limits.push(`| Practice limits, ${k.split("|")[0]} | ${x.pass ? "Keep the doubled limits" : "Go back to the old limits (0.25% risk, 8 positions, 3 a group, 8 losses, 3% day stop)"} | Trades only the doubled limits took: ${x.extra.n}, ${f(x.extra.mean)}R net, t ${f(x.extra.t)}. Worst day ${x.old.worstDayPct}% old, ${x.doubled.worstDayPct}% doubled. \`data/shadow/exp-e.json\` |`);
  if (E("d")) for (const [k, x] of Object.entries(E("d").summary.rows))
    limits.push(`| Coach sizing, ${k.replace("|", " ")} | ${x.pass ? "Keep Coach sizing" : "Use fixed fractional risk; switch the Coach's size multipliers off"} | Coach minus fixed: ${f(x.gap)}R a trade, interval ${ci(x.ci)}, ${x.resized} of ${x.n} trades resized. \`data/shadow/exp-d.json\` |`);
  if (E("c")) { const s = E("c").summary; limits.push(`| Regime gate, US | ${E("c").pass ? "Add the setup-by-regime gate" : "Do not add the regime gate"} | Gated beat ungated in ${Math.round(s.gatedWins * 100)}% of ${s.splits} held-out splits; median ${s.medianGated}R against ${s.medianUngated}R. \`data/shadow/exp-c.json\` |`); }
  if (E("a")) { const s = E("a").summary, r = s.rows["sip|cautious"]; limits.push(`| US opening range on Stocks in Play | ${E("a").pass ? "Move ORB risk to the Stocks-in-Play universe" : "Keep it as a shadow book; do not fund it"} | ${r.n} trades, ${f(r.mean)}R net (t ${f(r.t)}, interval ${ci(r.ci)}); minus the fixed list ${f(s.gap.value)}R (interval ${ci(s.gap.ci)}). \`data/shadow/exp-a.json\` |`); }
  if (E("f")) for (const [k, x] of Object.entries(E("f").summary.rows).filter(([, x]) => x.gap))
    limits.push(`| Daily swing setup, ${k} | ${x.pass ? "Start a forward shadow book for it" : "Do not trade it: it does not beat entering on any day"} | ${x.n} trades over ${x.weeks} weeks, ${f(x.mean)}R net (t ${f(x.t)}); minus any day ${f(x.gap.value)}R (interval ${ci(x.gap.ci)}). Costs ${x.costR}R a trade. \`data/shadow/exp-f.json\` |`);
  return [
    "---", "type: trading-recommendations", `updated: ${d.generated.slice(0, 10)}`, "tags: [trading-desk]", "---", "",
    "# Recommendations", "", "[[Trading Desk]] · [[Scoreboard]] · [[Experiments]] · [[Costs]] · written from the evidence, for you to decide. " + (A ? `**Only what is listed under Applied is in force**, from ${A.from}.` : "**Nothing on this page has been applied.**"), "", ...inForce,
    pass.length ? `> [!tip] ${pass.length} setup${pass.length === 1 ? " has" : "s have"} passed the gate` : "> [!warning] No setup has an edge yet\n> Nothing has passed the gate, forward or in replay, so there is nothing to concentrate risk on. The honest plan is to stop what is clearly losing after costs and keep collecting on the rest at small size.", "",
    "## Concentrate risk on", "",
    ...(pass.length ? ["| Setup | Where | Trades | Mean net | t | Deflated Sharpe |", "|---|---|---|---|---|---|", ...pass.map(r => `| ${r.setup} | ${r.market}, ${r.session}, ${r.kind} | ${r.n} | ${r.mean}${r.unit} | ${r.t} | ${r.dsr} |`)] : ["Nothing. No row is PASS."]), "",
    "## Suspend", "", "Suspending means no new entries for that setup in that book. Forward rows come first; replay rows have more trades but were run on history that earlier studies also used.", "",
    ...(suspend.length ? ["| Setup | Where | Trades | Mean net | t | 95% interval | Why | Evidence |", "|---|---|---|---|---|---|---|---|", ...suspend.map(ev)] : ["Nothing meets the bar for suspension yet."]), "",
    "## Keep collecting", "", "Too few trades to say either way. Keep them at the smallest size.", "",
    "| Setup | Where | Trades | Mean net | t | Still needed |", "|---|---|---|---|---|---|",
    ...collect.map(r => `| ${r.setup} | ${r.market}, ${r.session}, ${r.kind} | ${r.n} | ${f(r.mean)}${r.unit} | ${f(r.t)} | ${r.needed == null ? "—" : r.mean > 0 ? `${r.needed > 99999 ? "100,000+" : r.needed} to pass` : `${r.needed} to a verdict`} |`), "",
    "## Limits and rules", "", ...(limits.length ? ["| Question | Recommendation | Evidence |", "|---|---|---|", ...limits] : ["The experiments have not run yet: `node scripts/experiments.js`."]), "",
    "## Stops too close for their costs", "", "Costs are a fixed share of the position, so the closer the stop, the more R they take. A stop this far away keeps a stopped-out round trip's costs to a tenth of the risk. " + (A ? `From ${A.from} the live books cancel a fill whose stop is closer than this.` : "The practice books' minimum stop is 0.05% today."), "",
    "| Market | Cost of a stopped round trip | Smallest stop for costs of 0.1R |", "|---|---|---|", ...stops.map(s => `| ${s.name} | ${s.bps} bps | ${s.minStopPct}% of the price |`), "",
    ...(A ? [] : ["This points to two changes worth deciding on: a minimum stop distance per market set from this table, and taking London, Hong Kong and Seoul stocks off the day-trading lists, where the transaction tax alone is several R a trade.", ""]),
    `Built ${d.generated.slice(0, 16).replace("T", " ")} UTC from \`data/scoreboard.json\` (${sb.rows.length} rows, ${sb.trials} trials on record) and \`data/shadow/\`. The four official accounts' rules and history are frozen and are not part of any recommendation to change.`, "",
  ].join("\n");
}

function run() {
  const d = build();
  if (!d) throw new Error("no scoreboard yet: run scripts/scoreboard.js first");
  if (fs.existsSync(VAULT)) fs.writeFileSync(path.join(VAULT, "Recommendations.md"), note(d, require("./lib/deskrun").TD.PRACTICE.applied));
  return d;
}
module.exports = { run, build, note };
if (require.main === module) { const d = run(); console.log(`recommendations: ${d.pass.length} to concentrate on, ${d.suspend.length} suspension rows, ${d.collect.length} collecting`); }
