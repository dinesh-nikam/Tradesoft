import { Decimal, round4 } from '../decimal.ts';
import type { SourceBar } from './aggregate.ts';

export const COMPOSITE_VERSION = 'synthetic-composite/v1';

export interface MemberBarOnSession {
  instrumentId: string;
  bar: SourceBar;
}

export interface MemberBasePrice {
  instrumentId: string;
  baseClose: Decimal;
}

export interface SyntheticCompositeBar {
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
  qualityStatus: 'VALIDATED';
}

/**
 * Compute the equal-weighted synthetic bar for a session (04 §7.8, Assumption A11).
 * index_t = 1000 × (1/n) × Σ_i ( close_i,t / close_i,base )
 * Returns null if any member is missing a bar on this session (Q-05-01).
 */
export function computeSyntheticCompositeBar(
  sessionDate: string,
  bucketStart: Date,
  memberBars: readonly MemberBarOnSession[],
  basePrices: readonly MemberBasePrice[],
): SyntheticCompositeBar | null {
  const n = basePrices.length;
  if (n === 0 || memberBars.length < n) return null;

  const basePriceMap = new Map<string, Decimal>();
  for (const bp of basePrices) {
    if (bp.baseClose.lte(0)) return null;
    basePriceMap.set(bp.instrumentId, bp.baseClose);
  }

  // Ensure all members are present
  const memberBarMap = new Map<string, SourceBar>();
  for (const mb of memberBars) {
    memberBarMap.set(mb.instrumentId, mb.bar);
  }

  let openSum = new Decimal(0);
  let highSum = new Decimal(0);
  let lowSum = new Decimal(0);
  let closeSum = new Decimal(0);
  let volumeSum = 0n;
  let turnoverSum: Decimal | null = null;

  for (const [instrumentId, baseClose] of basePriceMap.entries()) {
    const bar = memberBarMap.get(instrumentId);
    if (!bar) return null; // Missing member bar -> Q-05-01: no bar written

    openSum = openSum.add(bar.open.div(baseClose));
    highSum = highSum.add(bar.high.div(baseClose));
    lowSum = lowSum.add(bar.low.div(baseClose));
    closeSum = closeSum.add(bar.close.div(baseClose));
    volumeSum += bar.volume;

    if (bar.turnover !== null) {
      turnoverSum = turnoverSum === null ? bar.turnover : turnoverSum.add(bar.turnover);
    }
  }

  const factor = new Decimal(1000).div(n);
  const open = round4(openSum.mul(factor));
  const close = round4(closeSum.mul(factor));
  let high = round4(highSum.mul(factor));
  let low = round4(lowSum.mul(factor));

  // Maintain valid OHLC relations (INV-01)
  if (high.lt(open)) high = open;
  if (high.lt(close)) high = close;
  if (low.gt(open)) low = open;
  if (low.gt(close)) low = close;

  return {
    bucketStart,
    sessionDate,
    open,
    high,
    low,
    close,
    volume: volumeSum,
    turnover: turnoverSum !== null ? round4(turnoverSum) : null,
    deliveryVolume: null,
    deliveryPct: null,
    openInterest: null,
    isPartial: false,
    qualityStatus: 'VALIDATED',
  };
}
