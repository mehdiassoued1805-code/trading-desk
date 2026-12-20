// Scorecard for every €50 paper account: win rate, average R, profit factor,
// max drawdown, best and worst day. Prints a table and writes the vault note
// Trading Desk/Report.md. Run on its own (node scripts/report.js) or from vault-notes.js.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const F = path.join(ROOT, "data", "forward");
const DIR = path.join(ROOT, "vault", "Trading Desk");

// account: { name, startEur, days: [{ date, endEur, pnlEur, trades: [{ r, pnlEur }] }] }
function stats(a) {
  const trades = a.days.flatMap(d => d.trades);
  const wins = trades.filter(t => t.pnlEur > 0);
  const gain = wins.reduce((s, t) => s + t.pnlEur, 0);
  const loss = -trades.filter(t => t.pnlEur < 0).reduce((s, t) => s + t.pnlEur, 0);
  const rs = trades.map(t => t.r).filter(Number.isFinite);
  let peak = a.startEur, maxDd = 0;
  for (const eq of [a.startEur, ...a.days.map(d => d.endEur)]) {
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, (peak - eq) / peak);
  }
  const end = a.days.length ? a.days.at(-1).endEur : a.startEur;
  const byPnl = [...a.days].sort((x, y) => x.pnlEur - y.pnlEur);
  return {
    name: a.name, days: a.days.length, trades: trades.length, wins: wins.length,
    winRate: trades.length ? wins.length / trades.length : null,
    avgR: rs.length ? rs.reduce((s, r) => s + r, 0) / rs.length : null,
    profitFactor: loss ? gain / loss : null, // null: no losing trade yet
    endEur: end, returnPct: (end - a.startEur) / a.startEur, maxDdPct: maxDd,
    best: byPnl.at(-1) ?? null, worst: byPnl[0] ?? null,
  };
}

function accounts() {
  const state = JSON.parse(fs.readFileSync(path.join(F, "state.json"), "utf8"));
  const file = date => JSON.parse(fs.readFileSync(path.join(F, `${date}.json`), "utf8"));
  // Day files hold the trades; state.days only the summaries.
  const fromFiles = (name, acct, pick) => ({ name, startEur: acct.startEur, days: acct.days.map(s => {
    const d = pick(file(s.date));
    return { date: s.date, endEur: s.endEur, pnlEur: s.pnlEur, trades: d?.trades ?? [] };
  }) });
  return [
    fromFiles("Crabel (main test)", state, d => d),
    ...(state.tjr ? [fromFiles("TJR", state.tjr, d => d.tjr)] : []),
    ...(state.world || []).map(w => ({ name: w.name, startEur: w.startEur, days: w.days })),
  ];
}

const pct = v => v == null ? "—" : `${(v * 100).toFixed(1)}%`;
const num = (v, d = 2) => v == null ? "—" : v.toFixed(d);
const eur = v => `${v < 0 ? "−" : v > 0 ? "+" : ""}${Math.abs(v).toFixed(2)} €`;
const day = d => d ? `[[${d.date}]] ${eur(d.pnlEur)}` : "—";

function note(rows) {
  return [
    "---", "type: trading-report", `updated: ${new Date().toISOString().slice(0, 10)}`, "tags: [trading-desk]", "---", "",
    "# Report", "", "[[Trading Desk]] · every paper account, test days only (practice week left out).", "",
    "| Account | Days | Trades | Win rate | Avg R | Profit factor | Equity | Return | Max drawdown | Best day | Worst day |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(s => `| ${s.name} | ${s.days} | ${s.trades} | ${pct(s.winRate)} | ${num(s.avgR)} | ${num(s.profitFactor)} | ${s.endEur.toFixed(2)} € | ${pct(s.returnPct)} | ${pct(s.maxDdPct)} | ${day(s.best)} | ${day(s.worst)} |`),
    "", "> [!warning] Small sample", "> A few days and a few dozen trades say little. Treat these numbers as a check-in, not proof an edge exists.", "",
  ].join("\n");
}

function writeReport() {
  const rows = accounts().map(stats);
  console.table(rows.map(s => ({ account: s.name, trades: s.trades, winRate: pct(s.winRate), avgR: num(s.avgR), pf: num(s.profitFactor), equity: s.endEur.toFixed(2), maxDD: pct(s.maxDdPct) })));
  if (fs.existsSync(DIR)) {
    fs.writeFileSync(path.join(DIR, "Report.md"), note(rows));
    console.log(`vault: wrote ${path.join(DIR, "Report.md")}`);
  }
  return rows;
}

module.exports = { stats, writeReport };
if (require.main === module) writeReport();
