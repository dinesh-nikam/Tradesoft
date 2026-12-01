import { Decimal } from '../decimal.ts';

/**
 * Computes Simple Moving Average using an O(1) rolling sum accumulator (04 §3.3).
 *
 * SMA_t(n) = (1/n) * sum_{i=0}^{n-1} close_{t-i}
 *
 * Warm-up: returns null for indices < period - 1.
 */
export function computeSMA(
  series: readonly (Decimal | number | string | null)[],
  period: number,
): (Decimal | null)[] {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const result: (Decimal | null)[] = new Array(series.length).fill(null);
  if (series.length < period) return result;

  const decPeriod = new Decimal(period);
  let rollingSum = new Decimal(0);
  let validCount = 0;

  for (let i = 0; i < series.length; i++) {
    const val = series[i];
    if (val === null || val === undefined) {
      rollingSum = new Decimal(0);
      validCount = 0;
      continue;
    }

    const currentDec = new Decimal(val);
    rollingSum = rollingSum.plus(currentDec);
    validCount++;

    if (validCount > period) {
      const oldestVal = new Decimal(series[i - period]!);
      rollingSum = rollingSum.minus(oldestVal);
      result[i] = rollingSum.dividedBy(decPeriod);
    } else if (validCount === period) {
      result[i] = rollingSum.dividedBy(decPeriod);
    }
  }

  return result;
}
