import { Decimal, round4 } from '../decimal.ts';
import type { LevelBar, SwingZone } from './types.ts';

/** A confirmed fractal pivot: strict on the left, non-strict on the right so plateaus pick one bar. */
export interface SwingPivot {
  kind: SwingZone['kind'];
  price: Decimal;
  sessionDate: string;
}

const decimalOf = (value: Decimal | number | string): Decimal => {
  const d = new Decimal(value);
  if (!d.isFinite()) throw new RangeError('Swing inputs must be finite');
  return d;
};

/**
 * Fractal swing detection: bar i is a swing high when its high is above every high in the
 * `lookback` bars before it and at or above every high up to `lookback` bars after it. Lows
 * are mirrored. Only fully confirmed pivots are returned, so the last `lookback` bars never
 * produce a swing.
 */
export function detectSwingPivots(bars: readonly LevelBar[], lookback = 2): SwingPivot[] {
  if (!Number.isInteger(lookback) || lookback < 1)
    throw new RangeError('lookback must be a positive integer');
  if (bars.length < lookback * 2 + 1) return [];

  const pivots: SwingPivot[] = [];
  for (let i = lookback; i < bars.length - lookback; i++) {
    const bar = bars[i]!;
    const high = decimalOf(bar.high);
    const low = decimalOf(bar.low);

    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      const other = bars[j]!;
      if (j < i) {
        if (decimalOf(other.high).gte(high)) isHigh = false;
        if (decimalOf(other.low).lte(low)) isLow = false;
      } else {
        if (decimalOf(other.high).gt(high)) isHigh = false;
        if (decimalOf(other.low).lt(low)) isLow = false;
      }
      if (!isHigh && !isLow) break;
    }

    if (isHigh) pivots.push({ kind: 'RESISTANCE', price: high, sessionDate: bar.sessionDate });
    if (isLow) pivots.push({ kind: 'SUPPORT', price: low, sessionDate: bar.sessionDate });
  }
  return pivots;
}

/**
 * Groups pivots of the same kind whose prices are within `tolerancePct` of the cluster's
 * running midpoint. Clusters are built in ascending price order, so each pivot is compared
 * with a stable representative rather than with a drifting average.
 */
export function clusterSwingPivots(
  pivots: readonly SwingPivot[],
  tolerancePct: Decimal | number | string = '0.5',
): SwingZone[] {
  const tolerance = decimalOf(tolerancePct);
  if (tolerance.lt(0) || tolerance.gt(100)) throw new RangeError('tolerancePct must be between 0 and 100');

  const groups = new Map<SwingZone['kind'], SwingPivot[]>([
    ['SUPPORT', []],
    ['RESISTANCE', []],
  ]);
  for (const pivot of pivots) groups.get(pivot.kind)!.push(pivot);

  const zones: SwingZone[] = [];
  for (const [kind, list] of groups) {
    const sorted = [...list].sort((a, b) => a.price.comparedTo(b.price));
    let current: { mid: Decimal; low: Decimal; high: Decimal; touches: number; last: string } | null = null;
    const flush = () => {
      if (!current) return;
      zones.push({
        kind,
        price: round4(current.mid),
        low: round4(current.low),
        high: round4(current.high),
        touches: current.touches,
        lastSessionDate: current.last,
      });
    };

    for (const pivot of sorted) {
      if (!current) {
        current = {
          mid: pivot.price,
          low: pivot.price,
          high: pivot.price,
          touches: 1,
          last: pivot.sessionDate,
        };
        continue;
      }
      const band = current.mid.times(tolerance).dividedBy(100);
      if (pivot.price.minus(current.mid).abs().lte(band)) {
        current.touches += 1;
        current.low = Decimal.min(current.low, pivot.price);
        current.high = Decimal.max(current.high, pivot.price);
        current.mid = current.low.plus(current.high).dividedBy(2);
        if (pivot.sessionDate > current.last) current.last = pivot.sessionDate;
      } else {
        flush();
        current = {
          mid: pivot.price,
          low: pivot.price,
          high: pivot.price,
          touches: 1,
          last: pivot.sessionDate,
        };
      }
    }
    flush();
  }
  return zones;
}

/**
 * Splits clustered zones into support (below the reference price) and resistance (at or above
 * it) and keeps the nearest `limit` of each, so a planner sees the levels price must cross
 * first. A swing high below price acts as support once broken, so the final kind follows the
 * reference price, not the pivot that seeded the cluster.
 */
export function nearestZones(
  zones: readonly SwingZone[],
  reference: Decimal | number | string,
  limit = 3,
): { support: SwingZone[]; resistance: SwingZone[] } {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  const ref = decimalOf(reference);
  const support: SwingZone[] = [];
  const resistance: SwingZone[] = [];
  for (const zone of zones) {
    if (zone.price.lt(ref)) support.push({ ...zone, kind: 'SUPPORT' });
    else resistance.push({ ...zone, kind: 'RESISTANCE' });
  }
  support.sort((a, b) => b.price.comparedTo(a.price));
  resistance.sort((a, b) => a.price.comparedTo(b.price));
  return { support: support.slice(0, limit), resistance: resistance.slice(0, limit) };
}
