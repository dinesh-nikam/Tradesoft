import { describe, expect, it } from 'vitest';
import { createBacktestSweepSchema, sweepDimensionSchema } from '../src/backtest.ts';

describe('backtest sweep contracts (K-3)', () => {
  describe('sweepDimensionSchema', () => {
    it('validates a dimension with valid string params', () => {
      const result = sweepDimensionSchema.safeParse({
        name: 'fastPeriod',
        path: '/strategy/entry/fastPeriod',
        start: '5',
        end: '15',
        step: '5',
      });
      expect(result.success).toBe(true);
    });

    it('rejects missing name', () => {
      const result = sweepDimensionSchema.safeParse({
        path: '/strategy/entry/fastPeriod',
        start: '5',
        end: '15',
        step: '5',
      });
      expect(result.success).toBe(false);
    });

    it('rejects missing start', () => {
      const result = sweepDimensionSchema.safeParse({
        name: 'fastPeriod',
        path: '/strategy/entry/fastPeriod',
        end: '15',
        step: '5',
      });
      expect(result.success).toBe(false);
    });

    it('rejects missing end', () => {
      const result = sweepDimensionSchema.safeParse({
        name: 'fastPeriod',
        path: '/strategy/entry/fastPeriod',
        start: '5',
        step: '5',
      });
      expect(result.success).toBe(false);
    });

    it('rejects missing step', () => {
      const result = sweepDimensionSchema.safeParse({
        name: 'fastPeriod',
        path: '/strategy/entry/fastPeriod',
        start: '5',
        end: '15',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('createBacktestSweepSchema', () => {
    it('validates a complete sweep request', () => {
      const result = createBacktestSweepSchema.safeParse({
        strategyId: '2c9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4e',
        instrumentId: '1b9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4d',

        from: '2024-01-01',
        to: '2024-12-31',
        initialCapital: '100000',

        allowShort: false,
        executionDelayBars: 1,
        dimensions: [
          { name: 'fastPeriod', path: '/strategy/entry/fastPeriod', start: '5', end: '15', step: '5' },
        ],
        maxCombinations: 100,
      });
      expect(result.success).toBe(true);
    });

    it('rejects missing instrumentId', () => {
      const result = createBacktestSweepSchema.safeParse({
        strategyId: 'strat-1',

        from: '2024-01-01',
        to: '2024-12-31',
        initialCapital: '100000',
        dimensions: [
          { name: 'fastPeriod', path: '/strategy/entry/fastPeriod', start: '5', end: '15', step: '5' },
        ],
        maxCombinations: 100,
      });
      expect(result.success).toBe(false);
    });

    it('rejects negative maxCombinations', () => {
      const result = createBacktestSweepSchema.safeParse({
        strategyId: '2c9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4e',
        instrumentId: '1b9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4d',

        from: '2024-01-01',
        to: '2024-12-31',
        initialCapital: '100000',
        dimensions: [
          { name: 'fastPeriod', path: '/strategy/entry/fastPeriod', start: '5', end: '15', step: '5' },
        ],
        maxCombinations: -1,
      });
      expect(result.success).toBe(false);
    });

    it('rejects maxCombinations exceeding sensible ceiling', () => {
      const result = createBacktestSweepSchema.safeParse({
        strategyId: '2c9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4e',
        instrumentId: '1b9d6bcd-b2f3-4c9a-9d8b-7f0e1d2a3c4d',

        from: '2024-01-01',
        to: '2024-12-31',
        initialCapital: '100000',
        dimensions: [{ name: 'x', path: '/strategy/x', start: '1', end: '1000', step: '1' }],
        maxCombinations: 10_000_000,
      });
      expect(result.success).toBe(false);
    });
  });
});
