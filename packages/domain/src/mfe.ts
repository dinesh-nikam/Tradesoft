import { Decimal } from 'decimal.js';

/** A single price bar used for excursion calculations. All values are decimal strings. */
export interface MfeBar {
  high: string;
  low: string;
}

export interface MfeMetricsInput {
  side: 'LONG' | 'SHORT';
  entryPrice: string;
  exitPrice: string;
  bars: MfeBar[];
}

export interface MfeMetrics {
  mfe: string | null;
  mae: string | null;
  exitEfficiency: string | null;
}

/**
 * Pure MFE / MAE / exit-efficiency calculation. No I/O, clock, or randomness.
 * All inputs and outputs are decimal strings; all arithmetic uses decimal.js.
 */
export function computeMfeMetrics(input: MfeMetricsInput): MfeMetrics {
  const first = input.bars[0];
  if (!first) {
    return { mfe: null, mae: null, exitEfficiency: null };
  }

  const entry = new Decimal(input.entryPrice);
  const exit = new Decimal(input.exitPrice);
  const isLong = input.side === 'LONG';

  let maxHigh = new Decimal(first.high);
  let minLow = new Decimal(first.low);
  for (const bar of input.bars) {
    const high = new Decimal(bar.high);
    const low = new Decimal(bar.low);
    if (high.gt(maxHigh)) maxHigh = high;
    if (low.lt(minLow)) minLow = low;
  }

  const mfe = isLong ? maxHigh.minus(entry) : entry.minus(minLow);
  const mae = isLong ? entry.minus(minLow) : maxHigh.minus(entry);

  // How much of the favourable excursion was captured by the actual exit.
  const captured = isLong ? exit.minus(entry) : entry.minus(exit);
  const exitEfficiency = mfe.gt(0) ? captured.div(mfe).mul(100) : null;

  return {
    mfe: mfe.toFixed(4),
    mae: mae.toFixed(4),
    exitEfficiency: exitEfficiency === null ? null : exitEfficiency.toFixed(4),
  };
}
