// The terminal's look, as parameters: the lighting and motion panel, five presets, and this window's
// choice kept in localStorage (a per-viewer convenience; the page works the same without it).
//   Look.mount(panelEl, apply) builds the panel and calls apply(values) on every change.
(function () {
  const KEY = "td.terminal.look.v2"; // v2: the Quant look became the default (Dec 5); v1 kept the space look
  // [key, label, min, max, step] ranges; [key, label, [options]] selects; [key, label, true|false] switches.
  const SCHEMA = [
    ["Space", [["stars", "Star density", 0, 2.5, .05], ["starSize", "Star size", .4, 2.5, .05], ["twinkle", "Twinkle", 0, 1, .05], ["warmth", "Warm stars", 0, 1, .05], ["shooting", "Shooting stars", 0, 2, .05], ["motes", "Glowing dust", 0, 2, .05]]],
    ["Nebula", [["nebula", "Nebula", true], ["nebulaMode", "Renderer", ["shader", "soft"]], ["hueA", "Colour one", 0, 360, 1], ["hueB", "Colour two", 0, 360, 1], ["nebulaInt", "Brightness", 0, 1.5, .02], ["nebulaScale", "Zoom", .6, 4, .05], ["lanes", "Dark dust lanes", 0, 1, .05], ["nebulaSpeed", "Flow", 0, 3, .05]]],
    ["Light", [["accentHue", "Accent colour", 0, 360, 1], ["glow", "Glow", 0, 1.5, .05], ["ambient", "Ambient light", 0, 1, .05], ["vignette", "Vignette", 0, 1, .05], ["textGlow", "Glowing numbers", false]]],
    ["Glass", [["glassA", "Panel darkness", .25, .97, .01], ["blur", "Blur", 0, 24, 1], ["border", "Edge light", 0, 1, .05], ["radius", "Corner radius", 0, 22, 1]]],
    ["Film", [["scanlines", "Scanlines", 0, 1, .05], ["grain", "Grain", 0, 1, .05], ["flicker", "Screen flicker", false]]],
    ["Motion", [["speed", "Animation speed", 0, 3, .05], ["drift", "Star drift", 0, 2, .05], ["parallax", "Parallax", 0, 1.5, .05], ["orbit", "Constellation spin", 0, 2, .05], ["pulses", "Signal pulses", true], ["warpOnReview", "Warp on review", true]]],
    ["Data", [["theme", "Style", ["quant", "space"]], ["palette", "Up / down colours", ["green / red", "blue / orange", "white / amber"]], ["density", "Density", ["comfortable", "compact"]], ["mono", "Numbers font", ["JetBrains Mono", "IBM Plex Mono", "system"]]]],
    ["Performance", [["fps", "Frames a second", [60, 30, 24]], ["quality", "Nebula resolution", .25, 1, .05], ["dpr", "Sharpness cap", 1, 2, .25]]],
  ];
  // The space look (the first terminal): stars, nebula, glass and glow.
  const SPACE = { theme: "space", stars: 1, starSize: 1, twinkle: .6, warmth: .25, shooting: .4, motes: .3, nebula: true, nebulaMode: "shader", hueA: 205, hueB: 275, nebulaInt: .45, nebulaScale: 1.6, lanes: .6, nebulaSpeed: .5,
    accentHue: 190, glow: .6, ambient: .15, vignette: .55, textGlow: false, glassA: .72, blur: 10, border: .35, radius: 12, scanlines: 0, grain: .15, flicker: false,
    speed: 1, drift: .25, parallax: .5, orbit: .5, pulses: true, warpOnReview: true, palette: "green / red", density: "comfortable", mono: "JetBrains Mono", fps: 60, quality: .5, dpr: 1.5 };
  // The default, the Quant look: charcoal, flat, amber; the sky is switched off so it costs nothing.
  const BASE = { ...SPACE, theme: "quant", stars: 0, shooting: 0, motes: 0, nebula: false, accentHue: 38, glow: 0, ambient: 0, vignette: .5, grain: .1, glassA: .9, blur: 0, border: .5, radius: 4, palette: "green / red" };
  const PRESETS = {
    "Quant": {},
    "Deep void": SPACE,
    "Nebula": { ...SPACE, nebulaInt: .9, hueA: 300, hueB: 210, lanes: .8, stars: 1.3, accentHue: 300, glow: .9, motes: .6 },
    "Mission control": { ...SPACE, nebulaInt: .18, stars: .6, twinkle: .2, accentHue: 150, glassA: .88, blur: 4, border: .55, radius: 4, scanlines: .35, grain: .25, shooting: 0, orbit: .2, density: "compact", textGlow: true },
    "Aurora": { ...SPACE, hueA: 160, hueB: 200, nebulaInt: .7, nebulaScale: 1.1, accentHue: 165, warmth: 0, glow: 1, motes: .8 },
    "Low power": { ...SPACE, nebulaMode: "soft", nebulaInt: .35, stars: .5, motes: 0, shooting: 0, fps: 24, quality: .25, dpr: 1, blur: 0, glow: .3, speed: .5 },
  };
  const load = () => { try { return { ...BASE, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return { ...BASE }; } };
  const save = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window: the look just isn't kept */ } };
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function mount(el, apply) {
    let v = load();
    let saved = null; try { saved = localStorage.getItem(KEY); } catch { /* no storage */ }
    if (still && !saved) Object.assign(v, { speed: 0, drift: 0, orbit: 0, shooting: 0, flicker: false, warpOnReview: false });
    const fire = () => { save(v); apply(v); };
    const presets = document.createElement("div"); presets.className = "presets";
    for (const name of Object.keys(PRESETS)) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = name;
      b.onclick = () => { v = { ...BASE, ...PRESETS[name] }; render(); fire(); }; presets.append(b);
    }
    const body = document.createElement("div"); body.className = "groups";
    function render() {
      body.replaceChildren(...SCHEMA.map(([group, items]) => {
        const f = document.createElement("details"); f.open = group === "Space" || group === "Light"; const s = document.createElement("summary"); s.textContent = group; f.append(s);
        for (const [key, label, a, b, step] of items) {
          const row = document.createElement("label"); row.className = "row"; const name = document.createElement("span"); name.textContent = label; row.append(name);
          if (typeof a === "boolean") {
            const input = document.createElement("input"); input.type = "checkbox"; input.checked = !!v[key]; input.onchange = () => { v[key] = input.checked; fire(); }; row.append(input);
          } else if (Array.isArray(a)) {
            const input = document.createElement("select"); for (const o of a) { const op = document.createElement("option"); op.value = op.textContent = o; input.append(op); }
            input.value = v[key]; input.onchange = () => { v[key] = typeof a[0] === "number" ? +input.value : input.value; fire(); }; row.append(input);
          } else {
            const input = document.createElement("input"), out = document.createElement("output"), digits = step < 1 ? 2 : 0;
            Object.assign(input, { type: "range", min: a, max: b, step, value: v[key] }); out.textContent = (+v[key]).toFixed(digits);
            const swatch = () => /hue/i.test(key) && row.style.setProperty("--swatch", `hsl(${v[key]} 85% 60%)`);
            if (/hue/i.test(key)) row.classList.add("hue");
            swatch();
            input.oninput = () => { v[key] = +input.value; out.textContent = (+input.value).toFixed(digits); swatch(); apply(v); };
            input.onchange = () => save(v); // kept when the drag ends
            row.append(input, out);
          }
          f.append(row);
        }
        return f;
      }));
    }
    const tools = document.createElement("div"); tools.className = "tools";
    const reset = document.createElement("button"); reset.type = "button"; reset.textContent = "Reset"; reset.onclick = () => { v = { ...BASE }; render(); fire(); };
    const dice = document.createElement("button"); dice.type = "button"; dice.textContent = "Surprise me";
    dice.onclick = () => { const r = (a, b) => a + Math.random() * (b - a); Object.assign(v, { theme: "space", nebula: true, hueA: Math.round(r(0, 360)), hueB: Math.round(r(0, 360)), accentHue: Math.round(r(0, 360)), nebulaInt: +r(.3, 1).toFixed(2), nebulaScale: +r(.9, 2.6).toFixed(2), lanes: +r(.2, .9).toFixed(2), stars: +r(.7, 1.8).toFixed(2) }); render(); fire(); };
    tools.append(reset, dice);
    el.replaceChildren(presets, body, tools);
    render(); apply(v);
    return { get: () => v };
  }
  window.Look = { mount, BASE, PRESETS, SCHEMA };
})();
