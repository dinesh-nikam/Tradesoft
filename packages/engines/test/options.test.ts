import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import {
  buildOptionChainAnalytics,
  computeBlackScholesGreeks,
  solveImpliedVolatilityPct,
} from '../src/options/index.ts';

describe('Black-Scholes option pricing, IV solver & option-chain analytics', () => {
  it('satisfies put-call parity and Greek sign invariants', () => {
    const spot = '24000';
    const strike = '24000';
    const timeToExpiryYears = '0.08219178'; // ~30 calendar days
    const riskFreeRatePct = '6.50';
    const volatilityPct = '18.00';

    const call = computeBlackScholesGreeks({
      spot,
      strike,
      timeToExpiryYears,
      riskFreeRatePct,
      volatilityPct,
      optionType: 'C',
    });
    const put = computeBlackScholesGreeks({
      spot,
      strike,
      timeToExpiryYears,
      riskFreeRatePct,
      volatilityPct,
      optionType: 'P',
    });

    const discount = new Decimal('-0.065').mul(timeToExpiryYears).exp();
    const rhsParity = new Decimal(spot).minus(new Decimal(strike).mul(discount));
    const lhsParity = new Decimal(call.theoreticalPrice).minus(put.theoreticalPrice);
    expect(lhsParity.minus(rhsParity).abs().toNumber()).toBeLessThan(0.05);

    expect(new Decimal(call.delta).toNumber()).toBeGreaterThan(0.5);
    expect(new Decimal(call.delta).toNumber()).toBeLessThan(0.65);
    expect(new Decimal(put.delta).toNumber()).toBeLessThan(-0.35);
    expect(new Decimal(put.delta).minus(call.delta).plus(1).abs().toNumber()).toBeLessThan(0.002);
    expect(new Decimal(call.gamma).toNumber()).toBeGreaterThan(0);
    expect(new Decimal(call.vegaPerPct).toNumber()).toBeGreaterThan(0);
    expect(new Decimal(call.thetaPerDay).toNumber()).toBeLessThan(0);

    const expiredCall = computeBlackScholesGreeks({
      spot: '24250',
      strike: '24000',
      timeToExpiryYears: '0',
      riskFreeRatePct,
      volatilityPct,
      optionType: 'C',
    });
    expect(expiredCall.theoreticalPrice).toBe('250.00');
    expect(expiredCall.delta).toBe('1.0000');
    expect(expiredCall.gamma).toBe('0.000000');
  });

  it('recovers implied volatility via bracketed Newton-Raphson solver and rejects arbitrage violations', () => {
    const priced = computeBlackScholesGreeks({
      spot: '24150',
      strike: '24300',
      timeToExpiryYears: '0.05479452', // 20 days
      riskFreeRatePct: '6.50',
      volatilityPct: '21.40',
      optionType: 'C',
    });

    const solvedIv = solveImpliedVolatilityPct({
      marketPrice: priced.theoreticalPrice,
      spot: '24150',
      strike: '24300',
      timeToExpiryYears: '0.05479452',
      riskFreeRatePct: '6.50',
      optionType: 'C',
    });

    expect(solvedIv).not.toBeNull();
    expect(Math.abs(Number(solvedIv) - 21.4)).toBeLessThan(0.05);

    // Below intrinsic arbitrage lower bound returns null
    const invalidIv = solveImpliedVolatilityPct({
      marketPrice: '10.00',
      spot: '24500',
      strike: '24000',
      timeToExpiryYears: '0.05479452',
      riskFreeRatePct: '6.50',
      optionType: 'C',
    });
    expect(invalidIv).toBeNull();
  });

  it('computes live spreads, IV/Greeks, PCR(OI), and Max Pain strike for an option chain', () => {
    const call24000 = computeBlackScholesGreeks({
      spot: '24050',
      strike: '24000',
      timeToExpiryYears: '0.08219178',
      riskFreeRatePct: '6.50',
      volatilityPct: '16.00',
      optionType: 'C',
    });
    const put24000 = computeBlackScholesGreeks({
      spot: '24050',
      strike: '24000',
      timeToExpiryYears: '0.08219178',
      riskFreeRatePct: '6.50',
      volatilityPct: '17.00',
      optionType: 'P',
    });

    const chain = buildOptionChainAnalytics({
      spotPrice: '24050.00',
      riskFreeRatePct: '6.50',
      asOfIso: '2026-12-01T10:00:00.000Z',
      contracts: [
        {
          instrumentId: 'ce-23900',
          symbol: 'NIFTY26DEC23900CE',
          strikePrice: '23900',
          expiryDate: '2026-12-31',
          optionType: 'C',
          lotSize: 75,
          ltp: '360.00',
          bidPrice: '358.00',
          askPrice: '362.00',
          volume: '12000',
          openInterest: '100000',
        },
        {
          instrumentId: 'pe-23900',
          symbol: 'NIFTY26DEC23900PE',
          strikePrice: '23900',
          expiryDate: '2026-12-31',
          optionType: 'P',
          lotSize: 75,
          ltp: '140.00',
          bidPrice: '139.00',
          askPrice: '141.00',
          volume: '18000',
          openInterest: '300000',
        },
        {
          instrumentId: 'ce-24000',
          symbol: 'NIFTY26DEC24000CE',
          strikePrice: '24000',
          expiryDate: '2026-12-31',
          optionType: 'C',
          lotSize: 75,
          ltp: call24000.theoreticalPrice,
          bidPrice: new Decimal(call24000.theoreticalPrice).minus(1).toFixed(2),
          askPrice: new Decimal(call24000.theoreticalPrice).plus(1).toFixed(2),
          volume: '45000',
          openInterest: '500000',
        },
        {
          instrumentId: 'pe-24000',
          symbol: 'NIFTY26DEC24000PE',
          strikePrice: '24000',
          expiryDate: '2026-12-31',
          optionType: 'P',
          lotSize: 75,
          ltp: put24000.theoreticalPrice,
          bidPrice: new Decimal(put24000.theoreticalPrice).minus(1).toFixed(2),
          askPrice: new Decimal(put24000.theoreticalPrice).plus(1).toFixed(2),
          volume: '42000',
          openInterest: '600000',
        },
        {
          instrumentId: 'ce-24100',
          symbol: 'NIFTY26DEC24100CE',
          strikePrice: '24100',
          expiryDate: '2026-12-31',
          optionType: 'C',
          lotSize: 75,
          ltp: '210.00',
          bidPrice: '209.00',
          askPrice: '211.00',
          volume: '30000',
          openInterest: '200000',
        },
        {
          instrumentId: 'pe-24100',
          symbol: 'NIFTY26DEC24100PE',
          strikePrice: '24100',
          expiryDate: '2026-12-31',
          optionType: 'P',
          lotSize: 75,
          ltp: '250.00',
          bidPrice: '249.00',
          askPrice: '251.00',
          volume: '20000',
          openInterest: '100000',
        },
      ],
    });

    expect(chain.rows).toHaveLength(3);
    expect(chain.rows[0]?.strikePrice).toBe('23900.00');
    expect(chain.rows[1]?.call?.bidAskSpread).toBe('2.00');
    expect(chain.rows[1]?.call?.ivPct).not.toBeNull();
    expect(chain.rows[1]?.call?.delta).not.toBeNull();
    expect(chain.rows[1]?.put?.ivPct).not.toBeNull();
    // Put OI = 300k + 600k + 100k = 1000k; Call OI = 100k + 500k + 200k = 800k -> 1.2500
    expect(chain.pcrOi).toBe('1.2500');
    // At 24000: call payout = 100k*100 = 10M, put payout = 100k*100 = 10M (total 20M < 23900 or 24100)
    expect(chain.maxPainStrike).toBe('24000.00');
  });
});
