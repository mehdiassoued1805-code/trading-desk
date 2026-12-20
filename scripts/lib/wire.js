// Wire: the News Monitor agent, after the trader-news skill. Display only: nothing
// here changes a trade, a veto or an official rule.
//   Headlines: Yahoo Finance's per-ticker headline RSS (no key).
//   Moves: Yahoo's chart endpoint, last price against yesterday's close.
// Headlines are leads, not facts, and are never scored. Each feed can fail alone.
const { UA } = require("./feed");

const RSS = s => `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(s)}&region=US&lang=en-US`;
const CHART = s => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=1d&interval=5m`;
const MOVE_PCT = 3; // a stock this far from yesterday's close is MOVING
// Market gauges and the drop that counts as stress for each. Thresholds are for display.
const GAUGES = [["SPY", "S&P 500", -1.5], ["QQQ", "Nasdaq 100", -2], ["BTC-USD", "Bitcoin", -4]];
const TAGS = [
  ["earnings", /\bearnings\b|\bresults\b|\bEPS\b|\bguidance\b|\bforecast\b/i],
  ["analyst", /\bupgrade[sd]?\b|\bdowngrade[sd]?\b|price target|\boutperform\b|\bunderperform\b/i],
  ["legal", /\blawsuit\b|\bsued\b|\bprobe\b|\binvestigation\b|\bantitrust\b|\bcourt\b/i],
  ["deal", /\bacqui(?:re|res|red|sition)\b|\bmerger\b|\bbuyout\b|\btakeover\b/i],
  ["capital", /\bdividend\b|\bbuyback\b|\brepurchase\b|\bstock split\b|\boffering\b/i],
  ["people", /\bCEO\b|\bCFO\b|\bresign|\bsteps down\b|\bappoint/i],
  ["risk", /\brecall\b|\bbankrupt|\bdefault\b|\bdelist|\bhack|\bbreach\b|\boutage\b/i],
  ["halt", /\bhalt(?:s|ed)?\b|\btrading (?:pause|suspen)/i],
  ["regulatory", /\bFDA\b|\bapproval\b|\bFTC\b|\bDOJ\b/i],
  ["macro", /\bFed\b|\bFOMC\b|\bCPI\b|\binflation\b|\bjobs report\b|\bpayrolls\b|\btariffs?\b|\bselloff\b|\bsell-off\b|\brecession\b/i],
];
const tagsOf = title => TAGS.filter(([, re]) => re.test(title)).map(([t]) => t);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async (url, type) => {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: type }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

const unxml = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").trim();
// RSS 2.0 items: title, link, pubDate. Anything without a title or a date is dropped.
function parseRss(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const f = k => { const x = m[1].match(new RegExp(`<${k}>([\\s\\S]*?)</${k}>`)); return x ? unxml(x[1]) : ""; };
    const at = Date.parse(f("pubDate")), title = f("title"), link = f("link");
    if (title && Number.isFinite(at) && /^https?:\/\//.test(link)) out.push({ title, link, at: Math.floor(at / 1000) });
  }
  return out;
}

function moveFrom(sym, j) {
  const m = j?.chart?.result?.[0]?.meta, price = m?.regularMarketPrice, prev = m?.chartPreviousClose ?? m?.previousClose;
  if (!price || !prev) return null;
  return { symbol: sym, price, prev, pct: Math.round((price / prev - 1) * 1e4) / 100, at: m.regularMarketTime ?? null };
}

// Market alarm: a gauge past its drop, or a third of the watchlist down 2% or more.
function stressOf(gauges, moves) {
  const why = gauges.filter(g => g.pct <= g.limit).map(g => `${g.name} ${g.pct}%`);
  const down = moves.filter(m => m.pct <= -2).length;
  if (moves.length >= 6 && down >= moves.length / 3) why.push(`${down} of ${moves.length} watched stocks down 2% or more`);
  return { on: why.length > 0, why };
}

// One full check: gauges, every ticker's move, then headlines for the tickers.
// `seen` (link -> true) keeps items already shown from coming back as new.
async function check(tickers, seen = {}, pause = 300) {
  const errors = [], gauges = [], moves = [], items = {};
  for (const [sym, name, limit] of GAUGES) {
    try { const m = moveFrom(sym, JSON.parse(await get(CHART(sym), "application/json"))); if (m) gauges.push({ ...m, name, limit }); } catch (e) { errors.push(`${sym}: ${e.message}`); }
    await sleep(pause);
  }
  for (const t of tickers) {
    try { const m = moveFrom(t, JSON.parse(await get(CHART(t), "application/json"))); if (m) moves.push({ ...m, moving: Math.abs(m.pct) >= MOVE_PCT }); } catch (e) { errors.push(`${t}: ${e.message}`); }
    await sleep(pause);
    try {
      for (const it of parseRss(await get(RSS(t), "application/rss+xml"))) {
        const x = (items[it.link] ||= { ...it, tickers: [], tags: tagsOf(it.title), fresh: !seen[it.link] });
        if (!x.tickers.includes(t)) x.tickers.push(t);
      }
    } catch (e) { errors.push(`${t} headlines: ${e.message}`); }
    await sleep(pause);
  }
  const dayAgo = Date.now() / 1000 - 86400;
  const list = Object.values(items).filter(x => x.at >= dayAgo).sort((a, b) => b.at - a.at).slice(0, 40);
  return { at: new Date().toISOString(), gauges, moves: moves.sort((a, b) => a.pct - b.pct), items: list, stress: stressOf(gauges, moves), errors };
}

// The line the News Monitor says on the space page.
function line(w) {
  if (!w) return "first check pending";
  const moving = w.moves.filter(m => m.moving).map(m => `${m.symbol} ${m.pct > 0 ? "+" : ""}${m.pct}%`);
  const fresh = w.items.filter(x => x.fresh).length;
  const head = w.stress.on ? `Market stress: ${w.stress.why.join(", ")}` : w.gauges.length ? w.gauges.map(g => `${g.name} ${g.pct > 0 ? "+" : ""}${g.pct}%`).join(", ") : "gauges unavailable";
  return `${head}. ${moving.length ? `Moving: ${moving.slice(0, 4).join(", ")}. ` : ""}${fresh} new headlines.`;
}

module.exports = { check, line, parseRss, tagsOf, stressOf, moveFrom, GAUGES, MOVE_PCT };
