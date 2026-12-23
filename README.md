# Tide-and-dip: breadth-sized trend rides, patient dip fishing

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/zalana28/solana-hourly-dec23-entry/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/zalana28/solana-hourly-dec23-entry/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

A deterministic TypeScript trading bot for make.fun's hourly Solana bars
(`solana-bars-1h` template, `agent-fun/bars-replay/v1` protocol): FARTCOIN,
JITOSOL, POPCAT, RAY, SOL, WETH and WIF on 1-hour bars, long-only.

## Strategy

The prize gate is beating buy-and-hold, which is fully invested from the
first bar — so the first decision is how much of the account the tape
deserves. Breadth (median 24-hour return across the seven symbols) sets the
exposure ceiling: 88% in a strong tape, 60% in a merely positive one, 30%
when it is falling.

- **Trend rides** (healthy tape): EMA8 above EMA21, price above EMA21, a real
  12-hour gain, not stretched over EMA8. Up to four names at 22% each,
  ranked by 12-hour return, so a rally is met with momentum-selected
  exposure rather than cash drag.
- **Dip fishing** (weak tape): a close at least 1.5σ under its 24-bar mean,
  the latest bar ticking back up, the slower trend not in free-fall. Small
  10% clips with quick mean-reversion exits.
- **Layered exits**: hard stops (tighter for dips), a 3.5% trailing stop
  once a trade works, trend-break under EMA21, take-profits, and time stops
  (36 bars trend, 12 dip), plus a four-bar cooldown after every exit.
- **Guardrails**: four positions maximum, entries refused above 80 bps
  modelled pool impact, no fresh buys in the last bars of the window, and a
  late-window relaxation that defends the 8-trade minimum with smaller clips.

No clock, no randomness, no network: two runs produce byte-identical order
logs.

## Run it

The grader runs `main.ts` (Node 22, TypeScript as-is) and speaks the
bars-replay line protocol on stdin/stdout; `vendor/makefun-bars.ts` is the
kit's protocol shim. To grade locally with the bounty kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver docker
```

See `NOTES.md` for parameters and the dev-window result.
