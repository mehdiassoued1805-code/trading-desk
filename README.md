# Trading Desk

A paper and demo trading desk for testing whether trading strategies really work. It never trades real money: fills are simulated, and the optional broker links refuse anything but a paper or demo account.

Most published strategies fail here, and the failures stay in the code. A setup counts as an edge only after 300 or more trades, with estimated costs taken off.

**This is research software, not financial advice. No strategy in it has been shown to make money.**

## Run it

Needs Node 22 or newer. Built and used on Windows.

```
npm ci --ignore-scripts
node --test tests/                # tests that need price data are skipped until you download it
node scripts/fetch-bars.mjs       # 5-minute US bars from Yahoo's unofficial endpoint -> data/bars/
node scripts/fetch-world.mjs      # Europe, Asia, currencies and crypto -> data/world/
node scripts/live.js              # the desk, at http://localhost:8124
node scripts/engine.js            # the desk and its bots, restarted after a crash
node desktop/tool.js dev          # the desktop app
```

## What is not included

- **Market data.** The price files belong to their providers, so none are in this repository. The `experiment-*.js` scripts each say at the top which data they need.
- **The BTC bot** that some pages mention.
- **Logs and trade history**, except the result summary of the first €50 paper accounts (`data/forward/state.json`).

Some integration tests check days from October and November 2026. Yahoo serves only about 60 days of 5-minute bars, so those tests can fail with newer downloads.

## Optional settings

Put these in `.env`, which git ignores. Nothing here is needed to run the desk.

| Setting | For |
|---|---|
| `ANTHROPIC_API_KEY`, `LLM_DAILY_USD` | Advisory model opinions, with a daily spending cap |
| `TELEGRAM_BOT_TOKEN` | Alerts on your phone |
| `LSE_KEY`, `DATABENTO_API_KEY` | Licensed market data for some experiments |

The gold tick scripts read `MT5_GOLD_PATH` and `MT5_GOLD_LOGIN` from the environment. The MetaTrader robots in `mt5/` need your own demo account number in their `OnlyAccount` input. Notes are written to `vault/`. See [docs/OPERATIONS.md](docs/OPERATIONS.md) for the rest.

## The decision chain

The eight original agents remain. ATLAS, LUMEN, APOLLO, HYDRA and CLAUDE are functional names for the improved parts, not new services.

```
Market Regime > ATLAS > LUMEN > News check > APOLLO > HYDRA > Head Trader > paper fill > Coach
```

| Name | Existing agent | Job | Code |
|---|---|---|---|
| ATLAS | Chart Scanner | Scans closed bars, reports status and data age per instrument | `TD.atlasScan`, `TD.atlasRow` |
| LUMEN | Part of the pipeline | Grades a signal from eight pass or fail checks | `TD.lumen` |
| APOLLO | Entry Timer, Exit Planner | Builds one complete plan; an incomplete plan cannot trade | `TD.apolloPlan`, `TD.planMissing` |
| HYDRA | Risk Manager | Hard limits with a final veto | `TD.hydra` |
| CLAUDE | Head Trader | A fixed decision table | `TD.headTrader` |
| Coach | Coach | Lessons, patterns, proposal gate | `TD.forwardCoach`, `TD.coachPatterns`, `TD.gradeGate` |

The chain has no language model. The Head Trader is named CLAUDE on the diagrams, and it is a table of rules. A Claude API call was not added: it would add cost and non-determinism and has no measured benefit here.

### LUMEN grades

Hard checks: strategy match, structure against VWAP, reward to risk, data quality. Soft checks: market confirmation, volume, volatility band, historical evidence.

- **Grade A:** every hard check and at least 3 of 4 soft checks.
- **Grade B:** every hard check and exactly 2 soft checks.
- **Grade C:** everything else.

A grade counts passed checks. It is not a probability and is never shown as one.

### Head Trader decisions

- **APPROVE PAPER TRADE:** HYDRA passed and the book's policy is met.
- **WAIT FOR CONFIRMATION:** Grade B, or an event blackout. Checked once more on the next bar.
- **REQUEST RE-EVALUATION:** data too old. Checked once more on the next bar.
- **REJECT TRADE:** a HYDRA veto, an incomplete plan, or a failed grade.

No path turns a HYDRA veto into an approval, and a test checks every combination.

### HYDRA limits

1% risk per trade, -3% daily loss including open trades, 3 open positions, stop after 3 losses in a row, no adding to a held ticker, at most 2 open positions per correlated group, 4x buying power, data under 30 minutes old, session open. Missing essential data is a veto. Settings are in `TD.DEFAULT_RULES` and `TD.DESK_POLICY`.

The correlated groups are a judgement from each company's sector, not a measurement. The 4x buying power is an assumption.

## Practice books

Each session (Asia, Europe, US) has a separate $100,000 book that runs every method at once to collect evidence faster. They have their own limits, and the US book is copied to the Alpaca paper account. See docs/OPERATIONS.md. It does not affect the four €50 accounts.

## Three kinds of result

| Result | When decided | Fills | Where |
|---|---|---|---|
| Official | After the session | Next bar's open | `data/forward/` |
| Live view | During the session | Same as official, estimate only | Page and Obsidian `Live/` |
| Paper books | Bar by bar, forward only | First bar that started after the signal was received | `data/live/books/`, `data/decisions/` |

Official results are never rewritten. Each account has two books: `mirror` uses the account's rules and `gradeA` takes only Grade A signals. Books are a separate €50 record and do not touch official balances.

Data modes: **historical replay**, **delayed paper simulation** and **verified live-data simulation**. The last one is not available: Yahoo's endpoint is unofficial and states no delay.

## Costs

Official equity stays gross, as the test began. `state.costReport` and the page show the result after two estimates from `TD.COST_MODELS`: a zero-commission app, and a $1 minimum per order. These are assumptions, not broker quotes. The minimum per order would consume a €50 account quickly.

## Coach gate

A rule change must beat the current rules by at least 0.03R a trade on both historical halves, with at least 40 trades in each. The gate on Grade A uses the same numbers, and a pass is only a proposal: nothing applies it. Only the Crabel account may change, through the original daily gate. TJR, Europe and Asia are fixed.

## Code

- `src/`: the engine shared by Node and the pages. `quality.js` checks data and costs, `desk.js` is the chain, `paperbook.js` the forward-only book.
- `scripts/`: the live desk, the studies and the experiments. `scripts/lib/`: feeds, storage, news and live state.
- `live/` and `app/`: the pages. `desktop/`: the Electron app. `mt5/`: MetaTrader 5 demo robots and indicators.
- `tests/`: unit and integration tests.

## Licence

MIT, see [LICENSE](LICENSE).
