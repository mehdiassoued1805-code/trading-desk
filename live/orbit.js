// The constellation: the desk's agents in the middle (the Head Trader at the centre), every bot on the
// outer ring, and a line from each bot to the agents that review it. A pulse runs along a line when
// something real happens: a bot closes a trade (to the Coach and the Risk Manager), a lesson is learned
// (Coach to Researcher to Council), or the desk records a decision (along the agents' chain).
//   Orbit.create(canvas, { pick }) -> { update(data), look(params), pause(on) }
(function () {
  const AGENTS = [["head", "Head Trader"], ["regime", "Market Regime"], ["scanner", "ATLAS"], ["news", "News"], ["wire", "Wire"], ["timemachine", "Time Machine"],
    ["timer", "Entry"], ["exit", "Exit"], ["risk", "HYDRA · Risk"], ["coach", "Coach"], ["researcher", "Researcher"], ["council", "Council"]];
  const REVIEW = { "Coach": "coach", "Risk Manager": "risk", "Head Trader": "head", "Market Regime": "regime", "Researcher": "researcher", "Council": "council" };
  const ROUTE = ["regime", "scanner", "news", "timer", "exit", "risk", "head", "coach"];
  const smooth = f => f * f * (3 - 2 * f);

  function create(canvas, { pick }) {
    const g = canvas.getContext("2d"), N = {}, pulses = [], seen = { n: {}, lessons: {}, dec: new Set() };
    let W = 0, H = 0, L = { accentHue: 190, glow: .6, orbit: .5, pulses: true, speed: 1 }, bots = [], hover = null, paused = false, first = true, last = performance.now(), turn = 0;
    for (const [id, name] of AGENTS) N[id] = { id, name, kind: "agent", x: 0, y: 0, glow: 0, hv: 0 };
    const resize = () => { const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2); W = Math.max(1, r.width); H = Math.max(1, r.height); canvas.width = W * dpr; canvas.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); };
    new ResizeObserver(resize).observe(canvas); resize();
    const acc = (a = 1, l = 65) => `hsla(${L.accentHue},90%,${l}%,${a})`;
    const up = getComputedStyle(document.documentElement);
    const col = k => up.getPropertyValue(k).trim() || "#fff";

    function place() {
      const cx = W / 2, cy = H / 2, rx = Math.min(W * .21, 260), ry = Math.min(H * .22, 150), ring = AGENTS.slice(1);
      Object.assign(N.head, { x: cx, y: cy });
      ring.forEach(([id], k) => { const a = k / ring.length * 6.283 + turn * .6 - 1.57; Object.assign(N[id], { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry }); });
      const ox = Math.min(W * .44, 560), oy = Math.min(H * .42, 300);
      bots.forEach((b, k) => { const n = N["bot:" + b.id], a = k / bots.length * 6.283 - turn * .35 - 1.2; Object.assign(n, { x: cx + Math.cos(a) * ox, y: cy + Math.sin(a) * oy }); });
    }
    function send(path, color, text) { if (!L.pulses || paused) return; if (pulses.length < 24) pulses.push({ path, color, text, k: 0, f: 0 }); }
    function glowDot(x, y, r, c) { const gr = g.createRadialGradient(x, y, 0, x, y, r * (2.4 + L.glow * 2)); gr.addColorStop(0, "rgba(255,255,255,.95)"); gr.addColorStop(.25, c.replace(/[\d.]+\)$/, ".55)")); gr.addColorStop(1, c.replace(/[\d.]+\)$/, "0)")); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r * (2.4 + L.glow * 2), 0, 6.3); g.fill(); }

    function draw(now) {
      if (paused) return;
      requestAnimationFrame(draw);
      if (document.hidden) return;
      const dt = Math.min(.05, (now - last) / 1000); last = now; turn += dt * .02 * L.orbit * L.speed;
      place(); g.clearRect(0, 0, W, H);
      const settle = 1 - Math.exp(-dt * 12);
      for (const n of Object.values(N)) { n.hv += ((n === hover ? 1 : 0) - n.hv) * settle; n.glow = Math.max(0, n.glow - dt * .7); }
      // review lines: every bot to its reviewers, brighter when hovered or busy
      for (const b of bots) {
        const n = N["bot:" + b.id], hot = n.hv + n.glow;
        for (const r of Object.values(REVIEW)) { const a = N[r]; g.strokeStyle = acc(.05 + hot * .25, 70); g.lineWidth = .7 + hot; g.beginPath(); g.moveTo(n.x, n.y); g.quadraticCurveTo((n.x + a.x) / 2 + (a.y - n.y) * .08, (n.y + a.y) / 2 - (a.x - n.x) * .08, a.x, a.y); g.stroke(); }
      }
      g.setLineDash([2, 7]); g.strokeStyle = acc(.14, 75); g.lineWidth = 1;
      for (let i = 0; i < ROUTE.length - 1; i++) { const a = N[ROUTE[i]], b = N[ROUTE[i + 1]]; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
      g.setLineDash([]);
      for (const p of pulses) {
        p.f += dt / (.75 / Math.max(.3, L.speed));
        const a = N[p.path[p.k]], b = N[p.path[p.k + 1]]; if (!a || !b) { p.k = p.path.length; continue; }
        const f = smooth(Math.min(1, p.f)), f0 = smooth(Math.max(0, Math.min(1, p.f) - .3)), x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f, x0 = a.x + (b.x - a.x) * f0, y0 = a.y + (b.y - a.y) * f0;
        const tail = g.createLinearGradient(x0, y0, x, y); tail.addColorStop(0, p.color.replace(/[\d.]+\)$/, "0)")); tail.addColorStop(1, p.color);
        g.strokeStyle = tail; g.lineWidth = 2.2; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x, y); g.stroke(); glowDot(x, y, 2.6, p.color);
        if (p.f >= 1) { p.k++; p.f = 0; b.glow = 1; if (p.k >= p.path.length - 1 && p.text) b.say = { text: p.text, until: now + 4200 }; }
      }
      for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].k >= pulses[i].path.length - 1) pulses.splice(i, 1);
      g.textAlign = "center";
      for (const [id] of AGENTS) {
        const n = N[id], main = id === "head", r = (main ? 9 : 6) + n.glow * 5 + n.hv * 2;
        glowDot(n.x, n.y, r * .8, main ? "hsla(38,95%,65%,1)" : id === "researcher" || id === "council" ? "hsla(48,95%,70%,1)" : acc(1, 68));
        g.fillStyle = "rgba(232,240,250,.9)"; g.font = `${main ? 600 : 500} ${main ? 12 : 11}px Inter, system-ui, sans-serif`; g.fillText(n.name, n.x, n.y + r + 15);
      }
      for (const b of bots) {
        const n = N["bot:" + b.id], r = 4 + Math.min(6, Math.sqrt(b.month?.n || 0)) + n.glow * 4 + n.hv * 2, c = b.up ? (b.all?.verdict === "failing" ? col("--down-rgb") : acc(1, 70)) : "rgba(120,130,150,1)";
        glowDot(n.x, n.y, r * .55, c.startsWith("rgb") || c.startsWith("hsl") ? c : `rgba(${c},1)`);
        g.strokeStyle = b.up ? acc(.6 + n.hv * .4, 75) : "rgba(140,150,170,.4)"; g.lineWidth = 1; g.beginPath();
        for (let k = 0; k < 7; k++) { const a = k / 6 * 6.283 + 0.5236; g[k ? "lineTo" : "moveTo"](n.x + Math.cos(a) * (r + 3), n.y + Math.sin(a) * (r + 3)); } g.stroke();
        g.fillStyle = b.up ? "rgba(232,240,250,.92)" : "rgba(160,170,190,.7)"; g.font = "500 11px Inter, system-ui, sans-serif"; const hw = g.measureText(b.name).width / 2 + 4; g.fillText(b.name, Math.max(hw, Math.min(W - hw, n.x)), n.y + r + 16); // kept inside the canvas
      }
      for (const n of Object.values(N)) if (n.say && now < n.say.until) {
        const w = Math.min(240, g.measureText(n.say.text).width + 18), x = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, n.x)), y = Math.max(16, n.y - 30);
        g.fillStyle = "rgba(6,10,20,.85)"; g.strokeStyle = acc(.5, 70); g.beginPath(); g.roundRect(x - w / 2, y - 13, w, 22, 8); g.fill(); g.stroke();
        g.fillStyle = "#e8f0fa"; g.font = "11px Inter, system-ui, sans-serif"; g.fillText(n.say.text.slice(0, 40), x, y + 2);
      }
      if (hover) { g.fillStyle = "rgba(232,240,250,.95)"; g.font = "11px 'JetBrains Mono', ui-monospace, monospace"; g.textAlign = "left"; g.fillText(hover.kind === "bot" ? `${hover.line || ""}`.slice(0, 60) : "", 12, H - 12); }
    }
    function update(d) {
      const list = d.bots?.bots || [];
      for (const b of list) N["bot:" + b.id] ||= { id: "bot:" + b.id, bot: b.id, kind: "bot", x: W / 2, y: H / 2, glow: 0, hv: 0 };
      bots = list; for (const b of list) Object.assign(N["bot:" + b.id], { name: b.name, line: b.line });
      for (const b of list) {
        const k = "bot:" + b.id, n = b.all?.n || 0, l = d.memory?.[b.id]?.lessons?.length || 0, lastT = b.last?.[0];
        if (!first && n > (seen.n[b.id] ?? n)) send([k, "coach", "risk"], (lastT?.money ?? 0) >= 0 ? col("--up-pulse") : col("--down-pulse"), `${b.name}: ${lastT ? `${lastT.money >= 0 ? "+" : "−"}$${Math.abs(lastT.money ?? 0).toFixed(2)}` : "closed a trade"}`);
        if (!first && l > (seen.lessons[b.id] ?? l)) send([k, "coach", "researcher", "council"], "hsla(48,95%,70%,1)", `${b.name}: new lesson`);
        seen.n[b.id] = n; seen.lessons[b.id] = l;
      }
      const fresh = (d.decisions || []).filter(x => !seen.dec.has(x.id)); fresh.forEach(x => seen.dec.add(x.id));
      if (!first) for (const x of fresh.slice(0, 4).reverse()) { const passed = x.entry != null, veto = /^HYDRA/.test(x.reason || ""), stop = passed ? "coach" : veto ? "risk" : x.head ? "head" : "scanner";
        send(ROUTE.slice(0, ROUTE.indexOf(stop) + 1), passed ? col("--up-pulse") : veto ? col("--down-pulse") : acc(1, 75), `${x.symbol}: ${passed ? "filled" : (x.reason || x.status || "").slice(0, 28)}`); }
      // the agents' own lines for the hover card
      for (const a of d.agents || []) if (N[a.id]) Object.assign(N[a.id], { detail: a.detail, role: a.role });
      first = false;
    }
    const at = e => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return Object.values(N).find(n => Math.hypot(n.x - x, n.y - y) < 18) || null; };
    canvas.addEventListener("pointermove", e => { hover = at(e); canvas.style.cursor = hover ? "pointer" : "default"; canvas.title = hover ? (hover.kind === "bot" ? `${hover.name}: ${hover.line || ""}` : `${hover.name}${hover.role ? ` · ${hover.role}` : ""}${hover.detail ? `\n${hover.detail}` : ""}`) : ""; });
    canvas.addEventListener("click", e => { const n = at(e); if (n) pick(n.kind === "bot" ? { bot: n.bot } : { agent: n.id }); });
    requestAnimationFrame(draw);
    return { update, look: p => { L = { ...L, ...p }; }, pause: on => { if (on === paused) return; paused = on; if (!on) { last = performance.now(); requestAnimationFrame(draw); } }, send };
  }
  window.Orbit = { create, AGENTS };
})();
