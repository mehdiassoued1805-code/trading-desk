// node --test tests/   The user's decision of Nov 18: the live paper books are judged, and the live
// learner learns, only from trades on or after TD.PRACTICE.applied.from (the day the minimum stops
// cut costs). Nothing here fetches, or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { judged, LIVE_KINDS } = require("../scripts/lib/tradelog.js");
const desk = require("../scripts/lib/livedesk.js");
const { TD } = require("../scripts/lib/deskrun.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-judge-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("Judged from the cutoff: earlier live-book trades are left out, every other book keeps all of its trades", () => {
  assert.equal(TD.PRACTICE.applied.from, "2026-11-14");
  assert.deepEqual(LIVE_KINDS, ["practice", "focus", "hl"]);
  const t = (kind, date) => ({ kind, date });
  const all = [t("practice", "2026-11-13"), t("practice", "2026-11-14"), t("hl", "2026-11-10"), t("focus", "2026-11-20"), t("official", "2026-11-05"), t("btc", "2026-11-01")];
  assert.deepEqual(judged(all, "2026-11-14").map(x => `${x.kind} ${x.date}`), ["practice 2026-11-14", "focus 2026-11-20", "official 2026-11-05", "btc 2026-11-01"]);
});

test("Judged from the cutoff: the live learner agent learns only from days on or after it", () => {
  const dir = path.join(tmp, "books"); fs.mkdirSync(dir);
  const item = (k, exitSec) => ({ id: `t${k}`, status: "CLOSED", symbol: "AAPL", side: 1, m: 600, entry: 100, exit: 99, r: -1, notional: 10000, pnlEur: -100, entrySec: exitSec - 60, exitSec, entryMin: 600, exitMin: 601,
    cand: { strategy: "crabel_orb" }, plan: { stop: 99, entryPrice: 100, entryCondition: "Market on the next bar" } });
  const save = (date, ks) => fs.writeFileSync(path.join(dir, `${date}-us.json`), JSON.stringify({ "practice-us:all": { date, currency: "USD", items: Object.fromEntries(ks.map(k => [`t${k}`, item(k, k * 100)])) } }));
  save("2026-11-12", [1, 2, 3]); save("2026-11-13", [4]); save("2026-11-14", [5, 6]); save("2026-11-17", [7]);
  assert.equal(desk.agentPast("practice-us:all", "us", "2026-11-18", dir).n, 7, "no cutoff: every earlier day");
  assert.equal(desk.agentPast("practice-us:all", "us", "2026-11-18", dir, "2026-11-14").n, 3, "from the cutoff: Nov 14 and Nov 17 only");
  assert.equal(desk.agentPast("practice-us:all", "us", "2026-11-17", dir, "2026-11-14").n, 2, "and still never the day itself");
});
