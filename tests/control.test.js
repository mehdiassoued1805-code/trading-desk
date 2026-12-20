// Desktop controls: the token check, the supervisor's restart rule, and the pause
// reaching every paper book. Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const control = require("../scripts/lib/control");
const { restart } = require("../scripts/engine");

test("control token: only the exact token is accepted", () => {
  const real = "a".repeat(64);
  assert.equal(control.matches(real, real), true);
  for (const bad of [undefined, "", "a".repeat(63), "b".repeat(64), real + "a"]) assert.equal(control.matches(bad, real), false);
});

test("control needs POST and the token header", () => {
  assert.equal(control.authorized({ method: "GET", headers: { "x-td-token": control.token() } }), false);
  assert.equal(control.authorized({ method: "POST", headers: {} }), false);
});

test("supervisor restarts a crash, never a clean exit or a user stop", () => {
  assert.equal(restart(1, false), true);
  assert.equal(restart(0, false), false);
  assert.equal(restart(1, true), false);
});

test("every paper book honours the pause, and control routes check the token", () => {
  const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const desk = read("scripts/lib/livedesk.js");
  assert.equal(desk.split("sessionOpen:").length - 1, desk.split("sessionOpen: open && !safety.halted && !paused").length - 1);
  assert.match(read("scripts/live.js"), /"\/control"\) \{\s*if \(!control\.authorized\(req\)\)/);
});
