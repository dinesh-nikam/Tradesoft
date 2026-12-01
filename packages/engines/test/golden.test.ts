import { describe, expect, it } from 'vitest';
import {
  computeSMA,
  computeEMA,
  computeRSI,
  computeTrueRange,
  computeATR,
  computeADXFromIntermediates,
  round6,
} from '../src/index.ts';
import smaGolden from './golden/sma.json';
import emaGolden from './golden/ema.json';
import rsiGolden from './golden/rsi.json';
import atrGolden from './golden/atr.json';
import adxGolden from './golden/adx.json';

describe('Golden Vectors (04 §11.1, E7.1)', () => {
  it('SMA matches golden vectors (warm-up, flat, monotonic, gap)', () => {
    // 1. Standard worked example
    const stdRes = computeSMA(smaGolden.standard.closes, smaGolden.period);
    for (let i = 0; i < stdRes.length; i++) {
      const exp = smaGolden.standard.expected[i];
      if (exp === null) {
        expect(stdRes[i]).toBeNull();
      } else {
        expect(round6(stdRes[i]!).toFixed(6)).toBe(exp);
      }
    }

    // 2. Flat series
    const flatRes = computeSMA(smaGolden.flat.closes, smaGolden.period);
    for (let i = 0; i < flatRes.length; i++) {
      const exp = smaGolden.flat.expected[i];
      if (exp === null) {
        expect(flatRes[i]).toBeNull();
      } else {
        expect(round6(flatRes[i]!).toFixed(6)).toBe(exp);
      }
    }

    // 3. Monotonic series
    const monoRes = computeSMA(smaGolden.monotonic.closes, smaGolden.period);
    for (let i = 0; i < monoRes.length; i++) {
      const exp = smaGolden.monotonic.expected[i];
      if (exp === null) {
        expect(monoRes[i]).toBeNull();
      } else {
        expect(round6(monoRes[i]!).toFixed(6)).toBe(exp);
      }
    }

    // 4. Gap series
    const gapRes = computeSMA(smaGolden.gap.closes, smaGolden.period);
    for (let i = 0; i < gapRes.length; i++) {
      const exp = smaGolden.gap.expected[i];
      if (exp === null) {
        expect(gapRes[i]).toBeNull();
      } else {
        expect(round6(gapRes[i]!).toFixed(6)).toBe(exp);
      }
    }
  });

  it('EMA matches golden vectors with SMA seed (04 §3.4)', () => {
    const stdRes = computeEMA(emaGolden.standard.closes, emaGolden.period);
    for (let i = 0; i < stdRes.values.length; i++) {
      const exp = emaGolden.standard.expected[i];
      if (exp === null) {
        expect(stdRes.values[i]).toBeNull();
      } else {
        expect(round6(stdRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }

    const flatRes = computeEMA(emaGolden.flat.closes, emaGolden.period);
    for (let i = 0; i < flatRes.values.length; i++) {
      const exp = emaGolden.flat.expected[i];
      if (exp === null) {
        expect(flatRes.values[i]).toBeNull();
      } else {
        expect(round6(flatRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }
  });

  it('RSI matches golden vectors including flat 50-convention and monotonic extremes (04 §3.5)', () => {
    const stdRes = computeRSI(rsiGolden.standard.closes, rsiGolden.period);
    for (let i = 0; i < stdRes.values.length; i++) {
      const exp = rsiGolden.standard.expected[i];
      if (exp === null) {
        expect(stdRes.values[i]).toBeNull();
      } else {
        expect(round6(stdRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }

    const flatRes = computeRSI(rsiGolden.flat.closes, rsiGolden.period);
    for (let i = 0; i < flatRes.values.length; i++) {
      const exp = rsiGolden.flat.expected[i];
      if (exp === null) {
        expect(flatRes.values[i]).toBeNull();
      } else {
        expect(round6(flatRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }

    const upRes = computeRSI(rsiGolden.monotonicUp.closes, rsiGolden.period);
    for (let i = 0; i < upRes.values.length; i++) {
      const exp = rsiGolden.monotonicUp.expected[i];
      if (exp === null) {
        expect(upRes.values[i]).toBeNull();
      } else {
        expect(round6(upRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }

    const downRes = computeRSI(rsiGolden.monotonicDown.closes, rsiGolden.period);
    for (let i = 0; i < downRes.values.length; i++) {
      const exp = rsiGolden.monotonicDown.expected[i];
      if (exp === null) {
        expect(downRes.values[i]).toBeNull();
      } else {
        expect(round6(downRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }
  });

  it('TR and ATR match golden vectors (04 §3.6)', () => {
    const trRes = computeTrueRange(atrGolden.bars);
    for (let i = 0; i < trRes.length; i++) {
      expect(round6(trRes[i]!).toFixed(6)).toBe(atrGolden.expectedTR[i]);
    }

    const atrRes = computeATR(atrGolden.bars, atrGolden.period);
    for (let i = 0; i < atrRes.values.length; i++) {
      const exp = atrGolden.expectedATR[i];
      if (exp === null) {
        expect(atrRes.values[i]).toBeNull();
      } else {
        expect(round6(atrRes.values[i]!).toFixed(6)).toBe(exp);
      }
    }
  });

  it('ADX, +DI, and -DI match golden vector intermediates (04 §3.7)', () => {
    const res = computeADXFromIntermediates(adxGolden.intermediates, adxGolden.period);

    for (let i = 0; i < res.plusDI.length; i++) {
      const expPlus = adxGolden.expectedPlusDI[i];
      const expMinus = adxGolden.expectedMinusDI[i];
      const expDx = adxGolden.expectedDX[i];
      const expAdx = adxGolden.expectedADX[i];

      if (expPlus === null) expect(res.plusDI[i]).toBeNull();
      else expect(round6(res.plusDI[i]!).toFixed(6)).toBe(expPlus);

      if (expMinus === null) expect(res.minusDI[i]).toBeNull();
      else expect(round6(res.minusDI[i]!).toFixed(6)).toBe(expMinus);

      if (expDx === null) expect(res.dx[i]).toBeNull();
      else expect(round6(res.dx[i]!).toFixed(6)).toBe(expDx);

      if (expAdx === null) expect(res.adx[i]).toBeNull();
      else expect(round6(res.adx[i]!).toFixed(6)).toBe(expAdx);
    }
  });
});
