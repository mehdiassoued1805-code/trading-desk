// node --test tests/   The Copy Bot's rules (scripts/lib/copybook.js): reading a wallet's own
// trades, the delayed copy, the exits, the costs and the command box. Nothing here fetches.
const test = require("node:test");
const assert = require("node:assert");
const B = require("../scripts/lib/copybook.js");

const W = "Vote111111111111111111111111111111111111111", COIN = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const bal = (owner, mint, n) => ({ owner, mint, uiTokenAmount: { uiAmount: n } });
const tx = ({ signer = true, sol = [5e9, 4e9], pre = [], post = [], err = null }) => ({ meta: { err, preBalances: [sol[0]], postBalances: [sol[1]], preTokenBalances: pre, postTokenBalances: post },
  transaction: { message: { accountKeys: [{ pubkey: W, signer }] } } });
const q = (price, liq = 1e6) => ({ price, liq, symbol: "COIN", mc: 5e6 });
const book = () => { const S = B.fresh(1000); S.traders.push({ name: "ann", wallet: W }); return S; };

test("Copy: only a swap the wallet signed counts, a buy needs money spent, a sell gives the share sold", () => {
  assert.deepEqual(B.tradesOf(tx({ post: [bal(W, COIN, 100)] }), W), [{ mint: COIN, side: "buy" }]);
  assert.deepEqual(B.tradesOf(tx({ signer: false, post: [bal(W, COIN, 100)] }), W), [], "someone else's transaction naming the wallet");
  assert.deepEqual(B.tradesOf(tx({ sol: [5e9, 5e9], post: [bal(W, COIN, 100)] }), W), [], "tokens that arrived without paying: an airdrop, not a buy");
  assert.deepEqual(B.tradesOf(tx({ sol: [5e9, 5e9], pre: [bal(W, [...B.MONEY][1], 50)], post: [bal(W, COIN, 100)] }), W), [{ mint: COIN, side: "buy" }], "paid in a stablecoin");
  assert.deepEqual(B.tradesOf(tx({ sol: [4e9, 5e9], pre: [bal(W, COIN, 100)], post: [bal(W, COIN, 75)] }), W), [{ mint: COIN, side: "sell", frac: 0.25 }]);
  assert.deepEqual(B.tradesOf(tx({ err: {}, post: [bal(W, COIN, 100)] }), W), [], "a failed transaction");
  assert.deepEqual(B.tradesOf(tx({ post: [bal("someone-else", COIN, 100)] }), W), [], "another owner's balance");
});

test("Copy: the copy is bought after the delay, once per coin, sized from the account, and pays costs", () => {
  const S = book(), p = B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 });
  assert.equal(p.dueAt, 30000);
  assert.equal(B.queueBuy(S, { trader: "ann", mint: COIN, at: 5 }), null, "the same coin is not queued twice");
  const pos = B.fill(S, p.id, q(2), 31000);
  assert.equal(pos.cost, 100, "10% of a 1,000 account"); assert.equal(S.cash, 900); assert.equal(pos.delaySec, 31);
  assert.ok(pos.qty < 50 && pos.qty > 49, "1% fee, a small price impact and the network fee come off 50 coins");
  assert.ok(B.equityOf(S) < 1000, "the account is worth less than before right after buying: the costs");
  assert.equal(B.queueBuy(S, { trader: "ann", mint: COIN, at: 40000 }), null, "already held");
});

test("Copy: thin pools and missing prices are skipped", () => {
  const S = book();
  assert.equal(B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(2, 5000), 30000), null);
  assert.equal(B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, null, 30000), null);
  assert.equal(S.cash, 1000); assert.equal(S.positions.length, 0);
  assert.match(S.activity[1].text, /too easy to trap/);
});

test("Copy: sells the same share when the trader sells, takes profit at the multiple, and locks at the hour", () => {
  const S = book();
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 30000);
  assert.equal(B.leaderSold(S, { trader: "ann", mint: COIN, frac: 0.5 }, q(2), 60000), null, "half sold: the copy stays open");
  assert.ok(S.cash > 990 && S.cash < 1000, "half the coins at twice the price: about the cost back");
  const done = B.leaderSold(S, { trader: "ann", mint: COIN, frac: 1 }, q(2), 70000);
  assert.ok(done.r > 0.9 && done.r < 1, "doubled, less costs"); assert.equal(S.positions.length, 0); assert.equal(S.closed.length, 1);

  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 30000);
  assert.equal(B.mark(S, { [COIN]: q(9.9) }, 40000).length, 0, "under 10 times: held");
  assert.match(B.mark(S, { [COIN]: q(10) }, 50000)[0].why, /took profit/);

  S.rules.lockHour = 7;
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 30000);
  assert.equal(B.mark(S, { [COIN]: q(1.5) }, 60000, { hour: 6, day: "d1" }).length, 0);
  assert.match(B.mark(S, { [COIN]: q(1.5) }, 70000, { hour: 7, day: "d1" })[0].why, /locked at 7:00/);
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 80000);
  assert.equal(B.mark(S, { [COIN]: q(1.5) }, 90000, { hour: 7, day: "d1" }).length, 0, "the lock runs once a day");
  // A trader who sells before the delayed copy is bought: nothing is bought.
  const S2 = book(); B.queueBuy(S2, { trader: "ann", mint: COIN, at: 0 }); B.leaderSold(S2, { trader: "ann", mint: COIN, frac: 1 }, q(1), 10000);
  assert.equal(S2.pending.length, 0);
});

test("Copy: a sale whose quote has no depth uses the copy's last known depth, not a 100% impact (Pingu, Nov 30)", () => {
  const S = book(); S.rules.lockHour = 7;
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 30000);
  B.mark(S, { [COIN]: q(1.2, 8e5) }, 40000, { hour: 6, day: "d1" });
  const locked = B.mark(S, {}, 50000, { hour: 7, day: "d1" })[0]; // no quote this pass: the last price, the last depth
  assert.ok(locked.r > 0.15 && locked.r < 0.2, `up 20% less costs, was booked at -100%: ${locked.r}`);
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 60000);
  const sold = B.leaderSold(S, { trader: "ann", mint: COIN, frac: 1 }, q(1.2, 0), 70000); // DexScreener gave no liquidity figure
  assert.ok(sold.r > 0.15, `${sold.r}`);
});

test("Copy: the minimum pool is a rule", () => {
  const S = book();
  assert.equal(B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(2, 8000), 30000), null, "under the 20,000 default");
  assert.match(B.command(S, "min pool $5,000", 0).reply, /under \$5,000/); assert.equal(S.rules.minLiqUsd, 5000);
  assert.ok(B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(2, 8000), 30000));
  B.command(S, "pool 30k", 0); assert.equal(S.rules.minLiqUsd, 30000);
  B.command(S, "buy 30s after they buy", 0); assert.equal(S.rules.minLiqUsd, 30000, "other tasks leave it alone");
});

test("Copy: quicker and wider: buy at once, more copies open, the leaderboard's top names", () => {
  const S = book();
  const out = B.command(S, "copy the top 20. buy right away. size 5%, max 15", 0);
  assert.equal(out.top, 20); assert.deepEqual(out.names, []);
  assert.deepEqual([S.rules.delaySec, S.rules.sizePct, S.rules.maxOpen], [0, 5, 15]);
  const p = B.queueBuy(S, { trader: "ann", mint: COIN, at: 1000 });
  assert.equal(p.dueAt, 1000, "due the moment it is seen");
  assert.equal(B.fill(S, p.id, q(2), 3000).delaySec, 2, "the delay shown is the real one");
  B.command(S, "buy 5s after they buy", 0); assert.equal(S.rules.delaySec, 5);
  assert.equal(B.command(S, "copy top 500", 0).top, 30, "no more than 30 at a time");
  assert.equal(B.command(S, "stop ann", 0).top, undefined);
});

test("Copy: the stop loss, the account guard, pause and resume", () => {
  const S = book();
  B.fill(S, B.queueBuy(S, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 0);
  assert.equal(B.mark(S, { [COIN]: q(0.61) }, 1000).length, 0, "down 39%: held");
  assert.match(B.mark(S, { [COIN]: q(0.6) }, 2000)[0].why, /stop loss/);
  const G = B.fresh(100); G.traders.push({ name: "ann", wallet: W }); G.rules.sizePct = 50; G.rules.stopLossPct = null;
  B.fill(G, B.queueBuy(G, { trader: "ann", mint: COIN, at: 0 }).id, q(1), 0);
  B.mark(G, { [COIN]: q(4) }, 1000); assert.ok(G.peak > 200, "the best value follows gains");
  assert.equal(B.mark(G, { [COIN]: q(2.6) }, 1500).length, 0, "down 40% from the best: still running");
  const out = B.mark(G, { [COIN]: q(1.2) }, 2000);
  assert.equal(out[0].why, "account guard"); assert.equal(G.paused, true); assert.equal(G.positions.length, 0);
  assert.equal(B.queueBuy(G, { trader: "ann", mint: COIN, at: 3000 }), null, "paused: no new copies");
  assert.match(B.command(G, "resume", 0).reply, /Resumed/); assert.equal(G.paused, false); assert.equal(G.peak, B.equityOf(G));
  B.command(G, "stop loss 30%", 0); assert.equal(G.rules.stopLossPct, 30); assert.equal(G.traders.length, 1, '"stop loss" is not "stop <name>"');
  B.command(G, "protect 25%", 0); assert.equal(G.rules.stopAtPct, 25);
  B.command(G, "pause", 0); assert.equal(G.paused, true);
});

test("Copy: the ranking: shrunk scores, benching, proven wallets only, one more per half deposit", () => {
  const S = B.fresh(20); for (const n of ["a", "b", "c", "d", "e", "f"]) S.traders.push({ name: n, wallet: n });
  const c = (trader, ...rs) => rs.map(r => ({ trader, r })), many = (k, r) => Array(k).fill(r);
  S.ghost = { closed: [...c("a", 4, 4), ...c("b", ...many(20, 0.3)), ...c("c", -0.2, -0.2, -0.2, -0.2, -0.2), ...c("e", ...many(19, -0.1), 10), ...c("f", ...many(25, 0.1))] };
  let R = B.rank(S);
  assert.deepEqual(R.map(r => r.name), ["a", "e", "b", "f", "d", "c"], "shrunk scores order the list; new traders sit at zero");
  assert.ok(R.find(r => r.name === "a").score < 4 * 2 / 2, "pulled toward zero");
  assert.deepEqual(R.filter(r => r.proven).map(r => r.name), ["b", "f"], "20+ shadow copies, net positive even without the best coin");
  assert.equal(R.find(r => r.name === "e").proven, false, "one lucky coin does not prove a wallet");
  assert.equal(R.find(r => r.name === "a").active, false, "two copies are not proof");
  assert.deepEqual(R.filter(r => r.active).map(r => r.name), ["b", "f"], "2 traders at the deposit");
  assert.equal(R.find(r => r.name === "c").benched, true);
  S.cash = 10; assert.deepEqual(B.rank(S).filter(r => r.active).map(r => r.name), ["b"], "one at half the deposit");
  S.ghost.closed = S.ghost.closed.filter(x => x.trader !== "b" && x.trader !== "f");
  assert.equal(B.rank(S).filter(r => r.active).length, 0, "no proven wallet: the account copies nobody");
  const G = B.fresh(1e9); G.rules.fixedUsd = 3; G.traders.push({ name: "a", wallet: W });
  assert.equal(B.fill(G, B.queueBuy(G, { trader: "a", mint: COIN, at: 0 }).id, q(1), 0).cost, 3, "shadow copies have a fixed size");
});

test("Copy: a coin's price read from its pump.fun launch curve on chain", () => {
  const buf = Buffer.alloc(166), put = (off, v) => buf.writeBigUInt64LE(BigInt(v), off);
  put(8, 1e15); put(16, 30e9); put(40, 1e15); // 1bn virtual tokens, 30 virtual SOL, 1bn supply
  const c = B.curveQuote(buf, 100);
  assert.ok(Math.abs(c.price - 3e-6) < 1e-12, "30 SOL / 1bn tokens at $100 a SOL"); assert.equal(c.liq, 6000); assert.ok(Math.abs(c.mc - 3000) < 1e-6);
  assert.equal(B.curveQuote(buf, 0), null, "no SOL price yet");
  buf[48] = 1; assert.equal(B.curveQuote(buf, 100), null, "moved to a pool");
});

test("Copy: the command box reads the sentence from the video, and a wallet address is not a rule", () => {
  const S = B.fresh(250);
  const out = B.command(S, "copy @aiwass, @panceramic and @DueCyanAsp on fomo. buy 45s after they buy, sell when they sell. take profit at 5x, lock everything by 7am", 0);
  assert.deepEqual(out.names, ["aiwass", "panceramic", "DueCyanAsp"]);
  assert.deepEqual([S.rules.delaySec, S.rules.takeProfitX, S.rules.lockHour], [45, 5, 7]);
  B.command(S, "copy 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", 0);
  assert.equal(S.traders.length, 1); assert.equal(S.rules.takeProfitX, 5, "the 9x at the start of an address is not a take-profit");
  B.command(S, "lock 7pm", 0); assert.equal(S.rules.lockHour, 19);
  B.command(S, "lock off", 0); assert.equal(S.rules.lockHour, null);
  assert.match(B.command(S, "stop 9xQe…VFin", 0).reply, /Stopped copying/); assert.equal(S.traders.length, 0);
  assert.match(B.command(S, "make me rich", 0).reply, /^Try:/);
  assert.equal(B.addTrader(S, "ann", W, 0), true); assert.equal(B.addTrader(S, "ann", W, 0), false);
});

test("Copy: a pump.fun coin's curve address is derived from the coin itself, as on chain", () => {
  // Two real coin -> curve pairs read from pump.fun transactions on 2026-11-17.
  assert.equal(B.curveFor("GA5Tx9h3m5XYfhgqWNpbZjaM4cEFqAziqw6MHqc4pump"), "6PFin3yL7a3LcaZSTBwPc138fFRJpx69mTaN9NJq4kzf");
  assert.equal(B.curveFor("HkG2W2m42g7rmHxNNT2q9kRmYA3CNJc6ksAyV6zBpump"), "GKhj7L78AwU3Q9AF87tkwQfNfny1NnYpmRMgNVpddZcf");
});
