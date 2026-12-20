// node --test tests/   The agents' council (scripts/council.js): what it may decide, how
// the votes fall, and how the live books pick its decisions up. Nothing here writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const C = require("../scripts/council.js");
const { TD, applied } = require("../scripts/lib/deskrun.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-council-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const empty = () => ({ suspended: {}, agentOff: {}, meetings: [] });
const row = (key, o) => ({ key, setup: key.split("|")[3], market: "x", session: key.split("|")[2], kind: "book", unit: "R", n: 60, days: 8, mean: -0.6, t: -3, ci: [-0.9, -0.3], status: "COLLECTING", ...o });
const liveBook = (id, agent, days = 8) => ({ id, kind: "live", rows: [{ setup: "turtle_soup", days, status: "COLLECTING" }], agent: { fixed: -0.4, learned: -0.6, gap: -0.2, ci: [-0.3, -0.1], resized: 40, policy: [], ...agent } });
const votes = m => Object.fromEntries(m.votes.map(v => [v.who, v.vote]));

test("Council: a clearly losing setup is suspended by vote, and each agent votes by its own rule", () => {
  const sb = { rows: [row("hl|hl|europe|turtle_soup")] }, lab = { books: [liveBook("hl-europe", { policy: [{ state: "method turtle_soup · side long · time afternoon", n: 10, q: -0.8, x: 0.5 }] })] };
  const [m] = C.motions({ sb, lab, state: empty() });
  assert.equal(m.text, "Suspend turtle_soup in hl-europe"); assert.equal(m.region, "hl-europe");
  assert.deepEqual(votes(m), { Coach: "yes", "Risk Manager": "yes", "Head Trader": "yes", "Market Regime": "yes", "Learner agent": "yes" });
  assert.equal(m.passed, true);
  // The same loss on three days with a weak t: the Head Trader and Market Regime vote no, and it fails 2 to 2.
  const thin = C.motions({ sb: { rows: [row("hl|hl|europe|turtle_soup", { days: 3, t: -1.4 })] }, lab: { books: [] }, state: empty() })[0];
  assert.deepEqual(votes(thin), { Coach: "yes", "Risk Manager": "yes", "Head Trader": "no", "Market Regime": "no", "Learner agent": "abstains" });
  assert.equal(thin.passed, false);
  // The learner agent values it above zero: it votes no, but three yes still carry it.
  const liked = C.motions({ sb, lab: { books: [liveBook("hl-europe", { policy: [{ state: "method turtle_soup · side short · time afternoon", n: 12, q: 0.6, x: 1.5 }] })] }, state: empty() })[0];
  assert.equal(votes(liked)["Learner agent"], "no"); assert.equal(liked.passed, true);
});

test("Council: no motion without the evidence, on a frozen account, or for what is already suspended", () => {
  const none = rows => C.motions({ sb: { rows }, lab: { books: [] }, state: empty() }).length === 0;
  assert.ok(none([row("hl|hl|asia|crabel_orb", { ci: [-0.5, 0.1] })]), "the interval reaches above 0");
  assert.ok(none([row("hl|hl|asia|crabel_orb", { n: 20 })]), "under 30 trades");
  assert.ok(none([row("official|us|us|crabel_orb"), row("mirror|us|us|crabel_orb"), row("gradeA|us|us|crabel_orb"), row("focus|europe|europe|aziz_abcd")]), "official accounts and their copies are never touched");
  assert.ok(none([row("practice|us|us|crabel_orb")]), "the user suspended it already");
  assert.ok(none([row("btc|crypto|24h|sma_cross", { unit: "%" })]));
  assert.equal(C.motions({ sb: { rows: [row("practice|us|us|turtle_soup", { status: "FAIL", ci: [-0.4, 0.05], n: 160 })] }, lab: { books: [] }, state: empty() }).length, 1, "a FAIL row is moved even when its interval reaches 0");
  const state = { ...empty(), suspended: { "hl-europe": [{ setup: "turtle_soup", since: "2026-11-15", why: "" }] } };
  assert.equal(C.motions({ sb: { rows: [row("hl|hl|europe|turtle_soup")] }, lab: { books: [] }, state }).length, 0, "decided once");
});

test("Council: the learner agent is switched off where it hurt beyond chance, and back on only when it helps", () => {
  const off = C.motions({ sb: { rows: [] }, lab: { books: [liveBook("hl-asia", {})] }, state: empty() });
  assert.equal(off[0].text, "Switch the learner agent off in hl-asia"); assert.equal(off[0].passed, true);
  assert.equal(votes(off[0])["Learner agent"], "abstains", "it does not vote on itself");
  const noMotion = a => C.motions({ sb: { rows: [] }, lab: { books: [liveBook("hl-asia", a)] }, state: empty() }).length === 0;
  assert.ok(noMotion({ ci: [-0.3, 0.02] }), "within chance"); assert.ok(noMotion({ resized: 12 }), "too few resized trades");
  const tiny = C.motions({ sb: { rows: [] }, lab: { books: [liveBook("hl-asia", { gap: -0.02, ci: [-0.03, -0.01] }, 3)] }, state: empty() })[0];
  assert.equal(tiny.passed, false, "a tiny difference on three days does not carry");
  const state = { ...empty(), agentOff: { "hl-asia": { since: "2026-11-20", why: "" } } };
  assert.equal(C.motions({ sb: { rows: [] }, lab: { books: [liveBook("hl-asia", {})] }, state }).length, 0, "already off");
  const back = C.motions({ sb: { rows: [] }, lab: { books: [liveBook("hl-asia", { learned: -0.2, gap: 0.2, ci: [0.1, 0.3] })] }, state });
  assert.equal(back[0].kind, "agentOn"); assert.equal(back[0].passed, true);
});

test("Council: a meeting applies what passed, keeps the minutes, and the live books follow it", () => {
  const sb = { rows: [row("hl|hl|europe|turtle_soup"), row("practice|europe|europe|raschke_holy_grail", { days: 2, t: -1 }), row("hl|hl|us|aziz_abcd", { status: "PASS", n: 400, mean: 0.3, ci: [0.1, 0.5], t: 4 })] };
  const s = C.meet({ sb, lab: { books: [liveBook("hl-asia", {})] }, state: empty(), date: "2026-11-16" });
  assert.deepEqual(Object.keys(s.suspended), ["hl-europe"]); assert.equal(s.suspended["hl-europe"][0].since, "2026-11-16");
  assert.deepEqual(Object.keys(s.agentOff), ["hl-asia"]);
  assert.equal(s.meetings.length, 1); assert.equal(s.meetings[0].motions.length, 3); assert.deepEqual(s.meetings[0].promote, ["aziz_abcd, x, book"]);
  // The same day again adds nothing: the motions are already in force.
  const again = C.meet({ sb, lab: { books: [liveBook("hl-asia", {})] }, state: s, date: "2026-11-16" });
  assert.equal(again.suspended["hl-europe"].length, 1); assert.equal(again.meetings.length, 1);
  // The live desk's view. Without the council nothing changes; with it, the setup gives no new signal and the agent is off in that book.
  const DAY = "2026-11-17", hl = { meta: {}, spread: () => null, funding: () => ({}) };
  assert.equal(applied(DAY, "hl-europe", false, hl).skip("BTC", "turtle_soup"), false);
  assert.equal(applied(DAY, "hl-europe", false, hl, s).skip("BTC", "turtle_soup"), true);
  assert.equal(applied(DAY, "hl-europe", false, hl, s).skip("BTC", "crabel_orb"), false);
  assert.equal(applied(DAY, "hl-asia", false, hl, s).agent, false); assert.equal(applied(DAY, "hl-us", false, hl, s).agent, true);
  assert.equal(applied(DAY, "us", false, hl, s).skip("AAPL", "crabel_orb"), true, "the user's own suspensions stay");
  assert.deepEqual(applied(DAY, "us", false, hl, s).rules, TD.PRACTICE.applied.rules, "the council never changes a limit");
  // Written out: the file, the note with every vote, nothing else.
  const file = path.join(tmp, "council.json"), vault = path.join(tmp, "vault"); fs.mkdirSync(vault);
  const saved = C.run({ file, vault, root: tmp, date: "2026-11-16", sb, lab: { books: [liveBook("hl-asia", {})] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).suspended, saved.suspended);
  const text = fs.readFileSync(path.join(vault, "Council.md"), "utf8");
  assert.match(text, /turtle_soup suspended in hl-europe since 2026-11-16/); assert.match(text, /Passed 4 to 0/); // the learner agent has no record of it and abstains assert.match(text, /Head Trader \(no\)/); assert.match(text, /waiting for a person to build/);
});
