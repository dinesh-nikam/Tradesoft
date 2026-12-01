import { describe, expect, it } from 'vitest';
import { detectGap } from '../src/index.ts';

describe('detectGap (K-6)', () => {
  it('returns no gap for the first bar (previousTimestamp is null)', () => {
    const result = detectGap(null, '2026-01-01T00:00:00.000Z', '1D');
    expect(result.gap).toBe(false);
    expect(result.expectedAt).toBeNull();
  });

  it('returns no gap when the interval is exact', () => {
    const result = detectGap(
      '2026-01-01T00:00:00.000Z',
      '2026-01-02T00:00:00.000Z',
      '1D',
    );
    expect(result.gap).toBe(false);
  });

  it('detects a gap when the next bar is later than expected', () => {
    const result = detectGap(
      '2026-01-01T00:00:00.000Z',
      '2026-01-05T00:00:00.000Z',
      '1D',
    );
    expect(result.gap).toBe(true);
    expect(result.expectedAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('handles 15-minute timeframe', () => {
    const result = detectGap(
      '2026-01-01T09:15:00.000Z',
      '2026-01-01T09:45:00.000Z',
      '15m',
    );
    // 09:30 is expected; 09:45 is later -> gap
    expect(result.gap).toBe(true);
    expect(result.expectedAt).toBe('2026-01-01T09:30:00.000Z');
  });

  it('no gap when bar is exactly on timeframe boundary', () => {
    const result = detectGap(
      '2026-01-01T09:00:00.000Z',
      '2026-01-01T10:00:00.000Z',
      '1H',
    );
    expect(result.gap).toBe(false);
  });
});
