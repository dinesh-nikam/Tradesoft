import { describe, it, expect } from 'vitest';
import { computeEdgeAudit, detectBehavioralFlags, computeSetupAnalytics } from '../src/trade-audit.ts';

describe('computeEdgeAudit', () => {
  it('returns null metrics for empty input', () => {
    const r = computeEdgeAudit([]);
    expect(r.tradeCount).toBe(0);
    expect(r.expectancy).toBeNull();
    expect(r.confidenceLevel).toBe('LOW');
  });

  it('computes basic metrics', () => {
    const trades = [
      {
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100',
        exitPrice: '110',
        entryTimestamp: '2026-01-01T10:00:00Z',
        exitTimestamp: '2026-01-01T10:30:00Z',
        grossPnl: '10',
        charges: '1',
        netPnl: '9',
        rMultiple: '1.5',
        setupCode: 'BREAKOUT',
      },
      {
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100',
        exitPrice: '95',
        entryTimestamp: '2026-01-02T10:00:00Z',
        exitTimestamp: '2026-01-02T10:30:00Z',
        grossPnl: '-5',
        charges: '1',
        netPnl: '-6',
        rMultiple: '-1',
        setupCode: 'BREAKOUT',
      },
    ];
    const r = computeEdgeAudit(trades);
    expect(r.tradeCount).toBe(2);
    expect(r.winCount).toBe(1);
    expect(r.lossCount).toBe(1);
    expect(r.expectancy).toBe('1.5000');
    expect(r.confidenceLevel).toBe('LOW');
  });

  it('marks confidence HIGH for >=100 trades', () => {
    const trades = Array.from({ length: 100 }, (_, i) => ({
      side: 'LONG' as const,
      quantity: '1',
      entryPrice: '100',
      exitPrice: i % 2 === 0 ? '110' : '95',
      entryTimestamp: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
      exitTimestamp: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T10:30:00Z`,
      grossPnl: i % 2 === 0 ? '10' : '-5',
      charges: '0',
      netPnl: i % 2 === 0 ? '10' : '-5',
      rMultiple: null,
      setupCode: null,
    }));
    const r = computeEdgeAudit(trades);
    expect(r.confidenceLevel).toBe('HIGH');
  });
});

describe('decimal discipline', () => {
  it('keeps exact expectancy for fractional decimal P&L', () => {
    const trades = [
      {
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100.123456789',
        exitPrice: '100.223456789',
        entryTimestamp: '2026-01-01T10:00:00Z',
        exitTimestamp: '2026-01-01T10:30:00Z',
        grossPnl: '0.1',
        charges: '0',
        netPnl: '0.1',
        rMultiple: null,
        setupCode: null,
      },
      {
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100.123456789',
        exitPrice: '100.323456789',
        entryTimestamp: '2026-01-02T10:00:00Z',
        exitTimestamp: '2026-01-02T10:30:00Z',
        grossPnl: '0.2',
        charges: '0',
        netPnl: '0.2',
        rMultiple: null,
        setupCode: null,
      },
    ];
    expect(computeEdgeAudit(trades).expectancy).toBe('0.1500');
    expect(computeSetupAnalytics(trades)[0]!.expectancy).toBe('0.1500');
  });
});

describe('detectBehavioralFlags', () => {
  it('returns empty for fewer than 5 trades', () => {
    expect(detectBehavioralFlags([])).toEqual([]);
  });

  it('detects rapid re-entry after losses', () => {
    const trades = Array.from({ length: 6 }, (_, i) => ({
      side: 'LONG' as const,
      quantity: '1',
      entryPrice: '100',
      exitPrice: '99',
      entryTimestamp: `2026-01-01T10:${String(i * 5).padStart(2, '0')}:00Z`,
      exitTimestamp: `2026-01-01T10:${String(i * 5 + 1).padStart(2, '0')}:00Z`,
      grossPnl: '-1',
      charges: '0',
      netPnl: '-1',
      rMultiple: null,
      setupCode: null,
    }));
    const flags = detectBehavioralFlags(trades);
    expect(flags.some((f) => f.code === 'REVENGE_TRADING')).toBe(true);
  });
});

describe('computeSetupAnalytics', () => {
  it('groups by setup and marks unclassified', () => {
    const trades = [
      {
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100',
        exitPrice: '110',
        entryTimestamp: '2026-01-01T10:00:00Z',
        exitTimestamp: '2026-01-01T10:30:00Z',
        grossPnl: '10',
        charges: '0',
        netPnl: '10',
        rMultiple: null,
        setupCode: null,
      },
    ];
    const r = computeSetupAnalytics(trades);
    expect(r[0]!.setupCode).toBe('UNCLASSIFIED');
  });
});
