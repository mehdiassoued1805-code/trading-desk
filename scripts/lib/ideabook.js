// The AI's rule ideas, backtested by fixed code. The model may only fill in a small rule form (markets, timeframe,
// side, up to three entry conditions from a fixed menu, an ATR stop and target, a time limit). check() refuses
// anything outside the form; it never runs model-written code. test() replays the rule on the TenTrade demo's own
// bars and spreads and judges it with the desk's usual bar (both halves 100+ trades and above 0, newer half t >= 2).
// Promising earns a proposal that waits for the user's yes; nothing here trades.
const { verdict, SWAP_LONG } = require("../experiment-ideas");

const MARKETS = ["USTEC.c", "US500.c", "DJ30.c", "DE40.c", "ES35.c", "JP225.c", "HK50.c", "XAUUSD", "XAGUSD", "UKOIL.c", "USOIL.c",
  "BTCUSD", "Ethereum", "LTCUSD", "Chainlink", "EURUSD", "GBPUSD", "USDJPY", "USDZAR", "USDNOK", "USDSEK", "EURNOK"];
// No M1-M15: the desk's standing finding "fast-costs" says spreads eat every fast intraday rule.
const TIMEFRAMES = { H1: 99000, H4: 30000, D1: 5000 };
// period: bars; level: RSI level (0-100) or ATR multiple for the gap kinds.
const KINDS = {
  rsi_below: "RSI(period) below level", rsi_above: "RSI(period) above level",
  close_above_sma: "close above the period-bar average", close_below_sma: "close below the period-bar average",
  breakout_high: "close above the highest high of the previous period bars", breakout_low: "close below the lowest low of the previous period bars",
  gap_down_atr: "close at least level x ATR(14) below the previous close", gap_up_atr: "close at least level x ATR(14) above the previous close",
};
const num = { type: "number" };
const SCHEMA = { type: "object", additionalProperties: false, required: ["hypothesis", "why", "markets", "timeframe", "side", "conditions", "stop_atr", "target_atr", "max_bars"], properties: {
  hypothesis: { type: "string" }, why: { type: "string" },
  markets: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", enum: MARKETS } },
  timeframe: { type: "string", enum: Object.keys(TIMEFRAMES) }, side: { type: "string", enum: ["long", "short"] },
  conditions: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", additionalProperties: false, required: ["kind", "period", "level"], properties: { kind: { type: "string", enum: Object.keys(KINDS) }, period: { type: "integer" }, level: num } } },
  stop_atr: num, target_atr: num, max_bars: { type: "integer" },
} };

// The trust boundary: the model's answer becomes a rule only if every field is inside the form.
function check(d) {
  const bad = why => ({ ok: false, why });
  if (!d || typeof d !== "object") return bad("not an object");
  const markets = [...new Set(Array.isArray(d.markets) ? d.markets : [])];
  if (!markets.length || markets.length > 4 || markets.some(m => !MARKETS.includes(m))) return bad("markets must be 1-4 of the demo's markets");
  if (!TIMEFRAMES[d.timeframe]) return bad("timeframe must be H1, H4 or D1");
  if (d.side !== "long" && d.side !== "short") return bad("side must be long or short");
  if (!Array.isArray(d.conditions) || !d.conditions.length || d.conditions.length > 3) return bad("1-3 conditions");
  const conditions = [];
  for (const c of d.conditions) {
    if (!KINDS[c?.kind]) return bad(`unknown condition ${c?.kind}`);
    const period = Math.round(+c.period), level = +c.level;
    if (!(period >= 2 && period <= 200)) return bad("period must be 2-200");
    if (!Number.isFinite(level) || (/^rsi/.test(c.kind) ? level < 1 || level > 99 : /^gap/.test(c.kind) ? level <= 0 || level > 5 : false)) return bad(`level out of range for ${c.kind}`);
    conditions.push({ kind: c.kind, period, level });
  }
  const stop = +d.stop_atr, target = +d.target_atr, maxBars = Math.round(+d.max_bars);
  if (!(stop >= 0.5 && stop <= 5)) return bad("stop_atr must be 0.5-5");
  if (!(target === 0 || (target >= 0.5 && target <= 10))) return bad("target_atr must be 0 (none) or 0.5-10");
  if (!(maxBars >= 1 && maxBars <= 200)) return bad("max_bars must be 1-200");
  return { ok: true, rule: { markets, timeframe: d.timeframe, side: d.side === "long" ? 1 : -1, conditions, stop, target, maxBars } };
}

const describe = r => `${r.side > 0 ? "Long" : "Short"} ${r.markets.join(", ")} on ${r.timeframe} when ${r.conditions.map(c => KINDS[c.kind].replace("period", c.period).replace("level", c.level)).join(" and ")}; in at the next open, stop ${r.stop} x ATR(14)${r.target ? `, target ${r.target} x ATR(14)` : ", no target"}, out at the open after ${r.maxBars} bars; one trade at a time; the entry bar's spread paid once and the swap for every night held.`;
// Same id for the same rule, so the registry counts a repeated idea once.
const idOf = r => `ai-idea|${require("node:crypto").createHash("sha1").update(JSON.stringify(r)).digest("hex").slice(0, 10)}`;

function series(raw) {
  const c = raw.map(b => b[4]), n = c.length, atr = Array(n).fill(null), sum = [0];
  for (let i = 0; i < n; i++) sum.push(sum[i] + c[i]);
  let a = null;
  for (let i = 1; i < n; i++) { const tr = Math.max(raw[i][2], c[i - 1]) - Math.min(raw[i][3], c[i - 1]); a = a == null ? tr : (a * 13 + tr) / 14; if (i >= 14) atr[i] = a; }
  return { c, atr, sma: (p, i) => (i + 1 >= p ? (sum[i + 1] - sum[i + 1 - p]) / p : null) };
}
function rsi(c, p) { // Wilder
  const out = Array(c.length).fill(null); let up = 0, dn = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], u = Math.max(d, 0), w = Math.max(-d, 0);
    if (i <= p) { up += u / p; dn += w / p; } else { up = (up * (p - 1) + u) / p; dn = (dn * (p - 1) + w) / p; }
    if (i >= p) out[i] = dn ? 100 - 100 / (1 + up / dn) : 100;
  }
  return out;
}
function fires(raw, S, R, c, i) {
  const x = S.c[i];
  switch (c.kind) {
    case "rsi_below": return R[c.period][i] != null && R[c.period][i] < c.level;
    case "rsi_above": return R[c.period][i] != null && R[c.period][i] > c.level;
    case "close_above_sma": { const m = S.sma(c.period, i); return m != null && x > m; }
    case "close_below_sma": { const m = S.sma(c.period, i); return m != null && x < m; }
    case "breakout_high": return i >= c.period && x > Math.max(...raw.slice(i - c.period, i).map(b => b[2]));
    case "breakout_low": return i >= c.period && x < Math.min(...raw.slice(i - c.period, i).map(b => b[3]));
    case "gap_down_atr": return S.atr[i] != null && S.c[i - 1] - x >= c.level * S.atr[i];
    case "gap_up_atr": return S.atr[i] != null && x - S.c[i - 1] >= c.level * S.atr[i];
  }
  return false;
}
// Overnight cost a night in % of price: the demo's index swaps (read Nov 30) where known, else 10% a year, both sides.
const nightPct = (sym, px) => (SWAP_LONG[sym] ? SWAP_LONG[sym] / px * 100 : 10 / 365);
// One market's trades, returns in % of price after the spread and the nights held. raw: [t, o, h, l, c, v, spread].
function trades(raw, rule, sym) {
  const S = series(raw), R = {}, out = [], side = rule.side;
  for (const c of rule.conditions) if (/^rsi/.test(c.kind)) R[c.period] ||= rsi(S.c, c.period);
  for (let i = 200; i < raw.length - 1; i++) {
    if (S.atr[i] == null || !rule.conditions.every(c => fires(raw, S, R, c, i))) continue;
    const a = raw[i + 1], px = a[1], stop = px - side * rule.stop * S.atr[i], target = rule.target ? px + side * rule.target * S.atr[i] : null;
    let exit = null, j = i + 1;
    for (; j < raw.length && j <= i + rule.maxBars; j++) {
      const b = raw[j];
      // The stop is checked before the target inside a bar: the worse order, since the bar's path is unknown.
      if (side > 0 ? b[3] <= stop : b[2] >= stop) { exit = side > 0 ? Math.min(b[1], stop) : Math.max(b[1], stop); break; }
      if (target != null && (side > 0 ? b[2] >= target : b[3] <= target)) { exit = side > 0 ? Math.max(b[1], target) : Math.min(b[1], target); break; }
    }
    if (exit == null) { if (j >= raw.length) break; exit = raw[j][1]; }
    const nights = Math.floor((raw[Math.min(j, raw.length - 1)][0] - a[0]) / 86400), cost = (a[6] || 0) / px * 100 + nights * nightPct(sym, px);
    out.push({ t: a[0], r: side * (exit - px) / px * 100 - cost, cost });
    i = j; // one trade at a time
  }
  return out;
}

// getBars(sym, tf, count) -> raw bars. Returns { id, rule, text, cells, verdict } or throws when bars are missing.
function test(rule, getBars) {
  const all = [], per = {};
  for (const m of rule.markets) { const t = trades(getBars(m, rule.timeframe, TIMEFRAMES[rule.timeframe]), rule, m); per[m] = t.length; all.push(...t); }
  return { id: idOf(rule), rule, text: describe(rule), per, verdict: verdict(all) };
}

module.exports = { SCHEMA, KINDS, MARKETS, TIMEFRAMES, check, test, trades, describe, idOf };
