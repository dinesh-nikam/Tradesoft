import { Decimal, round4 } from '../decimal.ts';

export const STATS_VERSION = 'time-series-stats/v1';

export interface Stat52wInputBar {
  sessionDate: string;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  isPartial: boolean;
}

export interface Stat52wResult {
  asOfDate: string;
  high252: Decimal;
  low252: Decimal;
  close: Decimal;
  pctFromHigh: Decimal;
  pctFromLow: Decimal;
  sessionsUsed: number;
}

/**
 * Compute 52-week statistics over a sliding window of complete bars (04 §3.10).
 * window = last min(252, complete_bars) ending at t.
 * Minimum data: returns null if sessionsUsed < 60.
 */
export function compute52wStats(
  asOfDate: string,
  completeBarsEndingAtDate: readonly Stat52wInputBar[],
): Stat52wResult | null {
  // Exclude partial bars per 04 §3.10
  const complete = completeBarsEndingAtDate.filter((b) => !b.isPartial);
  const n = complete.length;
  if (n < 60) return null;

  const window = complete.slice(Math.max(0, n - 252));
  const sessionsUsed = window.length;
  if (sessionsUsed < 60) return null;

  let high252 = window[0]!.high;
  let low252 = window[0]!.low;

  for (let i = 0; i < window.length; i++) {
    const b = window[i]!;
    if (b.high.gt(high252)) high252 = b.high;
    if (b.low.lt(low252)) low252 = b.low;
  }

  const latest = window[window.length - 1]!;
  const close = latest.close;

  // Sign convention (04 §3.10):
  // pct_from_high = (close - high_252) / high_252 * 100 <= 0
  // pct_from_low = (close - low_252) / low_252 * 100 >= 0
  const pctFromHigh = round4(close.sub(high252).div(high252).mul(100));
  const pctFromLow = round4(close.sub(low252).div(low252).mul(100));

  return {
    asOfDate,
    high252: round4(high252),
    low252: round4(low252),
    close: round4(close),
    pctFromHigh,
    pctFromLow,
    sessionsUsed,
  };
}

/**
 * Calculate change percentage relative to previous close (04 §2.9).
 * change_pct = (close - prev_close) / prev_close * 100
 */
export function calculateChangePct(close: Decimal, prevClose: Decimal | null): Decimal | null {
  if (prevClose === null || prevClose.lte(0)) return null;
  return round4(close.sub(prevClose).div(prevClose).mul(100));
}

/**
 * Compute simple moving average of volume (04 §3.9).
 * Used for avg_volume_5, avg_volume_10, avg_volume_20, avg_volume_50.
 */
export function computeVolumeAverage(
  volumes: readonly (number | bigint | Decimal)[],
  period: number,
): Decimal | null {
  if (volumes.length < period || period <= 0) return null;
  const window = volumes.slice(-period);
  let sum = new Decimal(0);
  for (const v of window) {
    sum = sum.add(v.toString());
  }
  return sum.div(period).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}
