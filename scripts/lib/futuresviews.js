// The Futures page's data (/futures.json?m=MOD&sym=, live/futures.html): the 18 CME futures the old Chart Analysis lists,
// from free public sources only: Yahoo (unofficial, can lag) prices, bars and contract months; the CFTC's Commitments of
// Traders; the desk's own calendar and trial registry. No free source has CME order books, the tape or option chains, so the
// crypto page's FLOW, LIQ, WHALE, options and ALPHA modules have no futures twin. Read-only: nothing here can place an order.
const fs = require("node:fs");
const path = require("node:path");
const C = require("./cryptostream"); // only its cached fetch and health list; the crypto streams are not started here
const M = require("./cryptomath");
const X = require("./futuresmath");
const chartproxy = require("./chartproxy");
const stream = require("./lsestream");
const ROOT = path.join(__dirname, "..", "..");
const YQ = "https://query2.finance.yahoo.com", CFTC = "https://publicreporting.cftc.gov/resource";
const J = (...f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", ...f), "utf8")); } catch { return null; } };
const na = (why, needs) => ({ unavailable: true, why, needs });
const TFF = "gpe5-46if", DIS = "72hh-3qpy";
// sym: [name, sector, Yahoo root, exchange suffix, listed months, [COT report, CFTC code], matching implied-vol index]
const F = {
  "ES=F": ["E-mini S&P 500", "Equity index", "ES", "CME", "HMUZ", ["tff", "13874A"], "^VIX"], "NQ=F": ["E-mini Nasdaq-100", "Equity index", "NQ", "CME", "HMUZ", ["tff", "209742"], "^VXN"],
  "YM=F": ["E-mini Dow ($5)", "Equity index", "YM", "CBT", "HMUZ", ["tff", "124603"]], "RTY=F": ["E-mini Russell 2000", "Equity index", "RTY", "CME", "HMUZ", ["tff", "239742"]],
  "NKD=F": ["Nikkei 225 (dollar)", "Equity index", "NKD", "CME", "HMUZ", ["tff", "240741"]],
  "GC=F": ["Gold", "Metals", "GC", "CMX", "GJMQVZ", ["dis", "088691"], "^GVZ"], "SI=F": ["Silver", "Metals", "SI", "CMX", "HKNUZ", ["dis", "084691"]],
  "PL=F": ["Platinum", "Metals", "PL", "NYM", "FJNV", ["dis", "076651"]], "HG=F": ["Copper", "Metals", "HG", "CMX", "HKNUZ", ["dis", "085692"]],
  "CL=F": ["Crude oil WTI", "Energy", "CL", "NYM", X.MCODE, ["dis", "067651"], "^OVX"], "BZ=F": ["Brent crude", "Energy", "BZ", "NYM", X.MCODE, ["dis", "06765T"]],
  "NG=F": ["Natural gas (Henry Hub)", "Energy", "NG", "NYM", X.MCODE, ["dis", "023651"]],
  "6E=F": ["Euro FX", "Currencies", "6E", "CME", "HMUZ", ["tff", "099741"]], "6J=F": ["Japanese yen", "Currencies", "6J", "CME", "HMUZ", ["tff", "097741"]],
  "6B=F": ["British pound", "Currencies", "6B", "CME", "HMUZ", ["tff", "096742"]], "ZN=F": ["10-year Treasury note", "Rates", "ZN", "CBT", "HMUZ", ["tff", "043602"]],
  "BTC=F": ["Bitcoin (CME)", "Crypto", "BTC", "CME", X.MCODE, ["tff", "133741"]], "ETH=F": ["Ether (CME)", "Crypto", "ETH", "CME", X.MCODE, ["tff", "146021"]],
};
const SYMS = Object.keys(F), INDEX = ["ES=F", "NQ=F", "YM=F", "RTY=F"];
const VOLS = [["^VIX9D", "S&P 500, 9 days"], ["^VIX", "S&P 500, 30 days"], ["^VIX3M", "S&P 500, 3 months"], ["^VIX6M", "S&P 500, 6 months"], ["^VVIX", "volatility of the VIX"], ["^SKEW", "S&P 500 tail skew"], ["^VXN", "Nasdaq-100, 30 days"], ["^OVX", "crude oil, 30 days"], ["^GVZ", "gold, 30 days"]];

// ---- sources ----------------------------------------------------------------------------------------------
// Prices for many symbols: London Strategic Edge's (history plus live trades) wherever its stream covers the session,
// Yahoo's for the rest. Never mixed within one symbol: LSE may already be on the next contract while Yahoo is not.
async function spark(syms, range, interval, ttl) {
  let out = {}, err = null;
  try { out = await sparkYahoo(syms, range, interval, ttl); } catch (e) { err = e; }
  const after = new Date(Date.now() - 864e5).toISOString().slice(0, 10), now = X.sessionKey(Date.now());
  for (const s of syms) {
    if (!stream.WANT.includes(s)) continue;
    const d = await chartproxy.bars(s, "1d").catch(() => null); if (d?.source !== "lse-live") continue;
    const bar = d.bars.at(-1), today = X.sessionKey(bar[0] * 1000) === now ? bar : null;
    const pts = (stream.barsAfter(s, after, 300) || []).filter(b => X.sessionKey(b[0] * 1000) === now).map(b => [b[0] * 1000, b[4]]);
    out[s] = { last: d.price, prev: d.prevClose, at: (d.priceTime ?? bar[0]) * 1000, hi: today?.[2] ?? null, lo: today?.[3] ?? null, vol: today?.[5] ?? null, pts, src: "lse" };
  }
  if (err && !Object.keys(out).length) throw err;
  return out;
}
// Yahoo's spark endpoint: many symbols in one request; meta has the price, prior close, day range and time.
async function sparkYahoo(syms, range = "1d", interval = "5m", ttl = 15000) {
  const j = await C.get("futures: yahoo", `${YQ}/v7/finance/spark?symbols=${encodeURIComponent(syms.join(","))}&range=${range}&interval=${interval}`, ttl), out = {};
  for (const r of j.spark?.result || []) {
    const R = r.response?.[0], m = R?.meta; if (!m || !(m.regularMarketPrice > 0)) continue;
    const c = R.indicators?.quote?.[0]?.close || [];
    out[r.symbol] = { last: m.regularMarketPrice, prev: m.chartPreviousClose ?? m.previousClose ?? null, at: m.regularMarketTime * 1000, hi: m.regularMarketDayHigh || null, lo: m.regularMarketDayLow || null, vol: m.regularMarketVolume ?? null,
      pts: (R.timestamp || []).map((t, i) => [t * 1000, c[i]]).filter(p => p[1] != null) };
  }
  return out;
}
const memo = new Map();
const cached = (key, ttl, fn) => { const h = memo.get(key); if (h && Date.now() - h.at < ttl) return h.p; const p = fn().catch(e => { memo.delete(key); throw e; }); memo.set(key, { at: Date.now(), p }); return p; };
const obj = rows => rows.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v }));
async function yb(sym, interval, range) { const d = await chartproxy.bars(sym, interval, range); if (d.error) throw new Error(`Yahoo ${sym} ${interval}: ${d.error}`); return d; }
// Completed daily sessions (a Yahoo daily bar is stamped with its New York date) for ten years.
const daily = sym => cached(`d|${sym}`, 36e5, async () => { const now = X.sessionKey(Date.now()); return obj((await yb(sym, "1d", "10y")).bars).filter(b => X.ny(b.t).date < now); });
// Intraday bars on a fixed grid: Yahoo stamps the forming bar with the time of its last price, so it is moved onto its slot.
function grid(rows, step) {
  const out = [];
  for (const b of obj(rows)) { const t = Math.floor(b.t / step) * step, p = out.at(-1); if (p && p.t === t) { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c; p.v += b.v; } else out.push({ ...b, t }); }
  if (out.length && out.at(-1).t + step > Date.now()) out.at(-1).open = true;
  return out;
}
const five = sym => cached(`5|${sym}`, 6e4, async () => grid((await yb(sym, "5m")).bars, 3e5));
const chg = q => (q?.prev ? (q.last / q.prev - 1) * 100 : null);

const V = {};
V.STATUS = async () => {
  const want = ["ES=F", "NQ=F", "GC=F", "CL=F", "6E=F", "ZN=F", "^VIX"], q = await C.soft(spark(want));
  return { prices: want.filter(s => q[s]).map(s => ({ sym: s, last: q[s].last, chg: chg(q[s]), at: q[s].at })), clock: X.globex(Date.now()),
    health: { ...Object.fromEntries(Object.entries(C.health).filter(([k]) => k.startsWith("futures:")).map(([k, v]) => [k.slice(9), v])),
      "lse stream": { ok: stream.health.connected, at: stream.health.since ? stream.health.since * 1000 : null, error: stream.health.error || undefined } } };
};

V.MKT = async () => {
  const q = await spark(SYMS), now = Date.now();
  const rows = SYMS.map(s => { const x = q[s]; return { sym: s, name: F[s][0], sector: F[s][1], ...(x ? { last: x.last, prev: x.prev, chg: chg(x), hi: x.hi, lo: x.lo, vol: x.vol, at: x.at, pts: x.pts, pos: x.hi > x.lo ? (x.last - x.lo) / (x.hi - x.lo) : null } : { missing: true }) }; });
  return { asOf: now, sources: ["London Strategic Edge live CME trades (front month) where streaming", "Yahoo Finance front-month futures (unofficial, can lag)"], rows, clock: X.globex(now),
    notes: ["Change is against Yahoo's prior session close. Volume is Yahoo's figure for the front contract only.", "Session state uses the regular CME Globex hours in New York time; exchange holidays and early closes are not known to the page."] };
};

const TF = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1d": "1d", "1w": "1wk", "1M": "1mo" }, STEP = { "1m": 6e4, "5m": 3e5, "15m": 9e5, "1h": 36e5, "4h": 144e5 };
async function chartBars(sym, tf) {
  const d = await yb(sym, TF[tf]);
  if (tf === "4h") { // 4-hour candles from 1-hour bars, aligned to the session open (18:00 New York), not to UTC
    const out = []; for (const b of grid(d.bars, 36e5)) { const k = `${X.sessionKey(b.t)}|${Math.floor(X.sessMin(b.t) / 240)}`, p = out.at(-1); if (p?.k === k) { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c; p.v += b.v; p.open = b.open; } else out.push({ ...b, k }); }
    return out.map(({ k, ...b }) => b);
  }
  return STEP[tf] ? grid(d.bars, STEP[tf]) : obj(d.bars);
}
// Prior session and today's levels for the chart (the old Chart Analysis lines), from 5-minute bars.
function levels(ss) {
  const cur = ss.at(-1), prev = ss.at(-2), L = [], add = (p, label, kind) => { if (Number.isFinite(p)) L.push({ p, label, kind }); };
  if (prev) { add(prev.h, "PDH", "prev"); add(prev.l, "PDL", "prev"); add(prev.last, "PD settle≈", "prev"); if (prev.va) { add(prev.va.poc, "pPOC", "va"); add(prev.va.vah, "pVAH", "va"); add(prev.va.val, "pVAL", "va"); } }
  if (cur) { add(cur.on?.h, "ONH", "on"); add(cur.on?.l, "ONL", "on"); if (cur.or30) { add(cur.or30.h, "OR30 H", "or"); add(cur.or30.l, "OR30 L", "or"); } if (cur.ib?.done) { add(cur.ib.h, "IB H", "ib"); add(cur.ib.l, "IB L", "ib"); } }
  return L;
}
V.CHART = async (sym, q) => {
  const tf = TF[q.tf] ? q.tf : "5m", base = { sym, market: "front", tf, tfs: Object.keys(TF), sources: ["Yahoo Finance (unofficial, can lag; front month, continuous)"] };
  if (q.end) return { ...base, asOf: Date.now(), bars: [] }; // Yahoo has no paging: everything comes in the first answer
  const cmpSym = /^([A-Z0-9]{1,4}=F|\^[A-Z0-9]{2,6})$/.test(q.cmp || "") ? q.cmp : null;
  const [all, cmp, ss] = await Promise.all([chartBars(sym, tf), cmpSym ? chartBars(cmpSym, tf).catch(() => null) : null, STEP[tf] && STEP[tf] <= 36e5 ? five(sym).then(X.sessions).catch(() => null) : null]);
  const bars = all.slice(-3000); // 1-minute history is 5 days of bars: the newest 3000 keep each refresh light
  if (STEP[tf]) for (const b of bars) b.s = X.sessionKey(b.t); // the VWAP resets at each 18:00 New York session open
  return { ...base, asOf: Date.now(), bars, cmp: cmp ? { sym: cmpSym, bars: cmp.map(b => [b.t, b.c]) } : null, levels: ss ? levels(ss) : [],
    note: "Yahoo's continuous front-month series: it jumps at each roll. Volume is the front contract's only. Dashed lines: the prior session (PDH, PDL, settle≈, value area), tonight's overnight range (ONH/ONL), the 09:30-10:00 New York opening range and the 09:30-10:30 initial balance." };
};

V.SESS = async sym => {
  const now = Date.now(), all = await five(sym), ss = X.sessions(all), cur = ss.at(-1), prev = ss.at(-2);
  if (!cur || !prev) return { asOf: now, note: "Not enough intraday bars from Yahoo yet." };
  const done = ss.slice(0, -1).filter(s => s.fromStart), bars = all.filter(b => b.t >= cur.start);
  return { asOf: all.at(-1).t, sources: ["Yahoo Finance 5-minute bars (unofficial, can lag)"], clock: X.globex(now), cur, prev, levels: levels(ss), bars: bars.map(b => [b.t, b.c]),
    gap: cur.rth && prev.rth ? { pts: cur.rth.open - prev.rth.close, pct: (cur.rth.open / prev.rth.close - 1) * 100, filled: cur.rth.l <= prev.rth.close && cur.rth.h >= prev.rth.close } : null,
    stats: X.ibStats(done), history: done.slice(-15).reverse(),
    notes: ["Sessions run 18:00 to 17:00 New York (CME Globex). Asia 18:00-03:00, London 03:00-09:30, New York 09:30-16:00 (the cash stock market's hours, used for every market here).", "Settle≈ is the last 5-minute close before the halt, not CME's official settlement. The value area is built from 5-minute bars, each bar's volume spread evenly over its range: an approximation."] };
};

const cotGood = new Map(); // url -> last good COT answer, kept while the desk runs
V.POS = async sym => {
  const [kind, code] = F[sym][5], ds = kind === "tff" ? TFF : DIS;
  const url = `${CFTC}/${ds}.json?$where=${encodeURIComponent(`cftc_contract_market_code='${code}'`)}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=160`;
  // A dropped connection is retried once; if the CFTC is still down, the last good answer is served (the report is weekly anyway).
  let recs; try { recs = await C.get("futures: cftc", url, 6 * 36e5).catch(() => C.get("futures: cftc", url, 6 * 36e5)); cotGood.set(url, recs); } catch (e) { recs = cotGood.get(url); if (!recs) throw new Error(`the CFTC did not answer (${e.message}); it will retry`); }
  const rows = X.cotRows(recs, kind); if (!rows.length) return na("The CFTC returned no rows for this contract.", "a working CFTC public reporting API");
  const spec = X.SPEC[kind], net = r => { const [l, s] = r.g[spec]; return l - s; }, last = rows.at(-1), prev = rows.at(-2);
  const groups = X.COT_GROUPS[kind].map(([name, b]) => { const [l, s] = last.g[b], [pl, ps] = prev?.g[b] || [null, null]; return { name, long: l, short: s, net: l - s, chg: pl == null ? null : l - s - (pl - ps), share: last.oi ? (l + s) / 2 / last.oi * 100 : null, spec: b === spec }; });
  const stale = Date.now() - Date.parse(last.date) > 21 * 864e5;
  return { asOf: Date.parse(last.date), sources: [`CFTC Commitments of Traders, ${kind === "tff" ? "Traders in Financial Futures" : "disaggregated"} report (futures only), contract ${code}`], date: last.date, oi: last.oi, groups, specName: X.COT_GROUPS[kind].find(g => g[1] === spec)[0],
    index: X.cotIndex(rows.map(net)), history: rows.map(r => ({ t: Date.parse(r.date), net: net(r), oi: r.oi })), stale,
    notes: [`Positions as of Tuesday ${last.date}, published the following Friday at 15:30 New York: about three days old when you see them.`, "The COT index puts the speculators' latest net position between its 3-year low (0) and high (100). Extremes have been called contrarian, but the desk has not tested that on these markets.", ...(stale ? ["This contract's report has stopped updating (the CFTC drops small markets): the numbers are old."] : [])] };
};

// Approximate expiry for the curve's time axis: the third Friday of the contract month (CL and most monthlies expire earlier).
V.TERM = async sym => {
  const [, , root, ex, months] = F[sym], now = Date.now(), list = X.contracts(root, months, ex, now, 8), q = await spark(list.map(c => c.sym), "1d", "1d", 6e4);
  const live = list.map(c => ({ ...c, ...q[c.sym], t: X.thirdFriday(c.year, c.month) })).filter(c => c.last > 0), newest = Math.max(...live.map(c => c.at));
  const fresh = live.filter(c => newest - c.at < 4 * 864e5), front = fresh[0]; // an expired or untraded month (no trade for 4 days) is dropped, not shown as a price
  if (!front) return na("Yahoo has no prices for this market's contract months.", "a futures data feed");
  const rows = fresh.map(c => ({ sym: c.sym, code: c.code, last: c.last, at: c.at, chg: chg(c), spread: c.last - front.last, annual: c.t > front.t ? ((c.last / front.last) - 1) / ((c.t - front.t) / 365.25 / 864e5) * 100 : null }));
  const far = rows.at(-1);
  return { asOf: now, sources: ["Yahoo Finance contract months (unofficial, can lag)"], rows, shape: rows.length < 2 ? null : far.last > front.last ? "contango (later months higher)" : far.last < front.last ? "backwardation (later months lower)" : "flat",
    rolls: INDEX.includes(sym) ? X.indexExpiries(now, 4) : null,
    notes: ["Annualised = the gap to the first month, per year between their expiries (third Friday of each month, approximate). For indices and currencies it is mostly interest rates and dividends; for oil, gas and metals it is storage, supply and demand.", "Months without a trade in the last four days are left out. Yahoo's front month may differ from the most traded one near a roll."] };
};

V.VOL = async sym => {
  const now = Date.now(), iv = F[sym][6], [q, vix, v3, d] = await Promise.all([spark(VOLS.map(v => v[0]), "1d", "5m", 6e4), cached("vix", 36e5, () => yb("^VIX", "1d", "1y")), cached("vix3m", 36e5, () => yb("^VIX3M", "1d", "1y")), daily(sym)]);
  const rows = VOLS.map(([s, what]) => ({ sym: s, what, ...(q[s] ? { last: q[s].last, chg: chg(q[s]), at: q[s].at } : { missing: true }) }));
  const day = b => X.ny(b[0] * 1000).date, t3 = new Map(v3.bars.map(b => [day(b), b[4]])), ratio = vix.bars.filter(b => t3.get(day(b)) > 0).map(b => [b[0] * 1000, b[4] / t3.get(day(b))]); // the two indices' daily bars carry different times: match by New York date
  const c = d.map(x => x.c), rv20 = M.realizedVol(c.slice(-21), 252), ivNow = iv ? q[iv]?.last ?? null : null, last = c.at(-1);
  const r = q["^VIX"] && q["^VIX3M"] ? q["^VIX"].last / q["^VIX3M"].last : null;
  return { asOf: now, sources: ["Cboe volatility indices via Yahoo Finance (unofficial, can lag)", "Yahoo daily closes"], rows, ratio, ratioNow: r,
    term: r == null ? null : r > 1 ? "inverted: 30-day implied above 3-month (stress)" : r > 0.95 ? "flat" : "normal: 30-day below 3-month (calm)",
    mine: { sym, iv: iv || null, ivNow, rv20, rvSeries: d.slice(-260).map((x, i, a) => [x.t, i >= 20 ? M.realizedVol(a.slice(i - 20, i + 1).map(y => y.c), 252) : null]).slice(20), close: last,
      move: ivNow ? last * ivNow / 100 / Math.sqrt(252) : null, moveRv: rv20 ? last * rv20 / 100 / Math.sqrt(252) : null },
    notes: ["Expected one-day move = price × implied vol / √252: about two days in three stay inside it if the implied vol is right. It is a size, not a direction.", "Implied above realised is normal (option sellers are paid for risk); realised above implied often comes with sell-offs.", "Paid data needed for the rest: full option chains, skew by strike and dealer gamma for CME options."] };
};

// New York time `min` (minutes after midnight) on a date, in UTC ms (works across daylight-saving changes).
const etAt = (date, min) => { for (const off of [4, 5]) { const t = Date.parse(`${date}T00:00:00Z`) + (min + off * 60) * 6e4, n = X.ny(t); if (n.date === date && n.min === min) return t; } return null; };
V.CAL = async () => {
  const now = Date.now(), ev = [];
  for (const e of X.indexExpiries(now, 2)) { ev.push({ at: e.roll + 13.5 * 36e5, what: `Equity-index roll (${e.code})`, detail: "ES, NQ, YM, RTY: volume moves to the next quarter about now", status: "estimated", source: "CME rule of thumb" }); ev.push({ at: e.expiry + 13.5 * 36e5, what: `Equity-index expiry (${e.code})`, detail: "quarterly futures and options settle at the open (third Friday)", status: "scheduled", source: "CME rule" }); }
  for (let i = 0; i < 3; i++) { const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1 + i, t = X.clLastTrade(y + Math.floor(m / 12), m % 12); if (t > now - 864e5) ev.push({ at: t + 18.5 * 36e5, what: `WTI crude last trading day (${X.MCODE[m % 12]}${y + Math.floor(m / 12)})`, detail: "the front CL contract stops trading; Yahoo's CL=F rolls", status: "estimated", source: "CME rule, holidays ignored" }); }
  for (let i = 0; i < 35; i++) { const t = now + i * 864e5, day = new Date(t).toISOString().slice(0, 10); if (new Date(t).getUTCDay() === 5) { const at = etAt(day, 930); if (at > now) ev.push({ at, what: "CFTC Commitments of Traders", detail: "positions as of Tuesday (see POS)", status: "scheduled", source: "CFTC (holiday weeks move)" }); } }
  for (let i = 0; i < 8; i++) { const day = new Date(now + i * 864e5).toISOString().slice(0, 10), c = J("catalysts", `${day}.json`); for (const e of c?.events || []) if (e.ts && (e.region === "us" || /^USD/.test(e.name || ""))) ev.push({ at: e.ts * 1000, what: e.name, detail: "US macro", status: e.status || "scheduled", source: `desk calendar (${e.source})` }); }
  return { asOf: now, sources: ["CME contract rules (computed)", "CFTC release schedule", "the desk's calendar (data/catalysts)"], events: ev.filter(e => e.at >= now - 36e5 && e.at <= now + 35 * 864e5).sort((a, b) => a.at - b.at) };
};

// MEM, REGIME, ORACLE: the crypto page's math on ten years of daily futures sessions (252 a year, not 365).
const K = Math.sqrt(252 / 365); // cryptomath annualises vol with 365; futures trade about 252 sessions a year
V.MEM = async sym => {
  const days = await daily(sym), s = M.similar(days), at = new Map(days.map((d, i) => [d.t, i]));
  if (!s?.neighbours?.length) return { asOf: Date.now(), neighbours: [], note: "Not enough history." };
  s.features[2] *= K; for (const n of s.neighbours) { n.f = [...n.f]; n.f[2] *= K; const i = at.get(n.t); n.l1 = days[i + 1] ? (days[i + 1].l / days[i].c - 1) * 100 : null; }
  return { asOf: days.at(-1).t, sources: ["Yahoo daily closes, front month continuous (10 years)"], day: days.at(-1), ...s, names: ["1-session %", "7-session %", "30-session vol %", "vs 50-session avg %"],
    notes: ["A 'day' here is one trading session; '7 days' means 7 sessions. Neighbours use only sessions whose outcome was known before the last one.", "The continuous series jumps at contract rolls, which adds noise to these numbers."] };
};
function verdicts() { // futures experiments in the trial registry (same filter as the desk's research notes)
  const re = /(ES|NQ|YM|RTY|GC|SI|CL|NG|BZ|HG|ZN|6E|6J|6B|NKD)(=F|_F|_1m)|futures|US500\.c|USTEC\.c|DJ30\.c|XAUUSD/i, fam = new Map();
  for (const [id, r] of require("../registry").read()) {
    const f = id.split("|")[0]; if (f === "markets" || f === "exp-of" || !re.test(`${id} ${r.rule || ""} ${r.hypothesis || ""}`)) continue;
    const x = fam.get(f) || { id: f, name: String(r.hypothesis || r.rule || "").slice(0, 170), n: 0, done: 0, passed: [] }; fam.set(f, x); x.n++;
    const res = r.result; if (!res) continue; x.done++;
    if (res.status === "PASS" || res.promising === true || res.pass === true) x.passed.push({ id, n: res.n ?? res.trades ?? null, avg: res.avg ?? res.mean ?? null, t: res.t ?? null });
  }
  return [...fam.values()];
}
V.REGIME = async sym => {
  const r = M.regimes(await daily(sym)).map(x => ({ ...x, vol30: x.vol30 == null ? null : x.vol30 * K })), fam = verdicts(), pass = fam.reduce((s, f) => s + f.passed.length, 0);
  return { asOf: r.at(-1).t, sources: ["Yahoo daily closes, front month continuous"], days: r.slice(-400), now: r.at(-1), live: null,
    rules: "Trend: close vs a rising/falling 50-session average. Volatility: 30-session realised vol's percentile in the past 365 sessions (top fifth high, bottom fifth low). A label must hold 3 sessions to switch.",
    compatible: `${pass} of the desk's futures and index trials looked promising in their backtests (see LAB); none has been approved for real money, and none was tested by regime.` };
};
V.ORACLE = async sym => {
  const days = await daily(sym), c = days.map(d => d.c), last = c.at(-1), s = M.realizedVol(c.slice(-31), 252) / 100 / Math.sqrt(252);
  const bands = [1, 7].flatMap(h => [1, 1.645].map(z => ({ h, z, lo: last * Math.exp(-z * s * Math.sqrt(h)), hi: last * Math.exp(z * s * Math.sqrt(h)), ...M.rangeCoverage(c.slice(-536), h, z) })));
  return { asOf: days.at(-1).t, sources: ["Yahoo daily closes, front month continuous"], close: last, vol30: s * Math.sqrt(252) * 100, bands, closes: days.slice(-90).map(d => [d.t, d.c]),
    base: { d1: M.baseRates(c, 1, 0.01, c.length - 505), d7: M.baseRates(c, 7, 0.03, c.length - 511) }, direction: na("No directional model has passed the desk's tests on these markets.", "a model that beats the coin-flip baseline out of sample") };
};

V.LAB = async () => {
  const rows = verdicts().sort((a, b) => b.passed.length - a.passed.length || b.n - a.n), fams = new Set(rows.map(r => r.id));
  const bots = (() => { try { return require("./bots").BOTS.filter(b => fams.has(String(b.trial || "").split("|")[0])).length; } catch { return null; } })(); // paper or demo bots running one of these trials
  return { asOf: Date.now(), sources: ["data/registry/trials.jsonl (every test the desk registered)", "the bot registry"], rows,
    stages: { registered: rows.reduce((s, r) => s + r.n, 0), tested: rows.reduce((s, r) => s + r.done, 0), passed: rows.reduce((s, r) => s + r.passed.length, 0), demo: bots, approved: 0 },
    bar: "Promising needs both halves above zero with 100+ trades each and t ≥ 2 in the newer half; a pass needs more. A backtest pass earns a paper or demo test, never real money without your yes.",
    notes: ["The desk tested most index and gold ideas on the TenTrade CFDs (US500.c, USTEC.c, DJ30.c, XAUUSD) and Yahoo's index and futures history: the same underlying markets as ES, NQ, YM and GC."] };
};

const MODS = Object.keys(V);
async function view(m, q = {}) {
  const sym = SYMS.includes(q.sym) ? q.sym : "ES=F";
  if (!MODS.includes(m)) return { error: `unknown module ${m}` };
  try { return await V[m](sym, q); } catch (e) { return { error: String(e.message).slice(0, 200), asOf: Date.now() }; }
}
module.exports = { view, MODS, SYMS, F, levels, etAt };
