// Under the analysis chart: every paper trade the desk made on the ticker shown,
// newest first, with why it entered in trading terms (structure, zones, FVG, levels),
// read from the chart as it was at the entry bar. It follows the chart's
// ticker (Real time or Replay) and refreshes every minute. Local desk only.
(function () {
  const $ = id => document.getElementById(id);
  const EXIT = { stop: "hit the stop", target: "reached the target", "end of session": "closed at the end of the day" };
  let shown = null, list = null, at = 0, busy = false, chartKey = null;

  const current = () => ($("asrc-rt")?.checked ? $("a-rt-symbol")?.value : $("asrc-replay")?.checked ? $("a-ticker")?.value : null) || null;
  async function load(sym) {
    busy = true;
    try { const r = await fetch(`../trades.json?symbol=${encodeURIComponent(sym)}`, { cache: "no-store" }); list = r.ok ? await r.json() : []; }
    catch { list = null; }
    busy = false; at = Date.now();
    if (sym === current()) paint(sym);
  }
  function paint(sym) {
    const box = $("a-trades"); if (!box) return;
    const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    if (!sym) { box.replaceChildren(el("p", "empty", "Pick a ticker to see the desk's trades on it.")); return; }
    if (list == null) { box.replaceChildren(el("p", "empty", "The desk's trades come from the local desk: open this page at http://localhost:8124/app/.")); return; }
    if (!list.length) { box.replaceChildren(el("p", "empty", `The desk hasn't traded ${sym} yet.`)); return; }
    const [tz, , zone] = TDSessions.exchange(sym), fmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    const px = v => (v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));
    // The same trade sits in a desk's mirror and Grade A books: show it once.
    const seen = new Set(), rows = [...list].reverse().filter(t => { const k = `${t.entrySec}|${t.side}|${t.entry}`; return seen.has(k) ? false : (seen.add(k), true); });
    box.replaceChildren(...rows.map(t => {
      const long = t.side === "long", why = reason(t);
      const res = t.status === "OPEN" ? "Still open." : `Closed: ${EXIT[t.reason] || t.reason || "closed"}${t.r != null ? `, ${t.r >= 0 ? "+" : ""}${Math.round(t.r * 100) / 100}R` : ""}.`;
      const card = el("article", "trade-why");
      card.append(
        el("div", "tw-top"),
        el("p", "tw-why", why),
        el("p", "hint", `Entry ${px(t.entry)}, stop ${px(t.stop)}, target ${px(t.target)}. ${res}${t.grade ? ` Grade ${t.grade}: ${t.score?.replace("/", " of ")} checks passed${t.failed?.length ? ` (missed: ${t.failed.join(", ").toLowerCase()})` : ""}.` : ""}${t.trigger ? ` Trigger: ${t.trigger}.` : ""}`));
      card.firstChild.append(el("span", `tbadge ${long ? "buy" : "sell"}`, long ? "BUY" : "SELL"), el("span", "mono", `${fmt.format(new Date(t.entrySec * 1000))} ${zone}`),
        el("span", "hint", `${t.account} · ${t.strategy || ""}`), el("span", `mono ${t.r > 0 ? "pos" : t.r < 0 ? "neg" : ""}`, t.status === "OPEN" ? "open" : t.r != null ? `${t.r >= 0 ? "+" : ""}${Math.round(t.r * 100) / 100}R` : ""));
      return card;
    }), el("p", "hint", `${rows.length} trade${rows.length === 1 ? "" : "s"} from the desk's paper books. Paper only: no real orders. Updated ${new Date(at).toLocaleTimeString()}.`));
  }
  // The reason comes from the chart's own bars when the trade is on it.
  function reason(t) {
    const o = window.bigChartData?.(), box = o?.trades?.find(b => b.entry === t.entry && b.side === t.side && b.label.includes(t.account.split(" ")[0]));
    if (!o?.bars?.length || !box) return `Not on this chart's range: pick a timeframe that shows ${new Date(t.entrySec * 1000).toISOString().slice(0, 10)} (1m covers 5 days, 5m and 15m a month) to read its structure.`;
    const day = i => new Date(o.time(i) * 1000).toISOString().slice(0, 10);
    return TDExplain({ bars: o.bars, ind: o.ind, levels: o.show?.levels === false ? [] : o.levels, sameDay: day(box.i0) === day(o.bars.length - 1) }, box.i0, t);
  }
  setInterval(() => {
    const sym = current(), o = window.bigChartData?.(), k = o ? `${o.key}|${o.bars?.length}` : null;
    if (sym && sym === shown && k !== chartKey && list?.length) { chartKey = k; paint(sym); } // the chart changed: re-read the reasons
    if (sym !== shown) { shown = sym; list = []; paint(null); if (sym) load(sym); }
    else if (sym && !busy && Date.now() - at > 60000) load(sym);
  }, 1500);
})();
