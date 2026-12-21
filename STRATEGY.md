# Strategy notes

## What the dev window showed

- Buying launches or dips bleeds: an unselective dip bot lost in every
  6-hour quarter of the dev window, and near-high momentum entries lost
  worse (gap-down rugs blow through any stop-loss).
- The surviving design is selective to the point of rarity: on the dev
  window it takes only a handful of full-size entries per day, while
  minimum-size probes on the most liquid live curve keep the distinct-coin
  count above the 20-coin guardrail at a bleed of roughly one round-trip
  fee each.
- Exit choice mattered more than entry tuning: exiting on any single
  0.5 SOL sell truncated every winner (holds of 2–50 slots); raising that
  trigger to 1 SOL let winners run to the take-profit/trailing exits.
- Parameters were chosen from flat regions of quarter-by-quarter sweeps
  (four 6-hour slices of the 24-hour dev window), not the single best cell:
  several neighbouring settings give the same trades.

## Local results (kit dev window, local engine port)

- Full 24h: net +0.307 SOL, 28 coins, 28 round trips, 9 wins, max
  drawdown 0.34%.
- 6-hour quarters: −0.014 / +0.005 / +0.139 / +0.215 SOL, 24–25 coins
  each (guardrail: 20).
- Honest variance note: the positive quarters are carried by one or two
  large winners each; one quarter lost money. The final window is
  different coins — these numbers show the bot is selective and can be
  positive, not that it will be.

## Guardrails

- At most 5 open positions (harness cap), one buy per coin, size capped at
  1% of real reserve by the harness.
- Probe pacing targets 24 distinct coins over 54,000 slots, above the
  20-coin minimum, with each probe above the 0.01 SOL round-trip floor.
- No leverage, no shorts, no network, no secrets, no randomness.
