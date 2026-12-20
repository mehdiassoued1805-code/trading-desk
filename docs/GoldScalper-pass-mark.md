# GoldScalper 2.0: pass mark and signals

Written on 25 November 2026, before any replay. It does not change after this.

## Pass mark (the user's)

A signal passes only if all of these hold for the one version chosen for it:

1. At least 300 trades (all replayed days).
2. Average trade after all costs above zero, with its 95% range above zero (all replayed days, the day as the independent unit).
3. Profit factor of at least 1.15 on the most recent 30% of the days, which are never used to choose anything.
4. At least 50% of the days with trades end with a profit (all replayed days).
5. Wrong-direction entries: 0.

10 to 40 trades a day is a target, not part of the pass mark.

## Data

Every tick of the demo broker's XAUUSD.ecn, 109 whole days, 24 June to 23 November 2026 (broker time). Older 70%: 76 days, used to choose. Newest 30%: 33 days, looked at once, at the end. The first 10 days only fill the spread table. The newest days were seen by earlier tests of other signals, not by these.

## Costs

The real spread of each tick. Commission: $0, as charged on the demo. Every fill is 1 tick ($0.01) worse, also the profit orders. Every entry fills on the first tick at least a quarter of a second after the decision.

## Rules that are the same for every signal

- One function gives BUY, SELL or NONE, from closed candles only. The order takes its direction only from it. Right before sending it is asked again with the fresh price; the entry is cancelled if it does not match, if price is more than a quarter of the target away from the candle's close, or if the first price comes more than 60 seconds after the candle closed.
- Cost gate: profit target at least 3 times the round trip (spread now, commission, 2 ticks). No entry when the spread is above the 80th percentile of the same hour over the previous 10 days.
- Target, stop and time limit are fixed at entry; the stop is never more than the target. Nothing is closed by hand.
- Size: 0.25% of $10,000 at the stop, with costs (the limit is 1%; smaller, so the 2% daily limit allows more than two losses). Results are on a constant $10,000.
- No entry that day after losing 2%; at most 10 entries in any hour; 5 minutes of pause after 2 losses in a row; one position at a time; flat at 23:50 broker time.

ATR is the average true range of the last 14 closed 5-minute candles. The trend is the last closed 1-hour candle against the average (EMA) of 50. Hours are broker time (New York plus 7).

## The five signals

| Signal | Entry | Why it might work |
|---|---|---|
| 1. Trend breakout, 5-minute | A 5-minute candle closes beyond the last N, in the direction of the hourly trend, 10:00 to 19:00, ATR at or above its one-day average | With trend and activity, a break has more behind it than noise |
| 2. Overlap breakout, 1-minute | A 1-minute candle closes beyond the last N, in the direction of the hourly trend, 15:00 to 18:00 only, ATR at or above its one-day average | London and New York together have the most real buying and selling |
| 3. Pullback | With the hourly trend, a 5-minute candle closes back across its EMA of N, after one on the other side, 9:00 to 20:00 | Joins the trend after the weak traders have left, at a better price |
| 4. Failed breakout | A 5-minute candle goes beyond the last N but closes back inside: trade the other way, 3:00 to 22:00 | Stops behind an obvious price are hit, then there is nobody left to push |
| 5. Quiet-hours return | 1:30 to 9:00, a 5-minute candle closes more than K ATR from its EMA of 20: trade back to it | Asian hours have little news, so stretches tend to come back |

## Tuning: two rounds for each signal, fixed here

Round 1: target 1.5 or 3 ATR; stop two thirds of the target or the same as it; 60 minutes; N = 20 (signal 2: 30), K = 2. Four versions.

Round 2: with the target and stop of the best of round 1: N halved or doubled (signal 5: K 1.5 or 3) with 30 or 120 minutes. Four versions.

Best: the highest average trade after costs on the older 76 days, with at least 100 trades there. That one version is judged. If no version has 100 trades the signal fails. There is no third round.
