import { Decimal } from '../decimal.ts';

/**
 * Rounds a price to the instrument tick size using ROUND_HALF_UP (04 §5.2).
 */
export function roundToTick(price: Decimal | number | string, tickSize: Decimal | number | string): Decimal {
  const p = new Decimal(price);
  const t = new Decimal(tickSize);
  if (t.isZero() || t.isNegative()) {
    throw new Error('Tick size must be strictly positive');
  }
  const ticks = p.dividedBy(t).round();
  return ticks.times(t);
}

/**
 * Computes absolute brick size from anchor price, brick percentage, and tick size (04 §5.2).
 *
 * brick_size_abs = max( tick_size, round_to_tick( anchor_price * brick_pct / 100 ) )
 *
 * - Floored at one tick.
 * - Rounded to instrument's tick size, NOT to 2 decimal places.
 * - Held constant across the entire set.
 */
export function computeBrickSize(
  anchorPrice: Decimal | number | string,
  brickPct: Decimal | number | string,
  tickSize: Decimal | number | string = '0.05',
): Decimal {
  const anchor = new Decimal(anchorPrice);
  const pct = new Decimal(brickPct);
  const tick = new Decimal(tickSize);

  if (anchor.isNegative() || anchor.isZero()) {
    throw new Error('Anchor price must be strictly positive');
  }
  if (pct.isNegative() || pct.isZero()) {
    throw new Error('Brick percentage must be strictly positive');
  }

  const raw = anchor.times(pct).dividedBy(new Decimal(100));
  const rounded = roundToTick(raw, tick);
  return Decimal.max(tick, rounded);
}
