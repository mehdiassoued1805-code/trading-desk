// Experiment x: emir's VWAP scalp ("How I Scalp With VWAP", YouTube gdss7i-kjDM, the user asked to copy it on Nov 30),
// with the previous session's volume profile as the user asked, on the TenTrade demo's own prices and spread.
// His rules: session VWAP with bands at 1, 1.5 and 2 standard deviations; wait 1-2 hours after the open; while the day
// is rotational (VWAP flat) sell +1 SD / buy -1 SD (and the 2 SD extremes), first target VWAP, then the opposite band,
// break-even after the first target; never trade around VWAP; after a breakout the band flips to support (not tested
// here: rotation only). His trigger is order flow, which MetaTrader does not have: here a candle that trades through
// the band and closes back inside. Stops are not in the video: one standard deviation beyond a 1 SD entry, half beyond
// a 2 SD entry.
//   node scripts/experiment-vwap.js    (uses the day's cached bars from experiment-tjr.js, else fetches them)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, verdict } = require("./experiment-tjr");
for (const f of ["core", "indicators", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;
const ROOT = path.join(__dirname, "..");
const MARKETS = ["US500.c", "USTEC.c", "DJ30.c", "XAUUSD"];
const SESSIONS = { cash: { start: 570, end: 960 }, globex: { start: 1080, end: 1020 } }; // New York minutes; globex runs overnight
const VARIANTS = {};
for (const tf of ["M1", "M5"]) for (const s of Object.keys(SESSIONS)) for (const vp of ["vwap only", "with profile"]) VARIANTS[`${tf}|${s}|${vp}`] = { tf, session: s, vp: vp !== "vwap only" };
const TRIAL = {
  family: "experiment",
  hypothesis: "emir's VWAP band scalp on a rotational day, optionally only where the previous session's volume profile agrees, earns more than the TenTrade demo's spread.",
  rule: "Session VWAP (typical price x tick volume) with volume-weighted standard deviation bands, from 09:30 NY (cash) or 18:00 NY (globex). Trades from 60 minutes after the start to 30 minutes before the end (16:00 or 17:00 NY), flat 15 minutes before the end. Rotational = VWAP moved less than 0.25 SD over the last 30 minutes. Long when a candle trades through VWAP-1SD (or -2SD) and closes back above it, below VWAP; short mirrored; in at the next open. Stop 1 SD beyond a 1 SD band, 0.5 SD beyond a 2 SD band; skipped if the stop is under 3 spreads. Half out at VWAP and the stop to break-even, the rest at the opposite 1 SD band; a candle reaching both stop and target counts the stop. With profile: the band must be within 0.5 SD of the previous session's value area low/high (70%) or point of control. The entry candle's spread paid once. US500.c, USTEC.c, DJ30.c, XAUUSD; M1 and M5.",
  metric: "Mean R a trade after spread, pooled over 4 markets, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. 8 versions are tried: a promising one earns a forward demo test only.",
};

const profile = TD.valueArea; // the previous session's volume profile, shared with the practice chart

// raw: [UTC sec, o, h, l, c, tick volume, spread in price]. Returns trades { t, side, r, cost } in R.
function vwapScalp(raw, { session = "cash", vp = false, step = 60, wait = 60 } = {}) {
  const S = SESSIONS[session], len = (S.end - S.start + 1440) % 1440 || 1440, lag = Math.max(1, Math.round(1800 / step));
  const trades = [];
  let id = null, pv = 0, pv2 = 0, vv = 0, hist = [], cur = [], prev = null, pos = null;
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i], ny = TD.nyTime(b[0]), off = (ny.min - S.start + 1440) % 1440, inSession = off < len;
    const sid = inSession ? TD.nyTime(b[0] + (1440 - S.start) * 60).day : null; // the day the session ends on, so 18:00-17:00 stays one session
    if (sid !== id) { // a new session (or none): the open trade is closed at this open, the profile rolls over
      if (pos) { close(pos, b[1], b[0]); pos = null; }
      if (cur.length) prev = profile(cur);
      id = sid; pv = pv2 = vv = 0; hist = []; cur = [];
    }
    if (!inSession) continue;
    // The open trade, on this candle: stop first, then the targets (moving with VWAP).
    const v0 = hist.at(-1);
    if (pos && v0) {
      const s = pos.side, lo = b[3], hi = b[2], tp1 = v0.vwap, tp2 = v0.vwap + s * v0.sd; // the opposite band: +1 SD for a buy, -1 SD for a sell
      if (s > 0 ? lo <= pos.stop : hi >= pos.stop) { close(pos, pos.stop, b[0]); pos = null; }
      else {
        if (!pos.half && (s > 0 ? hi >= tp1 : lo <= tp1)) { pos.half = true; pos.got += 0.5 * s * (tp1 - pos.entry); pos.stop = pos.entry; }
        if (pos.half && (s > 0 ? hi >= tp2 : lo <= tp2)) { close(pos, tp2, b[0]); pos = null; }
        else if (off >= len - 15) { close(pos, b[4], b[0]); pos = null; }
      }
    }
    // This candle's VWAP and bands (after it closes), and the signal for the next open.
    const tp = (b[2] + b[3] + b[4]) / 3, v = Math.max(1, b[5] || 1);
    pv += tp * v; pv2 += tp * tp * v; vv += v; cur.push(b);
    const vwap = pv / vv, sd = Math.sqrt(Math.max(0, pv2 / vv - vwap * vwap));
    hist.push({ vwap, sd });
    if (pos || off < wait || off >= len - 30 || hist.length <= lag || !(sd > 0) || i + 1 >= raw.length) continue;
    const old = hist[hist.length - 1 - lag];
    if (Math.abs(vwap - old.vwap) >= 0.25 * sd) continue; // not rotational
    for (const [k, side] of [[1, 1], [2, 1], [1, -1], [2, -1]]) {
      const band = vwap - side * k * sd;
      if (!(side > 0 ? b[3] <= band && b[4] > band && b[4] < vwap : b[2] >= band && b[4] < band && b[4] > vwap)) continue;
      if (vp && !(prev && [prev.val, prev.poc, prev.vah].some(x => Math.abs(x - band) <= 0.5 * sd))) continue;
      const nb = raw[i + 1], entry = nb[1], stop = band - side * (k === 1 ? 1 : 0.5) * sd, risk = side * (entry - stop), spread = nb[6] || b[6] || 0;
      if (!(risk > 3 * spread) || !(risk > 0)) break;
      pos = { side, entry, stop, risk, spread, t: nb[0], half: false, got: 0 };
      break;
    }
    // The entry is at the next candle's open: its own candle is managed from there on.
  }
  function close(p, px, t) { const r = (p.got + (p.half ? 0.5 : 1) * p.side * (px - p.entry) - p.spread) / p.risk; trades.push({ t: p.t, side: p.side, r, cost: p.spread / p.risk, out: t }); }
  return trades;
}

function main() {
  // exp-x2: rerun on Dec 2 after a bug fix; exp-x (Nov 30) booked the second half at the near band, back by the entry.
  for (const id of Object.keys(VARIANTS)) registry.register({ id: `exp-x2|${id}`, ...TRIAL });
  const out = { ran: new Date().toISOString(), variants: {} };
  for (const [id, o] of Object.entries(VARIANTS)) {
    const all = [], per = {};
    for (const sym of MARKETS) {
      let raw; try { raw = bars(sym, o.tf, 99000); } catch (e) { console.log(sym, o.tf, e.message); continue; }
      const t = vwapScalp(raw, { session: o.session, vp: o.vp, step: o.tf === "M1" ? 60 : 300 });
      per[sym] = verdict(t).all; all.push(...t);
    }
    const v = verdict(all);
    out.variants[id] = { ...v, markets: per };
    registry.record(`exp-x2|${id}`, { trades: v.all.n, avgR: v.all.avg, older: v.older, newer: v.newer, promising: v.promising });
    console.log(`${id.padEnd(28)} ${String(v.all.n).padStart(5)} trades  win ${v.all.win}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg}R (spread ${v.all.cost}R)  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}  ${v.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-x.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { vwapScalp, profile, VARIANTS, SESSIONS };
