import { describe, expect, it } from 'vitest';
import {
  computeDeflatedSharpe,
  evaluateGraduationGate,
  inverseNormalCdf,
  normalCdf,
  runWalkForward,
  type BacktestBar,
} from '../src/index.ts';

function syntheticWaveBars(count: number): BacktestBar[] {
  const bars: BacktestBar[] = [];
  for (let i = 0; i < count; i++) {
    // Mild upward drift with periodic swings so MA crossovers generate regular trades
    const drift = 100 + i * 0.25;
    const cycle = Math.sin(i / 6) * 8;
    const prevCycle = Math.sin((i - 1) / 6) * 8;
    const open = Math.max(20, drift + prevCycle);
    const close = Math.max(20, drift + cycle);
    const high = Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    bars.push({
      bucketStart: new Date(Date.UTC(2025, 0, 1 + i, 3, 45)),
      sessionDate: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      open: open.toFixed(2),
      high: high.toFixed(2),
      low: low.toFixed(2),
      close: close.toFixed(2),
      volume: 500_000,
    });
  }
  return bars;
}

describe('Walk-Forward & Deflated Sharpe Research Engine', () => {
  it('normalCdf and inverseNormalCdf round-trip accurately in decimal.js', () => {
    expect(normalCdf('0').toString()).toBe('0.5');
    expect(normalCdf('1.959964').toFixed(4)).toBe('0.9750');
    const z = inverseNormalCdf('0.975');
    expect(z.toFixed(4)).toBe('1.9600');
  });

  it('penalizes Deflated Sharpe Ratio as the number of tested parameter trials grows', () => {
    const returns = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? '-0.002' : '0.004'));
    const singleTrial = computeDeflatedSharpe({
      returns,
      trialsCount: 1,
      periodsPerYear: 252,
    });
    const manyTrials = computeDeflatedSharpe({
      returns,
      trialsCount: 200,
      fallbackTrialStdDev: '0.08',
      periodsPerYear: 252,
    });

    expect(singleTrial.observedAnnualizedSharpe.gt(0)).toBe(true);
    expect(manyTrials.expectedMaxPerPeriodSharpe.gt(singleTrial.expectedMaxPerPeriodSharpe)).toBe(true);
    expect(manyTrials.dsr.lt(singleTrial.dsr)).toBe(true);
    expect(manyTrials.pValue.gt(singleTrial.pValue)).toBe(true);
  });

  it('enforces purge gaps and separates IS/OOS in both ANCHORED and UNANCHORED WFO', () => {
    const bars = syntheticWaveBars(260);
    const common = {
      bars,
      inSampleBars: 100,
      outOfSampleBars: 40,
      stepBars: 40,
      purgeBars: 5,
      embargoBars: 2,
      strategyTemplate: {
        code: 'MA_WFO',
        entry: {
          type: 'MA_CROSSOVER' as const,
          maType: 'EMA' as const,
          fastPeriod: 5,
          slowPeriod: 15,
          direction: 'BULLISH' as const,
        },
        exit: {
          type: 'MA_CROSSOVER' as const,
          maType: 'EMA' as const,
          fastPeriod: 5,
          slowPeriod: 15,
          direction: 'BULLISH' as const,
        },
        stopLossPct: '4',
      },
      baseConfig: {
        initialCapital: '1000000',
        positionSizePct: '50',
        segment: 'NSE_EQUITY_INTRADAY' as const,
        executionDelayBars: 1,
      },
      dimensions: [
        { name: 'fastPeriod', path: '/entry/fastPeriod', start: '3', end: '7', step: '2' },
        { name: 'slowPeriod', path: '/entry/slowPeriod', start: '12', end: '18', step: '3' },
      ],
    };

    const unanchored = runWalkForward({ ...common, mode: 'UNANCHORED' });
    const anchored = runWalkForward({ ...common, mode: 'ANCHORED' });

    expect(unanchored.folds.length).toBeGreaterThanOrEqual(2);
    expect(anchored.folds.length).toBeGreaterThanOrEqual(2);
    expect(unanchored.totalCombinationsPerFold).toBe(9);

    // Purge gap strictly separates IS end from OOS start on every fold
    for (const fold of unanchored.folds) {
      expect(fold.purgeRange.bars).toBe(5);
      expect(fold.outOfSampleRange.startIdx - fold.inSampleRange.endIdx).toBe(5);
    }

    // Anchored mode keeps startIdx === 0 and expands IS length
    expect(anchored.folds[0]!.inSampleRange.startIdx).toBe(0);
    expect(anchored.folds[1]!.inSampleRange.startIdx).toBe(0);
    expect(anchored.folds[1]!.inSampleRange.bars).toBeGreaterThan(anchored.folds[0]!.inSampleRange.bars);
  });

  it('blocks strategies failing OOS Sharpe, Profit Factor, DSR p-value, or min 100 OOS trades', () => {
    const passing = evaluateGraduationGate({
      oosNetSharpe: '1.45',
      oosProfitFactor: '1.60',
      oosGrossProfit: '500000',
      dsrPValue: '0.02',
      oosTradeCount: 120,
    });
    expect(passing.passed).toBe(true);

    const lowTrades = evaluateGraduationGate({
      oosNetSharpe: '1.80',
      oosProfitFactor: '2.00',
      oosGrossProfit: '500000',
      dsrPValue: '0.01',
      oosTradeCount: 45,
    });
    expect(lowTrades.passed).toBe(false);
    expect(lowTrades.checks.find((c) => c.rule === 'MIN_OOS_TRADES')?.passed).toBe(false);

    const highP = evaluateGraduationGate({
      oosNetSharpe: '1.30',
      oosProfitFactor: '1.40',
      oosGrossProfit: '500000',
      dsrPValue: '0.12',
      oosTradeCount: 150,
    });
    expect(highP.passed).toBe(false);
    expect(highP.checks.find((c) => c.rule === 'DSR_P_VALUE')?.passed).toBe(false);
  });
});
