import { describe, it, expect } from 'vitest';
import { computeTradingProgress, assessDataQuality } from '../src/index.ts';

describe('assessDataQuality', () => {
  it('returns LOW for empty input', () => {
    const r = assessDataQuality([]);
    expect(r.totalTrades).toBe(0);
    expect(r.dataCompleteness).toBe('LOW');
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('returns HIGH for 100+ trades with good data', () => {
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
      rMultiple: '1.5',
      setupCode: 'BREAKOUT',
      mfe: '5',
      mae: '2',
    }));
    const r = assessDataQuality(trades);
    expect(r.dataCompleteness).toBe('HIGH');
    expect(r.totalTrades).toBe(100);
  });
});

describe('computeTradingProgress', () => {
  it('returns stable for insufficient data', () => {
    const trades = Array.from({ length: 10 }, (_, i) => ({
      side: 'LONG' as const,
      quantity: '1',
      entryPrice: '100',
      exitPrice: '110',
      entryTimestamp: `2026-01-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
      exitTimestamp: `2026-01-${String(i + 1).padStart(2, '0')}T10:30:00Z`,
      grossPnl: '10',
      charges: '0',
      netPnl: '10',
    }));
    const r = computeTradingProgress(trades);
    expect(r.trend).toBe('STABLE');
    expect(r.insights.length).toBeGreaterThan(0);
  });

  it('detects improving trend', () => {
    const trades = [
      ...Array.from({ length: 20 }, (_, i) => ({
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100',
        exitPrice: '95',
        entryTimestamp: `2026-01-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
        exitTimestamp: `2026-01-${String(i + 1).padStart(2, '0')}T10:30:00Z`,
        grossPnl: '-5',
        charges: '0',
        netPnl: '-5',
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        side: 'LONG' as const,
        quantity: '1',
        entryPrice: '100',
        exitPrice: '110',
        entryTimestamp: `2026-02-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
        exitTimestamp: `2026-02-${String(i + 1).padStart(2, '0')}T10:30:00Z`,
        grossPnl: '10',
        charges: '0',
        netPnl: '10',
      })),
    ];
    const r = computeTradingProgress(trades);
    expect(r.trend).toBe('IMPROVING');
    expect(r.riskManagementScore).toBeGreaterThanOrEqual(0);
    expect(r.riskManagementScore).toBeLessThanOrEqual(100);
  });
});
