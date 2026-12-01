import { Decimal, round2, round4 } from '../decimal.ts';
import type { PositionSizeInput, PositionSizePlan } from './types.ts';

const HUNDRED = new Decimal(100);

const decimalOf = (value: Decimal | number | string, name: string): Decimal => {
  const d = new Decimal(value);
  if (!d.isFinite()) throw new RangeError(`${name} must be finite`);
  return d;
};

/**
 * Risk-based position sizing: units = floor(capital × risk% ÷ |entry − stop|), floored to a
 * whole lot and capped so notional never exceeds `maxNotionalPct` of capital. The direction
 * follows the side of the stop (stop below entry is long, above is short).
 */
export function computePositionSize(input: PositionSizeInput): PositionSizePlan {
  const capital = decimalOf(input.capital, 'capital');
  const riskPct = decimalOf(input.riskPct, 'riskPct');
  const entry = decimalOf(input.entry, 'entry');
  const stop = decimalOf(input.stop, 'stop');
  const lotSize = input.lotSize ?? 1;
  const maxNotionalPct = decimalOf(input.maxNotionalPct ?? 100, 'maxNotionalPct');

  if (capital.lte(0)) throw new RangeError('capital must be positive');
  if (riskPct.lte(0) || riskPct.gt(100)) throw new RangeError('riskPct must be in (0, 100]');
  if (entry.lte(0) || stop.lte(0)) throw new RangeError('entry and stop must be positive');
  if (entry.eq(stop)) throw new RangeError('entry and stop must differ');
  if (!Number.isInteger(lotSize) || lotSize < 1) throw new RangeError('lotSize must be a positive integer');
  if (maxNotionalPct.lte(0) || maxNotionalPct.gt(100)) {
    throw new RangeError('maxNotionalPct must be in (0, 100]');
  }

  const direction = stop.lt(entry) ? 'LONG' : 'SHORT';
  const riskPerUnit = entry.minus(stop).abs();
  const riskAmount = capital.times(riskPct).dividedBy(HUNDRED);
  const lot = new Decimal(lotSize);

  const rawUnits = riskAmount.dividedBy(riskPerUnit);
  let units = rawUnits.dividedBy(lot).floor().times(lot);
  const maxNotional = capital.times(maxNotionalPct).dividedBy(HUNDRED);
  const unitsByNotional = maxNotional.dividedBy(entry).dividedBy(lot).floor().times(lot);
  if (units.gt(unitsByNotional)) units = unitsByNotional;

  const integerUnits = units.toNumber();
  const notional = units.times(entry);
  const target = input.target === undefined ? null : decimalOf(input.target, 'target');
  if (target !== null && target.lte(0)) throw new RangeError('target must be positive');
  const targetDistance = target === null ? null : target.minus(entry).abs();
  const rewardRiskRatio = targetDistance === null ? null : targetDistance.dividedBy(riskPerUnit);

  return {
    direction,
    units: integerUnits,
    notional: round2(notional),
    riskAmount: round2(riskAmount),
    stopDistance: round4(riskPerUnit),
    targetDistance: targetDistance === null ? null : round4(targetDistance),
    rewardRiskRatio:
      rewardRiskRatio === null ? null : rewardRiskRatio.toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
  };
}
