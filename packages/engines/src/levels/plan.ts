import { Decimal, round4 } from '../decimal.ts';
import { computeATR } from '../indicators/atr.ts';
import { computePivots } from './pivots.ts';
import { computePositionSize } from './sizing.ts';
import { clusterSwingPivots, detectSwingPivots, nearestZones } from './swings.ts';
import type { LevelsPlan, LevelsPlanInput, PivotMethod, PivotSet, TradeBias } from './types.ts';

const decimalOf = (value: Decimal | number | string, name: string): Decimal => {
  const d = new Decimal(value);
  if (!d.isFinite()) throw new RangeError(`${name} must be finite`);
  return d;
};

const ATR_PERIOD = 14;
/** The shortest bar history a plan can be built from: ATR needs a full warm-up plus one bar. */
export const LEVELS_MIN_BARS = ATR_PERIOD + 1;

/**
 * Deterministic trade plan from stored bars: classic/Fibonacci/Camarilla pivots off the last
 * completed bar, fractal support and resistance zones, an ATR-derived stop and a risk-based
 * position size. It never reads a clock and never writes anything.
 */
export function buildLevelsPlan(input: LevelsPlanInput): LevelsPlan {
  const bars = input.bars;
  if (bars.length < LEVELS_MIN_BARS) {
    throw new RangeError(`At least ${LEVELS_MIN_BARS} bars are required for an ATR-based plan`);
  }

  const methods: readonly PivotMethod[] = input.methods ?? ['CLASSIC', 'FIBONACCI', 'CAMARILLA'];
  const swingLookback = input.swingLookback ?? 2;
  const maxZones = input.maxZones ?? 3;
  const atrMultiple = decimalOf(input.atrMultiple ?? '1.5', 'atrMultiple');
  const targetMultiple = decimalOf(input.targetMultiple ?? 2, 'targetMultiple');
  if (atrMultiple.lte(0) || atrMultiple.gt(10)) throw new RangeError('atrMultiple must be in (0, 10]');
  if (targetMultiple.lte(0) || targetMultiple.gt(10))
    throw new RangeError('targetMultiple must be in (0, 10]');

  const last = bars[bars.length - 1]!;
  const previous = bars[bars.length - 2]!;
  const close = decimalOf(last.close, 'close');

  const pivots: PivotSet[] = computePivots(previous, methods);
  const atr = computeATR(bars, ATR_PERIOD).lastAtr;
  const zones = clusterSwingPivots(detectSwingPivots(bars, swingLookback), input.zoneTolerancePct ?? '0.5');
  const { support, resistance } = nearestZones(zones, close, maxZones);

  const classic = pivots.find((set) => set.method === 'CLASSIC') ?? pivots[0]!;
  const bias: TradeBias = close.gt(classic.pivot) ? 'LONG' : close.lt(classic.pivot) ? 'SHORT' : 'NEUTRAL';

  const notes: string[] = [];
  if (bias === 'NEUTRAL') notes.push('Close equals the classic pivot; no directional plan is offered.');

  let sizePlan = null as LevelsPlan['sizePlan'];
  const wantsSizing = input.capital !== undefined || input.riskPct !== undefined;
  if (wantsSizing) {
    if (input.capital === undefined || input.riskPct === undefined) {
      throw new RangeError('capital and riskPct are both required to size a position');
    }
    if (bias === 'NEUTRAL' || atr === null) {
      if (atr === null) notes.push('ATR is unavailable, so no stop distance can be derived.');
    } else {
      const distance = atr.times(atrMultiple);
      const entry = close;
      const stop = bias === 'LONG' ? entry.minus(distance) : entry.plus(distance);
      const target =
        bias === 'LONG'
          ? entry.plus(distance.times(targetMultiple))
          : entry.minus(distance.times(targetMultiple));
      sizePlan = computePositionSize({
        capital: input.capital,
        riskPct: input.riskPct,
        entry,
        stop,
        target,
        ...(input.lotSize === undefined ? {} : { lotSize: input.lotSize }),
      });
      if (sizePlan.units === 0) {
        notes.push('Risk budget and notional cap allow no whole lot at this entry price.');
      }
    }
  }

  return {
    sessionDate: last.sessionDate,
    close,
    atr: atr === null ? null : round4(atr),
    atrMultiple,
    pivots,
    support,
    resistance,
    bias,
    sizePlan,
    notes,
  };
}
