import { Decimal, round4 } from '../decimal.ts';
import type { LevelBar, PivotMethod, PivotSet } from './types.ts';

const TWO = new Decimal(2);
const CAMARILLA_12 = new Decimal('1.1').dividedBy(12);
const CAMARILLA_6 = new Decimal('1.1').dividedBy(6);
const CAMARILLA_4 = new Decimal('1.1').dividedBy(4);
const FIB_38 = new Decimal('0.382');
const FIB_618 = new Decimal('0.618');

const decimalOf = (value: Decimal | number | string): Decimal => {
  const d = new Decimal(value);
  if (!d.isFinite()) throw new RangeError('Pivot inputs must be finite');
  return d;
};

/**
 * Classic floor-trader pivots (04 §11.4 helper): P = (H + L + C) / 3.
 * R1 = 2P - L, S1 = 2P - H, R2 = P + (H - L), S2 = P - (H - L), R3 = H + 2(P - L), S3 = L - 2(H - P).
 */
export function computeClassicPivots(bar: LevelBar): PivotSet {
  const high = decimalOf(bar.high);
  const low = decimalOf(bar.low);
  const close = decimalOf(bar.close);
  if (high.lt(low)) throw new RangeError('Pivot bar high must not be below its low');
  if (low.lte(0)) throw new RangeError('Pivot bar prices must be positive');

  const range = high.minus(low);
  const pivot = high.plus(low).plus(close).dividedBy(3);
  return {
    method: 'CLASSIC',
    pivot: round4(pivot),
    r1: round4(TWO.times(pivot).minus(low)),
    s1: round4(TWO.times(pivot).minus(high)),
    r2: round4(pivot.plus(range)),
    s2: round4(pivot.minus(range)),
    r3: round4(high.plus(TWO.times(pivot.minus(low)))),
    s3: round4(low.minus(TWO.times(high.minus(pivot)))),
  };
}

/**
 * Fibonacci pivots: P = (H + L + C) / 3, then 38.2%, 61.8% and 100% of the prior range
 * above and below P.
 */
export function computeFibonacciPivots(bar: LevelBar): PivotSet {
  const high = decimalOf(bar.high);
  const low = decimalOf(bar.low);
  const close = decimalOf(bar.close);
  if (high.lt(low)) throw new RangeError('Pivot bar high must not be below its low');
  if (low.lte(0)) throw new RangeError('Pivot bar prices must be positive');

  const range = high.minus(low);
  const pivot = high.plus(low).plus(close).dividedBy(3);
  return {
    method: 'FIBONACCI',
    pivot: round4(pivot),
    r1: round4(pivot.plus(FIB_38.times(range))),
    r2: round4(pivot.plus(FIB_618.times(range))),
    r3: round4(pivot.plus(range)),
    s1: round4(pivot.minus(FIB_38.times(range))),
    s2: round4(pivot.minus(FIB_618.times(range))),
    s3: round4(pivot.minus(range)),
  };
}

/**
 * Camarilla pivots use the prior close as the central line with 1.1/12, 1.1/6 and 1.1/4
 * of the prior range as the bands.
 */
export function computeCamarillaPivots(bar: LevelBar): PivotSet {
  const high = decimalOf(bar.high);
  const low = decimalOf(bar.low);
  const close = decimalOf(bar.close);
  if (high.lt(low)) throw new RangeError('Pivot bar high must not be below its low');
  if (low.lte(0)) throw new RangeError('Pivot bar prices must be positive');

  const range = high.minus(low);
  return {
    method: 'CAMARILLA',
    pivot: round4(close),
    r1: round4(close.plus(CAMARILLA_12.times(range))),
    r2: round4(close.plus(CAMARILLA_6.times(range))),
    r3: round4(close.plus(CAMARILLA_4.times(range))),
    s1: round4(close.minus(CAMARILLA_12.times(range))),
    s2: round4(close.minus(CAMARILLA_6.times(range))),
    s3: round4(close.minus(CAMARILLA_4.times(range))),
  };
}

/** All requested pivot sets for one completed bar, in the order requested. */
export function computePivots(
  bar: LevelBar,
  methods: readonly PivotMethod[] = ['CLASSIC', 'FIBONACCI', 'CAMARILLA'],
): PivotSet[] {
  if (methods.length === 0) throw new RangeError('At least one pivot method is required');
  const unique = new Set(methods);
  if (unique.size !== methods.length) throw new RangeError('Pivot methods must be unique');
  return methods.map((method) => {
    if (method === 'CLASSIC') return computeClassicPivots(bar);
    if (method === 'FIBONACCI') return computeFibonacciPivots(bar);
    if (method === 'CAMARILLA') return computeCamarillaPivots(bar);
    throw new RangeError(`Unknown pivot method: ${String(method)}`);
  });
}
