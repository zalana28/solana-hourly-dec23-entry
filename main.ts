/**
 * Tide-and-dip bot for hourly Solana bars (agent-fun/bars-replay/v1).
 *
 * The prize gate is beating buy-and-hold, and buy-and-hold is fully invested
 * from the first bar. So this bot's first decision is not which coin, but how
 * much of the account the tape deserves at all:
 *
 *   - Breadth (the median 24-hour return across the seven symbols) sets the
 *     exposure ceiling: 88% when the median coin is up more than 1% on the
 *     day, 60% when it is merely positive, 30% when the tape is falling.
 *   - Inside a healthy tape it rides trend: EMA8 above EMA21, price above
 *     EMA21, a real 12-hour gain, but not stretched more than 3% over EMA8.
 *     Up to four names at 22% each, ranked by 12-hour return, so a rally is
 *     met with near-full, momentum-selected exposure instead of cash drag.
 *   - Inside a weak tape it only fishes: a close at least 1.5 standard
 *     deviations under its 24-bar mean, the latest bar already ticking up,
 *     and the slower trend not in free-fall. Small 10% clips, quick exits.
 *
 * Exits are layered so no single rule has to be right: a hard stop (tighter
 * for dips than for trend rides), a 3.5% trailing stop once a trade is
 * working, a trend-break exit under EMA21, mean-reversion take-profit for
 * dips, an 8% cap on trend rides, and time stops (36 bars trend, 12 dip).
 * A four-bar cooldown after every exit stops churn on the same name.
 *
 * Guardrails: at most four positions, entries refused when the modelled
 * pool impact exceeds 80 bps, no fresh buys in the last bars of the scored
 * window, and if the minimum-trades bar is still at risk late in the window
 * the dip threshold relaxes (smaller clips) rather than failing the bar.
 * Everything is a pure function of the bars seen so far: no clock, no
 * randomness, no network, so two runs produce byte-identical order logs.
 */

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

// --- strategy constants -------------------------------------------------------
const TREND_FRAC = 0.22; // equity fraction per trend position
const DIP_FRAC = 0.1; // equity fraction per dip position
const LATE_DIP_FRAC = 0.08; // smaller clips when only chasing the trade minimum
const MAX_POSITIONS = 4;
const CAP_STRONG = 0.88; // exposure ceiling, median 24h return > +1%
const CAP_POSITIVE = 0.6; // exposure ceiling, median 24h return > 0
const CAP_WEAK = 0.3; // exposure ceiling, falling tape (dips only)
const Z_DIP = -1.5; // dip entry: sigmas below the 24-bar mean
const Z_DIP_LATE = -0.9; // relaxed dip entry if the trade minimum is at risk
const Z_REVERT = -0.2; // dip exit once price is back near its mean
const TREND_R12 = 0.006; // 12h gain needed for a trend entry in a healthy tape
const TREND_R12_STRONG = 0.015; // 12h gain that earns entry in a mixed tape
const STRETCH_MAX = 1.03; // refuse trend entries >3% above EMA8
const SLOPE_FLOOR = -0.03; // dip guard: EMA21 may not be falling faster
const STOP_TREND = -0.032;
const STOP_DIP = -0.022;
const TRAIL = 0.035; // trailing stop distance from the peak close
const TRAIL_ARM = 0.004; // trailing stop arms once up 0.4%
const TAKE_TREND = 0.08;
const TAKE_DIP = 0.03;
const HOLD_TREND = 36; // bars
const HOLD_DIP = 12; // bars
const COOLDOWN = 4; // bars after an exit before the symbol may re-enter
const MAX_IMPACT_BPS = 80n;
const BUY_SLIPPAGE_BPS = 150;
const SELL_SLIPPAGE_BPS = 250;
const MIN_TRADES = 8; // house guardrail
const LATE_BAR = 44; // scored bar from which the trade minimum is defended
const LAST_ENTRY_BAR = 68; // no fresh buys after this scored bar (72h window)

type Kind = 'trend' | 'dip';

interface Tracked {
  kind: Kind;
  entrySeq: number;
  peakRatio: number; // peak (position value / cost) seen since entry
}

const closes = new Map<string, number[]>(); // symbol -> closes, arrival order
const tracked = new Map<string, Tracked>();
const cooldownUntil = new Map<string, number>();
const pendingBuy = new Map<string, Kind>();
const pendingSell = new Set<string>();
let fillCount = 0;

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: number[], mu: number): number {
  if (xs.length < 2) return 0;
  return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1));
}

function ema(xs: number[], span: number): number {
  const k = 2 / (span + 1);
  let e = xs[0];
  for (let i = 1; i < xs.length; i++) e = xs[i] * k + e * (1 - k);
  return e;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Z-score of the last close against its 24-bar window. */
function zScore(hist: number[]): number {
  const w = hist.slice(-24);
  const mu = mean(w);
  const sd = stdev(w, mu);
  return sd > 0 ? (w[w.length - 1] - mu) / sd : 0;
}

await runBars({
  onBatch(state, batch) {
    // Ingest this batch's bars and fills before deciding anything.
    for (const bar of batch.bars) {
      const hist = closes.get(bar.symbol) ?? [];
      hist.push(Number(bar.c));
      closes.set(bar.symbol, hist);
    }
    for (const fill of batch.fills) {
      fillCount++;
      if (fill.side === 'buy') {
        const kind = pendingBuy.get(fill.symbol) ?? 'dip';
        pendingBuy.delete(fill.symbol);
        tracked.set(fill.symbol, { kind, entrySeq: state.seq, peakRatio: 1 });
      } else {
        pendingSell.delete(fill.symbol);
        tracked.delete(fill.symbol);
        cooldownUntil.set(fill.symbol, state.seq + COOLDOWN);
      }
    }
    // A buy decided last bar that produced no fill was refused; forget it so
    // the symbol is not blocked forever. Same for a refused sell.
    for (const symbol of [...pendingBuy.keys()]) {
      if (!state.positions.has(symbol)) pendingBuy.delete(symbol);
    }
    for (const symbol of [...pendingSell]) {
      if (!state.positions.has(symbol)) pendingSell.delete(symbol);
    }

    if (state.warmingUp) return [];
    const scoredBar = state.seq - state.warmupBars;
    const equity = Number(state.equity);
    if (equity <= 0) return [];

    // Breadth: median 24-hour return across symbols (shorter lookback while
    // the window is still young and no warm-up history was supplied).
    const dayReturns: number[] = [];
    for (const hist of closes.values()) {
      const look = Math.min(24, hist.length - 1);
      if (look >= 6) dayReturns.push(hist[hist.length - 1] / hist[hist.length - 1 - look] - 1);
    }
    const breadth = dayReturns.length > 0 ? median(dayReturns) : 0;
    const exposureCap = breadth > 0.01 ? CAP_STRONG : breadth > 0 ? CAP_POSITIVE : CAP_WEAK;

    const orders: OrderInput[] = [];
    const selling = new Set<string>();

    // --- exits first: freeing a slot matters more than opening one ---------
    for (const [symbol, pos] of state.positions) {
      const hist = closes.get(symbol);
      if (!hist || hist.length === 0 || pendingSell.has(symbol)) continue;
      const t = tracked.get(symbol) ?? { kind: 'dip' as Kind, entrySeq: state.seq, peakRatio: 1 };
      tracked.set(symbol, t);
      const value = Number(state.value(symbol, pos.qty));
      const ratio = pos.cost > 0n ? value / Number(pos.cost) : 1;
      t.peakRatio = Math.max(t.peakRatio, ratio);
      const ret = ratio - 1;
      const held = state.seq - t.entrySeq;
      const close = hist[hist.length - 1];
      const ema21 = ema(hist.slice(-48), 21);

      let exit = false;
      if (ret <= (t.kind === 'trend' ? STOP_TREND : STOP_DIP)) exit = true;
      else if (ret > TRAIL_ARM && ratio <= t.peakRatio * (1 - TRAIL)) exit = true;
      else if (t.kind === 'trend' && ret >= TAKE_TREND) exit = true;
      else if (t.kind === 'dip' && (ret >= TAKE_DIP || zScore(hist) >= Z_REVERT)) exit = true;
      else if (t.kind === 'trend' && held >= 3 && close < ema21 * 0.99) exit = true;
      else if (held >= (t.kind === 'trend' ? HOLD_TREND : HOLD_DIP)) exit = true;

      if (exit) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
        pendingSell.add(symbol);
        selling.add(symbol);
      }
    }

    // --- entries -------------------------------------------------------------
    if (scoredBar > LAST_ENTRY_BAR) return orders;
    let exposure = 0;
    let openCount = 0;
    for (const [symbol, pos] of state.positions) {
      if (selling.has(symbol)) continue;
      exposure += Number(state.value(symbol, pos.qty)) / equity;
      openCount++;
    }
    const defendMinimum = scoredBar >= LATE_BAR && fillCount < MIN_TRADES;

    interface Candidate {
      symbol: string;
      kind: Kind;
      score: number;
      frac: number;
    }
    const candidates: Candidate[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (state.positions.has(symbol) || pendingBuy.has(symbol)) continue;
      if (state.seq < (cooldownUntil.get(symbol) ?? 0)) continue;
      const hist = closes.get(symbol);
      if (!hist || hist.length < 8) continue;
      const close = hist[hist.length - 1];
      const ema8 = ema(hist.slice(-48), 8);
      const ema21 = ema(hist.slice(-48), 21);
      const r12 = close / hist[hist.length - 1 - Math.min(12, hist.length - 1)] - 1;

      // With under 30 bars of history the indicators are crude, so early
      // trend entries demand a clearly strong tape and take a smaller clip;
      // they exist so a rallying window is not watched from cash while the
      // averages warm up. Early dips are skipped: a short-window z-score
      // mostly measures the window, not the dip.
      const early = hist.length < 30;
      const trendOk =
        ema8 > ema21 &&
        close > ema21 &&
        close < ema8 * STRETCH_MAX &&
        ((r12 > TREND_R12 && breadth > 0) ||
          (r12 > TREND_R12_STRONG && breadth > -0.01) ||
          // Defending the trade minimum in a flat tape: a merely positive
          // 12h drift in an uptrend is enough, at the normal clip.
          (defendMinimum && r12 > 0)) &&
        (!early || breadth > 0.005 || defendMinimum);
      if (trendOk) {
        candidates.push({
          symbol,
          kind: 'trend',
          score: r12,
          frac: early ? TREND_FRAC * 0.65 : TREND_FRAC,
        });
        continue;
      }
      if (early && !defendMinimum) continue;

      const z = zScore(hist);
      const slope =
        hist.length >= 48 ? ema21 / ema(hist.slice(-72, -24), 21) - 1 : 0;
      const dipOk =
        close > hist[hist.length - 2] &&
        slope > SLOPE_FLOOR &&
        (defendMinimum
          ? z < Z_DIP_LATE
          : z < Z_DIP && breadth > -0.025);
      if (dipOk) {
        candidates.push({
          symbol,
          kind: 'dip',
          score: -z / 10,
          frac: defendMinimum ? LATE_DIP_FRAC : DIP_FRAC,
        });
      }
    }
    // Strongest signal first; symbol name breaks ties so runs stay identical.
    candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));

    for (const cand of candidates) {
      if (openCount >= MAX_POSITIONS) break;
      if (exposure + cand.frac > exposureCap + 1e-9) continue;
      const notional = BigInt(Math.floor(Math.min(equity * cand.frac, Number(state.cash) * 0.98)));
      if (notional < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      const impact = state.impactBps(cand.symbol, notional);
      if (impact !== null && impact > MAX_IMPACT_BPS) continue;
      orders.push({
        side: 'buy',
        symbol: cand.symbol,
        notional_quote_units: notional,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      pendingBuy.set(cand.symbol, cand.kind);
      exposure += cand.frac;
      openCount++;
    }

    return orders;
  },
});
