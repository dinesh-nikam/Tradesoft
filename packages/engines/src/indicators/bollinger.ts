import { Decimal } from '../decimal.ts';
import { computeSMA } from './sma.ts';

export interface BollingerResult {
  middle: (Decimal | null)[];
  upper: (Decimal | null)[];
  lower: (Decimal | null)[];
  bandwidth: (Decimal | null)[];
  pctB: (Decimal | null)[];
}

/**
 * Computes Bollinger Bands using population standard deviation (04 §3.8).
 *
 * middle_t = SMA_t(n)
 * sigma_t = sqrt((1/n) * sum (close_{t-i} - middle_t)^2)
 * upper_t = middle_t + k * sigma_t
 * lower_t = middle_t - k * sigma_t
 * bandwidth = (upper - lower) / middle
 * pctB = (close - lower) / (upper - lower)
 */
export function computeBollingerBands(
  series: readonly (Decimal | number | string | null)[],
  period = 20,
  multiplier = 2,
): BollingerResult {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const len = series.length;
  const middle = computeSMA(series, period);
  const upper: (Decimal | null)[] = new Array(len).fill(null);
  const lower: (Decimal | null)[] = new Array(len).fill(null);
  const bandwidth: (Decimal | null)[] = new Array(len).fill(null);
  const pctB: (Decimal | null)[] = new Array(len).fill(null);

  const decPeriod = new Decimal(period);
  const decMultiplier = new Decimal(multiplier);

  for (let i = period - 1; i < len; i++) {
    const mid = middle[i];
    if (mid === null || mid === undefined) continue;

    let varianceSum = new Decimal(0);
    let valid = true;

    for (let j = 0; j < period; j++) {
      const v = series[i - j];
      if (v === null || v === undefined) {
        valid = false;
        break;
      }
      const diff = new Decimal(v).minus(mid);
      varianceSum = varianceSum.plus(diff.times(diff));
    }

    if (!valid) continue;

    const variance = varianceSum.dividedBy(decPeriod);
    const sigma = variance.sqrt();
    const bandOffset = decMultiplier.times(sigma);

    const up = mid.plus(bandOffset);
    const low = mid.minus(bandOffset);

    upper[i] = up;
    lower[i] = low;

    if (!mid.isZero()) {
      bandwidth[i] = up.minus(low).dividedBy(mid);
    }

    const bandWidthVal = up.minus(low);
    const currentClose = new Decimal(series[i]!);
    if (!bandWidthVal.isZero()) {
      pctB[i] = currentClose.minus(low).dividedBy(bandWidthVal);
    } else {
      pctB[i] = new Decimal('0.5');
    }
  }

  return { middle, upper, lower, bandwidth, pctB };
}
