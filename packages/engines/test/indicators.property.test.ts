import { describe, expect, it } from 'vitest';
import {
  Decimal,
  computeSMA,
  computeEMA,
  computeRSI,
  computeATR,
  computeADX,
  computeBollingerBands,
  computeZigZag,
  computeStandardIndicators,
  type StandardBarInput,
} from '../src/index.ts';

describe('Indicator Engine — Property Tests & Invariants (04 §11.2, 08 §4 E7.1-E7.4)', () => {
  it('Property: SMA of a constant series equals the constant (random c, random n)', () => {
    const constants = [1, 42.5, 100, 2500.75, 99999];
    const periods = [3, 5, 10, 20, 50];

    for (const c of constants) {
      for (const p of periods) {
        const series = new Array(p + 15).fill(c);
        const smaValues = computeSMA(series, p);

        // Leading p-1 values are null
        for (let i = 0; i < p - 1; i++) {
          expect(smaValues[i]).toBeNull();
        }

        // All subsequent values must equal constant c
        const expected = new Decimal(c).toString();
        for (let i = p - 1; i < series.length; i++) {
          expect(smaValues[i]?.toString()).toBe(expected);
        }
      }
    }
  });

  it('Property: EMA of a constant series equals the constant after seed (random c, random n)', () => {
    const constants = [5, 50, 123.45, 1000];
    const periods = [3, 10, 20];

    for (const c of constants) {
      for (const p of periods) {
        const series = new Array(p + 15).fill(c);
        const { values: emaValues } = computeEMA(series, p);

        for (let i = 0; i < p - 1; i++) {
          expect(emaValues[i]).toBeNull();
        }

        const expected = new Decimal(c).toString();
        for (let i = p - 1; i < series.length; i++) {
          expect(emaValues[i]?.toString()).toBe(expected);
        }
      }
    }
  });

  it('Property: RSI is strictly bounded in [0, 100] across pseudo-random walks', () => {
    for (let run = 0; run < 20; run++) {
      let price = 100;
      const series: number[] = [price];
      for (let s = 0; s < 100; s++) {
        const delta = ((s * 17 + run * 31) % 21) - 10;
        price = Math.max(1, price + delta);
        series.push(price);
      }

      const { values: rsiValues } = computeRSI(series, 14);
      for (let i = 14; i < rsiValues.length; i++) {
        const val = rsiValues[i];
        expect(val).not.toBeNull();
        expect(val!.gte(0)).toBe(true);
        expect(val!.lte(100)).toBe(true);
      }
    }
  });

  it('Property: Bollinger Bands lower <= middle <= upper across random walks', () => {
    for (let run = 0; run < 20; run++) {
      let price = 500;
      const series: number[] = [price];
      for (let s = 0; s < 100; s++) {
        const delta = ((s * 23 + run * 47) % 31) - 15;
        price = Math.max(10, price + delta);
        series.push(price);
      }

      const bb = computeBollingerBands(series, 20, 2);
      for (let i = 19; i < series.length; i++) {
        const mid = bb.middle[i]!;
        const up = bb.upper[i]!;
        const low = bb.lower[i]!;

        expect(low.lte(mid)).toBe(true);
        expect(mid.lte(up)).toBe(true);
      }
    }
  });

  it('Property: ATR >= 0, ADX in [0, 100], DI in [0, 100]', () => {
    for (let run = 0; run < 20; run++) {
      let price = 200;
      const bars = [];
      for (let s = 0; s < 80; s++) {
        const step = ((s * 13 + run * 19) % 15) - 7;
        price = Math.max(20, price + step);
        const high = price + 2 + (s % 3);
        const low = price - 2 - (s % 2);
        bars.push({ high, low, close: price });
      }

      const { values: atr } = computeATR(bars, 14);
      for (let i = 13; i < bars.length; i++) {
        expect(atr[i]!.gte(0)).toBe(true);
      }

      const adxRes = computeADX(bars, 14);
      for (let i = 14; i < bars.length; i++) {
        expect(adxRes.plusDI[i]!.gte(0)).toBe(true);
        expect(adxRes.plusDI[i]!.lte(100)).toBe(true);
        expect(adxRes.minusDI[i]!.gte(0)).toBe(true);
        expect(adxRes.minusDI[i]!.lte(100)).toBe(true);
      }

      for (let i = 27; i < bars.length; i++) {
        expect(adxRes.adx[i]!.gte(0)).toBe(true);
        expect(adxRes.adx[i]!.lte(100)).toBe(true);
      }
    }
  });

  it('Snapshot derivation produces valid indicator snapshot row', () => {
    const bars: StandardBarInput[] = [];
    const baseDate = new Date('2026-01-01T09:15:00.000Z');

    for (let i = 0; i < 70; i++) {
      const d = new Date(baseDate.getTime() + i * 24 * 3600 * 1000);
      const sessionDate = d.toISOString().slice(0, 10);
      const p = 100 + i * 2;
      bars.push({
        bucketStart: d,
        sessionDate,
        open: new Decimal(p - 1),
        high: new Decimal(p + 3),
        low: new Decimal(p - 2),
        close: new Decimal(p),
        volume: BigInt(10_000 + i * 100),
        deliveryPct: new Decimal('45.5'),
        isPartial: false,
      });
    }

    const { snapshot } = computeStandardIndicators(bars);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.close.toString()).toBe('238');
    expect(snapshot!.prevClose?.toString()).toBe('236');
    expect(snapshot!.sma20).not.toBeNull();
    expect(snapshot!.sma50).not.toBeNull();
    expect(snapshot!.ema20).not.toBeNull();
    expect(snapshot!.rsi14).not.toBeNull();
    expect(snapshot!.adx14).not.toBeNull();
    expect(snapshot!.bbUpper20_2).not.toBeNull();
    expect(snapshot!.avgVolume20).not.toBeNull();
    expect(snapshot!.avgVolume50).not.toBeNull();
    expect(snapshot!.high252).not.toBeNull();
    expect(snapshot!.extra.zigzag?.currentLevels.length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // E7.2: Incremental computation from watermark produces identical results
  // -------------------------------------------------------------------------
  it('E7.2 Property: Incremental computation from state produces identical results to full recomputation', () => {
    // Generate a realistic 120-bar series
    const bars: StandardBarInput[] = [];
    const closes: number[] = [];
    const hlcBars: Array<{ high: number; low: number; close: number }> = [];
    let price = 1000;

    for (let i = 0; i < 120; i++) {
      const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000);
      const delta = ((i * 37) % 23) - 11;
      price = Math.max(100, price + delta);
      const high = price + 5 + (i % 4);
      const low = price - 5 - (i % 3);
      closes.push(price);
      hlcBars.push({ high, low, close: price });
      bars.push({
        bucketStart: d,
        sessionDate: d.toISOString().slice(0, 10),
        open: price - 1,
        high,
        low,
        close: price,
        volume: 50_000 + i * 500,
        deliveryPct: 50.0,
      });
    }

    const splitIndex = 60;

    // 1. EMA incremental property
    const fullEma20 = computeEMA(closes, 20);
    const part1Ema20 = computeEMA(closes.slice(0, splitIndex), 20);
    const stateEma20 = part1Ema20.lastEma;
    const part2Ema20 = computeEMA(closes.slice(splitIndex), 20, stateEma20);

    for (let i = 0; i < closes.length - splitIndex; i++) {
      const fullVal = fullEma20.values[splitIndex + i]!.toFixed(10);
      const incVal = part2Ema20.values[i]!.toFixed(10);
      expect(incVal).toBe(fullVal);
    }

    // 2. Wilder RSI incremental property
    const fullRsi = computeRSI(closes, 14);
    const part1Rsi = computeRSI(closes.slice(0, splitIndex + 1), 14);
    const stateRsi = part1Rsi.lastState;
    // Batch 2 includes the boundary anchor bar so that price delta for index splitIndex+1 is preserved
    const part2Rsi = computeRSI(closes.slice(splitIndex), 14, stateRsi);

    for (let i = 1; i < closes.length - splitIndex; i++) {
      const fullVal = fullRsi.values[splitIndex + i]!.toFixed(8);
      const incVal = part2Rsi.values[i]!.toFixed(8);
      expect(incVal).toBe(fullVal);
    }

    // 3. Wilder ATR incremental property
    const fullAtr = computeATR(hlcBars, 14);
    const part1Atr = computeATR(hlcBars.slice(0, splitIndex + 1), 14);
    const stateAtr = part1Atr.lastAtr;
    const part2Atr = computeATR(hlcBars.slice(splitIndex), 14, stateAtr);

    for (let i = 1; i < hlcBars.length - splitIndex; i++) {
      const fullVal = fullAtr.values[splitIndex + i]!.toFixed(8);
      const incVal = part2Atr.values[i]!.toFixed(8);
      expect(incVal).toBe(fullVal);
    }

    // 4. ADX incremental property
    const fullAdx = computeADX(hlcBars, 14);
    const part1Adx = computeADX(hlcBars.slice(0, splitIndex + 1), 14);
    const stateAdx = part1Adx.lastState;
    const part2Adx = computeADX(hlcBars.slice(splitIndex), 14, stateAdx);

    for (let i = 1; i < hlcBars.length - splitIndex; i++) {
      if (fullAdx.adx[splitIndex + i] !== null && part2Adx.adx[i] !== null) {
        const fullVal = fullAdx.adx[splitIndex + i]!.toFixed(6);
        const incVal = part2Adx.adx[i]!.toFixed(6);
        expect(incVal).toBe(fullVal);
      }
    }
  });

  // -------------------------------------------------------------------------
  // E7.3: ZigZag non-repainting guarantee (04 §4.3)
  // -------------------------------------------------------------------------
  it('E7.3 Property: ZigZag non-repainting guarantee holds under bar-by-bar appending', () => {
    // Generate a price series with deliberate swings > 3% to form multiple confirmed pivots
    const bars: Array<{ date: string; close: number }> = [];
    let p = 100;
    // Generate 120 bars with alternating swings: +10%, -10%, +15%, etc.
    for (let i = 0; i < 120; i++) {
      const cycle = Math.floor(i / 15);
      const phase = i % 15;
      const isUpCycle = cycle % 2 === 0;
      const step = isUpCycle ? 1.0 : -1.0;
      p = p + step * (1 + (phase % 3) * 0.5);
      bars.push({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        close: p,
      });
    }

    // Confirmed pivots ledger: map from pivot index -> { date, price, type }
    const confirmedPivotsLedger = new Map<number, { date: string; price: string; type: string }>();

    // Step through bar-by-bar from bar 10 to 120
    for (let len = 10; len <= bars.length; len++) {
      const slice = bars.slice(0, len);
      const res = computeZigZag(slice, 3.0);

      // Rule 1: All pivots except possibly the last must have provisional === false
      for (let j = 0; j < res.pivots.length - 1; j++) {
        expect(res.pivots[j]!.provisional).toBe(false);
      }

      // Rule 2: Any previously confirmed pivot must remain permanently immutable
      for (const pivot of res.pivots) {
        if (!pivot.provisional) {
          const existing = confirmedPivotsLedger.get(pivot.index);
          if (existing) {
            expect(pivot.date).toBe(existing.date);
            expect(pivot.price.toString()).toBe(existing.price);
            expect(pivot.type).toBe(existing.type);
          } else {
            // Register new confirmed pivot
            confirmedPivotsLedger.set(pivot.index, {
              date: pivot.date,
              price: pivot.price.toString(),
              type: pivot.type,
            });
          }
        }
      }
    }

    // Verify that multiple confirmed pivots were actually formed and tested
    expect(confirmedPivotsLedger.size).toBeGreaterThanOrEqual(4);
  });

  // -------------------------------------------------------------------------
  // E7.4: Indicator stage benchmark duration recorded and extrapolated
  // -------------------------------------------------------------------------
  it('E7.4 Benchmark: Indicator stage duration on 1,000 bars extrapolated against 60-min budget', () => {
    const bars: StandardBarInput[] = [];
    const baseDate = new Date('2022-01-01T09:15:00.000Z');
    let p = 500;

    for (let i = 0; i < 1000; i++) {
      const d = new Date(baseDate.getTime() + i * 86400000);
      p = Math.max(50, p + ((i * 13) % 11) - 5);
      bars.push({
        bucketStart: d,
        sessionDate: d.toISOString().slice(0, 10),
        open: p - 1,
        high: p + 3,
        low: p - 3,
        close: p,
        volume: BigInt(100_000 + (i % 1000) * 100),
        deliveryPct: new Decimal('40.5'),
        isPartial: false,
      });
    }

    // Measure execution of full standard indicator set over 1,000 bars
    const t0 = performance.now();
    const result = computeStandardIndicators(bars);
    const durationMs = performance.now() - t0;

    expect(result.snapshot).not.toBeNull();
    expect(result.series.sma20.length).toBe(1000);
    expect(result.series.sma200.length).toBe(1000);

    // Extrapolation for covered universe (2,000 instruments x 252 sessions = 504,000 bars per year)
    // 504,000 bars / 1,000 bars = 504 multiplier
    const extrapolatedTotalSeconds = (durationMs * 504) / 1000;
    const nightlyBudgetSeconds = 3600; // 60 minutes budget per R-01 and 04 §10.1

    // Assert that indicator pure computation takes well under 60-minute nightly budget
    expect(extrapolatedTotalSeconds).toBeLessThan(nightlyBudgetSeconds);

    // Log the benchmark numbers for release report documentation (E7.4)
    console.log(
      `[E7.4 BENCHMARK] 1,000 bars compute time: ${durationMs.toFixed(2)} ms. ` +
        `Extrapolated 2,000 instruments × 252 bars (504,000 bars): ${extrapolatedTotalSeconds.toFixed(2)} s ` +
        `(nightly budget: ${nightlyBudgetSeconds} s, margin: ${((nightlyBudgetSeconds / extrapolatedTotalSeconds) * 100).toFixed(0)}%).`,
    );
  });
});
