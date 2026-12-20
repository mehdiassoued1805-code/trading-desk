// Phase 1: every saved trade re-scored after costs, and why stops lose more than 1R.
// Writes data/costs/net-report.json and the vault note Trading Desk/Costs.md.
// Reads saved trades only; changes none of them.
//   node scripts/costs-report.js
const fs = require("node:fs");
const path = require("node:path");
const { loadTrades } = require("./lib/tradelog");
const { net, COSTS, TAXES, loadHl } = require("./lib/costs");
const { mean, sum } = require("./lib/stats");
const { writeJson } = require("./lib/store");
const ROOT = path.join(__dirname, "..");
const VAULT = path.join(ROOT, "vault", "Trading Desk");
const TICK = 0.01; // every paper fill moves one tick against the trade
const r2 = x => Math.round(x * 100) / 100, r3 = x => Math.round(x * 1000) / 1000;

const KIND = { official: "Official account", mirror: "Mirror book", gradeA: "Grade A book", practice: "Practice", focus: "Focus", hl: "Hyperliquid", btc: "BTC bot" };
const bookName = t => `${KIND[t.kind]} · ${t.book}`;

// Gross and net result of each book, with the cost split in the book's own currency.
function bookTable(trades) {
  const by = {};
  for (const t of trades) (by[bookName(t)] ||= []).push(t);
  return Object.entries(by).map(([book, l]) => {
    const part = k => sum(l.map(t => t.cost[k] / 1e4 * t.notional));
    return { book, kind: l[0].kind, cur: l[0].cur, unit: l[0].unit, trades: l.length, gross: r2(sum(l.map(t => t.grossPnl))), spread: r2(part("spread")), slippage: r2(part("slip")), fees: r2(part("fees")), funding: r2(part("funding")),
      net: r2(sum(l.map(t => t.pnl))), grossMeanR: r3(mean(l.map(t => t.grossR))), netMeanR: r3(mean(l.map(t => t.r))), fundingMissing: l.filter(t => !t.cost.fundingKnown).length };
  });
}

// Where a stopped trade's loss beyond -1R came from. R is measured from the real fill, so:
//   gap    the bar opened beyond the stop, and the exit was that open
//   tick   the one-tick exit slippage, large when the stop sits close to the entry
//   rest   rounding of prices and of R to two decimals
function stopSplit(trades) {
  const stops = trades.filter(t => t.exitReason === "stop" && t.unit === "R" && t.stop != null);
  const rows = stops.map(t => {
    const d = Math.abs(t.entry - t.stop), raw = t.exit + t.side * TICK, gap = Math.max(0, (t.stop - raw) * t.side) / d, tick = TICK / d;
    return { t, gap, tick, rest: -(t.grossR + 1) - gap - tick, stopPct: d / t.entry * 100, sameBar: t.entryMin != null && t.entryMin === t.exitMin,
      chase: t.planEntry != null ? (t.entry - t.planEntry) * t.side / Math.abs(t.planEntry - t.stop) : null };
  });
  const pack = l => l.length ? { stops: l.length, avgR: r3(mean(l.map(x => x.t.grossR))), gap: r3(mean(l.map(x => x.gap))), tick: r3(mean(l.map(x => x.tick))), rest: r3(mean(l.map(x => x.rest))),
    gapped: l.filter(x => x.gap > 0.005).length, sameBar: l.filter(x => x.sameBar).length, tinyStop: l.filter(x => x.stopPct < 0.1).length,
    medianStopPct: r3([...l.map(x => x.stopPct)].sort((a, b) => a - b)[Math.floor(l.length / 2)]),
    chaseR: r3(mean(l.filter(x => x.chase != null).map(x => x.chase)) ?? 0), costR: r3(mean(l.map(x => x.t.costR))), netAvgR: r3(mean(l.map(x => x.t.r))) } : null;
  const feed = t => (t.market === "us" || t.market === "hl" ? "near real-time (US, Hyperliquid)" : "delayed 15-20 min (Europe, Asia)");
  const groups = {};
  for (const x of rows) (groups[feed(x.t)] ||= []).push(x); // the two feeds first, then each book
  for (const x of rows) (groups[bookName(x.t)] ||= []).push(x);
  return { all: pack(rows), bigBooks: pack(rows.filter(x => ["practice", "focus", "hl"].includes(x.t.kind))), groups: Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, pack(l)])) };
}

function note(rep) {
  const money = (v, cur) => `${v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${cur === "EUR" ? "€" : "$"}`;
  const s = rep.stops, row = (name, p) => `| ${name} | ${p.stops} | ${p.avgR} | −${p.gap} | −${p.tick} | ${p.rest > 0 ? "−" : "+"}${Math.abs(p.rest)} | ${p.gapped} | ${p.sameBar} | ${p.medianStopPct}% | −${p.costR} | ${p.netAvgR} |`;
  return [
    "---", "type: trading-costs", `updated: ${rep.generated.slice(0, 10)}`, "tags: [trading-desk]", "---", "",
    "# Costs", "", "[[Trading Desk]] · [[Scoreboard]] · every saved paper trade, before and after estimated costs. Saved trades are not changed: costs are taken off when they are read.", "",
    "## Each book, gross and net", "",
    "| Book | Trades | Gross | Spread | Stop slippage | Fees and taxes | Funding | Net | Mean gross | Mean net |", "|---|---|---|---|---|---|---|---|---|---|",
    ...rep.books.map(b => `| ${b.book} | ${b.trades} | ${money(b.gross, b.cur)} | ${money(-b.spread, b.cur)} | ${money(-b.slippage, b.cur)} | ${money(-b.fees, b.cur)} | ${money(-b.funding, b.cur)} | **${money(b.net, b.cur)}** | ${b.grossMeanR}${b.unit} | ${b.netMeanR}${b.unit} |`), "",
    `All trades together: mean ${rep.all.grossMeanR}R gross, ${rep.all.netMeanR}R net, on ${rep.all.trades} trades (BTC bot left out: it is measured in %).`, "",
    "## Why stops lose more than 1R", "",
    `A stop should cost 1R. Across all books it cost ${-s.all.avgR}R before costs. R is measured from the real fill, so the extra comes from two places only: bars that opened beyond the stop (gaps), and the one-tick slippage on the exit, which is large when the stop sits very close to the entry.`, "",
    "| Trades | Stops | Mean R | Gaps | Exit tick | Rounding | Gapped | Stopped on the entry bar | Median stop distance | Estimated costs | Mean R after costs |", "|---|---|---|---|---|---|---|---|---|---|---|",
    row("All books", s.all), row("The eight $100k books", s.bigBooks), ...Object.entries(s.groups).map(([k, p]) => row(k, p)), "",
    `Late fills do not change a stop's R, because R is counted from the fill. They do move the entry: stopped trades filled ${Math.abs(s.all.chaseR)}R ${s.all.chaseR < 0 ? "on the stop's side of the signal price on average: a better price, but a smaller cushion than planned" : "past the signal price on average"}.`, "",
    "## What is charged", "",
    "| Market | Spread (round trip) | Extra on stops | Fee a side | Taxes | Basis |", "|---|---|---|---|---|---|",
    ...["us", "europe", "asia"].map(m => `| ${m} stocks | ${COSTS[m].spreadBps} bps | ${COSTS[m].stopSlipBps} bps | ${COSTS[m].feeBps} bps | ${m === "europe" ? `London ${TAXES[".L"].buy} bps on buys` : m === "asia" ? `Hong Kong ${TAXES[".HK"].buy} bps a side, Seoul ${TAXES[".KS"].sell} bps on sells` : "none"} | ${COSTS[m].why} |`),
    `| Hyperliquid | measured, ${rep.hl.snapshots} snapshot${rep.hl.snapshots === 1 ? "" : "s"} | ${COSTS.hl.stopSlipBps} bps | taker ${COSTS.hl.takerBps} bps, maker ${COSTS.hl.makerBps} bps; builder markets ${rep.hl.growth} of ${rep.hl.builder} in growth mode at a tenth of double that | hourly funding, real rates | ${COSTS.hl.why} |`, "",
    "A market entry and a stop or end-of-session exit each pay half the spread. A target exit and a limit entry pay none. Every paper fill already moves one tick against the trade. Not included: currency conversion, borrow fees on shorts, order minimums and the market impact of large orders.", "",
    ...(rep.books.some(b => b.fundingMissing) ? [`Funding was missing for ${sum(rep.books.map(b => b.fundingMissing))} trades and counted as zero. Run \`node scripts/fetch-costs.js\`.`, ""] : []),
  ].join("\n");
}

function run({ root = ROOT, write = true } = {}) {
  const hl = loadHl(path.join(root, "data", "costs")), trades = loadTrades(root).map(t => net(t, hl)), inR = trades.filter(t => t.unit === "R");
  const rep = { generated: new Date().toISOString(), books: bookTable(trades), all: { trades: inR.length, grossMeanR: r3(mean(inR.map(t => t.grossR))), netMeanR: r3(mean(inR.map(t => t.r))) },
    stops: stopSplit(trades), hl: { snapshots: hl.snapshots, builder: Object.keys(hl.meta).length, growth: Object.values(hl.meta).filter(m => m.growth).length } };
  if (write) {
    writeJson(path.join(root, "data", "costs", "net-report.json"), rep, 1);
    if (fs.existsSync(VAULT)) fs.writeFileSync(path.join(VAULT, "Costs.md"), note(rep));
  }
  return rep;
}

module.exports = { run, bookTable, stopSplit };
if (require.main === module) {
  const rep = run();
  console.table(rep.books.map(b => ({ book: b.book, n: b.trades, gross: b.gross, costs: r2(b.spread + b.slippage + b.fees + b.funding), net: b.net, grossMean: b.grossMeanR + b.unit, netMean: b.netMeanR + b.unit })));
  console.log("stops:", JSON.stringify(rep.stops.all), "\nbig books:", JSON.stringify(rep.stops.bigBooks));
}
