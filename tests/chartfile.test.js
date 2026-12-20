// node --test tests/   The file the TradingDesk indicator draws (scripts/alerts.js, chartFile).
const test = require("node:test");
const assert = require("node:assert");
const { chartFile } = require("../scripts/alerts.js");

test("Chart file: ends with the newest candle it has seen, in the broker's time", () => {
  const raw = Array.from({ length: 60 }, (_, i) => { const c = 100 + Math.sin(i / 4) * 5; return [1e6 + i * 300, c - 0.2, c + 1, c - 1, c, 10]; });
  const text = chartFile("XAUUSD", raw, [], 7200, []), rows = text.trim().split("\r\n");
  assert.equal(rows.at(-1), `E,${1e6 + 59 * 300 + 7200}`);
  assert.ok(text.endsWith("\r\n") && rows.some(r => r.startsWith("I,Trading Desk - XAUUSD 5m")));
});
