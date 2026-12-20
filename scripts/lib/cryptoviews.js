// One JSON answer per Crypto page module (GET /crypto.json?m=LIQ&sym=BTCUSDT, served by scripts/live.js).
// Sources are free public endpoints (scripts/lib/cryptostream.js); math in scripts/lib/cryptomath.js. Read-only: nothing here orders.
// Each answer carries asOf and its sources; what cannot be had for free says so in `unavailable` instead of showing a made-up number.
const fs = require("node:fs");
const path = require("node:path");
const C = require("./cryptostream");
const M = require("./cryptomath");
const A = require("./cryptoalerts");
const ROOT = path.join(__dirname, "..", "..");
const BF = "https://fapi.binance.com", BS = "https://api.binance.com", DB = "https://www.deribit.com/api/v2/public";
const SYMS = Object.keys(C.SYMS), enc = x => encodeURIComponent(JSON.stringify(x));
const na = (why, needs) => ({ unavailable: true, why, needs });
const kl = rows => rows.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], end: k[6], tb: +k[9] }));
const J = (...f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", ...f), "utf8")); } catch { return null; } };
const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const expiry = s => { const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(s); return m ? Date.UTC(2000 + +m[3], MON[m[2]], +m[1], 8) : null; }; // Deribit settles at 08:00 UTC

async function daily(sym) { // completed spot days since 2019
  let out = [], start = Date.UTC(2019, 0, 1);
  for (let i = 0; i < 5; i++) { const r = await C.get("binance spot", `${BS}/api/v3/klines?symbol=${sym}&interval=1d&limit=1000&startTime=${start}`, 36e5); out.push(...r); if (r.length < 1000) break; start = r.at(-1)[0] + 864e5; }
  return kl(out).filter(d => d.end < Date.now());
}

const V = {};
V.STATUS = async () => {
  const [t, g] = await Promise.all([C.soft(C.get("binance spot", `${BS}/api/v3/ticker/24hr?symbols=${enc(SYMS)}`, 5000)), C.soft(C.get("coingecko", "https://api.coingecko.com/api/v3/global", 3e5))]);
  const G = g?.data;
  return { prices: Array.isArray(t) ? t.map(x => ({ sym: x.symbol, last: +x.lastPrice, chg: +x.priceChangePercent, qv: +x.quoteVolume, at: x.closeTime })) : [], global: G ? { mcap: G.total_market_cap.usd, mcapChg: G.market_cap_change_percentage_24h_usd, vol: G.total_volume.usd, btcDom: G.market_cap_percentage.btc, ethDom: G.market_cap_percentage.eth, at: G.updated_at * 1000 } : null,
    health: Object.fromEntries(Object.entries(C.health).filter(([k]) => !k.startsWith("futures:"))), ws: C.S.ws, started: C.S.started, books: Object.fromEntries(SYMS.map(s => { const X = C.S.sym[s]; return [s, { snaps: X.snaps.length, last: X.snaps.at(-1)?.t ?? null, quarantined: X.quarantined, missing: X.missing, gaps: X.gaps.length }]; })) };
};

V.MKT = async () => {
  const [t, p, fi, g, ex] = await Promise.all([C.get("binance futures", `${BF}/fapi/v1/ticker/24hr`, 15000), C.get("binance futures", `${BF}/fapi/v1/premiumIndex`, 15000), C.soft(C.get("binance futures", `${BF}/fapi/v1/fundingInfo`, 36e5)), C.soft(C.get("coingecko", "https://api.coingecko.com/api/v3/global", 3e5)), C.soft(C.get("binance futures", `${BF}/fapi/v1/exchangeInfo`, 36e5))]);
  const P = new Map(p.map(x => [x.symbol, x])), H = new Map((Array.isArray(fi) ? fi : []).map(x => [x.symbol, x.fundingIntervalHours]));
  const coin = ex?.symbols ? new Set(ex.symbols.filter(x => x.underlyingType === "COIN" && x.contractType === "PERPETUAL").map(x => x.symbol)) : null; // Binance also lists stock, gold and FX perpetuals: left out
  const rows = t.filter(x => /^[A-Z0-9]+USDT$/.test(x.symbol) && P.has(x.symbol) && (!coin || coin.has(x.symbol))).sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, 40).map(x => {
    const q = P.get(x.symbol), h = H.get(x.symbol) || 8;
    return { sym: x.symbol, last: +x.lastPrice, chg: +x.priceChangePercent, qv: +x.quoteVolume, funding: +q.lastFundingRate, hours: h, fundAnn: M.annualFunding(+q.lastFundingRate, h), mark: +q.markPrice, index: +q.indexPrice };
  });
  return { asOf: Date.now(), sources: ["Binance USD-M 24h tickers and premium index", "CoinGecko global"], rows, cryptoOnly: !!coin, global: g?.data ? { mcap: g.data.total_market_cap.usd, mcapChg: g.data.market_cap_change_percentage_24h_usd, btcDom: g.data.market_cap_percentage.btc, ethDom: g.data.market_cap_percentage.eth, vol: g.data.total_volume.usd } : null };
};

// Sub-minute candles: spot from Binance's own 1 s klines; perpetual from the desk's trade stream (so only since it started).
// Seconds with no trade get no candle. History: `end` (ms) asks for the bars before it. Compare: any Binance USDT pair.
const TFS = ["1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"], SUBS = { "1s": 1, "5s": 5, "15s": 15, "30s": 30 };
const OIP = ["5m", "15m", "30m", "1h", "4h", "1d"]; // periods Binance keeps open-interest history for (last 30 days only)
const row7 = b => [b.t, b.o, b.h, b.l, b.c, b.v, b.tb];
async function chartBars(sym, tf, perp, end, now) {
  const sec = SUBS[tf];
  if (sec && perp) {
    const X = C.S.sym[sym];
    if (!X) return { bars: [], source: "trade stream", note: "Sub-minute perpetual candles exist only for BTC, ETH and SOL (built from the desk's trade stream)." };
    const rows = [...X.secs.values()].filter(r => end == null || r[0] < end);
    return { bars: M.aggSeconds(rows, sec, now).slice(-500), source: "Binance USD-M trade stream (built here)", note: `Built from trades since the stream started ${C.S.started ? new Date(C.S.started).toISOString().slice(11, 16) + " UTC" : "(not started)"}; kept 2 hours.` };
  }
  if (sec) {
    const rows = []; let e = end ?? null;
    for (let i = 0; i < Math.min(5, Math.ceil(500 * sec / 1000)); i++) {
      const r = await C.get("binance spot", `${BS}/api/v3/klines?symbol=${sym}&interval=1s&limit=1000${e ? `&endTime=${e}` : ""}`, e ? 6e4 : 1000);
      if (!r.length) break; rows.unshift(...kl(r).map(row7)); e = r[0][0] - 1; if (r.length < 1000) break;
    }
    return { bars: M.aggSeconds(rows, sec, now).slice(-500), source: "Binance spot 1 s klines" };
  }
  const r = await C.get(perp ? "binance futures" : "binance spot", `${perp ? BF + "/fapi/v1" : BS + "/api/v3"}/klines?symbol=${sym}&interval=${tf}&limit=500${end ? `&endTime=${end - 1}` : ""}`, end ? 3e5 : 4000);
  return { bars: kl(r).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, tb: b.tb, open: b.end > now })), source: `Binance ${perp ? "USD-M perpetual" : "spot"} klines` };
}
V.CHART = async (sym, q) => {
  const tf = TFS.includes(q.tf) ? q.tf : "15m", perp = q.market === "perp", now = Date.now(), end = /^\d{13}$/.test(q.end || "") ? Math.min(+q.end, now) : null;
  const cmpSym = /^[A-Z0-9]{2,15}USDT$/.test(q.cmp || "") && q.cmp !== sym ? q.cmp : null;
  const [main, cmp] = await Promise.all([chartBars(sym, tf, perp, end, now), cmpSym ? C.soft(chartBars(cmpSym, tf, perp, end, now)) : null]);
  const out = { asOf: now, tf, market: perp ? "perp" : "spot", sym, bars: main.bars, sources: [main.source], note: main.note || null };
  if (cmpSym) out.cmp = cmp?.bars ? { sym: cmpSym, bars: cmp.bars.map(b => [b.t, b.c]) } : { sym: cmpSym, error: cmp?.error || "no data" };
  if (end != null) return out; // history page: bars only
  const t0 = main.bars[0]?.t ?? now, X = C.S.sym[sym];
  const [oi, fund] = await Promise.all([OIP.includes(tf) ? C.soft(C.get("binance futures", `${BF}/futures/data/openInterestHist?symbol=${sym}&period=${tf}&limit=500`, 6e4)) : null, C.soft(C.get("binance futures", `${BF}/fapi/v1/fundingRate?symbol=${sym}&limit=1000`, 6e5))]);
  out.oi = Array.isArray(oi) ? oi.map(x => [x.timestamp, +x.sumOpenInterestValue]) : na(OIP.includes(tf) ? "Binance open-interest history did not answer" : `Binance keeps open-interest history only for ${OIP.join(", ")}`, null);
  out.funding = Array.isArray(fund) ? fund.filter(x => x.fundingTime >= t0).map(x => [x.fundingTime, +x.fundingRate]) : na("Binance funding history did not answer", null);
  out.liqs = C.S.liq.filter(x => x.sym === sym && x.t >= t0).map(x => ({ t: x.t, side: x.side, price: x.price, usd: x.usd }));
  out.depth = X?.raw ? { t: X.raw.t, ...M.depthCurve(X.raw.bids, X.raw.asks, 0.01) } : null;
  out.alerts = A.forSym(sym);
  out.sources.push("Binance USD-M open interest, funding, forced orders (largest per symbol per second) and book");
  return out;
};

V.FLOW = async (sym, q) => {
  const X = C.S.sym[sym], bar = [1, 5, 15].includes(+q.bar) ? +q.bar : 1, ms = bar * 60000;
  const bars = M.footprintBars(X.cells, bar, X.gaps).slice(-40).map(b => {
    const mins = Object.keys(X.ohlc).map(Number).filter(m => m >= b.t && m < b.t + ms).sort((a, z) => a - z);
    return mins.length ? { ...b, o: X.ohlc[mins[0]][0], h: Math.max(...mins.map(m => X.ohlc[m][1])), l: Math.min(...mins.map(m => X.ohlc[m][2])), c: X.ohlc[mins.at(-1)][3] } : b;
  });
  const prof = {}; for (const b of bars) for (const r of b.rows) { const p = (prof[r.p] ||= { p: r.p, buy: 0, sell: 0, unknown: 0 }); p.buy += r.buy; p.sell += r.sell; p.unknown += r.unknown; }
  const profile = Object.values(prof).sort((a, b) => a.p - b.p), va = M.valueArea(profile.map(r => ({ p: r.p, v: r.buy + r.sell + r.unknown })));
  const med = M.median(bars.map(b => Math.abs(b.delta))) || 0;
  const absorption = bars.filter(b => b.o != null && med && Math.abs(b.delta) >= 2 * med && b.c !== b.o && Math.sign(b.delta) !== Math.sign(b.c - b.o)).map(b => ({ t: b.t, delta: b.delta, move: b.c - b.o }));
  const vol = bars.reduce((s, b) => s + b.buy + b.sell + b.unknown, 0), unk = bars.reduce((s, b) => s + b.unknown, 0);
  return { asOf: Date.now(), sources: ["Binance USD-M aggTrade stream (aggressor side from the exchange)"], bar, step: C.SYMS[sym].step, bars, profile, va, absorption,
    tape: X.tape.slice(-80).reverse(), big: X.big.slice(-40).reverse(), bigMin: C.SYMS[sym].big,
    coverage: { since: C.S.ws.since, started: C.S.started, ws: C.S.ws.state, missingTrades: X.missing, gapMinutes: X.gaps.length, unknownShare: vol ? unk / vol : null } };
};

V.LIQ = async (sym, q) => {
  const X = C.S.sym[sym], mins = Math.min(60, Math.max(5, +q.minutes || 30)), now = Date.now(), snaps = X.snaps.filter(s => s.t >= now - mins * 60000);
  const R = X.raw, stale = !R || now - R.t > 30000;
  const imb = R ? [10, 25, 50, 100].map(bps => { const b = M.depthWithin(R.bids, R.mid, bps), a = M.depthWithin(R.asks, R.mid, bps); return { bps, bid: b, ask: a, imb: M.imbalance(b, a) }; }) : [];
  const walls = M.wallCandidates(X.snaps.slice(-60).map(s => ({ book: Object.fromEntries(s.book) }))).slice(0, 8);
  const L = C.S.liq, tot = (from, s) => { const o = { long: 0, short: 0, n: 0 }; for (const x of L) if (x.t >= from && (!s || x.sym === s)) { o[x.side] += x.usd; o.n++; } return o; };
  const bySym = {}; for (const x of L) if (x.t >= now - 864e5) bySym[x.sym] = (bySym[x.sym] || 0) + x.usd;
  return { asOf: now, sources: ["Binance USD-M depth (1000 levels) sampled every 10 s", "Binance aggTrade and forceOrder streams"], step: C.SYMS[sym].step, stale, snaps, imb, walls,
    liq: { events: L.filter(x => x.sym === sym).slice(-150).reverse(), h1: tot(now - 36e5, sym), h24: tot(now - 864e5, sym), all24: tot(now - 864e5), top: Object.entries(bySym).sort((a, b) => b[1] - a[1]).slice(0, 10), since: C.S.ws.since,
      note: "Observed forced orders only. Binance sends at most one per symbol per second, so these totals are a floor." } };
};
// Estimated liquidation levels (cryptomath.liqEstimate): a model from Binance 15-minute OI changes, never known orders.
V.LIQEST = async sym => {
  const now = Date.now(), step = C.SYMS[sym].step * 20;
  const [k, oi] = await Promise.all([C.get("binance futures", `${BF}/fapi/v1/klines?symbol=${sym}&interval=15m&limit=288`, 6e4), C.get("binance futures", `${BF}/futures/data/openInterestHist?symbol=${sym}&period=15m&limit=300`, 6e4)]);
  const bars = kl(k), E = M.liqEstimate(bars, oi.map(x => [x.timestamp, +x.sumOpenInterestValue]), { step }), last = bars.at(-1).c, lo = last * 0.85, hi = last * 1.15;
  const keep = cells => cells.filter(([p]) => p >= lo && p <= hi).map(([p, v]) => [p, Math.round(v)]);
  return { asOf: now, sources: ["Binance USD-M 15-minute klines and open-interest history", "observed forced orders from the desk's stream"], step, last,
    bars: bars.map(b => [b.t, b.h, b.l, b.c]), cols: E.cols.map(c => [c.t, Math.round(c.hit), keep(c.cells)]), now: { long: keep(E.now.long), short: keep(E.now.short) },
    observed: C.S.liq.filter(x => x.sym === sym && x.t >= bars[0].t).map(x => [x.t, x.price, Math.round(x.usd), x.side]), assumptions: { mix: M.LIQ_MIX, mmr: 0.004, longShare: 0.5 },
    notes: ["ESTIMATED CONCENTRATION: each rise in open interest is assumed to be new positions at that bar's average price, half long and half short, at 10x/25x/50x/100x leverage (35/30/20/15%), 0.4% maintenance margin. Real traders' entries, leverage and stops are not public.", "A level disappears once price trades through it (counted as estimated liquidations); a fall in open interest shrinks every level. Dots are liquidations the desk actually saw."] };
};


V.WHALE = async sym => {
  const X = C.S.sym[sym], coin = C.SYMS[sym].coin;
  const [mp, fee] = coin === "BTC" ? await Promise.all([C.soft(C.get("mempool.space", "https://mempool.space/api/mempool/recent", 15000)), C.soft(C.get("mempool.space", "https://mempool.space/api/v1/fees/recommended", 60000))]) : [null, null];
  const mid = X.raw?.mid;
  return { asOf: Date.now(), sources: ["Binance USD-M aggTrade stream", ...(coin === "BTC" ? ["mempool.space (Bitcoin mempool)"] : [])], big: X.big.slice(-80).reverse(), bigMin: C.SYMS[sym].big, since: C.S.ws.since,
    mempool: Array.isArray(mp) ? mp.map(t => ({ txid: t.txid, btc: t.value / 1e8, usd: mid ? t.value / 1e8 * mid : null, feeRate: t.fee / t.vsize })).sort((a, b) => b.btc - a.btc) : coin === "BTC" ? { error: mp?.error } : null, fees: fee && !fee.error ? fee : null,
    labels: na("Who owns a wallet (exchange, fund, whale) comes from paid label sets; addresses alone prove nothing.", "an Arkham, Nansen or Glassnode key") };
};

V.DERIV = async sym => {
  const s = C.SYMS[sym], g = (src, u, ttl = 15000, o) => C.soft(C.get(src, u, ttl, o));
  const [pi, fi, oi, ls, top, tk, fr, by, okf, okoi, hl, df] = await Promise.all([
    g("binance futures", `${BF}/fapi/v1/premiumIndex?symbol=${sym}`), g("binance futures", `${BF}/fapi/v1/fundingInfo`, 36e5),
    g("binance futures", `${BF}/futures/data/openInterestHist?symbol=${sym}&period=5m&limit=288`, 60000), g("binance futures", `${BF}/futures/data/globalLongShortAccountRatio?symbol=${sym}&period=5m&limit=288`, 60000),
    g("binance futures", `${BF}/futures/data/topLongShortPositionRatio?symbol=${sym}&period=5m&limit=288`, 60000), g("binance futures", `${BF}/futures/data/takerlongshortRatio?symbol=${sym}&period=5m&limit=288`, 60000),
    g("binance futures", `${BF}/fapi/v1/fundingRate?symbol=${sym}&limit=270`, 6e5), g("bybit", `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${sym}`),
    g("okx", `https://www.okx.com/api/v5/public/funding-rate?instId=${s.okx}-SWAP`), g("okx", `https://www.okx.com/api/v5/public/open-interest?instId=${s.okx}-SWAP`),
    g("hyperliquid", "https://api.hyperliquid.xyz/info", 15000, { body: JSON.stringify({ type: "metaAndAssetCtxs" }) }), s.deribit ? g("deribit", `${DB}/get_book_summary_by_currency?currency=${s.deribit}&kind=future`, 30000) : null]);
  const venues = [], ok = x => x && !x.error;
  if (ok(pi)) { const h = (Array.isArray(fi) ? fi.find(x => x.symbol === sym)?.fundingIntervalHours : null) || 8; venues.push({ venue: "Binance", rate: +pi.lastFundingRate, hours: h, mark: +pi.markPrice, index: +pi.indexPrice, next: pi.nextFundingTime, oiUsd: Array.isArray(oi) ? +oi.at(-1).sumOpenInterestValue : null }); }
  const y = by?.result?.list?.[0]; if (y) venues.push({ venue: "Bybit", rate: +y.fundingRate, hours: +y.fundingIntervalHour || 8, mark: +y.markPrice, index: +y.indexPrice, next: +y.nextFundingTime, oiUsd: +y.openInterestValue });
  const o = okf?.data?.[0], oo = okoi?.data?.[0]; if (o) venues.push({ venue: "OKX", rate: +o.fundingRate, hours: (+o.nextFundingTime - +o.fundingTime) / 36e5 || 8, next: +o.fundingTime, oiUsd: oo ? +oo.oiUsd : null });
  if (Array.isArray(hl)) { const i = hl[0].universe.findIndex(u => u.name === s.hl), c = hl[1][i]; if (c) venues.push({ venue: "Hyperliquid", rate: +c.funding, hours: 1, mark: +c.markPx, index: +c.oraclePx, oiUsd: +c.openInterest * +c.markPx }); }
  const D = ok(df) ? df.result : [], perp = D.find(x => x.instrument_name.endsWith("PERPETUAL")); if (perp) venues.push({ venue: "Deribit", rate: perp.funding_8h, hours: 8, mark: perp.mark_price, index: perp.estimated_delivery_price, oiUsd: perp.quote_currency === "USD" ? perp.open_interest : perp.open_interest * perp.mark_price });
  for (const v of venues) v.ann = M.annualFunding(v.rate, v.hours);
  const term = D.filter(x => !x.instrument_name.endsWith("PERPETUAL")).map(x => { const e = expiry(x.instrument_name.split("-")[1]), days = (e - Date.now()) / 864e5; return { name: x.instrument_name, expiry: e, days, mark: x.mark_price, index: x.estimated_delivery_price, oi: x.open_interest, ...M.basis(x.mark_price, x.estimated_delivery_price, days) }; }).sort((a, b) => a.expiry - b.expiry);
  const series = (a, f) => (Array.isArray(a) ? a.map(r => [r.timestamp, f(r)]) : []);
  const oiS = Array.isArray(oi) ? oi : [], first = oiS[0], last = oiS.at(-1);
  return { asOf: Date.now(), sources: ["Binance USD-M (premium index, OI, ratios, funding)", "Bybit", "OKX", "Hyperliquid", "Deribit futures"], venues, term,
    oi: series(oi, r => +r.sumOpenInterestValue), oiCoins: series(oi, r => +r.sumOpenInterest), accounts: series(ls, r => +r.longShortRatio), topPos: series(top, r => +r.longShortRatio), taker: series(tk, r => +r.buySellRatio),
    funding: Array.isArray(fr) ? fr.map(r => [r.fundingTime, +r.fundingRate]) : [],
    change: first && last ? { coins: (last.sumOpenInterest / first.sumOpenInterest - 1) * 100, usd: (last.sumOpenInterestValue / first.sumOpenInterestValue - 1) * 100, hours: (last.timestamp - first.timestamp) / 36e5 } : null,
    notes: ["Account ratio = share of accounts net long; top-trader ratio = their positions. They are different numbers and are not averaged.", "Funding is a rate per interval, annualised simply for comparison; it is not a promised yield.", "Rising OI does not say whether new positions are longs or shorts: every contract has both."] };
};

V.OPT = async (sym, q) => {
  const coin = C.SYMS[sym].deribit;
  if (!coin) return na(`Deribit's free option feed here has BTC and ETH only.`, "a SOL option venue feed");
  const [o, d] = await Promise.all([C.get("deribit", `${DB}/get_book_summary_by_currency?currency=${coin}&kind=option`, 60000), C.soft(daily(sym))]);
  const now = Date.now(), byExp = new Map();
  for (const r of o.result) {
    const [, e, k, cp] = r.instrument_name.split("-"), exp = expiry(e), T = (exp - now) / 864e5 / 365, F = r.underlying_price, K = +k, call = cp === "C";
    if (!(T > 0) || !F) continue;
    const g = r.mark_iv > 0 ? M.b76(F, K, T, r.mark_iv / 100, call) : null;
    (byExp.get(exp) || byExp.set(exp, []).get(exp)).push({ K, call, iv: r.mark_iv || null, mark: r.mark_price, bid: r.bid_price, ask: r.ask_price, oi: r.open_interest, F, T, delta: g?.delta ?? null, gamma: g?.gamma ?? null, name: r.instrument_name });
  }
  const term = [...byExp.entries()].sort((a, b) => a[0] - b[0]).map(([exp, xs]) => {
    const F = xs[0].F, T = xs[0].T, otm = xs.filter(x => (x.call ? x.K >= F : x.K < F) && x.iv).sort((a, b) => a.K - b.K);
    let atm = null; for (let i = 1; i < otm.length; i++) if (otm[i - 1].K <= F && F <= otm[i].K) atm = otm[i - 1].iv + (F - otm[i - 1].K) / (otm[i].K - otm[i - 1].K) * (otm[i].iv - otm[i - 1].iv);
    const c25 = M.ivAtDelta(xs.filter(x => x.call), 0.25), p25 = M.ivAtDelta(xs.filter(x => !x.call), -0.25), co = xs.filter(x => x.call).reduce((s, x) => s + x.oi, 0), po = xs.filter(x => !x.call).reduce((s, x) => s + x.oi, 0);
    return { exp, days: T * 365, F, atm, rr25: c25 != null && p25 != null ? c25 - p25 : null, callOi: co, putOi: po, pcr: co ? po / co : null, move: atm ? F * atm / 100 * Math.sqrt(T) : null, n: xs.length };
  });
  const pick = byExp.has(+q.exp) ? +q.exp : (term.find(t => t.days >= 3) || term[0])?.exp, xs = byExp.get(pick) || [], F = xs[0]?.F;
  const strikes = [...new Set(xs.map(x => x.K))].sort((a, b) => a - b).map(K => { const c = xs.find(x => x.K === K && x.call), p = xs.find(x => x.K === K && !x.call), w = x => (x && (!x.bid || (x.ask - x.bid) / ((x.ask + x.bid) / 2) > 0.2)); return { K, c, p, wideC: w(c), wideP: w(p) }; });
  const atmC = xs.filter(x => x.call && x.mark > 0).sort((a, b) => Math.abs(a.K - F) - Math.abs(b.K - F))[0];
  const check = atmC ? { name: atmC.name, deribit: atmC.iv, ours: (M.impliedVol(atmC.mark * atmC.F, atmC.F, atmC.K, atmC.T, true) ?? NaN) * 100 } : null;
  const closes = Array.isArray(d) ? d.map(x => x.c) : [], grid = Array.from({ length: 17 }, (_, i) => +(-0.4 + i * 0.05).toFixed(2));
  const surface = { grid, rows: [...byExp.entries()].sort((a, b) => a[0] - b[0]).filter(([, xs]) => xs[0].T * 365 >= 1).map(([exp, xs]) => { const F = xs[0].F; return { exp, days: xs[0].T * 365, iv: M.ivGrid(xs.filter(x => (x.call ? x.K >= F : x.K < F)), F, grid) }; }) };
  return { asOf: now, sources: ["Deribit option and future book summaries (public)", "Binance spot daily closes"], coin, term, exp: pick, F, strikes, check, surface,
    rv: { d7: M.realizedVol(closes.slice(-8)), d30: M.realizedVol(closes.slice(-31)), d90: M.realizedVol(closes.slice(-91)) },
    quality: { options: o.result.length, noBid: o.result.filter(r => !r.bid_price).length },
    notes: ["IV and Greeks: Black-76 on each expiry's forward (Deribit's underlying price), rates at zero, expiry 08:00 UTC; delta from Deribit's mark IV.", "25-delta risk reversal = call IV minus put IV at 25 delta (positive: calls dearer).", "Expected move = forward x ATM IV x sqrt(time): a one-standard-deviation range under the model, not a prediction.", "Dealer gamma is not shown: it needs to know which side dealers hold, which is not public."] };
};

const ASSET = { BTC: /\bbitcoin\b|\bbtc\b/i, ETH: /\bether(eum)?\b|\beth\b/i, SOL: /\bsolana\b|\bsol\b/i };
const TYPE = [["security", /hack|exploit|breach|drain|stolen|phish/i], ["ETF", /\betfs?\b/i], ["regulation", /\bsec\b|regulat|lawsuit|\bbill\b|cftc|ban\b|court/i], ["listing", /\blist(s|ing|ed)\b|delist/i], ["supply", /unlock|vesting|burn|halving/i], ["macro", /\bfed\b|\bcpi\b|inflation|rate cut|tariff|treasury/i]];
const decode = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#8217;/g, "’").trim();
function rss(xml, source) { const out = []; for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) { const t = f => decode((new RegExp(`<${f}[^>]*>([\\s\\S]*?)</${f}>`).exec(m[1]) || [])[1] || ""); const link = t("link"); if (/^https?:\/\//.test(link)) out.push({ title: t("title"), link, at: Date.parse(t("pubDate")) || null, source }); } return out; }
V.RADAR = async () => {
  const [ct, de] = await Promise.all([C.soft(C.get("cointelegraph", "https://cointelegraph.com/rss", 3e5, { text: true })), C.soft(C.get("decrypt", "https://decrypt.co/feed", 3e5, { text: true }))]);
  const wire = (J("live", "wire.json")?.last?.items || []).filter(x => /bitcoin|crypto|ether|solana|\bbtc\b|coinbase|blockchain|stablecoin|defi|\bmstr\b/i.test(x.title)).map(x => ({ title: x.title, link: x.link, at: x.at * 1000, source: "Yahoo Finance (desk wire)" }));
  const all = [...(typeof ct === "string" ? rss(ct, "Cointelegraph") : []), ...(typeof de === "string" ? rss(de, "Decrypt") : []), ...wire].filter(x => x.title).sort((a, b) => (a.at || 0) - (b.at || 0));
  const seen = new Map();
  for (const x of all) { const k = x.title.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).slice(0, 8).join(" "); const f = seen.get(k); if (f) { f.reposts.push(x.source); continue; } seen.set(k, { ...x, reposts: [], assets: Object.keys(ASSET).filter(a => ASSET[a].test(x.title)), type: (TYPE.find(([, re]) => re.test(x.title)) || ["news"])[0] }); }
  return { asOf: Date.now(), sources: ["Cointelegraph RSS", "Decrypt RSS", "the desk's Yahoo Finance wire"], items: [...seen.values()].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 80), errors: [ct?.error, de?.error].filter(Boolean),
    notes: ["Headlines and links only; the articles stay on their sites.", "Type and asset tags are keyword matches, shown as tags, not verified facts. No sentiment score: none has been validated."] };
};

V.CAP = async () => {
  const g = (src, u, ttl) => C.soft(C.get(src, u, ttl));
  const [st, sc, ch, cats, fees] = await Promise.all([g("defillama", "https://stablecoins.llama.fi/stablecoins?includePrices=false", 18e5), g("defillama", "https://stablecoins.llama.fi/stablecoinchains", 18e5), g("defillama", "https://api.llama.fi/v2/chains", 18e5),
    g("coingecko", "https://api.coingecko.com/api/v3/coins/categories", 18e5), g("defillama", "https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true", 36e5)]);
  const usd = o => o?.peggedUSD ?? null, pa = (st?.peggedAssets || []).filter(a => a.pegType === "peggedUSD");
  const stable = pa.map(a => ({ name: a.name, sym: a.symbol, now: usd(a.circulating), d1: usd(a.circulatingPrevDay), d7: usd(a.circulatingPrevWeek), d30: usd(a.circulatingPrevMonth) })).filter(a => a.now).sort((a, b) => b.now - a.now);
  const sum = k => stable.reduce((s, a) => s + (a[k] || 0), 0);
  const C1 = Array.isArray(cats) ? cats.filter(c => c.market_cap >= 1e9 && c.market_cap_change_24h != null).sort((a, b) => b.market_cap_change_24h - a.market_cap_change_24h) : [];
  return { asOf: Date.now(), sources: ["DefiLlama stablecoins, chains and fees", "CoinGecko categories"],
    stable: { total: { now: sum("now"), d1: sum("d1"), d7: sum("d7"), d30: sum("d30") }, top: stable.slice(0, 12) },
    stableChains: Array.isArray(sc) ? sc.map(c => ({ name: c.name, usd: usd(c.totalCirculatingUSD) })).sort((a, b) => b.usd - a.usd).slice(0, 12) : [],
    tvl: Array.isArray(ch) ? ch.sort((a, b) => b.tvl - a.tvl).slice(0, 15).map(c => ({ name: c.name, tvl: c.tvl })) : [],
    sectors: (row => ({ up: C1.slice(0, 8).map(row), down: C1.slice(-8).reverse().map(row) }))(c => ({ name: c.name, mcap: c.market_cap, chg: c.market_cap_change_24h, usd: c.market_cap - c.market_cap / (1 + c.market_cap_change_24h / 100) })),
    fees: (fees?.protocols || []).filter(p => p.total24h).sort((a, b) => b.total24h - a.total24h).slice(0, 12).map(p => ({ name: p.name, category: p.category, d1: p.total24h, d7: p.total7d, chg: p.change_1d })),
    notes: ["Stablecoin supply change = coins minted minus redeemed (a real flow).", "Sector rows are market-cap change: mostly price, not money flowing in."] };
};

V.FUND = async sym => {
  const c = await C.get("coingecko", `https://api.coingecko.com/api/v3/coins/${C.SYMS[sym].cg}?localization=false&tickers=false&community_data=false&developer_data=false`, 18e5), m = c.market_data;
  return { asOf: Date.parse(c.last_updated) || Date.now(), sources: ["CoinGecko coin data"], name: c.name, sym: c.symbol.toUpperCase(), categories: c.categories, genesis: c.genesis_date, algo: c.hashing_algorithm,
    supply: { circulating: m.circulating_supply, total: m.total_supply, max: m.max_supply }, mcap: m.market_cap.usd, fdv: m.fully_diluted_valuation?.usd ?? null, ath: m.ath.usd, athDate: m.ath_date.usd, athChg: m.ath_change_percentage.usd,
    links: { home: c.links.homepage?.[0] || null, paper: c.links.whitepaper || null }, about: decode(c.description?.en || "").slice(0, 600),
    unlocks: na("Vesting and unlock schedules come from paid data sets.", "a Tokenomist or Messari key") };
};

V.CAL = async sym => {
  const coin = C.SYMS[sym].deribit, now = Date.now(), ev = [];
  if (coin) { const o = await C.soft(C.get("deribit", `${DB}/get_book_summary_by_currency?currency=${coin}&kind=option`, 60000)); const by = {}; for (const r of o?.result || []) { const e = expiry(r.instrument_name.split("-")[1]); by[e] = (by[e] || 0) + r.open_interest; } for (const [e, oi] of Object.entries(by)) ev.push({ at: +e, what: `Deribit ${coin} options expiry`, detail: `${oi.toLocaleString("en-US", { maximumFractionDigits: 0 })} ${coin} open interest`, status: "scheduled", source: "Deribit" }); }
  const d = await V.DERIV(sym); for (const v of d.venues) if (v.next) ev.push({ at: v.next, what: `${v.venue} funding`, detail: `current ${(v.rate * 100).toFixed(4)}% per ${v.hours} h`, status: "scheduled", source: v.venue });
  for (let i = 0; i < 8; i++) { const day = new Date(now + i * 864e5).toISOString().slice(0, 10), c = J("catalysts", `${day}.json`); for (const e of c?.events || []) if (e.ts && (e.region === "us" || /^USD/.test(e.name || ""))) ev.push({ at: e.ts * 1000, what: e.name, detail: "US macro (moves crypto too)", status: e.status || "scheduled", source: `desk calendar (${e.source})` }); } // only US events with a real timestamp
  return { asOf: now, sources: ["Deribit", "exchange funding clocks", "the desk's calendar (data/catalysts)"], events: ev.filter(e => e.at >= now - 36e5 && e.at <= now + 30 * 864e5).sort((a, b) => a.at - b.at),
    unlocks: na("Token unlocks and listings need paid calendars.", "a Tokenomist or Messari key") };
};

V.MEM = async sym => { const days = await daily(sym), s = M.similar(days), at = new Map(days.map((d, i) => [d.t, i])); for (const n of s?.neighbours || []) { const i = at.get(n.t); n.l1 = days[i + 1] ? (days[i + 1].l / days[i].c - 1) * 100 : null; } return { asOf: days.at(-1).t, sources: ["Binance spot daily closes"], day: days.at(-1), ...s, notes: ["Neighbours and scaling use only days whose 7-day outcome was known before today.", "Neighbour days overlap and cluster in time: treat their spread as rough."] }; };

V.REGIME = async sym => {
  const days = await daily(sym), r = M.regimes(days), X = C.S.sym[sym], now = Date.now();
  const hours = Array.from({ length: 24 }, (_, i) => C.S.liq.filter(x => x.sym === sym && x.t >= now - (i + 1) * 36e5 && x.t < now - i * 36e5).reduce((s, x) => s + x.usd, 0));
  const d25 = X.snaps.map(s => s.book.filter(([p]) => Math.abs(p - s.mid) / s.mid <= 0.0025).reduce((a, [, v]) => a + v, 0)), lastD = d25.at(-1), medD = M.median(d25);
  return { asOf: now, sources: ["Binance spot daily closes", "liquidation stream", "order book samples"], days: r.slice(-400), now: r.at(-1),
    live: { liq1h: hours[0], liqMedianHour: M.median(hours.slice(1)), forced: hours[0] > 3 * (M.median(hours.slice(1)) || Infinity), depth25: lastD ?? null, depthMedian: medD, thin: medD ? lastD < 0.5 * medD : null, since: C.S.ws.since },
    rules: "Trend: close vs a rising/falling 50-day average. Volatility: 30-day realised vol's percentile in the past year (top fifth high, bottom fifth low). A label must hold 3 days to switch.",
    compatible: "No crypto strategy has passed the desk's evidence bar in any regime (see LAB), so none is approved for any of them." };
};

V.XVEN = async sym => {
  const X = C.S.sym[sym], last = X.xven.at(-1);
  return { asOf: last?.t ?? null, sources: ["Binance, Coinbase, Kraken, Bybit, OKX spot; Binance and Hyperliquid perpetuals; Kraken USDT/USD and USDC/USD"], last, fees: C.FEES,
    history: X.xven.map(x => ({ t: x.t, dev: Object.fromEntries(x.rows.filter(r => r.devBps != null).map(r => [r.venue, r.devBps])) })),
    notes: ["Fees are each venue's default taker rate (assumed). Perpetuals are compared with spot as a basis, never as an arbitrage.", "Buying on one venue and selling on another needs money and coins already on both; transfers take time. A positive gap here is not a profit."] };
};

// Research pipeline counts for the crypto experiments: registered, tested, passed, paper, approved for real money (always a person's call).
function stages() {
  const ids = LAB.map(x => x[0]), mine = id => ids.some(x => id === x || id.startsWith(x + "|")), reg = new Set();
  try { for (const l of fs.readFileSync(path.join(ROOT, "data", "registry", "trials.jsonl"), "utf8").split(/\r?\n/)) { if (!l) continue; try { const r = JSON.parse(l); if (r.id && mine(r.id)) reg.add(r.id); } catch {} } } catch {}
  let paper = 0; try { paper = require("./bots").BOTS.filter(b => b.kind === "paper" && mine(String(b.trial || "").split("|")[0])).length; } catch {}
  return { registered: reg.size, paper, approved: 0 };
}
const LAB = [["exp-of", "Order flow on BTC perps (absorption, divergence, momentum)", "R", "cells"], ["exp-as", "BTC/ETH two hours after the US close", "%", "variants"], ["exp-af", "Weekly crypto momentum, 30 perps", "%/week", null], ["exp-au", "Long BTC/ETH/SOL after low funding (past-only cut)", "%", "cells"], ["exp-av", "Fade an estimated liquidation sweep for 1 h (BTC/ETH/SOL)", "%", "cells"]];
V.LAB = async () => ({ asOf: Date.now(), sources: ["data/shadow (the desk's experiment results)", "data/registry/trials.jsonl", "the bot registry"], stages: stages(), rows: LAB.flatMap(([id, name, unit, key]) => {
  const f = J("shadow", `${id}.json`); if (!f) return [{ id, name, unit, missing: true }];
  const cells = key ? Object.entries(f[key] || {}) : [[id, f]];
  return cells.map(([k, c]) => ({ id: k, name, unit, ran: f.ran, n: c.all?.n, avg: c.all?.avg, t: c.all?.t, olderAvg: c.older?.avg, newerAvg: c.newer?.avg, promising: !!c.promising, interim: f.interim ? f.decideOn : null }));
}), bar: "Promising needs both halves above zero with 100+ trades each and t >= 2 in the newer half; a pass needs 300+ trades and t >= 3 after costs." });

V.ORACLE = async sym => {
  const days = await daily(sym), c = days.map(d => d.c), last = c.at(-1), s = M.realizedVol(c.slice(-31)) / 100 / Math.sqrt(365);
  const bands = [1, 7].flatMap(h => [1, 1.645].map(z => ({ h, z, lo: last * Math.exp(-z * s * Math.sqrt(h)), hi: last * Math.exp(z * s * Math.sqrt(h)), ...M.rangeCoverage(c.slice(-760), h, z) })));
  return { asOf: days.at(-1).t, sources: ["Binance spot daily closes"], close: last, vol30: s * Math.sqrt(365) * 100, bands, closes: days.slice(-90).map(d => [d.t, d.c]),
    base: { d1: M.baseRates(c, 1, 0.01, c.length - 731), d7: M.baseRates(c, 7, 0.03, c.length - 737) }, direction: na("No directional model has been trained and validated on this desk; the funding idea (exp-au) did not pass.", "a model that beats the coin-flip baseline out of sample") };
};

// The research queue: one rule today (long after funding in its past 90 days' bottom tenth, exp-au, which did not pass), gated.
const ALPHA_LOG = path.join(ROOT, "data", "crypto", "alpha.jsonl"), logged = new Set();
V.ALPHA = async () => {
  const now = Date.now(), out = [];
  for (const sym of SYMS) {
    const fr = await C.soft(C.get("binance futures", `${BF}/fapi/v1/fundingRate?symbol=${sym}&limit=300`, 6e5)), X = C.S.sym[sym], why = [];
    if (!Array.isArray(fr) || fr.length < 271) { out.push({ sym, status: "rejected", why: ["funding history unavailable"] }); continue; }
    const rates = fr.map(r => +r.fundingRate), i = rates.length - 1, cut = M.pastQuantile(rates, i, 270, 0.1), lastT = fr[i].fundingTime;
    const sp = X.xven.at(-1)?.rows.find(r => r.venue === "Binance spot");
    if (rates[i] > cut) why.push(`funding ${(rates[i] * 100).toFixed(4)}% is above the past 90 days' bottom tenth (${(cut * 100).toFixed(4)}%)`);
    if (now - lastT > 9 * 36e5) why.push("last funding print older than 9 hours");
    if (C.S.ws.state !== "live") why.push("trade stream not live");
    if (!sp || sp.out || sp.spreadBps > 10) why.push("spot quote missing or spread over 10 bps");
    const row = { sym, status: why.length ? "rejected" : "candidate", why, rate: rates[i], cut, pct: rates.slice(i - 270, i).filter(x => x < rates[i]).length / 270, fundingTime: lastT, expires: lastT + 864e5, rule: "exp-au (did not pass): long 24 h after funding in its past 90 days' bottom tenth" };
    const key = `${sym}|${lastT}|${row.status}`;
    if (!logged.has(key)) { logged.add(key); try { fs.mkdirSync(path.dirname(ALPHA_LOG), { recursive: true }); fs.appendFileSync(ALPHA_LOG, JSON.stringify({ at: new Date(now).toISOString(), ...row }) + "\n"); } catch {} }
    out.push(row);
  }
  return { asOf: now, sources: ["Binance funding history", "the desk's live feeds"], rows: out, note: "Score is a rank, not a win probability. A candidate is research only: no rule here has passed, and nothing is ordered. Every evaluation is logged to data/crypto/alpha.jsonl." };
};

const MODS = Object.keys(V);
async function view(m, q = {}) {
  const sym = SYMS.includes(q.sym) ? q.sym : "BTCUSDT";
  if (!MODS.includes(m)) return { error: `unknown module ${m}` };
  C.start();
  try { return await V[m](sym, q); } catch (e) { return { error: String(e.message).slice(0, 200), asOf: Date.now() }; }
}
module.exports = { view, MODS, expiry, rss };
