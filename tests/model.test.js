// node --test tests/   The signal filter: causal features, honest walk-forward gate.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
if (!fs.existsSync(path.join(ROOT, "data", "bars", "SPY.json"))) return void test("needs downloaded price data (see README)", { skip: true }, () => {});
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward", "model"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const TICKERS = ["AAPL", "NVDA", "TSLA", "AMD", "COIN", "PLTR"];
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"))]));
const dates = TD.replayableDates(market).slice(0, 32);

test("Features use only bars up to the signal", () => {
  const d = dates.at(-1), cut = 720;
  const rows = m => TD.signalRows(m, ["TSLA"], d, {}).filter(r => r.r != null);
  const scr = JSON.parse(JSON.stringify(market));
  scr.TSLA.days[d] = scr.TSLA.days[d].map(b => (b[0] > cut ? [b[0], 1, 999, 0.5, 2, 1e9] : b));
  const early = rs => rs.filter(r => r.x[TD.FEATURES.indexOf("time of day")] * 390 + 570 <= cut - 60).map(r => r.x);
  assert.deepStrictEqual(early(rows(scr)), early(rows(market)));
});

test("Walk-forward training reports unseen scores and only activates when both halves improve", () => {
  const m = TD.trainSignalModel(market, TICKERS, dates, { start: 20, step: 4 });
  assert.ok(m.oos.examples > 0 && m.oos.auc >= 0 && m.oos.auc <= 1);
  if (m.active) {
    assert.ok(m.gate.first.kept > m.gate.first.all + 0.03);
    assert.ok(m.gate.second.kept > m.gate.second.all + 0.03);
  }
  const p = TD.predictLogistic(m.model, Array(TD.FEATURES.length).fill(0));
  assert.ok(p > 0 && p < 1);
});
