import { Decimal } from '../decimal.ts';

/**
 * Computes Exponential Moving Average with SMA initialization (04 §3.4).
 *
 * alpha = 2 / (n + 1)
 * EMA_{n-1} = SMA_n(0 ... n-1) (seed)
 * EMA_t = alpha * close_t + (1 - alpha) * EMA_{t-1}
 *
 * Seeding with SMA is mandatory (04 §3.4). Supports resuming from previous state.
 */
export function computeEMA(
  series: readonly (Decimal | number | string | null)[],
  period: number,
  initialEma?: Decimal | number | string | null,
): { values: (Decimal | null)[]; lastEma: Decimal | null } {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const result: (Decimal | null)[] = new Array(series.length).fill(null);
  if (series.length === 0) return { values: result, lastEma: null };

  const alpha = new Decimal(2).dividedBy(new Decimal(period + 1));
  const oneMinusAlpha = new Decimal(1).minus(alpha);

  let currentEma: Decimal | null = initialEma ? new Decimal(initialEma) : null;
  let startIndex = 0;

  if (currentEma === null) {
    if (series.length < period) return { values: result, lastEma: null };

    // Compute SMA seed over the first 'period' complete elements
    let sum = new Decimal(0);
    for (let i = 0; i < period; i++) {
      const v = series[i];
      if (v === null || v === undefined) {
        // Gap encountered during warmup
        return { values: result, lastEma: null };
      }
      sum = sum.plus(new Decimal(v));
    }
    currentEma = sum.dividedBy(new Decimal(period));
    result[period - 1] = currentEma;
    startIndex = period;
  }

  for (let i = startIndex; i < series.length; i++) {
    const v = series[i];
    if (v === null || v === undefined) {
      result[i] = null;
      continue;
    }
    const close = new Decimal(v);
    if (currentEma !== null) {
      currentEma = alpha.times(close).plus(oneMinusAlpha.times(currentEma));
      result[i] = currentEma;
    } else {
      currentEma = close;
      result[i] = currentEma;
    }
  }

  return { values: result, lastEma: currentEma };
}
