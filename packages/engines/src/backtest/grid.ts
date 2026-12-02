import { Decimal } from '../decimal.ts';

/**
 * A single point in the cartesian parameter grid. `combinationIndex` is the
 * deterministic ordinal (BT-4: identical inputs always produce the same ordering).
 */
export interface GridPoint {
  readonly combinationIndex: number;
  readonly parameters: ReadonlyMap<string, Decimal>;
}

/**
 * Expands a list of sweep dimensions into a deterministic cartesian grid.
 * Each dimension's values are generated with decimal.js arithmetic, so there is
 * no floating-point step drift. Points are ordered lexicographically by
 * dimension declaration order (first dimension varies slowest).
 *
 * Returns `null` when the expanded grid exceeds `maxCombinations`, so callers
 * can reject unbounded fan-out before enqueuing work.
 */
export function expandGrid(
  dimensions: ReadonlyArray<{
    readonly name: string;
    readonly start: string;
    readonly end: string;
    readonly step: string;
  }>,
  maxCombinations: number,
): GridPoint[] | null {
  const valueLists: Decimal[][] = [];

  for (const dim of dimensions) {
    const start = new Decimal(dim.start);
    const end = new Decimal(dim.end);
    const step = new Decimal(dim.step);

    if (!step.isPositive() || step.isNaN() || !step.isFinite()) return null;
    if (end.lessThan(start)) return null;

    const values: Decimal[] = [];
    let current = start;
    while (current.lessThanOrEqualTo(end)) {
      values.push(current);
      current = current.plus(step);
      // Safety brake: a pathological step could produce an enormous list
      if (values.length > 10_000) return null;
    }
    valueLists.push(values);
  }

  // Compute total combinations
  let total = 1;
  for (const values of valueLists) {
    total *= values.length;
    if (total > maxCombinations) return null;
  }

  const points: GridPoint[] = [];
  const counts = valueLists.map((v) => v.length);

  for (let i = 0; i < total; i++) {
    const params = new Map<string, Decimal>();
    let remaining = i;
    for (let d = dimensions.length - 1; d >= 0; d--) {
      const count = counts[d]!;
      const dimIndex = remaining % count;
      remaining = Math.floor(remaining / count);
      params.set(dimensions[d]!.name, valueLists[d]![dimIndex]!);
    }
    points.push({ combinationIndex: i, parameters: params });
  }

  return points;
}
