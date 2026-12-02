import { Decimal, round4 } from '../decimal.ts';
import { expandGrid, type GridPoint } from '../backtest/grid.ts';
import { computeMetrics } from '../backtest/metrics.ts';
import { runBacktest } from '../backtest/runner.ts';
import type {
  BacktestBar,
  BacktestConfig,
  BacktestMetrics,
  BacktestTrade,
  EquityPoint,
  StrategySpec,
} from '../backtest/types.ts';
import {
  computeDeflatedSharpe,
  computeSharpeAndMoments,
  type DeflatedSharpeResult,
} from './deflated-sharpe.ts';
import {
  evaluateGraduationGate,
  type GraduationGateVerdict,
  type GraduationThresholds,
} from './graduation-gate.ts';

export type WalkForwardMode = 'ANCHORED' | 'UNANCHORED';
export type WalkForwardObjective = 'NET_SHARPE' | 'PROFIT_FACTOR' | 'NET_RETURN_PCT';

export interface WalkForwardDimension {
  readonly name: string;
  /** JSON-pointer style path into StrategySpec (e.g. "/entry/fastPeriod" or "/strategy/entry/fastPeriod"). */
  readonly path: string;
  readonly start: string;
  readonly end: string;
  readonly step: string;
}

export interface WalkForwardInput {
  readonly bars: readonly BacktestBar[];
  readonly mode: WalkForwardMode;
  readonly inSampleBars: number;
  readonly outOfSampleBars: number;
  readonly stepBars?: number | undefined;
  /** Gap bars excluded between IS end and OOS start to prevent label leakage. */
  readonly purgeBars: number;
  /** Gap bars tracked after an OOS window before the next fold. */
  readonly embargoBars?: number | undefined;
  readonly strategyTemplate: StrategySpec;
  readonly baseConfig: Omit<BacktestConfig, 'strategy'>;
  readonly dimensions: readonly WalkForwardDimension[];
  readonly maxCombinations?: number | undefined;
  readonly objective?: WalkForwardObjective | undefined;
  /** Annualization periods per year for Sharpe / DSR (default 252). */
  readonly periodsPerYear?: number | undefined;
  readonly graduationThresholds?: GraduationThresholds | undefined;
}

export interface WalkForwardFoldResult {
  readonly foldIndex: number;
  readonly inSampleRange: { readonly startIdx: number; readonly endIdx: number; readonly bars: number };
  readonly purgeRange: { readonly startIdx: number; readonly endIdx: number; readonly bars: number };
  readonly outOfSampleRange: { readonly startIdx: number; readonly endIdx: number; readonly bars: number };
  readonly selectedParameters: Readonly<Record<string, string>>;
  readonly selectedCombinationIndex: number;
  readonly inSampleMetrics: BacktestMetrics;
  readonly inSampleSharpe: Decimal;
  readonly outOfSampleMetrics: BacktestMetrics;
  readonly outOfSampleSharpe: Decimal;
  readonly outOfSampleTrades: number;
}

export interface WalkForwardResult {
  readonly mode: WalkForwardMode;
  readonly totalCombinationsPerFold: number;
  readonly folds: WalkForwardFoldResult[];
  readonly oosMetrics: BacktestMetrics;
  readonly oosNetSharpe: Decimal;
  /** Annualized OOS return / Mean annualized IS return (null when IS return <= 0). */
  readonly walkForwardEfficiency: Decimal | null;
  readonly deflatedSharpe: DeflatedSharpeResult;
  readonly graduationGate: GraduationGateVerdict;
  readonly oosTrades: BacktestTrade[];
  readonly oosEquityCurve: EquityPoint[];
}

const HUNDRED = new Decimal(100);
const ONE = new Decimal(1);
const ZERO = new Decimal(0);

function applyParameterOverrides(
  template: StrategySpec,
  dimensions: readonly WalkForwardDimension[],
  point: GridPoint,
): StrategySpec {
  const clone = structuredClone(template) as unknown as Record<string, unknown>;
  for (const dim of dimensions) {
    const val = point.parameters.get(dim.name);
    if (val === undefined) continue;
    const rawParts = dim.path.replace(/^\/+/, '').split('/').filter(Boolean);
    const parts = rawParts[0] === 'strategy' ? rawParts.slice(1) : rawParts;
    if (parts.length === 0) {
      throw new RangeError(`Invalid dimension path: ${dim.path}`);
    }
    let cursor: Record<string, unknown> = clone;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i]!;
      const next = cursor[key];
      if (!next || typeof next !== 'object') {
        throw new RangeError(`Path ${dim.path} does not resolve inside StrategySpec`);
      }
      cursor = next as Record<string, unknown>;
    }
    const leafKey = parts[parts.length - 1]!;
    const existing = cursor[leafKey];
    cursor[leafKey] = typeof existing === 'number' ? val.toNumber() : val.toString();
  }
  return clone as unknown as StrategySpec;
}

function equityReturns(curve: readonly EquityPoint[]): Decimal[] {
  const returns: Decimal[] = [];
  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1]!.equity;
    const curr = curve[i]!.equity;
    if (prev.gt(ZERO)) {
      returns.push(curr.minus(prev).dividedBy(prev));
    } else {
      returns.push(ZERO);
    }
  }
  return returns;
}

function scoreObjective(objective: WalkForwardObjective, metrics: BacktestMetrics, sharpe: Decimal): Decimal {
  if (objective === 'NET_SHARPE') return sharpe;
  if (objective === 'NET_RETURN_PCT') return metrics.totalReturnPct;
  // PROFIT_FACTOR
  if (metrics.profitFactor !== null) return metrics.profitFactor;
  return metrics.grossProfit.gt(ZERO) && metrics.tradeCount > 0 ? new Decimal('9999') : ZERO;
}

/**
 * Anchored & Unanchored Walk-Forward Optimization engine with purge/embargo gaps,
 * exact 2026 cost evaluation, and Bailey-Lopez de Prado Deflated Sharpe gating.
 */
export function runWalkForward(input: WalkForwardInput): WalkForwardResult {
  const { bars, mode, inSampleBars, outOfSampleBars, purgeBars, strategyTemplate, baseConfig, dimensions } =
    input;
  const stepBars = input.stepBars ?? outOfSampleBars;
  const embargoBars = input.embargoBars ?? 0;
  const maxCombinations = input.maxCombinations ?? 500;
  const objective: WalkForwardObjective = input.objective ?? 'NET_SHARPE';
  const periodsPerYear = input.periodsPerYear ?? 252;

  if (!Number.isInteger(inSampleBars) || inSampleBars < 2) {
    throw new RangeError('inSampleBars must be an integer >= 2');
  }
  if (!Number.isInteger(outOfSampleBars) || outOfSampleBars < 2) {
    throw new RangeError('outOfSampleBars must be an integer >= 2');
  }
  if (!Number.isInteger(stepBars) || stepBars < 1) {
    throw new RangeError('stepBars must be an integer >= 1');
  }
  if (!Number.isInteger(purgeBars) || purgeBars < 0) {
    throw new RangeError('purgeBars must be an integer >= 0');
  }
  if (!Number.isInteger(embargoBars) || embargoBars < 0) {
    throw new RangeError('embargoBars must be an integer >= 0');
  }

  const grid = expandGrid(
    dimensions.map((d) => ({ name: d.name, start: d.start, end: d.end, step: d.step })),
    maxCombinations,
  );
  if (!grid || grid.length === 0) {
    throw new RangeError('Parameter grid could not be expanded or exceeded maxCombinations');
  }

  const folds: WalkForwardFoldResult[] = [];
  const allOosReturns: Decimal[] = [];
  const allOosTrades: BacktestTrade[] = [];
  const oosEquityCurve: EquityPoint[] = [];

  const initialCapital = new Decimal(baseConfig.initialCapital);
  let compoundedEquity = initialCapital;
  let seqTrade = 0;

  // Track mean per-period Sharpe across folds for each combinationIndex for DSR variance.
  const perComboSharpeSum: Decimal[] = new Array(grid.length).fill(ZERO);
  let foldCount = 0;
  let isAnnualizedReturnSum = ZERO;

  for (let k = 0; ; k++) {
    const stride = k * (stepBars + embargoBars);
    const isStart = mode === 'ANCHORED' ? 0 : stride;
    const isEnd = mode === 'ANCHORED' ? inSampleBars + stride : isStart + inSampleBars;
    const oosStart = isEnd + purgeBars;
    const oosEnd = oosStart + outOfSampleBars;

    if (oosEnd > bars.length) break;

    const isSlice = bars.slice(isStart, isEnd);
    const oosSlice = bars.slice(oosStart, oosEnd);

    let bestPoint: GridPoint | null = null;
    let bestSpec: StrategySpec | null = null;
    let bestScore: Decimal | null = null;
    let bestIsResult: ReturnType<typeof runBacktest> | null = null;
    let bestIsSharpe = ZERO;

    for (const point of grid) {
      const candidateSpec = applyParameterOverrides(strategyTemplate, dimensions, point);
      const res = runBacktest(isSlice, { ...baseConfig, strategy: candidateSpec });
      const rets = equityReturns(res.equityCurve);
      const moments = computeSharpeAndMoments(rets, periodsPerYear);

      perComboSharpeSum[point.combinationIndex] = perComboSharpeSum[point.combinationIndex]!.plus(
        moments.perPeriodSharpe,
      );

      const score = scoreObjective(objective, res.metrics, moments.annualizedSharpe);
      if (bestScore === null || score.greaterThan(bestScore)) {
        bestScore = score;
        bestPoint = point;
        bestSpec = candidateSpec;
        bestIsResult = res;
        bestIsSharpe = moments.annualizedSharpe;
      }
    }

    if (!bestPoint || !bestSpec || !bestIsResult) {
      throw new Error(`Walk-forward fold ${k} failed to evaluate any parameter combination`);
    }

    // Evaluate chosen parameters on strictly unseen OOS window.
    const oosRes = runBacktest(oosSlice, {
      ...baseConfig,
      initialCapital: compoundedEquity,
      strategy: bestSpec,
    });
    const oosFoldReturns = equityReturns(oosRes.equityCurve);
    const oosMoments = computeSharpeAndMoments(oosFoldReturns, periodsPerYear);

    for (const r of oosFoldReturns) {
      allOosReturns.push(r);
    }

    // Chain OOS equity points cleanly.
    for (const pt of oosRes.equityCurve) {
      oosEquityCurve.push({
        ...pt,
        seq: oosEquityCurve.length + 1,
      });
    }
    compoundedEquity = oosRes.finalEquity;

    for (const t of oosRes.trades) {
      seqTrade++;
      allOosTrades.push({ ...t, seq: seqTrade });
    }

    const isAnnualized =
      bestIsResult.metrics.cagrPct ??
      bestIsResult.metrics.totalReturnPct.times(periodsPerYear).dividedBy(isSlice.length);
    isAnnualizedReturnSum = isAnnualizedReturnSum.plus(isAnnualized);

    const paramMap: Record<string, string> = {};
    for (const [key, val] of bestPoint.parameters.entries()) {
      paramMap[key] = val.toString();
    }

    folds.push({
      foldIndex: k,
      inSampleRange: { startIdx: isStart, endIdx: isEnd, bars: isSlice.length },
      purgeRange: { startIdx: isEnd, endIdx: oosStart, bars: purgeBars },
      outOfSampleRange: { startIdx: oosStart, endIdx: oosEnd, bars: oosSlice.length },
      selectedParameters: paramMap,
      selectedCombinationIndex: bestPoint.combinationIndex,
      inSampleMetrics: bestIsResult.metrics,
      inSampleSharpe: round4(bestIsSharpe),
      outOfSampleMetrics: oosRes.metrics,
      outOfSampleSharpe: round4(oosMoments.annualizedSharpe),
      outOfSampleTrades: oosRes.trades.length,
    });

    foldCount++;
  }

  if (foldCount === 0) {
    throw new RangeError(
      `Insufficient bars (${bars.length}) for at least one walk-forward fold (IS=${inSampleBars}, purge=${purgeBars}, OOS=${outOfSampleBars})`,
    );
  }

  const trialMeanPerPeriodSharpes = perComboSharpeSum.map((sum) => sum.dividedBy(foldCount));

  const oosMetrics = computeMetrics(allOosTrades, oosEquityCurve, initialCapital);
  const deflatedSharpe = computeDeflatedSharpe({
    returns: allOosReturns,
    trialsCount: grid.length,
    trialPerPeriodSharpes: trialMeanPerPeriodSharpes,
    periodsPerYear,
  });

  const meanIsAnnualized = isAnnualizedReturnSum.dividedBy(foldCount);
  const totalOosBars = folds.reduce((acc, f) => acc + f.outOfSampleRange.bars, 0);
  const oosAnnualizedReturn =
    oosMetrics.cagrPct ??
    (totalOosBars > 0
      ? compoundedEquity
          .dividedBy(initialCapital)
          .minus(ONE)
          .times(HUNDRED)
          .times(periodsPerYear)
          .dividedBy(totalOosBars)
      : ZERO);

  const walkForwardEfficiency = meanIsAnnualized.gt(ZERO)
    ? round4(oosAnnualizedReturn.dividedBy(meanIsAnnualized))
    : null;

  const graduationGate = evaluateGraduationGate(
    {
      oosNetSharpe: deflatedSharpe.observedAnnualizedSharpe,
      oosProfitFactor: oosMetrics.profitFactor,
      oosGrossProfit: oosMetrics.grossProfit,
      dsrPValue: deflatedSharpe.pValue,
      oosTradeCount: oosMetrics.tradeCount,
    },
    input.graduationThresholds,
  );

  return {
    mode,
    totalCombinationsPerFold: grid.length,
    folds,
    oosMetrics,
    oosNetSharpe: deflatedSharpe.observedAnnualizedSharpe,
    walkForwardEfficiency,
    deflatedSharpe,
    graduationGate,
    oosTrades: allOosTrades,
    oosEquityCurve,
  };
}
