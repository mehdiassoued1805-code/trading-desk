// Under the Chart Analysis chart: the session-zone strategy as first tested (experiment g),
// what was off, the corrected rules (experiment h, TD.zoneTrade) with their results, and the
// corrected rules replayed on the chart shown. Simulated only: none of it is in a paper book.
(function () {
  const TD = window.TD, books = {};
  const DS = [["futures-5m", "12 futures, 5-minute bars"], ["futures-1h", "12 futures, hourly bars"], ["stocks-5m", "US stocks, 5-minute bars"]];
  const RULES = [["g", "2R", "Original: trade the first touch"], ["h", "reject", "Corrected: wait for the rejection"], ["h", "break", "Corrected: trade the break"]];
  const KINDS = [["sigma", "Sigma bands"], ["hodlod", "High/low of day"], ["pivot", "Pivot"], ["control", "Random bands, same rule"]];
  const GATE = { PASS: "PASS", FAIL: "FAIL", COLLECTING: "too few trades" };
  const sgn = r => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`, px = v => (v == null ? "—" : String(+v.toFixed(TD.pxDigits(v))));

  // The corrected trade of every zone in one session, as chart boxes. off: the session's first
  // bar on the chart. live: the session is still running, so a trade not yet stopped is open.
  // What a round trip costs in risks: a market order in; a stop or the session close pays the spread going out, a target does not.
  // shortcut: the rates of scripts/lib/costs.js copied by hand (Hyperliquid's builder-market fee scale left out); move them into engine/ if they change.
  function costR(sym, f) {
    const hit = f.exitReason === "target", sess = Object.keys(TDSessions.list).find(k => TDSessions.list[k].symbols.includes(sym));
    const C = /=F$/.test(sym) ? { spread: 2, slip: 1, fee: 0.5 } : sess === "hyperliquid" ? { spread: sym.includes(":") ? 5 : 1, slip: 1, fee: 4.5, maker: 1.5 } : sess === "europe" ? { spread: 4, slip: 2, fee: 5 } : sess === "asia" ? { spread: 6, slip: 2, fee: 8 } : { spread: 2, slip: 1, fee: 0 };
    const tax = /\.L$/.test(sym) ? 50 : /\.(HK|KS)$/.test(sym) ? 20 : 0; // London stamp duty; Hong Kong and Seoul transaction taxes
    const bps = C.spread / 2 * (hit ? 1 : 2) + (f.exitReason === "stop" ? C.slip : 0) + C.fee + (hit && C.maker ? C.maker : C.fee) + tax;
    return bps / 1e4 * f.entry / Math.abs(f.entry - f.stop);
  }
  function trades(zones, bars, off, live, sym) {
    return zones.flatMap(z => {
      const f = TD.zoneTrade(bars, z); if (!f) return [];
      const r = f.r - costR(sym, f);
      const open = live && f.exitReason === "eos", side = f.side > 0 ? "long" : "short", rule = f.rule === "reject" ? "rejection" : "break";
      return [{ i0: off + f.i, i1: off + f.exitIdx, entry: f.entry, stop: f.stop, target: f.target, exit: open ? null : f.exit, side, win: open ? null : r > 0, zone: z.label, rule, r, open,
        how: open ? "open" : { stop: "stop", target: "target", eos: "session close" }[f.exitReason], label: `Zone test · ${z.label} ${rule} · ${side} ${open ? "open" : sgn(r)}` }];
    });
  }
  function load(done) {
    for (const k of ["g", "h"]) fetch(`exp-${k}.json`).then(r => (r.ok ? r.json() : null)).then(b => { books[k] = b; done(); }).catch(() => {});
  }

  function results(el) {
    const g = books.g?.summary?.sets, h = books.h?.summary?.sets;
    if (!g || !h) return el("p", { class: "empty", text: "The test results load from the local desk (run node scripts/experiments.js g h, then node scripts/build-site.mjs)." });
    const cell = r => {
      if (!r?.n) return el("td", { text: "—" });
      return el("td", { class: `mono ${r.mean > 0 ? "pos" : r.mean < 0 ? "neg" : ""}${r.status === "COLLECTING" ? " thin" : ""}`, title: `${r.winRate}% wins, ${sgn(r.grossMean)} before costs, costs ${r.costR}R, t ${r.t}`, text: `${sgn(r.mean)} · ${r.n.toLocaleString()} · ${GATE[r.status] || r.status}` });
    };
    return el("div", { class: "tbl-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, el("th", { text: "Rule" }), el("th", { text: "Zone" }), DS.map(([k, name]) => el("th", { text: `${name} · ${h[k].days} days` })))),
      el("tbody", {}, RULES.flatMap(([book, key, name]) => KINDS.map(([kind, label], i) =>
        el("tr", {}, el("td", { class: "wrap", text: i ? "" : name }), el("td", { text: label }), DS.map(([d]) => cell((book === "g" ? g : h)[d].rows[`${kind}|${key}`]))))))));
  }

  // The corrected rows that ended above zero after costs, in words, with the same rule on random bands beside them.
  function above() {
    const h = books.h.summary.sets, list = [];
    for (const [d, name] of DS) for (const [kind, label] of KINDS.slice(0, 3)) for (const [, key, rule] of RULES.slice(1)) {
      const r = h[d].rows[`${kind}|${key}`], c = h[d].rows[`control|${key}`];
      if (r.mean > 0) list.push(`${label.toLowerCase()}, ${rule.split(": ")[1]}, on ${name} (${sgn(r.mean)} on ${r.n} trades; random bands ${sgn(c.mean)})`);
    }
    return list.length ? `Above zero after costs, but without the trades or the consistency to count: ${list.join("; ")}. Every other corrected row lost.` : "Every corrected row lost after costs.";
  }

  function render(root, el, d) {
    if (!root) return;
    const out = [
      el("p", { class: "verdict" }, el("strong", { text: "What was off. " }), "The seller's rule trades the moment price touches a zone, before the zone has shown anything, with a stop so close that normal noise hits it. Tested that way it earned nothing before costs, and costs then took up to a tenth of the risk on every trade."),
      el("p", { class: "verdict" }, el("strong", { text: "What I changed. " }), "Wait for the first visit to a zone to finish. If a bar closes back out the way it came, trade away from the zone: stop beyond the visit's extreme, target 2R. If a bar closes through the zone, trade with the break: stop at the edge it came from, hold to the session close."),
      el("p", { class: "verdict" + (books.h?.pass ? " changed" : "") }, el("strong", { text: "Result. " }), !books.h ? "Not loaded yet."
        : books.h.pass ? "A corrected version passed the desk's evidence gate. It still needs forward paper trades before it counts."
        : `No version passed the desk's evidence gate. ${above()}`),
      results(el),
      el("p", { class: "hint", text: "Each cell: average result per trade after costs · number of trades · gate. PASS needs 300+ trades, a positive average, t of 3 or more and a Deflated Sharpe of 0.95 or more. Faded cells have too few trades to judge. Hover a cell for the win rate and costs. Full tables: Obsidian, Experiments, sections G and H." }),
    ];
    const zt = d?.ztrades || [];
    out.push(el("h3", { class: "agent-role", text: "The corrected rules replayed on this chart" }));
    if (!d?.zoneNow) out.push(el("p", { class: "empty", text: "Zones need an intraday chart of 1 hour or less and 21 earlier sessions of history." }));
    else if (!zt.length) out.push(el("p", { class: "empty", text: "No zone visit has finished on the sessions shown." }));
    else {
      const closed = zt.filter(t => !t.open), sum = closed.reduce((s, t) => s + t.r, 0);
      out.push(el("p", { class: "hint", text: `${zt.length} simulated trade${zt.length === 1 ? "" : "s"} on the sessions shown${closed.length ? `: ${closed.filter(t => t.r > 0).length} of ${closed.length} closed ones won, ${sgn(sum)} in total after estimated costs` : ""}. They are the boxes labelled "Zone test" on the chart (chip: Zone trades). A few sessions of one market prove nothing either way; the table above is the test.` }),
        el("div", { class: "tbl-wrap", style: "max-height:320px;overflow:auto" }, el("table", {},
          el("thead", {}, el("tr", {}, ["Entry bar", "Zone", "Rule", "Side", "Entry", "Stop", "Target", "Exit", "Result after costs"].map(t => el("th", { text: t })))),
          el("tbody", {}, [...zt].sort((a, b) => b.i0 - a.i0).map(t => el("tr", {}, el("td", { text: d.label(t.i0) }), el("td", { text: t.zone }), el("td", { text: t.rule }), el("td", { text: t.side }),
            el("td", { class: "mono", text: px(t.entry) }), el("td", { class: "mono", text: px(t.stop) }), el("td", { class: "mono", text: t.target == null ? "none" : px(t.target) }), el("td", { text: t.how }),
            el("td", { class: `mono ${t.r > 0 ? "pos" : t.r < 0 ? "neg" : ""}`, text: `${sgn(t.r)}${t.open ? " so far" : ""}` })))))));
    }
    root.replaceChildren(...out);
  }
  window.TDZoneStudy = { costR, trades, load, render };
})();
