import { Decimal } from '../decimal.ts';

export interface ZigzagBar {
  date: string;
  close: Decimal | number | string;
}

export interface ZigzagPivot {
  index: number;
  date: string;
  price: Decimal;
  type: 'HIGH' | 'LOW';
  provisional: boolean;
}

export interface FibonacciLevel {
  ratio: number;
  price: Decimal;
}

export interface ZigzagResult {
  pivots: ZigzagPivot[];
  currentLevels: FibonacciLevel[];
  truncated: boolean;
}

const FIBONACCI_RATIOS = [0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0, 1.272, 1.618];

/**
 * Computes deterministic confirmed-pivot Fibonacci ZigZag (04 §4).
 *
 * Single-pass, O(n) time, non-repainting for all confirmed pivots.
 * Only the trailing provisional pivot can move as new bars arrive.
 */
export function computeZigZag(bars: readonly ZigzagBar[], thresholdPct = 3.0, maxPivots = 100): ZigzagResult {
  if (bars.length === 0) {
    return { pivots: [], currentLevels: [], truncated: false };
  }

  const threshold = new Decimal(thresholdPct).dividedBy(new Decimal(100));
  const onePlusThreshold = new Decimal(1).plus(threshold);
  const oneMinusThreshold = new Decimal(1).minus(threshold);

  const pivots: ZigzagPivot[] = [];

  let direction: 'NONE' | 'UP' | 'DOWN' = 'NONE';
  let initialHigh = new Decimal(bars[0]!.close);
  let initialHighIndex = 0;
  let initialLow = new Decimal(bars[0]!.close);
  let initialLowIndex = 0;

  let extreme = new Decimal(bars[0]!.close);
  let extremeIndex = 0;

  for (let i = 1; i < bars.length; i++) {
    const close = new Decimal(bars[i]!.close);

    if (direction === 'NONE') {
      if (close.greaterThan(initialHigh)) {
        initialHigh = close;
        initialHighIndex = i;
      }
      if (close.lessThan(initialLow)) {
        initialLow = close;
        initialLowIndex = i;
      }

      if (close.greaterThanOrEqualTo(initialLow.times(onePlusThreshold))) {
        direction = 'UP';
        pivots.push({
          index: initialLowIndex,
          date: bars[initialLowIndex]!.date,
          price: initialLow,
          type: 'LOW',
          provisional: false,
        });
        extreme = close;
        extremeIndex = i;
      } else if (close.lessThanOrEqualTo(initialHigh.times(oneMinusThreshold))) {
        direction = 'DOWN';
        pivots.push({
          index: initialHighIndex,
          date: bars[initialHighIndex]!.date,
          price: initialHigh,
          type: 'HIGH',
          provisional: false,
        });
        extreme = close;
        extremeIndex = i;
      }
    } else if (direction === 'UP') {
      if (close.greaterThan(extreme)) {
        extreme = close;
        extremeIndex = i;
      } else if (close.lessThanOrEqualTo(extreme.times(oneMinusThreshold))) {
        pivots.push({
          index: extremeIndex,
          date: bars[extremeIndex]!.date,
          price: extreme,
          type: 'HIGH',
          provisional: false,
        });
        direction = 'DOWN';
        extreme = close;
        extremeIndex = i;
      }
    } else if (direction === 'DOWN') {
      if (close.lessThan(extreme)) {
        extreme = close;
        extremeIndex = i;
      } else if (close.greaterThanOrEqualTo(extreme.times(onePlusThreshold))) {
        pivots.push({
          index: extremeIndex,
          date: bars[extremeIndex]!.date,
          price: extreme,
          type: 'LOW',
          provisional: false,
        });
        direction = 'UP';
        extreme = close;
        extremeIndex = i;
      }
    }
  }

  // Add the running trailing extreme as a provisional pivot if direction is active
  if (direction !== 'NONE') {
    pivots.push({
      index: extremeIndex,
      date: bars[extremeIndex]!.date,
      price: extreme,
      type: direction === 'UP' ? 'HIGH' : 'LOW',
      provisional: true,
    });
  }

  // Calculate Fibonacci levels from the latest swing leg
  const currentLevels = computeFibonacciLevels(pivots);

  // Check truncation
  let truncated = false;
  let finalPivots = pivots;
  if (finalPivots.length > maxPivots) {
    finalPivots = finalPivots.slice(finalPivots.length - maxPivots);
    truncated = true;
  }

  return { pivots: finalPivots, currentLevels, truncated };
}

function computeFibonacciLevels(pivots: readonly ZigzagPivot[]): FibonacciLevel[] {
  if (pivots.length < 2) return [];

  const startPivot = pivots[pivots.length - 2]!;
  const endPivot = pivots[pivots.length - 1]!;

  const priceA = startPivot.price;
  const priceB = endPivot.price;
  const range = priceB.minus(priceA);

  return FIBONACCI_RATIOS.map((ratio) => {
    let price: Decimal;
    const decRatio = new Decimal(String(ratio));
    if (ratio === 0.0) {
      price = priceB;
    } else if (ratio === 1.0) {
      price = priceA;
    } else if (ratio < 1.0) {
      // Retracement
      price = priceB.minus(decRatio.times(range));
    } else {
      // Extension: ratio - 1 past B
      const extension = decRatio.minus(new Decimal(1)).times(range);
      price = priceB.plus(extension);
    }
    return { ratio, price };
  });
}
