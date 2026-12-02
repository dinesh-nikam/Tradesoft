import { describe, expect, it } from 'vitest';
import {
  classifyRegimes,
  isRegimeAllowed,
  runBacktest,
  type BacktestBar,
  type RegimeBarInput,
} from '../src/index.ts';

function makeTrendingUpBars(count: number): BacktestBar[] {
  const bars: BacktestBar[] = [];
  for (let i = 0; i < count; i++) {
    const base = 100 + i * 2;
    bars.push({
      bucketStart: new Date(Date.UTC(2026, 0, 1 + i, 3, 45)),
      sessionDate: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      open: base,
      high: base + 1.5,
      low: base - 0.5,
      close: base + 1.2,
      volume: 100_000,
    });
  }
  return bars;
}

function makeChoppyBars(count: number): BacktestBar[] {
  const bars: BacktestBar[] = [];
  for (let i = 0; i < count; i++) {
    const wave = i % 2 === 0 ? 1 : -1;
    const base = 100 + wave * 1.5;
    bars.push({
      bucketStart: new Date(Date.UTC(2026, 0, 1 + i, 3, 45)),
      sessionDate: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      open: base,
      high: base + 2,
      low: base - 2,
      close: 100 - wave * 1.2,
      volume: 100_000,
    });
  }
  return bars;
}

describe('Causal Market Regime Classifier', () => {
  it('tags steady directional advance as TRENDING_UP and choppy oscillation as MEAN_REVERTING', () => {
    const upTags = classifyRegimes(makeTrendingUpBars(60));
    const lastUp = upTags[upTags.length - 1]!;
    expect(lastUp.warmedUp).toBe(true);
    expect(lastUp.trendState).toBe('TRENDING_UP');

    const chopTags = classifyRegimes(makeChoppyBars(60));
    const lastChop = chopTags[chopTags.length - 1]!;
    expect(lastChop.warmedUp).toBe(true);
    expect(lastChop.trendState).toBe('MEAN_REVERTING');
  });

  it('is strictly causal: appending future volatile bars never mutates past bar regime tags', () => {
    const prefix: RegimeBarInput[] = makeTrendingUpBars(40);
    const prefixTags = classifyRegimes(prefix);

    const extended: RegimeBarInput[] = [
      ...prefix,
      { high: 500, low: 50, close: 400 },
      { high: 600, low: 20, close: 50 },
    ];
    const extendedTags = classifyRegimes(extended);

    for (let i = 0; i < prefix.length; i++) {
      expect(extendedTags[i]!.trendState).toBe(prefixTags[i]!.trendState);
      expect(extendedTags[i]!.volatilityState).toBe(prefixTags[i]!.volatilityState);
      expect(extendedTags[i]!.atrPercentile?.toString()).toBe(prefixTags[i]!.atrPercentile?.toString());
    }
  });

  it('flags VOLATILITY_EXPANSION when India VIX breaches threshold', () => {
    const bars = makeChoppyBars(35);
    const vix = bars.map((_, idx) => (idx >= 30 ? '26.5' : '12.0'));
    const tags = classifyRegimes(bars, { indiaVixSeries: vix });
    expect(tags[25]!.volatilityState).toBe('LOW_VOL');
    expect(tags[32]!.volatilityState).toBe('VOLATILITY_EXPANSION');
  });

  it('gates backtest entries when strategy.allowedRegimes excludes the current regime', () => {
    const bars = makeTrendingUpBars(50);
    const blocked = runBacktest(bars, {
      strategy: {
        code: 'MEAN_REV_ONLY',
        entry: { type: 'PRICE_BREAKOUT', lookback: 3, direction: 'HIGH' },
        exit: { type: 'NONE' },
        allowedRegimes: { trend: ['TRENDING_DOWN'] },
      },
      initialCapital: '100000',
    });
    expect(blocked.trades).toHaveLength(0);

    const tag = classifyRegimes(bars)[49]!;
    expect(isRegimeAllowed(tag, { trend: ['TRENDING_UP'] })).toBe(true);
    expect(isRegimeAllowed(tag, { trend: ['MEAN_REVERTING'] })).toBe(false);
  });
});
