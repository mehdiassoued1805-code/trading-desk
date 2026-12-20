// node --test tests/   Wire, the News Monitor, on fixed inputs. No network.
const test = require("node:test");
const assert = require("node:assert");
const { parseRss, tagsOf, stressOf, moveFrom, line } = require("../scripts/lib/wire");

test("parses RSS items and drops ones without a date or link", () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[Nvidia shares slide &amp; chip stocks fall]]></title><link>https://finance.yahoo.com/a</link><pubDate>Mon, 09 Nov 2026 15:04:00 +0000</pubDate></item>
    <item><title>No date</title><link>https://x.com/b</link></item>
    <item><title>Bad link</title><link>javascript:alert(1)</link><pubDate>Mon, 09 Nov 2026 15:04:00 +0000</pubDate></item>
  </channel></rss>`;
  const r = parseRss(xml);
  assert.equal(r.length, 1);
  assert.equal(r[0].title, "Nvidia shares slide & chip stocks fall");
  assert.equal(r[0].at, Date.UTC(2026, 10, 9, 15, 4) / 1000);
});

test("tags headlines by what they touch", () => {
  assert.deepEqual(tagsOf("Apple beats earnings, raises guidance"), ["earnings"]);
  assert.ok(tagsOf("Stocks tumble in tech selloff as Fed holds").includes("macro"));
  assert.deepEqual(tagsOf("A quiet day"), []);
});

test("reads a move against yesterday's close, null when the chart has no price", () => {
  const m = moveFrom("SPY", { chart: { result: [{ meta: { regularMarketPrice: 98, chartPreviousClose: 100, regularMarketTime: 5 } }] } });
  assert.equal(m.pct, -2);
  assert.equal(moveFrom("SPY", { chart: { result: [{ meta: {} }] } }), null);
});

test("market stress: a gauge past its limit, or a third of the watchlist down 2%", () => {
  const calm = stressOf([{ name: "S&P 500", pct: -0.4, limit: -1.5 }], []);
  assert.equal(calm.on, false);
  assert.equal(stressOf([{ name: "S&P 500", pct: -1.8, limit: -1.5 }], []).on, true);
  const moves = [-3, -2.5, -2, 0.5, 1, 0.2].map(pct => ({ pct }));
  const s = stressOf([], moves);
  assert.equal(s.on, true);
  assert.match(s.why[0], /3 of 6/);
});

test("the agent's line names stress and movers", () => {
  const w = { gauges: [{ name: "S&P 500", pct: -2.1, limit: -1.5 }], moves: [{ symbol: "NVDA", pct: -5.2, moving: true }], items: [{ fresh: true }], stress: { on: true, why: ["S&P 500 -2.1%"] } };
  assert.equal(line(w), "Market stress: S&P 500 -2.1%. Moving: NVDA -5.2%. 1 new headlines.");
  assert.equal(line(null), "first check pending");
});
