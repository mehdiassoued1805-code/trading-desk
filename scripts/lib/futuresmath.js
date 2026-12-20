// Pure helpers for the Futures page (scripts/lib/futuresviews.js): the CME Globex clock in New York time, each session's
// key levels (the old Chart Analysis details: prior day, overnight, opening range, initial balance, VWAP, value area),
// CFTC Commitments of Traders rows, contract months and expiry calendars. Times in ms. Tested in tests/futures.test.js.
const M = require("./cryptomath");

const NYF = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function ny(ms) { const p = Object.fromEntries(NYF.formatToParts(ms).map(x => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, dow: DOW.indexOf(p.weekday) }; }
// A Globex session opens 18:00 New York the evening before; its key is the New York date six hours later.
const sessionKey = ms => ny(ms + 6 * 36e5).date;
// Minutes since the session opened (0 = 18:00 New York). Asia 0-540 (to 03:00), London 540-930 (to 09:30),
// New York cash hours 930-1320 (09:30-16:00), then the close to 17:00 and the daily halt.
const sessMin = ms => (ny(ms).min - 1080 + 1440) % 1440;
const PART = [["Asia", 0, 540], ["London", 540, 930], ["New York", 930, 1320], ["Close", 1320, 1380]];
// shortcut: exchange holidays and early closes are ignored (the page says so); a holiday shows as "open" with no new prices.
function globex(ms) {
  const n = ny(ms), m = n.min, shut = n.dow === 6 || (n.dow === 5 && m >= 1020) || (n.dow === 0 && m < 1080) || (m >= 1020 && m < 1080);
  const s = sessMin(ms), part = PART.find(p => s >= p[1] && s < p[2]);
  return { open: !shut, part: shut ? (m >= 1020 && m < 1080 && n.dow < 5 ? "daily halt" : "weekend") : part?.[0] ?? "Close", nyTime: `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}` };
}

const hl = bs => (bs.length ? { h: Math.max(...bs.map(b => b.h)), l: Math.min(...bs.map(b => b.l)) } : null);
// Each session's levels from intraday bars [{ t, o, h, l, c, v }] (5-minute or finer, time order). `done` = that window has ended.
function sessions(bars) {
  const by = new Map();
  for (const b of bars) { const k = sessionKey(b.t); if (!by.has(k)) by.set(k, []); by.get(k).push({ ...b, s: sessMin(b.t) }); }
  return [...by].map(([key, bs]) => {
    const last = bs.at(-1), lastS = last.s, win = (a, z) => ({ ...hl(bs.filter(b => b.s >= a && b.s < z)), done: lastS >= z });
    const rth = bs.filter(b => b.s >= 930 && b.s < 1320), on = bs.filter(b => b.s < 930);
    let pv = 0, vv = 0; for (const b of bs) { pv += (b.h + b.l + b.c) / 3 * b.v; vv += b.v; }
    const pr = M.candleProfile(bs, 40), va = pr ? M.valueArea(pr.v.map((v, j) => ({ p: pr.lo + (j + 0.5) * pr.step, v }))) : {};
    return { key, start: bs[0].t, end: last.t, open: bs[0].o, ...hl(bs), last: last.c, vwap: vv ? pv / vv : null, bars: bs.length,
      asia: hl(bs.filter(b => b.s < 540)), london: hl(bs.filter(b => b.s >= 540 && b.s < 930)), on: hl(on), onDone: lastS >= 930,
      rth: rth.length ? { open: rth[0].o, close: rth.at(-1).c, ...hl(rth), done: lastS >= 1315 } : null,
      or15: rth.length ? win(930, 945) : null, or30: rth.length ? win(930, 960) : null, ib: rth.length ? win(930, 990) : null,
      va: pr && Number.isFinite(va.poc) ? va : null, fromStart: bs[0].s < 15 }; // fromStart: the first loaded session may begin part-way through
  });
}
// How finished sessions traded after their initial balance (09:30-10:30): broke above only, below only, both or neither.
function ibStats(ss) {
  const out = { up: 0, down: 0, both: 0, none: 0, n: 0, ibRange: [], rthRange: [] };
  for (const s of ss) {
    if (!s.rth?.done || !s.ib?.done) continue;
    const u = s.rth.h > s.ib.h, d = s.rth.l < s.ib.l; out.n++; out[u && d ? "both" : u ? "up" : d ? "down" : "none"]++;
    out.ibRange.push(s.ib.h - s.ib.l); out.rthRange.push(s.rth.h - s.rth.l);
  }
  return { ...out, ibMedian: M.median(out.ibRange), rthMedian: M.median(out.rthRange) };
}

// ---- CFTC Commitments of Traders (public reporting API) ---------------------------------------------------
// Financial futures use the Traders in Financial Futures report, commodities the disaggregated report.
const COT_GROUPS = {
  tff: [["Dealers", "dealer"], ["Asset managers", "asset_mgr"], ["Leveraged funds", "lev_money"], ["Other reportables", "other_rept"], ["Small traders", "nonrept"]],
  dis: [["Producers and merchants", "prod_merc"], ["Swap dealers", "swap"], ["Managed money", "m_money"], ["Other reportables", "other_rept"], ["Small traders", "nonrept"]],
};
const SPEC = { tff: "lev_money", dis: "m_money" }; // the speculators the page tracks
// The API spells a few fields without "_all" (and one with a double underscore): match them all.
const field = (rec, base, side) => { const k = Object.keys(rec).find(x => new RegExp(`^${base}_+positions_${side}(_all)?$`).test(x)); return k == null ? null : +rec[k]; };
function cotRows(recs, kind) {
  return recs.map(r => ({ date: String(r.report_date_as_yyyy_mm_dd).slice(0, 10), oi: +r.open_interest_all, g: Object.fromEntries(COT_GROUPS[kind].map(([, b]) => [b, [field(r, b, "long"), field(r, b, "short")]])) }))
    .filter(r => r.date && Number.isFinite(r.oi)).sort((a, b) => (a.date < b.date ? -1 : 1));
}
// Where the latest value sits in the past `window` values, 0 (lowest) to 1 (highest): the "COT index".
function cotIndex(xs, window = 156) { const w = xs.slice(-window).filter(Number.isFinite); if (w.length < 10) return null; const lo = Math.min(...w), hi = Math.max(...w); return hi > lo ? (w.at(-1) - lo) / (hi - lo) : null; }

// ---- contract months and calendars ------------------------------------------------------------------------
const MCODE = "FGHJKMNQUVXZ";
// The next `n` listed months of a root from the current month on, as Yahoo spells them (ESH27.CME).
function contracts(root, months, ex, now, n = 8) {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth(), out = [];
  for (let i = 0; out.length < n && i < 48; i++) { const mm = (m + i) % 12, yy = y + Math.floor((m + i) / 12); if (months.includes(MCODE[mm])) out.push({ sym: `${root}${MCODE[mm]}${String(yy % 100).padStart(2, "0")}.${ex}`, month: mm, year: yy, code: `${MCODE[mm]}${yy}` }); }
  return out;
}
const thirdFriday = (y, m) => { const first = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + ((5 - first + 7) % 7) + 14); };
// Equity-index futures (ES, NQ, YM, RTY): expire the third Friday of Mar/Jun/Sep/Dec; the volume rolls about 8 days before.
function indexExpiries(now, n = 4) {
  const out = []; const d = new Date(now);
  for (let i = 0, y = d.getUTCFullYear(), m = d.getUTCMonth(); out.length < n && i < 24; i++) { const mm = (m + i) % 12, yy = y + Math.floor((m + i) / 12); if (mm % 3 !== 2) continue; const e = thirdFriday(yy, mm); if (e + 864e5 > now) out.push({ expiry: e, roll: e - 8 * 864e5, code: `${MCODE[mm]}${yy}` }); }
  return out;
}
// shortcut: weekends only, no exchange holidays: WTI crude's last trade is 3 business days before the 25th of the month
// before delivery (the 25th moves back if it is not a business day). Good to a day; check CME's calendar before acting.
function clLastTrade(y, m) {
  const biz = t => { const w = new Date(t).getUTCDay(); return w !== 0 && w !== 6; };
  let t = Date.UTC(y, m - 1, 25); while (!biz(t)) t -= 864e5;
  for (let k = 0; k < 3;) { t -= 864e5; if (biz(t)) k++; }
  return t;
}

module.exports = { ny, sessionKey, sessMin, globex, sessions, ibStats, COT_GROUPS, SPEC, cotRows, cotIndex, contracts, thirdFriday, indexExpiries, clLastTrade, MCODE };
