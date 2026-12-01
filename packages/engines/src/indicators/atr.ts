import { Decimal } from '../decimal.ts';
import { computeTrueRange, type BarHLC } from './true-range.ts';

/**
 * Computes Wilder's Average True Range (04 §3.6).
 *
 * Seed at index n-1: SMA of first n true ranges.
 * Subsequent bars: ATR_t = ((n-1) * ATR_{t-1} + TR_t) / n
 */
export function computeATR(
  bars: readonly BarHLC[],
  period = 14,
  initialAtr?: Decimal | number | string | null,
): { values: (Decimal | null)[]; lastAtr: Decimal | null } {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const result: (Decimal | null)[] = new Array(bars.length).fill(null);
  if (bars.length === 0) return { values: result, lastAtr: null };

  const trueRanges = computeTrueRange(bars);
  const decPeriod = new Decimal(period);
  const decPeriodMinusOne = new Decimal(period - 1);

  let currentAtr: Decimal | null = initialAtr ? new Decimal(initialAtr) : null;
  let startIndex = 1;

  if (currentAtr === null) {
    if (bars.length < period) return { values: result, lastAtr: null };

    let sumTR = new Decimal(0);
    for (let i = 0; i < period; i++) {
      sumTR = sumTR.plus(trueRanges[i]!);
    }
    currentAtr = sumTR.dividedBy(decPeriod);
    result[period - 1] = currentAtr;
    startIndex = period;
  } else {
    result[0] = currentAtr;
  }

  for (let i = startIndex; i < bars.length; i++) {
    const tr = trueRanges[i]!;
    currentAtr = decPeriodMinusOne.times(currentAtr!).plus(tr).dividedBy(decPeriod);
    result[i] = currentAtr;
  }

  return { values: result, lastAtr: currentAtr };
}
