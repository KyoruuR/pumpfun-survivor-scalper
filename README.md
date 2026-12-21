# Pump.fun Survivor Scalper

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/KyoruuR/pumpfun-survivor-scalper/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/KyoruuR/pumpfun-survivor-scalper/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

A deterministic paper-trading bot for make.fun's
[Pump.fun 6H Paper Sprint (Dec 21)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
bounty ($2.00 USDC, top 10 paid, free entry). Paper money only; it never
touches real funds.

## Strategy

Most fresh pump.fun curves die within a minute, and the first pump is
usually the creator's own buy. This bot waits for proof of life: a coin at
least ~110 slots old, holding 5–15 SOL of real reserve, drawing 8+ distinct
buyers with 0.5+ SOL net inflow over a 40-slot tape window, whose price
rose 10–35% over that window but sits at 60–80% of the window high — buyers
stepping into a retrace. One buy per coin at the harness size cap (1% of
real reserve), never pyramided, never re-entered.

Exits are mechanical, valued net of curve fees: −5% stop-loss, +60%
take-profit, a trailing stop armed at +15%, a 400-slot maximum hold, a
creator sell, or a single sell of 1+ SOL. A single small probe trade at a
time backstops the 20-coin guardrail when selective entries run slowly;
probes use the most liquid live curve and exit within 30 slots.

Deterministic: no clock, no randomness, no I/O — decisions are a pure
function of the replay batches, so both graded executions match.

## Layout

- `main.ts` — entrypoint; speaks `agent-fun/replay/v2` via the SDK shim.
- `strategy.ts` — the bot (all parameters in `DEFAULT_PARAMS`).
- `vendor/makefun-bot.ts` — make.fun SDK shim, vendored byte-for-byte.
- `STRATEGY.md` — design notes and local grading results.

## License

MIT — see [LICENSE](LICENSE).
