const test = require("node:test");
const assert = require("node:assert");
const db = require("../scripts/databento-futures");

const row = (date, id, symbol, c) => ({ date, id, symbol, o: c, h: c, l: c, c, v: 1 });

test("Databento: front-contract segments are ratio back-adjusted at the last day both contracts traded", () => {
  const segs = db.segments([{ d0: "2026-03-12", d1: "2026-06-01", s: 222 }, { d0: "2026-01-01", d1: "2026-03-12", s: 111 }]);
  assert.deepEqual(segs.map(s => s.id), ["111", "222"], "sorted oldest first, ids as strings");
  const rows = [row("2026-03-10", "111", "ESH6", 100), row("2026-03-11", "111", "ESH6", 100), row("2026-03-11", "222", "ESM6", 110),
    row("2026-03-12", "222", "ESM6", 121), row("2026-03-12", "111", "ESH6", 99), row("2026-03-12", "999", "ESH6-ESM6", 10)];
  const { rolls, bars } = db.backAdjust(segs, rows);
  assert.deepEqual(rolls, [{ date: "2026-03-12", measured: "2026-03-11", from: "ESH6", to: "ESM6", ratio: 1.1, gap: 10 }]);
  assert.deepEqual(bars.map(b => [b[0], +b[4].toFixed(6), +b[6].toFixed(6)]), [["2026-03-10", 110, 1.1], ["2026-03-11", 110, 1.1], ["2026-03-12", 121, 1]],
    "older bars scaled by the roll, the front contract only (no old contract after the switch, no spread)");
  assert.equal(+(121 / 110 - 1).toFixed(6), +(bars[2][4] / bars[1][4] - 1).toFixed(6), "the roll day's return is the new contract's own");
});

test("Databento: a roll with no common day stays a raw step and says so", () => {
  const { rolls, bars } = db.backAdjust(db.segments([{ d0: "2026-01-01", d1: "2026-02-01", s: 1 }, { d0: "2026-02-01", d1: "2026-03-01", s: 2 }]),
    [row("2026-01-30", "1", "A", 50), row("2026-02-02", "2", "B", 60)]);
  assert.equal(rolls[0].gap, null); assert.equal(rolls[0].ratio, 1); assert.deepEqual(bars.map(b => b[4]), [50, 60]);
});

test("Databento: CSV rows parse by header name", () => {
  const rows = db.parseCsv("ts_event,rtype,publisher_id,instrument_id,open,high,low,close,volume,symbol\n2026-03-11T00:00:00.000000000Z,35,1,4916,6800.25,6850.5,6790,6840.75,1234567,ESM6\n");
  assert.deepEqual(rows, [{ date: "2026-03-11", id: "4916", symbol: "ESM6", o: 6800.25, h: 6850.5, l: 6790, c: 6840.75, v: 1234567 }]);
  assert.throws(() => db.parseCsv("ts_event,price\n1,2"), /no ohlcv columns/);
});

test("Databento: the key goes in Basic auth to hist.databento.com and never into an error", async () => {
  process.env.DATABENTO_API_KEY = "db-secret-test"; let seen;
  const fetchImpl = async (url, o) => { seen = { url, auth: o.headers.Authorization, body: String(o.body) }; return { ok: false, status: 401, json: async () => ({ detail: "bad key" }) }; };
  await assert.rejects(db.call("metadata.get_cost", { dataset: "GLBX.MDP3" }, { fetchImpl }), e => /HTTP 401: bad key/.test(e.message) && !e.message.includes("secret"));
  assert.equal(seen.url, "https://hist.databento.com/v0/metadata.get_cost");
  assert.equal(seen.auth, `Basic ${Buffer.from("db-secret-test:").toString("base64")}`); assert.equal(seen.body, "dataset=GLBX.MDP3");
  delete process.env.DATABENTO_API_KEY;
});
