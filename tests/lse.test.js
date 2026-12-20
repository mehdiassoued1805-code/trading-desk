const test = require("node:test");
const assert = require("node:assert");
const lse = require("../scripts/lib/lse");

test("LSE: desk symbols map to LSE markets", () => {
  assert.deepEqual(lse.map("ES=F"), ["futures", "SP500"]);
  assert.deepEqual(lse.map("BTC-USD"), ["crypto", "BTCUSDT"]);
  assert.deepEqual(lse.map("EURUSD=X"), ["forex", "EUR_USD"]);
  assert.deepEqual(lse.map("^GSPC"), ["indices", "SPX"]);
  assert.deepEqual(lse.map("NVDA"), ["us_stocks", "NVDA"]);
  assert.equal(lse.map("NKD=F"), null);
});

test("LSE: CSV candles become [unix s, o, h, l, c, v] in UTC, and bad rows are dropped", () => {
  const rows = lse.parseCsv('"time","open","high","low","close","volume","trades"\n"2026-12-11 14:30:00",1,2,0.5,1.5,100,7\n"2026-12-11 14:35:00",x,2,1,1,1,1\n');
  assert.deepEqual(rows, [[Date.parse("2026-12-11T14:30:00Z") / 1000, 1, 2, 0.5, 1.5, 100]]);
  assert.throws(() => lse.parseCsv('"time","price"\n"2026-12-11 14:30:00",1'), /no candle columns/);
});

test("LSE: US stocks keep the regular session only", () => {
  const t = iso => Date.parse(iso) / 1000, row = s => [t(s), 1, 1, 1, 1, 1];
  // 14:25 UTC is 9:25 New York in December (out), 14:30 is 9:30 (in), 21:00 is 16:00 (out); a 1h bar from 9:00 overlaps the open (in)
  assert.deepEqual(lse.regular([row("2026-12-11T14:25:00Z"), row("2026-12-11T14:30:00Z"), row("2026-12-11T21:00:00Z")], 5).map(r => r[0]), [t("2026-12-11T14:30:00Z")]);
  assert.equal(lse.regular([row("2026-12-11T14:00:00Z")], 60).length, 1);
});

test("LSE: the key goes in the X-API-Key header and never into an error", async () => {
  process.env.LSE_KEY = "secret-test-key"; let seen = null;
  const fetchImpl = async (url, o) => { seen = { url, key: o.headers["X-API-Key"] }; return { ok: false, status: 403, json: async () => ({ message: "history-limit" }) }; };
  await assert.rejects(lse.candles("us_stocks", "AAPL", "1d", "2000-01-01", "2999-01-01", { fetchImpl }), e => /HTTP 403: history-limit/.test(e.message) && !e.message.includes("secret"));
  assert.equal(seen.key, "secret-test-key"); assert.match(seen.url, /^https:\/\/download\.londonstrategicedge\.com\/v3\/export\?market=us_stocks&symbol=AAPL/);
  delete process.env.LSE_KEY;
});

test("LSE bars: candles become New York days of regular-session bars, summer and winter time alike", () => {
  const { toDays } = require("../scripts/lse-bars");
  const day = (startIso, n) => Array.from({ length: n }, (_, i) => [Date.parse(startIso) / 1000 + i * 300, 1, 2, 0.5, 1.5, 10]);
  // 13:00 UTC is 9:00 New York in July (EDT) and 8:00 in January (EST); 96 bars cover 8 hours
  const d = toDays([...day("2026-07-01T13:00:00Z", 96), ...day("2026-01-05T13:00:00Z", 96), ...day("2026-03-02T14:30:00Z", 30)]);
  assert.deepEqual(Object.keys(d).sort(), ["2026-01-05", "2026-07-01"], "a day with too few bars is left out");
  assert.equal(d["2026-07-01"][0][0], 570); assert.equal(d["2026-07-01"].at(-1)[0], 955);
  assert.equal(d["2026-01-05"][0][0], 570); assert.ok(d["2026-07-01"].every(b => b[0] >= 570 && b[0] < 960));
});

test("LSE bars: a file that covers the years only gets its new days, and a re-adjusted price fetches everything again", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lsebars-")); process.env.LSE_BARS_DIR = dir;
  delete require.cache[require.resolve("../scripts/lse-bars")];
  const bars = require("../scripts/lse-bars"), real = lse.candles, realGet = lse.get, realUsage = lse.usage, calls = [];
  lse.get = async () => ({ measured_rows: 1000 }); lse.usage = async () => ({ rows: { per_day: 12_500_000, used_today: 0 } }); // the row check, offline
  const iso = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  const session = (date, px) => Array.from({ length: 78 }, (_, i) => [Date.parse(`${date}T14:00:00Z`) / 1000 + i * 300, px, px, px, px, 1]); // 14:00 UTC is 9:00 or 10:00 New York: 72 session bars either way
  const days = { [iso(1900)]: [[570, 1, 1, 1, 10, 1]], [iso(3)]: session(iso(3), 10).map(r => [600, ...r.slice(1)]) };
  fs.writeFileSync(path.join(dir, "SPY.json"), JSON.stringify({ days }));
  try {
    lse.candles = async (m, s, tf, from, to) => { calls.push([from, to]); return [...session(iso(3), 10), ...session(iso(2), 11)]; };
    const r = await bars.run(["SPY"]);
    assert.deepEqual(calls, [[iso(3), iso(1)]], "one request, from the last day it has");
    assert.ok(r.changed && Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "SPY.json"), "utf8")).days).includes(iso(2)));
    calls.length = 0; fs.writeFileSync(path.join(dir, "SPY.json"), JSON.stringify({ days })); // its last day's price now differs by half: a split
    lse.candles = async (m, s, tf, from, to) => { calls.push([from, to]); return session(iso(3), 5); };
    await bars.run(["SPY"]);
    assert.equal(calls.length, 6, "the top-up, then the five years again");
  } finally { lse.candles = real; lse.get = realGet; lse.usage = realUsage; delete process.env.LSE_BARS_DIR; }
});

test("LSE bars: the nightly download stops while RESERVE rows are still left for the charts", () => {
  const { fits, RESERVE } = require("../scripts/lse-bars");
  const rows = used => ({ per_day: 12_500_000, used_today: used });
  assert.equal(fits(rows(0), 250_000), true);
  assert.equal(fits(rows(12_500_000 - RESERVE - 250_000), 250_000), true, "exactly up to the reserve is fine");
  assert.equal(fits(rows(12_500_000 - RESERVE - 249_999), 250_000), false);
  assert.equal(fits(rows(12_328_453), 1_000), false, "a day already past the reserve downloads nothing");
});
