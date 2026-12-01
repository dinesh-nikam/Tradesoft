import { Decimal as DecimalJs } from 'decimal.js';

/**
 * P4: Precision is set to 28 significant digits with ROUND_HALF_UP.
 * No intermediate rounding is permitted; round once at the persistence/display boundary (04 §1.1).
 */
export const Decimal = DecimalJs.clone({
  precision: 28,
  rounding: DecimalJs.ROUND_HALF_UP,
});

export type Decimal = DecimalJs;

/** Round to 4 decimal places HALF_UP (04 §1.2). */
export function round4(d: Decimal): Decimal {
  return d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

/** Round to 2 decimal places HALF_UP (04 §1.2). */
export function round2(d: Decimal): Decimal {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** Round to 6 decimal places HALF_UP (04 §1.2). */
export function round6(d: Decimal): Decimal {
  return d.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
}

/** Round to 8 decimal places HALF_UP (04 §1.2). */
export function round8(d: Decimal): Decimal {
  return d.toDecimalPlaces(8, Decimal.ROUND_HALF_UP);
}
