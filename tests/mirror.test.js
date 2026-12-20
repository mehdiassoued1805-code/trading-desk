// node --test tests/   The paper mirror, against a fake broker. No network, no keys.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { LIMITS, clientId, planActions, applyActions } = require("../scripts/lib/papermirror");

const ctx = (o = {}) => ({ nowSec: 1000, nyMins: 600, date: "2026-11-06", marketOpen: true, eurusd: 1.15, ...o });
const item = (o = {}) => ({ id: "a", symbol: "AAPL", side: 1, status: "OPEN", entry: 100, usd: 5750, entrySec: 900, account: "crabel_orb", ...o });
const empty = () => ({ orders: {}, log: [], lastError: null });
const fake = (fail = false) => { const sent = []; return { sent, send: async (r, b) => { if (fail) throw new Error("HTTP 500"); sent.push({ r, b }); } }; };

test("Mirror: the code can only reach Alpaca's paper address", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "scripts", "lib", "papermirror.js"), "utf8");
  assert.equal(src.match(/https:\/\/[a-z.-]+/g).join(), "https://paper-api.alpaca.markets");
  assert.equal(src.match(/\$\{PAPER\}/g).length, 1, "one request path");
});

test("Mirror: copies a fill at its dollar size in whole shares", () => {
  const [a] = planActions(empty(), [item()], ctx());
  assert.deepEqual([a.kind, a.side, a.qty], ["entry", "buy", 57]); // $5,750 at $100
  assert.equal(planActions(empty(), [item({ side: -1 })], ctx())[0].side, "sell");
});

test("Mirror: refuses old fills, closed markets, late copies, busy tickers and the position limit", () => {
  const why = (i, c, s = empty()) => planActions(s, [i], ctx(c)).map(a => a.kind === "skip" && a.reason)[0];
  assert.match(why(item({ entrySec: -500 })), /too old/);
  assert.match(why(item(), { marketOpen: false }), /closed/);
  assert.match(why(item(), { nyMins: 946 }), /close to the end/);
  assert.match(why(item({ usd: 10, entry: 900 })), /zero/);
  const open = n => ({ orders: Object.fromEntries(Array.from({ length: n }, (_, k) => [`o${k}`, { id: `o${k}`, symbol: k ? `S${k}` : "AAPL", side: "buy", qty: 1, date: "2026-11-06", status: "open" }])), log: [] });
  assert.match(why(item(), {}, open(1)), /another account/);
  assert.match(why(item({ symbol: "MSFT" }), {}, open(LIMITS.maxOpen)), /limit/);
});

test("Mirror: order size is capped", () => {
  assert.equal(planActions(empty(), [item({ usd: 1e6 })], ctx())[0].qty, Math.floor(LIMITS.maxOrderUsd / 100));
});

test("Mirror: an entry goes in once, and a closed trade exits with the same size", async () => {
  const f = fake(), s = empty();
  await applyActions(s, planActions(s, [item()], ctx()), f.send, "t");
  assert.equal(planActions(s, [item()], ctx()).length, 0, "no second order");
  await applyActions(s, planActions(s, [item({ status: "CLOSED", exitReason: "stop" })], ctx()), f.send, "t");
  assert.equal(f.sent.length, 2);
  assert.deepEqual([f.sent[1].b.side, f.sent[1].b.qty], ["sell", "57"]);
  assert.notEqual(f.sent[0].b.client_order_id, f.sent[1].b.client_order_id);
  assert.equal(s.orders.a.status, "closed");
});

test("Mirror: everything is flat before the close, and leftovers go at the next open", () => {
  const s = { orders: { a: { id: "a", symbol: "AAPL", side: "sell", qty: 5, date: "2026-11-06", status: "open" } }, log: [] };
  assert.equal(planActions(s, [item()], ctx({ nyMins: 950 }))[0].side, "buy");
  assert.equal(planActions(s, [], ctx({ marketOpen: false, nyMins: 980 })).length, 0, "no order sent while closed");
  assert.equal(planActions(s, [], ctx({ date: "2026-11-07", nyMins: 571 }))[0].reason, "left from an earlier day");
});

test("Mirror: a failed entry is not retried, a failed exit is", async () => {
  const f = fake(true), s = empty();
  await applyActions(s, planActions(s, [item()], ctx()), f.send, "t");
  assert.equal(s.orders.a.status, "skipped"); assert.ok(s.lastError);
  const o = { orders: { a: { id: "a", symbol: "AAPL", side: "buy", qty: 5, date: "2026-11-06", status: "open" } }, log: [] };
  await applyActions(o, planActions(o, [item({ status: "CLOSED", exitReason: "stop" })], ctx()), f.send, "t");
  assert.equal(o.orders.a.status, "open");
});

test("Hyperliquid: asks only for candles at the public endpoint", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "scripts", "lib", "hyperliquid.js"), "utf8");
  assert.deepEqual(src.match(/https:\/\/[a-z.-]+[^"]*/g), ["https://api.hyperliquid.xyz/info"]);
  assert.deepEqual([...new Set(src.match(/type: "[a-zA-Z]+"/g))], ['type: "candleSnapshot"']);
  for (const word of ["/exchange", "privateKey", "signature", ".env", "headers()"]) assert.ok(!src.includes(word), word);
});

test("Hyperliquid: candles fall into their window, closed only, gaps kept", () => {
  const hl = require("../scripts/lib/hyperliquid");
  const t = Date.parse("2026-11-06T00:00:00Z"), c = (min, px = "100") => ({ t: t + min * 6e4, o: px, h: px, l: px, c: px, v: "5" });
  const d = hl.toDays([c(0), c(5), c(15), c(480), c(1000)], 1, t / 1000 + 86400);
  assert.deepEqual(d.asia["2026-11-06"].map(b => b[0]), [570, 575, 585], "bar 10 is missing and stays missing");
  assert.deepEqual(d.europe["2026-11-06"].map(b => b[0]), [570]);
  assert.deepEqual(d.us["2026-11-06"].map(b => b[0]), [700], "minute 1000 UTC is bar 130 of the US window");
  assert.equal(hl.currentWindow(t / 1000 + 1000 * 60), "us");
  assert.equal(hl.currentWindow(t / 1000 + 600 * 60), "europe");
  assert.equal(hl.toDays([c(0)], 1, t / 1000 + 100).asia["2026-11-06"], undefined, "a bar still forming is ignored");
  assert.equal(hl.barStart("europe", "2026-11-06", 575), t / 1000 + 485 * 60);
});

test("Mirror: client ids are stable across restarts and fit Alpaca's limit", () => {
  assert.equal(clientId("x", "entry"), clientId("x", "entry"));
  assert.notEqual(clientId("x", "entry"), clientId("x", "exit"));
  assert.ok(clientId("2026-11-05|crabel|mirror|AAPL|600|L", "entry").length <= 48);
});
