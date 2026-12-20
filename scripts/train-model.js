// Train and walk-forward test the signal filter: node scripts/train-model.js
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward", "model"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"))]));
const res = TD.trainSignalModel(market, TICKERS, TD.replayableDates(market));
fs.writeFileSync(path.join(ROOT, "data", "model.json"), JSON.stringify({ ...res, trained: new Date().toISOString() }));
const { model, ...show } = res;
console.log(JSON.stringify(show, null, 1));
