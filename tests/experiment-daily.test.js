// node --test tests/   Experiment al (scripts/experiment-daily.js): each rule's entries and exits on made-up daily bars.
const test = require("node:test");
const assert = require("node:assert");
const { RULES } = require("../scripts/experiment-daily");
const DAY = 86400, free = { spread: 0, night: 0 };
const bar = (i, c, h = c + 1, l = c - 1) => [Date.UTC(2024, 0, 1) / 1000 + i * DAY, c, h, l, c];

test("ibs: a close near the day's low is bought and sold at the next close", () => {
  const t = RULES.ibs([bar(0, 100), bar(1, 99, 103, 98.9), bar(2, 101)], free);
  assert.equal(t.length, 1); assert.ok(Math.abs(t[0].r - (101 / 99 - 1) * 100) < 1e-9);
});

test("turn of the month: in two days before the last trading day, out on the third day of the next", () => {
  const raw = []; for (let i = 0; i < 40; i++) raw.push(bar(i, 100 + i)); // Jan 1 to Feb 9, 2024
  const t = RULES.tom(raw, free);
  assert.equal(new Date(t[0].t * 1000).toISOString().slice(0, 10), "2024-01-30");
  assert.equal(new Date(t[0].out * 1000).toISOString().slice(0, 10), "2024-02-03");
});

test("costs: the spread once and the swap each night", () => {
  const t = RULES.ibs([bar(0, 100), bar(1, 99, 103, 98.9), bar(4, 99)], { spread: 0.001, night: 0.0001 });
  assert.ok(Math.abs(t[0].cost - (0.1 + 3 * 0.01)) < 1e-9, "3 nights over a weekend");
});
