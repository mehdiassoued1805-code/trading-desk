const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
for (const f of ["core", "structure"]) require(path.join(__dirname, "..", "src", f + ".js"));
require(path.join(__dirname, "..", "app", "explain.js"));
const TD = globalThis.TD;

const fromCloses = cs => cs.map((c, i) => { const o = i ? cs[i - 1] : c; return [570 + 5 * i, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c, 1000]; });

test("Explain: a buy after a break up names the structure, the broken level and VWAP", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 13, 14, 15]);
  const n = bars.length, ind = { vwap: Array(n).fill(12), ema20: Array(n).fill(12.5) };
  const txt = TDExplain({ bars, ind, levels: [{ price: 13.5, label: "OR high" }, { price: 16, label: "PDH" }], sameDay: true }, 10,
    { side: "long", entry: 14, target: 17, strategy: "Opening Range Breakout with stretch" });
  assert.match(txt, /^Opening-range breakout: structure bullish \(last BOS up at 13\.2\)/);
  assert.match(txt, /broke above the OR high \(13\.5\)/);
  assert.match(txt, /price above VWAP and EMA 20/);
  assert.match(txt, /Against it: the PDH \(16\) sat between entry and target/);
});

test("Explain: a sell against a bullish structure is called counter-trend, and uses no later bars", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 13, 14, 15, 9, 8]);
  const n = bars.length, ind = { vwap: Array(n).fill(12), ema20: Array(n).fill(12) };
  const txt = TDExplain({ bars, ind, levels: [], sameDay: false }, 11, { side: "short", entry: 15, target: 12, strategy: "Turtle Soup (failed 20-bar breakout)" });
  assert.match(txt, /counter-trend: structure was still bullish/);
  assert.doesNotMatch(txt, /CHoCH down/, "the later drop is not visible at the entry bar");
});
