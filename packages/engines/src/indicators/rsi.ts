import { Decimal } from '../decimal.ts';

export interface RSIState {
  avgGain: Decimal;
  avgLoss: Decimal;
}

/**
 * Computes Wilder's Relative Strength Index (04 §3.5).
 *
 * Warm-up: requires period + 1 prices before the first output (at index = period).
 * Degenerate cases:
 * - avgLoss == 0 && avgGain > 0 => 100
 * - avgGain == 0 && avgLoss > 0 => 0
 * - avgGain == 0 && avgLoss == 0 => 50 (flat series)
 */
export function computeRSI(
  series: readonly (Decimal | number | string | null)[],
  period = 14,
  initialState?: RSIState | null,
): { values: (Decimal | null)[]; lastState: RSIState | null } {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const result: (Decimal | null)[] = new Array(series.length).fill(null);
  if (series.length < 2) return { values: result, lastState: null };

  const decPeriod = new Decimal(period);
  const decPeriodMinusOne = new Decimal(period - 1);
  const dec100 = new Decimal(100);

  let avgGain: Decimal | null = initialState ? new Decimal(initialState.avgGain) : null;
  let avgLoss: Decimal | null = initialState ? new Decimal(initialState.avgLoss) : null;
  let startIndex = 1;

  if (avgGain === null || avgLoss === null) {
    if (series.length <= period) return { values: result, lastState: null };

    // Accumulate gains and losses over the first 'period' changes (from index 1 to period)
    let sumGain = new Decimal(0);
    let sumLoss = new Decimal(0);

    for (let i = 1; i <= period; i++) {
      const prev = series[i - 1];
      const curr = series[i];
      if (prev === null || prev === undefined || curr === null || curr === undefined) {
        return { values: result, lastState: null };
      }
      const change = new Decimal(curr).minus(new Decimal(prev));
      if (change.isPositive()) {
        sumGain = sumGain.plus(change);
      } else if (change.isNegative()) {
        sumLoss = sumLoss.plus(change.abs());
      }
    }

    avgGain = sumGain.dividedBy(decPeriod);
    avgLoss = sumLoss.dividedBy(decPeriod);
    result[period] = calculateRsiValue(avgGain, avgLoss, dec100);
    startIndex = period + 1;
  }

  for (let i = startIndex; i < series.length; i++) {
    const prev = series[i - 1];
    const curr = series[i];
    if (prev === null || prev === undefined || curr === null || curr === undefined) {
      result[i] = null;
      continue;
    }

    const change = new Decimal(curr).minus(new Decimal(prev));
    const currentGain = change.isPositive() ? change : new Decimal(0);
    const currentLoss = change.isNegative() ? change.abs() : new Decimal(0);

    avgGain = decPeriodMinusOne.times(avgGain!).plus(currentGain).dividedBy(decPeriod);
    avgLoss = decPeriodMinusOne.times(avgLoss!).plus(currentLoss).dividedBy(decPeriod);

    result[i] = calculateRsiValue(avgGain, avgLoss, dec100);
  }

  const lastState = avgGain && avgLoss ? { avgGain, avgLoss } : null;
  return { values: result, lastState };
}

function calculateRsiValue(avgGain: Decimal, avgLoss: Decimal, dec100: Decimal): Decimal {
  if (avgLoss.isZero()) {
    return avgGain.isZero() ? new Decimal(50) : dec100;
  }
  if (avgGain.isZero()) {
    return new Decimal(0);
  }
  const rs = avgGain.dividedBy(avgLoss);
  return dec100.minus(dec100.dividedBy(new Decimal(1).plus(rs)));
}
