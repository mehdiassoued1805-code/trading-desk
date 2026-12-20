// Assemble the published layout in dist/: pages and scripts at the root,
// the shared engine under engine/, bars and catalysts as data files.
import { cpSync, existsSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, "engine"), { recursive: true });
for (const f of readdirSync(join(ROOT, "app"))) cpSync(join(ROOT, "app", f), join(DIST, f), { recursive: true }); // img/ holds the guide's screenshots
for (const f of readdirSync(join(ROOT, "src"))) cpSync(join(ROOT, "src", f), join(DIST, "engine", f));
cpSync(join(ROOT, "live", "space.js"), join(DIST, "space.js")); // the shared night sky
cpSync(join(ROOT, "live", "sitenav.js"), join(DIST, "sitenav.js")); // the all-pages menu, local desk only
cpSync(join(ROOT, "live", "cryptodraw.js"), join(DIST, "cryptodraw.js")); // the drawing tools, shared with My Practice
cpSync(join(ROOT, "data", "bars"), join(DIST, "bars"), { recursive: true });
cpSync(join(ROOT, "data", "catalysts"), join(DIST, "catalysts"), { recursive: true });
cpSync(join(ROOT, "data", "backtest.json"), join(DIST, "backtest.json"));
cpSync(join(ROOT, "data", "world-results.json"), join(DIST, "world-results.json"));
// The session-zone tests (experiments g and h), for the panel under the Chart Analysis chart.
for (const f of ["exp-g.json", "exp-h.json", "exp-an.json"]) if (existsSync(join(ROOT, "data", "shadow", f))) cpSync(join(ROOT, "data", "shadow", f), join(DIST, f));
if (existsSync(join(ROOT, "data", "live", "council.json"))) cpSync(join(ROOT, "data", "live", "council.json"), join(DIST, "council.json")); // the agents' council, for the Home page
if (existsSync(join(ROOT, "data", "lab", "lab.json"))) cpSync(join(ROOT, "data", "lab", "lab.json"), join(DIST, "lab.json")); // the forward lab, for the Home page
console.log("dist ready:", readdirSync(DIST).join(", "));
