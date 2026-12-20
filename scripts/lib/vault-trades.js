// One Obsidian note per day with every trade the desk made: Trading Desk/Trades/<date>.md.
// It covers the official €50 accounts (their full detail stays in Days/<date>.md) and
// every paper book: Practice, Focus, Hyperliquid and the accounts' mirror and Grade A books.
// Prices are shown as real market prices; world and Hyperliquid books store them indexed
// to 100, so each is divided by that market's scale. Paper only: nothing here trades.
//   node scripts/lib/vault-trades.js        rewrite every day's note and the index
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT, read, worldFile } = require("./deskrun");
const hl = require("./hyperliquid");

const VAULT = path.join(ROOT, "vault"), DIR = path.join(VAULT, "Trading Desk"), OUT = path.join(DIR, "Trades");
const BOOKS = path.join(ROOT, "data", "live", "books"), FWD = path.join(ROOT, "data", "forward");

const sym = c => (c === "USD" ? "$" : "€");
const amt = (v, c) => `${v < 0 ? "−" : v > 0 ? "+" : ""}${c === "USD" ? "$" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${c === "USD" ? "" : " €"}`;
const money = (v, c) => `<span class="${v >= 0 ? "td-up" : "td-down"}">${amt(v, c)}</span>`;
const badge = w => `<span class="${w === "BUY" ? "td-buy" : "td-sell"}">${w}</span>`;
const cell = s => String(s ?? "—").replace(/\|/g, "/");
const clock = sec => (sec ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(sec * 1000)) : "—");
const r2 = TD.r2, avg = l => (l.length ? r2(l.reduce((s, x) => s + x, 0) / l.length) : null);
const method = id => { const s = TD.STRATEGIES.find(x => x.id === id); return s ? `${s.name} (${s.trader})` : id || "—"; };

// Real price = stored price / scale. US stocks are stored as is.
const scales = {};
function scaleOf(s) {
  if (s in scales) return scales[s];
  let k = 1;
  try { if (hl.symbolsAll().includes(s)) k = hl.load(s).scale || 1; else if (fs.existsSync(worldFile(s))) k = read(worldFile(s)).scale || 1; } catch { /* keep 1 */ }
  return (scales[s] = k);
}
const price = (v, s) => (v == null ? "—" : TD.fmtPx(v / scaleOf(s)));

// Every filled trade in one saved book file, oldest first.
function bookTrades(file) {
  const out = [];
  for (const b of Object.values(read(file))) {
    const cur = b.currency ?? "EUR";
    const fills = Object.values(b.items || {}).filter(x => x.entry != null).sort((p, q) => p.entrySec - q.entrySec).map(x => ({
      book: b.name + (b.policy === "gradeA" ? " · Grade A" : b.policy === "mirror" ? " · mirror" : ""), currency: cur, symbol: x.symbol, buy: x.side > 0,
      method: x.cand?.strategy ?? b.strategy, grade: x.grade ?? null, entry: x.entry, exit: x.exit ?? null, inSec: x.entrySec, outSec: x.exitSec ?? null,
      open: x.status === "OPEN", r: x.r ?? null, pnl: x.status === "CLOSED" ? x.pnlEur : x.unrealized ?? 0, why: x.status === "OPEN" ? "still open" : x.exitReason }));
    if (fills.length) out.push({ name: fills[0].book, currency: cur, start: b.startEur, end: TD.bookEquity(b), trades: fills });
  }
  return out;
}

// The official accounts' result for the day, from the recorded state.
function official(date) {
  const rows = [];
  try {
    const st = read(path.join(FWD, "state.json")), add = (name, days, c = "EUR") => { const d = days?.find(x => x.date === date); if (d) rows.push({ name, trades: Array.isArray(d.trades) ? d.trades.length : d.trades ?? 0, pnl: d.pnlEur ?? r2(d.endEur - d.startEur), end: d.endEur, c }); };
    add("Crabel", st.days); add("TJR", st.tjr?.days);
    for (const a of st.world || []) add(a.name.split(" · ")[0], a.days);
  } catch { /* no official rows */ }
  return rows;
}

function dayNote(date, prev, next) {
  const books = fs.readdirSync(BOOKS).filter(f => f.startsWith(date) && f.endsWith(".json")).sort().flatMap(f => { try { return bookTrades(path.join(BOOKS, f)); } catch { return []; } });
  const all = books.flatMap(b => b.trades), closed = all.filter(t => !t.open), wins = closed.filter(t => t.pnl > 0);
  const usd = all.filter(t => t.currency === "USD"), eurT = all.filter(t => t.currency !== "USD");
  const pnlUsd = r2(usd.reduce((s, t) => s + t.pnl, 0)), pnlEur = r2(eurT.reduce((s, t) => s + t.pnl, 0));
  const rs = closed.map(t => t.r).filter(Number.isFinite);
  const off = official(date), hasDays = fs.existsSync(path.join(DIR, "Days", `${date}.md`)), hasLive = fs.existsSync(path.join(DIR, "Live", `${date}.md`));
  const L = ["---", `date: ${date}`, "type: trading-trades", `trades: ${all.length}`, `closed: ${closed.length}`, `wins: ${wins.length}`, `open: ${all.length - closed.length}`,
    `avg_r: ${avg(rs) ?? "null"}`, `pnl_usd: ${pnlUsd}`, `pnl_eur: ${pnlEur}`, `tags: [trading-desk, td/trades, ${pnlUsd + pnlEur >= 0 ? "td/win" : "td/loss"}]`, "---", "",
    `# Trades · ${date}`, "",
    [`[[Trading Desk]]`, `[[Trading Desk/Trades|All days]]`, hasDays && `[[Trading Desk/Days/${date}|Official day]]`, hasLive && `[[Trading Desk/Live/${date}|Live view]]`,
      prev && `← [[Trading Desk/Trades/${prev}|${prev}]]`, next && `[[Trading Desk/Trades/${next}|${next}]] →`].filter(Boolean).join(" · "), "",
    "Paper trading only: simulated fills on real prices, no real money. Times are your local time. Grades count passed checks; they are not probabilities.", "",
    "## Summary", ""];
  if (!all.length) L.push("No trades were filled on this day.", "");
  else {
    const best = [...closed].sort((p, q) => q.pnl - p.pnl)[0], worst = [...closed].sort((p, q) => p.pnl - q.pnl)[0];
    L.push(`- **${all.length} trades** in ${books.length} book${books.length === 1 ? "" : "s"}: ${closed.length} closed, ${all.length - closed.length} still open.`,
      `- **${wins.length} of ${closed.length} closed trades won**${closed.length ? ` (${Math.round(wins.length / closed.length * 100)}%)` : ""}, average ${avg(rs) ?? "—"}R.`,
      `- **Result:** ${[usd.length && `${money(pnlUsd, "USD")} in the dollar books`, eurT.length && `${money(pnlEur, "EUR")} in the euro books`].filter(Boolean).join(", ")}. Dollar and euro books are separate records and are not added together.`);
    if (best && best.pnl > 0) L.push(`- **Best:** ${best.symbol} in ${best.book}, ${money(best.pnl, best.currency)} (${best.r ?? "—"}R, ${best.why}).`);
    if (worst && worst.pnl < 0) L.push(`- **Worst:** ${worst.symbol} in ${worst.book}, ${money(worst.pnl, worst.currency)} (${worst.r ?? "—"}R, ${worst.why}).`);
    L.push("", "### By method", "", "| Method | Trades | Wins | Average R |", "|---|---|---|---|");
    const by = {};
    for (const t of closed) (by[t.method] ||= []).push(t);
    for (const [m, l] of Object.entries(by).sort((p, q) => q[1].length - p[1].length)) L.push(`| ${cell(method(m))} | ${l.length} | ${l.filter(t => t.pnl > 0).length} | ${avg(l.map(t => t.r).filter(Number.isFinite)) ?? "—"} |`);
    L.push("");
  }
  if (off.length) {
    L.push("## Official €50 accounts", "", hasDays ? `Full trades and lessons: [[Trading Desk/Days/${date}|${date}]].` : "", "", "| Account | Trades | Day | Equity |", "|---|---|---|---|");
    for (const o of off) L.push(`| ${o.name} | ${o.trades} | ${money(o.pnl, o.c)} | ${o.end.toFixed(2)} € |`);
    L.push("");
  }
  for (const b of books) {
    const day = r2(b.end - b.start);
    L.push(`## ${b.name}`, "", `${b.trades.length} trade${b.trades.length === 1 ? "" : "s"} · day ${money(day, b.currency)} · ${amt(b.start, b.currency).replace(/^\+/, "")} → ${amt(b.end, b.currency).replace(/^\+/, "")}`, "",
      "| Market | Side | Method | Grade | In | Price | Out | Price | R | Result | Why closed |", "|---|---|---|---|---|---|---|---|---|---|---|");
    for (const t of b.trades) L.push(`| ${cell(t.symbol)} | ${badge(t.buy ? "BUY" : "SELL")} | ${cell(method(t.method))} | ${t.grade ?? "—"} | ${clock(t.inSec)} | ${price(t.entry, t.symbol)} | ${t.open ? "—" : clock(t.outSec)} | ${t.open ? "—" : price(t.exit, t.symbol)} | ${t.r ?? "—"} | ${money(t.pnl, t.currency)}${t.open ? " open" : ""} | ${cell(t.why)} |`);
    L.push("");
  }
  return L.join("\n");
}

function writeAll() {
  if (!fs.existsSync(path.join(VAULT, ".obsidian")) || !fs.existsSync(BOOKS)) return 0;
  const dates = [...new Set(fs.readdirSync(BOOKS).filter(f => /^\d{4}-\d{2}-\d{2}-.+\.json$/.test(f)).map(f => f.slice(0, 10)))].sort();
  fs.mkdirSync(OUT, { recursive: true });
  const index = ["---", "type: trading-trades-index", "tags: [trading-desk, td/trades]", "---", "", "# Trades by day", "", "[[Trading Desk]] · one note per day with every paper trade, newest first.", "",
    "| Day | Trades | Won | Average R | Dollar books | Euro books |", "|---|---|---|---|---|---|"];
  dates.forEach((d, k) => {
    const text = dayNote(d, dates[k - 1], dates[k + 1]);
    fs.writeFileSync(path.join(OUT, `${d}.md`), text);
    const f = Object.fromEntries(text.split("---")[1].trim().split("\n").map(x => x.split(": ")));
    index.splice(11, 0, `| [[Trading Desk/Trades/${d}\\|${d}]] | ${f.trades} | ${f.wins} of ${f.closed} | ${f.avg_r === "null" ? "—" : f.avg_r} | ${f.pnl_usd === "0" ? "—" : money(+f.pnl_usd, "USD")} | ${f.pnl_eur === "0" ? "—" : money(+f.pnl_eur, "EUR")} |`);
  });
  fs.writeFileSync(path.join(DIR, "Trades.md"), index.join("\n"));
  return dates.length;
}

module.exports = { writeAll, dayNote, bookTrades };
if (require.main === module) console.log(`Trade notes written for ${writeAll()} days.`);
