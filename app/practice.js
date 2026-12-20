// My Practice: your own paper trades on the Chart Analysis chart. The tab shows that
// chart (every session, ticker and timeframe, structure and zones) with a strategy
// finder (each method's record on this chart and its setup now, with the reasons) and a trade
// ticket under it: a suggested stop, target and size (engine/practice.js), a
// checklist, bar-by-bar practice on past bars, and a journal. Paper only: this
// page has no way to place an order anywhere.
(function () {
  const TD = window.TD, el = window.TDApp.el, $ = id => document.getElementById(id);
  // shortcut: the journal lives in this browser's localStorage, so the desktop app and a browser tab keep separate journals; move it to a file served by live.js if it must follow you.
  const KEY = "td-practice";
  const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const P = { account: 1000, riskPct: 1, trades: [], ...stored(), side: 1, strat: null, picks: null, picksKey: null, scan: null, pick: null, cutTs: null, cutKey: null, full: null, d: null, m: null, plan: null, play: null, timer: null };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ account: P.account, riskPct: P.riskPct, trades: P.trades })); } catch { /* private window: the journal lasts until the page closes */ } };
  const FLAGS = { structure: "against or without the structure", trend: "wrong side of EMA 20 or VWAP", location: "chasing the move", momentum: "stretched RSI", stop: "stop too tight or too wide", rr: "low reward for the risk",
    room: "a level in the way", cost: "costs high for the stop", size: "leveraged size", closed: "market closed", ownstop: "your own stop, not the suggested one", owntarget: "your own target, not the suggested one" };
  const f = TD.fmtPx, sgn = r => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`, money = v => `${v < 0 ? "−" : ""}€${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const num = id => { const v = parseFloat($(id).value.replace(",", ".")); return Number.isFinite(v) && v > 0 ? v : null; };
  const again = () => (P.m ? P.m.rerender() : paint());
  const replaying = () => P.cutTs != null;

  // Bar-by-bar practice: the chart's bars up to the cut. Structure, zones and levels are then built from those bars only.
  function cut(R) {
    P.full = R;
    if (!R || !replaying()) return R;
    if (R.sym !== P.cutKey) { stopReplay(); return R; } // another ticker or timeframe: back to the present
    const k = Math.max(1, R.ts.findLastIndex(t => t <= P.cutTs));
    return { ...R, bars: R.bars.slice(0, k + 1), ts: R.ts.slice(0, k + 1), price: null, isOpen: null };
  }
  function stopReplay() { P.cutTs = P.cutKey = null; clearInterval(P.play); P.play = null; }
  // "Start at": the date box is in the chart's exchange time; bar times are real UTC seconds.
  const tzOf = () => TDSessions.exchange(P.m?.sym ?? "")?.[0] || "America/New_York";
  const wallOf = (tz, s) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(s * 1000)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
  const fromWall = (tz, v) => { const g = Date.parse(`${v}Z`) / 1000; let r = g; for (let k = 0; k < 2; k++) r += g - Date.parse(`${wallOf(tz, r)}Z`) / 1000; return r; };
  // Starts (or moves) the replay at the last bar at or before the chosen time; at least 50 bars stay visible for context.
  function goTo() {
    const ts = P.full?.ts, v = $("p-goto").value; if (!ts?.length || !v) return;
    const s = fromWall(tzOf(), v), k = Math.max(Math.min(50, ts.length - 1), ts.findLastIndex(t => t <= s));
    clearInterval(P.play); P.play = null; P.cutKey = P.full.sym; P.cutTs = ts[k];
    again(); window.resetBigView?.();
  }
  const startPlay = () => { clearInterval(P.play); P.play = setInterval(step, +$("p-speed").value || 800); };
  function step(n = 1) {
    const ts = P.full?.ts; if (!ts || !replaying()) return;
    const k = Math.min(ts.length - 1, ts.findLastIndex(t => t <= P.cutTs) + n);
    P.cutTs = ts[k];
    if (k === ts.length - 1) { clearInterval(P.play); P.play = null; }
    again();
  }

  // What analysis.js calls on every draw of the practice tab: settle, plan, paint. Returns the chart's trade boxes.
  function update(d, m) {
    P.d = d; P.m = m; P.plan = null;
    if (d && m.load) scan(m);
    if (d) {
      const now = Math.floor(Date.now() / 1000), price = d.live.price;
      P.trades = P.trades.map(t => {
        if (t.r != null || t.sym !== m.sym) return t;
        if (t.replay) return (t.tf === m.tf && TD.settleTrade(t, d.bars, d.ts)) || t; // on the bars it was taken on
        if (replaying() || price == null) return t;
        // Between two background checks, the live price settles a real-time trade.
        return (price - t.stop) * t.side <= 0 ? TD.closeTrade(t, t.stop, now, "stop") : (price - t.target) * t.side >= 0 ? TD.closeTrade(t, t.target, now, "target") : t;
      });
      const S = d.S || TD.structure(d.bars), n = d.bars.length, i = n - 1;
      const levels = [...(d.levels || []).map(l => ({ price: l.price, label: l.label })),
        ...(d.szones || []).filter(z => z.i1 === i).flatMap(z => [z.lo, z.hi].map(p => ({ price: p, label: `the ${z.label.replace(/ zone$/i, "")} session zone` }))),
        ...S.zones.map(z => ({ price: z.kind === "supply" ? z.lo : z.hi, label: `the ${z.kind} zone` }))];
      const base = { bars: d.bars, entry: price, S, levels, ema20: d.ctx.ema20(i), vwap: d.ctx.vwap[i], rsi: d.ctx.rsi(i), risk: P.account * P.riskPct / 100, account: P.account, costFrac: TDZoneStudy.costR(m.sym, { exitReason: "stop", entry: 1, stop: 0 }) };
      P.plan = TD.tradePlan({ ...base, side: P.side, stop: num("p-stop"), target: num("p-target") });
      // The strategy finder, run again only when a bar changes. Each setup now gets the same checklist as your own plan.
      const key = [m.sym, m.tf, n, d.ts[i], d.bars[i][4]].join("|");
      if (P.picksKey !== key) { TD.finePrices = true; try { P.picks = TD.strategyPicks(TD.STRATEGIES, d.ctx); } finally { TD.finePrices = false; } P.picksKey = key; }
      for (const x of P.picks) if (x.now) x.plan = TD.tradePlan({ ...base, side: x.now.side === "long" ? 1 : -1, stop: x.now.stop, target: x.now.target });
      if (d.isOpen === false && !replaying()) P.plan.checks.push({ id: "closed", label: "Market", tone: "warn", text: `${m.sym}'s exchange is closed: the price is the last one traded, so this fill could not happen now. Use "Practise on past bars" instead.` });
      P.tjr = window.TDTjr ? TDTjr.read(d, { "1m": 1, "5m": 5, "15m": 15 }[m.tf]) : null; // the TJR analyser, on the same visible bars
      P.plan.flags = P.plan.checks.filter(c => c.tone !== "ok").map(c => c.id).concat(!P.strat && num("p-stop") ? ["ownstop"] : [], !P.strat && num("p-target") ? ["owntarget"] : []);
      save();
    }
    paint(); window.TDCoach?.tick(); // the coach looks at the same state (app/practicecoach.js)
    return d ? boxes(d, m) : [];
  }
  function boxes(d, m) {
    const n = d.bars.length, last = d.ts[n - 1], seen = s => !replaying() || s <= last, at = s => (s < d.ts[0] ? null : d.ts.findLastIndex(t => t <= s));
    const out = P.trades.filter(t => t.sym === m.sym && seen(t.entrySec)).flatMap(t => {
      const i0 = at(t.entrySec); if (i0 == null) return [];
      const shown = t.exitSec != null && seen(t.exitSec); // in a replay, an exit after the cut is still to come
      return [{ i0, i1: shown ? at(t.exitSec) ?? n - 1 : n - 1, entry: t.entry, stop: t.stop, target: t.target, exit: shown ? t.exit : null, side: t.side > 0 ? "long" : "short",
        win: shown ? t.r > 0 : null, label: `Me · ${t.side > 0 ? "long" : "short"} ${shown ? sgn(t.r) : "open"}` }];
    });
    const p = P.plan;
    if (p?.valid && !P.trades.some(t => t.r == null && t.sym === m.sym)) out.push({ // one box at a time: the plan returns when your open trade here closes
      i0: n - 1, i1: n + 4, entry: p.entry, stop: p.stop, target: p.target, side: P.side > 0 ? "long" : "short", win: null, label: `Plan · ${P.side > 0 ? "long" : "short"} · ${p.rr} to 1` });
    return out;
  }
  // A click on the chart sets the stop or the target, after "Pick on chart".
  function click(price) {
    if (!P.pick || price == null) return;
    $(P.pick === "stop" ? "p-stop" : "p-target").value = (+price).toFixed(TD.pxDigits(price));
    P.pick = null; P.strat = null; again();
  }
  // "Use this setup": the method's side, stop and target go into the ticket. You still press Buy or Sell.
  function use(x) {
    P.side = x.now.side === "long" ? 1 : -1; P.strat = x.s.id;
    $("p-stop").value = x.now.stop; $("p-target").value = x.now.target;
    again(); $("p-h").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const stratName = id => (id === "tjr_clip" ? "the TJR analyser" : TD.STRATEGIES.find(s => s.id === id)?.name ?? id);
  // "Use this setup" from the TJR analyser: its side and stop (the sweep wick); the ticket suggests the target.
  function useTjr(x) { P.side = x.side; P.strat = "tjr_clip"; $("p-stop").value = x.stop; $("p-target").value = x.target ?? ""; again(); $("p-h").scrollIntoView({ behavior: "smooth", block: "start" }); }
  function enter() {
    const p = P.plan, d = P.d, m = P.m; if (!p?.valid || !d) return;
    const sec = replaying() ? d.ts.at(-1) : Math.floor(Date.now() / 1000);
    P.trades.push({ id: Date.now(), sym: m.sym, tf: m.tf, side: P.side, entry: p.entry, stop: p.stop, target: p.target, units: p.units, risk: P.account * P.riskPct / 100, costR: p.costR, flags: p.flags, strategy: P.strat, entrySec: sec, fromSec: sec, replay: replaying() });
    window.TDCoach?.event(`entered ${P.side > 0 ? "long" : "short"} ${m.sym} at ${f(p.entry)}, stop ${f(p.stop)}, target ${f(p.target)}`, true);
    $("p-stop").value = $("p-target").value = ""; P.strat = null; save(); again();
  }
  // Real-time trades settle on 5-minute bars, whatever chart is open, so a stop hit while this page was closed still counts.
  async function settleLive() {
    for (const sym of new Set(P.trades.filter(t => t.r == null && !t.replay).map(t => t.sym))) {
      try {
        const q = await (await fetch(`../${TDSessions.list.hyperliquid.symbols.includes(sym) ? "hl-bars" : "yahoo-bars"}.json?symbol=${encodeURIComponent(sym)}&interval=5m`, { cache: "no-store" })).json();
        if (!q.bars) continue;
        const ts = q.bars.map(b => b[0]); // same column order as the chart's bars: open, high, low
        P.trades = P.trades.map(t => (t.r == null && !t.replay && t.sym === sym && TD.settleTrade(t, q.bars, ts)) || t);
      } catch { /* the local desk is not reachable: try again on the next pass */ }
    }
    save(); if (P.d) paint();
  }

  // ---------- paint ----------
  const chips = (box, items, on, set) => $(box).replaceChildren(...items.map(([k, label]) => el("button", { class: "chip", type: "button", "aria-pressed": String(on(k)), onclick: () => { set(k); again(); } }, label)));
  function paint() {
    const p = P.plan, d = P.d, m = P.m, plan = $("p-plan"), long = P.side > 0;
    chips("p-side", [[1, "Long (buy)"], [-1, "Short (sell)"]], k => P.side === k, k => { P.side = k; P.strat = null; $("p-stop").value = $("p-target").value = ""; });
    for (const k of ["stop", "target"]) { $(`p-${k}-pick`).setAttribute("aria-pressed", String(P.pick === k)); $(`p-${k}`).placeholder = p ? f(p.suggest[k]) : ""; }
    $("p-enter").disabled = !p?.valid; $("p-enter").textContent = p ? `${long ? "Buy" : "Sell short"} on paper at ${f(p.entry)}` : "Waiting for the chart";
    // Replay controls
    const n = P.full?.ts.length || 0, k = replaying() && n ? P.full.ts.findLastIndex(t => t <= P.cutTs) : n - 1;
    $("p-replay").textContent = replaying() ? "Back to the present" : "Practise on past bars";
    for (const id of ["p-next", "p-play", "p-cut"]) $(id).disabled = !replaying();
    $("p-play").textContent = P.play ? "Pause" : "Play"; $("p-cut").max = Math.max(1, n - 1); $("p-cut").min = Math.min(50, Math.max(1, n - 1)); $("p-cut").value = k;
    const g = $("p-goto"); // the chart's first and last bar bound the date box; it shows the cut while replaying
    if (n && document.activeElement !== g) { const tz = tzOf(); g.min = wallOf(tz, P.full.ts[0]); g.max = wallOf(tz, P.full.ts[n - 1]); if (replaying()) g.value = wallOf(tz, P.cutTs); }
    $("p-goto-btn").disabled = !n;
    $("p-replay-note").textContent = replaying() ? `Bars after ${d ? d.label(d.bars.length - 1) : "the cut"} are hidden (${n - 1 - k} to come). The chart, the zones and the suggestions use only what you can see. Trades fill at the last visible close.` : `Hides the newest bars so you can trade the past one bar at a time, at any hour, without knowing what came next. Or pick a start in "Start at" and press Go to${n ? ` (this chart has ${d ? d.label(0) : "its first bar"} onwards; a longer timeframe reaches further back)` : ""}.`;
    picks(); scanPaint(); if (window.TDTjr) TDTjr.paint($("p-tjr"), P.d ? P.tjr : null, useTjr);
    if (!p) { plan.replaceChildren(el("p", { class: "empty", text: "The ticket fills in when the chart has bars." })); journal(); return; }
    const own = { stop: num("p-stop") != null, target: num("p-target") != null }, whose = k => (!own[k] ? " (suggested)" : P.strat ? " (the method's)" : " (yours)");
    plan.replaceChildren(
      el("div", { class: "coach-stats", style: "grid-template-columns:repeat(auto-fit,minmax(170px,1fr))" }, ...[["Entry (market)", f(p.entry)], [`Stop${whose("stop")}`, `${f(p.stop)} · ${p.stopAtr} ATR`], [`Target${whose("target")}`, f(p.target)],
        ["Reward to risk", `${p.rr} to 1`], ["Risk if stopped", money(P.account * P.riskPct / 100)], ["Size", `${+p.units.toPrecision(4)} units · ${money(p.notional)}`]].map(([a, b]) => el("div", {}, el("span", { text: a }), el("span", { class: "mono", text: b })))),
      P.strat ? el("p", { class: "verdict" }, el("strong", { text: `Setup from ${stratName(P.strat)}. ` }), "The stop and the target are the method's own. Change them and the trade is yours, not the method's.") : "",
      el("p", { class: "verdict" }, el("strong", { text: `Suggested stop ${f(p.suggest.stop)}. ` }), p.suggest.stopWhy),
      el("p", { class: "verdict" }, el("strong", { text: `Suggested target ${f(p.suggest.target)}. ` }), p.suggest.targetWhy),
      ...p.checks.map(c => el("div", { class: "read-row" }, el("span", { class: `pill ${c.tone}`, text: c.label }), el("span", { text: c.text }))),
      el("p", { class: p.checks.some(c => c.tone === "bad") ? "notice" : "hint", text: (() => { const bad = p.checks.filter(c => c.tone === "bad").length, warn = p.checks.filter(c => c.tone === "warn").length;
        return `${bad ? `${bad} thing${bad > 1 ? "s" : ""} against this trade` : "Nothing against this trade"}${warn ? `, ${warn} caution${warn > 1 ? "s" : ""}` : ""}. You can still take it: it is recorded in your journal so you can see later what trades like it did. These are risk rules, not a tested edge: no setup on this desk has passed its evidence test, so none of this says the trade will win. Sizes take one euro as one unit of the price's currency.`; })() }));
    journal();
  }
  // The strategy finder: one card per method, best fit first, each with its reasons.
  function picks() {
    const box = $("p-picks"), d = P.d, m = P.m;
    if (!d || !P.picks) { box.replaceChildren(el("p", { class: "empty", text: "The strategies are checked when the chart has bars." })); return; }
    const n = d.bars.length, on = P.picks.filter(x => !x.off), off = P.picks.filter(x => x.off);
    const card = x => {
      const s = x.s, st = x.stats, now = x.now, p = x.plan, few = st.signals < 20, bad = now && p ? p.checks.filter(c => c.tone === "bad").length : 0, ago = now ? n - 2 - now.i : 0;
      const poor = st.signals >= 10 && st.avg_r < 0, against = [...(now && p ? p.checks.filter(c => c.tone === "bad").map(c => c.label.toLowerCase()) : []), ...(poor ? ["its record on this chart"] : [])];
      const tag = !now ? ["Waiting", "idle"] : poor ? ["Setup now · poor record", "bad"] : st.avg_r > 0 && !few && !bad ? ["Best fit now", "ok"] : ["Setup now", "info"];
      const row = (label, tone, text) => el("div", { class: "read-row" }, el("span", { class: `pill ${tone}`, text: label }), el("span", { text }));
      return el("div", { class: "trade-why" },
        el("div", { class: "tw-top" }, el("span", { class: `pill ${tag[1]}`, style: "margin:0", text: tag[0] }), el("strong", { text: s.name }), el("span", { class: "hint", text: s.trader }),
          el("span", { class: "mono", text: st.signals ? `won ${st.win_rate}% of ${st.signals}` : "no trades yet" })),
        row("Setup", now ? "info" : "idle", now ? `${now.side === "long" ? "Long" : "Short"} signal ${ago ? `${ago} bar${ago > 1 ? "s" : ""} ago` : "on the last closed bar"} at ${f(now.ref)}: ${now.note}. Stop ${f(now.stop)}, target ${f(now.target)}.` : `No setup on the newest bars. It waits for this first: ${s.rules[0]}.`),
        row("Record", !st.signals || few ? "idle" : st.avg_r > 0 ? "ok" : "bad", st.signals ? `On this chart's past bars it took ${st.signals} trade${st.signals > 1 ? "s" : ""}: ${st.wins} won (${st.win_rate}%), average ${sgn(st.avg_r)}${st.profit_factor != null ? `, profit factor ${st.profit_factor}` : ""}. ${few ? "Under 20 trades: too few to trust." : st.avg_r > 0 ? "It made money here before fees." : "It lost money here."}` : "It found no trade on this chart's bars."),
        ...(now && p ? p.checks.filter(c => ["levels", "structure", "trend", "rr", "room", "momentum", "cost"].includes(c.id)).map(c => row(c.label, c.tone, c.text)) : []),
        now ? el("div", { class: "controls" }, el("button", { class: "btn primary", type: "button", onclick: () => use(x) }, `Use this setup: ${now.side === "long" ? "buy" : "sell short"}, stop ${f(now.stop)}, target ${f(now.target)}`),
          el("span", { class: "hint", text: against.length ? `Against it: ${against.join(", ")}.` : "Nothing against it in the checklist or its record here." })) : "",
        el("details", {}, el("summary", { text: "How this method works" }), el("ul", {}, ...s.rules.map(r => el("li", { text: r }))), el("p", { class: "hint", text: s.source })));
    };
    box.replaceChildren(
      el("p", { class: "hint", text: `Each method is run over the ${n} bars on this chart (${m.sym} ${m.tf}${replaying() ? ", up to the replay cut" : ""}): every trade it would have taken, followed to its stop or target. Methods with a setup on the newest bars come first, then the best average result; a record of few trades counts for less.` }),
      ...on.map(card),
      off.length ? el("p", { class: "hint", text: `Not on this chart: ${off.map(x => x.s.name).join(", ")}. They need one exchange session's opening and the prior day: try them on Chart Analysis, Replay.` }) : "",
      el("p", { class: "notice", text: "A win rate here is what happened on these past bars, before fees, not a promise. No method on this desk has passed its evidence test. Read the reasons, then it is your call." }));
  }
  // Every ticker of the chart's session on the chart's timeframe: each one's best method, one ticker at a time
  // so the local desk is not flooded. Kept 5 minutes, then run again on the next draw.
  async function scan(m, force) {
    const key = `${m.session}|${m.tf}`;
    if (!force && P.scan?.key === key && (P.scan.busy || Date.now() - P.scan.at < 300000)) return;
    const syms = TDSessions.list[m.session].symbols, S = P.scan = { key, label: TDSessions.list[m.session].label, tf: m.tf, busy: true, at: Date.now(), rows: [], done: 0, n: syms.length, failed: 0 };
    for (const sym of syms) {
      if (P.scan !== S) return; // the session or timeframe changed: this scan is dropped
      try {
        const bars = await m.load(sym);
        if (bars?.length > 30) {
          TD.finePrices = true;
          try { const picks = TD.strategyPicks(TD.STRATEGIES, TD.strategyContext({ bars, session: false, rollingVwap: 78 })); S.rows.push({ sym, n: bars.length, best: picks[0], others: picks.slice(1).filter(x => x.now) }); }
          finally { TD.finePrices = false; }
        } else S.failed++;
      } catch { S.failed++; }
      S.done++; scanPaint();
    }
    S.busy = false; S.at = Date.now(); scanPaint();
  }
  function scanPaint() {
    const box = $("p-scan"), S = P.scan;
    if (!S) { box.replaceChildren(el("p", { class: "empty", text: "The scan starts when the chart has bars." })); return; }
    const rows = [...S.rows].sort((a, b) => b.best.score - a.best.score), now = rows.filter(r => r.best.now).length;
    const row = r => {
      const x = r.best, st = x.stats, w = x.now, poor = st.signals >= 10 && st.avg_r < 0;
      return el("tr", {},
        el("td", { class: "mono", text: r.sym }),
        el("td", { text: `${x.s.name} · ${x.s.trader}` }),
        el("td", {}, el("span", { class: `pill ${!w ? "idle" : poor ? "bad" : st.avg_r > 0 && st.signals >= 20 ? "ok" : "info"}`, style: "margin:0", text: !w ? "Waiting" : poor ? "Setup · poor record" : "Setup now" })),
        el("td", { class: "mono", text: w ? `${w.side} ${f(w.ref)} · stop ${f(w.stop)} · target ${f(w.target)}` : "—" }),
        el("td", { class: `mono ${st.signals < 20 ? "" : st.avg_r > 0 ? "pos" : "neg"}`, text: st.signals ? `${st.win_rate}% of ${st.signals} · ${sgn(st.avg_r)}` : "no trades" }),
        el("td", { class: "wrap", text: (w ? w.note : "No setup on the newest bars.") + (r.others.length ? ` Also a setup now: ${r.others.map(o => o.s.name).join(", ")}.` : "") }),
        el("td", {}, el("button", { class: "btn", type: "button", onclick: () => { P.m?.open(r.sym); $("a-chart-h").scrollIntoView({ behavior: "smooth", block: "start" }); } }, "Open chart")));
    };
    box.replaceChildren(
      el("div", { class: "controls" },
        el("p", { class: "hint", style: "margin:0", text: S.busy ? `Checking ${S.label} on ${S.tf}: ${S.done} of ${S.n} tickers…` : `${S.label} on ${S.tf}, checked at ${new Date(S.at).toLocaleTimeString()}: ${now} of ${rows.length} tickers have a setup on their newest bars${S.failed ? `; ${S.failed} had no bars` : ""}. Each ticker's best method is ranked the same way as the chart above.` }),
        el("button", { class: "btn", type: "button", disabled: S.busy || !P.m?.load ? "" : null, onclick: () => scan(P.m, true) }, "Scan again")),
      rows.length ? el("div", { class: "tbl-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, ...["Ticker", "Best method", "Now", "Setup", "Record on its chart", "Why", ""].map(h => el("th", { text: h })))), el("tbody", {}, rows.map(row)))) : "",
      el("p", { class: "hint", text: `Uses the newest bars${replaying() ? " (not your replay cut)" : ""}. Records are past bars on that ticker's own chart, before fees: a guide, not a promise. Open a chart to see every method's reasons and take the trade from there.` }));
  }
  function journal() {
    const box = $("p-journal"), J = TD.journal(P.trades), m = P.m, d = P.d, tz = sym => TDSessions.exchange(sym), fmts = {};
    const when = (s, sym) => (fmts[sym] ||= new Intl.DateTimeFormat("en-GB", { timeZone: tz(sym)[0], day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })).format(new Date(s * 1000));
    const row = t => {
      const open = t.r == null, here = open && d && m && t.sym === m.sym;
      return el("tr", {}, el("td", { text: when(t.entrySec, t.sym) }), el("td", { text: `${t.sym} · ${t.tf}${t.replay ? " · replay" : ""}${t.strategy ? ` · ${stratName(t.strategy)}` : ""}` }), el("td", { text: t.side > 0 ? "long" : "short" }), el("td", { text: f(t.entry) }), el("td", { text: f(t.stop) }), el("td", { text: f(t.target) }),
        el("td", { class: open ? "" : t.r > 0 ? "pos" : "neg", text: open ? (t.replay && !(m && t.sym === m.sym && t.tf === m.tf) ? `open · continues on the ${t.sym} ${t.tf} chart` : "open") : `${t.reason} at ${f(t.exit)} · ${sgn(t.r)} · ${money(t.r * t.risk)}` }),
        el("td", { class: "wrap", text: (t.flags || []).map(x => FLAGS[x] || x).join(", ") || "clean checklist" }),
        el("td", {}, here ? el("button", { class: "btn", type: "button", onclick: () => { P.trades = P.trades.map(x => (x === t ? TD.closeTrade(t, d.live.price, replaying() || t.replay ? d.ts.at(-1) : Math.floor(Date.now() / 1000), "closed by you") : x)); save(); again(); } }, "Close now") : "",
          el("button", { class: "btn", type: "button", title: "Remove this trade from the journal", onclick: () => { P.trades = P.trades.filter(x => x !== t); save(); again(); } }, "Remove")));
    };
    const head = el("thead", {}, el("tr", {}, ...["Entered", "Market", "Side", "Entry", "Stop", "Target", "Result after costs", "Entered against", ""].map(h => el("th", { text: h }))));
    const open = P.trades.filter(t => t.r == null), done = P.trades.filter(t => t.r != null).reverse(), RJ = TD.journal(P.trades.filter(t => t.replay)); // past-bar trades on their own
    box.replaceChildren(
      el("div", { class: "coach-stats", style: "grid-template-columns:repeat(auto-fit,minmax(150px,1fr))" }, ...[["Balance", money(P.account + J.pnl)], ["Closed trades", J.n], ["Won", J.n ? `${Math.round(J.wins / J.n * 100)}%` : "—"], ["Average", J.n ? sgn(J.avgR) : "—"], ["Total", J.n ? `${sgn(J.totalR)} · ${money(J.pnl)}` : "—"],
        ["Past bars", RJ.n ? `${RJ.n} · won ${Math.round(RJ.wins / RJ.n * 100)}% · ${sgn(RJ.totalR)} · ${money(RJ.pnl)}` : "—"]]
        .map(([a, b]) => el("div", {}, el("span", { text: a }), el("span", { class: "mono", text: String(b) })))),
      P.trades.length ? el("div", { class: "tbl-wrap" }, el("table", {}, head, el("tbody", {}, open.concat(done.slice(0, 40)).map(row)))) : el("p", { class: "empty", text: "No trades yet. Choose a side, check the plan above, and press the Buy or Sell button." }),
      ...J.lessons.map(x => el("p", { class: "verdict" }, el("strong", { text: `${FLAGS[x.id][0].toUpperCase()}${FLAGS[x.id].slice(1)}: ` }), `${x.n} trades averaged ${sgn(x.avgR)}; your ${x.others} other trades averaged ${sgn(x.othersAvgR)}.`)),
      el("p", { class: "hint", text: J.n < 30 ? `What your trades say starts to mean something after about 30 closed trades (${J.n} so far). A warning is compared with your other trades once you have 3 of each.` : "Compare each warning's trades with your others above: a gap that holds over many trades is a habit worth changing." }));
  }

  function boot() {
    $("p-account").value = P.account; $("p-risk").value = P.riskPct;
    $("p-account").onchange = () => { P.account = num("p-account") ?? P.account; $("p-account").value = P.account; save(); again(); };
    $("p-risk").onchange = () => { P.riskPct = Math.min(num("p-risk") ?? P.riskPct, 10); $("p-risk").value = P.riskPct; save(); again(); };
    for (const k of ["stop", "target"]) { $(`p-${k}`).oninput = () => { P.strat = null; again(); }; $(`p-${k}-pick`).onclick = () => { P.pick = P.pick === k ? null : k; paint(); }; }
    $("p-enter").onclick = enter;
    $("p-replay").onclick = () => {
      if (replaying()) stopReplay();
      else if (P.full?.ts.length > 60) { P.cutKey = P.full.sym; P.cutTs = P.full.ts[Math.max(50, P.full.ts.length - 121)]; }
      again(); window.resetBigView?.();
    };
    $("p-next").onclick = () => step();
    $("p-play").onclick = () => { if (P.play) { clearInterval(P.play); P.play = null; } else startPlay(); paint(); };
    $("p-speed").onchange = () => { if (P.play) startPlay(); };
    $("p-goto-btn").onclick = goTo;
    $("p-goto").onkeydown = e => { if (e.key === "Enter") goTo(); };
    $("p-cut").oninput = e => { if (P.full) { P.cutTs = P.full.ts[+e.target.value]; again(); } };
  }
  // What the AI coach is shown: numbers already on this page, nothing more.
  function snapshot() {
    const d = P.d, m = P.m, p = P.plan; if (!d || !m) return null;
    const J = TD.journal(P.trades), rec = st => (st.signals ? `won ${st.win_rate}% of ${st.signals}, average ${sgn(st.avg_r)}` : "no past trades");
    const setup = x => ({ method: x.s.name, side: x.now.side, at: f(x.now.ref), stop: f(x.now.stop), target: f(x.now.target), why: x.now.note, record: rec(x.stats), tested: x.stats.signals >= 20 && x.stats.avg_r > 0 });
    return { chart: { sym: m.sym, tf: m.tf, session: m.session, replay: replaying(), price: f(d.live.price ?? d.bars.at(-1)[4]), marketOpen: d.isOpen !== false, ema20: f(d.ctx.ema20(d.bars.length - 1)), rsi: f(d.ctx.rsi(d.bars.length - 1)) },
      plan: p && { side: P.side > 0 ? "long" : "short", entry: f(p.entry), stop: f(p.stop), target: f(p.target), rr: p.rr, against: p.checks.filter(c => c.tone !== "ok").map(c => `${c.label}: ${c.text}`) },
      setupsHere: (P.picks || []).filter(x => x.now).slice(0, 4).map(setup),
      otherTickers: (P.scan?.rows || []).filter(r => r.best.now && r.sym !== m.sym).sort((a, b) => b.best.score - a.best.score).slice(0, 6).map(r => ({ sym: r.sym, ...setup(r.best) })),
      tickers: TDSessions.list[m.session].symbols,
      openTrades: P.trades.filter(t => t.r == null).map(t => ({ sym: t.sym, side: t.side > 0 ? "long" : "short", entry: f(t.entry), stop: f(t.stop), target: f(t.target) })),
      lastClosed: P.trades.filter(t => t.r != null).slice(-5).map(t => ({ id: t.id, sym: t.sym, side: t.side > 0 ? "long" : "short", result: `${t.reason} ${sgn(t.r)}`, against: (t.flags || []).map(x => FLAGS[x] || x) })),
      journal: { closed: J.n, wonPct: J.n ? Math.round(J.wins / J.n * 100) : null, avgR: J.n ? sgn(J.avgR) : null, habits: J.lessons.map(x => `${FLAGS[x.id]}: ${x.n} trades averaged ${sgn(x.avgR)} vs ${sgn(x.othersAvgR)} for the others`) } };
  }
  boot();
  window.TDPractice = { cut, update, click, snapshot, open: sym => P.m?.open(sym), redraw: () => again(),
    marks: () => (P.tjr?.r ? { levels: P.tjr.levels, szones: P.tjr.szones } : { levels: [], szones: [] }), // the TJR analyser's lines and zones
    enter() { settleLive(); P.timer ||= setInterval(settleLive, 60000); },
    leave() { clearInterval(P.timer); clearInterval(P.play); P.timer = P.play = null; } };
})();
