# Operations

## Desktop app

`node desktop/tool.js dev` opens Trading Desk in its own window with a tray icon. It is an Electron app: the window is drawn by a bundled Chromium, and no browser or terminal is needed. Paper only.

- **The engine is separate.** `scripts/engine.js` runs the desk and the BTC bot in the background and restarts either one 30 seconds after a crash. Closing the window hides it in the tray; quitting the app leaves the engine running. Only "Stop engine" in the tray menu stops it. Its own log is `data/engine.log`.
- **Tray menu:** open the window, pause or resume new entries, stop or start the engine, start with Windows, keep the PC awake, quit.
- **Pause new entries** blocks new simulated positions in every paper book and the BTC bot. Open positions keep following their exits. The pause survives a restart and is lifted by Resume. The pages show it in the same red bar as a safety halt.
- **Controls need a token.** `POST /control?action=pause|resume|stop` on port 8124 is refused without the token in `data/live/control.token`. Every use is written to `data/live/audit.jsonl`. The engine enforces the pause; the app only asks.
- **Notifications:** engine stopped or back, safety halt, BTC bot stopped, market stress from the News Monitor.
- **Menu:** Desk (Ctrl+1 to Ctrl+5 for Hub, Agents, Tables, Chart analysis, BTC bot) and View (back, forward, reload, zoom, full screen).
- **Old launcher.** `Trading Desk Live.vbs` in the Startup folder still starts the engine at login. The app joins a desk that is already running and starts only what is missing, so the two do not collide. Once "Start with Windows" is ticked in the tray menu, the Startup copy can be deleted.
- **Build.** `node desktop/tool.js dist` writes `TradingDesk.exe` (in `win-unpacked`) and `TradingDesk Setup 0.1.0.exe` to `%LOCALAPPDATA%TradingDesk-builddist`. Electron and the build tools are installed there too, outside the project folder. Only code is packaged: no books, price history, keys or logs.
- **Installed copy.** It keeps its engine and data in `%LOCALAPPDATA%TradingDeskengine`, outside the install folder, so an update or uninstall leaves the data alone. On its first start with no desk running it asks for an existing trading-desk folder and copies `data`, the bot's state and `.env` from it. The uninstaller does not ask about data: it never touches that folder.
- **Not done yet:** light theme, cancel pending orders, stop one strategy, emergency stop, and the installed copy taking over from this folder.

## Trading Hub

The desk home at `http://localhost:8124/` is a space view of the agents: bright pulses are recorded decisions, and the moving stars are decoration. All tables and panels are at `/details`. `http://localhost:8124/hub` lists every program, session and paper balance. The desktop shortcut runs `scripts/open-hub.vbs`, which starts the desk and BTC bot if they aren't running, then opens the hub. Everything on it is paper only.

## Wire, the News Monitor

A new agent beside News, built from the trader-news skill. Every 10 minutes it reads Yahoo's headline feed for the 20 US tickers and each ticker's move from yesterday's close, plus SPY, QQQ and BTC. It glows red for market stress: S&P 500 down 1.5%, Nasdaq 100 down 2%, Bitcoin down 4%, or a third of the watchlist down 2% or more. Stocks 3% or more from yesterday's close are marked moving. Click its orb, or open a session page, to see the headlines.

Display only. It never changes a trade, a veto or an official rule, and headlines are never scored. The News agent's calendar and earnings blackouts are unchanged. State is in `data/live/wire.json`; `/wire.json` serves the last check.

## Time Machine

After the trader-timemachine skill. Before a practice entry it looks up how the same method did on the same market over the previous 60 days, in replay only. With 8 or more past trades averaging below 0R, the setup is skipped. Rules were fixed before the study ran.

- `node scripts/replay-book.js --timemachine` walks forward day by day, so each day sees only earlier days. It writes `data/timemachine-study.json` and the history in `data/timemachine-history.json`. The desk reruns it after each official run.
- Result on Nov 9, in dollars, half 1 and half 2: Europe −$12,044 and −$14,581 plain, −$1,037 and −$10,162 filtered. Asia and US were better on one half and worse on the other. So it is on only for the Europe practice book. Six tries with two passes, both in Europe, so it may be luck.
- Still a loss after filtering. It never touches the four €50 accounts, the Focus books or Hyperliquid.

## BTC bot filters

From Nov 9 the bot buys a golden cross only above the 200-candle average, and waits 12 candles (1 hour) after a sell. `node btc-bot/study.js` tests this on about 17 days of Hyperliquid 5-minute candles. Both halves lost less: −12.7% to −6.1%, and −21.8% to −8.1%, against −4% holding. It loses less only by trading less, about 40% as often. It still loses money.

## What runs by itself

The PC must be on, awake and logged in. On Nov 5 Windows sleep paused the desk from 04:06 to 09:27 and from 09:28 to 11:28, so signals arrived late and were rejected as stale. The page counts these pauses. To avoid them, set sleep to Never when plugged in. Claude and the dashboard can stay closed.

| Job | Trigger | Needs Claude |
|---|---|---|
| Start the desk | Windows login, Startup folder | No |
| Restart after a crash | `scripts/engine.js`, 30 second wait | No |
| Scan bars, grade, plan, risk check, paper fills | Every 30 seconds in open sessions, every 5 minutes when closed | No |
| Calendar and earnings refresh | Start, then every 6 hours | No |
| Official daily run and Coach review | About 25 minutes after the US close, after midnight, and after a restart | No |
| Obsidian notes | After each new bar and each official run | No |
| Copy results to the claude.ai page | `trading-desk-forward-test`, about 10:11 on weekdays | Yes: needs the app open |

If the PC was off, the official run catches up on the next start. Live books cannot catch up: a missed session has no book, because decisions are never written after the fact.

## Desk-wide risk and the agents' work queue (Dec 1, 2026)

| Job | Trigger | Writes |
|---|---|---|
| Risk Manager across every bot and both demos (`scripts/lib/deskrisk.js`) | Every 30 s in `live.js`, ledgers read at most once a minute | `data/risk/risk.json`; `data/risk/halt.json` on a halt |
| Risk alarms to the phone | Each 5-minute pass of `alerts.js`, each new alert or halt once | Telegram |
| Agents' work cycle (`scripts/desk-work.js`) | Hourly, after `bot-memory.js` | `data/memory/work.json`, `work.jsonl` (append only), vault `Work Queue.md` |

- **Risk levels:** ok, watch, alert, halt. Only halt stops anything: while `halt.json` is in force (to the end of the UTC day), `mt5_bridge.py order` refuses every new desk order. Halts apply to the main demo only (the one account the desk places orders on); the same limit on the gold demo is an alert, because the robots there are yours. It never closes a trade. Limits: day -5% (watch -3%), money at the stops 25% (alert 15%; raised from 8% on Dec 1 at the user's request so the trend test can hold 9 markets at 2%), margin level 150% (alert 300%), one bet across bots 5%. The Coach reviews a bot every 5 new closed trades (was 25); the model's second opinion stays every 25.
- **What the ledger now reports** (`mt5_ledger.py`, read-only): which robots are attached and on which chart (from the terminal journal, reset at each terminal start), the last line each robot logged itself (for example "AUTO OFF"), whether Algo Trading is on, margin, and the money at each position's stop. No robot was edited for this.
- **Work queue:** event triggers (25 new trades on a bot, a risk check, a mistake shared by several bots, a new paper on a bot's topic, a council motion that lacked evidence) become tasks with an owner, a priority and dependencies. A question already answered is never run again (counted as a repeat avoided). Market Regime's findings use Holm's correction; each is re-checked by the Head Trader on the newer half of the trades before it counts as a validated lesson. A validated weakness becomes a proposal only if `scripts/lib/recall.js` finds no failed test like it; proposals wait for your yes and change nothing.
- **Council:** each motion now gets a challenge round (assumptions, missing evidence, the argument against, what the records say), and the Risk Manager's no is a veto.
- **Language models (advisory, off until you add a key).** Add to `trading-desk/.env`: `ANTHROPIC_API_KEY=<your key>` and optionally `LLM_DAILY_USD=1` (the default cap). `LLM=off` turns them off. Code: `scripts/lib/llm.js` (SDK `@anthropic-ai/sdk` 1.9.0, pinned, installed with `--ignore-scripts`), `scripts/lib/advisors.js`. Routes: routine Haiku 5.5 (low effort), analysis Sonnet 5.5 (medium), research and council Opus 5.5; overload, rate limits and refusals move down each route's fallback chain (Opus and Sonnet also use the API's server-side refusal fallback). The cap is checked before every call; every call is logged with its cost in `data/llm/usage.jsonl`; at most 8 model calls an hour. Work they do, always beside the fixed rule and never instead of it: the Coach's second opinion on each bot review, the Researcher's reading of new papers against the standing findings (paper text is passed as untrusted data), an independent Council vote and objection per motion, and the Head Trader's daily synthesis, whose research questions become new tasks. A dissent is recorded, never acted on. Any number a model writes that is not in its evidence is reported as unverified.
- **A free key from another provider** (anything that speaks the OpenAI chat format). In `.env`: `LLM_PROVIDER=gemini` (or `groq`, `openrouter`, `mistral`, `cerebras`; or `LLM_BASE_URL=<url ending in /v1>` for another) and `LLM_API_KEY=<key>`. Then `node scripts/model-bench.js --models` lists the chat models the key can use, `--run` compares up to four of them on the desk tasks (or the ones you name in `LLM_MODELS=a,b`), and `--apply` gives each route its best one; or set `LLM_MODEL=<name>` to use one model everywhere. Free tiers are capped by calls (`LLM_DAILY_CALLS`, default 200) and paced (`LLM_MIN_GAP_MS`, default 4000); a rate-limited question waits for the next hour. Calls cost $0 unless you set `LLM_PRICE_IN`/`LLM_PRICE_OUT` ($ per million tokens). Free tiers often keep and train on what you send: the desk sends bot records and paper abstracts, never keys, account numbers or personal data.
- **Choosing models on evidence:** `node scripts/model-bench.js` lists 23 desk tasks with exact answers (forward-test verdicts, losing-run odds, repeats of known failures, summaries graded on unverified numbers); `--run` scores Haiku, Sonnet and Opus on them (stops at `--max-usd`, default $0.50; result in `data/llm/bench.json` and vault note Models); `--apply` writes the recommended routes to `data/llm/routes.json` (cheapest model within 10 points of the best for routine, 5 for analysis, the best for research and council).
- **Several free keys (Dec 2):** add more providers next to the first one in `.env` with a number: `LLM2_PROVIDER=groq`, `LLM2_API_KEY=<key>`, `LLM2_MODEL=<model>` (or `LLM2_MODELS=a,b`), optional `LLM2_DAILY_CALLS` and `LLM2_MIN_GAP_MS`; then `LLM3_…` up to `LLM9_…`. Each key keeps its own daily calls and pace. A question goes first to the key with the most of its day left and moves to the next when one is busy, rate-limited, too small for the question or used up; the desk's calls an hour grow with the number of keys. The model bench (`model-bench.js`) still measures the first key only; to bench another provider, put it in `LLM_*` for the run. A key's model names: `node scripts/model-bench.js --models` with that provider in `LLM_*`, or the provider's own model list.
- **Gold Buttons exit lab (Dec 2):** `py -3 scripts/gold_ticks.py 8 XAUUSD.ecn`, then `node scripts/exit-lab.js`. Every AI key proposes exit settings (give-back, stall, loss limit, win cap, minutes); fixed code replays each on every real Gold Buttons round on the demo's 1-second bid/ask with the robot's own ExitWhy order (`scripts/lib/exitlab.js`), against today's settings on the same rounds; then each AI sees everyone's results and refines. Registered as `ai-exit`. A setting passes only if better in both halves, Holm p < 0.05 over the run, and on 4+ trading days; then it is a proposal and you change the inputs yourself (F7). Result: `data/shadow/exit-lab.json`, vault note Gold Buttons exits.
- **The AI's rule ideas (Dec 2):** once a day the Researcher asks the model for one new rule, in a fixed form only (`scripts/lib/ideabook.js`): 1-4 of the demo's markets, H1/H4/D1, long or short, up to three conditions from a menu (RSI, average, breakout, ATR gap), an ATR stop and target, a time limit. Anything outside the form is refused; the model never writes code. Fixed code registers the rule (family `ai-idea`), backtests it on the demo's own bars, spreads and swaps, and records the result. Promising (both halves 100+ trades and above 0, newer half t >= 2) only writes a proposal that waits for your yes; a failed idea stays in the registry so the model sees it and is not repeated. One model call a day.

## When something fails

- **Provider down or rate limited:** the failure is counted on the page. After a 429 the desk pauses all requests for 5 minutes.
- **Stale data:** HYDRA vetoes new entries. Open paper positions keep being managed from later bars.
- **State or book unreadable, or a book cannot be saved:** a safety halt stops new entries and shows a red bar on the page. Restart the desk after fixing the file. Each JSON file keeps a `.bak` copy.
- **Market holiday:** NYSE closures and early closes are listed in `TD.NYSE` and need extending each year. A listed closure keeps the US session closed whatever the feed says. Half days never enter the official test, because only sessions ending at 15:55 count.
- **Two official runs at once:** the second exits. A lock from a dead process is taken over.

## Practice books

One separate book per session: Asia, Europe and US. Each started at $100,000 and, from Nov 11, carries its balance from day to day, so position sizes follow the running total. It runs every method at once with delayed fills. They never touch the four €50 accounts or the 7-day test.

- Limits, doubled on Nov 12 at the user's request: 0.5% risk per trade, 12 open positions, 4 in one correlated group, stop after 12 losses in a row or a 6% day loss. The Focus and Hyperliquid books share them. The accounts keep 1%, 3 positions, 3 losses and 3%.
- Two fill rules, practice books only. A stop closer than 0.05% of the price is cancelled, because a normal spread would hit it. On near real-time data (US and Hyperliquid) a fill more than 5 minutes after the signal is cancelled.
- `node scripts/replay-book.js --practice` replays past sessions at each region's usual delay and writes `data/practice-study.json`. Replay only: not a forecast.
- More trades do not mean more profit. The books' job is evidence. With negative-edge methods, more trades lose faster.
- The Coach reviews each region after its session. A method is paused only if the book without it beats the whole book by 0.03R on both halves, with 40 or more of its trades in each half, one pause at a time. Pauses are per region in `data/live/practice.json`, never apply to the fixed accounts, and are removed by editing that file.
- Only the US book reaches Alpaca, which has no Europe or Asia stocks. The other two show on the local page.
- World prices are indexed, so those trades show percentage moves on indexed prices, not market prices. Currency moves are ignored.

## Lessons: the Coach sizes practice trades by their record

Before each practice entry the Coach reads that book's own closed trades from earlier days, split in two by date. It looks at three traits: the method, the side, and the time of day (first 90 minutes, midday, afternoon). A trait with 8 or more trades in each half is cut to half risk when both halves average −0.15R or worse, and pressed to 1.5 times when both average +0.15R or better. A trade's size is the product of its traits, between 0.25 and 2 times. Nothing is skipped, so a cut trait keeps trading small and can earn its size back. The method's record also fills the Head Trader's "Historical evidence" check, which used to fail on every trade.

- `node scripts/replay-book.js --lessons` walks forward over past sessions and writes `data/lessons-study.json`. Rules were fixed before it ran.
- Result on Nov 12, dollars, half 1 and half 2. More risk alone: Asia −$4,795 and +$16,072 (old limits −$3,853 and +$3,049), Europe −$3,525 and −$14,134 (old −$14,040 and −$10,739), US −$13,890 and −$13,078 (old −$6,525 and −$11,413). So more risk made the US worse on both halves, and the worst day about doubled everywhere. It is on because the user asked for it, not because the replay supports it.
- With the new limits, lessons beat no lessons on both halves in Asia and the US, and were mixed in Europe. So lessons are on for the Asia and US practice books only. Against the old limits, lessons alone were mixed in every region. Eighteen comparisons on the same history: a pass can be luck.
- The minimum stop was better on both halves in Asia and the US and mixed in Europe. The late-fill rule has only 18 live trades behind it (all losers) and can't be replayed, because a replay's delay is constant.
- Tried and rejected: cancelling a fill that has drifted close to its stop. Those trades made money in the live books, so the rule was not added.
- The four €50 accounts, their Coach gate and the official test are unchanged.

## Designing around the delay

Yahoo's Europe and Asia data is delayed by exchange licensing, 15 to 20 minutes, and no free real-time source was found. So those sessions use setups that tolerate it.

- `node scripts/delay-study.js` replays every method, target, window and entry type at 20 minutes of delay, after estimated spread, on both halves with 40 or more trades in each. It writes `data/delay-study.json`.
- Limit entry never chases. It waits for a bar that started after receipt to trade back through the signal price, and expires after 30 minutes.
- Passing setups run as Focus books beside the volume books: Europe ABCD, 2R, mornings, limit (+0.37R and +0.15R on about 2 trades a day), and Asia opening-range breakout, 1R, limit (+0.02R and +0.03R on about 5 a day). 4 of 224 combinations passed, so these may be luck. Only forward results can show otherwise.
- The official Europe account uses the same ABCD 2R mornings idea, long only, chosen before this study.

## Hyperliquid books

Paper books on near real-time data during Asia hours (00:00 to 06:30 UTC), Europe hours (08:00 to 14:30 UTC) and, from Nov 12, US hours (14:30 to 21:00 UTC). Every window trades the index, commodity and currency markets: S&P 500, Nasdaq 100, Nikkei 225, gold (XAU/USD), silver, platinum, copper, WTI and Brent oil, natural gas, EUR/USD, USD/JPY, plus BTC, ETH and SOL. Asia and Europe add a few local stocks. They started at $100,000 and carry their balance from day to day, with the practice limits. Hub tiles show the total since $100,000 and today's change. Candles come from Hyperliquid's public info endpoint: no key, no account, and no orders. Fills are simulated in the paper book.

- These are perpetual contracts that track an asset, not real shares or exchange-listed futures (no CME gold or ES contract). They can drift from the real stock, especially when its exchange is closed.
- Funding and trading fees are not charged to the books. `node scripts/hl-study.js` estimates fees at 0.10% a round trip, on the candles stored in `data/hl`.
- Candles are stored as they arrive, so history grows past what Hyperliquid serves.
- The windows follow UTC, so they shift against local exchange hours when clocks change.

## Alpaca paper mirror

Off by default. With `ALPACA_MIRROR=on` in `.env`, the desk copies the $100,000 practice book to the Alpaca paper account, so they can be watched at app.alpaca.markets on a phone. Check first with `node scripts/lib/papermirror.js`, which sends nothing.

- It can reach only paper-api.alpaca.markets, and refuses an account number that doesn't start with PA.
- It copies decisions and never makes them. Failures show on the page and never affect the desk or official accounts.
- US stocks only. Europe and Asia can't appear there.
- Sizes are the practice book's dollars, in whole shares, at most $50,000 an order. Each day sizes from $100,000, whatever Alpaca's balance has drifted to.
- Alpaca's fills are simulated too, and differ from the book's. Exits follow the book, up to several minutes late.
- The practice book holds one position per ticker, so Alpaca's netting per ticker can't mix them. Don't trade by hand in that account: the mirror tracks only its own orders.
- Everything is closed at 15:50 ET, because the desk's own end-of-session exit arrives after the close. Remove the line from `.env` and restart to turn it off.

## Optional always-on server

Not set up. It would remove the need to keep the PC on, but it has a cost, so it needs your approval first. Any small server that runs Node 22 works: copy this folder, run `node scripts/live.js` under a service manager, and keep port 8124 private.

## Market data

Yahoo's chart endpoint is free, unofficial and states no delay. On Nov 4 US bars arrived close to real time; Europe and Asia lagged about 15 to 20 minutes. A better feed needs an account: Alpaca's free tier covers US stocks only, and its benefit can't be measured until you create the account and put keys in a local `.env`. No European or Asian free intraday feed was found.

## Replay study: what the data says

Past sessions through the live chain, 0 and 20 minute delay. See `data/replay-study.json` and the page.

- A 20 minute delay hurts a lot. Asia's result goes from positive to negative at that delay, so a positive official Asia result may not be reachable in practice.
- Grade A is not reliably better. It is worse in Europe and passes the Coach's gate in 1 of 8 comparisons (Crabel at 0 minutes), and not at the 20 minute delay that resembles real conditions. With eight comparisons, one pass can be luck.
- Evidence is checked on the same history as this study, so it adds no independent proof. No grade changes any account.

## Verification status

| Item | Status |
|---|---|
| Live desk in a real US session | Verified Nov 4 for the live view. New paper books: IMPLEMENTED, LIVE VERIFICATION PENDING |
| Autostart after a real reboot | IMPLEMENTED, LIVE VERIFICATION PENDING. Start script and crash restart tested; a real reboot has not been done |
| Europe and Asia processing | IMPLEMENTED, LIVE VERIFICATION PENDING for the first official day (Nov 5, counted after midnight) |
| Daily run saves official results | Verified locally for Nov 4, without Claude. Copy to the page: LIVE VERIFICATION PENDING |
| Approve and Reject buttons | Verified with a stand-in database on the real page code. Real database: LIVE VERIFICATION PENDING |
| Live chart | Verified on the local page. Liquid chart inside claude.ai: not verified |
| Obsidian | Live and Days notes verified. Charts and Homepage plugins are not installed; the notes do not need them |
| Data reliability | Implemented and tested with made-up bad bars |
| Better free feeds | Researched; none usable without an account |
| News and calendar | Calendar and earnings fetch verified. Blackout behaviour in a live session: LIVE VERIFICATION PENDING |
| Desk Live Paper | IMPLEMENTED, LIVE VERIFICATION PENDING: needs a running US session |
| Live against official | Nov 4 matched exactly (Crabel and TJR). Nov 3's gap was the tie-break date, fixed earlier |

## Limits

- The world accounts use a bar clock from each exchange's open, so limits across Tokyo, Hong Kong and Seoul are approximate, and Tokyo's lunch break is compressed.
- Books size positions in euros and ignore intraday EUR/USD moves.
- Headlines are shown but not scored. Earnings cover US tickers only.
- The test is too short to prove anything: about 150 trades are needed to see a 0.2R edge.
