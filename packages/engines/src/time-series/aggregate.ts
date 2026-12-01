import { Decimal, round4 } from '../decimal.ts';

export const AGGREGATE_VERSION = 'time-series-aggregate/v1';

export interface SourceBar {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: bigint;
  turnover: Decimal | null;
  deliveryVolume: bigint | null;
  openInterest: bigint | null;
  isPartial: boolean;
  qualityStatus: 'VALIDATED' | 'CORRECTED' | 'SUSPECT' | 'QUARANTINED';
}

export interface AggregatedBar {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: bigint;
  turnover: Decimal | null;
  deliveryVolume: bigint | null;
  deliveryPct: Decimal | null;
  openInterest: bigint | null;
  isPartial: boolean;
  qualityStatus: 'VALIDATED' | 'CORRECTED';
}

/**
 * Pure aggregation of an ordered array of source bars into a single target bar (04 §2.4).
 * Returns null if source bars array is empty (sparse series, 04 §2.5).
 */
export function aggregateBars(
  bars: readonly SourceBar[],
  bucketStart: Date,
  sessionDate: string,
  isPartial: boolean,
): AggregatedBar | null {
  if (bars.length === 0) return null;

  const first = bars[0]!;
  const last = bars[bars.length - 1]!;

  let high = first.high;
  let low = first.low;
  let volumeSum = 0n;
  let turnoverSum: Decimal | null = null;
  let deliveryVolumeSum: bigint | null = null;
  let hasDeliveryVolume = false;
  let lastOpenInterest: bigint | null = null;
  let anyCorrected = false;
  let anyChildPartial = false;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (b.high.gt(high)) high = b.high;
    if (b.low.lt(low)) low = b.low;
    volumeSum += b.volume;

    if (b.turnover !== null) {
      turnoverSum = turnoverSum === null ? b.turnover : turnoverSum.add(b.turnover);
    }

    if (b.deliveryVolume !== null) {
      hasDeliveryVolume = true;
      deliveryVolumeSum =
        deliveryVolumeSum === null ? b.deliveryVolume : deliveryVolumeSum + b.deliveryVolume;
    }

    if (b.openInterest !== null) {
      lastOpenInterest = b.openInterest;
    }

    if (b.qualityStatus === 'CORRECTED') {
      anyCorrected = true;
    }

    if (b.isPartial) {
      anyChildPartial = true;
    }
  }

  // Delivery pct is recomputed from summed numerator and denominator, never averaged (04 §2.4)
  let deliveryPct: Decimal | null = null;
  if (hasDeliveryVolume && deliveryVolumeSum !== null && volumeSum > 0n) {
    const num = new Decimal(deliveryVolumeSum.toString());
    const den = new Decimal(volumeSum.toString());
    deliveryPct = round4(num.div(den).mul(100));
  }

  const finalIsPartial = isPartial || anyChildPartial;
  const finalQualityStatus = anyCorrected ? 'CORRECTED' : 'VALIDATED';

  return {
    bucketStart,
    sessionDate,
    open: round4(first.open),
    high: round4(high),
    low: round4(low),
    close: round4(last.close),
    volume: volumeSum,
    turnover: turnoverSum !== null ? round4(turnoverSum) : null,
    deliveryVolume: hasDeliveryVolume ? deliveryVolumeSum : null,
    deliveryPct,
    openInterest: lastOpenInterest,
    isPartial: finalIsPartial,
    qualityStatus: finalQualityStatus,
  };
}
