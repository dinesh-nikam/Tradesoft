import { Decimal, round4 } from '../decimal.ts';
import {
  applyDynamicSlippagePrice,
  computeDynamicSlippageBps,
  computeIndiaStatutoryCosts,
  type TradingSegment,
} from '../costs/india-statutory-costs.ts';
import { computeEMA } from '../indicators/ema.ts';
import { computeRSI } from '../indicators/rsi.ts';
import { computeSMA } from '../indicators/sma.ts';
import { classifyRegimes, isRegimeAllowed } from '../regime/classifier.ts';
import { generateRenko, type RenkoBrickOutput } from '../renko/index.ts';
import { applySlippage, computeTradeCosts, resolveCosts } from './costs.ts';
import { computeMetrics } from './metrics.ts';
import {
  DEFAULT_COST_CONFIG,
  type BacktestBar,
  type BacktestConfig,
  type BacktestResult,
  type BacktestTrade,
  type EquityPoint,
  type ExitRule,
  type MaType,
  type LegSide,
  type Side,
} from './types.ts';
import { BACKTEST_VERSION } from '../versions.ts';

const HUNDRED = new Decimal(100);

interface PreparedBar {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume?: Decimal | undefined;
}

/**
 * Structural eligibility for backtesting (04 §8.6, BT-1/BT-2):
 * a partial bar can never be a historical decision point, and a quarantined bar stops the
 * series rather than being silently skipped, because the gap would fabricate a continuous market.
 */
function prepareBars(bars: readonly BacktestBar[]): { eligible: PreparedBar[]; observed: number } {
  const eligible: PreparedBar[] = [];
  for (const b of bars) {
    if (b.isPartial) continue;
    if (b.qualityStatus === 'QUARANTINED') break;
    if (b.qualityStatus !== undefined && !['VALIDATED', 'CORRECTED'].includes(b.qualityStatus)) {
      throw new RangeError(`Unknown bar quality status: ${b.qualityStatus}`);
    }
    const open = new Decimal(b.open);
    const high = new Decimal(b.high);
    const low = new Decimal(b.low);
    const close = new Decimal(b.close);
    for (const [name, v] of [
      ['open', open],
      ['high', high],
      ['low', low],
      ['close', close],
    ] as const) {
      if (!v.isFinite()) throw new RangeError(`Bar ${b.sessionDate} has a non-finite ${name}`);
      if (v.isNegative()) throw new RangeError(`Bar ${b.sessionDate} has a negative ${name}`);
    }
    if (high.lessThan(low)) throw new RangeError(`Bar ${b.sessionDate} has high < low`);
    if (high.lessThan(open) || high.lessThan(close) || low.greaterThan(open) || low.greaterThan(close)) {
      throw new RangeError(`Bar ${b.sessionDate} is not a valid OHLC bar`);
    }
    if (close.isZero()) continue;
    const vol = b.volume !== undefined ? new Decimal(b.volume) : undefined;
    eligible.push({
      bucketStart: new Date(b.bucketStart),
      sessionDate: b.sessionDate,
      open,
      high,
      low,
      close,
      ...(vol !== undefined ? { volume: vol } : {}),
    });
  }
  return { eligible, observed: bars.length };
}

function movingAverage(bars: readonly PreparedBar[], type: MaType, period: number): (Decimal | null)[] {
  const closes = bars.map((b) => b.close);
  return type === 'SMA' ? computeSMA(closes, period) : computeEMA(closes, period).values;
}

/** True when `fast` is above `slow` at i and not above at i-1 (a golden cross). */
function crossedAbove(fast: (Decimal | null)[], slow: (Decimal | null)[], i: number): boolean {
  if (i < 1) return false;
  const f0 = fast[i - 1];
  const s0 = slow[i - 1];
  const f1 = fast[i];
  const s1 = slow[i];
  if (!f0 || !s0 || !f1 || !s1) return false;
  return f1.greaterThan(s1) && f0.lessThanOrEqualTo(s0);
}

function crossedBelow(fast: (Decimal | null)[], slow: (Decimal | null)[], i: number): boolean {
  if (i < 1) return false;
  const f0 = fast[i - 1];
  const s0 = slow[i - 1];
  const f1 = fast[i];
  const s1 = slow[i];
  if (!f0 || !s0 || !f1 || !s1) return false;
  return f1.lessThan(s1) && f0.greaterThanOrEqualTo(s0);
}

/** Renko direction as known at the close of each bar, derived only from bricks formed up to that bar. */
function renkoDirectionsAt(
  bars: readonly PreparedBar[],
  brickPct: string,
  reversalBricks: number | undefined,
): ('UP' | 'DOWN' | null)[] {
  const result = generateRenko(
    bars.map((b) => ({
      bucketStart: b.bucketStart,
      sessionDate: b.sessionDate,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    })),
    { brickPct, ...(reversalBricks !== undefined ? { reversalBricks } : {}), priceSource: 'CLOSE' },
  );
  const bricks: RenkoBrickOutput[] = result.bricks;
  let cursor = 0;
  let direction: 'UP' | 'DOWN' | null = null;
  return bars.map((bar) => {
    while (cursor < bricks.length) {
      const next = bricks[cursor]!;
      if (next.sourceBucketStart.getTime() > bar.bucketStart.getTime()) break;
      direction = next.direction;
      cursor++;
    }
    return direction;
  });
}

interface SignalSeries {
  /** Entry side signalled on the close of bar i, executed later. */
  entries: (Side | null)[];
  /** Whether the exit condition holds on the close of bar i. */
  exits: boolean[];
}

function buildSignals(bars: readonly PreparedBar[], config: BacktestConfig): SignalSeries {
  const n = bars.length;
  const entries: (Side | null)[] = new Array(n).fill(null);
  const exits: boolean[] = new Array(n).fill(false);
  const { entry, exit } = config.strategy;
  const allowShort = config.allowShort === true;

  if (entry.type === 'MA_CROSSOVER') {
    const fast = movingAverage(bars, entry.maType, entry.fastPeriod);
    const slow = movingAverage(bars, entry.maType, entry.slowPeriod);
    for (let i = 0; i < n; i++) {
      if (entry.direction === 'BULLISH' && crossedAbove(fast, slow, i)) entries[i] = 'LONG';
      if (entry.direction === 'BEARISH' && crossedBelow(fast, slow, i)) entries[i] = 'SHORT';
    }
  } else if (entry.type === 'RSI_THRESHOLD') {
    const rsi = computeRSI(
      bars.map((b) => b.close),
      entry.period,
    ).values;
    const threshold = new Decimal(entry.threshold);
    for (let i = 1; i < n; i++) {
      const prev = rsi[i - 1];
      const cur = rsi[i];
      if (!prev || !cur) continue;
      if (entry.comparator === 'BELOW' && prev.greaterThanOrEqualTo(threshold) && cur.lessThan(threshold)) {
        entries[i] = 'LONG';
      }
      if (entry.comparator === 'ABOVE' && prev.lessThanOrEqualTo(threshold) && cur.greaterThan(threshold)) {
        entries[i] = 'SHORT';
      }
    }
  } else if (entry.type === 'PRICE_BREAKOUT') {
    const lookback = entry.lookback;
    if (lookback < 1) throw new RangeError('lookback must be at least 1');
    for (let i = lookback; i < n; i++) {
      let highest = bars[i - lookback]!.high;
      let lowest = bars[i - lookback]!.low;
      for (let j = i - lookback + 1; j < i; j++) {
        if (bars[j]!.high.greaterThan(highest)) highest = bars[j]!.high;
        if (bars[j]!.low.lessThan(lowest)) lowest = bars[j]!.low;
      }
      if (entry.direction === 'HIGH' && bars[i]!.close.greaterThan(highest)) entries[i] = 'LONG';
      if (entry.direction === 'LOW' && bars[i]!.close.lessThan(lowest)) entries[i] = 'SHORT';
    }
  } else {
    const directions = renkoDirectionsAt(bars, entry.brickPct, entry.reversalBricks);
    for (let i = 0; i < n; i++) {
      if (entry.direction === 'UP' && directions[i] === 'UP') entries[i] = 'LONG';
      if (entry.direction === 'DOWN' && directions[i] === 'DOWN') entries[i] = 'SHORT';
    }
  }

  // A short signal that the configuration forbids cannot be traded; drop it rather than invert it.
  if (!allowShort) {
    for (let i = 0; i < n; i++) if (entries[i] === 'SHORT') entries[i] = null;
  }

  // Causal regime gate: drop entry signals on bars whose causal regime is disallowed.
  if (config.strategy.allowedRegimes) {
    const regimes = classifyRegimes(bars, {
      ...(config.indiaVixSeries ? { indiaVixSeries: config.indiaVixSeries } : {}),
    });
    for (let i = 0; i < n; i++) {
      if (entries[i] !== null && !isRegimeAllowed(regimes[i], config.strategy.allowedRegimes)) {
        entries[i] = null;
      }
    }
  }

  if (exit.type !== 'NONE') {
    for (let i = 0; i < n; i++) exits[i] = evaluateExit(bars, exit, i, config.allowShort === true);
  }

  return { entries, exits };
}

function evaluateExit(bars: readonly PreparedBar[], exit: ExitRule, i: number, allowShort: boolean): boolean {
  if (exit.type === 'MA_CROSSOVER') {
    const fast = movingAverage(bars, exit.maType, exit.fastPeriod);
    const slow = movingAverage(bars, exit.maType, exit.slowPeriod);
    return exit.direction === 'BULLISH' ? crossedBelow(fast, slow, i) : crossedAbove(fast, slow, i);
  }
  if (exit.type === 'RSI_THRESHOLD') {
    const rsi = computeRSI(
      bars.map((b) => b.close),
      exit.period,
    ).values;
    if (i < 1) return false;
    const prev = rsi[i - 1];
    const cur = rsi[i];
    if (!prev || !cur) return false;
    const threshold = new Decimal(exit.threshold);
    return exit.comparator === 'BELOW'
      ? prev.lessThanOrEqualTo(threshold) && cur.greaterThan(threshold)
      : prev.greaterThanOrEqualTo(threshold) && cur.lessThan(threshold);
  }
  void allowShort;
  return false;
}

interface OpenPosition {
  side: Side;
  quantity: Decimal;
  entryPrice: Decimal;
  entryIndex: number;
  entryBucket: Date;
  entrySessionDate: string;
  entryCosts: Decimal;
  stopPrice: Decimal | null;
  targetPrice: Decimal | null;
  entryReason: string;
}

/**
 * Deterministic backtest runner (04 §8.6).
 *
 * Bias controls enforced by construction:
 *  BT-2 no look-ahead: a rule evaluated on close[i] is executed no earlier than open[i + delay],
 *       with `executionDelayBars >= 1`; stop/target use only the bars after the entry bar.
 *  BT-3 no survivorship selection: the caller supplies the constituent history; the engine
 *       evaluates exactly the bars it is given and never drops a symbol from a universe.
 *  BT-4 reproducible: identical bars, config and cost model produce identical trades.
 */
export function runBacktest(bars: readonly BacktestBar[], config: BacktestConfig): BacktestResult {
  const delay = config.executionDelayBars ?? 1;
  if (!Number.isInteger(delay) || delay < 1) {
    throw new RangeError('executionDelayBars must be an integer of at least 1 to prevent look-ahead bias');
  }
  const initialCapital = new Decimal(config.initialCapital);
  if (!initialCapital.isPositive() || initialCapital.isZero()) {
    throw new RangeError('initialCapital must be positive');
  }
  const positionSizePct = new Decimal(config.positionSizePct ?? '100');
  if (!positionSizePct.isPositive() || positionSizePct.isZero() || positionSizePct.greaterThan(HUNDRED)) {
    throw new RangeError('positionSizePct must be within (0, 100]');
  }
  const costs = { ...DEFAULT_COST_CONFIG, ...resolveCosts(config.costs) };
  const segment: TradingSegment | undefined = config.segment;
  const dynSlip = config.dynamicSlippage;
  const computeLegCostTotal = (legSide: LegSide, notional: Decimal): Decimal => {
    if (segment) {
      return computeIndiaStatutoryCosts({ segment, side: legSide, notional }).total;
    }
    return computeTradeCosts(legSide, notional, costs).total;
  };
  const slipFillPrice = (
    rawPrice: Decimal,
    side: Side,
    entry: boolean,
    orderQty: Decimal,
    barVolume: Decimal | undefined,
  ): Decimal => {
    if (!dynSlip) {
      return round4(applySlippage(rawPrice, side, entry, costs.slippageBps));
    }
    const legSide: LegSide = (side === 'LONG') === entry ? 'BUY' : 'SELL';
    const { slippageBps } = computeDynamicSlippageBps({
      baseSlippageBps: dynSlip.baseSlippageBps ?? costs.slippageBps,
      orderQty,
      ...(barVolume !== undefined ? { barVolume } : {}),
      ...(dynSlip.fallbackHalfSpreadBps !== undefined
        ? { fallbackHalfSpreadBps: dynSlip.fallbackHalfSpreadBps }
        : {}),
      ...(dynSlip.impactCoefficientBps !== undefined
        ? { impactCoefficientBps: dynSlip.impactCoefficientBps }
        : {}),
      ...(dynSlip.illiquidFallbackBps !== undefined
        ? { illiquidFallbackBps: dynSlip.illiquidFallbackBps }
        : {}),
    });
    return round4(applyDynamicSlippagePrice(rawPrice, legSide, slippageBps));
  };
  const stopLossPct = config.strategy.stopLossPct ? new Decimal(config.strategy.stopLossPct) : null;
  const targetPct = config.strategy.targetPct ? new Decimal(config.strategy.targetPct) : null;
  const maxBars = config.strategy.maxBarsInTrade ?? null;

  const { eligible, observed } = prepareBars(bars);
  if (eligible.length === 0) {
    throw new RangeError('No eligible bars: a backtest requires at least one validated, complete bar');
  }
  const signals = buildSignals(eligible, config);

  let cash = initialCapital;
  let position: OpenPosition | null = null;
  let lastEquity = initialCapital;
  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  let seq = 0;

  const closePosition = (
    bar: PreparedBar,
    index: number,
    rawPrice: Decimal,
    reason: BacktestTrade['exitReason'],
  ): void => {
    const p = position!;
    const exitPrice = slipFillPrice(rawPrice, p.side, false, p.quantity, bar.volume);
    const legSide: LegSide = p.side === 'LONG' ? 'SELL' : 'BUY';
    const exitCostTotal = computeLegCostTotal(legSide, p.quantity.times(exitPrice));
    const grossPnl = exitPrice
      .minus(p.entryPrice)
      .times(p.quantity)
      .times(p.side === 'LONG' ? 1 : -1);
    const netPnl = grossPnl.minus(p.entryCosts).minus(exitCostTotal);
    const notional = p.entryPrice.times(p.quantity);

    if (p.side === 'LONG') cash = cash.plus(p.quantity.times(exitPrice)).minus(exitCostTotal);
    else cash = cash.minus(p.quantity.times(exitPrice)).plus(exitCostTotal);

    seq++;
    trades.push({
      seq,
      side: p.side,
      entryBucketStart: p.entryBucket,
      entrySessionDate: p.entrySessionDate,
      entryPrice: p.entryPrice,
      entryIndex: p.entryIndex,
      exitBucketStart: bar.bucketStart,
      exitSessionDate: bar.sessionDate,
      exitPrice,
      exitIndex: index,
      quantity: p.quantity,
      grossPnl,
      costs: p.entryCosts.plus(exitCostTotal),
      netPnl,
      returnPct: notional.isPositive() ? round4(netPnl.dividedBy(notional).times(HUNDRED)) : new Decimal(0),
      holdingBars: index - p.entryIndex,
      entryReason: p.entryReason,
      exitReason: reason,
    });
    position = null;
  };

  for (let i = 0; i < eligible.length; i++) {
    const bar = eligible[i]!;

    // 1. Protective exits run first: they are intraday and cannot be deferred to a later open.
    if (position && i > position.entryIndex) {
      const p = position;
      const gapFill =
        p.side === 'LONG'
          ? p.stopPrice && bar.open.lessThanOrEqualTo(p.stopPrice)
            ? { price: bar.open, reason: 'STOP_LOSS' as const }
            : p.targetPrice && bar.open.greaterThanOrEqualTo(p.targetPrice)
              ? { price: bar.open, reason: 'TARGET' as const }
              : null
          : p.stopPrice && bar.open.greaterThanOrEqualTo(p.stopPrice)
            ? { price: bar.open, reason: 'STOP_LOSS' as const }
            : p.targetPrice && bar.open.lessThanOrEqualTo(p.targetPrice)
              ? { price: bar.open, reason: 'TARGET' as const }
              : null;

      if (gapFill) {
        closePosition(bar, i, gapFill.price, gapFill.reason);
      } else if (p.side === 'LONG') {
        if (p.stopPrice && bar.low.lessThanOrEqualTo(p.stopPrice)) {
          closePosition(bar, i, p.stopPrice, 'STOP_LOSS');
        } else if (p.targetPrice && bar.high.greaterThanOrEqualTo(p.targetPrice)) {
          closePosition(bar, i, p.targetPrice, 'TARGET');
        }
      } else {
        if (p.stopPrice && bar.high.greaterThanOrEqualTo(p.stopPrice)) {
          closePosition(bar, i, p.stopPrice, 'STOP_LOSS');
        } else if (p.targetPrice && bar.low.lessThanOrEqualTo(p.targetPrice)) {
          closePosition(bar, i, p.targetPrice, 'TARGET');
        }
      }
    }

    // 2. Scheduled open fills: entry signalled `delay` bars ago, or an exit signal.
    if (!position) {
      const signalIndex = i - delay;
      const side = signalIndex >= 0 ? signals.entries[signalIndex] : null;
      if (side) {
        const allocation = lastEquity.times(positionSizePct).dividedBy(HUNDRED);
        const approxQty = bar.open.isPositive() ? allocation.dividedBy(bar.open).floor() : new Decimal(0);
        const execPrice = slipFillPrice(bar.open, side, true, approxQty, bar.volume);
        if (execPrice.isPositive()) {
          let quantity = allocation.dividedBy(execPrice).floor();
          const legSide: LegSide = side === 'LONG' ? 'BUY' : 'SELL';
          let entryCostTotal = computeLegCostTotal(legSide, quantity.times(execPrice));
          // A long must be affordable in full, including charges.
          while (
            quantity.greaterThan(0) &&
            side === 'LONG' &&
            quantity.times(execPrice).plus(entryCostTotal).greaterThan(cash)
          ) {
            quantity = quantity.minus(1);
            entryCostTotal = computeLegCostTotal(legSide, quantity.times(execPrice));
          }
          if (quantity.greaterThan(0)) {
            if (side === 'LONG') cash = cash.minus(quantity.times(execPrice)).minus(entryCostTotal);
            else cash = cash.plus(quantity.times(execPrice)).minus(entryCostTotal);

            const stopPrice = stopLossPct
              ? round4(
                  side === 'LONG'
                    ? execPrice.times(HUNDRED.minus(stopLossPct)).dividedBy(HUNDRED)
                    : execPrice.times(HUNDRED.plus(stopLossPct)).dividedBy(HUNDRED),
                )
              : null;
            const targetPrice = targetPct
              ? round4(
                  side === 'LONG'
                    ? execPrice.times(HUNDRED.plus(targetPct)).dividedBy(HUNDRED)
                    : execPrice.times(HUNDRED.minus(targetPct)).dividedBy(HUNDRED),
                )
              : null;

            position = {
              side,
              quantity,
              entryPrice: execPrice,
              entryIndex: i,
              entryBucket: bar.bucketStart,
              entrySessionDate: bar.sessionDate,
              entryCosts: entryCostTotal,
              stopPrice,
              targetPrice,
              entryReason: `${config.strategy.entry.type}/${
                'direction' in config.strategy.entry ? config.strategy.entry.direction : ''
              }`.replace(/\/$/, ''),
            };
          }
        }
      }
    } else if (signals.exits[i - delay] && i - delay >= position.entryIndex) {
      closePosition(bar, i, bar.open, 'SIGNAL');
    }

    // 3. Time stop at the close of the maxBars-th bar.
    if (position && maxBars !== null && i - position.entryIndex >= maxBars) {
      closePosition(bar, i, bar.close, 'MAX_BARS');
    }

    // 4. Mark to market at the close.
    const positionValue = position
      ? position.quantity.times(bar.close).times(position.side === 'LONG' ? 1 : -1)
      : new Decimal(0);
    const equity = cash.plus(positionValue);
    lastEquity = equity;
    equityCurve.push({
      seq: equityCurve.length + 1,
      bucketStart: bar.bucketStart,
      equity,
      cash,
      positionValue,
      inMarket: position !== null,
    });
  }

  // 5. An open position at the final bar is closed at that bar so metrics reconcile with cash.
  const lastIndex = eligible.length - 1;
  if (position) {
    const lastBar = eligible[lastIndex]!;
    closePosition(lastBar, lastIndex, lastBar.close, 'END_OF_DATA');
    const finalPoint = equityCurve[equityCurve.length - 1]!;
    finalPoint.equity = cash;
    finalPoint.cash = cash;
    finalPoint.positionValue = new Decimal(0);
  }

  const finalEquity = cash;
  const metrics = computeMetrics(trades, equityCurve, initialCapital);

  return {
    metrics,
    trades,
    equityCurve,
    finalEquity,
    provenance: {
      engineVersion: BACKTEST_VERSION,
      executionDelayBars: delay,
      barsEvaluated: eligible.length,
      barsEligible: observed,
      firstBucket: eligible[0] ? eligible[0].bucketStart.toISOString() : null,
      lastBucket: eligible[lastIndex] ? eligible[lastIndex].bucketStart.toISOString() : null,
      strategyCode: config.strategy.code,
    },
  };
}
