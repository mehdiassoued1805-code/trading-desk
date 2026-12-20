// Run replay sessions from the command line.
//   node scripts/run-session.js --scan              one line per replayable date
//   node scripts/run-session.js 2026-10-30 [out]    full session (+ Coach) as JSON
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "agents", "session", "coach"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const WATCHLIST = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "XOM", "PLTR", "COIN", "MU"];

function loadMarket(symbols) {
  const market = {};
  for (const s of symbols) market[s] = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"));
  return market;
}
function loadCatalysts(date) {
  const f = path.join(ROOT, "data", "catalysts", date + ".json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
}

const args = process.argv.slice(2);
const market = loadMarket(["SPY", "QQQ", ...WATCHLIST]);
if (args[0] === "--scan") {
  for (const date of TD.replayableDates(market)) {
    const res = TD.createSession({ market, date, watchlist: WATCHLIST, rules: TD.DEFAULT_RULES, catalysts: loadCatalysts(date) }).runToEnd().result();
    const s = res.stats;
    console.log(`${date} ${res.regime.regime.padEnd(13)} trades ${s.trades}  win ${s.win_rate ?? "-"}%  avgR ${s.avg_r ?? "-"}  pnl ${s.net_pnl}  vetoes ${res.vetoes}  decisions ${res.decisions.length}`);
  }
} else {
  const date = args[0];
  const catalysts = loadCatalysts(date);
  const res = TD.createSession({ market, date, watchlist: WATCHLIST, rules: TD.DEFAULT_RULES, catalysts }).runToEnd().result();
  res.coach = TD.coachReview(res, market, catalysts);
  res.catalystsGathered = !!catalysts;
  const out = JSON.stringify(res);
  if (args[1]) fs.writeFileSync(args[1], out);
  console.log(JSON.stringify({ date, regime: res.regime.reason, stats: res.stats, bytes: out.length,
    trades: res.trades.map(t => `${t.ticker} ${t.setup} ${t.side} ${t.shares}sh ${t.entryTime}@${t.entry} -> ${t.exitTime}@${t.exitAvg} ${t.exitReason} ${t.r}R ${t.pnl}`),
    coach: res.coach }, null, 1));
}
