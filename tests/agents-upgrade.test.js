// node --test tests/   The desk upgrade of 2026-12-01: the Risk Manager's desk-wide view, the agents'
// memory recall, the work queue, the agents' investigations, and the council's challenge round and veto.
// Fixtures only: nothing here reads MetaTrader or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const R = require("../scripts/lib/deskrisk.js");
const recall = require("../scripts/lib/recall.js");
const Q = require("../scripts/lib/workqueue.js");
const A = require("../scripts/lib/analysts.js");
const C = require("../scripts/council.js");
const W = require("../scripts/desk-work.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-upgrade-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const NOW = Date.parse("2026-12-01T12:00:00Z"), T = s => Date.parse(s) / 1000;
const acct = o => ({ ok: true, balance: 10000, equity: 10000, margin: 0, marginLevel: 0, algo: true, open: [], closed: [], experts: [], ...o });
const pos = o => ({ ticket: 1, symbol: "USTEC.c", magic: 20261124, side: 1, volume: 1, price: 100, sl: 99, tp: 0, profit: 0, atStop: -100, ...o });

test("Risk: a quiet desk is ok, and halts only stop the account the desk places orders on", () => {
  assert.equal(R.assess({ ledgers: { main: acct(), gold: acct() }, now: NOW }).level, "ok");
  // Down 6% today on the main demo: a halt until the end of the UTC day.
  const main = R.assess({ ledgers: { main: acct({ equity: 9400, closed: [{ close: T("2026-12-01T09:00:00Z"), profit: 0 }] }), gold: acct() }, now: NOW });
  assert.equal(main.level, "halt"); assert.equal(main.halt.on, true); assert.equal(main.halt.until, "2026-12-01T23:59:59.000Z"); assert.equal(main.halt.account, "main");
  // The same loss on the gold demo (the user's robots): an alert, no halt.
  const gold = R.assess({ ledgers: { main: acct(), gold: acct({ balance: 9200, equity: 9200, closed: [{ close: T("2026-12-01T10:00:00Z"), profit: -800 }] }) }, now: NOW });
  assert.equal(gold.halt.on, false); assert.equal(gold.level, "alert"); assert.match(gold.checks[0].text, /-8\.0% on the day.*your call/);
  // Yesterday's losses do not count against today.
  assert.equal(R.assess({ ledgers: { main: acct({ balance: 9200, equity: 9200, closed: [{ close: T("2026-11-30T10:00:00Z"), profit: -800 }] }) }, now: NOW }).level, "ok");
});

test("Risk: stops, open risk, margin, Algo Trading, a robot attached twice, one bet in many bots", () => {
  const L = { main: acct({ open: [pos({ sl: 0, atStop: null }), pos({ ticket: 2, magic: 0, symbol: "US500.c", sl: 0, atStop: null })] }) };
  const r = R.assess({ ledgers: L, now: NOW }), ids = r.checks.map(c => `${c.level}:${c.id}`);
  assert.ok(ids.includes("alert:nostop:main:1"), "a robot's trade without a stop is an alert"); assert.ok(ids.includes("watch:nostop:main:2"), "your own is a watch");
  assert.ok(ids.includes("watch:bucket:equity indices:long"), "two long index CFDs are one bet");
  assert.equal(R.assess({ ledgers: { main: acct({ open: [pos({ atStop: -2600 })] }) }, now: NOW }).halt.on, true, "26% at the stops (limit 25%)");
  assert.equal(R.assess({ ledgers: { main: acct({ open: [pos({ atStop: -1800 })] }) }, now: NOW }).halt.on, false, "9 trend trades at 2% fit");
  assert.equal(R.assess({ ledgers: { main: acct({ open: [pos({ atStop: -1600 })] }) }, now: NOW }).level, "alert");
  assert.equal(R.assess({ ledgers: { main: acct({ margin: 5000, marginLevel: 120, open: [pos()] }) }, now: NOW }).halt.on, true);
  assert.match(R.assess({ ledgers: { main: acct({ algo: false }) }, now: NOW }).checks[0].text, /Algo Trading is OFF/);
  const twice = R.assess({ ledgers: { main: acct({ experts: [{ name: "HourlyBreakout", symbol: "XAUUSD", tf: "M5" }, { name: "HourlyBreakout", symbol: "XAUUSD", tf: "H1" }] }) }, now: NOW });
  assert.match(twice.checks[0].text, /attached 2 times on XAUUSD/);
  assert.deepEqual(R.legs("USDJPY"), [["USD", 1], ["JPY", -1]]); assert.deepEqual(R.legs("XAUUSD.ecn"), [["gold", 1]]);
  assert.equal(R.assess({ ledgers: { main: { ok: false, reason: "closed" } }, bots: [{ id: "rsi2", name: "RSI(2)", trial: "x", up: false, line: "down" }], now: NOW }).checks.length, 2, "unread demo and a forward test that is down");
});

test("Recall: the desk's records answer before an investigation starts", () => {
  const idx = recall.index(recall.corpus(tmp)); // an empty desk still has its standing findings
  assert.equal(recall.prior(idx, "scalping gold on the 1-minute chart").verdict, "known failure");
  assert.equal(recall.prior(idx, "multi-timeframe trend agreement filter").finding.id, "mtf-agree");
  assert.equal(recall.prior(idx, "carry trade currencies monthly").verdict, "new");
  assert.notEqual(recall.prior(idx, "limit order book imbalance").verdict, "known failure", "one shared word is not the same idea");
  assert.equal(recall.outcome({ promising: true }), "passed"); assert.equal(recall.outcome({ status: "FAIL" }), "failed");
  assert.equal(recall.outcome({ n: 150, mean: -0.1 }), "failed"); assert.equal(recall.outcome(null), "open");
});

test("Work queue: answered questions are not redone, dependencies wait, one agent cannot hog a cycle", async () => {
  const S = Q.createState(), H = { x: () => ({ summary: "ok", findings: [{ text: "f" }] }), boom: () => { throw new Error("no data"); } };
  assert.ok(Q.enqueue(S, { key: "a", kind: "x", owner: "Coach" }, 1));
  assert.equal(Q.enqueue(S, { key: "a", kind: "x" }, 1), null, "same question, still open");
  const b = Q.enqueue(S, { key: "b", kind: "x", owner: "Coach", dependsOn: ["t99"] }, 1);
  const c = Q.enqueue(S, { key: "c", kind: "x", owner: "Researcher", dependsOn: [b.id] }, 1);
  await Q.cycle(S, {}, H, { now: 2 });
  assert.equal(S.tasks.find(t => t.key === "c").status, "done", "its dependency ran first in the same cycle");
  Q.enqueue(S, { key: "a", kind: "x" }, 3); Q.enqueue(S, { key: "a", kind: "x" }, 4);
  assert.equal(S.metrics.repeatsAvoided, 1, "a repeat of answered work is counted once and not run");
  for (let i = 0; i < 5; i++) Q.enqueue(S, { key: `cap${i}`, kind: "x", owner: "Coach", priority: 90 }, 5);
  Q.enqueue(S, { key: "other", kind: "x", owner: "Researcher", priority: 10 }, 5);
  const run = await Q.cycle(S, {}, H, { now: 6, perAgent: 2 });
  assert.equal(run.byAgent.Coach, 2); assert.equal(run.byAgent.Researcher, 1, "the low-priority agent still gets its turn");
  const f = Q.enqueue(S, { key: "f", kind: "boom", owner: "Coach" }, 7);
  for (let i = 0; i < 3; i++) await Q.cycle(S, {}, H, { now: 8 + i });
  assert.equal(f.status, "failed"); assert.equal(f.attempts, 3); assert.equal(S.metrics.failed, 1);
  assert.ok(c.followUps.length === 0 && c.id);
});

test("Work queue: a risk problem stays open until it clears, and comes back as a new task", async () => {
  const S = Q.createState(), cand = { key: "risk.watch:day:main", kind: "risk.watch", owner: "Risk Manager", title: "down", data: { id: "day:main", since: 0 } };
  Q.enqueue(S, cand, 1);
  await Q.cycle(S, { risk: { checks: [{ id: "day:main", level: "halt", text: "down" }] } }, A.HANDLERS, { now: 2 });
  assert.equal(S.tasks[0].status, "open");
  await Q.cycle(S, { risk: { checks: [] } }, A.HANDLERS, { now: 3 });
  assert.equal(S.tasks[0].status, "done"); assert.equal(S.metrics.problemsResolved, 1);
  assert.ok(Q.enqueue(S, cand, 4), "the same problem later is a new task, not a repeat");
});

// Seeded trades: `bad` loses in the given condition (Monday), everything else is a coin flip around 0.
function trades(n, { bad = 0, seed = 3 } = {}) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32), out = [];
  for (let i = 0; i < n; i++) {
    const t = T("2026-09-07T10:00:00Z") + i * 86400 * 0.7, monday = new Date(t * 1000).getUTCDay() === 1;
    out.push({ t, out: t + 3600, sym: "US500.c", side: 1, r: (rnd() - 0.5) * 2 + (monday ? -bad : 0), money: 0, exit: "stop loss" });
  }
  return out;
}
const ctxOf = list => ({ bots: [{ bot: { id: "b", name: "Bot B" }, trades: list, k: "r", mem: { stats: { n: list.length, mean: 0, t: 0, verdict: "testing" } } }], idx: recall.index(recall.corpus(tmp)), risk: { checks: [] } });

test("Analysts: statistics the agents rely on", () => {
  assert.deepEqual(A.holm([0.01, 0.04, 0.03]).map(v => +v.toFixed(2)), [0.03, 0.06, 0.06]);
  assert.ok(A.welch([1, 1.1, 0.9, 1.2], [0, 0.1, -0.1, 0.05]).t > 5);
  assert.ok(A.streakP(100, 0.5, 6) > 0.4 && A.streakP(100, 0.5, 6) < 0.9, "6 losses in a row in 100 fair trades is common");
  assert.ok(A.streakP(100, 0.3, 12) < 0.01, "12 in a row at a 30% loss rate is not luck");
});

test("Analysts: a real weak condition is found, re-checked on unseen trades, and only then becomes a lesson", () => {
  const ctx = ctxOf(trades(200, { bad: 0.9 }));
  const split = A.HANDLERS["regime.split"]({ data: { bot: "b" } }, ctx);
  assert.match(split.findings[0].text, /^Monday:.*worse/); assert.equal(split.followUps[0].kind, "verify.holdout");
  const v = A.HANDLERS["verify.holdout"]({ data: split.followUps[0].data }, ctx);
  assert.equal(v.findings[0].verdict, "confirmed"); assert.equal(v.followUps[0].kind, "head.proposal");
  // Pure noise: nothing passes Holm, so nothing goes on.
  const noise = A.HANDLERS["regime.split"]({ data: { bot: "b" } }, ctxOf(trades(200, { seed: 11 })));
  assert.match(noise.findings[0].text, /No condition differs/); assert.equal(noise.followUps.length, 0);
});

test("Analysts: the Coach tells normal losing from a recurring weakness, the Head Trader drops known failures", () => {
  const fair = A.HANDLERS["coach.review"]({ data: { bot: "b" } }, ctxOf(trades(120, { seed: 5 })));
  assert.match(fair.summary, /within chance|cluster/);
  const run = trades(60, { seed: 5 }).map((t, i) => ({ ...t, r: i >= 20 && i < 40 ? -1 : 1 }));
  assert.match(A.HANDLERS["coach.review"]({ data: { bot: "b" } }, ctxOf(run)).summary, /beyond chance/);
  const known = A.HANDLERS["head.proposal"]({ key: "k", data: { bot: "b", text: "scalping gold 1-minute spread", hypothesis: "h", rule: "r" } }, ctxOf([]));
  assert.equal(known.avoided, "known failure"); assert.equal(known.proposal, undefined);
  const fresh = A.HANDLERS["head.proposal"]({ key: "k", why: "w", data: { bot: "b", text: "carry trade monthly currencies", hypothesis: "h", rule: "r" } }, ctxOf([]));
  assert.equal(fresh.proposal.status, "awaiting your yes");
});

test("Council: a challenge round on every motion, and the Risk Manager's no is a veto", () => {
  const row = { key: "hl|hl|europe|turtle_soup", setup: "turtle_soup", session: "europe", unit: "R", n: 60, days: 8, mean: -0.6, t: -3, ci: [-0.9, -0.3], status: "COLLECTING" };
  const [m] = C.motions({ sb: { rows: [row] }, lab: { books: [] }, state: { suspended: {}, agentOff: {}, meetings: [] } });
  assert.ok(m.review.assumptions.length && m.review.against.length);
  assert.ok(m.review.missing.some(x => /under the 100/.test(x)) && m.review.missing.some(x => /8 days/.test(x)));
  assert.equal(m.veto, false); assert.equal(m.passed, true);
  // agentOn with a worse record: the Risk Manager says no and the motion cannot pass whatever the count.
  const lab = { books: [{ id: "hl-asia", kind: "live", rows: [{ days: 9 }], agent: { fixed: -0.1, learned: -0.2, gap: -0.1, ci: [0.01, 0.2], resized: 40, policy: [] } }] };
  const [on] = C.motions({ sb: { rows: [] }, lab, state: { suspended: {}, agentOff: { "hl-asia": { since: "x" } }, meetings: [] } });
  assert.equal(on.kind, "agentOn"); assert.equal(on.veto, true); assert.equal(on.passed, false);
});

test("Desk work: one cycle turns events into answers, keeps them, and repeats nothing the next hour", async () => {
  const ctx = { ...ctxOf(trades(200, { bad: 0.9 })), papers: [], council: null, today: "2026-12-01", week: "2026-W49" };
  ctx.risk = { checks: [{ id: "algo:main", level: "alert", text: "Algo Trading is OFF" }] };
  const file = path.join(tmp, "work.json"), log = path.join(tmp, "work.jsonl");
  const a = await W.run(ctx, { file, log, now: NOW });
  const kinds = a.answers.map(x => x.kind);
  for (const k of ["coach.review", "regime.split", "verify.holdout"]) assert.ok(kinds.includes(k), k);
  assert.equal(a.S.tasks.find(t => t.kind === "risk.watch").status, "open", "the risk check is still there");
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, a.answers.length);
  const b = await W.run(ctx, { file, log, now: NOW + 3600e3 });
  assert.equal(b.run.done, 0, "nothing new happened: no work redone"); assert.ok(b.S.metrics.repeatsAvoided >= 1);
  assert.match(W.note(b.S, ctx.risk), /# Work Queue[\s\S]*Investigations completed/);
});
