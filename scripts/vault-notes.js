// Write the €50 test into the Obsidian vault:
//   Trading Desk/Trading Desk.md   hub note: equity by day, rule changes, links
//   Trading Desk/Days/<date>.md    one note per session: trades, lessons, model
// Run on its own (node scripts/vault-notes.js) or from forward-day.js.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const VAULT = path.join(ROOT, "vault");
const DIR = path.join(VAULT, "Trading Desk"), DAYS = path.join(DIR, "Days");
const charts = require("./lib/vault-charts.js");
const agentWork = require("./lib/vault-agents.js");
const ARTIFACT = "https://claude.ai/artifact/VbDHJsbSPaQtiTAMXBkU3V";

const eur = v => `${v < 0 ? "−" : v > 0 ? "+" : ""}${Math.abs(v).toFixed(2)} €`;
const cell = s => String(s ?? "—").replace(/\|/g, "/");
// Styled by the vault's trading-desk.css snippet: green and red results, BUY / SELL badges.
const money = v => `<span class="${v >= 0 ? "td-up" : "td-down"}">${eur(v)}</span>`;
const badge = word => `<span class="${word === "BUY" ? "td-buy" : "td-sell"}">${word}</span>`;

// The team as notes. Each agent links three seats along the ring, the same
// {8/3} star as the dashboard, so the graph view draws the constellation.
const AGENTS = [
  ["Head Trader", "Runs the session loop and makes the final TRADE / NO TRADE call."],
  ["Market Regime", "Reads the day and the SPY trend, and sets which trades are allowed."],
  ["Chart Scanner", "Watches 20 tickers for the strategy's setups."],
  ["News and Catalysts", "Flags scheduled events and earnings."],
  ["Entry Timer", "Decides the exact trigger, or rejects it in one line."],
  ["Exit Planner", "Sets the stop, the target and the exit time before a trade opens."],
  ["Risk Manager", "Sizes each trade at 1% risk and holds the veto."],
  ["Coach", "Writes a lesson after every trade and tests rule changes."],
];
function agentNote(k, log = []) {
  const [name, role] = AGENTS[k], next = AGENTS[(k + 3) % 8][0], prev = AGENTS[(k + 5) % 8][0];
  return ["---", "type: trading-agent", "tags: [trading-desk, td/agent]", "---", "", `# ${name}`, "", role, "",
    `Takes work from [[${prev}]] and hands it to [[${next}]]. Part of the [[Trading Desk]] team.`, "",
    ...(log.length ? ["## Work log", "", "Every decision on the practice books, day by day. Open a day for the full list.", "", "| Day | Decisions | What it said most |", "|---|---|---|", ...log.slice().reverse(), ""] : [])].join("\n");
}

function dayNote(day, ctx) {
  const { state, prev, next, index } = ctx;
  const title = day.practice ? `${day.date} · practice` : `${day.date} · Day ${index} of ${state.plannedDays}`;
  const wins = day.trades.filter(t => t.pnlEur > 0).length;
  const L = [
    "---", `date: ${day.date}`, "type: trading-day", `practice: ${!!day.practice}`, `pnl_eur: ${day.pnlEur}`, `equity_eur: ${day.endEur}`,
    `trades: ${day.trades.length}`, `rules: "${day.variant}"`, `tags: [trading-desk, td/${day.pnlEur >= 0 ? "win" : "loss"}]`, "---", "",
    `# ${title}`, "",
    `[[Trading Desk]] · [[Trading Desk/Live/${day.date}|Live view]] · [[Trading Desk/Work/${day.date}|Agents at work]]${prev ? ` · ← [[Trading Desk/Days/${prev}|${prev}]]` : ""}${next ? ` · [[Trading Desk/Days/${next}|${next}]] →` : ""}`, "",
    `**Result:** ${money(day.pnlEur)} · equity ${day.endEur.toFixed(2)} € · ${day.trades.length} trade${day.trades.length === 1 ? "" : "s"}, ${wins} win${wins === 1 ? "" : "s"} · EUR/USD ${day.eurusd}`, "",
    `**Rules:** ${day.label}`, "",
    ...charts.dayCharts(day, state, VAULT),
    "## Trades", "",
  ];
  if (!day.trades.length) L.push("No trades: no setup passed every agent.", "");
  else {
    L.push("| Ticker | Opened | Time | Price | Closed | Time | Price | € | Why it closed |", "|---|---|---|---|---|---|---|---|---|");
    for (const t of day.trades) {
      const long = t.side === "long";
      L.push(`| ${t.ticker} | ${badge(long ? "BUY" : "SELL")} ${t.shares} | ${t.entryTime} | $${t.entry} | ${badge(long ? "SELL" : "BUY")} | ${t.exitTime} | $${cell(t.exit)} | ${money(t.pnlEur)} | ${cell(t.exitReason)} |`);
    }
    L.push("");
  }
  const c = day.coach;
  if (c) {
    L.push("## What the agents learned", "");
    for (const j of c.journal) L.push(`- **${j.ticker} ${j.time} · [[${j.agent}]]:** ${j.text}${j.pnlEur != null ? ` ${money(j.pnlEur)}` : ""}`);
    L.push("", `> [!note] Coach`, `> ${c.summary}${c.proposal ? ` ${c.proposal.evidence}` : ""}`, "");
  }
  if (day.tjr) {
    const t = day.tjr;
    L.push("## TJR account", "", `${money(t.pnlEur)} · equity ${t.endEur.toFixed(2)} € · ${t.trades.length} trade${t.trades.length === 1 ? "" : "s"}`, "");
    if (t.trades.length) {
      L.push("| Ticker | Opened | Time | Price | Closed | Time | Price | € | Why it closed |", "|---|---|---|---|---|---|---|---|---|");
      for (const x of t.trades) {
        const long = x.side === "long";
        L.push(`| ${x.ticker} | ${badge(long ? "BUY" : "SELL")} ${x.shares} | ${x.entryTime} | $${x.entry} | ${badge(long ? "SELL" : "BUY")} | ${x.exitTime} | $${cell(x.exit)} | ${money(x.pnlEur)} | ${cell(x.exitReason)} |`);
      }
      L.push("");
    }
  }
  for (const a of state.world || []) {
    const w = a.days.find(x => x.date === day.date);
    if (!w) continue;
    L.push(`## ${a.name}`, "", `${money(w.pnlEur)} · equity ${w.endEur.toFixed(2)} € · ${w.trades.length} trade${w.trades.length === 1 ? "" : "s"}`, "");
    if (w.trades.length) {
      L.push("| Ticker | Opened | Minutes after the open | Held | € | Why it closed |", "|---|---|---|---|---|---|");
      for (const x of w.trades) L.push(`| ${x.ticker} | ${badge(x.side === "long" ? "BUY" : "SELL")} | ${x.afterOpen} | ${x.heldMin} min | ${money(x.pnlEur)} | ${cell(x.exitReason)} |`);
      L.push("");
    }
  }
  if (day.model) {
    L.push("## Trained model", "", day.model.active
      ? `Active: skipped signals expected below ${day.model.threshold}R. Ranking skill on unseen days: ${day.model.auc}.`
      : `Watching, not filtering (it hasn't beaten taking every signal on unseen days yet). Ranking skill on unseen days: ${day.model.auc}.`, "");
  }
  L.push(`Open the dashboard: [Trading Desk](${ARTIFACT})`, "");
  return L.join("\n");
}

function hubNote(state, days) {
  const test = days.filter(d => !d.practice), practice = days.filter(d => d.practice);
  const pnl = state.equityEur - state.startEur;
  const row = d => `| [[Trading Desk/Days/${d.date}\\|${d.date}]] | ${d.trades.length} | ${money(d.pnlEur)} | ${d.endEur.toFixed(2)} € |`;
  return [
    "---", "type: trading-desk", `equity_eur: ${state.equityEur}`, `days_done: ${state.days.length}`, "tags: [trading-desk]", "---", "",
    "# Trading Desk", "",
    `Eight rule-based agents paper-trade a **${state.startEur} € account** for ${state.plannedDays} trading days from ${state.startDate}, on real 5-minute bars. Paper only: no real money, no real orders.`, "",
    `**Now:** ${state.equityEur.toFixed(2)} € (${money(pnl)}) after ${state.days.length} of ${state.plannedDays} days. Dashboard: [Trading Desk](${ARTIFACT})`, "", "Every paper trade, day by day: [[Trading Desk/Trades|Trades by day]].", "",
    "## Equity", "",
    ...charts.hubChart(state, VAULT),
    ...(state.tjr ? ["## Head to head", "", "| Account | Since | Days | Equity |", "|---|---|---|---|",
      `| Crabel (main test) | ${state.startDate} | ${state.days.length} | ${state.equityEur.toFixed(2)} € |`,
      `| TJR | ${state.tjr.startDate} | ${state.tjr.days.length} | ${state.tjr.equityEur.toFixed(2)} € |`,
      ...(state.world || []).map(a => `| ${a.name} | ${a.startDate} | ${a.days.length} | ${a.equityEur.toFixed(2)} € |`), ""] : []),
    "Scorecard for every account: [[Report]]", "",
    "Is any of it a real edge? [[Scoreboard]] · [[Costs]] · [[Experiments]] · [[Recommendations]]", "",
    "## The team", "", AGENTS.map(a => `[[${a[0]}]]`).join(" · "), "",
    "## Research", "", "[[Daily Scan]] · [[Kronos]] (outside the test; they do not feed the chain)", "",
    "## The strategy", "", `${state.label}`, "",
    `Chosen by testing 240 rule variants of six published methods. ${state.why} Backtest: ${state.backtest.train.avg_r}R a trade on training days, ${state.backtest.test.avg_r}R on unseen days.`, "",
    "## Test days", "",
    ...(test.length ? ["| Day | Trades | Result | Equity |", "|---|---|---|---|", ...test.map(row)] : ["Not started yet: the first day is written after the next US close."]), "",
    "## Rule changes by the Coach", "",
    ...(state.ruleHistory?.length ? state.ruleHistory.map(h => `- **${h.date}:** ${h.label}. ${h.evidence}`) : ["None so far. A change applies only if it beats the current rules on both halves of every real session, and only from the next session."]), "",
    "## Practice week (before the test)", "",
    "| Day | Trades | Result | Equity |", "|---|---|---|---|", ...practice.map(row), "",
    `Assumptions: ${state.assumptions}`, "",
  ].join("\n");
}

// Research tools outside the paper test: the trader-scanner daily scan and Kronos.
// They only inform; nothing here feeds the decision chain.
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const pct = v => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)}%`;
function researchNotes() {
  const R = path.join(DIR, "Research"), K = path.join(ROOT, "data", "kronos");
  const wl = readJson(path.join(ROOT, "..", "trader", "watchlist.json"));
  const fc = readJson(path.join(K, "forecast.json")), bt = readJson(path.join(K, "backtest.json"));
  fs.mkdirSync(R, { recursive: true });
  if (wl) fs.writeFileSync(path.join(R, "Daily Scan.md"), [
    "---", "type: trading-research", `as_of: "${wl.as_of}"`, `hits: ${wl.hits.length}`, "tags: [trading-desk, td/research]", "---", "",
    "# Daily Scan", "", "[[Trading Desk]] · [[Kronos]]", "",
    `Mode **${wl.mode}**, closes as of ${wl.as_of}. ${wl.scanned} of ${wl.universe} charts scanned (${wl.failed} failed), filters $${wl.filters.min_price}+ and ${wl.filters.min_volume.toLocaleString("en-US")}+ shares.`, "",
    ...(wl.hits.length ? ["| Ticker | Close | RSI 14 | Matched rule |", "|---|---|---|---|",
      ...wl.hits.map(h => `| ${h.symbol} | $${h.price} | ${h.rsi ?? "—"} | ${h.setups.join(", ")} |`)] : ["No chart matched a rule."]), "",
    "> [!note] A scan is a list of charts that match a rule, not a list of stocks to buy.", "",
    "Refresh: `py -3 ~/.claude/skills/trader-scanner/scan.py daily --symbols ...` then `node trading-desk/scripts/vault-notes.js`.", "",
  ].join("\n"));
  if (!fc && !bt) return;
  const L = ["---", "type: trading-research", "tags: [trading-desk, td/research]", "---", "", "# Kronos", "",
    "[[Trading Desk]] · [[Daily Scan]]", "",
    "Open-source foundation model for price charts ([shiyu-coder/Kronos](https://github.com/shiyu-coder/Kronos)). It reads a stock's daily bars and samples possible next bars; the spread of the samples is the forecast. Research only: it does not feed the decision chain.", ""];
  if (bt) {
    const right = bt.rows.reduce((s, r) => s + r.right, 0), n = bt.rows.reduce((s, r) => s + r.windows, 0);
    const base = bt.rows.reduce((s, r) => s + r.always_up * r.windows, 0);
    L.push("## Does it help?", "", `Direction over non-overlapping ${bt.horizon}-session windows (${bt.created_at.slice(0, 10)}), against guessing "up" every time:`, "",
      "| Ticker | Kronos right | Always up |", "|---|---|---|",
      ...bt.rows.map(r => `| ${r.symbol} | ${r.right}/${r.windows} | ${Math.round(r.always_up * r.windows)}/${r.windows} |`),
      `| **All** | **${right}/${n}** | **${Math.round(base)}/${n}** |`, "",
      right > base ? "> [!tip] It beat the always-up guess on this sample. Small sample: re-test before relying on it."
        : "> [!warning] It did not beat the always-up guess. Treat its forecasts as a curiosity, not a signal.", "");
  }
  if (fc) L.push(`## Latest forecast`, "", `${fc.model}, ${fc.lookback} daily bars in, ${fc.samples} sampled paths, ${fc.horizon} sessions ahead (run ${fc.created_at.slice(0, 10)}).`, "",
    "| Ticker | Last close | Date | Median | Change | 10–90% band | Paths up |", "|---|---|---|---|---|---|---|",
    ...fc.rows.map(r => `| ${r.symbol} | $${r.last} | ${r.target_date} | $${r.median} | ${pct(r.median / r.last - 1)} | $${r.p10} – $${r.p90} | ${Math.round(r.up_share * 100)}% |`), "");
  L.push("Refresh: `%LOCALAPPDATA%\\kronos-venv\\Scripts\\python trading-desk/scripts/kronos-forecast.py` (add `--backtest 20` to re-score), then `node trading-desk/scripts/vault-notes.js`.", "");
  fs.writeFileSync(path.join(R, "Kronos.md"), L.join("\n"));
}

function writeNotes() {
  if (!fs.existsSync(path.join(VAULT, ".obsidian"))) { console.log(`vault not found at ${VAULT}: skipped notes`); return 0; }
  const F = path.join(ROOT, "data", "forward");
  const state = JSON.parse(fs.readFileSync(path.join(F, "state.json"), "utf8"));
  const days = fs.readdirSync(F).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(F, f), "utf8")));
  fs.mkdirSync(DAYS, { recursive: true });
  const names = days.map(d => d.date);
  let testIdx = 0;
  days.forEach((d, k) => {
    if (!d.practice) testIdx++;
    fs.writeFileSync(path.join(DAYS, `${d.date}.md`), dayNote(d, { state, prev: names[k - 1], next: names[k + 1], index: testIdx }));
  });
  fs.writeFileSync(path.join(DIR, "Trading Desk.md"), hubNote(state, days));
  fs.mkdirSync(path.join(DIR, "Agents"), { recursive: true });
  const logs = agentWork.writeWork([...new Set([...agentWork.bookDates(), ...names])].sort(), Object.fromEntries(days.map(d => [d.date, d])), VAULT);
  AGENTS.forEach((a, k) => fs.writeFileSync(path.join(DIR, "Agents", `${a[0]}.md`), agentNote(k, logs[a[0]])));
  researchNotes();
  console.log(`vault: wrote ${days.length} day notes and the hub note in ${DIR}`);
  require("./report.js").writeReport();
  try { require("./lib/vault-trades.js").writeAll(); } catch (e) { console.log(`Trade notes skipped: ${e.message}`); } // Trades/<date>.md, every paper trade
  require("./scoreboard.js").daily(); // Costs, Scoreboard and Recommendations; each step may fail alone
  return days.length;
}

module.exports = { writeNotes };
if (require.main === module) writeNotes();
