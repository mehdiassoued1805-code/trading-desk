// Experiment ay's rule (scripts/experiment-valentini.js) on hand-built one-minute bars and seeded random walks.
const test = require("node:test");
const assert = require("node:assert/strict");
const { valentini, prepare, locate, rollDays, metrics, account, CELLS } = require("../scripts/experiment-valentini");
const TD = globalThis.TD;

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
// Bar time of a New York minute on Globex day d of a 2026 month. EST: midnight New York = 05:00 UTC; from 18:00 on it is the evening before.
const at = (d, min, month = 0, utc = 5) => Date.UTC(2026, month, d, utc) / 1000 + (min >= 1080 ? min - 1440 : min) * 60;
const MINUTES = [...Array.from({ length: 360 }, (_, k) => 1080 + k), ...Array.from({ length: 1020 }, (_, k) => k)];
// A Globex day: the listed bars from minute `from` on, else a quiet bar at the last close.
function day(d, { from = 570, list = [], start = 10000, quiet = 1, vol = 100, month, utc } = {}) {
  let c = start;
  return MINUTES.map(m => {
    const x = m >= from && m < from + list.length ? list[m - from] : [c, c + quiet, c - quiet, c, vol];
    c = x[3]; return [at(d, m, month, utc), ...x];
  });
}
// Yesterday: value area about 9995-10005, POC near 10000, and one thin spike that sets its high.
const yesterday = (high = 10100, o = {}) => day(12, { quiet: 5, list: [[10000, high, 9995, 10000, 1]], ...o });
// A trend day from 09:30: up from 9996 to B = 10056 with thin trade from 10020 to 10040, back down, then the buying bar at 09:38.
const LEG = [[10000, 10010, 9996, 10010, 1000], [10010, 10020, 10010, 10020, 1000], [10020, 10030, 10020, 10030, 100], [10030, 10040, 10030, 10040, 80], [10040, 10050, 10040, 10050, 1000],
  [10050, 10056, 10050, 10054, 1000], [10054, 10055, 10045, 10046, 500], [10046, 10046, 10034, 10035, 500]];
const BUY = [10035, 10043, 10033, 10042, 3000], IN = [10042.5, 10045, 10041, 10044, 500];
const run = (list, o = {}, prev = yesterday()) => valentini([...prev, ...day(13, { list })], o);
const mirror = raw => raw.map(([t, o, h, l, c, v]) => [t, 20000 - o, 20000 - l, 20000 - h, 20000 - c, v]);

test("trend: value-area state, low-volume node, touch, trigger, next open, stop, target and costs", () => {
  const { trades, windows, counts } = run([...LEG, BUY, IN, [10044, 10101, 10044, 10100, 500]]);
  assert.equal(trades.length, 1); assert.equal(counts.touches, 1);
  const x = trades[0], w = windows[0];
  assert.deepEqual([x.t, x.date, x.side, x.entry, x.stop, x.risk, x.target, x.exit, x.why], [at(13, 579), "2026-01-13", 1, 10042.5, 10032.5, 10, 10100, 10100, "target"]); // stop 2 ticks under 10033
  assert.equal(x.exitT, at(13, 580)); near(x.gross, 5.75); near(x.cost, 0.0725); near(x.r, x.gross - x.cost); // 0.725 in, nothing at a limit
  near(w.bottom, 10036); near(w.top, 10038.5); // the thin bars' bin nearest B
  assert.deepEqual([w.a, w.b, w.aT, w.bT, w.t0, w.side, w.target, w.trail], [9996, 10056, at(13, 570), at(13, 575), at(13, 577), 1, 10100, false]);
});

test("trend state: none without a 5-minute close outside, and a close back inside cancels the window", () => {
  const spike = [...LEG.slice(0, 4), [10040, 10050, 10000, 10001, 1000]]; // far above the value area, but the 09:35 close is back inside
  const inside = run(spike); assert.equal(inside.counts.states, 0); assert.equal(inside.counts.touches, 0);
  const back = [...LEG, [10035, 10036, 10000, 10001, 500], [10001, 10002, 10000, 10001, 500], BUY, IN]; // 09:40 closes inside
  const { trades, windows } = run(back);
  assert.equal(trades.length, 0); assert.equal(windows.length, 1); assert.equal(windows[0].t1, at(13, 579)); // the cancelling bar is not usable
});

test("the node must be in the middle of the leg and at most 0.7x the mean bin", () => {
  const leg = { A: 0, B: 24, aI: 0, bI: 23 }, bars = v => Array.from({ length: 24 }, (_, k) => [k * 60, k, k + 1, k, k + 1, v(k)]);
  assert.deepEqual(locate(bars(k => (k === 10 ? 60 : k === 2 ? 1 : 100)), 1, leg, "lvn"), { bottom: 10, top: 11 }); // bin 2 is thinner but too near A
  assert.equal(locate(bars(k => (k === 10 ? 75 : 100)), 1, leg, "lvn"), null);
  assert.equal(locate(bars(k => (k === 9 || k === 14 ? 50 : 100)), 1, leg, "lvn").bottom, 14); // a tie goes to the one nearest B
  assert.deepEqual(locate(bars(() => 100), 1, leg, "mid"), { bottom: 11.5, top: 12.5 });
});

test("the touch arms ten bars, once for each B; a close below A or a new B ends it", () => {
  const wait = [10035, 10036, 10034, 10034.5, 100], late = n => run([...LEG, ...Array(n).fill(wait), BUY, IN]);
  assert.equal(late(8).trades.length, 1); // the trigger is bar 10 of the window
  const none = late(9);
  assert.equal(none.trades.length, 0); assert.equal(none.windows.length, 1); assert.equal(none.windows[0].t1 - none.windows[0].t0, 600);
  const broken = run([...LEG, [10035, 10036, 9990, 9995, 100], BUY, IN]);
  assert.equal(broken.trades.length, 0); assert.equal(broken.windows[0].t1, at(13, 578));
  const higher = run([...LEG, [10035, 10060, 10034, 10036, 100], BUY, IN]); // a new B, then a new touch on the next bar
  assert.equal(higher.windows[0].t1, at(13, 578)); assert.equal(higher.windows[1].b, 10060);
});

test("triggers: aggr wants volume and a strong close, none takes the first up close", () => {
  const weak = [10035, 10050, 10033, 10041, 3000], thin = [10035, 10043, 10033, 10042, 300];
  assert.equal(run([...LEG, weak]).trades.length, 0); assert.equal(run([...LEG, thin]).trades.length, 0);
  assert.equal(run([...LEG, thin, IN], { entry: "lvn+none" }).trades.length, 1);
  assert.equal(run([...LEG, [10034, 10036, 10033, 10035.5, 3000]], { entry: "lvn+none" }).trades.length, 0); // not above the node's bottom
});

test("tick30: the caller's map decides", () => {
  const go = (tick, s = 1) => { const raw = [...yesterday(), ...day(13, { list: [...LEG, BUY, IN] })]; return valentini(s > 0 ? raw : mirror(raw), { entry: "lvn+tick30", ticks: new Map([[at(13, 578), tick]]) }).trades; };
  assert.equal(go({ buy30: 45, sell30: 30 }).length, 1);
  assert.equal(go({ buy30: 45, sell30: 60 }).length, 0); assert.equal(go({ buy30: 0, sell30: 0 }).length, 0); assert.equal(go({ buy30: 29, sell30: 0 }).length, 0);
  assert.equal(go({ buy30: 30, sell30: 45 }, -1)[0].side, -1); assert.equal(go({ buy30: 45, sell30: 30 }, -1).length, 0);
  assert.equal(run([...LEG, BUY, IN], { entry: "lvn+tick30" }).trades.length, 0); // no ticks, no trade
});

test("exits: stop before target in one bar, a gap fills at the open, the entry bar is managed", () => {
  const both = run([...LEG, BUY, IN, [10044, 10120, 10030, 10050, 500]]).trades[0];
  assert.deepEqual([both.why, both.exit], ["stop", 10032.5]); near(both.gross, -1); near(both.cost, 0.1475);
  const gap = run([...LEG, BUY, IN, [10020, 10025, 10015, 10020, 500]]).trades[0];
  assert.deepEqual([gap.why, gap.exit], ["stop", 10020]); near(gap.gross, -2.25);
  const first = run([...LEG, BUY, [10042.5, 10044, 10030, 10040, 500]]).trades[0];
  assert.deepEqual([first.why, first.t, first.exitT], ["stop", at(13, 579), at(13, 579)]);
});

test("a new high moves the stop to the entry from the next bar on", () => {
  const x = run([...LEG, BUY, IN, [10044, 10057, 10040, 10050, 500], [10050, 10051, 10042, 10043, 500]]).trades[0]; // 10040 is under the entry in the bar that breaks B
  assert.deepEqual([x.why, x.exit, x.exitT], ["breakeven", 10042.5, at(13, 581)]); near(x.gross, 0); near(x.r, -0.1475);
});

test("no target: the stop trails the low of the last three 5-minute candles", () => {
  const up = Array.from({ length: 31 }, (_, k) => [10044 + 2 * k, 10047 + 2 * k, 10043 + 2 * k, 10046 + 2 * k, 500]); // 09:40-10:10, two points a minute
  const { trades: [x], windows } = run([...LEG, BUY, IN, ...up, [10106, 10106, 10000, 10001, 500]], {}, yesterday(10005));
  assert.equal(windows[0].trail, true); assert.equal(x.target, null); assert.equal(x.why, "trail");
  assert.equal(x.exit, 10043 + 2 * 15); // candles 09:55, 10:00 and 10:05: the lowest low is 09:55's
});

test("skips: target under 2R, risk under four times the costs", () => {
  const a = run([...LEG, BUY, IN], {}, yesterday(10062)); assert.equal(a.trades.length, 0); assert.equal(a.skip["target under 2R"], 1);
  const shallow = [...LEG.slice(0, 7), [10046, 10046, 10038, 10038, 500], [10038, 10042, 10038, 10041, 3000], [10041, 10042, 10040, 10041, 500]];
  const b = run(shallow); assert.equal(b.trades.length, 0); assert.equal(b.skip["risk under 4x costs"], 1); // 3.5 points
});

test("flat at 15:55, also when the day closes early", () => {
  const x = run([...LEG, BUY, IN]).trades[0];
  assert.deepEqual([x.why, x.exitT, x.exit], ["flat", at(13, 955), 10044]); near(x.cost, 0.1225);
  const early = [...yesterday(), ...day(13, { list: [...LEG, BUY, IN] }).filter(b => b[0] < at(13, 780)), ...day(14)];
  assert.equal(valentini(early).trades[0].exitT, at(13, 779));
  assert.equal(valentini(early.slice(0, 1380 + 1140)).skip["open at the end of the data"], 1); // still open, not closed
});

test("a short is the mirror of a long", () => {
  const raw = [...yesterday(), ...day(13, { list: [...LEG, BUY, IN, [10044, 10101, 10044, 10100, 500]] })], [x] = valentini(raw).trades, [y] = valentini(mirror(raw)).trades;
  assert.equal(y.side, -1); near(y.entry, 20000 - x.entry); near(y.stop, 20000 - x.stop); near(y.target, 20000 - x.target); near(y.exit, 20000 - x.exit); near(y.r, x.r); assert.equal(y.t, x.t);
});

// Yesterday for the reversion: POC 10050, value area about 10002-10051.
const heavy = () => { let k = 0; return day(12).map(([t]) => { k++; return k % 10 ? (k % 10 < 8 ? [t, 10025, 10050, 10000, 10025, 100] : [t, 10075, 10100, 10050, 10075, 100]) : [t, 10050, 10050.5, 10049.5, 10050, 150]; }); };
test("reversion: out below value, back inside, node of the new leg, target the POC; cancelled below the low", () => {
  // London 03:00: the 03:05 close is outside, the 03:10 close back inside; A = 9980, B = 10020, thin trade at 10000-10008.
  const out = [[10010, 10010, 10000, 10000, 500], [10000, 10000, 9990, 9990, 500], [9990, 9991, 9980, 9985, 500], [9985, 9990, 9984, 9989, 500], [9989, 9992, 9985, 9990, 500],
    [9990, 9996, 9989, 9995, 500], [9995, 10000, 9994, 10000, 500], [10000, 10004, 10000, 10004, 20], [10004, 10008, 10004, 10008, 20], [10008, 10016, 10008, 10015, 500],
    [10015, 10020, 10012, 10014, 500], [10014, 10014, 10003, 10004, 300]];
  const buy = [10004, 10012, 10002, 10011, 3000], enter = [10011, 10013, 10010, 10012, 300], go = list => valentini([...heavy(), ...day(13, { from: 180, list, start: 10010 })], { model: "reversion", session: "london" });
  const { trades: [x], windows: [w], counts } = go([...out, buy, enter, [10012, 10051, 10011, 10050, 500]]);
  assert.equal(counts.states, 1); assert.deepEqual([w.a, w.b], [9980, 10020]); assert.ok(w.bottom >= 10000 && w.top <= 10008);
  assert.deepEqual([x.side, x.t, x.entry, x.stop, x.why], [1, at(13, 193), 10011, 10001.5, "target"]); near(x.target, 10050, 1);
  assert.equal(go([...out.slice(0, 5), ...Array(8).fill([9990, 9992, 9989, 9990, 500])]).counts.states, 0); // never back inside
  assert.equal(go([...out.slice(0, 11), [10014, 10014, 9979, 10004, 300], buy, enter]).trades.length, 0);    // under A: cancelled
  const atPoc = go([...out.slice(0, 11), [10014, 10051, 10012, 10014, 300], ...out.slice(11), buy, enter]);
  assert.equal(atPoc.counts.touches, 0); // the POC traded first
});

test("the first day of a new contract is skipped and older levels are dropped", () => {
  const M = { month: 2, utc: 4 }; // March 2026, daylight time: expiry on Friday the 20th, the old contract thins out on Monday the 16th
  const prior = [day(13, { ...M, quiet: 5 }), day(16, { ...M, quiet: 5, vol: 30, start: 10060 }), day(17, { ...M, quiet: 5, list: [[10000, 10100, 9995, 10000, 1]] })].flat();
  const P = prepare([...prior, ...day(18, { ...M, list: [...LEG, BUY, IN] })]);
  assert.deepEqual([...P.rolls], [2]);
  const x = valentini(P); assert.equal(x.skip["roll day"], 1); assert.equal(x.windows[0].target, 10100); // not Monday's POC at 10060, of the old contract
  const tuesday = vol => valentini([day(13, { ...M, quiet: 5 }), day(16, { ...M, quiet: 5, vol }), day(17, { ...M, list: [...LEG, BUY, IN] }), day(18, M)].flat()).windows.length;
  assert.equal(tuesday(30), 0); assert.equal(tuesday(100), 1); // the same setup on Tuesday: out on the roll day, in when the roll was Monday's
  assert.equal(rollDays(prepare(yesterday()).days).size, 0);
});

// Eleven days of a seeded walk: continuous prices, so nothing ties.
function walk(seed, days = [5, 6, 7, 8, 9, 12, 13, 14, 15, 16, 19]) {
  const u = TD.rng(seed), g = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()); let c = 10000;
  return days.flatMap(d => MINUTES.map(m => { const o = c + g(); c = o + 7 * g(); return [at(d, m), o, Math.max(o, c) + 2 * u(), Math.min(o, c) - 2 * u(), c, Math.round(100 * Math.exp(g()))]; }));
}
const allCells = raw => { const P = prepare(raw); return CELLS.map(c => valentini(P, c)); };

test("no look-ahead: cutting the bars after t changes no trade closed, and no window ended, by t", () => {
  const u = TD.rng(7); let seen = 0;
  for (const seed of [1, 2]) {
    const raw = walk(seed), whole = allCells(raw);
    for (let k = 0; k < 45; k++) {
      const cut = 1500 + Math.floor(u() * (raw.length - 1500)), t = raw[cut][0], part = allCells(raw.slice(0, cut + 1));
      whole.forEach((x, c) => {
        const done = a => a.trades.filter(y => y.exitT <= t), ended = a => a.windows.filter(y => y.t1 <= t);
        assert.deepEqual(done(part[c]), done(x)); assert.deepEqual(ended(part[c]), ended(x)); seen += done(x).length;
      });
    }
  }
  assert.ok(seen > 1000, `only ${seen} trades compared`);
});

test("random walks: shorts mirror longs, one trade at a time, entry hours, three losses end the day", () => {
  let stopped = 0;
  for (const seed of [3, 4, 5]) {
    const raw = walk(seed), a = allCells(raw), b = allCells(mirror(raw));
    a.forEach((x, c) => {
      assert.equal(x.trades.length, b[c].trades.length);
      x.trades.forEach((y, k) => { const z = b[c].trades[k]; assert.equal(z.side, -y.side); assert.equal(z.t, y.t); near(z.r, y.r, 1e-4); });
      const H = CELLS[c].session === "ny" ? [575, 810, 955] : [180, 540, 565], losses = {};
      x.trades.forEach((y, k) => {
        const m = TD.nyTime(y.t).min; assert.ok(m >= H[0] && m <= H[1]); assert.ok(TD.nyTime(y.exitT).min <= H[2]);
        assert.ok(y.risk >= 5.9); if (k) assert.ok(y.t > x.trades[k - 1].exitT);
        assert.ok((losses[y.date] || 0) < 3, "a trade after three losses"); if (y.r < 0) losses[y.date] = (losses[y.date] || 0) + 1;
      });
      stopped += x.skip["3 losses that day"] || 0;
      assert.equal(x.counts.triggers, x.trades.length + ["3 losses that day", "already in a trade", "outside entry hours", "open past the stop", "risk under 4x costs", "target under 2R", "open at the end of the data"].reduce((s, w) => s + (x.skip[w] || 0), 0));
    });
  }
  assert.ok(stopped > 0, "the day stop never came up");
});

test("results: costs at 0x, 1x and 2x, and the account", () => {
  const T = [{ t: 1, date: "2026-01-05", gross: 2, cost: 0.1, r: 1.9 }, { t: 2, date: "2026-01-06", gross: -1, cost: 0.1, r: -1.1 }], dates = ["2026-01-05", "2026-01-06", "2026-01-07"], m = metrics(T, dates, 1);
  near(m.costs["0x"].avgR, 0.5); near(m.costs["1x"].avgR, 0.4); near(m.costs["2x"].avgR, 0.3); near(m.costs["1x"].profitFactor, 1.73);
  const a = account(T, dates); assert.deepEqual(a.curve.map(x => x[1]), [100475, 100198.69, 100198.69]); near(a.maxDdPct, 0.28);
  assert.equal(metrics([], dates, 1).trades, 0);
});
