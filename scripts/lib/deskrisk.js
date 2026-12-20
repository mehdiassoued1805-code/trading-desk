// The Risk Manager's desk-wide view: every open position of every bot on both demo accounts at once,
// not each bot alone. Pure: it reads the ledgers (scripts/mt5_ledger.py) and the bot list that
// bots.status() already has, and returns checks with a level. Read-only towards the bots.
//   ok < watch < alert < halt
// Only "halt" has teeth: live.js writes data/risk/halt.json, and the order bridge (scripts/mt5_bridge.py
// order) refuses every new desk order while it is in force (until the end of the UTC day). It never
// closes a position, never touches a robot the user attaches (GoldGrid, GoldButtons,
// HourlyBreakout) and never lifts itself early. Paper and demo only.
const LEVELS = ["ok", "watch", "alert", "halt"];
// Limits, as shares of the account. Conservative on purpose: they only stop new entries.
// openHalt 25% (was 8%, raised Dec 1 at the user's request): room for the trend test's 9 markets at 2% each plus
// the RSI(2) test's 1% trades; bucketAlert 5% (was 3%) so two 2% trades in one bet do not alarm every time.
const LIMIT = { dayWatch: -0.03, dayHalt: -0.05, openAlert: 0.15, openHalt: 0.25, marginAlert: 300, marginHalt: 150, staleMin: 15, bucketAlert: 0.05 };
// The robots the user attaches by hand, by expert name, and the bots they belong to.
// The only account the desk itself places orders on (mt5_bridge.py attaches to the main terminal only).
// A halt elsewhere is an alert: the robots there are the user's to stop.
const DESK_ACCOUNT = "main";
const EA = { GoldGrid: "goldgrid", GoldButtons: "goldbuttons", HourlyBreakout: "breakout" };

// A symbol's risk bucket: positions in one bucket on the same side are one bet. Currency pairs split into legs.
const base = s => String(s).replace(/\.(c|cnt|ecn|pro|m)$/i, "").toUpperCase();
function legs(sym) {
  const s = base(sym);
  if (/^(US500|USTEC|DJ30|US30|NAS100|SPX500|US2000|JP225|DE40|GER40|HK50|UK100|FRA40|EU50|EUSTX50|AUS200|CHINA50|CN50|ES35|IT40)$/.test(s)) return [["equity indices", 1]];
  if (/^(XAU|GOLD)/.test(s)) return [["gold", 1]];
  if (/^(XAG|SILVER)/.test(s)) return [["silver", 1]];
  if (/^(BTC|ETH|ETHEREUM|CHAINLINK|LTC|SOL|XRP|BNB|DOGE|ADA|LINK)/.test(s)) return [["crypto", 1]];
  if (/^(WTI|BRENT|USOIL|UKOIL|XTI|XBR|OIL)/.test(s)) return [["oil", 1]];
  if (/^[A-Z]{6}$/.test(s)) return [[s.slice(0, 3), 1], [s.slice(3), -1]]; // long EURUSD = long EUR, short USD
  return [[s, 1]];
}
const pct = v => `${(v * 100).toFixed(1)}%`;

// ledgers: { main, gold } as mt5_ledger.py prints them (with ok:false when unread). bots: bots.status().bots.
// now: ms. Returns { level, checks, buckets, accounts, halt }.
function assess({ ledgers, bots = [], now = Date.now() }) {
  const checks = [], add = (level, who, text, id) => checks.push({ level, who, text, id });
  const stop = (name, text, id) => (name === DESK_ACCOUNT ? add("halt", "Risk Manager", `${text} No new desk orders until tomorrow.`, id)
    : add("alert", "Risk Manager", `${text} The desk places no orders there: stopping the robots on it is your call.`, id));
  const today = new Date(now).toISOString().slice(0, 10), accounts = {}, buckets = {};
  for (const [name, L] of Object.entries(ledgers || {})) {
    if (!L?.ok) { add("watch", "Risk Manager", `${name} demo not read: ${L?.reason || "no answer"}. Its open risk is unknown.`, `unread:${name}`); continue; }
    if (L.stale) add("watch", "Risk Manager", `${name} demo reading is old (${L.stale}).`, `stale:${name}`);
    if (L.readAt && (now - L.readAt) / 60000 > LIMIT.staleMin) add("watch", "Risk Manager", `${name} demo last read ${Math.round((now - L.readAt) / 60000)} min ago.`, `age:${name}`);
    const closedToday = (L.closed || []).filter(t => new Date(t.close * 1000).toISOString().slice(0, 10) === today).reduce((s, t) => s + t.profit, 0);
    const dayStart = L.balance - closedToday, day = dayStart ? (L.equity - dayStart) / dayStart : 0;
    const atStop = (L.open || []).reduce((s, p) => s + Math.min(0, p.atStop ?? 0), 0), open = L.balance ? -atStop / L.balance : 0;
    accounts[name] = { balance: L.balance, equity: L.equity, dayStart: +dayStart.toFixed(2), day: +day.toFixed(4), openAtStops: +atStop.toFixed(2), open: +open.toFixed(4), positions: (L.open || []).length, marginLevel: L.marginLevel ?? null, algo: L.algo ?? null };
    if (day <= LIMIT.dayHalt) stop(name, `${name} demo is ${pct(day)} on the day (limit ${pct(LIMIT.dayHalt)}).`, `day:${name}`);
    else if (day <= LIMIT.dayWatch) add("watch", "Risk Manager", `${name} demo is ${pct(day)} on the day.`, `day:${name}`);
    if (open >= LIMIT.openHalt) stop(name, `${name} demo would lose ${pct(open)} if every stop were hit (limit ${pct(LIMIT.openHalt)}).`, `open:${name}`);
    else if (open >= LIMIT.openAlert) add("alert", "Risk Manager", `${name} demo would lose ${pct(open)} if every stop were hit.`, `open:${name}`);
    if (L.margin > 0 && L.marginLevel != null) {
      if (L.marginLevel < LIMIT.marginHalt) stop(name, `${name} demo margin level ${Math.round(L.marginLevel)}% (limit ${LIMIT.marginHalt}%).`, `margin:${name}`);
      else if (L.marginLevel < LIMIT.marginAlert) add("alert", "Risk Manager", `${name} demo margin level ${Math.round(L.marginLevel)}%.`, `margin:${name}`);
    }
    const eas = L.experts || [];
    if (L.algo === false && (eas.length || name === "main")) add("alert", "Risk Manager", `Algo Trading is OFF on the ${name} terminal: ${eas.length ? eas.map(e => e.name).join(", ") : "the forward tests"} cannot trade (Ctrl+E in MetaTrader).`, `algo:${name}`);
    const seen = {};
    for (const e of eas) (seen[`${e.name} ${base(e.symbol)}`] ||= []).push(`${e.symbol},${e.tf}`);
    for (const [k, charts] of Object.entries(seen)) if (charts.length > 1 && EA[k.split(" ")[0]] !== "goldbuttons")
      add("alert", "Risk Manager", `${k.split(" ")[0]} is attached ${charts.length} times on ${k.split(" ")[1]} (${charts.join(" and ")}): two copies can open the same trade twice.`, `twice:${name}:${k}`);
    for (const p of L.open || []) {
      const who = p.magic === 0 ? "your own trade" : `robot ${p.magic}`;
      if (!p.sl) add(p.magic === 0 ? "watch" : "alert", "Risk Manager", `${p.symbol} ${p.side > 0 ? "long" : "short"} (${who}, ${name} demo) has no stop loss.`, `nostop:${name}:${p.ticket}`);
      for (const [b, sign] of legs(p.symbol)) {
        const x = (buckets[`${b}|${p.side * sign > 0 ? "long" : "short"}`] ||= { bucket: b, side: p.side * sign > 0 ? "long" : "short", positions: [], atStop: 0, balance: 0 });
        x.positions.push(`${p.symbol} (${name})`); x.atStop += Math.min(0, p.atStop ?? 0); x.balance = Math.max(x.balance, L.balance);
      }
    }
  }
  const B = Object.values(buckets).map(x => ({ ...x, atStop: +x.atStop.toFixed(2), share: x.balance ? +(-x.atStop / x.balance).toFixed(4) : 0 })).sort((a, b) => a.atStop - b.atStop);
  for (const x of B.filter(x => x.positions.length >= 2))
    add(x.share >= LIMIT.bucketAlert ? "alert" : "watch", "Risk Manager", `${x.positions.length} positions are one bet, ${x.side} ${x.bucket}: ${x.positions.join(", ")}${x.atStop ? `, ${pct(x.share)} at their stops` : ""}.`, `bucket:${x.bucket}:${x.side}`);
  for (const b of bots.filter(b => b.trial && b.up === false)) add("watch", "Risk Manager", `${b.name} is down (${b.line}): its forward test is not collecting trades.`, `down:${b.id}`);
  const level = checks.reduce((m, c) => Math.max(m, LEVELS.indexOf(c.level)), 0);
  const halts = checks.filter(c => c.level === "halt");
  const end = new Date(now); end.setUTCHours(23, 59, 59, 0);
  return { at: new Date(now).toISOString(), level: LEVELS[level], checks: checks.sort((a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level)), buckets: B, accounts, limits: LIMIT,
    halt: halts.length ? { on: true, account: DESK_ACCOUNT, why: halts.map(c => c.text).join(" "), at: new Date(now).toISOString(), until: end.toISOString() } : { on: false } };
}

module.exports = { assess, legs, LIMIT, LEVELS, EA, DESK_ACCOUNT };
