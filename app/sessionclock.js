// The session clock for Start my day and My Practice: the time here and in New York, which trading session is open
// (or the next one), and each session in this computer's own time zone. The offset is read from the clock each time,
// so daylight-saving changes need nothing. TDSessionClock.mount(el) fills an element; here() and both() convert text.
(function () {
  const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const nyNow = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map(x => [x.type, x.value])); return { min: +p.hour * 60 + +p.minute, day: p.weekday }; };
  const offset = () => { const d = new Date(); let o = d.getHours() * 60 + d.getMinutes() - nyNow().min; if (o > 720) o -= 1440; if (o < -720) o += 1440; return o; };
  const hm = m => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
  const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3);
  const here = t => hm(toMin(t) + offset());
  const both = text => text.replace(/(\d{2}:\d{2})-(\d{2}:\d{2}) (NY|New York)/g, (_, a, b, z) => `${a}-${b} ${z} = ${here(a)}-${here(b)} your time`);
  // New York time; the open's TJR window sits inside the cash session.
  const SESSIONS = [["London", "02:00", "05:00"], ["New York open · TJR window", "09:30", "11:30"], ["New York cash session", "09:30", "16:00"], ["Asia", "20:00", "24:00"]];
  const left = m => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  const st = document.createElement("style");
  st.textContent = `.sc-box{display:grid;gap:10px}.sc-clock{font-size:17px}.sc-clock b{font-size:21px}.sc-list{display:flex;flex-wrap:wrap;gap:8px}
.sc-list span{border:1px solid rgba(160,220,235,.16);border-radius:10px;padding:6px 10px;font-size:13px;color:var(--muted,#9fc6cf)}
.sc-list span.on{border-color:var(--up,#5aebaa);color:var(--fg,#eaf3f7);background:rgba(90,235,170,.1)}.sc-list span.on::before{content:"● ";color:var(--up,#5aebaa)}`;
  document.head.append(st);
  function draw(el) {
    const { min, day } = nyNow(), weekend = day === "Sat" || (day === "Sun" && min < 1080) || (day === "Fri" && min >= 1020);
    const on = weekend ? [] : SESSIONS.filter(([, a, b]) => min >= toMin(a) && min < toMin(b));
    const next = SESSIONS.map(([n, a]) => [n, (toMin(a) - min + 1440) % 1440 || 1440]).sort((x, y) => x[1] - y[1])[0];
    const status = weekend ? `Weekend: US markets are closed. Futures reopen Sunday 18:00 New York = ${here("18:00")} your time.`
      : on.length ? `Now: <b>${on[0][0]}</b>, ${left(toMin(on[0][2]) - min)} left.` : `No session open now. Next: <b>${next[0]}</b> in ${left(next[1])}.`;
    el.querySelector(".sc-clock").innerHTML = `<b>${hm(min + offset())}</b> your time (${ZONE}) · <b>${hm(min)}</b> New York · ${status}`;
    el.querySelector(".sc-list").replaceChildren(...SESSIONS.map(([n, a, b]) => { const sp = document.createElement("span"); sp.className = on.some(x => x[0] === n) ? "on" : ""; sp.textContent = `${n}: ${here(a)}-${here(b)} your time (${a}-${b} NY)`; return sp; }));
  }
  function mount(el) {
    if (!el) return;
    el.classList.add("sc-box"); el.setAttribute("aria-live", "polite");
    el.innerHTML = `<div class="sc-clock"></div><div class="sc-list"></div>`;
    draw(el); setInterval(() => draw(el), 30000);
  }
  window.TDSessionClock = { mount, here, both };
})();
