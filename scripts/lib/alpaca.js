// Read-only Alpaca market data. This file has no order code and must never gain any.
// The optional paper mirror lives apart, in papermirror.js.
// Keys come from the local .env and are sent only to Alpaca's two hosts below.
const fs = require("node:fs");
const path = require("node:path");

const ENV = path.join(__dirname, "..", "..", ".env");
const DATA = "https://data.alpaca.markets";
const PAPER = "https://paper-api.alpaca.markets"; // used once, to confirm the key is a paper key

function parseEnv(text) {
  const out = {};
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i < 1 || line.trimStart().startsWith("#")) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

function headers() {
  if (!fs.existsSync(ENV)) throw new Error("No .env file in trading-desk");
  const e = parseEnv(fs.readFileSync(ENV, "utf8"));
  if (!e.ALPACA_API_KEY || !e.ALPACA_SECRET_KEY) throw new Error(".env needs ALPACA_API_KEY and ALPACA_SECRET_KEY");
  return { "APCA-API-KEY-ID": e.ALPACA_API_KEY, "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY };
}

// Errors name the status only, so a key can never reach a log.
async function getJson(url) {
  const r = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Alpaca answered HTTP ${r.status}`);
  return r.json();
}

const confirmPaperKey = async () => { await getJson(`${PAPER}/v2/account`); return true; };

// Bars for a time range, as provider rows { ts, o, h, l, c, v }: 5-minute IEX unless told otherwise. The free plan's "sip"
// feed is the full market (consolidated volume) but only up to 15 minutes ago; "iex" is live but one exchange's volume.
async function bars(symbol, startIso, endIso, { timeframe = "5Min", feed = "iex", adjustment = "raw" } = {}) {
  const rows = [];
  let token = null;
  do {
    const q = new URLSearchParams({ timeframe, start: startIso, end: endIso, limit: "10000", feed, adjustment });
    if (token) q.set("page_token", token);
    const j = await getJson(`${DATA}/v2/stocks/${encodeURIComponent(symbol)}/bars?${q}`);
    for (const b of j.bars || []) rows.push({ ts: Date.parse(b.t) / 1000, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    token = j.next_page_token;
  } while (token);
  return rows;
}

const hasKey = () => { try { headers(); return true; } catch { return false; } };

module.exports = { parseEnv, headers, confirmPaperKey, bars, hasKey };
