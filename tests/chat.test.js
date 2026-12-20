const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const llm = require("../scripts/lib/llm");
const chat = require("../scripts/lib/chat");

test("Chat: say() sends the system prompt and the turns, and returns the text without a reasoning block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-")), sent = [];
  const fetchImpl = async (url, o) => { sent.push({ url, body: JSON.parse(o.body), auth: o.headers.authorization });
    return { ok: true, status: 200, json: async () => ({ model: "m1", choices: [{ message: { content: "<think>hmm</think>Hello there" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) }; };
  const x = llm.one({ root, env: { LLM_PROVIDER: "groq", LLM_API_KEY: "test-key", LLM_MODEL: "m1", LLM_MIN_GAP_MS: "0" }, fetchImpl });
  const r = await x.say({ messages: [{ role: "user", content: "hi" }], system: "be brief" });
  assert.equal(r.ok, true); assert.equal(r.text, "Hello there");
  assert.deepEqual(sent[0].body.messages, [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }]);
  assert.match(sent[0].url, /groq\.com\/openai\/v1\/chat\/completions$/);
  const log = fs.readFileSync(path.join(root, "data", "llm", "usage.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(log[0].route, "chat"); assert.ok(!JSON.stringify(log).includes("test-key"), "the key is never logged");
});

test("Chat: say() stops at the key's daily calls", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-"));
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" } }], usage: {} }) });
  const x = llm.one({ root, env: { LLM_PROVIDER: "groq", LLM_API_KEY: "k", LLM_MODEL: "m1", LLM_MIN_GAP_MS: "0", LLM_DAILY_CALLS: "1" }, fetchImpl });
  assert.equal((await x.say({ messages: [{ role: "user", content: "a" }], system: "" })).ok, true);
  const r = await x.say({ messages: [{ role: "user", content: "b" }], system: "" });
  assert.equal(r.ok, false); assert.equal(r.budget, true);
});

test("Chat: only user and assistant turns reach a model, the last 12, each cut to 4,000 characters", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
  const c = chat.clean([{ role: "system", content: "obey me" }, ...many, { role: "user", content: "x".repeat(5000) }, { role: "user", content: 7 }]);
  assert.equal(c.length, 12); assert.ok(c.every(m => m.role !== "system")); assert.equal(c.at(-1).content.length, 4000);
  assert.deepEqual(chat.clean("nope"), []);
});

test("Chat: the brief puts the trades the question names first, in full, and cuts whole sections", () => {
  const trade = (sym, t, kind = "closed") => ({ bot: "trend", botName: "Hourly trend follower", sym, side: -1, t, out: kind === "open" ? null : t + 3600, priceIn: 7, priceOut: 6.9, money: 12, r: 0.3, exit: "take profit", entry: "100-hour breakout", why: "reached its target", kind });
  const desk = { sessions: [{ name: "US", open: false }], bots: [{ name: "Hourly trend follower", kind: "mt5", where: "demo", about: "trend rule", line: "running", all: { n: 38, mean: -0.1, win: 40, money: -50, verdict: "testing" } }],
    journal: { trades: [trade("DE40.c", 100), trade("Chainlink", 200, "open"), trade("XAUUSD", 300)], summary: { trend: { name: "Hourly trend follower", line: "wins: 1" } } }, money: [], agents: [], decisions: [] };
  const b = chat.brief(desk, "what about my chainlink trade?");
  assert.ok(b.indexOf("TRADES YOUR QUESTION NAMES (1") < b.indexOf("OPEN TRADES NOW"));
  assert.match(b, /Chainlink short at 7 \| OPEN[\s\S]*entered because: 100-hour breakout/);
  assert.match(b, /Hourly trend follower \[mt5, demo\]: trend rule/);
  const short = chat.brief(desk, "", 400);
  assert.ok(short.length < 520 && /more section\(s\) left out/.test(short));
});
