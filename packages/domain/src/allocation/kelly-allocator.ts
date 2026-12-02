// Pure Fractional-Kelly + ATR Volatility Position Sizer. Zero I/O, no clock, decimal.js only.
import { Decimal } from 'decimal.js';
import { evaluateDrawdownThrottle, type DrawdownThrottleResult } from './drawdown-throttle.ts';

export interface StrategyStatsInput {
  /** Empirical OOS win probability in [0, 1], e.g. '0.52'. */
  readonly winRate: Decimal | string | number;
  /** Mean winning trade PnL (positive). */
  readonly avgWin: Decimal | string | number;
  /** Mean losing trade PnL magnitude (positive). */
  readonly avgLoss: Decimal | string | number;
  readonly currentEquity: Decimal | string | number;
  readonly peakEquity: Decimal | string | number;
  readonly expectedMaxDrawdownPct: Decimal | string | number;
}

export interface PortfolioHeatBudget {
  readonly currentOpenRiskPct: Decimal | string | number;
  readonly maxPortfolioHeatPct: Decimal | string | number;
  readonly correlatedGroupOpenRiskPct?: Decimal | string | number | undefined;
  readonly maxCorrelatedGroupRiskPct?: Decimal | string | number | undefined;
}

export interface KellyRiskConfig {
  /** Kelly multiplier (default '0.25' = Quarter-Kelly). */
  readonly kellyFraction?: Decimal | string | number | undefined;
  /** Hard per-trade risk cap as % of accountEquity (default '1.0'). */
  readonly maxRiskPerTradePct?: Decimal | string | number | undefined;
  /** ATR multiplier for stop distance (default '1.5'). */
  readonly atrStopMultiple?: Decimal | string | number | undefined;
  /** Optional stage capital multiplier (e.g. '0.10' for CANARY_LIVE, '1.0' for PRODUCTION_LIVE). */
  readonly stageCapitalMultiplier?: Decimal | string | number | undefined;
  /** Optional notional cap as % of accountEquity (default '100'). */
  readonly maxNotionalPct?: Decimal | string | number | undefined;
}

export interface TargetPositionSizeInput {
  readonly accountEquity: Decimal | string | number;
  readonly strategyStats: StrategyStatsInput;
  readonly currentPrice: Decimal | string | number;
  readonly currentAtr: Decimal | string | number;
  readonly lotSize: number | string;
  readonly freezeLimit: number | string;
  readonly portfolioHeat: PortfolioHeatBudget;
  readonly riskConfig?: KellyRiskConfig | undefined;
}

export interface TargetPositionSizeResult {
  readonly fullKellyFraction: string;
  readonly quarterKellyRiskPct: string;
  readonly drawdownThrottle: DrawdownThrottleResult;
  readonly effectiveRiskPct: string;
  readonly riskBudgetAmount: string;
  readonly stopDistance: string;
  readonly targetLots: number;
  readonly targetQuantity: string;
  readonly targetNotional: string;
  readonly freezeSliceCount: number;
  readonly freezeSlices: string[];
  readonly blockedReason: string | null;
}

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const HUNDRED = new Decimal(100);

/**
 * Computes volatility-scaled Quarter-Kelly position size, throttled by strategy drawdown
 * and portfolio heat, floored strictly to exchange lotSize multiples (0 lots if unaffordable).
 */
export function computeTargetPositionSize(input: TargetPositionSizeInput): TargetPositionSizeResult {
  const accountEquity = new Decimal(input.accountEquity);
  const currentPrice = new Decimal(input.currentPrice);
  const currentAtr = new Decimal(input.currentAtr);
  const lotSize = new Decimal(input.lotSize);
  const freezeLimit = new Decimal(input.freezeLimit);

  if (accountEquity.lte(ZERO) || currentPrice.lte(ZERO) || currentAtr.lte(ZERO)) {
    throw new RangeError('accountEquity, currentPrice, and currentAtr must be positive');
  }
  if (!lotSize.isInteger() || lotSize.lt(ONE)) {
    throw new RangeError('lotSize must be a positive integer');
  }
  if (!freezeLimit.isInteger() || freezeLimit.lt(lotSize) || !freezeLimit.mod(lotSize).isZero()) {
    throw new RangeError('freezeLimit must be a positive integer multiple of lotSize');
  }

  const cfg = input.riskConfig ?? {};
  const kellyMultiplier = new Decimal(cfg.kellyFraction ?? '0.25');
  const maxRiskPerTradePct = new Decimal(cfg.maxRiskPerTradePct ?? '1.0');
  const atrStopMultiple = new Decimal(cfg.atrStopMultiple ?? '1.5');
  const stageMultiplier = new Decimal(cfg.stageCapitalMultiplier ?? '1');
  const maxNotionalPct = new Decimal(cfg.maxNotionalPct ?? '100');

  if (kellyMultiplier.lte(ZERO) || maxRiskPerTradePct.lte(ZERO) || atrStopMultiple.lte(ZERO)) {
    throw new RangeError('kellyFraction, maxRiskPerTradePct, and atrStopMultiple must be positive');
  }

  const drawdownThrottle = evaluateDrawdownThrottle({
    currentEquity: input.strategyStats.currentEquity,
    peakEquity: input.strategyStats.peakEquity,
    expectedMaxDrawdownPct: input.strategyStats.expectedMaxDrawdownPct,
  });

  const winRate = new Decimal(input.strategyStats.winRate);
  const avgWin = new Decimal(input.strategyStats.avgWin);
  const avgLoss = new Decimal(input.strategyStats.avgLoss);

  let fullKelly = ZERO;
  if (winRate.gt(ZERO) && winRate.lte(ONE) && avgWin.gt(ZERO) && avgLoss.gt(ZERO)) {
    const payoffRatio = avgWin.dividedBy(avgLoss);
    const lossRate = ONE.minus(winRate);
    fullKelly = Decimal.max(ZERO, winRate.minus(lossRate.dividedBy(payoffRatio)));
  }

  const quarterKellyPct = Decimal.min(fullKelly.times(kellyMultiplier).times(HUNDRED), maxRiskPerTradePct);
  const stopDistance = currentAtr.times(atrStopMultiple);

  const zeroResult = (blockedReason: string, effectiveRiskPct = ZERO): TargetPositionSizeResult => ({
    fullKellyFraction: fullKelly.toFixed(6),
    quarterKellyRiskPct: quarterKellyPct.toFixed(4),
    drawdownThrottle,
    effectiveRiskPct: effectiveRiskPct.toFixed(4),
    riskBudgetAmount: '0.0000',
    stopDistance: stopDistance.toFixed(4),
    targetLots: 0,
    targetQuantity: '0',
    targetNotional: '0.0000',
    freezeSliceCount: 0,
    freezeSlices: [],
    blockedReason,
  });

  if (fullKelly.lte(ZERO)) {
    return zeroResult('Non-positive Kelly edge (f* <= 0); zero allocation');
  }
  if (drawdownThrottle.action === 'PAUSED_DRAWDOWN_LOCK') {
    return zeroResult(drawdownThrottle.reason);
  }
  if (stageMultiplier.lte(ZERO)) {
    return zeroResult('Strategy stage multiplier is zero');
  }

  const throttledRiskPct = quarterKellyPct
    .times(new Decimal(drawdownThrottle.allocationMultiplier))
    .times(stageMultiplier);

  const maxPortfolioHeat = new Decimal(input.portfolioHeat.maxPortfolioHeatPct);
  const currentHeat = new Decimal(input.portfolioHeat.currentOpenRiskPct);
  let remainingHeat = Decimal.max(ZERO, maxPortfolioHeat.minus(currentHeat));

  if (
    input.portfolioHeat.maxCorrelatedGroupRiskPct !== undefined &&
    input.portfolioHeat.correlatedGroupOpenRiskPct !== undefined
  ) {
    const corrRemaining = Decimal.max(
      ZERO,
      new Decimal(input.portfolioHeat.maxCorrelatedGroupRiskPct).minus(
        new Decimal(input.portfolioHeat.correlatedGroupOpenRiskPct),
      ),
    );
    remainingHeat = Decimal.min(remainingHeat, corrRemaining);
  }

  const effectiveRiskPct = Decimal.min(throttledRiskPct, remainingHeat);
  if (effectiveRiskPct.lte(ZERO)) {
    return zeroResult('Portfolio heat or correlation cap exhausted');
  }

  const riskBudgetAmount = accountEquity.times(effectiveRiskPct).dividedBy(HUNDRED);
  const rawUnitsByRisk = riskBudgetAmount.dividedBy(stopDistance);
  const maxNotional = accountEquity.times(maxNotionalPct).dividedBy(HUNDRED).times(stageMultiplier);
  const rawUnitsByNotional = maxNotional.dividedBy(currentPrice);
  const cappedUnits = Decimal.min(rawUnitsByRisk, rawUnitsByNotional);

  // Strict floor to exchange lotSize — NEVER force a minimum 1 lot when risk budget cannot afford it.
  const targetLotsDecimal = cappedUnits.dividedBy(lotSize).floor();
  if (targetLotsDecimal.lte(ZERO)) {
    return zeroResult(
      `Risk budget (${riskBudgetAmount.toFixed(2)}) cannot afford 1 lot (${lotSize.toString()} units at stop distance ${stopDistance.toFixed(2)})`,
      effectiveRiskPct,
    );
  }

  const targetLots = targetLotsDecimal.toNumber();
  const targetQty = targetLotsDecimal.times(lotSize);
  const targetNotional = targetQty.times(currentPrice);

  const freezeSlices: string[] = [];
  let rem = targetQty;
  while (rem.gt(ZERO)) {
    const chunk = rem.gt(freezeLimit) ? freezeLimit : rem;
    freezeSlices.push(chunk.toString());
    rem = rem.minus(chunk);
  }

  return {
    fullKellyFraction: fullKelly.toFixed(6),
    quarterKellyRiskPct: quarterKellyPct.toFixed(4),
    drawdownThrottle,
    effectiveRiskPct: effectiveRiskPct.toFixed(4),
    riskBudgetAmount: riskBudgetAmount.toFixed(4),
    stopDistance: stopDistance.toFixed(4),
    targetLots,
    targetQuantity: targetQty.toString(),
    targetNotional: targetNotional.toFixed(4),
    freezeSliceCount: freezeSlices.length,
    freezeSlices,
    blockedReason: null,
  };
}
