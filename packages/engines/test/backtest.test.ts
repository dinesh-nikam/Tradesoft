import { describe, expect, it } from 'vitest';
import {
  applySlippage,
  computeTradeCosts,
  Decimal,
  DEFAULT_COST_CONFIG,
  runBacktest,
  type BacktestBar,
  type BacktestConfig,
} from '../src/index.ts';

const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i, 3, 45));

function bar(
  i: number,
  o: number,
  h: number,
  l: number,
  c: number,
  extra: Partial<BacktestBar> = {},
): BacktestBar {
  return {
    bucketStart: day(i),
    sessionDate: new Date(day(i)).toISOString().slice(0, 10),
    open: o,
    high: h,
    low: l,
    close: c,
    ...extra,
  };
}

const ZERO_COSTS = {
  brokerageBps: '0',
  slippageBps: '0',
  sttSellBps: '0',
  exchangeTxnBps: '0',
  gstPct: '0',
  stampDutyBuyBps: '0',
  sebiBps: '0',
};

function breakoutBars(): BacktestBar[] {
  return [
    bar(0, 10, 10, 10, 10),
    bar(1, 10, 11, 10, 10.5),
    bar(2, 10.5, 11, 10, 10.8),
    bar(3, 10.8, 12, 10.8, 12), // close breaks the prior 3-bar high of 11 => signal on this close
    bar(4, 12.5, 13, 11.8, 11.9), // execution happens at this open, not at 12
    bar(5, 12.8, 12.9, 11.8, 12), // low pierces the 5 % stop at 11.875
  ];
}

const breakoutConfig: BacktestConfig = {
  strategy: {
    code: 'BREAKOUT_LONG',
    entry: { type: 'PRICE_BREAKOUT', lookback: 3, direction: 'HIGH' },
    exit: { type: 'NONE' },
    stopLossPct: '5',
  },
  initialCapital: 100000,
  positionSizePct: 100,
  costs: ZERO_COSTS,
  executionDelayBars: 1,
};

describe('Backtest engine (04 §8.6)', () => {
  it('executes a signal on the next open, never on the signal bar (BT-2 no look-ahead)', () => {
    const res = runBacktest(breakoutBars(), breakoutConfig);
    const trade = res.trades[0]!;

    expect(res.trades).toHaveLength(1);
    expect(trade.entryIndex).toBe(4);
    expect(trade.entryBucketStart.toISOString()).toBe(day(4).toISOString());
    expect(trade.entryPrice.toString()).toBe('12.5');
    expect(trade.entrySessionDate).not.toBe('2026-01-04');
    // A look-ahead implementation would have filled at the signal bar close (12).
    expect(trade.entryPrice.equals(12)).toBe(false);
  });

  it('applies a percentage stop loss at the exact stop price and records the reason', () => {
    const res = runBacktest(breakoutBars(), breakoutConfig);
    const trade = res.trades[0]!;

    expect(trade.exitReason).toBe('STOP_LOSS');
    expect(trade.exitPrice.toString()).toBe('11.875');
    expect(trade.quantity.toString()).toBe('8000');
    expect(trade.grossPnl.toString()).toBe('-5000');
    expect(trade.netPnl.toString()).toBe('-5000');
    expect(res.finalEquity.toString()).toBe('95000');
    expect(res.metrics.totalReturnPct.toString()).toBe('-5');
    expect(res.metrics.maxDrawdownPct.toString()).toBe('5');
    expect(res.metrics.winRatePct.toString()).toBe('0');
    // Exposure is measured on bar closes: the position exists at the close of the entry bar only.
    expect(res.metrics.exposurePct.toString()).toBe('16.6667');
  });

  it('charges brokerage, taxes and slippage on both legs and reconciles net P&L', () => {
    const bars = [
      bar(0, 100, 100, 100, 100),
      bar(1, 100, 101, 99, 100),
      bar(2, 100, 151, 99, 150), // breakout close
      bar(3, 100, 101, 99, 100), // entry at 100
      bar(4, 100, 101, 99, 100),
      bar(5, 100, 111, 99, 110), // maxBars time stop at close 110
    ];
    const res = runBacktest(bars, {
      strategy: {
        code: 'COSTED',
        entry: { type: 'PRICE_BREAKOUT', lookback: 2, direction: 'HIGH' },
        exit: { type: 'NONE' },
        maxBarsInTrade: 2,
      },
      initialCapital: 100000,
      positionSizePct: 100,
      costs: { ...DEFAULT_COST_CONFIG, slippageBps: '5' },
      executionDelayBars: 1,
    });

    const trade = res.trades[0]!;
    expect(trade.entryPrice.toString()).toBe('100.05');
    expect(trade.exitPrice.toString()).toBe('109.945');
    expect(trade.exitReason).toBe('MAX_BARS');
    expect(trade.costs.isPositive()).toBe(true);
    expect(trade.grossPnl.minus(trade.costs).toString()).toBe(trade.netPnl.toString());
    expect(res.metrics.totalCosts.toString()).toBe(trade.costs.toDecimalPlaces(2, 4).toString());

    const buy = computeTradeCosts('BUY', 100_000, DEFAULT_COST_CONFIG);
    const sell = computeTradeCosts('SELL', 100_000, DEFAULT_COST_CONFIG);
    expect(buy.stt.isZero()).toBe(true);
    expect(sell.stt.toString()).toBe('100');
    expect(buy.stampDuty.toString()).toBe('15');
    expect(buy.gst.greaterThan(0)).toBe(true);
  });

  it('fills a gap through the stop at the open, not at the stop price (no favourable fiction)', () => {
    const bars = [
      bar(0, 10, 10, 10, 10),
      bar(1, 10, 11, 10, 10.5),
      bar(2, 10.5, 11, 10, 10.8),
      bar(3, 10.8, 12, 10.8, 12),
      bar(4, 12.5, 13, 12, 12.8),
      bar(5, 9, 9.2, 8.5, 9), // opens far below the 11.875 stop
    ];
    const res = runBacktest(bars, breakoutConfig);
    const trade = res.trades[0]!;
    expect(trade.exitReason).toBe('STOP_LOSS');
    expect(trade.exitPrice.toString()).toBe('9');
    expect(trade.grossPnl.toString()).toBe('-28000');
  });

  it('takes a target exit and reports the risk/reward of the realised trades', () => {
    const bars = [
      bar(0, 10, 10, 10, 10),
      bar(1, 10, 11, 10, 10.5),
      bar(2, 10.5, 11, 10, 10.8),
      bar(3, 10.8, 12, 10.8, 12),
      bar(4, 10, 10.5, 10, 10), // entry 10, stop 9, target 12
      bar(5, 10.5, 13, 10.4, 12.5),
    ];
    const res = runBacktest(bars, {
      ...breakoutConfig,
      strategy: { ...breakoutConfig.strategy, stopLossPct: '10', targetPct: '20' },
    });
    const trade = res.trades[0]!;
    expect(trade.entryPrice.toString()).toBe('10');
    expect(trade.exitReason).toBe('TARGET');
    expect(trade.exitPrice.toString()).toBe('12');
    expect(trade.netPnl.toString()).toBe('20000');
    // No losing trade exists, so risk/reward is undefined rather than infinite.
    expect(res.metrics.riskRewardRatio).toBeNull();
    expect(res.metrics.profitFactor).toBeNull();
    expect(res.metrics.winRatePct.toString()).toBe('100');
  });

  it('runs a moving-average golden cross and a time stop', () => {
    const closes = [10, 10, 10, 11, 12, 13, 12];
    const bars = closes.map((c, i) => {
      const o = i === 0 ? c : closes[i - 1]!;
      return bar(i, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c);
    });
    const res = runBacktest(bars, {
      strategy: {
        code: 'MA_CROSS',
        entry: { type: 'MA_CROSSOVER', maType: 'SMA', fastPeriod: 2, slowPeriod: 3, direction: 'BULLISH' },
        exit: { type: 'NONE' },
        maxBarsInTrade: 2,
      },
      initialCapital: 100000,
      positionSizePct: 100,
      costs: ZERO_COSTS,
    });
    expect(res.trades).toHaveLength(1);
    const trade = res.trades[0]!;
    expect(trade.side).toBe('LONG');
    expect(trade.entryIndex).toBe(4);
    expect(trade.exitIndex).toBe(6);
    expect(trade.exitReason).toBe('MAX_BARS');
    expect(trade.exitPrice.toString()).toBe('12');
  });

  it('does not open forbidden shorts and can short when explicitly enabled', () => {
    const bars = [
      bar(0, 20, 20, 20, 20),
      bar(1, 20, 20, 18, 18.5),
      bar(2, 18.5, 18.6, 17.5, 17.6),
      bar(3, 17.6, 17.7, 16, 16.1), // close below the prior 3-bar low
      bar(4, 16.5, 16.6, 15.5, 15.6),
      bar(5, 15.6, 15.7, 14.5, 14.6),
    ];
    const base: BacktestConfig = {
      strategy: {
        code: 'BREAKDOWN',
        entry: { type: 'PRICE_BREAKOUT', lookback: 3, direction: 'LOW' },
        exit: { type: 'NONE' },
        maxBarsInTrade: 1,
      },
      initialCapital: 50000,
      positionSizePct: 50,
      costs: ZERO_COSTS,
    };

    expect(runBacktest(bars, base).trades).toHaveLength(0);

    const shortRes = runBacktest(bars, { ...base, allowShort: true });
    expect(shortRes.trades).toHaveLength(1);
    const trade = shortRes.trades[0]!;
    expect(trade.side).toBe('SHORT');
    expect(trade.entryPrice.toString()).toBe('16.5');
    expect(trade.exitPrice.toString()).toBe('14.6');
    expect(trade.netPnl.isPositive()).toBe(true);
  });

  it('is deterministic and reconciles final equity with realised P&L', () => {
    const closes = [100, 101, 99, 103, 102, 106, 104, 108, 105, 110];
    const bars = closes.map((c, i) => {
      const o = i === 0 ? c : closes[i - 1]!;
      return bar(i, o, Math.max(o, c) + 1, Math.min(o, c) - 1, c);
    });
    const config: BacktestConfig = {
      strategy: {
        code: 'DET',
        entry: { type: 'MA_CROSSOVER', maType: 'EMA', fastPeriod: 2, slowPeriod: 4, direction: 'BULLISH' },
        exit: { type: 'MA_CROSSOVER', maType: 'EMA', fastPeriod: 2, slowPeriod: 4, direction: 'BULLISH' },
      },
      initialCapital: 250000,
      positionSizePct: 80,
      costs: ZERO_COSTS,
    };
    const a = runBacktest(bars, config);
    const b = runBacktest(bars, config);

    expect(JSON.stringify(a.trades)).toBe(JSON.stringify(b.trades));
    expect(a.finalEquity.toString()).toBe(b.finalEquity.toString());

    const realised = a.trades.reduce((acc, t) => acc.plus(t.netPnl), new Decimal(0));
    expect(a.finalEquity.minus(250000).toString()).toBe(realised.toString());
    expect(a.equityCurve).toHaveLength(bars.length);
    for (const t of a.trades) expect(t.exitIndex).toBeGreaterThanOrEqual(t.entryIndex);
  });

  it('rejects configurations that would permit look-ahead or silent data corruption', () => {
    expect(() => runBacktest(breakoutBars(), { ...breakoutConfig, executionDelayBars: 0 })).toThrow(
      /look-ahead/,
    );
    expect(() => runBacktest([], breakoutConfig)).toThrow(/No eligible bars/);
    expect(() => runBacktest(breakoutBars(), { ...breakoutConfig, initialCapital: 0 })).toThrow(
      /initialCapital/,
    );
    expect(() => runBacktest(breakoutBars(), { ...breakoutConfig, positionSizePct: 150 })).toThrow(
      /positionSizePct/,
    );
    expect(() => runBacktest([bar(0, 10, 9, 11, 10)], breakoutConfig)).toThrow(/high < low/);
  });

  it('ignores partial bars and stops at a quarantined bar', () => {
    const withPartial = [...breakoutBars()];
    withPartial.splice(2, 0, bar(21, 10.6, 10.7, 10.5, 10.6, { isPartial: true }));
    const res = runBacktest(withPartial, breakoutConfig);
    expect(res.trades[0]!.entryPrice.toString()).toBe('12.5');
    expect(res.provenance.barsEligible).toBe(withPartial.length);

    const quarantined = [
      bar(0, 10, 10, 10, 10),
      bar(1, 10, 10, 10, 10),
      bar(2, 10, 10, 10, 10, { qualityStatus: 'QUARANTINED' }),
      bar(3, 10, 10, 10, 10),
    ];
    const blocked = runBacktest(quarantined, breakoutConfig);
    expect(blocked.provenance.barsEvaluated).toBe(2);
    expect(blocked.trades).toHaveLength(0);
  });

  it('applies slippage against the aggressor on each leg', () => {
    const price = new Decimal('100');
    // A long enters with a buy (higher) and exits with a sell (lower).
    expect(applySlippage(price, 'LONG', true, '10').toString()).toBe('100.1');
    expect(applySlippage(price, 'LONG', false, '10').toString()).toBe('99.9');
    // A short enters with a sell and covers with a buy.
    expect(applySlippage(price, 'SHORT', true, '10').toString()).toBe('99.9');
    expect(applySlippage(price, 'SHORT', false, '10').toString()).toBe('100.1');
  });
});
