import { describe, it, expect } from 'vitest';
import { computeCohortReport, type MemberPerformance } from '../src/cohort.ts';

function member(displayName: string, expectancy: string, tradeCount: number): MemberPerformance {
  return {
    userId: displayName,
    displayName,
    tradeCount,
    winRate: '0.5',
    expectancy,
    avgR: null,
    maxDrawdown: '10',
    profitFactor: null,
  };
}

describe('computeCohortReport', () => {
  it('returns empty report for no members', () => {
    const r = computeCohortReport('empty', []);
    expect(r.memberCount).toBe(0);
    expect(r.aggregateExpectancy).toBe('0');
    expect(r.topPerformer).toBeNull();
  });

  it('weights aggregates by trade count and ranks performers with decimal math', () => {
    const r = computeCohortReport('batch', [member('A', '0.1', 1), member('B', '0.2', 3)]);
    expect(r.aggregateTradeCount).toBe(4);
    expect(r.aggregateExpectancy).toBe('0.175000');
    expect(r.spreadExpectancy).toBe('0.100000');
    expect(r.topPerformer).toBe('B');
    expect(r.bottomPerformer).toBe('A');
  });
});
