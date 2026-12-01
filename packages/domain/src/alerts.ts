// Pure alert-only signal evaluation (no execution, no I/O, no clock).
// Inputs and outputs are plain decimal strings; all arithmetic uses decimal.js.

import { Decimal, parseDecimal } from './values.ts';

/** The seven conditions accepted by trd.alert_rule (02 §alert-only signals). */
export const ALERT_CONDITIONS = [
  'PRICE_ABOVE',
  'PRICE_BELOW',
  'CHANGE_PCT_ABOVE',
  'CHANGE_PCT_BELOW',
  'RSI_ABOVE',
  'RSI_BELOW',
  'VOLUME_SPIKE',
] as const;

export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

/** Values read from the latest stored daily/indicator snapshot. Missing fields mean "exclude". */
export interface AlertSnapshotValues {
  close: string;
  prevClose?: string | null;
  rsi14?: string | null;
  volume?: string | null;
  avgVolume20?: string | null;
}

export interface AlertEvaluation {
  condition: AlertCondition;
  threshold: string;
  /** The observed value (price, signed change %, RSI or volume multiple); null when inputs are missing. */
  value: string | null;
  triggered: boolean;
}

const OUTPUT_DP = 4;

function decimal(value: string | null | undefined): Decimal | null {
  return value === null || value === undefined || value === '' ? null : parseDecimal(value);
}

function output(value: Decimal | null): string | null {
  return value === null ? null : value.toFixed(OUTPUT_DP);
}

function result(
  condition: AlertCondition,
  threshold: string,
  observed: Decimal | null,
  triggered: (value: Decimal) => boolean,
): AlertEvaluation {
  return {
    condition,
    threshold,
    value: output(observed),
    triggered: observed !== null && triggered(observed),
  };
}

/** Signed close-to-close change in percent. Null when the previous close is missing or not positive. */
function changePct(snapshot: AlertSnapshotValues): Decimal | null {
  const close = decimal(snapshot.close);
  const prevClose = decimal(snapshot.prevClose);
  if (close === null || prevClose === null || prevClose.lte(0)) return null;
  return close.minus(prevClose).div(prevClose).times(100);
}

/** Volume relative to the stored 20-period average. Null when either input is missing or non-positive. */
function volumeMultiple(snapshot: AlertSnapshotValues): Decimal | null {
  const volume = decimal(snapshot.volume);
  const average = decimal(snapshot.avgVolume20);
  if (volume === null || average === null || average.lte(0)) return null;
  return volume.div(average);
}

/**
 * Evaluates one stored rule against one snapshot. Comparisons are strict for price/RSI/change,
 * and inclusive for VOLUME_SPIKE, per 04 §9 condition semantics. A missing required input never
 * triggers. CHANGE_PCT_BELOW treats the threshold as a positive magnitude of decline (a drop of
 * more than `threshold` percent).
 */
export function evaluateAlertCondition(
  condition: string,
  threshold: string,
  snapshot: AlertSnapshotValues,
): AlertEvaluation {
  if (!ALERT_CONDITIONS.includes(condition as AlertCondition)) {
    throw new Error(`Unsupported alert condition: ${condition}`);
  }
  const limit = parseDecimal(threshold);
  const code = condition as AlertCondition;

  switch (code) {
    case 'PRICE_ABOVE':
      return result(code, threshold, decimal(snapshot.close), (v) => v.gt(limit));
    case 'PRICE_BELOW':
      return result(code, threshold, decimal(snapshot.close), (v) => v.lt(limit));
    case 'CHANGE_PCT_ABOVE':
      return result(code, threshold, changePct(snapshot), (v) => v.gt(limit));
    case 'CHANGE_PCT_BELOW':
      return result(code, threshold, changePct(snapshot), (v) => v.lt(limit.abs().negated()));
    case 'RSI_ABOVE':
      return result(code, threshold, decimal(snapshot.rsi14), (v) => v.gt(limit));
    case 'RSI_BELOW':
      return result(code, threshold, decimal(snapshot.rsi14), (v) => v.lt(limit));
    case 'VOLUME_SPIKE':
      return result(code, threshold, volumeMultiple(snapshot), (v) => v.gte(limit));
  }
}
