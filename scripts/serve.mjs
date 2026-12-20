// Local preview of dist/ (no database: the page runs replays without saving).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const PORT = Number(process.env.PORT || 8123);
createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([\\/])+/, "") || "index.html";
  if (path.includes("..")) { res.writeHead(400).end(); return; }
  try {
    let body = await readFile(join(DIST, path));
    if (extname(path) === ".html" && !body.toString().startsWith("<!doctype")) {
      body = Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>${body}</body></html>`);
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" }).end(body);
  } catch { res.writeHead(404).end("not found"); }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
