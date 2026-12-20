// node --test tests/   The forward lab (scripts/forward-lab.js): the append-only record, the
// learner and the note. Nothing here fetches, or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Lab = require("../scripts/forward-lab.js");
const { TD } = require("../scripts/lib/deskrun.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-lab-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const day = d => new Date(Date.UTC(2026, 10, 16 + d)).toISOString().slice(0, 10);
const trade = (d, setup, r, k = 0) => ({ id: `zones|${setup}|${day(d)}|NQ=F|${k}`, book: "zones", setup, symbol: "NQ=F", date: day(d), market: "futures", side: 1, entry: 100, stop: 99, exit: 100 + r, r, exitReason: r > 0 ? "target" : "stop",
  entryLimit: false, tags: ["zone sigma"], mfeR: r > 0 ? r : 0.2, builtIn: { spread: 0, slip: 0, fees: 0, funding: 0 } });

test("Lab: the record is append only, starts after the start date and never takes a trade twice", () => {
  const dir = path.join(tmp, "rec"), start = day(0);
  const first = Lab.record([trade(0, "zone break", 1), trade(1, "zone break", 1), trade(2, "zone break", -1)], { dir, start });
  assert.deepEqual(first.map(t => t.date), [day(1), day(2)], "the start day itself is not forward");
  assert.equal(first[0].kind, "lab"); assert.equal(first[0].notional, 100000);
  // The same day again with another result (a revised bar): the first record stands.
  const again = Lab.record([{ ...trade(1, "zone break", -1) }, trade(3, "zone break", 2)], { dir, start });
  assert.deepEqual(again.map(t => [t.date, t.r]), [[day(1), 1], [day(2), -1], [day(3), 2]]);
  assert.equal(fs.readFileSync(path.join(dir, "trades.jsonl"), "utf8").trim().split("\n").length, 3);
});

test("Lab: the learner sizes a day from earlier days only, cuts what lost and presses what won", () => {
  // Ten days, four trades a day of each method: "zone fade" always loses 1R, "zone break" always wins 1R.
  const trades = []; for (let d = 1; d <= 10; d++) for (let k = 0; k < 4; k++) trades.push({ ...trade(d, "zone fade", -1, k) }, { ...trade(d, "zone break", 1, k) });
  const L = Lab.learn(trades, Lab.labKeys), x = (d, setup) => [...new Set(L.trades.filter(t => t.date === day(d) && t.setup === setup).map(t => t.x))];
  assert.deepEqual(x(1, "zone fade"), [1], "nothing is known on the first day");
  assert.deepEqual(x(4, "zone fade"), [1], "three earlier days are not 8 trades in each half");
  assert.deepEqual(x(6, "zone fade"), [0.5]); assert.deepEqual(x(6, "zone break"), [1.5]);
  assert.ok(L.learned > L.fixed && L.fixed === 0, `${L.learned} against ${L.fixed}`);
  assert.deepEqual(L.lessons.map(l => [l.trait, l.x]).sort(), [["method zone break", 1.5], ["method zone fade", 0.5]]);
  assert.equal(L.helps, true);
  // A book with no pattern learns nothing and is not resized.
  const rand = TD.rng(3), noise = []; for (let d = 1; d <= 10; d++) for (let k = 0; k < 4; k++) noise.push(trade(d, "zone fade", rand() < 0.5 ? 1 : -1, k));
  assert.equal(Lab.learn(noise, Lab.labKeys).helps, false);
});

test("Lab: zone trades carry an id, their traits, costs and how far they went their way", () => {
  const rand = TD.rng(7), units = []; let px = 100; const hist = [];
  for (let d = 0; d < 40; d++) {
    const bars = []; for (let i = 0; i < 80; i++) { const o = px; px *= 1 + (rand() - 0.5) * 0.004; bars.push([i, o, Math.max(o, px) * 1.0003, Math.min(o, px) * 0.9997, px, 0]); }
    if (d >= 25) units.push({ symbol: "NQ=F", date: day(d), bars, prior: hist.slice(), market: "futures" });
    hist.push({ open: bars[0][1], high: Math.max(...bars.map(b => b[2])), low: Math.min(...bars.map(b => b[3])), close: px });
  }
  const found = Lab.zoneTrades(units);
  assert.ok(found.length > 20);
  assert.equal(new Set(found.map(t => t.id)).size, found.length, "one id a trade");
  for (const t of found) { assert.ok(Lab.BOOKS.zones.setups.includes(t.setup), t.setup); assert.ok(t.mfeR >= 0 && t.tags.length === 2 && t.builtIn.fees === 1); }
  assert.ok(found.filter(t => t.setup === "zone fade").every(t => t.entryLimit) && found.filter(t => t.setup !== "zone fade").every(t => !t.entryLimit));
  const win = found.find(t => t.exitReason === "target"); assert.ok(win.mfeR >= 2, "a 2R winner went at least 2R its way");
});

test("Lab: the summary scores each setup with the gate and the note says what was learned", () => {
  const lab = []; for (let d = 1; d <= 10; d++) for (let k = 0; k < 4; k++) lab.push({ ...trade(d, "zone fade", -1, k), kind: "lab", unit: "R", notional: 100000, pnl: -1000 }, { ...trade(d, "zone break", 1, k), kind: "lab", unit: "R", notional: 100000, pnl: 1000 });
  const s = Lab.summary(lab, [], { start: day(0), trials: 100 }), zones = s.books.find(b => b.id === "zones"), row = k => zones.rows.find(r => r.setup === k);
  assert.deepEqual(s.books.map(b => b.id), ["zones", "orb", "swing"]);
  assert.equal(row("zone fade").n, 40); assert.equal(row("zone fade").status, "COLLECTING", "40 trades are not a verdict");
  assert.deepEqual(row("zone fade").losers, { n: 40, never: 40, reversed: 0 });
  assert.equal(zones.learn.resized, 48, "lessons start on day 5 (two earlier days in each half): six days of eight trades");
  const text = Lab.note(s);
  assert.match(text, /# Forward Lab/); assert.match(text, /method zone fade: 0.5x size/); assert.match(text, /learning helped/);
  assert.match(text, /## Opening range breakout, Stocks in Play\n\nNo trades yet/);
});

test("Lab: the learner agent takes one experience a trade, only from trades closed before the entry", () => {
  // No times saved: a day learns from earlier days only. Four -1R trades a day in one state.
  const byDay = []; for (let d = 1; d <= 4; d++) for (let k = 0; k < 4; k++) byDay.push(trade(d, "zone fade", -1, k));
  const A = Lab.agent(byDay, Lab.labKeys), x = d => [...new Set(A.trades.filter(t => t.date === day(d)).map(t => t.x))];
  assert.deepEqual([x(1), x(2), x(3), x(4)], [[1], [1], [0.5], [0.5]], "eight experiences are in hand on day 3");
  assert.deepEqual(A.policy, [{ state: "method zone fade · side long · zone sigma", n: 16, q: -1, x: 0.5 }]);
  // Times saved: ten trades in one day, each closed before the next is entered. The ninth has eight behind it.
  const timed = Array.from({ length: 10 }, (_, k) => ({ ...trade(1, "zone fade", -1, k), entrySec: k * 100, exitSec: k * 100 + 50 }));
  assert.deepEqual(Lab.agent(timed, Lab.labKeys).trades.map(t => t.x), [1, 1, 1, 1, 1, 1, 1, 1, 0.5, 0.5]);
  // The same ten all still open when the next is entered: nothing has closed, nothing is learned yet.
  const overlap = timed.map(t => ({ ...t, exitSec: 5000 }));
  assert.ok(Lab.agent(overlap, Lab.labKeys).trades.every(t => t.x === 1));
});

test("Lab: the agent weighs recent trades more, and one huge loss cannot rewrite a state", () => {
  // Ten losers, then the state turns: thirty 2R winners. The value follows and the size goes from half to 1.5x.
  const turn = []; for (let d = 1; d <= 40; d++) turn.push(trade(d, "zone break", d <= 10 ? -1 : 2));
  const A = Lab.agent(turn, Lab.labKeys), x = d => A.trades.find(t => t.date === day(d)).x;
  assert.equal(x(10), 0.5); assert.equal(x(40), 1.5);
  assert.ok(A.policy[0].q > 1.5, `after thirty winners the value is ${A.policy[0].q}`);
  assert.ok(A.learned > A.fixed, "pressing the winners and halving the losers beats fixed size here");
  // Eight flat trades, then one -50R trade (a stop inside the spread): it counts as -3R.
  const wild = Array.from({ length: 8 }, (_, d) => trade(d + 1, "zone fade", 0)).concat(trade(9, "zone fade", -50));
  assert.equal(Lab.agent(wild, Lab.labKeys).policy[0].q, Math.round(-3 / 9 * 100) / 100);
});

test("Live books: the agent sizes a trade from every trade the book closed before it, net of costs", () => {
  const desk = require("../scripts/lib/livedesk.js"), dir = path.join(tmp, "books"); fs.mkdirSync(dir);
  // One closed opening-range long in the first 90 minutes: entry 100, stop 99, so 1R is $1.
  const item = (k, r, exitSec) => ({ id: `t${k}`, status: "CLOSED", symbol: "AAPL", side: 1, m: 600, entry: 100, exit: 100 + r, r, notional: 10000, pnlEur: 100 * r, entrySec: exitSec - 60, exitSec, entryMin: 605, exitMin: 650, exitReason: r > 0 ? "target" : "stop",
    cand: { strategy: "crabel_orb" }, plan: { stop: 99, entryPrice: 100, entryCondition: "Market on the next bar" } });
  const save = (date, items) => fs.writeFileSync(path.join(dir, `${date}-us.json`), JSON.stringify({ "practice-us:all": { date, currency: "USD", items: Object.fromEntries(items.map(x => [x.id, x])) } }));
  save(day(1), [1, 2, 3, 4].map(k => item(k, -1, k * 100))); save(day(2), [5, 6, 7].map(k => item(k, -1, k * 100)));
  const past = desk.agentPast("practice-us:all", "us", day(3), dir), st = "method crabel_orb · side long · time first 90 min";
  assert.equal(past.n, 7); assert.deepEqual(Object.keys(past.Q), [st]);
  assert.ok(past.Q[st].q < -1 && past.Q[st].q > -1.1, `a 1R loss costs a little more than 1R after the spread: ${past.Q[st].q}`);
  assert.equal(desk.agentPast("practice-us:all", "us", day(2), dir).n, 4, "a day never learns from itself or later days");
  // Seven losers are one short of the eight the agent needs: normal size. Today's first closed loser makes eight.
  const book = { date: day(3), currency: "USD", items: {} }, size = desk.agentFor(book, "practice-us:all", "us", day(3), dir), ask = { strategy: "crabel_orb", side: 1, m: 610 };
  assert.equal(size(ask).x, 1); assert.match(size(ask).detail, /needs 8 to act/); assert.equal(size(ask).evidence, null, "the agent changes the size and nothing else");
  book.items.t8 = item(8, -1, 900);
  assert.equal(size(ask).x, 0.5); assert.match(size(ask).detail, /0.5x risk: this kind of trade is worth -1.0\dR over 8 closed trades/);
  book.items.t9 = { ...item(9, -1, 950), status: "FILLED" };
  assert.match(size(ask).detail, /over 8 closed/, "a trade still open teaches nothing yet");
  assert.equal(size({ strategy: "crabel_orb", side: -1, m: 610 }).x, 1, "another kind of trade is not touched");
  // The same trades through the lab's agent give the same table: one rule, two callers.
  const T = require("../scripts/lib/tradelog.js"), { net } = require("../scripts/lib/costs.js"), all = [];
  for (const f of fs.readdirSync(dir)) { const b = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))["practice-us:all"]; for (const x of Object.values(b.items)) all.push(net(T.itemTrade(b, x, T.whereOf("practice-us:all")))); }
  assert.equal(Lab.agent(all, TD.tradeKeys).policy.length, 0, "seven trades: below the eight the lab reports");
  assert.equal(TD.PRACTICE.applied.agent, true); assert.equal(require("../scripts/lib/deskrun.js").applied(day(3), "us").agent, true);
});

test("Lab: the fade's limit order fills only when price trades through it, not on a touch", () => {
  const G = require("../scripts/experiment-zones.js"), bar = (o, h, l, c) => [0, o, h, l, c, 0], z = { lo: 100, hi: 101 }, quiet = bar(99, 99.5, 98.5, 99);
  assert.ok(G.fade([quiet, bar(99, 100, 98.9, 99.5), quiet, quiet], z, 2), "experiment g fills on the touch");
  assert.equal(G.fade([quiet, bar(99, 100, 98.9, 99.5), quiet, quiet], z, 2, 0.01), null, "the lab does not");
  assert.equal(G.fade([quiet, bar(99, 100.2, 98.9, 99.5), quiet, quiet], z, 2, 0.01).entry, 100);
  assert.equal(G.fade([quiet, bar(100.3, 100.4, 99.9, 100), quiet, quiet], z, 2, 0.01).entry, 100.3, "a bar that opens past the edge fills at its open");
});
