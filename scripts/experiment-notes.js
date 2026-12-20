// Writes the vault note Trading Desk/Experiments.md from the shadow books in data/shadow/.
// Numbers only: every figure is read from a shadow book file.
//   node scripts/experiment-notes.js
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const SHADOW = path.join(ROOT, "data", "shadow");
const VAULT = path.join(ROOT, "vault", "Trading Desk");
const f = v => (v == null ? "—" : v), ci = c => (c ? `${c[0]} to ${c[1]}` : "—"), cell = s => String(s).replace(/\|/g, " / "); // a | would split a table cell
const stat = s => `${s.n} | ${f(s.winRate)}% | ${f(s.grossMean)}R | ${f(s.mean)}R | ${f(s.t)} | ${ci(s.ci)} | ${s.folds ? `${Math.round(s.folds.positive * 100)}%` : "—"} | ${s.status}`;
const HEAD = ["Trades | Win rate | Mean gross | Mean net | t | 95% interval | Held-out folds above 0 | Gate", "---|---|---|---|---|---|---|---"];
const table = (first, rows) => [`| ${first} | ${HEAD[0]} |`, `|---|${HEAD[1]}|`, ...rows.map(([k, s]) => `| ${cell(k)} | ${stat(s)} |`), ""];

const BODY = {
  a: s => [
    `${s.pool} liquid US stocks, ${s.sessions} sessions from ${s.from} to ${s.to}. Each day's 20 Stocks in Play had a first-bar relative volume of ${s.meanRvol}x on average. Costs took ${s.costR.sip}R a trade.`, "",
    ...table("Universe, reading", Object.entries(s.rows).map(([k, v]) => [k.replace("|", ", ").replace("sip", "Stocks in Play").replace("fixed20", "Fixed 20"), v])),
    `Stocks in Play minus the fixed list, cautious reading: ${f(s.gap.value)}R a trade (95% interval ${ci(s.gap.ci)}).`,
    `Exits, Stocks in Play: ${s.exits.sip.stop} stops, ${s.exits.sip.eos} held to the close.`, "",
    "Limits: the pool is about 190 large, liquid names, not the whole US market the paper ranked, so its Stocks in Play are milder. The result swings on how a stop touched on the entry bar is read, which 5-minute bars cannot settle. One-minute bars and a full-market list would.", ""],
  b: s => Object.entries(s).flatMap(([region, r]) => [
    `### ${region[0].toUpperCase()}${region.slice(1)}: ${r.sessions} sessions, ${r.from} to ${r.to}`, "",
    "| Setup | Trades at 0 min | Net at 0 min | Trades at 20 min | Gross at 20 min | Net at 20 min | t at 20 min | Survives |", "|---|---|---|---|---|---|---|---|",
    ...r.rows.map(x => `| ${cell(x.setup)} | ${x.at0.n} | ${f(x.at0.mean)}R | ${x.at20.n} | ${f(x.at20.grossMean)}R | ${f(x.at20.mean)}R | ${f(x.at20.t)} | ${x.survives ? "**yes**" : "no"} |`), "",
    `The grid at 20 minutes: ${r.grid.scored} setups had 80+ trades, ${r.grid.positive} had a net mean above 0, ${r.grid.strong} of those with t of 2 or more. Best: ${r.grid.best ? `${cell(r.grid.best.id)} at ${r.grid.best.mean}R (t ${r.grid.best.t})` : "none"}. Probability of backtest overfitting: ${f(r.grid.pbo)}; the pick's held-out median was ${f(r.grid.oosMedian)}R.`,
    `Stocks with a transaction tax (London, Hong Kong, Seoul): ${r.byTax.taxed.n} trades, costs ${f(r.byTax.taxed.costR)}R a trade, net ${f(r.byTax.taxed.mean)}R. The rest: ${r.byTax.untaxed.n} trades, costs ${f(r.byTax.untaxed.costR)}R, net ${f(r.byTax.untaxed.mean)}R.`, ""]),
  c: s => [
    `${s.sessions} US sessions, ${s.from} to ${s.to}. The gate kept ${Math.round(s.keptShare * 100)}% of trades.`, "",
    "| Book | Result |", "|---|---|",
    `| Ungated, all sessions | ${s.ungated.n} trades, ${s.ungated.mean}R net (t ${s.ungated.t}) |`,
    `| Held-out splits | gated beat ungated in ${Math.round(s.gatedWins * 100)}% of ${s.splits}; median ${s.medianGated}R gated, ${s.medianUngated}R ungated |`,
    `| Walk-forward shadow book | ${s.walkForward.n} trades, ${f(s.walkForward.mean)}R net (t ${f(s.walkForward.t)}, interval ${ci(s.walkForward.ci)}) |`, "",
    "| Setup and regime | Trades | Mean net |", "|---|---|---|", ...s.cells.filter(c => c.n >= 20).map(c => `| ${c.cell} | ${c.n} | ${c.mean}R |`), "",
    "Limit: dropping a trade would free a slot for another one, which this same-trades comparison ignores.", ""],
  d: s => [
    "| Book | Trades | Days | Resized | Fixed size, net | Coach size, net | Difference | 95% interval | Supported |", "|---|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, x]) => `| ${k.replace("|", " ")} | ${x.n} | ${x.days} | ${x.resized} | ${f(x.fixedMean)}R | ${f(x.coachMean)}R | ${f(x.gap)}R | ${ci(x.ci)} | ${x.pass ? "**yes**" : "no"} |`), ""],
  e: s => [
    "| Region | Limits | Trades | Mean net | t | Net a day | Worst day | Whole period |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).flatMap(([k, x]) => [["old", x.old], ["doubled", x.doubled]].map(([name, v]) => `| ${k.split("|")[0]} | ${name} | ${v.n} | ${f(v.mean)}R | ${f(v.t)} | ${v.meanDayPct}% | ${v.worstDayPct}% | ${v.totalPct}% |`)), "",
    ...table("Trades only the doubled limits took", Object.entries(s.rows).map(([k, x]) => [k.split("|")[0], x.extra])),
    "Each replay day starts from $100,000, so the percentages are per day and do not compound.", "",
    "### Each method under the current limits (replay, after costs)", "",
    ...Object.entries(s.bySetup).flatMap(([region, rows]) => table(`${region[0].toUpperCase()}${region.slice(1)}`, rows.map(r => [r.setup, r])))],
  f: s => [
    `${s.pool} US stocks, daily bars, entries from ${s.from} to ${s.to}. "Trades" overlap inside a week, so the statistics count entry weeks, not trades.`, "",
    ...table("Setup", Object.entries(s.rows)),
    "| Setup | Entry weeks | Stopped out | Sessions held | Costs | Minus any_day | 95% interval |", "|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, x]) => `| ${k} | ${x.weeks} | ${x.n ? `${Math.round(x.exits.stop / x.n * 100)}%` : "—"} | ${f(x.held)} | ${x.n ? `${x.costR}R` : "—"} | ${x.gap ? `${f(x.gap.value)}R` : "—"} | ${x.gap ? ci(x.gap.ci) : "—"} |`), "",
    "Limits: the pool is stocks that are large and liquid today, so every row, the yardstick included, is flattered by survivors. Dividends are not added and a short's borrow fee is not modelled, hence long only. Daily bars cannot show the path inside a day, but with entry at the open the stop is never ambiguous.", ""],
  g: s => [
    "The seller's claim is \"price respects our zones up to 89% of the time\". His formula is not published; these zones are a reconstruction from his screenshots (`src/zones.js`). \"Respected\" here means: after a bar trades into a band, a bar closes back out on the side it came from before one closes beyond the far side.", "",
    ...Object.entries(s.sets).flatMap(([d, r]) => [
      `### ${d}: ${r.symbols} markets, ${r.sessions} sessions on ${r.days} days, ${r.from} to ${r.to}`, "",
      "| Band | Respected, today's zones | Respected, yesterday's zones | Respected, random bands of the same width | Today minus random | 95% interval |", "|---|---|---|---|---|---|",
      ...[["hodlod", "Usual high and low of day"], ["sigma", "Sigma bands from the open"], ["pivot", "Pivot"]].map(([k, name]) =>
        `| ${name} | ${f(r.respect.today[k].respected)}% of ${r.respect.today[k].n} | ${f(r.respect.yesterday[k].respected)}% of ${r.respect.yesterday[k].n} | ${f(r.respect.control[k].respected)}% of ${r.respect.control[k].n} | ${f(r.respect.gapByKind[k].value)} points | ${ci(r.respect.gapByKind[k].ci)} |`), "",
      `All bands together, as registered: today's zones minus random bands ${f(r.respect.gap.value)} points (95% interval ${ci(r.respect.gap.ci)}). That figure mixes widths: the thin bands sit near the open and are touched most, so the width-for-width rows above are the fair comparison.`, "",
      ...table("Fade, target", Object.entries(r.rows).map(([k, v]) => [k.replace("hodlod", "high/low of day").replace("|", ", "), v])),
      "| Fade | Costs | Target / stop / session close | Minus the random-band fade | 95% interval |", "|---|---|---|---|---|",
      ...Object.entries(r.rows).filter(([, v]) => v.gap).map(([k, v]) => `| ${k.replace("hodlod", "high/low of day").replace("|", ", ")} | ${f(v.costR)}R | ${v.exits.target} / ${v.exits.stop} / ${v.exits.eos} | ${f(v.gap.value)}R | ${ci(v.gap.ci)} |`), ""]),
    `The usual high and low of day were placed by a histogram peak ${Object.values(s.sets).reduce((n, r) => n + r.placedBy.peak, 0)} times and by the median ${Object.values(s.sets).reduce((n, r) => n + r.placedBy.median, 0)} times: where highs and lows form has no hump for peak detection to find. ${s.mismatched} stock sessions were left out because the daily and 5-minute files disagreed on the open.`, "",
    "Limits: a reconstruction, not the seller's code. Yahoo's front-month futures jump at contract rolls, which widens sigma for a few days. The 5-minute futures history is 48 sessions; the hourly test is two years but an hourly bar often touches entry and stop together, which is counted as a loss for zones and random bands alike. Futures costs are assumed (2 bp spread, 1 bp stop slippage, 1 bp fees). A limit order is assumed filled when price touches it.", ""],
  h: s => {
    const name = k => { const [kind, rule] = k.split("|"); return `${{ hodlod: "High/low of day", sigma: "Sigma bands", pivot: "Pivot", control: "Random bands" }[kind]}, ${rule === "reject" ? "trade the rejection" : "trade the break"}`; };
    return [
      "What was off in experiment G's fade: it entered on the touch, before the zone had shown anything, and its stop sat inside the noise, so it earned nothing before costs and costs were up to a tenth of the risk. Here the first visit to a zone must finish first. A close back out is traded away from the zone (target 2R); a close through is traded with the break (held to the session close).", "",
      ...Object.entries(s.sets).flatMap(([d, r]) => [
        `### ${d}: ${r.symbols} markets, ${r.sessions} sessions on ${r.days} days, ${r.from} to ${r.to}`, "",
        ...table("Zone, rule", Object.entries(r.rows).map(([k, v]) => [name(k), v])),
        "| Zone, rule | Costs | Target / stop / session close | Minus the same rule on random bands | 95% interval |", "|---|---|---|---|---|",
        ...Object.entries(r.rows).filter(([, v]) => v.gap).map(([k, v]) => `| ${name(k)} | ${f(v.costR)}R | ${v.exits.target} / ${v.exits.stop} / ${v.exits.eos} | ${f(v.gap.value)}R | ${ci(v.gap.ci)} |`), ""]),
      "Limits: the same reconstruction and data as G, so the same caveats (Yahoo roll gaps, 48 sessions of 5-minute futures, assumed futures costs). Entry is at a bar's close, so no fill is assumed on a touch. These rules were chosen after seeing G's result on the same data; the trial count on record is what the Deflated Sharpe in the gate charges for that.", ""];
  },
};

BODY.i = BODY.f; // experiment i shares f's template and table
BODY.k = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`), row = (k, w, g) => `| ${k} | ${w.n} | ${p(w.wiped)} to ${p(g.wiped)} | ${p(w.won)} to ${p(g.won)} | ${w.medianMinutes ?? "—"} min | ${f(w.perDollar)} to ${f(g.perDollar)} | ${ci(w.ci)} |`;
  return [`${s.bars} one-minute gold futures bars, ${s.from} to ${s.to} (gold ${f(s.open)} to ${f(s.close)}). Ranges: the bad end of each bar first, to the good end first.`, "",
    "| Robot | Accounts | Wiped | Ten times up | Half of the wiped were gone within | Back for each $1 put in | 95% interval, bad end first |", "|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => row(k.replace("|", ", "), r.worst, r.kind)), row("buy, wiped by $3, no spread at all", s.free.worst, s.free.kind), "",
    "Limits: one month of one market, a path inside each minute that is not known, an assumed spread, and none of a real broker's margin calls, slippage or swap, all of which would make it worse.", ""];
};

BODY.l = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 10000) / 100}%`);
  return [`${s.bars} one-minute gold futures bars, ${s.from} to ${s.to}. Each day starts with $100 and stops at a loss of 10%. Ranges: the bad end of each bar first, to the good end first.`, "",
    "| Version | Rounds | Days | Rounds won | Average round | 95% interval, bad end first | Spread paid a round | Average day |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${r.worst.n} | ${r.worst.days} | ${p(r.worst.wonShare)} to ${p(r.kind.wonShare)} | ${p(r.worst.mean)} to ${p(r.kind.mean)} | ${r.worst.ci ? r.worst.ci.map(p).join(" to ") : "—"} | ${p(r.worst.cost)} | ${p(r.worst.day)} to ${p(r.kind.day)} |`), "",
    "Limits: one month of one market, the path inside a minute is not known, and the spread is the one measured on the demo (0.24).", ""];
};
BODY.m = BODY.l; // experiment m is scored like l
BODY.n = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
  return [`${s.bars} one-minute gold futures bars, ${s.from} to ${s.to}. Each day starts with $100. Ranges: the bad end of each bar first, to the good end first.`, "",
    "| Robot | Rounds | Rounds won | Average win | Average loss | Average round | 95% interval, bad end first |", "|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${r.worst.n} | ${p(r.worst.wonShare)} to ${p(r.kind.wonShare)} | ${p(r.worst.avgWin)} | ${p(r.worst.avgLoss)} | ${p(r.worst.mean)} to ${p(r.kind.mean)} | ${r.worst.ci ? r.worst.ci.map(p).join(" to ") : "—"} |`), "",
    "Limits: one month of one market, the path inside a minute is not known, and the spread is the one measured on the demo (0.24).", ""];
};
BODY.o = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 10000) / 100}%`);
  return [`The demo broker's gold quotes, one a second, ${s.days} days, ${s.from} to ${s.to}: ${s.older} older days to choose, the rest to judge. Best on the older half: **${s.best.replace("|", ", ")}**.`, "",
    "| Robot | Rounds a day | Won, newer half | Average win | Average loss | Average round, older | Average round, newer | 95% interval, newer |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${Math.round(r.newer.perDay)} | ${p(r.newer.wonShare)} | ${p(r.newer.avgWin)} | ${p(r.newer.avgLoss)} | ${p(r.older.mean)} | ${p(r.newer.mean)} | ${r.newer.ci ? r.newer.ci.map(p).join(" to ") : "—"} |`), "",
    `Size growing with the profit, the best variant on the newer half from $1,000 a try: ${Object.entries(s.grow).map(([g, x]) => `${g} times the profit: ${x.tries} tries, ${x.won} reached $10,000, net ${x.net} $`).join("; ")}.`, "",
    "Limits: one broker, one market, quotes of one a second, orders always filled.", ""];
};
BODY.p = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 10000) / 100}%`), tw = t => `$20 at 1 ounce, ${t.tries} starts: ${t.wiped} wiped, ${t.doubled} doubled, ${t.neither} neither, after ${t.rounds} rounds (median).`;
  const part = (name, x) => [`**${name}.** Best on the older half: **${x.best.replace("|", ", ")}**. ${tw(x.twenty)}`, "",
    "| Robot | Rounds a day | Won, newer half | Average win | Average loss | Average round, older | Average round, newer | 95% interval, newer |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(x.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${Math.round(r.newer.perDay * 10) / 10} | ${p(r.newer.wonShare)} | ${p(r.newer.avgWin)} | ${p(r.newer.avgLoss)} | ${p(r.older.mean)} | ${p(r.newer.mean)} | ${r.newer.ci ? r.newer.ci.map(p).join(" to ") : "—"} |`), ""];
  return [...part(`Quick, ${s.quick.from} to ${s.quick.to}`, s.quick), ...part(`Slow, ${s.slow.from} to ${s.slow.to}, judged from ${s.slow.cut}`, s.slow),
    "Limits: one broker, one market in a long rise, the ECN commission is assumed, orders always filled.", ""];
};
BODY.q = s => {
  const n = v => (v == null ? "—" : Math.round(v * 1000) / 1000), p = v => `${Math.round(v * 1000) / 10}%`;
  return [`${s.bars} hourly bars, ${s.from} to ${s.to}. The first row is the one tested; the rest are its neighbours and its mirror. Units of the distance risked.`, "",
    "| Rule | Rounds | Won | Average win | Average loss | Average round | 95% interval | Buys | Sells |", "|---|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${r.n} | ${p(r.wonShare)} | ${n(r.avgWin)} | ${n(r.avgLoss)} | ${n(r.mean)} | ${r.ci ? r.ci.map(n).join(" to ") : "—"} | ${n(r.buys)} | ${n(r.sells)} |`), "",
    "| Year | Rounds | Sum |", "|---|---|---|", ...Object.entries(s.years).map(([y, r]) => `| ${y} | ${r.n} | ${n(r.sum)} |`), "",
    ...Object.entries(s.grow).map(([g, x]) => `$20 risking ${p(+g)} a round: ${x.old.end} $ at the end of these years (deepest fall ${p(x.old.dip)}); in the data it was noticed in ${x.seen.end} $ (${p(x.seen.dip)}).`), "",
    "Limits: one broker's bars, one market, spreads of those years not known, orders always filled.", ""];
};
BODY.r = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 10000) / 100}%`);
  return [`The demo broker's ECN gold quotes, one a second, ${s.days} days, ${s.from} to ${s.to}: ${s.older} older days to choose, the rest to judge. Best on the older half: **${s.best.replace("|", ", ")}**.`, "",
    "| Spammer | Trades a day | Won, newer half | Average trade, older | Average trade, newer | 95% interval, newer | Days up, newer | Days stopped at -30%, newer |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.rows).map(([k, r]) => `| ${k.replace("|", ", ")} | ${Math.round(r.newer.perDay)} | ${p(r.newer.wonShare)} | ${p(r.older.mean)} | ${p(r.newer.mean)} | ${r.newer.ci ? r.newer.ci.map(p).join(" to ") : "—"} | ${r.newer.daysUp} of ${r.newer.days} | ${r.newer.stoppedDays} |`), "",
    "Limits: one broker, one market, quotes of one a second, the commission is assumed, limit orders always filled at their price.", ""];
};
BODY.s = s => {
  const p = v => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`), d = v => (v == null ? "—" : `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`);
  return [`Every tick of the demo broker's ECN gold, ${s.days} days, ${s.from} to ${s.to}; the newest part, from ${s.cut}, looked at once. $10,000, about $25 risked a trade. Pass mark: docs/GoldScalper-pass-mark.md, written first.`, "",
    "| Signal | Trades | A day | Won | Average win | Average loss | Cost a trade | Average trade | 95% interval | Profit factor, newest 30% | Days won | Wrong direction | Result |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...Object.values(s.rows).map(r => (r.none ? `| ${r.name} | under 100 in tuning | | | | | | | | | | | failed |` : `| ${r.name} | ${r.all.n} | ${Math.round(r.all.perDay * 10) / 10} | ${p(r.all.wonShare)} | ${d(r.all.avgWin)} | ${d(r.all.avgLoss)} | ${d(r.all.cost)} | ${d(r.all.mean)} | ${r.all.ci ? r.all.ci.map(d).join(" to ") : "—"} | ${r.newer.pf ?? "—"} | ${p(r.all.daysUp)} | ${r.wrong} | ${r.pass ? "**passed**" : "failed"} |`)), "",
    "Limits: one broker, five months, a separate replay of the rules rather than the robot itself in MetaTrader.", ""];
};
BODY.t = s => {
  const d = v => (v == null ? "—" : `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`), p = v => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
  return [`Days ${s.from} to ${s.to}; new ones from ${s.fresh}. Wrong-direction entries: ${s.wrong}.`, "", "| Days | Trades | Won | Average trade | 95% interval | Profit factor | Days won |", "|---|---|---|---|---|---|---|",
    ...[["Old", s.old], ["New", s.newer], ["Together", s.all]].map(([k, x]) => `| ${k} | ${x.n} | ${p(x.wonShare)} | ${d(x.mean)} | ${x.ci ? x.ci.map(d).join(" to ") : "—"} | ${x.pf ?? "—"} | ${p(x.daysUp)} |`), "",
    "Limits: one broker, one market, a separate replay of the rules rather than a robot in MetaTrader.", ""];
};

function write({ dir = SHADOW, vault = VAULT } = {}) {
  if (!fs.existsSync(dir)) return null;
  const books = fs.readdirSync(dir).filter(n => /^exp-[a-z]\.json$/.test(n) && BODY[n[4]]).sort().map(n => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"))).filter(b => b.id); // an empty book is left out
  const L = ["---", "type: trading-experiments", `updated: ${new Date().toISOString().slice(0, 10)}`, `passed: ${books.filter(b => b.pass).length}`, "tags: [trading-desk]", "---", "",
    "# Experiments", "", "[[Trading Desk]] · [[Scoreboard]] · [[Recommendations]] · one question at a time, each in its own shadow book. Replays through the desk's own rules, after costs. Not forecasts, and never added to a live book or an official account.", "",
    "Every trial below was written to the registry with its pass threshold before it ran. \"Gate\" is the scoreboard's gate applied to the replay; a replay PASS would still need forward trades.", "",
    "| Experiment | Result |", "|---|---|", ...books.map(b => `| ${b.id.slice(4).toUpperCase()}. ${b.name} | ${b.skipped ? "not run" : b.pass ? "**passed its threshold**" : "did not pass its threshold"} |`), ""];
  for (const b of books) {
    const k = b.id.slice(4);
    L.push(`## ${k.toUpperCase()}. ${b.name}`, "", `**Hypothesis.** ${b.hypothesis}`, "", `**Rule.** ${b.rule}`, "", `**Metric.** ${b.metric}`, "", `**Pass threshold.** ${b.threshold}`, "",
      `Registered ${b.registeredAt.slice(0, 16).replace("T", " ")} UTC, run ${b.generated.slice(0, 16).replace("T", " ")} UTC, with ${b.trials} trials on record. Shadow book: \`data/shadow/${b.id}.json\` (${b.trades.length} trades).`, "",
      `**Result: ${b.skipped ? `not run (${b.skipped})` : b.pass ? "passed its threshold" : "did not pass its threshold"}.**`, "", ...(b.skipped ? [] : BODY[k](b.summary)));
  }
  const text = L.join("\n");
  if (fs.existsSync(vault)) fs.writeFileSync(path.join(vault, "Experiments.md"), text);
  return text;
}

module.exports = { write };
if (require.main === module) write();
