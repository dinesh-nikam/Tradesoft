import { Decimal } from '../decimal.ts';
import { computeSMA } from './sma.ts';
import { computeEMA } from './ema.ts';
import { computeRSI, type RSIState } from './rsi.ts';
import { computeATR } from './atr.ts';
import { computeADX, type ADXState } from './adx.ts';
import { computeBollingerBands } from './bollinger.ts';
import { computeZigZag, type ZigzagResult } from './zigzag.ts';
import { compute52wStats } from '../time-series/stats.ts';

export const STANDARD_PARAMS_HASH = 'a4f9b2c8e10d3715';

export interface StandardBarInput {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal | number | string;
  high: Decimal | number | string;
  low: Decimal | number | string;
  close: Decimal | number | string;
  volume: bigint | number | string;
  deliveryPct?: Decimal | number | string | null | undefined;
  isPartial?: boolean | undefined;
}

export interface StandardIndicatorStates {
  ema20?: Decimal | null | undefined;
  ema50?: Decimal | null | undefined;
  rsi14?: RSIState | null | undefined;
  atr14?: Decimal | null | undefined;
  adx14?: ADXState | null | undefined;
}

export interface StandardSeriesOutput {
  sma20: (Decimal | null)[];
  sma50: (Decimal | null)[];
  sma200: (Decimal | null)[];
  ema20: (Decimal | null)[];
  ema50: (Decimal | null)[];
  rsi14: (Decimal | null)[];
  adx14: (Decimal | null)[];
  diPlus14: (Decimal | null)[];
  diMinus14: (Decimal | null)[];
  atr14: (Decimal | null)[];
  bbUpper20_2: (Decimal | null)[];
  bbMiddle20_2: (Decimal | null)[];
  bbLower20_2: (Decimal | null)[];
  avgVolume5: (Decimal | null)[];
  avgVolume10: (Decimal | null)[];
  avgVolume20: (Decimal | null)[];
  avgVolume50: (Decimal | null)[];
}

export interface StandardSnapshotOutput {
  asOfBucket: Date;
  sessionDate: string;
  paramsHash: string;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  prevClose: Decimal | null;
  volume: bigint;
  prevVolume: bigint | null;
  deliveryPct: Decimal | null;
  sma20: Decimal | null;
  sma50: Decimal | null;
  sma200: Decimal | null;
  prevSma50: Decimal | null;
  prevSma200: Decimal | null;
  ema20: Decimal | null;
  ema50: Decimal | null;
  prevEma20: Decimal | null;
  rsi14: Decimal | null;
  adx14: Decimal | null;
  diPlus14: Decimal | null;
  diMinus14: Decimal | null;
  atr14: Decimal | null;
  bbUpper20_2: Decimal | null;
  bbMiddle20_2: Decimal | null;
  bbLower20_2: Decimal | null;
  avgVolume5: Decimal | null;
  avgVolume10: Decimal | null;
  avgVolume20: Decimal | null;
  avgVolume50: Decimal | null;
  high252: Decimal | null;
  low252: Decimal | null;
  pctFromHigh252: Decimal | null;
  pctFromLow252: Decimal | null;
  extra: {
    zigzag: ZigzagResult;
  };
}

export interface StandardIndicatorsResult {
  series: StandardSeriesOutput;
  snapshot: StandardSnapshotOutput | null;
  states: StandardIndicatorStates;
}

/**
 * Computes the full standard indicator set for a series of bars (04 §3.1, §3.11).
 * Supports incremental state resumption (04 §1.6.1).
 */
export function computeStandardIndicators(
  bars: readonly StandardBarInput[],
  initialStates?: StandardIndicatorStates,
): StandardIndicatorsResult {
  const len = bars.length;
  if (len === 0) {
    return {
      series: {
        sma20: [],
        sma50: [],
        sma200: [],
        ema20: [],
        ema50: [],
        rsi14: [],
        adx14: [],
        diPlus14: [],
        diMinus14: [],
        atr14: [],
        bbUpper20_2: [],
        bbMiddle20_2: [],
        bbLower20_2: [],
        avgVolume5: [],
        avgVolume10: [],
        avgVolume20: [],
        avgVolume50: [],
      },
      snapshot: null,
      states: {},
    };
  }

  const closes = bars.map((b) => new Decimal(b.close));
  const volumes = bars.map((b) => new Decimal(b.volume.toString()));
  const hlcBars = bars.map((b) => ({
    high: new Decimal(b.high),
    low: new Decimal(b.low),
    close: new Decimal(b.close),
  }));

  // 1. Moving Averages
  const sma20 = computeSMA(closes, 20);
  const sma50 = computeSMA(closes, 50);
  const sma200 = computeSMA(closes, 200);

  const ema20Res = computeEMA(closes, 20, initialStates?.ema20);
  const ema50Res = computeEMA(closes, 50, initialStates?.ema50);

  // 2. Oscillators & Volatility
  const rsiRes = computeRSI(closes, 14, initialStates?.rsi14);
  const atrRes = computeATR(hlcBars, 14, initialStates?.atr14);
  const adxRes = computeADX(hlcBars, 14, initialStates?.adx14);
  const bbRes = computeBollingerBands(closes, 20, 2);

  // 3. Volume Averages
  const avgVolume5 = computeSMA(volumes, 5);
  const avgVolume10 = computeSMA(volumes, 10);
  const avgVolume20 = computeSMA(volumes, 20);
  const avgVolume50 = computeSMA(volumes, 50);

  // 4. ZigZag & Fibonacci
  const zigzagBars = bars.map((b) => ({
    date: b.sessionDate,
    close: new Decimal(b.close),
  }));
  const zigzag = computeZigZag(zigzagBars, 3.0);

  // 5. 52-Week Statistics on the latest session
  const latestBar = bars[len - 1]!;
  const prevBar = len > 1 ? bars[len - 2]! : null;

  const statInputBars = bars.map((b) => ({
    sessionDate: b.sessionDate,
    high: new Decimal(b.high),
    low: new Decimal(b.low),
    close: new Decimal(b.close),
    isPartial: b.isPartial ?? false,
  }));
  const stat52w = compute52wStats(latestBar.sessionDate, statInputBars);

  // 6. Build Snapshot (04 §3.11)
  const lastIndex = len - 1;
  const prevIndex = len - 2;

  const snapshot: StandardSnapshotOutput = {
    asOfBucket: latestBar.bucketStart,
    sessionDate: latestBar.sessionDate,
    paramsHash: STANDARD_PARAMS_HASH,
    open: new Decimal(latestBar.open),
    high: new Decimal(latestBar.high),
    low: new Decimal(latestBar.low),
    close: new Decimal(latestBar.close),
    prevClose: prevBar ? new Decimal(prevBar.close) : null,
    volume: BigInt(latestBar.volume.toString()),
    prevVolume: prevBar ? BigInt(prevBar.volume.toString()) : null,
    deliveryPct: latestBar.deliveryPct ? new Decimal(latestBar.deliveryPct) : null,
    sma20: sma20[lastIndex] ?? null,
    sma50: sma50[lastIndex] ?? null,
    sma200: sma200[lastIndex] ?? null,
    prevSma50: prevIndex >= 0 ? (sma50[prevIndex] ?? null) : null,
    prevSma200: prevIndex >= 0 ? (sma200[prevIndex] ?? null) : null,
    ema20: ema20Res.values[lastIndex] ?? null,
    ema50: ema50Res.values[lastIndex] ?? null,
    prevEma20: prevIndex >= 0 ? (ema20Res.values[prevIndex] ?? null) : null,
    rsi14: rsiRes.values[lastIndex] ?? null,
    adx14: adxRes.adx[lastIndex] ?? null,
    diPlus14: adxRes.plusDI[lastIndex] ?? null,
    diMinus14: adxRes.minusDI[lastIndex] ?? null,
    atr14: atrRes.values[lastIndex] ?? null,
    bbUpper20_2: bbRes.upper[lastIndex] ?? null,
    bbMiddle20_2: bbRes.middle[lastIndex] ?? null,
    bbLower20_2: bbRes.lower[lastIndex] ?? null,
    avgVolume5: avgVolume5[lastIndex] ? avgVolume5[lastIndex]!.toDecimalPlaces(2) : null,
    avgVolume10: avgVolume10[lastIndex] ? avgVolume10[lastIndex]!.toDecimalPlaces(2) : null,
    avgVolume20: avgVolume20[lastIndex] ? avgVolume20[lastIndex]!.toDecimalPlaces(2) : null,
    avgVolume50: avgVolume50[lastIndex] ? avgVolume50[lastIndex]!.toDecimalPlaces(2) : null,
    high252: stat52w?.high252 ?? null,
    low252: stat52w?.low252 ?? null,
    pctFromHigh252: stat52w?.pctFromHigh ?? null,
    pctFromLow252: stat52w?.pctFromLow ?? null,
    extra: {
      zigzag,
    },
  };

  const states: StandardIndicatorStates = {
    ema20: ema20Res.lastEma,
    ema50: ema50Res.lastEma,
    rsi14: rsiRes.lastState,
    atr14: atrRes.lastAtr,
    adx14: adxRes.lastState,
  };

  return {
    series: {
      sma20,
      sma50,
      sma200,
      ema20: ema20Res.values,
      ema50: ema50Res.values,
      rsi14: rsiRes.values,
      adx14: adxRes.adx,
      diPlus14: adxRes.plusDI,
      diMinus14: adxRes.minusDI,
      atr14: atrRes.values,
      bbUpper20_2: bbRes.upper,
      bbMiddle20_2: bbRes.middle,
      bbLower20_2: bbRes.lower,
      avgVolume5,
      avgVolume10,
      avgVolume20,
      avgVolume50,
    },
    snapshot,
    states,
  };
}
