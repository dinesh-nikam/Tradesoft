import { describe, it, expect } from 'vitest';
import { computePortfolioRisk, computeDrawdownSeries } from '../src/portfolio-risk.ts';

describe('computePortfolioRisk', () => {
  it('returns zeroed report for no positions', () => {
    const r = computePortfolioRisk([]);
    expect(r.totalExposure).toBe('0');
    expect(r.sectorExposure).toEqual([]);
    expect(r.positionSizeBuckets).toEqual([]);
  });

  it('computes exposure and concentration with exact decimal strings', () => {
    const r = computePortfolioRisk([
      {
        instrumentSymbol: 'INFY',
        sectorCode: 'IT',
        quantity: '10.5',
        entryPrice: '100.123456789',
        currentPrice: '100.123456789',
        side: 'LONG',
        strategyCode: 'BREAKOUT',
      },
      {
        instrumentSymbol: 'TCS',
        sectorCode: 'IT',
        quantity: '2',
        entryPrice: '50',
        currentPrice: '50',
        side: 'SHORT',
        strategyCode: 'BREAKOUT',
      },
    ]);
    expect(r.totalExposure).toBe('1151.2963');
    expect(r.maxSinglePositionPct).toBe('91.3141');
    expect(r.sectorExposure[0]!.sector).toBe('IT');
    expect(r.sectorExposure[0]!.pct).toBe('100.0000');
    expect(r.strategyExposure[0]!.strategy).toBe('BREAKOUT');
    expect(r.positionSizeBuckets.find((b) => b.bucket === '>15%')!.count).toBe(1);
    expect(r.positionSizeBuckets.find((b) => b.bucket === '5-15%')!.count).toBe(1);
  });
});

describe('computeDrawdownSeries', () => {
  it('returns zero for empty equity', () => {
    expect(computeDrawdownSeries([])).toEqual({ maxDrawdown: '0', maxDrawdownPct: '0' });
  });

  it('computes max drawdown from decimal-string equity', () => {
    const r = computeDrawdownSeries(['100', '120', '90', '110']);
    expect(r.maxDrawdown).toBe('30.0000');
    expect(r.maxDrawdownPct).toBe('25.0000');
  });
});
