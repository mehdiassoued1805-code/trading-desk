// The Copy Bot's rules (scripts/copy-desk.js runs them). Paper only: a book of
// pretend money that copies what chosen Solana wallets buy and sell. Nothing here
// holds a key, signs or sends anything. Pure functions over one state object, so
// the tests can replay them.
const WSOL = "So11111111111111111111111111111111111111112";
const MONEY = new Set([WSOL, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]); // wrapped SOL, USDC, USDT: what a trader pays with
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const r2 = v => Math.round(v * 100) / 100;

// Costs are assumptions, not measured fills: 1% in fees each way (venue and app), the
// price impact of the order on a constant-product pool (order / one side of the pool),
// and five cents of network fee. Returned as a fraction of the order.
const COSTS = { fee: 0.01, network: 0.05 };
const costFrac = (usd, liqUsd) => COSTS.fee + (liqUsd > 0 ? usd / (liqUsd / 2) : 1) + (usd > 0 ? COSTS.network / usd : 0);


const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"; // the pump.fun program
// A coin's launch-curve account, derived from the coin itself as pump.fun does (routers can hide it in the trade): the program address for the seeds "bonding-curve" + mint (Solana's PDA rule:
// sha256(seeds, bump, program, "ProgramDerivedAddress"), the first bump from 255 down that is not an ed25519 point).
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = { dec: str => { let n = 0n; for (const c of str) n = n * 58n + BigInt(B58.indexOf(c)); const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const c of str) { if (c !== "1") break; out.unshift(0); } return Buffer.from(out); },
  enc: buf => { let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0")), out = ""; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; } for (const x of buf) { if (x) break; out = "1" + out; } return out; } };
const P = 2n ** 255n - 19n, pow = (b, e) => { let r = 1n; b %= P; for (; e > 0n; e >>= 1n, b = b * b % P) if (e & 1n) r = r * b % P; return r; };
const D = (P - 121665n) * pow(121666n, P - 2n) % P;
function onCurve(bytes) { // can these 32 bytes be decompressed to an ed25519 point? (x² = (y² − 1) / (d·y² + 1) has a root)
  const y = BigInt("0x" + Buffer.from(bytes).reverse().toString("hex")) & ((1n << 255n) - 1n), y2 = y * y % P;
  const x2 = (y2 - 1n + P) % P * pow((D * y2 + 1n) % P, P - 2n) % P;
  return x2 === 0n || pow(x2, (P - 1n) / 2n) === 1n;
}
function curveFor(mint) {
  const { createHash } = require("node:crypto"), prog = b58.dec(PUMP), m = b58.dec(mint);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256").update(Buffer.from("bonding-curve")).update(m).update(Buffer.from([bump])).update(prog).update(Buffer.from("ProgramDerivedAddress")).digest();
    if (!onCurve(h)) return b58.enc(h);
  }
  return null;
}
// A quote read from the curve account itself: price = virtual SOL / virtual tokens (9 and 6 decimals), depth = both
// sides in dollars. Null once the coin has moved to a pool (byte 48). Curves differ: some launch ten times thinner.
function curveQuote(buf, solUsd) {
  if (!buf || buf.length < 49 || buf[48] || !(solUsd > 0)) return null;
  const vTok = Number(buf.readBigUInt64LE(8)), vSol = Number(buf.readBigUInt64LE(16)), supply = Number(buf.readBigUInt64LE(40));
  if (!vTok || !vSol) return null;
  const price = vSol / 1e9 / (vTok / 1e6) * solUsd;
  return { price, liq: 2 * vSol / 1e9 * solUsd, mc: price * supply / 1e6, symbol: null, curve: true };
}

const fresh = (deposit = 250) => ({ deposit, cash: deposit, startedAt: Date.now(), rules: { delaySec: 30, takeProfitX: 10, lockHour: null, sizePct: 10, maxOpen: 8, minLiqUsd: 20000, stopLossPct: 40, stopAtPct: 50 },
  traders: [], pending: [], positions: [], closed: [], activity: [], equity: [], lockedOn: null, nextId: 1, peak: deposit, paused: false });
const say = (S, at, text, extra = {}) => { S.activity.unshift({ at, text, ...extra }); S.activity.length = Math.min(S.activity.length, 60); };
const equityOf = S => r2(S.cash + S.positions.reduce((s, p) => s + p.qty * (p.last ?? p.entry), 0));

// What the wallet itself did in one transaction (getTransaction, jsonParsed): the tokens it
// ended with more or less of. Only a transaction it signed counts, so the dust and the
// look-alike swaps that other people aim at a well-known wallet are ignored.
function tradesOf(tx, wallet) {
  const m = tx?.meta, keys = tx?.transaction?.message?.accountKeys || [], i = keys.findIndex(k => k.pubkey === wallet);
  if (!m || m.err || i < 0 || !keys[i].signer) return [];
  const sum = list => { const o = {}; for (const b of list || []) if (b.owner === wallet) o[b.mint] = (o[b.mint] || 0) + (b.uiTokenAmount?.uiAmount || 0); return o; };
  const pre = sum(m.preTokenBalances), post = sum(m.postTokenBalances), delta = k => (post[k] || 0) - (pre[k] || 0);
  const paid = m.postBalances[i] - m.preBalances[i] < -1e6 || [...MONEY].some(k => delta(k) < 0); // spent SOL (more than a fee) or a stablecoin
  const out = [];
  for (const mint of new Set([...Object.keys(pre), ...Object.keys(post)])) {
    if (MONEY.has(mint)) continue;
    const d = delta(mint);
    if (d > 0 && paid) out.push({ mint, side: "buy" });
    else if (d < 0 && pre[mint] > 0) out.push({ mint, side: "sell", frac: Math.min(1, -d / pre[mint]) });
  }
  return out;
}

// A trader bought: copy it after the delay, once per coin, while there is room.
function queueBuy(S, { trader, mint, at }) {
  if (S.paused) return null;
  if (S.positions.some(p => p.mint === mint) || S.pending.some(p => p.mint === mint)) return null;
  if (S.positions.length + S.pending.length >= S.rules.maxOpen) { say(S, at, `${trader} bought a coin · not copied, ${S.rules.maxOpen} positions is the limit`, { trader, kind: "skip" }); return null; }
  const p = { id: S.nextId++, trader, mint, seenAt: at, dueAt: at + S.rules.delaySec * 1000 };
  S.pending.push(p);
  return p;
}
// The delayed copy, at the price quoted now. quote: { price, liq, symbol, mc } or null when no market was found.
function fill(S, id, quote, now) {
  const k = S.pending.findIndex(p => p.id === id); if (k < 0) return null;
  const [p] = S.pending.splice(k, 1), name = quote?.symbol || `${p.mint.slice(0, 4)}…`;
  if (!quote?.price) { say(S, now, `${p.trader} bought ${name} · not copied, no market price found`, { trader: p.trader, kind: "skip" }); return null; }
  if (!(quote.liq >= S.rules.minLiqUsd)) { say(S, now, `${p.trader} bought ${name} · not copied, only $${Math.round(quote.liq || 0).toLocaleString("en-US")} behind it (too easy to trap)`, { trader: p.trader, kind: "skip" }); return null; }
  const usd = r2(S.rules.fixedUsd ?? Math.min(S.cash, equityOf(S) * S.rules.sizePct / 100)); // fixedUsd: the shadow book's copies, all the same size
  if (usd < 1) { say(S, now, `${p.trader} bought ${name} · not copied, no cash left`, { trader: p.trader, kind: "skip" }); return null; }
  const c = costFrac(usd, quote.liq), pos = { id: p.id, trader: p.trader, mint: p.mint, symbol: name, entry: quote.price, qty: usd * (1 - c) / quote.price, cost: usd, back: 0, entryAt: now, delaySec: Math.round((now - p.seenAt) / 1000), mc: quote.mc ?? null, last: quote.price, liq: quote.liq };
  S.cash = r2(S.cash - usd); S.positions.push(pos);
  say(S, now, `Copied ${name} · ${pos.delaySec}s after ${p.trader}`, { trader: p.trader, kind: "buy", usd, symbol: name });
  return pos;
}
// Sell a fraction of a position at the quoted price. A sale with no price at all is booked at zero.
// A quote without a depth (DexScreener often gives none, and the lock and the guard fall back to the last price) uses the
// copy's last known depth: without it the impact was counted as 100% and 24 shadow sales on Nov 24-30 were booked at $0.
function sell(S, pos, frac, quote, now, why) {
  const price = quote?.price ?? 0, liq = quote?.liq > 0 ? quote.liq : pos.liq, qty = pos.qty * Math.min(1, frac), gross = qty * price, got = r2(Math.max(0, gross * (1 - (gross > 0 ? costFrac(gross, liq) : 0))));
  pos.qty -= qty; pos.back = r2(pos.back + got); S.cash = r2(S.cash + got);
  if (pos.qty * price < 0.01 * pos.cost || frac >= 1) { // nothing worth holding is left: the copy is over
    S.positions = S.positions.filter(p => p !== pos);
    const t = { id: pos.id, trader: pos.trader, mint: pos.mint, symbol: pos.symbol, cost: pos.cost, back: pos.back, entryPx: pos.entry, exitPx: price, r: r2((pos.back - pos.cost) / pos.cost * 100) / 100, why, entryAt: pos.entryAt, exitAt: now, date: new Date(now).toISOString().slice(0, 10), delaySec: pos.delaySec };
    S.closed.push(t);
    say(S, now, `Sold ${pos.symbol} · ${why}`, { trader: pos.trader, kind: "sell", pnl: r2(pos.back - pos.cost), pct: Math.round(t.r * 100), symbol: pos.symbol });
    return t;
  }
  say(S, now, `Sold ${Math.round(frac * 100)}% of ${pos.symbol} · ${why}`, { trader: pos.trader, kind: "sell", symbol: pos.symbol });
  return null;
}
// The trader sold some of a coin: sell the same share of the copy. A copy still waiting to be bought is dropped.
function leaderSold(S, { trader, mint, frac }, quote, now) {
  const w = S.pending.findIndex(p => p.mint === mint && p.trader === trader);
  if (w >= 0) { S.pending.splice(w, 1); say(S, now, `${trader} sold before the copy was bought · nothing done`, { trader, kind: "skip" }); return null; }
  const pos = S.positions.find(p => p.mint === mint && p.trader === trader);
  return pos ? sell(S, pos, frac, quote, now, `${trader} sold · same exit`) : null;
}
// Every few seconds: new prices, the take-profit rule, the daily lock, one equity point. quotes: { mint: quote }.
// hour: the local hour now (0-23) and day: the local date, for the lock. Returns the copies it closed.
function mark(S, quotes, now, { hour, day } = {}) {
  const done = [];
  for (const pos of [...S.positions]) {
    const q = quotes[pos.mint]; if (q?.price) { pos.last = q.price; if (q.liq > 0) pos.liq = q.liq; }
    if (q?.price && S.rules.stopLossPct && q.price <= pos.entry * (1 - S.rules.stopLossPct / 100)) done.push(sell(S, pos, 1, q, now, `stop loss · −${S.rules.stopLossPct}%`)); // sold at the price seen, which can be lower
    else if (q?.price && q.price >= pos.entry * S.rules.takeProfitX) done.push(sell(S, pos, 1, q, now, `took profit · ${S.rules.takeProfitX}×`));
  }
  // The account guard: once the account falls stopAtPct% below its best value, sell everything and stop buying until "resume".
  const now0 = equityOf(S); S.peak = Math.max(S.peak || S.deposit, now0);
  if (S.rules.stopAtPct && !S.paused && now0 <= S.peak * (1 - S.rules.stopAtPct / 100)) {
    S.paused = true; S.pending = [];
    for (const pos of [...S.positions]) done.push(sell(S, pos, 1, quotes[pos.mint] || { price: pos.last }, now, "account guard"));
    say(S, now, `Paused · the account fell ${S.rules.stopAtPct}% below its best ($${S.peak.toFixed(2)}), everything sold · type "resume" to start again`, { kind: "rule" });
  }
  if (S.rules.lockHour != null && hour === S.rules.lockHour && S.lockedOn !== day) {
    S.lockedOn = day; S.pending = [];
    for (const pos of [...S.positions]) done.push(sell(S, pos, 1, quotes[pos.mint] || { price: pos.last }, now, `locked at ${S.rules.lockHour}:00`));
  }
  const eq = equityOf(S), last = S.equity.at(-1);
  if (!last || now - last[0] >= 60000 || Math.abs(eq - last[1]) >= 0.01 * S.deposit) { S.equity.push([now, eq]); if (S.equity.length > 1500) S.equity.splice(0, S.equity.length - 1500); }
  return done.filter(Boolean);
}

// The command box. Plain words, read by fixed patterns (no language model). Returns
// { reply, names } where names are trader names (not wallets) the caller must look up.
function command(S, text, now) {
  const t = String(text || "").slice(0, 400).trim(), low = t.toLowerCase(), did = [], names = [];
  if (/^pause\b/.test(low)) { S.paused = true; S.pending = []; say(S, now, "Paused · no new copies", { kind: "rule" }); return { reply: "Paused. Open copies still follow their exits; no new ones until you type resume.", names }; }
  if (/^(resume|unpause)\b/.test(low)) { S.paused = false; S.peak = equityOf(S); say(S, now, "Resumed", { kind: "rule" }); return { reply: `Resumed. The guard now counts from $${S.peak.toFixed(2)}.`, names }; }
  const off = /^(stop|remove|unfollow)\s+(?!loss\b)@?(\S+)/i.exec(t);
  if (off) {
    const k = S.traders.findIndex(x => x.name.toLowerCase() === off[2].toLowerCase() || x.wallet === off[2]);
    if (k < 0) return { reply: `I am not copying ${off[2]}.`, names };
    const [gone] = S.traders.splice(k, 1); say(S, now, `Stopped copying ${gone.name}`, { kind: "rule" });
    return { reply: `Stopped copying ${gone.name}. Its open copies stay until they are sold, take profit or the lock.`, names };
  }
  if (/^reset\b/.test(low)) { const amt = +(/([\d.]+)/.exec(low)?.[1] || S.deposit); const keep = { rules: S.rules, traders: S.traders }; Object.assign(S, fresh(Math.min(Math.max(amt, 10), 1e6)), keep); say(S, now, `New paper account · $${S.deposit}`, { kind: "rule" }); return { reply: `New paper account with $${S.deposit}. Traders and rules kept.`, names }; }
  if (/\bcopy\b|\bfollow\b/.test(low)) {
    for (const w of t.split(/[\s,]+/).map(x => x.replace(/[.,;]+$/, ""))) {
      if (WALLET.test(w) && !MONEY.has(w)) { if (!S.traders.some(x => x.wallet === w)) { S.traders.push({ name: `${w.slice(0, 4)}…${w.slice(-4)}`, wallet: w }); did.push(`copying ${w.slice(0, 4)}…${w.slice(-4)}`); } }
      else if (/^@[\w.-]+$/.test(w)) names.push(w.slice(1));
    }
  }
  const delay = /\b(\d+)\s*(s|sec|seconds?)\b/.exec(low); const now0 = /right away|instant|immediately|asap|as fast|straight away/.test(low);
  if (now0 || (delay && /after|delay|later|behind/.test(low))) { S.rules.delaySec = now0 ? 0 : Math.min(+delay[1], 600); did.push(S.rules.delaySec ? `buy ${S.rules.delaySec}s after they buy` : "buy as soon as their buy is seen"); }
  const tp = /\b(\d+(?:\.\d+)?)\s*[x×](?![a-z0-9])/.exec(low); /* not the "9x" inside a wallet address */ if (tp && +tp[1] > 1) { S.rules.takeProfitX = Math.min(+tp[1], 1000); did.push(`take profit at ${S.rules.takeProfitX}×`); }
  const lock = /lock[^.]*?\b(off|none|never)\b/.exec(low) || /lock[^.]*?(\d{1,2})(?::\d\d)?\s*(am|pm)?/.exec(low);
  if (lock) { if (/off|none|never/.test(lock[1])) { S.rules.lockHour = null; did.push("no daily lock"); } else { S.rules.lockHour = (+lock[1] % 12 + (lock[2] === "pm" ? 12 : lock[2] === "am" ? 0 : +lock[1] >= 12 ? 12 : 0)) % 24; did.push(`everything closed at ${S.rules.lockHour}:00`); } }
  const size = /size\s*(\d+(?:\.\d+)?)\s*%/.exec(low) || /(\d+(?:\.\d+)?)\s*%\s*(per|each|a)\s*(copy|trade)/.exec(low); if (size) { S.rules.sizePct = Math.min(Math.max(+size[1], 1), 50); did.push(`${S.rules.sizePct}% of the account per copy`); }
  const sl = /stop\s*loss\D{0,8}?(off|\d+)/.exec(low); if (sl) { S.rules.stopLossPct = sl[1] === "off" ? null : Math.min(Math.max(+sl[1], 5), 95); did.push(S.rules.stopLossPct ? `sell a copy that falls ${S.rules.stopLossPct}%` : "no stop loss"); }
  const guard = /(?:protect|guard)\D{0,10}?(off|\d+)/.exec(low); if (guard) { S.rules.stopAtPct = guard[1] === "off" ? null : Math.min(Math.max(+guard[1], 5), 95); did.push(S.rules.stopAtPct ? `pause if the account falls ${S.rules.stopAtPct}% from its best` : "no account guard"); }
  const max = /\bmax(?:imum)?\s*(\d+)/.exec(low); if (max) { S.rules.maxOpen = Math.min(Math.max(+max[1], 1), 40); did.push(`at most ${S.rules.maxOpen} copies open`); }
  const top = Math.min(+(/\btop\s*(\d+)/.exec(low)?.[1] || 0), 30); // "copy the top 20": the caller adds them from the leaderboard
  const pool = /pool\D{0,12}?(\d+(?:\.\d+)?)\s*(k)?/.exec(low.replace(/,(?=\d{3})/g, "")); if (pool) { S.rules.minLiqUsd = Math.min(Math.max(+pool[1] * (pool[2] ? 1000 : 1), 1000), 1e7); did.push(`skip coins with under $${S.rules.minLiqUsd.toLocaleString("en-US")} behind them`); }
  if (did.length) say(S, now, `Rules: ${did.join(", ")}`, { kind: "rule" });
  if (!did.length && !names.length && !top) return { reply: 'Try: "copy <wallet address>", "copy @name", "copy the top 20", "stop <name>", "buy right away", "max 15", "stop loss 40%", "protect 50%", "pause", "resume", "take profit at 10x", "lock everything by 7am", "size 10%", "min pool 5000", or "reset 250".', names };
  return { reply: did.length ? `On it: ${did.join(", ")}.` : "", names, top };
}
// Who the money follows. Every watched trader is copied in a shadow book (same rules, no money), and
// scored by those copies' net returns pulled toward zero until there are many: sum / (n + 5), so two
// lucky trades do not make a star. A trader 5+ tries in and below zero is benched.
// Rebuilt Dec 12 (copy|proven-shadow): the old account gave money to wallets with 0-4 shadow copies and
// lost 16.6% a copy. Now a wallet is proven only after PROVEN shadow copies that are net positive even
// without its single best coin; until one is, the account copies nobody. It copies the best proven ones
// it can carry: one more for each half of the deposit it holds (2 at the start).
const GROW = 0.5, PROVEN = 20;
function rank(S) {
  const rows = S.traders.map((t, i) => { const c = (S.ghost?.closed || []).filter(x => x.trader === t.name), sum = c.reduce((s, x) => s + x.r, 0), best = c.length ? Math.max(...c.map(x => x.r)) : 0;
    return { name: t.name, n: c.length, avg: c.length ? sum / c.length : null, score: sum / (c.length + 5), proven: c.length >= PROVEN && sum > 0 && sum - best > 0, i }; });
  rows.sort((a, b) => b.score - a.score || a.i - b.i);
  const k = Math.max(1, Math.floor(equityOf(S) / (S.deposit * GROW)));
  let on = 0; for (const r of rows) { r.benched = r.n >= 5 && r.score < 0; r.active = r.proven && !r.benched && on++ < k; }
  return rows;
}
const addTrader = (S, name, wallet, now) => { if (S.traders.some(x => x.wallet === wallet)) return false; S.traders.push({ name, wallet }); say(S, now, `Now copying ${name}`, { kind: "rule" }); return true; };

module.exports = { WSOL, MONEY, WALLET, COSTS, GROW, PROVEN, PUMP, curveFor, curveQuote, costFrac, rank, fresh, equityOf, tradesOf, queueBuy, fill, sell, leaderSold, mark, command, addTrader };
