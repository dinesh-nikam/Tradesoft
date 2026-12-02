import { describe, expect, it } from 'vitest';
import {
  applyDynamicSlippagePrice,
  computeDynamicSlippageBps,
  computeIndiaStatutoryCosts,
  Decimal,
  INDIA_STATUTORY_COST_VERSION,
} from '../src/index.ts';

describe('2026 Indian Statutory Cost Engine (K-8)', () => {
  it('computes exact NFO Futures charges (0.05% STT on sell, 0.00173% NSE txn, 0.002% stamp on buy, 18% GST)', () => {
    const notional = new Decimal('1000000'); // ₹10,00,000

    const buy = computeIndiaStatutoryCosts({
      segment: 'NFO_FUTURES',
      side: 'BUY',
      notional,
    });
    expect(buy.version).toBe(INDIA_STATUTORY_COST_VERSION);
    expect(buy.brokerage.toString()).toBe('20');
    expect(buy.stt.toString()).toBe('0');
    expect(buy.stampDuty.toString()).toBe('20'); // 0.002% of 10L
    expect(buy.exchangeTxn.toString()).toBe('17.3'); // 0.00173% of 10L
    expect(buy.sebi.toString()).toBe('1'); // 0.0001% of 10L
    // GST = 18% of (20 + 17.3 + 1) = 18% of 38.3 = 6.894
    expect(buy.gst.toString()).toBe('6.894');
    expect(buy.total.toString()).toBe('65.194');

    const sell = computeIndiaStatutoryCosts({
      segment: 'NFO_FUTURES',
      side: 'SELL',
      notional,
    });
    expect(sell.stt.toString()).toBe('500'); // 0.05% (5 bps) on sell
    expect(sell.stampDuty.toString()).toBe('0');
    expect(sell.total.toString()).toBe('545.194');
  });

  it('computes exact NFO Options charges (0.15% STT on sell & exercised intrinsic, 0.03503% NSE txn, 0.003% stamp)', () => {
    const premiumNotional = new Decimal('100000');

    const buy = computeIndiaStatutoryCosts({
      segment: 'NFO_OPTIONS',
      side: 'BUY',
      notional: premiumNotional,
    });
    expect(buy.stt.toString()).toBe('0');
    expect(buy.stampDuty.toString()).toBe('3'); // 0.003% of 1L
    expect(buy.exchangeTxn.toString()).toBe('35.03'); // 0.03503% of 1L
    expect(buy.sebi.toString()).toBe('0.1');
    // GST = 18% of (20 + 35.03 + 0.1) = 9.9234
    expect(buy.gst.toString()).toBe('9.9234');

    const sell = computeIndiaStatutoryCosts({
      segment: 'NFO_OPTIONS',
      side: 'SELL',
      notional: premiumNotional,
    });
    expect(sell.stt.toString()).toBe('150'); // 0.15% on sell premium

    const exercised = computeIndiaStatutoryCosts({
      segment: 'NFO_OPTIONS',
      side: 'BUY',
      notional: premiumNotional,
      isExercised: true,
      intrinsicNotional: '500000',
    });
    expect(exercised.stt.toString()).toBe('750'); // 0.15% on intrinsic value 5L
  });

  it('distinguishes NSE Equity Delivery vs Intraday STT and stamp duty', () => {
    const notional = new Decimal('100000');

    const delBuy = computeIndiaStatutoryCosts({
      segment: 'NSE_EQUITY_DELIVERY',
      side: 'BUY',
      notional,
    });
    expect(delBuy.stt.toString()).toBe('100'); // 0.10% on delivery buy
    expect(delBuy.stampDuty.toString()).toBe('15'); // 0.015%

    const intraBuy = computeIndiaStatutoryCosts({
      segment: 'NSE_EQUITY_INTRADAY',
      side: 'BUY',
      notional,
    });
    expect(intraBuy.stt.toString()).toBe('0');
    expect(intraBuy.stampDuty.toString()).toBe('3'); // 0.003%

    const intraSell = computeIndiaStatutoryCosts({
      segment: 'NSE_EQUITY_INTRADAY',
      side: 'SELL',
      notional,
    });
    expect(intraSell.stt.toString()).toBe('25'); // 0.025% on intraday sell
  });

  it('models dynamic spread and square-root volume participation slippage', () => {
    // Wide bid/ask (100 to 101 => mid 100.5, half-spread = 0.5 / 100.5 * 10000 = 49.7512 bps)
    // Order qty 100 on bar volume 10000 => sqrt(0.01) * 100 = 10 bps
    const wide = computeDynamicSlippageBps({
      baseSlippageBps: '5',
      orderQty: '100',
      barVolume: '10000',
      bidPrice: '100',
      askPrice: '101',
      impactCoefficientBps: '100',
    });
    expect(wide.halfSpreadBps.toString()).toBe('49.7512');
    expect(wide.volumeImpactBps.toString()).toBe('10');
    expect(wide.slippageBps.toString()).toBe('59.7512');

    // Illiquid zero-volume bar applies penalty floor
    const illiquid = computeDynamicSlippageBps({
      baseSlippageBps: '5',
      orderQty: '100',
      barVolume: '0',
      illiquidFallbackBps: '75',
    });
    expect(illiquid.slippageBps.toString()).toBe('75');

    // Slippage always moves adversely
    expect(applyDynamicSlippagePrice('100', 'BUY', '10').toString()).toBe('100.1');
    expect(applyDynamicSlippagePrice('100', 'SELL', '10').toString()).toBe('99.9');
  });
});
