import { Decimal, round4 } from '../decimal.ts';
import { computeADX } from '../indicators/adx.ts';
import { computeATR } from '../indicators/atr.ts';

export const REGIME_VERSION = 'regime/v1';

export const TREND_REGIMES = ['TRENDING_UP', 'TRENDING_DOWN', 'MEAN_REVERTING'] as const;
export type TrendRegime = (typeof TREND_REGIMES)[number];

export const VOLATILITY_REGIMES = ['LOW_VOL', 'NORMAL_VOL', 'VOLATILITY_EXPANSION'] as const;
export type VolatilityRegime = (typeof VOLATILITY_REGIMES)[number];

export interface RegimeBarInput {
  readonly high: Decimal | string | number;
  readonly low: Decimal | string | number;
  readonly close: Decimal | string | number;
}

export interface AllowedRegimes {
  readonly trend?: ReadonlyArray<TrendRegime> | undefined;
  readonly volatility?: ReadonlyArray<VolatilityRegime> | undefined;
}

export interface RegimeClassifierOptions {
  /** Wilder ADX period (default 14). */
  readonly adxPeriod?: number | undefined;
  /** ADX threshold above which market is considered trending when ER confirms (default '25'). */
  readonly adxTrendThreshold?: string | undefined;
  /** Kaufman Efficiency Ratio lookback period (default 14). */
  readonly erPeriod?: number | undefined;
  /** ER threshold confirming directional efficiency (default '0.30'). */
  readonly erTrendThreshold?: string | undefined;
  /** Wilder ATR period (default 14). */
  readonly atrPeriod?: number | undefined;
  /** Causal trailing window for ATR percentile rank (default 60). */
  readonly atrPercentileWindow?: number | undefined;
  /** ATR percentile <= low threshold classifies as LOW_VOL (default '25'). */
  readonly atrLowPercentile?: string | undefined;
  /** ATR percentile >= high threshold classifies as VOLATILITY_EXPANSION (default '80'). */
  readonly atrHighPercentile?: string | undefined;
  /** Optional causal India VIX series aligned bar-by-bar. */
  readonly indiaVixSeries?: ReadonlyArray<Decimal | string | number | null | undefined> | undefined;
  /** India VIX <= threshold triggers LOW_VOL (default '13'). */
  readonly vixLowThreshold?: string | undefined;
  /** India VIX >= threshold triggers VOLATILITY_EXPANSION (default '22'). */
  readonly vixExpansionThreshold?: string | undefined;
}

export interface RegimeTag {
  readonly index: number;
  readonly warmedUp: boolean;
  readonly trendState: TrendRegime;
  readonly volatilityState: VolatilityRegime;
  readonly adx: Decimal | null;
  readonly plusDI: Decimal | null;
  readonly minusDI: Decimal | null;
  readonly efficiencyRatio: Decimal | null;
  readonly atr: Decimal | null;
  readonly atrPercentile: Decimal | null;
  readonly indiaVix: Decimal | null;
}

const HUNDRED = new Decimal(100);

function computeCausalEfficiencyRatio(bars: readonly RegimeBarInput[], period: number): (Decimal | null)[] {
  const result: (Decimal | null)[] = new Array(bars.length).fill(null);
  if (period <= 0) throw new RangeError('erPeriod must be positive');
  for (let i = period; i < bars.length; i++) {
    const netChange = new Decimal(bars[i]!.close).minus(new Decimal(bars[i - period]!.close)).abs();
    let volatilitySum = new Decimal(0);
    for (let k = i - period + 1; k <= i; k++) {
      volatilitySum = volatilitySum.plus(
        new Decimal(bars[k]!.close).minus(new Decimal(bars[k - 1]!.close)).abs(),
      );
    }
    result[i] = volatilitySum.isZero() ? new Decimal(0) : round4(netChange.dividedBy(volatilitySum));
  }
  return result;
}

/**
 * Deterministic, strictly causal (zero look-ahead) market regime detector.
 * Every bar `i` is tagged using ONLY bars `[0..i]` and `indiaVixSeries[i]`.
 */
export function classifyRegimes(
  bars: readonly RegimeBarInput[],
  options: RegimeClassifierOptions = {},
): RegimeTag[] {
  const adxPeriod = options.adxPeriod ?? 14;
  const erPeriod = options.erPeriod ?? 14;
  const atrPeriod = options.atrPeriod ?? 14;
  const atrWindow = options.atrPercentileWindow ?? 60;

  if (!Number.isInteger(adxPeriod) || adxPeriod < 1) throw new RangeError('adxPeriod must be >= 1');
  if (!Number.isInteger(erPeriod) || erPeriod < 1) throw new RangeError('erPeriod must be >= 1');
  if (!Number.isInteger(atrPeriod) || atrPeriod < 1) throw new RangeError('atrPeriod must be >= 1');
  if (!Number.isInteger(atrWindow) || atrWindow < 1) throw new RangeError('atrPercentileWindow must be >= 1');

  const adxTrendThreshold = new Decimal(options.adxTrendThreshold ?? '25');
  const erTrendThreshold = new Decimal(options.erTrendThreshold ?? '0.30');
  const atrLowPercentile = new Decimal(options.atrLowPercentile ?? '25');
  const atrHighPercentile = new Decimal(options.atrHighPercentile ?? '80');
  const vixLowThreshold = new Decimal(options.vixLowThreshold ?? '13');
  const vixExpansionThreshold = new Decimal(options.vixExpansionThreshold ?? '22');

  const hlc = bars.map((b) => ({ high: b.high, low: b.low, close: b.close }));
  const adxRes = computeADX(hlc, adxPeriod);
  const atrRes = computeATR(hlc, atrPeriod);
  const erSeries = computeCausalEfficiencyRatio(bars, erPeriod);

  const tags: RegimeTag[] = new Array(bars.length);

  for (let i = 0; i < bars.length; i++) {
    const adxVal = adxRes.adx[i] ?? null;
    const plusDI = adxRes.plusDI[i] ?? null;
    const minusDI = adxRes.minusDI[i] ?? null;
    const erVal = erSeries[i] ?? null;
    const atrVal = atrRes.values[i] ?? null;

    const rawVix = options.indiaVixSeries?.[i];
    const indiaVix = rawVix !== undefined && rawVix !== null ? new Decimal(rawVix) : null;

    // Causal ATR percentile over trailing window [max(0, i - atrWindow + 1) .. i] using mid-rank.
    let atrPercentile: Decimal | null = null;
    if (atrVal !== null) {
      const winStart = Math.max(0, i - atrWindow + 1);
      let totalValid = 0;
      let lessCount = 0;
      let equalCount = 0;
      for (let j = winStart; j <= i; j++) {
        const sample = atrRes.values[j];
        if (sample !== null && sample !== undefined) {
          totalValid++;
          if (sample.lessThan(atrVal)) lessCount++;
          else if (sample.equals(atrVal)) equalCount++;
        }
      }
      if (totalValid > 0) {
        const midRank = new Decimal(lessCount).plus(new Decimal(equalCount).times('0.5'));
        atrPercentile = round4(midRank.dividedBy(totalValid).times(HUNDRED));
      }
    }

    // Trend classification (strictly causal).
    let trendState: TrendRegime = 'MEAN_REVERTING';
    if (adxVal !== null && plusDI !== null && minusDI !== null) {
      const erConfirms = erVal === null || erVal.greaterThanOrEqualTo(erTrendThreshold);
      if (adxVal.greaterThanOrEqualTo(adxTrendThreshold) && erConfirms) {
        if (plusDI.greaterThan(minusDI)) trendState = 'TRENDING_UP';
        else if (minusDI.greaterThan(plusDI)) trendState = 'TRENDING_DOWN';
      }
    }

    // Volatility classification (VIX + causal ATR percentile).
    let volatilityState: VolatilityRegime = 'NORMAL_VOL';
    const vixExpansion = indiaVix !== null && indiaVix.greaterThanOrEqualTo(vixExpansionThreshold);
    const atrExpansion = atrPercentile !== null && atrPercentile.greaterThanOrEqualTo(atrHighPercentile);
    const vixLow = indiaVix !== null && indiaVix.lessThanOrEqualTo(vixLowThreshold);
    const atrLow = atrPercentile !== null && atrPercentile.lessThanOrEqualTo(atrLowPercentile);

    if (vixExpansion || atrExpansion) {
      volatilityState = 'VOLATILITY_EXPANSION';
    } else if (vixLow || atrLow) {
      volatilityState = 'LOW_VOL';
    }

    const warmedUp = adxVal !== null && atrVal !== null;

    tags[i] = {
      index: i,
      warmedUp,
      trendState,
      volatilityState,
      adx: adxVal ? round4(adxVal) : null,
      plusDI: plusDI ? round4(plusDI) : null,
      minusDI: minusDI ? round4(minusDI) : null,
      efficiencyRatio: erVal,
      atr: atrVal ? round4(atrVal) : null,
      atrPercentile,
      indiaVix: indiaVix ? round4(indiaVix) : null,
    };
  }

  return tags;
}

/**
 * Checks whether a bar's regime tag satisfies a strategy's `allowedRegimes` constraint.
 * When `allowedRegimes` is undefined or a dimension is omitted, all regimes on that dimension are allowed.
 */
export function isRegimeAllowed(
  tag: RegimeTag | undefined,
  allowedRegimes: AllowedRegimes | undefined,
): boolean {
  if (!allowedRegimes) return true;
  if (!tag) return false;
  if (allowedRegimes.trend && allowedRegimes.trend.length > 0) {
    if (!allowedRegimes.trend.includes(tag.trendState)) return false;
  }
  if (allowedRegimes.volatility && allowedRegimes.volatility.length > 0) {
    if (!allowedRegimes.volatility.includes(tag.volatilityState)) return false;
  }
  return true;
}
