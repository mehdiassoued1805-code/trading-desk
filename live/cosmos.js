// The terminal's sky: a black void, three layers of stars, a nebula and the odd shooting star.
// Decoration only: nothing here carries data. Every look is a parameter (see settings.js):
//   Cosmos.create({ gl, sky }) -> { set(params), pause(on), warp(), onFrame }
// The nebula is a WebGL fragment shader drawn at reduced resolution, or soft painted clouds when WebGL
// is missing or "soft" is chosen. Frames are capped, the pixel ratio is capped, and nothing draws while
// the window is hidden or the motion is paused.
(function () {
  const VERT = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const FRAG = `precision mediump float;
uniform vec2 res;uniform float t;uniform vec3 ca;uniform vec3 cb;uniform float inten;uniform float scale;uniform vec2 off;uniform float lanes;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1.,0.)),u.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),u.x),u.y);}
float fbm(vec2 p){float v=0.,w=.5;for(int k=0;k<5;k++){v+=w*n(p);p=p*2.03+vec2(1.7,9.2);w*=.5;}return v;}
void main(){vec2 uv=(gl_FragCoord.xy-.5*res)/res.y*scale+off;
vec2 q=vec2(fbm(uv+t*.02),fbm(uv+vec2(5.2,1.3)-t*.015));float f=fbm(uv+2.*q);
float m=smoothstep(.38,.98,f);float d=smoothstep(.5,.85,fbm(uv*2.6-q+t*.01));
vec3 col=mix(ca,cb,clamp(q.x*1.3-.1,0.,1.))*m*inten;col*=1.-lanes*.6*d;col+=mix(ca,vec3(1.),.4)*pow(m,7.)*.7*inten;
gl_FragColor=vec4(col,1.);}`;
  const hsl = (h, s, l) => { s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return [f(0), f(8), f(4)]; };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const DEFAULTS = { stars: 1, starSize: 1, twinkle: .6, parallax: .5, drift: .25, shooting: .4, motes: .3, nebula: true, nebulaMode: "shader", hueA: 205, hueB: 280, nebulaInt: .55,
    nebulaScale: 1.6, nebulaSpeed: .5, lanes: .6, quality: .5, fps: 60, dpr: 1.5, warmth: .25, accentHue: 190, speed: 1 };

  function create({ gl: glCanvas, sky }) {
    const g = sky.getContext("2d"), P = { ...DEFAULTS }, api = { set, pause, warp, onFrame: null, params: P, paused: false };
    let W = 0, H = 0, layers = [], motes = [], shot = null, nextShot = 0, mx = 0, my = 0, px = 0, py = 0, last = 0, acc = 0, warpT = 0, soft = null, t0 = performance.now();
    let gl = null, prog = null, U = {};
    try { // WebGL nebula; any failure falls back to the painted one
      gl = glCanvas.getContext("webgl", { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: "low-power" });
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog); gl.useProgram(prog);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      for (const k of ["res", "t", "ca", "cb", "inten", "scale", "off", "lanes"]) U[k] = gl.getUniformLocation(prog, k);
    } catch { gl = null; }

    function paintSoft() { // painted clouds, once per colour change
      const c = document.createElement("canvas"); c.width = 900; c.height = 600; const x = c.getContext("2d");
      for (let i = 0; i < 110; i++) {
        const h = Math.random() < .6 ? P.hueA : P.hueB, cx = 450 + rnd(-330, 330) * Math.random(), cy = 300 + rnd(-220, 220) * Math.random(), r = rnd(40, 190), gr = x.createRadialGradient(cx, cy, 0, cx, cy, r);
        gr.addColorStop(0, `hsla(${h},80%,55%,${rnd(.02, .07) * P.nebulaInt * 1.6})`); gr.addColorStop(1, `hsla(${h},80%,55%,0)`); x.fillStyle = gr; x.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      soft = c;
    }
    function resize() {
      const dpr = Math.min(devicePixelRatio || 1, P.dpr);
      // a hidden window can report 0 wide, and x % 0 is NaN
      W = Math.max(1, innerWidth); H = Math.max(1, innerHeight); sky.width = W * dpr; sky.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (gl) { glCanvas.width = Math.max(2, Math.round(W * P.quality)); glCanvas.height = Math.max(2, Math.round(H * P.quality)); gl.viewport(0, 0, glCanvas.width, glCanvas.height); }
      const base = Math.min(900, W * H / 2600) * P.stars;
      layers = [.25, .55, 1].map((depth, k) => Array.from({ length: Math.round(base * [.6, .3, .1][k]) }, () => ({ x: rnd(0, W), y: rnd(0, H), r: (Math.random() ** 3 * 1.3 + .35) * (k + 1) * .55 * P.starSize, tw: rnd(0, 6.3), sp: rnd(.5, 2),
        c: Math.random() < P.warmth ? `hsl(${rnd(25, 45)},90%,${rnd(78, 90)}%)` : `hsl(${rnd(200, 225)},${rnd(30, 80)}%,${rnd(86, 97)}%)`, depth })));
      motes = Array.from({ length: Math.round(40 * P.motes) }, () => ({ x: rnd(0, W), y: rnd(0, H), r: rnd(1, 2.4), vx: rnd(-6, 6), vy: rnd(-4, 4), tw: rnd(0, 6.3) }));
    }
    function set(next) { const recolor = ["hueA", "hueB", "nebulaInt"].some(k => k in next && next[k] !== P[k]); Object.assign(P, next); if (recolor || !soft) paintSoft(); resize(); }
    function pause(on) { if (on === api.paused) return; api.paused = on; if (!on) { last = performance.now(); requestAnimationFrame(frame); } }
    function warp() { warpT = 1.2; }

    function nebula(t) {
      if (!P.nebula) { g.fillStyle = "#000"; g.fillRect(0, 0, W, H); glCanvas.style.opacity = 0; return; }
      if (gl && P.nebulaMode === "shader") {
        glCanvas.style.opacity = 1;
        const a = hsl(P.hueA, 85, 52), b = hsl(P.hueB, 80, 45);
        gl.uniform2f(U.res, glCanvas.width, glCanvas.height); gl.uniform1f(U.t, t * P.nebulaSpeed); gl.uniform3f(U.ca, ...a); gl.uniform3f(U.cb, ...b);
        gl.uniform1f(U.inten, P.nebulaInt); gl.uniform1f(U.scale, P.nebulaScale); gl.uniform2f(U.off, px * .25, -py * .25); gl.uniform1f(U.lanes, P.lanes);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        g.clearRect(0, 0, W, H); return;
      }
      glCanvas.style.opacity = 0;
      g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
      const nw = Math.max(W, 900) * 1.2, nh = nw * .66; g.globalAlpha = .9 + Math.sin(t * .2) * .1;
      g.drawImage(soft, W / 2 - nw / 2 - px * 30 + Math.sin(t * .05 * P.nebulaSpeed) * 18, H * .46 - nh / 2 - py * 30, nw, nh); g.globalAlpha = 1;
    }
    function frame(now) {
      if (api.paused) return;
      requestAnimationFrame(frame);
      if (document.hidden) return;
      const dt = Math.min(.05, (now - last) / 1000); last = now; acc += dt;
      if (P.fps < 60 && acc < 1 / P.fps) return; // frame cap
      const step = acc; acc = 0;
      const t = (now - t0) / 1000 * P.speed, glide = 1 - Math.exp(-step * 2.4);
      px += (mx - px) * glide * P.parallax * 2; py += (my - py) * glide * P.parallax * 2;
      nebula(t);
      warpT = Math.max(0, warpT - step);
      const w = warpT > 0 ? Math.sin(Math.min(1, warpT / 1.2) * Math.PI) : 0;
      for (const L of layers) for (const s of L) {
        s.x = (s.x - P.drift * 8 * s.depth * step * P.speed + W) % W;
        const x = (s.x - px * 40 * s.depth * P.parallax + W * 2) % W, y = (s.y - py * 40 * s.depth * P.parallax + H * 2) % H;
        g.globalAlpha = Math.max(.08, 1 - P.twinkle * .5 + P.twinkle * .5 * Math.sin(t * s.sp + s.tw));
        g.fillStyle = s.c;
        if (w > .01) { const dx = (x - W / 2) * w * .25 * s.depth, dy = (y - H / 2) * w * .25 * s.depth; g.strokeStyle = s.c; g.lineWidth = s.r; g.beginPath(); g.moveTo(x, y); g.lineTo(x + dx, y + dy); g.stroke(); }
        else { g.beginPath(); g.arc(x, y, s.r, 0, 6.3); g.fill(); }
      }
      g.globalAlpha = 1;
      if (P.shooting > 0 && !shot && t > nextShot) { const a = rnd(.25, .6), dir = Math.random() < .5 ? 1 : -1; shot = { x: rnd(.1, .9) * W, y: rnd(0, .45) * H, vx: Math.cos(a) * dir * 900, vy: Math.sin(a) * 900, age: 0 }; nextShot = t + rnd(6, 24) / P.shooting; }
      if (shot) {
        shot.age += step; shot.x += shot.vx * step; shot.y += shot.vy * step;
        const f = Math.min(1, shot.age / .9), tx = shot.x - shot.vx * .16, ty = shot.y - shot.vy * .16, tail = g.createLinearGradient(tx, ty, shot.x, shot.y);
        tail.addColorStop(0, "rgba(230,242,255,0)"); tail.addColorStop(1, `rgba(230,242,255,${Math.sin(Math.PI * f) * .85})`);
        g.strokeStyle = tail; g.lineWidth = 1.5; g.lineCap = "round"; g.beginPath(); g.moveTo(tx, ty); g.lineTo(shot.x, shot.y); g.stroke();
        if (f >= 1) shot = null;
      }
      for (const d of motes) {
        d.x = (d.x + d.vx * step * P.speed + W) % W; d.y = (d.y + d.vy * step * P.speed + H) % H;
        const al = .35 + .3 * Math.sin(t * 1.3 + d.tw), gr = g.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 4);
        gr.addColorStop(0, `hsla(${P.accentHue},90%,65%,${al})`); gr.addColorStop(1, `hsla(${P.accentHue},90%,65%,0)`); g.fillStyle = gr; g.beginPath(); g.arc(d.x, d.y, d.r * 4, 0, 6.3); g.fill();
      }
      api.onFrame?.(t, step);
    }
    addEventListener("resize", resize);
    addEventListener("pointermove", e => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; });
    paintSoft(); resize(); last = performance.now(); requestAnimationFrame(frame);
    return api;
  }
  window.Cosmos = { create, DEFAULTS };
})();
