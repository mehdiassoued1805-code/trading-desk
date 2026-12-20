// My Practice's AI coach (scripts/lib/practicecoach.js): reply cleaning, the size cut, and key fallback, with a fake AI.
const test = require("node:test");
const assert = require("node:assert/strict");
const { coach, clean, fit } = require("../scripts/lib/practicecoach");

test("clean keeps 3 plain notes and only the session's tickers", () => {
  const v = { notes: [{ title: " Look  at NVDA ", text: "Setup now.", tone: "good", look: { sym: "NVDA", tf: "5m" } }, { title: "x", text: "y", tone: "loud", look: { sym: "EVIL" } }, { title: "", text: "no title" }, { title: "a", text: "b" }, { title: "c", text: "d" }] };
  const n = clean(v, ["NVDA", "AAPL"]);
  assert.equal(n.length, 3);
  assert.deepEqual(n[0], { title: "Look at NVDA", text: "Setup now.", tone: "good", look: { sym: "NVDA", tf: "5m" } });
  assert.equal(n[1].tone, "info"); assert.equal(n[1].look, null);
  assert.deepEqual(clean(null, []), []);
});

test("fit drops the longest lists first and stays under the cap", () => {
  const snap = { chart: { sym: "NVDA" }, activity: Array.from({ length: 200 }, (_, i) => `step ${i} `.repeat(5)) };
  const t = fit(snap, 2000);
  assert.ok(t.length <= 2000); assert.equal(JSON.parse(t).chart.sym, "NVDA");
});

test("coach tries the next key when one fails, and refuses an empty chart", async () => {
  const key = (ok, text) => ({ on: true, used: () => 0, capCalls: 10, provider: ok ? "groq" : "gemini", routes: { analysis: { model: "m" } }, say: async () => (ok ? { ok: true, text, model: "m" } : { ok: false, reason: "429" }) });
  const create = () => ({ pool: [key(false), key(true, '```json\n{"notes":[{"title":"Watch AAPL","text":"Near your line.","tone":"info","look":{"sym":"AAPL"}}]}\n```')] });
  assert.equal((await coach({ snap: {}, create, now: 1e12 })).ok, false);
  const r = await coach({ snap: { chart: { sym: "NVDA" }, tickers: ["AAPL"] }, create, now: 2e12 });
  assert.equal(r.ok, true); assert.equal(r.provider, "groq"); assert.equal(r.notes[0].look.sym, "AAPL");
  assert.match((await coach({ snap: { chart: { sym: "NVDA" } }, create, now: 2e12 + 1000 })).reason, /under a minute/);
});
