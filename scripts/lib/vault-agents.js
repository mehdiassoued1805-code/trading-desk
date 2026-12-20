// "Agents at work" notes: every decision every agent made on the paper books for a day,
// and the Head Trader's reasons with the confirmations each trade was missing.
// Reads the saved books in data/live/books and the official day file; writes Markdown only.
const fs = require("node:fs");
const path = require("node:path");
const S = require("./svgchart.js");
const ROOT = path.join(__dirname, "..", "..");
const BOOKS = path.join(ROOT, "data", "live", "books");
const REGIONS = ["asia", "europe", "us", "hl-asia", "hl-europe", "hl-us"];
// Trace stage to the agent note that owns it. Lumen is the Head Trader's checklist.
const AGENT = { regime: "Market Regime", atlas: "Chart Scanner", timemachine: "Time Machine", lumen: "Head Trader", news: "News and Catalysts", apollo: "Exit Planner", hydra: "Risk Manager", head: "Head Trader", paper: "Entry Timer", coach: "Coach" };
const ORDER = ["Market Regime", "Chart Scanner", "News and Catalysts", "Exit Planner", "Risk Manager", "Head Trader", "Entry Timer", "Coach", "Time Machine"];
const STOPS = /VETO|REJECT|RE-EVALUATION|BLOCK|SKIP/i;
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const cell = s => String(s ?? "—").replace(/\|/g, "/").replace(/\n/g, " ");
const clock = sec => sec ? new Date(sec * 1000).toTimeString().slice(0, 5) : "—";
const usd = v => `<span class="${v >= 0 ? "td-up" : "td-down"}">${v >= 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}</span>`;

function items(date) {
  const out = [];
  for (const r of REGIONS) for (const b of Object.values(readJson(path.join(BOOKS, `${date}-${r}.json`)) || {}))
    if (b.policy === "all") for (const i of Object.values(b.items || {})) out.push({ ...i, book: b.name.replace(" · $100k", "") });
  return out.sort((a, b) => (a.signalSec || 0) - (b.signalSec || 0));
}
// The agent that ended a setup: the first stage that said no, else how it finished.
function stoppedBy(i) {
  const no = (i.trace || []).find(x => STOPS.test(x.status));
  if (no) return AGENT[no.stage] || no.stage;
  return i.status === "CLOSED" || i.status === "OPEN" ? "traded" : i.status.toLowerCase();
}
const missing = i => (i.lumen || []).filter(l => !l.pass).map(l => `${l.label}: ${l.detail}`);

function workNote(date, day) {
  const all = items(date);
  if (!all.length && !day) return null;
  const L = ["---", `date: ${date}`, "type: trading-work", `setups: ${all.length}`, "tags: [trading-desk, td/work]", "---", "",
    `# Agents at work · ${date}`, "", `[[Trading Desk]] · [[Trading Desk/Days/${date}|Day note]] · [[Trading Desk/Live/${date}|Live view]]`, "",
    `Every setup the scanner found in the practice, Focus and Hyperliquid books (${all.length}), followed through each agent. Paper only.`, ""];

  // Head Trader first: every approval with its reasons and the confirmations it lacked.
  const approved = all.filter(i => /APPROVE/.test(i.head || ""));
  const rejected = all.filter(i => /REJECT|RE-EVALUATION/.test(i.head || ""));
  L.push("## [[Head Trader]]: why each trade was taken", "",
    `${approved.length} approved, ${rejected.length} turned down. **Why** is the setup the scanner saw; **missing** lists the checklist confirmations that failed and were accepted anyway.`, "");
  if (approved.length) {
    L.push("| Time | Book | Ticker | Method | Grade | Why | Missing confirmations | Result |", "|---|---|---|---|---|---|---|---|");
    for (const i of approved) {
      const res = i.status === "CLOSED" ? `${usd(i.pnlEur || 0)} ${i.r ?? ""}R · ${cell(i.exitReason)}` : i.status === "OPEN" ? "open" : `${i.status.toLowerCase()}, not filled: ${cell(i.trace?.at(-1)?.detail)}`;
      L.push(`| ${clock(i.signalSec)} | ${cell(i.book)} | ${i.symbol} ${i.side > 0 ? "long" : "short"} | ${cell(i.cand?.strategyName)} | ${i.grade ?? "—"} ${i.score ?? ""} | ${cell(i.cand?.note)} | ${cell(missing(i).join("; ") || "none")} | ${res} |`);
    }
    L.push("");
    // Which missing confirmation cost money: trades closed while lacking each one.
    const by = {};
    for (const i of approved.filter(x => x.status === "CLOSED")) for (const l of (i.lumen || []).filter(l => !l.pass)) {
      const k = (by[l.label] ||= { n: 0, usd: 0, r: 0, wins: 0 }); k.n++; k.usd += i.pnlEur || 0; k.r += i.r || 0; if ((i.pnlEur || 0) > 0) k.wins++;
    }
    const rows = Object.entries(by).map(([label, v]) => ({ label, value: Math.round(v.usd), note: `${v.n} trades, ${Math.round(v.wins / v.n * 100)}% won, ${(v.r / v.n).toFixed(2)}R avg` })).sort((a, b) => a.value - b.value);
    if (rows.length) {
      const rel = `Trading Desk/Charts/${date}`, dir = path.join(ROOT, "vault", rel);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "missing.svg"), S.bars("Closed trades by the confirmation they lacked ($)", rows, "$"));
      L.push(`![[${rel}/missing.svg]]`, "*A trade lacking two confirmations counts in both rows. One day is far too few trades to judge a confirmation.*", "");
    }
  }
  if (rejected.length) {
    const why = {};
    for (const i of rejected) { const k = cell(i.reason).replace(/\d+(\.\d+)?/g, "n").slice(0, 90); (why[k] ||= []).push(i.symbol); }
    L.push("**Turned down, by reason:**", "", "| Reason | Setups | Tickers |", "|---|---|---|",
      ...Object.entries(why).sort((a, b) => b[1].length - a[1].length).map(([k, s]) => `| ${k} | ${s.length} | ${[...new Set(s)].slice(0, 12).join(", ")} |`), "");
  }
  // The €50 accounts: the official decision log.
  if (day?.decisions?.length) {
    L.push("**€50 accounts (official run):**", "", "| Time | Ticker | Decision | By | Reason |", "|---|---|---|---|---|",
      ...day.decisions.map(d => `| ${d.time} | ${d.ticker} ${d.side} | ${d.decision} | ${cell(d.by).replace(/_/g, " ")} | ${cell(d.reason)} |`), "");
  }

  // Every other agent: a summary line, then every decision in a folded callout.
  const work = {};
  for (const i of all) for (const x of i.trace || []) { const a = AGENT[x.stage] || x.stage; (work[a] ||= []).push({ i, x }); }
  L.push("## Every agent's work", "", "Click a box to unfold every decision that agent made today.", "");
  for (const a of ORDER.filter(a => work[a])) {
    const rows = work[a], counts = {};
    for (const { x } of rows) counts[x.status] = (counts[x.status] || 0) + 1;
    const summary = Object.entries(counts).sort((p, q) => q[1] - p[1]).map(([s, n]) => `${n} ${s}`).join(", ");
    L.push(`> [!${a === "Risk Manager" ? "warning" : a === "Head Trader" ? "tip" : "info"}]- ${a} · ${rows.length} decisions`, `> ${summary}. Agent note: [[${a}]]`, ">",
      "> | Time | Book | Ticker | Said | Detail |", "> |---|---|---|---|---|",
      ...rows.map(({ i, x }) => `> | ${x.at ? x.at.slice(11, 16) + "Z" : clock(i.signalSec)} | ${cell(i.book)} | ${i.symbol} | ${cell(x.status)} | ${cell(x.detail)} |`), "");
  }
  const ends = {};
  for (const i of all) { const k = stoppedBy(i); ends[k] = (ends[k] || 0) + 1; }
  L.push("## Where each setup ended", "", "| Ended at | Setups |", "|---|---|", ...Object.entries(ends).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| ${ORDER.includes(k) ? `[[${k}]]` : k} | ${n} |`), "");
  return { md: L.join("\n"), work, approved: approved.length };
}

// Writes Work/<date>.md for each date and returns per-agent logs for the agent notes.
function writeWork(dates, dayByDate, vaultDir) {
  const dir = path.join(vaultDir, "Trading Desk", "Work"), logs = {};
  fs.mkdirSync(dir, { recursive: true });
  for (const date of dates) {
    const n = workNote(date, dayByDate[date]);
    if (!n) continue;
    fs.writeFileSync(path.join(dir, `${date}.md`), n.md);
    for (const [a, rows] of Object.entries(n.work)) {
      const said = {};
      for (const { x } of rows) said[x.status] = (said[x.status] || 0) + 1;
      (logs[a] ||= []).push(`| [[Trading Desk/Work/${date}\\|${date}]] | ${rows.length} | ${Object.entries(said).sort((p, q) => q[1] - p[1]).slice(0, 4).map(([s, k]) => `${k} ${cell(s)}`).join(", ")} |`);
    }
  }
  return logs;
}
// Dates that have saved books, newest last.
const bookDates = () => { try { return [...new Set(fs.readdirSync(BOOKS).map(f => f.slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort(); } catch { return []; } };

module.exports = { writeWork, bookDates, stoppedBy, AGENT };
