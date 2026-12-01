import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import { aggregateBars, type SourceBar } from '../src/time-series/aggregate.ts';

describe('bar aggregation', () => {
  function makeBar(
    partial: Omit<Partial<SourceBar>, 'open' | 'high' | 'low' | 'close'> & {
      open: string;
      high: string;
      low: string;
      close: string;
      volume: bigint;
    },
  ): SourceBar {
    return {
      bucketStart: new Date('2026-03-12T03:45:00.000Z'),
      sessionDate: '2026-03-12',
      open: new Decimal(partial.open),
      high: new Decimal(partial.high),
      low: new Decimal(partial.low),
      close: new Decimal(partial.close),
      volume: partial.volume,
      turnover: partial.turnover !== undefined ? partial.turnover : new Decimal(1000),
      deliveryVolume: partial.deliveryVolume !== undefined ? partial.deliveryVolume : 50n,
      openInterest: partial.openInterest !== undefined ? partial.openInterest : 100n,
      isPartial: partial.isPartial ?? false,
      qualityStatus: partial.qualityStatus ?? 'VALIDATED',
    };
  }

  it('aggregates OHLCV, turnover, delivery, and open interest correctly', () => {
    const bars: SourceBar[] = [
      makeBar({
        open: '100',
        high: '105',
        low: '99',
        close: '102',
        volume: 100n,
        deliveryVolume: 60n,
        openInterest: 10n,
      }),
      makeBar({
        open: '102',
        high: '108',
        low: '101',
        close: '107',
        volume: 200n,
        deliveryVolume: 120n,
        openInterest: 15n,
      }),
      makeBar({
        open: '107',
        high: '110',
        low: '95',
        close: '98',
        volume: 150n,
        deliveryVolume: 90n,
        openInterest: 20n,
      }),
    ];

    const aggregated = aggregateBars(bars, new Date('2026-03-12T03:45:00.000Z'), '2026-03-12', false);

    expect(aggregated).not.toBeNull();
    expect(aggregated!.open.toString()).toBe('100');
    expect(aggregated!.high.toString()).toBe('110');
    expect(aggregated!.low.toString()).toBe('95');
    expect(aggregated!.close.toString()).toBe('98');
    expect(aggregated!.volume).toBe(450n);
    expect(aggregated!.deliveryVolume).toBe(270n);
    // deliveryPct = 270 / 450 * 100 = 60.0000%
    expect(aggregated!.deliveryPct?.toString()).toBe('60');
    // Open interest is the last element's open interest
    expect(aggregated!.openInterest).toBe(20n);
    expect(aggregated!.qualityStatus).toBe('VALIDATED');
    expect(aggregated!.isPartial).toBe(false);
  });

  it('propagates CORRECTED status if any source bar is CORRECTED', () => {
    const bars: SourceBar[] = [
      makeBar({ open: '100', high: '105', low: '99', close: '102', volume: 100n }),
      makeBar({
        open: '102',
        high: '108',
        low: '101',
        close: '107',
        volume: 200n,
        qualityStatus: 'CORRECTED',
      }),
    ];

    const aggregated = aggregateBars(bars, new Date('2026-03-12T03:45:00.000Z'), '2026-03-12', false);

    expect(aggregated!.qualityStatus).toBe('CORRECTED');
  });

  it('sets isPartial = true if any contributing bar is partial or bucket is scheduled partial', () => {
    const bars: SourceBar[] = [
      makeBar({ open: '100', high: '105', low: '99', close: '102', volume: 100n, isPartial: true }),
    ];

    const aggregated = aggregateBars(bars, new Date('2026-03-12T03:45:00.000Z'), '2026-03-12', false);

    expect(aggregated!.isPartial).toBe(true);
  });
});
