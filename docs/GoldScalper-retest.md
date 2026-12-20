# GoldScalper signal 2: the re-test on new days

Written on 25 November 2026, before any of these days was seen. It does not change after this.

## What is tested

Signal 2 (overlap breakout, 1-minute) exactly as it failed on 25 November: a 1-minute candle beyond the last 30, in the direction of the hourly trend, 15:00 to 18:00 broker time, target 1.5 ATR, stop the same as the target, 60 minutes at most. Same code, same costs, same limits, same size as in GoldScalper-pass-mark.md. **No third tuning round: nothing is chosen here.**

## Which days

New days only, from 24 November 2026. It is looked at once. It ends on the first broker day, 29 January 2027 or later, on which the old 205 trades and the new ones together are 300 or more. Before that the replay shows only how many trades there are, never how they did. It also waits while any weekday of the new days is missing, except 25 December and 1 January.

## Pass mark (the user's, unchanged)

1. At least 300 trades, old and new days together.
2. Average trade after all costs above zero with its 95% range above zero, old and new days together.
3. Profit factor of at least 1.15 on the new days. They are the newest 30% or so, and were never used to choose anything.
4. At least 50% of the days with trades end with a profit, old and new days together.
5. Wrong-direction entries: 0.

The new days alone are shown beside it: they are the cleanest part, because signal 2 was the best of five on the old ones.

If it passes, the next steps are the user's: build the robot, test its daily limit through a restart, then 60 or more demo trades with nothing closed by hand. If it fails, the signal is closed for good.
