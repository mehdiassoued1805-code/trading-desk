// The Desk Terminal: every bot, every agent, the lessons, the evidence and the research on one screen.
// Reads /terminal.json from the live desk every 5 seconds. Paper and demo only: nothing here can place,
// change or close a trade; "Review now" only asks the agents to re-read the bots' records.
(() => {
  const $ = id => document.getElementById(id), el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const usd = v => (v == null || isNaN(v) ? "—" : `${v > 0 ? "▲ +" : v < 0 ? "▼ −" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const tone = v => (v > 0 ? "up" : v < 0 ? "down" : "muted");
  const sgn = (v, u = "") => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(Math.abs(v) < .1 && v ? 3 : 2)}${u}`);
  const hhmm = s => new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const KIND = { mt5: "MT5", paper: "PAPER", analyzer: "ANALYZER" };
  let D = null, tab = "ev", atab = "work", hold = false, openBot = null, motion = true;
  const feed = new Map(); // key -> { at, tag, text, cls }

  // ---- look --------------------------------------------------------------------------
  const sky = Cosmos.create({ gl: $("gl"), sky: $("sky") }), orbit = Orbit.create($("orbit"), { pick });
  let look = null;
  const apply = v => {
    look = v; const r = document.documentElement.style;
    r.setProperty("--accent-h", v.accentHue); r.setProperty("--glow", v.glow); r.setProperty("--glass-a", v.glassA); r.setProperty("--blur", `${v.blur}px`); r.setProperty("--border", v.border);
    r.setProperty("--radius", `${v.radius}px`); r.setProperty("--vignette", v.vignette); r.setProperty("--grain", v.grain); r.setProperty("--scan", v.scanlines); r.setProperty("--ambient", v.ambient);
    r.setProperty("--mono", v.mono === "system" ? "ui-monospace, Consolas, monospace" : `"${v.mono}", ui-monospace, Consolas, monospace`);
    document.documentElement.dataset.theme = v.theme; document.documentElement.dataset.palette = v.palette; document.documentElement.dataset.density = v.density;
    document.body.classList.toggle("textglow", !!v.textGlow); document.body.classList.toggle("flicker", !!v.flicker);
    sky.set(v); orbit.look(v);
  };
  Look.mount($("look-body"), apply);
  window.deskTerminal = { sky, orbit }; // for the browser console only

  // ---- views: every page of the old desk as a tab here, each loaded once and kept -----------
  const BOT_HOST = `${location.protocol}//${location.hostname}`;
  const PAGES = [["Desk"], ["day", "Start my day", "/app/day.html", "today's TJR checklist"], ["terminal", "Terminal"], ["trades", "Trades", "/trades"], ["hub", "Trading Hub", "/hub"], ["team", "Agents team", "/"], ["us", "US session", "/session?id=us"], ["europe", "Europe", "/session?id=europe"], ["asia", "Asia", "/session?id=asia"], ["details", "Tables & health", "/details"], ["chat", "Talk to AIs", "/chat"], ["crypto", "Crypto", "/crypto", "free public crypto feeds, read-only (type / for commands)"], ["futures", "Futures", "/futures", "CME futures from free delayed feeds, read-only (type / for commands)"],
    ["Old app"], ["desk", "Desk", "/app/#desk"], ["charts", "Chart analysis", "/app/#analysis"], ["practice", "My practice", "/app/#practice"], ["tjr", "TJR guide", "/app/tjr-guide.html"], ["guide", "Guide", "/app/guide.html"],
    ["Bots"], ["copy", "Copy Bot", `${BOT_HOST}:8125/`, "its own server on port 8125: blank means it is off"]];
  const page = id => PAGES.find(p => p[0] === id && p.length > 1);
  const frames = new Map();
  let view = "terminal";
  function show(id, push = true) {
    const p = page(id) || page("terminal"); view = p[0]; document.body.dataset.view = view;
    for (const b of $("views").querySelectorAll("button")) if (b.dataset.view === view) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    orbit.pause(!motion || view !== "terminal");
    if (push && location.hash.slice(1) !== (view === "terminal" ? "" : view)) history.replaceState(null, "", view === "terminal" ? location.pathname : `#${view}`);
    if (view === "terminal") return;
    $("page-name").textContent = p[1]; $("page-note").textContent = p[3] || "the old desk page, live";
    if (!frames.has(view)) { const f = el("iframe"); f.title = p[1]; f.src = p[2]; f.loading = "eager"; f.allow = "microphone; autoplay"; $("pages").firstElementChild.append(f); frames.set(view, f); }
    for (const [k, f] of frames) f.classList.toggle("on", k === view);
  }
  $("views").replaceChildren(...PAGES.flatMap((p, i) => p.length === 1 ? [...(i ? [el("span", "sep")] : []), el("small", null, p[0])] : [(() => { const b = el("button", null, p[1]); b.dataset.view = p[0]; b.onclick = () => show(p[0]); return b; })()]));
  $("page-reload").onclick = () => { const f = frames.get(view); if (f) f.src = page(view)[2]; };
  addEventListener("hashchange", () => show(location.hash.slice(1) || "terminal", false));
  // Start my day's Go buttons open a page in its own tab here (src may carry ?symbol=&tf=).
  window.deskTerminal.open = (id, src) => { show(id); const f = frames.get(id); if (src && f) f.src = src; };
  const PAGE_OF = { desk: "hub", copy: "copy", alerts: "charts", hand: "practice" }; // a bot's own page, where it has one

  // ---- panels ------------------------------------------------------------------------
  function fleet() {
    const list = D.bots?.bots || [];
    $("fleet-n").textContent = `${list.filter(b => b.up).length}/${list.length} running`;
    $("fleet").replaceChildren(...list.map(b => {
      const row = el("div", "bot"); row.tabIndex = 0; row.setAttribute("role", "listitem"); row.onclick = row.onkeydown = e => { if (e.type === "click" || e.key === "Enter") pick({ bot: b.id }); };
      const name = el("div"); name.append(el("b", null, b.name), el("span", "kind", KIND[b.kind] || ""));
      const v = b.all?.verdict || "", pill = el("span", `pill ${/failing/.test(v) ? "failing" : /promising/.test(v) ? "promising" : ""}`, v || "—");
      // The first thing to read: what the bot has made or lost so far (money, or the mean a trade where it keeps none).
      const A = b.all || {}, res = !A.n ? "no trades yet" : A.money ? usd(A.money) : A.mean ? `${A.mean > 0 ? "+" : ""}${A.mean}${b.unit === "R" ? "R" : "%"} a trade` : "see the Scoreboard";
      const meta = el("div", "meta"); meta.append(el("span", `num res ${A.n ? tone(A.money || A.mean) : "faint"}`, res), el("span", "num faint", `${A.n || 0} trade${A.n === 1 ? "" : "s"}`));
      if (b.today) meta.append(el("span", `num ${tone(b.today)}`, `today ${usd(b.today)}`));
      const ticks = el("span", "ticks"); ticks.setAttribute("aria-label", "last results, newest right");
      for (const t of [...(b.last || [])].reverse()) ticks.append(el("i", (t.money ?? t.pct ?? 0) > 0 ? "u" : "d")); meta.append(ticks);
      const dot = el("span", `dot ${b.up ? "on" : ""}`); dot.setAttribute("aria-label", b.up ? "running" : "down");
      row.append(dot, name, pill, el("div", "line", b.line || ""), meta);
      return row;
    }));
  }
  // The agents' work queue (scripts/desk-work.js) and the Risk Manager's desk-wide view (scripts/lib/deskrisk.js).
  const pct = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(1)}%`;
  function task(t, more = 2) {
    const d = el("div", "task"), h = el("div"); h.append(el("small", null, t.owner + (t.model ? ` · ${t.model.replace("claude-", "")}` : "")), el("b", null, t.title)); d.append(h);
    for (const x of t.findings?.length ? t.findings.slice(0, more) : [{ text: t.summary }]) d.append(el("p", x.significant ? "sig" : null, `${x.significant ? "● " : ""}${x.text || ""}`));
    return d;
  }
  function work() {
    const W = D.work; if (!W) return [el("p", "faint", "The agents' first working hour has not run yet.")];
    const m = W.metrics, ev = el("div", "ev six");
    for (const [k, v] of [["Investigations", m.investigations], ["Mistakes found", m.mistakesFound], ["Lessons validated", m.lessonsValidated], ["Claims refuted", m.lessonsRefuted], ["Risk resolved", m.problemsResolved], ["Repeats avoided", m.repeatsAvoided + m.knownFailuresAvoided]]) { const c = el("div"); c.append(el("label", null, k), el("span", null, v ?? 0)); ev.append(c); }
    const out = [ev], M = W.models;
    if (M) out.push(el("p", M.on ? "muted" : "faint", M.on ? `Models on (${M.provider}) · ${M.calls}/${M.capCalls} calls, $${M.spent.toFixed(2)} of $${M.cap.toFixed(2)} today · ${m.modelOpinions || 0} opinions, ${m.unverifiedNumbers || 0} unverified numbers · ${Object.entries(M.routes).map(([k, r]) => `${k}: ${String(r.model).replace("claude-", "")}`).join(" · ")}` : `Models off (${M.why}): the agents run on their fixed rules.`));
    if (W.last) out.push(el("p", "faint", `Last cycle ${new Date(W.last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: ${W.last.done} answered, ${W.last.added} new, ${W.last.stillOpen} still open. Only what changed becomes work.`));
    out.push(el("div", "sub", `Open · ${W.open.length}`), ...(W.open.length ? W.open.slice(0, 8).map(t => task(t, 1)) : [el("p", "faint", "Nothing open.")]));
    out.push(el("div", "sub", `Proposals waiting for your yes · ${W.proposals.length}`), ...(W.proposals.length ? W.proposals.map(p => { const d = el("div", "task"); d.append(el("b", null, p.hypothesis), el("p", null, p.rule)); return d; })
      : [el("p", "faint", "None. A proposal needs a finding a second agent confirmed on unseen trades, and no failed test like it in the registry.")]));
    out.push(el("div", "sub", "Latest answers"), ...W.done.slice(0, 10).map(t => task(t)));
    return out;
  }
  function risk() {
    const R = D.risk; if (!R) return [el("p", "faint", "The Risk Manager has not read the demos yet.")];
    const head = el("p"); head.append(el("span", `lvl ${R.level}`, R.level), document.createTextNode(` ${R.halt?.on ? `New desk orders stopped until ${R.halt.until.slice(11, 16)} UTC.` : "Every bot and both demos, read every 30 s."}`));
    const t = el("table"); t.innerHTML = "<tr><th>Demo</th><th>Day</th><th>At stops</th><th>Margin</th><th>Algo</th></tr>";
    for (const [k, a] of Object.entries(R.accounts || {})) { const r = t.insertRow(); for (const v of [k, pct(a.day), `${(a.open * 100).toFixed(1)}%`, a.marginLevel ? `${Math.round(a.marginLevel)}%` : "—", a.algo == null ? "—" : a.algo ? "on" : "OFF"]) r.insertCell().textContent = v; }
    const out = [head, t, el("div", "sub", `Checks · ${R.checks.length}`)];
    out.push(...(R.checks.length ? R.checks.map(c => { const d = el("div", "check"); d.append(el("span", `lvl ${c.level}`, c.level), el("span", null, c.text)); return d; }) : [el("p", "faint", "Nothing to report.")]));
    if (R.buckets?.length) out.push(el("div", "sub", "Open risk by bet"), ...R.buckets.slice(0, 6).map(x => { const d = el("div", "check"); d.append(el("span", "num faint", `${(x.share * 100).toFixed(1)}%`), el("span", null, `${x.side} ${x.bucket}: ${x.positions.join(", ")}`)); return d; }));
    out.push(el("p", "note", "Only a halt has teeth: it stops new desk orders on the main demo for the day. It never closes a trade or touches the robots you attach."));
    return out;
  }
  function agents() {
    const S = D.safety || {}; $("safety").textContent = S.halted ? `SAFETY HALT · ${S.reason}` : "safety clear";
    for (const b of document.querySelectorAll("[data-atab]")) b.setAttribute("aria-pressed", b.dataset.atab === atab);
    if (atab === "work") return $("agents").replaceChildren(...work());
    if (atab === "risk") return $("agents").replaceChildren(...risk());
    const review = D.memory ? Object.values(D.memory) : [], worst = review.filter(b => b.stats?.n).sort((a, b) => (a.stats.money ?? 0) - (b.stats.money ?? 0))[0];
    const extra = [{ name: "Researcher", role: "research inbox · ideas", detail: `${D.research?.fresh ?? 0} new papers today · ${D.research?.ideas?.length || 0} ideas in the pipeline` },
      { name: "Council", role: "votes on paper books", detail: D.council?.last ? `${D.council.last.date}: ${D.council.last.motions.length} motions, ${D.council.last.motions.filter(m => m.passed).length} passed` : "no meeting yet" },
      { name: "Bot review", role: "Coach · Risk · Head Trader · Regime", detail: worst ? `Costliest bot: ${worst.name} ${usd(worst.stats.money)} · its top mistake: ${worst.top || "none"}` : "first review pending" }];
    $("agents").replaceChildren(...[...(D.agents || []), ...extra].map(a => { const d = el("div", "agent"); const h = el("div"); h.append(el("b", null, a.name), el("small", null, a.role || "")); d.append(h, el("p", null, a.detail || "")); return d; }));
  }
  function lessons() {
    const rows = Object.values(D.memory || {}).filter(b => b.stats?.n);
    const n = rows.reduce((s, b) => s + (b.lessons?.length || 0), 0); $("lessons-n").textContent = `${n} held in both halves`;
    $("lessons").replaceChildren(...rows.sort((a, b) => (b.lessons?.length || 0) - (a.lessons?.length || 0) || (a.stats.money ?? 0) - (b.stats.money ?? 0)).map(b => {
      const d = el("div", "lesson"); d.append(el("b", null, b.name), document.createTextNode(` · ${b.top ? `top mistake: ${b.top}` : "no losses yet"}`));
      for (const l of (b.lessons || []).slice(0, 2)) d.append(el("div", null, `→ ${l.text}`));
      if (b.walk?.fixedAvg != null) d.append(el("div", "faint", `walk-forward: ${b.walk.verdict}`));
      return d;
    }));
  }
  function evidence() {
    for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-pressed", b.dataset.tab === tab);
    const box = $("ev"), M = D.bots?.month;
    if (tab === "ev") {
      const sb = D.evidence || {}, ev = el("div", "ev");
      for (const [k, v] of [["Trials", sb.trials], ["Pass", sb.pass], ["Fail", sb.fail]]) { const c = el("div"); c.append(el("label", null, k), el("span", null, v ?? "—")); ev.append(c); }
      const rows = (D.bots?.bots || []).filter(b => b.kind !== "analyzer" && b.id !== "desk").map(b => {
        const r = el("div", "mrow"), bar = el("div", "bar"), i = el("i"); i.style.width = `${Math.min(100, (b.month?.n || 0))}%`; bar.append(i);
        r.append(el("span", null, b.name), bar, el("span", "num faint", `${b.month?.n || 0}/100`)); r.title = `${b.month?.verdict} · ${sgn(b.month?.mean, b.unit)} a trade`; r.classList.toggle("dead", b.all?.verdict === "failing"); return r;
      });
      box.replaceChildren(ev, el("div", "faint", `Month ${M?.from} → ${M?.to}: trades this month toward the 100 a verdict needs.`), ...rows,
        el("p", "note", "One month checks that each bot runs, fills and pays the costs its backtest assumed. It cannot prove an edge: at +0.1R a trade that takes about 400 trades."));
    } else if (tab === "ideas") {
      const ideas = D.research?.ideas || [];
      box.replaceChildren(...(ideas.length ? ideas.map(i => { const d = el("div", "paper"); d.append(el("b", null, i.title), el("small", null, `${i.status} · ${i.source}`), el("div", "muted", i.why)); return d; }) : [el("p", "faint", "No ideas yet.")]));
    } else {
      const papers = D.research?.inbox || [];
      box.replaceChildren(...papers.map(p => { const d = el("div", "paper"), a = el("a", null, p.title); a.href = p.link; a.target = "_blank"; a.rel = "noopener"; d.append(a, el("small", null, `${p.published} · ${p.tags.join(", ") || "untagged"}${p.bots.length ? ` · ${p.bots.join(", ")}` : ""}`)); return d; }));
    }
  }
  function activity() {
    for (const x of D.decisions || []) feed.set(`d:${x.id}`, { at: Date.parse(`${x.id.slice(0, 10)}T00:00:00Z`) / 1000 + (x.time ? +x.time.slice(0, 2) * 3600 + +x.time.slice(3, 5) * 60 : 0), tag: x.account?.split(" · ")[0] || "desk", text: `${x.symbol} ${x.direction || ""} · ${x.entry != null ? `filled at ${x.entry}${x.pnlEur != null ? `, ${x.pnlEur >= 0 ? "+" : "−"}€${Math.abs(x.pnlEur).toFixed(2)}` : ""}` : x.reason || x.status}`, cls: "" });
    for (const b of D.bots?.bots || []) for (const t of b.last || []) feed.set(`t:${b.id}:${t.out}:${t.sym}`, { at: t.out, tag: b.name, text: `${t.sym} ${t.side > 0 ? "long" : "short"} closed ${t.money != null ? usd(t.money) : sgn(t.pct, "%")}${t.exit ? ` · ${t.exit}` : ""}`, cls: "t-trade" });
    for (const p of (D.research?.inbox || []).slice(0, 5)) feed.set(`p:${p.id}`, { at: Date.parse(p.published) / 1000, tag: "Researcher", text: `new paper: ${p.title}`, cls: "t-research" });
    for (const t of D.work?.done || []) feed.set(`w:${t.id}`, { at: t.at / 1000, tag: t.owner, text: t.summary, cls: /Research/.test(t.owner) ? "t-research" : "t-lesson" });
    for (const c of (D.risk?.checks || []).filter(c => c.level === "alert" || c.level === "halt")) feed.set(`r:${c.id}`, { at: Date.parse(D.risk.at) / 1000, tag: "Risk Manager", text: `${c.level.toUpperCase()} · ${c.text}`, cls: "t-trade" });
    for (const m of D.council?.last?.motions || []) feed.set(`c:${D.council.last.date}:${m.text}`, { at: Date.parse(D.council.last.date) / 1000 + 86000, tag: "Council", text: `${m.text}: ${m.passed ? "passed" : "not passed"} ${m.yes}-${m.no}`, cls: "t-lesson" });
    for (const c of D.ai || []) feed.set(`a:${c.at}:${c.provider}:${c.model}`, { at: Date.parse(c.at) / 1000, tag: `${c.provider} AI`, cls: c.ok ? "t-ai" : "t-trade",
      text: `${c.agent || "?"} asked ${c.model} (${c.route}) · ${c.ok ? `answered in ${(c.ms / 1000).toFixed(1)}s, ${c.inTok ?? 0}→${c.outTok ?? 0} tokens${c.said ? `: ${c.said.replace(/\s+/g, " ").slice(0, 120)}` : ""}` : `FAILED: ${String(c.why || "no answer").slice(0, 120)}`}` });
    for (const e of D.ff || []) feed.set(`f:${e.ts}:${e.country}:${e.title}`, { at: e.ts, tag: "Forex Factory", cls: e.impact === "High" ? "t-trade" : "t-research",
      text: `${e.country} ${e.impact.toLowerCase()} impact · ${e.title}${e.forecast ? ` · forecast ${e.forecast}` : ""}${e.previous ? `, previous ${e.previous}` : ""}${e.ts > Date.now() / 1000 ? " · coming up" : ""}` });
    for (const t of D.capitol?.trades || []) feed.set(`k:${t.url}:${t.ticker}:${t.date}:${t.side}:${t.amount}`, { at: Date.parse(t.seen || `${t.filed}T12:00:00Z`) / 1000, tag: "Capitol Watch", cls: "t-lesson",
      text: `${t.name.replace(/^Hon\. /, "")} (${t.district}${t.owner !== "self" ? `, ${t.owner}` : ""}) ${t.side === "purchase" ? "BOUGHT" : /sale/.test(t.side) ? "SOLD" : t.side} ${t.ticker}${t.option ? ` ${t.option.kind}s $${t.option.strike} strike ${t.option.expires}` : ""} · ${t.amount} · traded ${t.date}, filed ${t.filed}` });
    if (hold) return;
    const rows = [...feed.values()].sort((a, b) => b.at - a.at).slice(0, 60), box = $("feed"), had = box.childElementCount;
    box.replaceChildren(...rows.map((r, i) => { const d = el("div"); if (had) d.style.animation = "none"; d.append(el("time", null, isFinite(r.at) ? hhmm(r.at) : "--:--"), el("span", `tag ${r.cls}`, r.tag), el("span", null, r.text)); d.title = r.text; return d; }));
  }
  function header() {
    const a = D.bots?.accounts || {}, show = (id, x) => { $(id).textContent = x?.balance != null ? `$${x.balance.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "closed"; $(id).title = x?.error || `equity $${x?.equity}`; };
    show("acc-main", a.main); show("acc-gold", a.gold);
    const R = D.risk; $("risk-lvl").textContent = R ? `${R.level}${R.checks.length ? ` · ${R.checks.length}` : ""}` : "—"; $("risk-lvl").className = `lvl ${R?.level || ""}`; $("risk-lvl").title = R ? R.checks.map(c => c.text).join("\n") || "Nothing to report" : "";
    const E = D.evidence; if (E) { $("h-tried").textContent = (E.trials ?? 0).toLocaleString("en-US"); $("h-pass").textContent = E.pass ?? 0; $("h-pass").className = `num ${E.pass ? "up" : "down"}`; }
    const W = D.work; $("work-n").textContent = W ? `${W.open.length} open · ${W.metrics.investigations} done` : "—";
    const M = D.bots?.month; if (M) { const from = Date.parse(M.from), to = Date.parse(M.to), f = Math.max(0, Math.min(1, (Date.now() - from) / (to - from))), day = Math.max(0, Math.ceil((Date.now() - from) / 864e5));
      $("month").textContent = Date.now() < from ? "starts soon" : f >= 1 ? "finished" : `day ${day} of ${Math.round((to - from) / 864e5)}`; $("month-bar").style.width = `${f * 100}%`; }
  }

  // ---- bot detail drawer -----------------------------------------------------------
  function pick(x) {
    if (x.agent) { toast((D.agents || []).find(a => a.id === x.agent)?.detail || "This agent reviews every bot; see Agents."); return; }
    openBot = x.bot; drawer(); $("drawer").classList.add("open"); $("d-x").focus();
  }
  function drawer() {
    const b = (D.bots?.bots || []).find(z => z.id === openBot), m = D.memory?.[openBot]; if (!b) return;
    $("d-name").textContent = b.name;
    const body = [el("p", "muted", `${b.where} · ${b.about}`), el("p", null, `${b.up ? "● running" : "○ down"} · ${b.line || ""}`)];
    const t = el("table"); t.innerHTML = "<tr><th></th><th>Trades</th><th>Per trade</th><th>t</th><th>Won</th><th>Money</th></tr>";
    for (const [k, s] of [["All", b.all], ["This month", b.month]]) { const r = t.insertRow(); r.insertCell().textContent = k; for (const v of [s.n, sgn(s.mean, b.unit), s.t, `${s.win}%`, usd(s.money)]) { const c = r.insertCell(); c.className = "n"; c.textContent = v; } }
    body.push(el("h4", null, "Record"), t, el("p", "faint", `Verdict: ${b.all.verdict}${b.trial ? ` · trial ${b.trial}` : ""}`));
    if (b.positions?.length) { const p = el("table"); p.innerHTML = "<tr><th>Open</th><th>Side</th><th>Lots</th><th>P&L</th></tr>"; for (const x of b.positions) { const r = p.insertRow(); for (const v of [x.sym, x.side > 0 ? "long" : "short", x.volume, usd(x.profit)]) r.insertCell().textContent = v; } body.push(el("h4", null, "Open now"), p); }
    if (m) {
      const says = el("div", "says"); for (const [a, s] of Object.entries(m.agents || {})) { const p = el("p"); p.append(el("b", null, `${a}: `), document.createTextNode(s.replace(/\[\[|\]\]/g, ""))); says.append(p); }
      body.push(el("h4", null, "What the agents say"), says);
      if (m.mistakes?.length) { const mt = el("table"); mt.innerHTML = "<tr><th>Mistake</th><th>Kind</th><th>Trades</th><th>Money</th></tr>"; for (const x of m.mistakes) { const r = mt.insertRow(); for (const v of [x.type, x.class, x.n, usd(x.money)]) r.insertCell().textContent = v; } body.push(el("h4", null, "Mistakes"), mt); }
      body.push(el("h4", null, "Lessons"), ...(m.lessons?.length ? m.lessons.map(l => el("p", "muted", `→ ${l.text}`)) : [el("p", "faint", "None yet: a lesson needs 60+ trades and a condition that lost in both halves.")]), el("p", "faint", `Walk-forward: ${m.walk?.verdict}`));
    }
    const lt = el("table"); lt.innerHTML = "<tr><th>Closed</th><th>Market</th><th>Result</th><th>Exit</th></tr>";
    for (const x of b.last || []) { const r = lt.insertRow(); for (const v of [new Date(x.out * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }), `${x.sym} ${x.side > 0 ? "long" : "short"}`, x.money != null ? usd(x.money) : sgn(x.pct, "%"), x.exit || ""]) r.insertCell().textContent = v; }
    const vault = el("a", "btn", "Open its note in Obsidian"); vault.href = `obsidian://open?vault=agents&file=${encodeURIComponent(`Trading Desk/Bots/${b.name}`)}`;
    body.push(el("h4", null, "Last trades"), lt, el("p", null, ""), vault);
    if (PAGE_OF[b.id]) { const go = el("button", null, `Open ${page(PAGE_OF[b.id])[1]}`); go.style.marginLeft = "8px"; go.onclick = () => { $("drawer").classList.remove("open"); openBot = null; show(PAGE_OF[b.id]); }; body.push(go); }
    $("d-body").replaceChildren(...body);
  }
  $("d-x").onclick = () => { $("drawer").classList.remove("open"); openBot = null; };
  $("l-x").onclick = () => $("look").classList.remove("open");
  $("b-look").onclick = () => $("look").classList.toggle("open");
  addEventListener("keydown", e => { if (e.key === "Escape") { $("drawer").classList.remove("open"); $("look").classList.remove("open"); openBot = null; } });
  for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => { tab = b.dataset.tab; if (D) evidence(); };
  for (const b of document.querySelectorAll("[data-atab]")) b.onclick = () => { atab = b.dataset.atab; if (D) agents(); };
  $("risk-lvl").onclick = $("risk-lvl").onkeydown = e => { if (e.type === "click" || e.key === "Enter") { atab = "risk"; if (D) agents(); } };
  $("b-hold").onclick = () => { hold = !hold; $("b-hold").setAttribute("aria-pressed", hold); $("b-hold").textContent = hold ? "Held" : "Hold"; if (!hold && D) activity(); };
  $("b-pause").onclick = () => { motion = !motion; sky.pause(!motion); orbit.pause(!motion || view !== "terminal"); $("b-pause").setAttribute("aria-pressed", !motion); $("b-pause").textContent = motion ? "Pause motion" : "Resume motion"; };
  $("b-review").onclick = async () => {
    if (look?.warpOnReview && motion) sky.warp();
    try { const r = await (await fetch("/terminal/review", { method: "POST" })).json(); toast(r.started ? "The agents are reviewing every bot. New notes in about a minute." : r.reason); } catch { toast("The desk did not answer."); }
  };
  function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 4200); }

  async function poll() {
    try { D = await (await fetch("/terminal.json", { cache: "no-store" })).json(); }
    catch { $("fleet-n").textContent = "desk not answering"; return; }
    header(); fleet(); agents(); lessons(); evidence(); activity(); orbit.update(D); if (openBot) drawer();
  }
  setInterval(() => { $("utc").textContent = new Date().toISOString().slice(11, 16); }, 1000);
  // The first page each time the app starts is the Start my day checklist; reloads after that stay on the Terminal.
  const first = !sessionStorage.getItem("td.dayShown"); sessionStorage.setItem("td.dayShown", "1");
  show(location.hash.slice(1) || (first ? "day" : "terminal"), false);
  poll(); setInterval(poll, 5000);
})();
