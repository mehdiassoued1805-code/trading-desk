// Home page: the forward lab (scripts/forward-lab.js). Each experiment kept running on new
// days, the desk's live books beside them, and what the learner made of every closed trade.
// Reads lab.json, written once a day by the desk's daily run. Simulated paper trades only.
(function () {
  const box = document.getElementById("home-lab"); if (!box) return;
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === "class") n.className = v; else if (k === "text") n.textContent = v; else n.setAttribute(k, v); } n.append(...kids.flat().filter(k => k != null)); return n; };
  const sgn = r => (r == null ? "—" : `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`), tone = r => (r > 0 ? "pos" : r < 0 ? "neg" : "");
  const GATE = { PASS: "PASS", FAIL: "FAIL", COLLECTING: "collecting" };

  function paint(s) {
    const lab = s.books.filter(b => b.kind === "lab"), live = s.books.filter(b => b.kind === "live"), rows = [];
    for (const b of s.books) {
      if (!b.n) { rows.push(el("tr", {}, el("td", { class: "wrap", text: b.name }), el("td", { colspan: 6, class: "empty", text: `No trades yet: waiting for the first finished session after ${s.start}.` }))); continue; }
      b.rows.forEach((r, i) => rows.push(el("tr", {}, el("td", { class: "wrap", text: i ? "" : b.name }), el("td", { text: r.setup }), el("td", { class: "mono", text: `${r.n} · ${r.days} d` }), el("td", { class: "mono", text: `${r.winRate}%` }),
        el("td", { class: `mono ${tone(r.mean)}`, title: `${sgn(r.grossMean)} before costs, t ${r.t ?? "—"}`, text: sgn(r.mean) }), el("td", { text: GATE[r.status] + (r.needed ? ` · ${r.needed > 99999 ? "100,000+" : r.needed} more` : "") }),
        el("td", { class: "wrap", text: r.losers ? `${r.losers.never} of ${r.losers.n} losers never worked, ${r.losers.reversed} worked then reversed` : "" }))));
    }
    const learned = s.books.filter(b => b.n).map(b => el("div", { class: "read-row", style: "grid-template-columns:128px 1fr" }, el("span", { class: `pill ${b.learn.helps ? "ok" : "idle"}`, text: b.id }),
      el("span", {}, `Fixed size ${sgn(b.learn.fixed)}, learned size ${sgn(b.learn.learned)} (${b.learn.resized} trades resized): ${b.learn.helps ? "learning helped." : "not shown to help yet."} `,
        b.learn.lessons.length ? `In force: ${b.learn.lessons.map(l => `${l.trait} ${l.x}x (${sgn(l.first.avg_r)} on ${l.first.signals}, then ${sgn(l.second.avg_r)} on ${l.second.signals})`).join("; ")}.` : "No lesson in force yet.")));
    // The learner agent: its result beside fixed size, and what it will do on the next trade of each kind.
    const agent = s.books.filter(b => b.n && b.agent).map(b => { const acts = b.agent.policy.filter(p => p.x !== 1); return el("div", { class: "read-row", style: "grid-template-columns:128px 1fr" }, el("span", { class: `pill ${b.agent.helps ? "ok" : "idle"}`, text: b.id }),
      el("span", {}, `Fixed size ${sgn(b.agent.fixed)}, agent's size ${sgn(b.agent.learned)} (${b.agent.resized} trades resized): ${b.agent.helps ? "the agent helped." : "not shown to help yet."} ${b.kind === "live" ? `Live: ${b.sizedLive} closed trade${b.sizedLive === 1 ? "" : "s"} entered at its size so far. ` : ""}`,
        acts.length ? `Next trade: ${acts.map(p => `${p.state} at ${p.x}x (worth ${sgn(p.q)} over ${p.n} trades)`).join("; ")}.` : `Next trade: normal size everywhere (${b.agent.policy.length} states with 8+ trades, none clearly good or bad).`)); });
    box.replaceChildren(
      el("p", { class: "hint", text: `Every experiment keeps trading on paper on new days (${lab.length} lab books, sessions after ${s.start}), next to the desk's ${live.length} live books. A recorded trade is never changed. Updated ${new Date(s.generated).toLocaleString()} by the daily run.` }),
      el("div", { class: "tbl-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, ["Book", "Setup", "Trades", "Wins", "Net per trade", "Gate", "Why the losers lost"].map(t => el("th", { text: t })))), el("tbody", {}, rows))),
      el("h3", { class: "agent-role", text: "Learner agent · Q-learning, one lesson from every closed trade" }), ...agent,
      el("p", { class: "hint", text: "The agent keeps one value for each kind of trade (method, side, time of day or zone type). Every closed trade moves that value a tenth of the way to its result, so recent trades count more. With 8+ trades, a kind worth −0.15R or less trades at half size and +0.15R or more at 1.5x. Each trade is advised only from trades that closed before it." }),
      el("h3", { class: "agent-role", text: "Coach · what it learned from its trades" }), ...learned,
      el("p", { class: "hint", text: "Learning: after each day, a trait (method, side, zone type, market, time of day) that lost on both halves of the book's earlier days trades at half size, and one that won on both at 1.5x. The lab only counts that as an improvement when the learned book beats the fixed-size one beyond chance. Live books are not resized by this: it is measured beside them. Full tables: Obsidian, Forward Lab." }));
  }
  // The agents' council (scripts/council.js): what is in force by its decision, and the last meeting's votes.
  function council(s) {
    const root = document.getElementById("home-council"); if (!root) return;
    const force = [...Object.entries(s.suspended).flatMap(([region, l]) => l.map(x => `${x.setup} suspended in ${region} since ${x.since}`)), ...Object.entries(s.agentOff).map(([b, x]) => `learner agent off in ${b} since ${x.since}`)], m = s.meetings.at(-1);
    root.replaceChildren(...[
      el("p", { class: "hint", text: "After each daily run the agents vote on the evidence, each by its own fixed rule, and apply what passes without asking you. They can suspend a losing setup or switch the learner agent off in a book. They cannot raise a limit, lift a suspension, or touch the four official accounts." }),
      el("p", { class: "verdict", text: force.length ? `In force by council decision: ${force.join("; ")}.` : "Nothing is in force by council decision yet." }),
      el("h3", { class: "agent-role", text: m ? `Meeting of ${m.date}` : "No meeting yet" }),
      ...(m ? (m.motions.length ? m.motions.map(x => el("div", { class: "read-row", style: "grid-template-columns:128px 1fr" }, el("span", { class: `pill ${x.passed ? "ok" : "idle"}`, text: x.passed ? `passed ${x.yes}-${x.no}` : `not passed ${x.yes}-${x.no}` }),
        el("span", {}, el("strong", { text: x.text + ". " }), x.votes.map(v => `${v.who} (${v.vote}): ${v.say}`).join(" ")))) : [el("p", { class: "empty", text: "Nothing to decide: no row met the bar for a motion." })]) : []),
      m?.promote?.length ? el("p", { class: "verdict changed", text: `Passed the gate, waiting to be built into a live book: ${m.promote.join("; ")}.` }) : null].filter(Boolean));
  }
  fetch("council.json", { cache: "no-store" }).then(r => (r.ok ? r.json() : null)).then(s => s && council(s)).catch(() => {});
  fetch("lab.json", { cache: "no-store" }).then(r => (r.ok ? r.json() : null)).then(s => (s ? paint(s) : box.replaceChildren(el("p", { class: "empty", text: "The forward lab has not run yet (node scripts/forward-lab.js)." })))).catch(() => {});
})();
