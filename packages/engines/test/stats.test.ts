import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import {
  computeSyntheticCompositeBar,
  type MemberBarOnSession,
  type MemberBasePrice,
} from '../src/time-series/composite.ts';
import {
  compute52wStats,
  calculateChangePct,
  computeVolumeAverage,
  type Stat52wInputBar,
} from '../src/time-series/stats.ts';

describe('synthetic composite engine (04 §7.8, A11)', () => {
  it('computes 1000-rebased equal-weighted composite bar', () => {
    const basePrices: MemberBasePrice[] = [
      { instrumentId: 'inst-1', baseClose: new Decimal('100') },
      { instrumentId: 'inst-2', baseClose: new Decimal('200') },
    ];

    const memberBars: MemberBarOnSession[] = [
      {
        instrumentId: 'inst-1',
        bar: {
          bucketStart: new Date('2026-03-12T03:45:00.000Z'),
          sessionDate: '2026-03-12',
          open: new Decimal('105'),
          high: new Decimal('110'),
          low: new Decimal('104'),
          close: new Decimal('108'),
          volume: 1000n,
          turnover: new Decimal('108000'),
          deliveryVolume: null,
          openInterest: null,
          isPartial: false,
          qualityStatus: 'VALIDATED',
        },
      },
      {
        instrumentId: 'inst-2',
        bar: {
          bucketStart: new Date('2026-03-12T03:45:00.000Z'),
          sessionDate: '2026-03-12',
          open: new Decimal('210'),
          high: new Decimal('220'),
          low: new Decimal('208'),
          close: new Decimal('216'),
          volume: 2000n,
          turnover: new Decimal('432000'),
          deliveryVolume: null,
          openInterest: null,
          isPartial: false,
          qualityStatus: 'VALIDATED',
        },
      },
    ];

    const composite = computeSyntheticCompositeBar(
      '2026-03-12',
      new Date('2026-03-12T03:45:00.000Z'),
      memberBars,
      basePrices,
    );

    expect(composite).not.toBeNull();
    // inst-1 normalized close: 108 / 100 = 1.08
    // inst-2 normalized close: 216 / 200 = 1.08
    // avg = (1.08 + 1.08) / 2 = 1.08
    // index_t = 1000 * 1.08 = 1080.0000
    expect(composite!.close.toString()).toBe('1080');
    expect(composite!.volume).toBe(3000n);
  });

  it('returns null if any constituent member has no bar on this session', () => {
    const basePrices: MemberBasePrice[] = [
      { instrumentId: 'inst-1', baseClose: new Decimal('100') },
      { instrumentId: 'inst-2', baseClose: new Decimal('200') },
    ];

    const memberBars: MemberBarOnSession[] = [
      {
        instrumentId: 'inst-1',
        bar: {
          bucketStart: new Date('2026-03-12T03:45:00.000Z'),
          sessionDate: '2026-03-12',
          open: new Decimal('105'),
          high: new Decimal('110'),
          low: new Decimal('104'),
          close: new Decimal('108'),
          volume: 1000n,
          turnover: null,
          deliveryVolume: null,
          openInterest: null,
          isPartial: false,
          qualityStatus: 'VALIDATED',
        },
      },
    ];

    const composite = computeSyntheticCompositeBar(
      '2026-03-12',
      new Date('2026-03-12T03:45:00.000Z'),
      memberBars,
      basePrices,
    );

    expect(composite).toBeNull();
  });
});

describe('52-week stats and daily snapshot engine (04 §3.10)', () => {
  it('computes 52w stats when sessionsUsed >= 60', () => {
    const bars: Stat52wInputBar[] = [];
    for (let i = 1; i <= 100; i++) {
      bars.push({
        sessionDate: `2026-01-${i < 10 ? '0' + i : i}`,
        high: new Decimal(100 + i),
        low: new Decimal(50 + i),
        close: new Decimal(75 + i),
        isPartial: false,
      });
    }

    const stats = compute52wStats('2026-01-100', bars);
    expect(stats).not.toBeNull();
    expect(stats!.sessionsUsed).toBe(100);
    // high of last bar: 100 + 100 = 200
    expect(stats!.high252.toString()).toBe('200');
    // low of first bar: 50 + 1 = 51
    expect(stats!.low252.toString()).toBe('51');
    // close of last bar: 75 + 100 = 175
    expect(stats!.close.toString()).toBe('175');
    // pct_from_high = (175 - 200) / 200 * 100 = -12.5000% <= 0
    expect(stats!.pctFromHigh.toString()).toBe('-12.5');
    // pct_from_low = (175 - 51) / 51 * 100 = 243.1373% >= 0
    expect(stats!.pctFromLow.gt(0)).toBe(true);
  });

  it('returns null when sessionsUsed < 60', () => {
    const bars: Stat52wInputBar[] = [];
    for (let i = 1; i <= 50; i++) {
      bars.push({
        sessionDate: `2026-01-${i < 10 ? '0' + i : i}`,
        high: new Decimal(100 + i),
        low: new Decimal(50 + i),
        close: new Decimal(75 + i),
        isPartial: false,
      });
    }

    const stats = compute52wStats('2026-01-50', bars);
    expect(stats).toBeNull();
  });

  it('calculates change_pct accurately', () => {
    const change = calculateChangePct(new Decimal('110'), new Decimal('100'));
    expect(change?.toString()).toBe('10');

    const drop = calculateChangePct(new Decimal('90'), new Decimal('100'));
    expect(drop?.toString()).toBe('-10');

    expect(calculateChangePct(new Decimal('100'), null)).toBeNull();
  });

  it('computes volume moving averages accurately for lookback periods (04 §3.9)', () => {
    const vols = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000];
    // 5-day volume average of last 5: (6000 + 7000 + 8000 + 9000 + 10000) / 5 = 8000.00
    const avg5 = computeVolumeAverage(vols, 5);
    expect(avg5?.toFixed(2)).toBe('8000.00');

    // 10-day volume average: sum(1..10)*1000 / 10 = 55000 / 10 = 5500.00
    const avg10 = computeVolumeAverage(vols, 10);
    expect(avg10?.toFixed(2)).toBe('5500.00');

    // Insufficient data returns null
    expect(computeVolumeAverage([1000, 2000], 5)).toBeNull();
  });
});
