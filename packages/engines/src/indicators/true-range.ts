import { Decimal } from '../decimal.ts';

export interface BarHLC {
  high: Decimal | number | string;
  low: Decimal | number | string;
  close: Decimal | number | string;
}

/**
 * Computes True Range series (04 §3.6).
 *
 * TR_t = max(high_t - low_t, |high_t - close_{t-1}|, |low_t - close_{t-1}|)
 * TR_0 = high_0 - low_0
 */
export function computeTrueRange(bars: readonly BarHLC[]): Decimal[] {
  if (bars.length === 0) return [];
  const result: Decimal[] = new Array(bars.length);

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    const high = new Decimal(bar.high);
    const low = new Decimal(bar.low);
    const hl = high.minus(low);

    if (i === 0) {
      result[i] = hl;
    } else {
      const prevClose = new Decimal(bars[i - 1]!.close);
      const hc = high.minus(prevClose).abs();
      const lc = low.minus(prevClose).abs();
      result[i] = Decimal.max(hl, hc, lc);
    }
  }

  return result;
}
