// The three desk sessions for Chart Analysis: their tickers (the same lists as
// data/world/index.json and the US universe), and each exchange's time zone and
// regular open, so the axis, opening range and key levels use local exchange time.
(function () {
  const EXCH = { // suffix -> [time zone, open in minutes after midnight, short label]
    L: ["Europe/London", 480, "London"], DE: ["Europe/Berlin", 540, "CET"], PA: ["Europe/Paris", 540, "CET"], MI: ["Europe/Rome", 540, "CET"],
    AS: ["Europe/Amsterdam", 540, "CET"], SW: ["Europe/Zurich", 540, "CET"], T: ["Asia/Tokyo", 540, "Tokyo"], HK: ["Asia/Hong_Kong", 570, "HK"], KS: ["Asia/Seoul", 540, "Seoul"],
  };
  const US = ["America/New_York", 570, "ET"];
  const root = typeof window !== "undefined" ? window : globalThis; // the alert job loads this list in Node too
  root.TDSessions = {
    list: {
      us: { label: "US", symbols: ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA", "SPY", "QQQ"] },
      europe: { label: "Europe", symbols: ["ENI.MI", "ISP.MI", "UCG.MI", "RACE.MI", "STLAM.MI", "SAP.DE", "SIE.DE", "ALV.DE", "MC.PA", "TTE.PA", "AIR.PA", "SHEL.L", "AZN.L", "HSBA.L", "ASML.AS", "NESN.SW"] },
      asia: { label: "Asia", symbols: ["7203.T", "6758.T", "9984.T", "8306.T", "0700.HK", "9988.HK", "0005.HK", "005930.KS"] },
      // CME Group futures through Yahoo, about 10 minutes delayed. Front month, rolled by Yahoo.
      futures: { label: "Futures", symbols: ["ES=F","NQ=F","YM=F","RTY=F","NKD=F","GC=F","SI=F","PL=F","HG=F","CL=F","BZ=F","NG=F","6E=F","6J=F","6B=F","ZN=F","BTC=F","ETH=F"] },
      // The desk's Hyperliquid paper markets: perpetual contracts, near real time, prices in USD.
      hyperliquid: { label: "Hyperliquid", symbols: ["xyz:SP500","xyz:XYZ100","xyz:JP225","xyz:KR200","xyz:GOLD","xyz:SILVER","xyz:PLATINUM","xyz:COPPER","xyz:CL","xyz:BRENTOIL","xyz:NATGAS","xyz:EUR","xyz:JPY","BTC","ETH","SOL","xyz:SKHX","xyz:SMSN","xyz:TSM","xyz:SOFTBANK","xyz:HYUNDAI","xyz:ASML"] },
    },
    // Real contract names for the symbol picker and the guide.
    names: { ...{"ES=F":"E-mini S&P 500","NQ=F":"E-mini Nasdaq-100","YM=F":"E-mini Dow Jones ($5)","RTY=F":"E-mini Russell 2000","NKD=F":"Nikkei 225 (dollar)","GC=F":"Gold (XAU/USD)","SI=F":"Silver (XAG/USD)","PL=F":"Platinum","HG=F":"Copper","CL=F":"Crude Oil WTI","BZ=F":"Brent Crude Oil","NG=F":"Henry Hub Natural Gas","6E=F":"Euro FX (EUR/USD)","6J=F":"Japanese Yen (JPY/USD)","6B=F":"British Pound (GBP/USD)","ZN=F":"10-Year U.S. Treasury Note","BTC=F":"Bitcoin","ETH=F":"Ether"}, ...{"xyz:SP500":"S&P 500 · perp","xyz:XYZ100":"Nasdaq-100 · perp","xyz:JP225":"Nikkei 225 · perp","xyz:KR200":"KOSPI 200 · perp","xyz:GOLD":"Gold (XAU/USD) · perp","xyz:SILVER":"Silver (XAG/USD) · perp","xyz:PLATINUM":"Platinum · perp","xyz:COPPER":"Copper · perp","xyz:CL":"Crude Oil WTI · perp","xyz:BRENTOIL":"Brent Crude Oil · perp","xyz:NATGAS":"Natural Gas · perp","xyz:EUR":"EUR/USD · perp","xyz:JPY":"USD/JPY · perp","BTC":"Bitcoin · perp","ETH":"Ether · perp","SOL":"Solana · perp","xyz:SKHX":"SK hynix · perp","xyz:SMSN":"Samsung Electronics · perp","xyz:TSM":"TSMC · perp","xyz:SOFTBANK":"SoftBank Group · perp","xyz:HYUNDAI":"Hyundai Motor · perp","xyz:ASML":"ASML · perp"} },
    // [time zone, open minute, label] for a ticker.
    // Hyperliquid trades around the clock; its day starts at 00:00 UTC.
    exchange: sym => root.TDSessions.list.hyperliquid.symbols.includes(sym) ? ["UTC", 0, "UTC"] : EXCH[(/\.([A-Z]+)$/.exec(sym) || [])[1]] || US,
    // Boxes like a position tool: green from entry to target, red from entry to stop, entry to exit.
    // d.time(i) is bar i's chart time; stamp(sec) turns a trade's UTC seconds into chart time.
    // The same trade in a desk's mirror and Grade A books is drawn once.
    tradeBoxes(d, sel, list, stamp) {
      const r2 = v => Math.round(v * 100) / 100, n = d.bars.length, bar = n > 1 ? d.time(n - 1) - d.time(n - 2) : 300, out = [], seen = {};
      const at = t => { const s = stamp(t); if (s < d.time(0) || s >= d.time(n - 1) + bar) return null; let i = 0; while (i + 1 < n && d.time(i + 1) <= s) i++; return i; };
      for (const t of list) {
        if (t.stop == null || t.target == null) continue;
        const i0 = at(t.entrySec); if (i0 == null) continue;
        const k = `${t.entrySec}|${t.side}|${t.entry}`, who = t.account.split(" ")[0];
        const res = t.status === "OPEN" ? "open" : t.r != null ? `${t.r >= 0 ? "+" : ""}${r2(t.r)}R` : t.reason || "closed";
        if (seen[k]) { if (!seen[k].label.includes(who)) seen[k].label = seen[k].label.replace(" · ", ` + ${who} · `); continue; }
        out.push(seen[k] = { i0, i1: t.exitSec ? at(t.exitSec) ?? n - 1 : n - 1, entry: t.entry, stop: t.stop, target: t.target, exit: t.exit, side: t.side,
          win: t.r == null ? null : t.r > 0, label: `${who} · ${t.side} ${res}` });
      }
      if (sel) out.push({ i0: sel.i, i1: sel.result.status === "closed" ? Math.min(sel.result.exitIdx, n - 1) : n - 1, entry: sel.ref, stop: sel.stop, target: sel.target, side: sel.side,
        win: sel.result.r == null ? null : sel.result.r > 0, label: `${sel.tag} signal · ${sel.side}${sel.result.r != null ? ` ${sel.result.r >= 0 ? "+" : ""}${sel.result.r}R` : ""}` });
      return out;
    },
  };
})();
