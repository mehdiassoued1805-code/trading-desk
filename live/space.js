// Shared animated night sky. Decoration only: nothing here carries data.
// Space.start(canvas) draws it; set .onFrame(g, w, h, t) to paint on top.
(function () {
  // The Terminal's look (Lighting > Style): "quant" (default, charcoal, app/quant.css) or "space" (this sky).
  const look = () => { try { return JSON.parse(localStorage.getItem("td.terminal.look.v2") || "{}").theme === "space" ? "space" : "quant"; } catch { return "quant"; } };
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "/app/quant.css"; document.head.appendChild(css);
  const setLook = () => { document.documentElement.dataset.theme = look(); };
  setLook(); addEventListener("storage", e => { if (e.key === "td.terminal.look.v2") setLook(); });
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Quant look: a sphere of dots on a golden-angle spiral, turning slowly; nearer dots are bigger and brighter.
  const DOTS = Array.from({ length: 1500 }, (_, i) => { const y = 1 - 2 * (i + .5) / 1500, r = Math.sqrt(1 - y * y), a = i * 2.39996; return [Math.cos(a) * r, y, Math.sin(a) * r, Math.random() * 6.3]; });
  function sphere(g, cx, cy, R, t, alpha = 1, every = 1) {
    const spin = still ? .6 : t * .11, c = Math.cos(spin), s = Math.sin(spin), ct = Math.cos(.38), st = Math.sin(.38);
    g.fillStyle = "#ecebe6";
    for (let i = 0; i < DOTS.length; i += every) {
      const [x, y, z, k] = DOTS[i], x1 = x * c + z * s, z1 = z * c - x * s, y1 = y * ct - z1 * st, d = (y * st + z1 * ct + 1) / 2, sz = .5 + 1.2 * d;
      g.globalAlpha = alpha * (.1 + .8 * d * d) * (still ? 1 : .72 + .28 * Math.sin(t * 1.7 + k));
      g.fillRect(cx + x1 * R - sz / 2, cy + y1 * R - sz / 2, sz, sz);
    }
    g.globalAlpha = 1;
  }
  window.Space = { still, sphere, start(canvas) {
    const g = canvas.getContext("2d"), api = { onFrame: null, w: 0, h: 0, mx: 0, my: 0 };
    const rnd = (a, b) => a + Math.random() * (b - a);
    let motes = [], stars = [], drift = [], nebula = null, skyFill = null, shot = null, nextShot = performance.now() / 1000 + rnd(4, 10), w, h;

    // The galaxy glow is painted once to a smaller canvas, then only moved.
    function paintNebula() {
      const n = document.createElement("canvas"); n.width = 900; n.height = 600;
      const c = n.getContext("2d");
      for (let i = 0; i < 90; i++) {
        const x = 450 + rnd(-300, 300) * Math.random(), y = 300 + rnd(-200, 200) * Math.random(), r = rnd(40, 170);
        const hue = Math.random() < .6 ? "90,200,215" : Math.random() < .5 ? "70,120,220" : "150,110,230", gr = c.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `rgba(${hue},${rnd(.025, .07)})`); gr.addColorStop(1, `rgba(${hue},0)`);
        c.fillStyle = gr; c.fillRect(x - r, y - r, r * 2, r * 2);
      }
      nebula = n;
    }
    function resize() {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      w = api.w = innerWidth; h = api.h = innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(420, Math.round(w * h / 3600));
      stars = Array.from({ length: count }, () => ({ x: rnd(0, w), y: rnd(0, h), r: Math.random() ** 3 * 1.7 + .3, depth: rnd(.15, 1), tw: rnd(0, 6.3), sp: rnd(.4, 1.6) }));
      drift = Array.from({ length: Math.round(count / 7) }, () => ({ x: rnd(0, w), y: rnd(0, h), r: rnd(1.2, 2.6), vx: rnd(-5, 5), vy: rnd(-3.5, 3.5), tw: rnd(0, 6.3) }));
      motes = Array.from({ length: Math.min(34, Math.round(w * h / 40000)) }, () => ({ x: rnd(0, w), y: rnd(0, h), vx: rnd(-6, 6), vy: rnd(-4, 4), r: rnd(1, 2.2), tw: rnd(0, 6.3) }));
      skyFill = g.createLinearGradient(0, 0, 0, h);
      skyFill.addColorStop(0, "#07101f"); skyFill.addColorStop(.55, "#0c2438"); skyFill.addColorStop(1, "#14495a");
    }
    // The sky fades in over the page's own dark background instead of popping in.
    if (!still) { canvas.style.opacity = 0; canvas.style.transition = "opacity 1.4s ease"; requestAnimationFrame(() => requestAnimationFrame(() => { canvas.style.opacity = 1; })); }
    addEventListener("resize", resize);
    addEventListener("pointermove", e => { api.mx = e.clientX / innerWidth - .5; api.my = e.clientY / innerHeight - .5; });
    paintNebula(); resize();

    let last = performance.now(), px = 0, py = 0;
    function frame(now) {
      const dt = Math.min(.05, (now - last) / 1000), t = now / 1000; last = now;
      const glide = 1 - Math.exp(-dt * 2.6); // time-based, so the drift after the pointer feels the same at 30, 60 or 144 frames a second
      px += (api.mx - px) * glide; py += (api.my - py) * glide;
      if (document.documentElement.dataset.theme === "quant") { // charcoal under one soft light, no sky
        const q = g.createRadialGradient(w / 2, h * .3, 0, w / 2, h * .3, Math.max(w, h) * .7);
        q.addColorStop(0, "#1a1c1f"); q.addColorStop(1, "#0c0d0f");
        g.fillStyle = q; g.fillRect(0, 0, w, h);
        // A dim turning sphere off to the right (unless the page draws its own) and amber motes joined when near, under the page.
        if (!api.ownSphere) { const R = Math.min(w, h) * .36, sx = w * .8 - px * 20, sy = h * .56 - py * 20, halo = g.createRadialGradient(sx, sy, 0, sx, sy, R * 1.5);
          halo.addColorStop(0, "rgba(233,162,59,.07)"); halo.addColorStop(1, "rgba(233,162,59,0)"); g.fillStyle = halo; g.fillRect(sx - R * 1.5, sy - R * 1.5, R * 3, R * 3); sphere(g, sx, sy, R, t, .55); }
        for (const m of motes) { if (!still) { m.x = (m.x + m.vx * dt + w) % w; m.y = (m.y + m.vy * dt + h) % h; } }
        g.lineWidth = 1;
        for (let i = 0; i < motes.length; i++) for (let j = i + 1; j < motes.length; j++) {
          const a = motes[i], b = motes[j], d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 170) { g.strokeStyle = `rgba(233,162,59,${(1 - d / 170) * .16})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
        }
        for (const m of motes) { const a = .5 + .35 * Math.sin(t * 1.2 + m.tw), gr = g.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r * 4);
          gr.addColorStop(0, `rgba(255,200,120,${a})`); gr.addColorStop(.3, `rgba(233,162,59,${a * .45})`); gr.addColorStop(1, "rgba(233,162,59,0)");
          g.fillStyle = gr; g.beginPath(); g.arc(m.x, m.y, m.r * 4, 0, 6.3); g.fill(); }
        api.onFrame?.(g, w, h, t, dt); requestAnimationFrame(frame); return;
      }
      g.fillStyle = skyFill; g.fillRect(0, 0, w, h);
      const nw = Math.max(w, 900) * 1.15, nh = nw * .66;
      g.globalAlpha = .95 + Math.sin(t * .2) * .05;
      g.drawImage(nebula, w / 2 - nw / 2 - px * 34 + Math.sin(t * .05) * 16, h * .46 - nh / 2 - py * 34, nw, nh);
      g.globalAlpha = 1;
      g.fillStyle = "#e2f0ff";
      for (const s of stars) {
        g.globalAlpha = still ? .7 : .66 + .34 * Math.sin(t * s.sp + s.tw); // a plain sine: no sharp blink at the dim end
        g.beginPath(); g.arc((s.x - px * 46 * s.depth + w) % w, (s.y - py * 46 * s.depth + h) % h, s.r, 0, 6.3); g.fill();
      }
      g.globalAlpha = 1;
      // A shooting star now and then.
      if (!still && !shot && t > nextShot) { const a = rnd(.3, .6), dir = Math.random() < .5 ? 1 : -1; shot = { x: rnd(.15, .85) * w, y: rnd(0, .4) * h, vx: Math.cos(a) * dir * 820, vy: Math.sin(a) * 820, age: 0 }; nextShot = t + rnd(9, 22); }
      if (shot) {
        shot.age += dt; shot.x += shot.vx * dt; shot.y += shot.vy * dt;
        const f = Math.min(1, shot.age / .8), tx = shot.x - shot.vx * .14, ty = shot.y - shot.vy * .14, tail = g.createLinearGradient(tx, ty, shot.x, shot.y);
        tail.addColorStop(0, "rgba(226,240,255,0)"); tail.addColorStop(1, `rgba(226,240,255,${Math.sin(Math.PI * f) * .8})`);
        g.strokeStyle = tail; g.lineWidth = 1.4; g.lineCap = "round"; g.beginPath(); g.moveTo(tx, ty); g.lineTo(shot.x, shot.y); g.stroke();
        if (f >= 1) shot = null;
      }
      for (const d of drift) {
        if (!still) { d.x = (d.x + d.vx * dt + w) % w; d.y = (d.y + d.vy * dt + h) % h; }
        const a = .55 + .35 * Math.sin(t * 1.4 + d.tw), gr = g.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 3.6);
        gr.addColorStop(0, `rgba(70,225,225,${a})`); gr.addColorStop(1, "rgba(70,225,225,0)");
        g.fillStyle = gr; g.beginPath(); g.arc(d.x, d.y, d.r * 3.6, 0, 6.3); g.fill();
      }
      api.onFrame?.(g, w, h, t, dt);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return api;
  } };
})();
