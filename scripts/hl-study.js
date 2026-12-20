// Replays the Hyperliquid books on the candles already stored in data/hl. Replay only:
// never added to any book. Fees and funding are real costs on these markets, so results
// are shown after an estimated 0.10% round trip. Funding is not included.
//   node scripts/hl-study.js
const path = require("node:path");
const { TD, ROOT, practiceFeed, practiceEnv, breadthAt, confirmFor } = require("./lib/deskrun");
const hl = require("./lib/hyperliquid");
const { writeJson } = require("./lib/store");

const FEE = 0.001, DELAY_SEC = 30;
const out = { generated: new Date().toISOString(), mode: "replay", feeRoundTrip: FEE, note: "Short history. Funding excluded.", windows: {} };
for (const [w, c] of Object.entries(hl.WINDOWS)) {
  const list = c.symbols.map(hl.load).filter(x => x.scale).map(x => ({ symbol: x.symbol, days: x.days[w] }));
  const dates = [...new Set(list.flatMap(x => Object.keys(x.days)))].sort().filter(d => list.some(x => x.days[d]?.length >= 70)).slice(5);
  const trades = [];
  for (const date of dates) {
    const feed = practiceFeed({ list, date, tsFor: () => m => hl.barStart(w, date, m) });
    if (!Object.keys(feed).length) continue;
    const group = Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index }));
    const book = TD.newBook({ date, account: "study", name: "Study", policy: "all", requireGrade: false, startEur: 100000, strategy: "all", variantId: "all" });
    TD.bookStep(book, feed, { ...practiceEnv(date, w), sessionOpen: true, finished: true, recvAt: s => s + 300 + DELAY_SEC, evidence: null, confirm: confirmFor("world", { breadth: m => breadthAt(group, m) }), news: () => ({ status: "UNKNOWN", detail: "" }) });
    for (const x of Object.values(book.items)) if (x.status === "CLOSED") trades.push({ strategy: x.cand.strategy, r: TD.r2(x.r - FEE * x.entry / Math.abs(x.entry - x.plan.stop)), gross: x.r });
  }
  const g = TD.practiceGate(trades), avg = trades.length ? TD.r2(trades.reduce((s, t) => s + t.gross, 0) / trades.length) : null;
  out.windows[w] = { sessions: dates.length, trades: trades.length, perDay: dates.length ? TD.r2(trades.length / dates.length) : 0, grossAvgR: avg, afterFeesAvgR: g.avgR, table: g.table };
  console.log(`${c.name}: ${dates.length} sessions, ${out.windows[w].perDay}/day, ${avg}R gross, ${g.avgR}R after fees | ${g.table.map(t => `${t.strategy} ${t.avgR}R/${t.trades}`).join(" ")}`);
}
writeJson(path.join(ROOT, "data", "hl-study.json"), out, 1);
