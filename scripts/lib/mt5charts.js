// The desk's chart analysis for MetaTrader 5: one CSV per market in MetaTrader's common Files folder
// (Common\Files\TradingDesk\<symbol>.csv), drawn by mt5/TradingDesk.mq5. Times are the broker server's
// clock (UTC + offset), which MetaTrader's charts use. ASCII only: the indicator reads the file as ANSI.
const fs = require("node:fs");
const path = require("node:path");

const clean = s => String(s).replace(/[^\x20-\x7e]/g, "-").replace(/[,"]/g, ";");
// raw: [UTC sec, o, h, l, c, v]. S: TD.structure on those bars. setups: the alert job's current setups.
// rules: learned skip rules. Rows: Z zone or gap, B break, S swing, W sweep, T setup, I a line of the summary.
function chartRows({ sym, raw, S, offset = 0, setups = [], rules = [], now = Date.now() }) {
  const end = raw.length - 1, T = i => raw[Math.min(i, end)][0] + offset, rows = [];
  for (const z of S.zones) rows.push(["Z", T(z.from), T(z.end ?? end), z.lo, z.hi, z.kind, z.kind === "demand" ? "Demand" : "Supply"]);
  for (const g of S.gaps) rows.push(["Z", T(g.from), T(end), g.lo, g.hi, "fvg", g.dir > 0 ? "FVG up" : "FVG down"]);
  for (const b of S.breaks.slice(-12)) rows.push(["B", T(b.from), T(b.i), b.price, b.dir, b.kind]);
  for (const w of S.swings.slice(-40)) rows.push(["S", T(w.i), w.price, w.type, w.label]);
  for (const w of S.sweeps) rows.push(["W", T(w.from), T(w.i), w.price, w.dir]);
  for (const a of setups) rows.push(["T", T(a.x.now.i), a.x.now.side, a.x.now.ref, a.x.now.stop, a.x.now.target, `${a.x.s.name} ${a.x.now.side}`]);
  const last = S.breaks.at(-1), skip = rules.filter(r => r.key.endsWith(`@${sym}`)).map(r => r.key.slice(7, r.key.indexOf("@")));
  rows.push(["I", `Trading Desk - ${sym} 5m - updated ${new Date(now).toISOString().slice(11, 16)} UTC`],
    ["I", `Structure ${S.trend > 0 ? "up" : S.trend < 0 ? "down" : "unclear"}${last ? ` - last ${last.kind} ${last.dir > 0 ? "up" : "down"} at ${last.price}` : ""}`],
    ...setups.map(a => ["I", `Setup now: ${a.x.s.name} ${a.x.now.side} - checklist: ${a.flags.length ? `missing ${a.flags.join(" ")}` : "all confirmations present"}`]),
    ["I", skip.length ? `The desk skips here: ${skip.join(" ")}` : "No skip rule on this market"]);
  return rows.map(r => r.map(clean).join(",")).join("\r\n") + "\r\n";
}

// Writes every market's file and watch.txt (the list the chart opener can open). dir: MetaTrader's Common folder.
function writeCharts(common, files, watch) {
  const dir = path.join(common, "Files", "TradingDesk");
  fs.mkdirSync(dir, { recursive: true });
  for (const [sym, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${sym}.csv`), text);
  fs.writeFileSync(path.join(dir, "watch.txt"), watch.join("\r\n") + "\r\n");
}

module.exports = { chartRows, writeCharts };
