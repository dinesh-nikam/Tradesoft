import { describe, expect, it } from 'vitest';
import {
  computeIntradayBuckets,
  bucketForIntraday,
  higherTimeframeKey,
  type SessionWindow,
} from '../src/time-series/bucketing.ts';

describe('timeframe bucketing', () => {
  // NSE cash session: 09:15 - 15:30 IST = 03:45 - 10:00 UTC (375 minutes)
  const nseSession: SessionWindow = {
    sessionOpenAt: new Date('2026-03-12T03:45:00.000Z'),
    sessionCloseAt: new Date('2026-03-12T10:00:00.000Z'),
    sessionDate: '2026-03-12',
  };

  it('E6.1: matches the worked example of 04 §2.7 for NSE 240m', () => {
    const buckets240 = computeIntradayBuckets(nseSession, '240m');
    expect(buckets240).toHaveLength(2);

    // Bucket 1: 09:15–13:15 (03:45–07:45 UTC), width 240, is_partial = false
    expect(buckets240[0]!.bucketStart.toISOString()).toBe('2026-03-12T03:45:00.000Z');
    expect(buckets240[0]!.bucketEnd.toISOString()).toBe('2026-03-12T07:45:00.000Z');
    expect(buckets240[0]!.durationMinutes).toBe(240);
    expect(buckets240[0]!.isPartial).toBe(false);

    // Bucket 2: 13:15–15:30 (07:45–10:00 UTC), width 135, is_partial = true
    expect(buckets240[1]!.bucketStart.toISOString()).toBe('2026-03-12T07:45:00.000Z');
    expect(buckets240[1]!.bucketEnd.toISOString()).toBe('2026-03-12T10:00:00.000Z');
    expect(buckets240[1]!.durationMinutes).toBe(135);
    expect(buckets240[1]!.isPartial).toBe(true);
  });

  it('E6.1: matches the worked example of 04 §2.7 for NSE 60m', () => {
    const buckets60 = computeIntradayBuckets(nseSession, '60m');
    expect(buckets60).toHaveLength(7);

    const expected = [
      { start: '03:45', end: '04:45', dur: 60, partial: false },
      { start: '04:45', end: '05:45', dur: 60, partial: false },
      { start: '05:45', end: '06:45', dur: 60, partial: false },
      { start: '06:45', end: '07:45', dur: 60, partial: false },
      { start: '07:45', end: '08:45', dur: 60, partial: false },
      { start: '08:45', end: '09:45', dur: 60, partial: false },
      { start: '09:45', end: '10:00', dur: 15, partial: true },
    ];

    for (let i = 0; i < expected.length; i++) {
      const exp = expected[i]!;
      const b = buckets60[i]!;
      expect(b.bucketStart.toISOString()).toBe(`2026-03-12T${exp.start}:00.000Z`);
      expect(b.bucketEnd.toISOString()).toBe(`2026-03-12T${exp.end}:00.000Z`);
      expect(b.durationMinutes).toBe(exp.dur);
      expect(b.isPartial).toBe(exp.partial);
    }
  });

  it('correctly maps 15m bar start times into 60m and 240m buckets', () => {
    const bar0915 = new Date('2026-03-12T03:45:00.000Z');
    const b60_0 = bucketForIntraday(bar0915, nseSession, '60m');
    expect(b60_0?.index).toBe(0);
    expect(b60_0?.isPartial).toBe(false);

    const bar1315 = new Date('2026-03-12T07:45:00.000Z');
    const b240_1 = bucketForIntraday(bar1315, nseSession, '240m');
    expect(b240_1?.index).toBe(1);
    expect(b240_1?.isPartial).toBe(true);

    const barOutside = new Date('2026-03-12T10:15:00.000Z');
    expect(bucketForIntraday(barOutside, nseSession, '60m')).toBeNull();
  });

  it('computes 75m buckets cleanly dividing 375 minutes into 5 non-partial bars', () => {
    const buckets75 = computeIntradayBuckets(nseSession, '75m');
    expect(buckets75).toHaveLength(5);
    expect(buckets75.every((b) => !b.isPartial && b.durationMinutes === 75)).toBe(true);
  });

  it('computes calendar keys for higher timeframes', () => {
    expect(higherTimeframeKey('2026-03-12', '1W')).toBe('2026-W11');
    expect(higherTimeframeKey('2026-03-12', '1M')).toBe('2026-03');
    expect(higherTimeframeKey('2026-03-12', '3M')).toBe('2026-Q1');
    expect(higherTimeframeKey('2026-03-12', '1Y')).toBe('2026');
  });
});
