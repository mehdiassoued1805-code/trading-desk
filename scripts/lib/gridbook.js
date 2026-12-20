// The gold grid robot from a TikTok ("It's power of robot", $0.04 to $3,772 in eleven minutes),
// rebuilt from its screenshots. Paper only: pure functions over one state object, so the replay
// (experiment-grid.js) use these rules (the live paper account, grid-desk.js, was removed on 2026-12-01).
//   A round   buy again and again (one buy a step, `buys` in all), no stop loss
//   Close     everything, once the open profit is `target` times the balance (the video's
//             rounds made 1.2 to 2.2 times)
//   Wiped     when the open loss eats the whole balance: the broker closes everything
//   Size      grows with the balance, so that with every buy open a `wipe` dollar move in gold
//             empties the account (the video's rounds: about 1.4 to 5 dollars)
// An attempt ends wiped, or won at `goal` times its start; then a new one starts.
// Generous to the robot: unlimited leverage, no margin call before zero, never below zero,
// every order filled at the price seen. The spread is an assumption.
const RULES = { start: 20, spread: 0.2, wipe: 3, buys: 8, target: 1.5, goal: 10, side: 1 };
// The user's calmer version (Nov 24) adds `stop`: the round is cut at a loss of this share of the
// balance instead of running to a wipe. Its time limit is the caller's, through close().
const MIN_OZ = 1; // 0.01 lot, the smallest order the video shows

const fresh = (rules = {}, at = 0) => ({ rules: { ...RULES, ...rules }, balance: { ...RULES, ...rules }.start, q: 0, avg: 0, left: null, per: 0, best: { ...RULES, ...rules }.start, rounds: 0, startedAt: at });
const floating = (S, mid) => (S.q ? S.rules.side * S.q * (mid - S.rules.side * S.rules.spread / 2 - S.avg) : 0);
const equity = (S, mid) => Math.max(0, S.balance + floating(S, mid));
// The two prices (mid) at which the open round ends.
function levels(S) {
  if (!S.q) return null;
  const { side, spread, target } = S.rules, half = side * spread / 2;
  return { win: S.avg + half + side * target * S.balance / S.q, wipe: S.avg + half - side * (S.rules.stop ?? 1) * S.balance / S.q };
}
// One more buy of the round (the first one sizes it). Buys pay half the spread, closing pays the other half.
function add(S, mid) {
  if (S.left == null) { const total = Math.max(MIN_OZ, Math.floor(S.balance / S.rules.wipe)); S.per = Math.max(MIN_OZ, Math.floor(total / S.rules.buys)); S.left = Math.min(S.rules.buys, Math.floor(total / S.per)); }
  if (S.left <= 0) return false;
  const px = mid + S.rules.side * S.rules.spread / 2;
  S.avg = (S.avg * S.q + px * S.per) / (S.q + S.per); S.q += S.per; S.left--;
  return true;
}
// A new price. Returns null, "round" (closed in profit), "wiped" or "won".
function tick(S, mid) {
  if (!S.q) return null;
  const f = floating(S, mid);
  S.best = Math.max(S.best, equity(S, mid));
  if (S.balance + f <= 1e-9) { Object.assign(S, { balance: 0, q: 0, avg: 0, left: null }); return "wiped"; }
  if (S.rules.stop && f <= -S.rules.stop * S.balance + 1e-9) { close(S, mid); return "cut"; }
  if (f < S.rules.target * S.balance - 1e-9) return null;
  Object.assign(S, { balance: S.balance + f, q: 0, avg: 0, left: null }); S.rounds++;
  return S.balance >= S.rules.start * S.rules.goal ? "won" : "round";
}
// Ends the round at this price, whatever it made.
function close(S, mid) { const f = floating(S, mid); Object.assign(S, { balance: Math.max(0, S.balance + f), q: 0, avg: 0, left: null }); return f; }
// The path from one price to the next: stops on a level it passes, so a round ends at that level's price.
function move(S, from, to) {
  const L = levels(S), between = x => (from < x && x <= to) || (to <= x && x < from);
  for (const x of L ? [L.wipe, L.win] : []) if (between(x)) return tick(S, x);
  return tick(S, to);
}

module.exports = { RULES, MIN_OZ, fresh, floating, equity, levels, add, tick, close, move };
