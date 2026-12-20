// One menu for every page of the desk. The pages run on this computer's local
// desk (http://localhost:8124), so on claude.ai the links open them in a new tab
// and work while the desk is running. On /app the links join the
// Home / Desk / Chart Analysis tab bar; elsewhere they sit at the top of the page.
(function () {
  if (window.top !== window) return; // inside the Desk Terminal, whose tab bar already links every page
  const local = /^(localhost|127.0.0.1)$/.test(location.hostname), base = local ? "" : "http://localhost:8124";
  const LINKS = [["Team", "/"], ["Hub", "/hub"], ["Trades", "/trades"], ["US session", "/session?id=us"], ["Europe", "/session?id=europe"], ["Asia", "/session?id=asia"],
    ["Details", "/details"], ["Start my day", "/app/day.html"], ["Home", "/app/#home"], ["Desk", "/app/#desk"], ["Chart Analysis", "/app/#analysis"], ["My Practice", "/app/#practice"], ["Guide", "/app/guide.html"], ["Copy Bot", "http://localhost:8125/"]];
  const here = location.pathname + location.search, tabs = () => document.querySelector(".viewnav");
  const st = document.createElement("style");
  st.textContent = `.sitenav{display:flex;flex-wrap:wrap;gap:4px;font:500 13px Inter,system-ui,sans-serif;position:relative;z-index:20}
.sitenav a{color:#9fc6cf;text-decoration:none;padding:6px 12px;border-radius:99px;border:1px solid transparent;white-space:nowrap}
.sitenav a:hover,.sitenav a:focus-visible{color:#eaf3f7;border-color:rgba(70,225,225,.5)}
.sitenav a[aria-current=page]{color:#eaf3f7;border-color:#46e1e1;background:rgba(70,225,225,.14)}
.sitenav.bar{margin:14px auto 0;max-width:1120px;padding:6px;background:rgba(10,30,48,.55);border:1px solid rgba(160,220,235,.18);border-radius:99px;backdrop-filter:blur(9px);-webkit-backdrop-filter:blur(9px);width:max-content;max-width:calc(100% - 32px)}
.sitenav.float{position:fixed;top:62px;left:50%;transform:translateX(-50%);margin:0}
.viewnav .sitenav{margin-left:auto;align-items:center}`;
  document.head.append(st);
  const nav = document.createElement("nav"); nav.className = "sitenav"; nav.setAttribute("aria-label", "All pages");
  const fill = () => { for (const [label, href] of LINKS) {
    if (tabs() && href.startsWith("/app/")) continue; // the tab bar already has these
    if (!local && href === "/app/guide.html") continue; // on claude.ai the guide sits beside the page
    const a = document.createElement("a"); a.href = href.startsWith("/") ? base + href : href; a.textContent = label;
    if (!local) { a.target = "_blank"; a.rel = "noopener"; a.title = "Opens your local desk in a new tab (scripts/live.js must be running on your PC)"; }
    if (href === here) a.setAttribute("aria-current", "page");
    nav.append(a);
  } };
  const put = () => {
    fill();
    const bar = tabs();
    if (bar) { bar.style.flexWrap = "wrap"; bar.append(nav); return; }
    nav.classList.add("bar"); if (location.pathname === "/") nav.classList.add("float");
    document.body.prepend(nav);
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", put) : put();
})();
