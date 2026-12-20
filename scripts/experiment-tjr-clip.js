// Experiment an: TJR's model as the WhatsApp clip "trading explained in 40 seconds" (Dec 3, 2026) says it, on the
// S&P 500 and Nasdaq (the user: "yes test it"). New in src/tjr.js (opts.clip): 4-hour swings as key levels, the
// turn may be a break of structure, an inverse fair value gap or a close past 79% of the leg (Fibonacci), and the
// entry zone may be the gap, the 50% (equilibrium), the order block or the breaker; a candle must trade into it and
// close back out. 8 versions, registered before anything runs: turn (BOS only / any of the three) x zone (gap only /
// any of the four) x sweep window (03:00-11:00 New York / the cash open 09:30-12:00, "wait for market to open").
// 5-minute entries, hourly + 4-hour levels, entries from 2020-07-01 like experiment ac. Bars come from the cache the
// earlier TJR tests filled from the demo broker (read-only); nothing here trades.
//   node scripts/experiment-tjr-clip.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const Y = require("./experiment-2y");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const ROOT = path.join(__dirname, ".."), CACHE = path.join(process.env.LOCALAPPDATA || ROOT, "trading-desk-bars");
const US = ["US500.c", "USTEC.c"], FROM = Date.UTC(2020, 6, 1) / 1000, EXP = "exp-an";
const WINDOWS = { "03-11 NY": [180, 660], "cash open 09:30-12 NY": [570, 720] };
const VARIANTS = ["bos", "any"].flatMap(shift => ["fvg", "all"].flatMap(zones => Object.keys(WINDOWS).map(w => ({ id: `turn ${shift === "any" ? "BOS/IFVG/79%" : "BOS"}|zone ${zones === "all" ? "FVG/EQ/OB/breaker" : "FVG"}|${w}`, shift, zones, window: WINDOWS[w] }))));
const TRIAL = {
  family: "experiment",
  hypothesis: "The clip's fuller version of TJR's model (more ways to see the turn, more entry zones, 4-hour levels) earns more than its spread on the S&P 500 and Nasdaq, unlike the BOS + gap version experiments aa-ac tested.",
  rule: "src/tjr.js on US500.c and USTEC.c 5-minute bars, hourly bars for levels (previous NY day, Asia and London highs/lows, 1H swings and 4H swings built from them), entry 'confirm' (a candle into the zone closing back out the trade's way, next open), stop at the sweep wick, target the nearest untouched level at least 1R away else 2R, flat at 16:00 NY or after 96 candles, the entry candle's spread paid once. Turn: BOS = strong close past the leg's extreme within 12 candles; any = BOS, or a close through the leg's last gap (IFVG), or past 79% of the leg. Zone: FVG, or also equilibrium (50% of the new leg), order block (last opposite candle before the turn) and breaker (last same-way candle before the leg). Entries from 2020-07-01.",
  metric: "Mean R a trade after spread, pooled over the two markets, older and newer half by entry time, with t; each market, year, turn and zone shown too.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Eight versions: promising earns a forward demo test only.",
};

// The cached broker bars (written by experiment-tjr.js's bars()); a missing file stops the run rather than calling the broker.
function cached(sym, tf) {
  const file = path.join(CACHE, `${sym}_${tf}.json`);
  if (!fs.existsSync(file)) throw new Error(`no cached ${sym} ${tf}: run node scripts/experiment-tjr-us.js --all first`);
  return JSON.parse(fs.readFileSync(file, "utf8")).bars;
}
const group = (trades, key) => { const g = {}; for (const x of trades) (g[key(x)] ||= []).push(x); return Object.fromEntries(Object.entries(g).map(([k, a]) => [k, Y.stats(a)])); };

function main() {
  for (const v of VARIANTS) registry.register({ id: `${EXP}|${v.id}`, ...TRIAL });
  const data = Object.fromEntries(US.map(s => [s, { m5: cached(s, "M5"), h1: cached(s, "H1") }])), out = { ran: new Date().toISOString(), markets: US, from: "2020-07-01", data: Object.fromEntries(US.map(s => [s, `M5 to ${new Date(data[s].m5.at(-1)[0] * 1000).toISOString().slice(0, 10)}`])), cells: {} };
  for (const v of VARIANTS) {
    const all = [];
    for (const sym of US) all.push(...TD.tjr(data[sym].m5, data[sym].h1, 3600, { h4: true, shift: v.shift, zones: v.zones, window: v.window }).trades
      .filter(t => t.t >= FROM).map(t => ({ t: t.t, r: t.r, cost: t.cost, sym, shift: t.shift, zone: t.zone })));
    const vd = Y.verdict(all), id = `${EXP}|${v.id}`;
    out.cells[id] = { ...vd, gross: Y.stats(all.map(x => ({ r: x.r + x.cost }))).avg, each: group(all, x => x.sym), years: group(all, x => new Date(x.t * 1000).getUTCFullYear()), byTurn: group(all, x => x.shift), byZone: group(all, x => x.zone) };
    registry.record(id, { trades: vd.all.n, avg: vd.all.avg, unit: "R", from: "2020-07-01", older: vd.older, newer: vd.newer, promising: vd.promising });
    console.log(`${v.id.padEnd(62)} ${String(vd.all.n).padStart(5)} trades win ${vd.all.win}%  after spread ${vd.all.avg}R  older ${vd.older.avg} newer ${vd.newer.avg} t ${vd.newer.t} ${vd.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", `${EXP}.json`), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { VARIANTS };
