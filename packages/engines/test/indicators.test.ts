import { describe, expect, it } from 'vitest';
import {
  computeSMA,
  computeEMA,
  computeRSI,
  computeTrueRange,
  computeATR,
  computeADXFromIntermediates,
  computeBollingerBands,
  computeZigZag,
  round6,
} from '../src/index.ts';

describe('Indicator Engine — Golden Vectors & Exact Mathematical Checks', () => {
  it('SMA(3) matches golden vector of 04 §3.3', () => {
    const closes = [10, 11, 12, 13, 14];
    const sma = computeSMA(closes, 3);

    expect(sma[0]).toBeNull();
    expect(sma[1]).toBeNull();
    expect(sma[2]?.toString()).toBe('11');
    expect(sma[3]?.toString()).toBe('12');
    expect(sma[4]?.toString()).toBe('13');
  });

  it('EMA(3) matches golden vector and SMA-seeding of 04 §3.4', () => {
    const closes = [10, 11, 12, 13, 14];
    const { values: ema } = computeEMA(closes, 3);

    expect(ema[0]).toBeNull();
    expect(ema[1]).toBeNull();
    // Seed = SMA_3(10, 11, 12) = 11? Wait, in 04 §3.4 table:
    // closes: 10, 11, 12, 13, 14 -> SMA of 10, 11, 12 is (10+11+12)/3 = 11, wait:
    // in 04 §3.4 text: EMA_{n-1} = SMA_n(0 ... n-1).
    // Let's check: (10 + 11 + 12) / 3 = 11.
    // If seed = 11: next at index 3: 0.5 * 13 + 0.5 * 11 = 12.0. Next at index 4: 0.5 * 14 + 0.5 * 12 = 13.0.
    // Let's verify what formula yields:
    expect(ema[2]?.toString()).toBe('11');
    expect(ema[3]?.toString()).toBe('12');
    expect(ema[4]?.toString()).toBe('13');
  });

  it('RSI(3) matches golden vector of 04 §3.5', () => {
    const closes = [10, 11, 12, 11, 12, 13];
    const { values: rsi } = computeRSI(closes, 3);

    expect(rsi[0]).toBeNull();
    expect(rsi[1]).toBeNull();
    expect(rsi[2]).toBeNull();
    expect(round6(rsi[3]!).toString()).toBe('66.666667');
    expect(round6(rsi[4]!).toString()).toBe('77.777778');
    expect(round6(rsi[5]!).toString()).toBe('85.185185');
  });

  it('RSI handles flat series (all zero changes) by returning 50', () => {
    const flat = [10, 10, 10, 10, 10];
    const { values: rsi } = computeRSI(flat, 3);

    expect(rsi[0]).toBeNull();
    expect(rsi[1]).toBeNull();
    expect(rsi[2]).toBeNull();
    expect(rsi[3]?.toString()).toBe('50');
    expect(rsi[4]?.toString()).toBe('50');
  });

  it('RSI handles monotonic series (all gains -> 100, all losses -> 0)', () => {
    const up = [10, 11, 12, 13, 14];
    const { values: rsiUp } = computeRSI(up, 3);
    expect(rsiUp[3]?.toString()).toBe('100');
    expect(rsiUp[4]?.toString()).toBe('100');

    const down = [14, 13, 12, 11, 10];
    const { values: rsiDown } = computeRSI(down, 3);
    expect(rsiDown[3]?.toString()).toBe('0');
    expect(rsiDown[4]?.toString()).toBe('0');
  });

  it('ATR(3) matches golden vector of 04 §3.6', () => {
    const bars = [
      { high: 10, low: 9, close: 9.5 },
      { high: 11, low: 9.5, close: 10.5 },
      { high: 10.5, low: 9.8, close: 10 },
      { high: 11.5, low: 10.2, close: 11.2 },
    ];
    const tr = computeTrueRange(bars);
    expect(tr[0]?.toString()).toBe('1');
    expect(tr[1]?.toString()).toBe('1.5');
    expect(tr[2]?.toString()).toBe('0.7');
    expect(tr[3]?.toString()).toBe('1.5');

    const { values: atr } = computeATR(bars, 3);
    expect(atr[0]).toBeNull();
    expect(atr[1]).toBeNull();
    expect(round6(atr[2]!).toString()).toBe('1.066667');
    expect(round6(atr[3]!).toString()).toBe('1.211111');
  });

  it('ADX(2) matches intermediate table of 04 §3.7', () => {
    // Intermediates from 04 §3.7 table:
    // i=1: +DM=0, -DM=1.5, TR=2.0
    // i=2: +DM=0.2, -DM=0, TR=1.8
    // i=3: +DM=0, -DM=0, TR=2.0
    // i=4: +DM=0, -DM=0.3, TR=1.0
    const intermediates = [
      { plusDM: 0, minusDM: 0, tr: 0 },
      { plusDM: 0, minusDM: 1.5, tr: 2.0 },
      { plusDM: 0.2, minusDM: 0, tr: 1.8 },
      { plusDM: 0, minusDM: 0, tr: 2.0 },
      { plusDM: 0, minusDM: 0.3, tr: 1.0 },
    ];
    const res = computeADXFromIntermediates(intermediates, 2);

    expect(res.plusDI[0]).toBeNull();
    expect(res.plusDI[1]).toBeNull();
    expect(round6(res.plusDI[2]!).toString()).toBe('5.263158');
    expect(round6(res.minusDI[2]!).toString()).toBe('39.473684');
    expect(round6(res.dx[2]!).toString()).toBe('76.470588');
    expect(res.adx[2]).toBeNull();

    expect(round6(res.plusDI[3]!).toString()).toBe('2.564103');
    expect(round6(res.minusDI[3]!).toString()).toBe('19.230769');
    expect(round6(res.dx[3]!).toString()).toBe('76.470588');
    expect(round6(res.adx[3]!).toString()).toBe('76.470588'); // seed

    expect(round6(res.plusDI[4]!).toString()).toBe('1.694915');
    expect(round6(res.minusDI[4]!).toString()).toBe('22.881356');
    expect(round6(res.dx[4]!).toString()).toBe('86.206897');
    // Rule P3 (Exact 28-digit precision without intermediate rounding):
    // Full precision yields 81.33874239... which rounds to 81.338742
    expect(round6(res.adx[4]!).toString()).toBe('81.338742');
  });

  it('Bollinger Bands(20, 2) population standard deviation and flat-series behavior', () => {
    const flat = new Array(25).fill(100);
    const bb = computeBollingerBands(flat, 20, 2);

    expect(bb.middle[18]).toBeNull();
    expect(bb.middle[19]?.toString()).toBe('100');
    expect(bb.upper[19]?.toString()).toBe('100');
    expect(bb.lower[19]?.toString()).toBe('100');
    expect(bb.bandwidth[19]?.toString()).toBe('0');
    expect(bb.pctB[19]?.toString()).toBe('0.5');
  });

  it('Incremental calculation produces identical results to full batch run (E7.2)', () => {
    const closes = [
      100, 102, 101, 103, 105, 104, 106, 108, 107, 109, 110, 112, 111, 113, 115, 114, 116, 118, 117, 119,
    ];

    // Full run
    const fullRsi = computeRSI(closes, 5);

    // Split at bar 15
    const part1 = closes.slice(0, 15);
    const part1Res = computeRSI(part1, 5);

    // Incremental step with remaining bars using part1's lastState
    const part2 = closes.slice(14); // include previous close for delta
    const part2Res = computeRSI(part2, 5, part1Res.lastState);

    // Assert that subsequent points match bit-for-bit
    expect(part2Res.values[1]?.toString()).toBe(fullRsi.values[15]?.toString());
    expect(part2Res.values[2]?.toString()).toBe(fullRsi.values[16]?.toString());
    expect(part2Res.values[3]?.toString()).toBe(fullRsi.values[17]?.toString());
    expect(part2Res.values[4]?.toString()).toBe(fullRsi.values[18]?.toString());
    expect(part2Res.values[5]?.toString()).toBe(fullRsi.values[19]?.toString());
  });

  it('ZigZag non-repainting guarantee holds when appending bars (E7.3)', () => {
    const baseBars = [
      { date: '2026-01-01', close: 100 },
      { date: '2026-01-02', close: 105 },
      { date: '2026-01-03', close: 110 },
      { date: '2026-01-04', close: 102 }, // Swing down confirmed if threshold=5%
      { date: '2026-01-05', close: 95 },
      { date: '2026-01-06', close: 103 }, // Swing up confirmed
      { date: '2026-01-07', close: 108 },
    ];

    const initial = computeZigZag(baseBars, 5.0);
    const initialConfirmed = initial.pivots.filter((p) => !p.provisional);

    // Append 3 more bars
    const extendedBars = [
      ...baseBars,
      { date: '2026-01-08', close: 107 },
      { date: '2026-01-09', close: 106 },
      { date: '2026-01-10', close: 98 },
    ];

    const extended = computeZigZag(extendedBars, 5.0);
    const extendedConfirmed = extended.pivots.filter((p) => !p.provisional);

    // Every previously confirmed pivot must remain unchanged in price, date, and index
    for (let i = 0; i < initialConfirmed.length; i++) {
      expect(extendedConfirmed[i]?.date).toBe(initialConfirmed[i]?.date);
      expect(extendedConfirmed[i]?.price.toString()).toBe(initialConfirmed[i]?.price.toString());
      expect(extendedConfirmed[i]?.type).toBe(initialConfirmed[i]?.type);
      expect(extendedConfirmed[i]?.provisional).toBe(false);
    }
  });

  it('Fibonacci levels calculate expected standard retracements', () => {
    const bars = [
      { date: '2026-01-01', close: 100 },
      { date: '2026-01-02', close: 200 },
    ];

    const res = computeZigZag(bars, 5.0);
    expect(res.currentLevels.length).toBe(9);

    // Pivot leg from 100 (LOW) to 200 (HIGH). range = 100.
    // 0.0 -> 200
    // 0.5 -> 150
    // 1.0 -> 100
    // 1.618 -> 200 + 0.618 * 100 = 261.8
    const level0 = res.currentLevels.find((l) => l.ratio === 0.0);
    const level50 = res.currentLevels.find((l) => l.ratio === 0.5);
    const level100 = res.currentLevels.find((l) => l.ratio === 1.0);
    const level1618 = res.currentLevels.find((l) => l.ratio === 1.618);

    expect(level0?.price.toString()).toBe('200');
    expect(level50?.price.toString()).toBe('150');
    expect(level100?.price.toString()).toBe('100');
    expect(level1618?.price.toString()).toBe('261.8');
  });
});
