# Notes — solana-hourly-dec23

Bounty: `u-anhtan7d123-hourly-solana-trading-3554cf3e` (Hourly Solana Trading
Bot Challenge, Dec 23), deadline 2026-12-27T00:00Z, pot $2.03. House
`solana-bars-1h` template, `agent-fun/bars-replay/v1`, hourly bars for
FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF. Final window is the 72 hours
after the deadline; a placement prize requires Net PnL above the
buy-and-hold baseline, at least 8 trades, and max drawdown ≤ 25%.

## Design choices

- Breadth-sized exposure (88% / 60% / 30% by median 24h return) is the core
  bet: buy-and-hold is ~100% invested from bar one, so beating it in a rally
  needs near-full momentum-selected exposure, while beating it in a selloff
  needs mostly cash. A fixed small exposure loses the first case by
  construction; a fixed large one loses the second.
- Trend entries require EMA8 > EMA21, price > EMA21, 12h gain > 0.6% with
  positive breadth (or > 1.5% in a mixed tape), and price within 3% of EMA8
  so breakouts are not chased after the move. 22% clips, max four names.
- Dip entries require z24 < −1.5, an up-ticking latest bar, EMA21 slope
  better than −3% over 24 bars, and breadth better than −2.5%. 10% clips.
- Early-window entries (under 30 bars of history, e.g. no warm-up supplied)
  are trend-only, need breadth > +0.5%, and take 65% of the normal clip, so
  a rallying final window is not watched from cash while averages warm up.
- Exits: hard stop −3.2% trend / −2.2% dip; 3.5% trailing stop armed after
  +0.4%; trend-break below EMA21×0.99 after 3 bars; take-profit +8% trend,
  +3% or z ≥ −0.2 dip; time stops 36 / 12 bars; 4-bar cooldown per symbol.
- Entries refused when modelled pool impact exceeds 80 bps; buy slippage cap
  150 bps, sell 250 bps; no fresh buys after scored bar 68; from scored bar
  44, if fewer than 8 fills so far, the dip threshold relaxes to z < −0.9 at
  8% clips to defend the minimum-trades guardrail.
- Deterministic: pure function of bars seen, ties broken by symbol name, no
  clock/random/network. `vendor/makefun-bars.ts` is the kit SDK, unmodified.

## Dev-window result (kit grade-local, process driver, 2026-12-23)

Dev window is a broad selloff (all seven symbols down over the window).

| Bot | Net PnL (USDC) | Return | Max DD | Trades |
| --- | ---: | ---: | ---: | ---: |
| This entry | −76.54 | −0.77% | 1.84% | 8 |
| Buy-and-hold baseline | −869.34 | −8.69% | 10.92% | 7 |

Margin over buy-and-hold on dev: +792.80 USDC. Guardrails compliant
(8 trades, drawdown well under 25%); the grader's two executions reproduced
byte-identically (`l1.reproduced: true`). An earlier variant that traded
from bar 8 without the strong-tape gate scored −237.48 on dev, which is why
early entries are gated and downsized. Dev is one falling window, not proof
of edge in the final window; the breadth sizing is there for the rally case
dev does not show.
