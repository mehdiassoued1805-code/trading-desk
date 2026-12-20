// Trading Desk desktop app (Electron): a window, a tray icon and notifications around
// the engine. The engine is a separate background process (scripts/engine.js). Closing
// or quitting this app never stops it; only "Stop engine" does. Paper trading only.
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, shell, dialog, screen, powerSaveBlocker } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const DESK = "http://127.0.0.1:8124";
const ICON = path.join(__dirname, "icon.png");
const HOME = path.join(process.env.LOCALAPPDATA || app.getPath("appData"), "TradingDesk");
const SETTINGS = path.join(HOME, "settings.json");
// From this repository in development. Installed, the engine is unpacked beside its data.
// shortcut: code and data share one folder (engine/ and engine/data); split them when the books move to a database.
const ENGINE = app.isPackaged ? path.join(HOME, "engine") : path.join(__dirname, "..");
const LOGIN = app.isPackaged ? { args: ["--hidden"] } : { path: process.execPath, args: [app.getAppPath(), "--hidden"] };

let win = null, tray = null, quitting = false, blocker = null, root = ENGINE, restarting = 0;
let state = { up: false, paused: false, halted: false, stress: false, first: true };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async (url, ms = 3000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const settings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, "utf8")); } catch { return {}; } };
const save = patch => { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(SETTINGS, JSON.stringify({ ...settings(), ...patch }, null, 1)); };
const notify = (title, body) => { if (Notification.isSupported()) new Notification({ title, body, icon: ICON }).on("click", showWindow).show(); };

// ---- engine ---------------------------------------------------------------------
// Installed build only: unpack this version's engine code, and on the very first run
// copy the books and price history from an existing Trading Desk folder.
function unpack() {
  if (!app.isPackaged) return true;
  const mark = path.join(ENGINE, ".version");
  let have = null; try { have = fs.readFileSync(mark, "utf8"); } catch { /* not unpacked yet */ }
  if (have !== app.getVersion()) { fs.cpSync(path.join(process.resourcesPath, "engine"), ENGINE, { recursive: true, force: true }); fs.writeFileSync(mark, app.getVersion()); }
  if (fs.existsSync(path.join(ENGINE, "data", "forward", "state.json"))) return true;
  const from = dialog.showOpenDialogSync({ title: "Choose your existing trading-desk folder to copy its data", properties: ["openDirectory"] })?.[0];
  if (!from) return false;
  if (!fs.existsSync(path.join(from, "data", "forward", "state.json"))) { dialog.showErrorBox("Trading Desk", "That folder has no Trading Desk data. Nothing was copied."); return false; }
  fs.cpSync(path.join(from, "data"), path.join(ENGINE, "data"), { recursive: true });
  if (fs.existsSync(path.join(from, "btc-bot", "data"))) fs.cpSync(path.join(from, "btc-bot", "data"), path.join(ENGINE, "btc-bot", "data"), { recursive: true });
  if (fs.existsSync(path.join(from, ".env"))) fs.copyFileSync(path.join(from, ".env"), path.join(ENGINE, ".env"));
  return true;
}

// Starts whatever is not running. A desk that is already up (from any folder) is joined,
// not replaced: the engine script's children exit quietly when their port is taken.
async function ensureEngine() {
  const h = await get(`${DESK}/health.json`).catch(() => null);
  if (h?.root) { root = h.root; if (settings().root !== root) save({ root }); } // remember where the desk runs
  if (h) return true;
  // Desk not up yet (e.g. at login): start it from the folder it last ran from, so the app never asks for data it can reach.
  const known = settings().root;
  if (known && fs.existsSync(path.join(known, "data", "forward", "state.json"))) root = known;
  else if (!unpack()) return false;
  const log = fs.openSync(path.join(root, "data", "engine.log"), "a"); // the supervisor's own starts, exits and errors
  spawn(process.execPath, [path.join(root, "scripts", "engine.js")], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  fs.closeSync(log);
  for (let i = 0; i < 60; i++) { if (await get(`${DESK}/health.json`, 1000).catch(() => null)) return true; await sleep(500); }
  return false;
}

async function control(action) {
  try {
    const token = fs.readFileSync(path.join(root, "data", "live", "control.token"), "utf8").trim();
    const r = await fetch(`${DESK}/control?action=${action}`, { method: "POST", headers: { "x-td-token": token }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(r.status === 404 ? "this engine is an older version; stop and start it once" : `the engine answered ${r.status}`);
  } catch (e) { notify("Trading Desk", `Could not ${action}: ${e.message}`); }
  setTimeout(poll, 800);
}

// Restart: the desk and bot exit with an error code, so their launcher (engine.js or the old
// VBS loop) starts them again about 30 seconds later, on the code now on disk. A desk too old
// to know "restart" is ended by its process id; its launcher brings it back the same way.
async function restartEngine() {
  restarting = Date.now();
  notify("Restarting engine", "Back in about 30 seconds. Paper books are saved and picked up again.");
  let ok = false;
  try {
    const token = fs.readFileSync(path.join(root, "data", "live", "control.token"), "utf8").trim();
    ok = (await fetch(`${DESK}/control?action=restart`, { method: "POST", headers: { "x-td-token": token }, signal: AbortSignal.timeout(5000) })).ok;
  } catch { /* fall back below */ }
  if (!ok) { const h = await get(`${DESK}/health.json`).catch(() => null); if (h?.pid) try { process.kill(h.pid); ok = true; } catch { /* not ours to end */ } }
  if (!ok) { restarting = 0; notify("Trading Desk", "Could not restart the engine. Use Stop engine, then Start engine."); }
  setTimeout(poll, 800);
}

// ---- status, tray and notifications -------------------------------------------------
async function poll() {
  const hub = await get(`${DESK}/hub.json`, 5000).catch(() => null);
  const wire = hub ? await get(`${DESK}/wire.json`).catch(() => null) : null;
  const next = { up: !!hub, paused: !!hub?.safety?.paused, halted: !!hub?.safety?.halted && !hub.safety.paused, stress: !!wire?.stress?.on };
  const quiet = Date.now() - restarting < 120000; // a restart's own down-and-up is not news
  if (quiet && next.up && !state.up) { restarting = 0; notify("Engine restarted", "The desk is scanning again on the latest code. Paper trading only."); }
  if (!state.first && !quiet) {
    if (state.up && !next.up) notify("Engine stopped", "No simulated trading is running. Use the tray icon to start it.");
    if (!state.up && next.up) notify("Engine running", "The desk is scanning again. Paper trading only.");
    if (!state.halted && next.halted) notify("Safety halt", `${hub.safety.reason}. No new simulated entries.`);
    if (!state.stress && next.stress) notify("Market stress", (wire.stress.why || []).join(". ") || "The News Monitor flagged market stress.");
  }
  if (next.up && win && !local(win.webContents.getURL())) win.loadURL(`${DESK}/terminal`); // the engine came back
  state = next;
  buildTray();
}

function buildTray() {
  const line = !state.up ? "Engine: stopped" : state.halted ? "Engine: SAFETY HALT" : state.paused ? "Engine: running, new entries paused" : "Engine: running";
  tray.setToolTip(`Trading Desk (paper only)\n${line}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Trading Desk", click: showWindow },
    { type: "separator" },
    { label: line, enabled: false },
    !state.up ? { label: "Start engine", click: async () => { if (!(await ensureEngine())) notify("Trading Desk", "The engine did not start. See data/live.log."); poll(); } }
      : state.paused ? { label: "Resume new entries", click: () => control("resume") } : { label: "Pause new entries", click: () => control("pause") },
    { label: "Restart engine", enabled: state.up, click: restartEngine },
    { label: "Stop engine…", enabled: state.up, click: () => {
      const go = dialog.showMessageBoxSync({ type: "warning", buttons: ["Stop engine", "Cancel"], defaultId: 1, cancelId: 1, title: "Stop engine",
        message: "Stop the desk?", detail: "Nothing is scanned or simulated until you start the engine again. Open paper positions stay in their books and are picked up on the next start." });
      if (go === 0) control("stop");
    } },
    { type: "separator" },
    { label: "Start with Windows", type: "checkbox", checked: app.getLoginItemSettings(LOGIN).openAtLogin, click: i => app.setLoginItemSettings({ ...LOGIN, openAtLogin: i.checked }) },
    { label: "Keep PC awake while this app runs", type: "checkbox", checked: !!settings().keepAwake, click: i => { save({ keepAwake: i.checked }); awake(); } },
    { type: "separator" },
    { label: "Quit app (engine keeps running)", click: () => { quitting = true; app.quit(); } },
  ]));
}
function awake() {
  if (blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; }
  if (settings().keepAwake) blocker = powerSaveBlocker.start("prevent-app-suspension");
}

// ---- window -------------------------------------------------------------------------
const local = url => { try { const u = new URL(url); return u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname) && ["8124"].includes(u.port); } catch { return false; } };
const outside = url => { if (/^https:\/\//.test(url) || /^obsidian:\/\/open\?vault=agents&/.test(url)) shell.openExternal(url); }; // the terminal links each bot to its vault note
const visible = b => b && screen.getAllDisplays().some(d => b.x < d.workArea.x + d.workArea.width && b.x + b.width > d.workArea.x && b.y < d.workArea.y + d.workArea.height && b.y + b.height > d.workArea.y);
const DOWN = "data:text/html;charset=utf-8," + encodeURIComponent(`<body style="background:#0b1020;color:#c9d4f0;font:16px Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>The engine is not running</h2><p>Right-click the Trading Desk icon near the clock and choose <b>Start engine</b>.</p></div></body>`);

function createWindow() {
  const s = settings();
  // The Desk Terminal: a full window with no menu bar (Alt shows it; F11 goes full screen).
  win = new BrowserWindow({ width: 1440, height: 900, minWidth: 900, minHeight: 600, ...(visible(s.bounds) ? s.bounds : {}), show: false, title: "Desk Terminal", icon: ICON, backgroundColor: "#000000",
    autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  if (s.maximized ?? true) win.maximize(); // full window until the user picks another size
  if (s.fullScreen) win.setFullScreen(true);
  win.on("page-title-updated", e => e.preventDefault());
  win.loadURL(`${DESK}/terminal`);
  win.webContents.on("did-fail-load", (e, code, desc, url, main) => { if (main && local(url)) win.loadURL(DOWN); });
  win.webContents.on("will-navigate", (e, url) => { if (!local(url)) { e.preventDefault(); outside(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (local(url)) win.loadURL(url); else outside(url); return { action: "deny" }; });
  // Closing the window keeps the app in the tray; the engine is untouched either way.
  win.on("close", e => { save({ bounds: win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: win.isFullScreen() }); if (!quitting) { e.preventDefault(); win.hide(); } });
}
function showWindow() { if (!win) createWindow(); win.show(); if (win.isMinimized()) win.restore(); win.focus(); }

const page = (label, url, accelerator) => ({ label, accelerator, click: () => { showWindow(); win.loadURL(url); } });
const MENU = [
  { label: "Desk", submenu: [page("Terminal", `${DESK}/terminal`, "Ctrl+1"), page("Trading Hub", `${DESK}/hub`, "Ctrl+2"), page("Agents", `${DESK}/`, "Ctrl+3"), page("Tables and health", `${DESK}/details`, "Ctrl+4"), page("Chart analysis", `${DESK}/app/`, "Ctrl+5"), page("My practice", `${DESK}/app/#practice`, "Ctrl+7"),
    { type: "separator" }, { label: "Restart engine", accelerator: "Ctrl+Shift+R", click: restartEngine },
    { type: "separator" }, { label: "Close window", accelerator: "Ctrl+W", click: () => win?.close() }] },
  { label: "View", submenu: [{ label: "Back", accelerator: "Alt+Left", click: () => win?.webContents.navigationHistory.goBack() }, { label: "Forward", accelerator: "Alt+Right", click: () => win?.webContents.navigationHistory.goForward() },
    { role: "reload" }, { type: "separator" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "resetZoom" }, { role: "togglefullscreen", accelerator: "F11" }, { type: "separator" }, { role: "toggleDevTools" }] },
];

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId(app.isPackaged ? "local.tradingdesk" : process.execPath);
  app.on("second-instance", showWindow);
  app.on("window-all-closed", () => { /* stay in the tray */ });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(MENU));
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.on("click", showWindow);
    buildTray();
    awake();
    const ok = await ensureEngine();
    createWindow();
    if (!process.argv.includes("--hidden")) win.once("ready-to-show", () => win.show());
    if (!ok) notify("Trading Desk", "The engine did not start. See data/live.log.");
    await poll();
    state.first = false;
    setInterval(poll, 10000);
  });
}
