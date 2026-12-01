import { Decimal, round4 } from '../decimal.ts';

/**
 * 04 §6.4: Rolling 5-period SMA over positive_pct values.
 * Returns null if fewer than 5 observations are provided (4 previous + 1 current).
 *
 * @param currentPositivePct The current session's positive_pct (string or Decimal)
 * @param previousPositivePcts Up to 4 previous available sessions in chronological order [oldest, ..., newest]
 */
export function computeBreadthSMA5(
  currentPositivePct: string | Decimal,
  previousPositivePcts: (string | Decimal)[],
): string | null {
  // If we don't have at least 4 previous sessions, we have fewer than 5 rows total.
  if (previousPositivePcts.length < 4) {
    return null;
  }

  // Take the 4 most recent previous sessions (in case caller passed more)
  const window4 = previousPositivePcts.slice(-4);
  let sum = new Decimal(currentPositivePct);

  for (const prev of window4) {
    sum = sum.plus(new Decimal(prev));
  }

  const sma = round4(sum.dividedBy(5));
  return sma.toFixed(4);
}
