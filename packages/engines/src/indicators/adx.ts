import { Decimal } from '../decimal.ts';
import { computeTrueRange, type BarHLC } from './true-range.ts';

export interface ADXState {
  sumPlusDM: Decimal;
  sumMinusDM: Decimal;
  sumTR: Decimal;
  adx: Decimal | null;
  adxInitialized: boolean;
}

export interface ADXResult {
  plusDI: (Decimal | null)[];
  minusDI: (Decimal | null)[];
  dx: (Decimal | null)[];
  adx: (Decimal | null)[];
  lastState: ADXState | null;
}

export interface DirectionalMovementIntermediate {
  plusDM: Decimal | number | string;
  minusDM: Decimal | number | string;
  tr: Decimal | number | string;
}

/**
 * Computes Wilder's Directional Movement Index and ADX from raw intermediate deltas (04 §3.7).
 */
export function computeADXFromIntermediates(
  intermediates: readonly DirectionalMovementIntermediate[],
  period = 14,
  initialState?: ADXState | null,
): ADXResult {
  if (period <= 0) throw new Error('Period must be greater than zero');
  const len = intermediates.length;
  const plusDI: (Decimal | null)[] = new Array(len).fill(null);
  const minusDI: (Decimal | null)[] = new Array(len).fill(null);
  const dx: (Decimal | null)[] = new Array(len).fill(null);
  const adx: (Decimal | null)[] = new Array(len).fill(null);

  if (len < 2) {
    return { plusDI, minusDI, dx, adx, lastState: null };
  }

  const decPeriod = new Decimal(period);
  const decPeriodMinusOne = new Decimal(period - 1);
  const dec100 = new Decimal(100);

  let sumPlusDM: Decimal | null = initialState ? new Decimal(initialState.sumPlusDM) : null;
  let sumMinusDM: Decimal | null = initialState ? new Decimal(initialState.sumMinusDM) : null;
  let sumTR: Decimal | null = initialState ? new Decimal(initialState.sumTR) : null;
  let currentAdx: Decimal | null = initialState?.adx ? new Decimal(initialState.adx) : null;
  let adxInitialized = initialState?.adxInitialized ?? false;

  let startIndex = 1;

  if (sumPlusDM === null || sumMinusDM === null || sumTR === null) {
    if (len <= period) {
      return { plusDI, minusDI, dx, adx, lastState: null };
    }

    let sPlus = new Decimal(0);
    let sMinus = new Decimal(0);
    let sTR = new Decimal(0);

    for (let i = 1; i <= period; i++) {
      const item = intermediates[i]!;
      sPlus = sPlus.plus(new Decimal(item.plusDM));
      sMinus = sMinus.plus(new Decimal(item.minusDM));
      sTR = sTR.plus(new Decimal(item.tr));
    }

    sumPlusDM = sPlus;
    sumMinusDM = sMinus;
    sumTR = sTR;

    const di = calculateDIAndDX(sumPlusDM, sumMinusDM, sumTR, dec100);
    plusDI[period] = di.plusDI;
    minusDI[period] = di.minusDI;
    dx[period] = di.dx;

    if (period === 1) {
      currentAdx = di.dx;
      adx[period] = currentAdx;
      adxInitialized = true;
    }

    startIndex = period + 1;
  }

  for (let i = startIndex; i < len; i++) {
    const item = intermediates[i]!;
    const plusDM = new Decimal(item.plusDM);
    const minusDM = new Decimal(item.minusDM);
    const tr = new Decimal(item.tr);

    sumPlusDM = sumPlusDM!.minus(sumPlusDM!.dividedBy(decPeriod)).plus(plusDM);
    sumMinusDM = sumMinusDM!.minus(sumMinusDM!.dividedBy(decPeriod)).plus(minusDM);
    sumTR = sumTR!.minus(sumTR!.dividedBy(decPeriod)).plus(tr);

    const di = calculateDIAndDX(sumPlusDM, sumMinusDM, sumTR, dec100);
    plusDI[i] = di.plusDI;
    minusDI[i] = di.minusDI;
    dx[i] = di.dx;

    if (!adxInitialized) {
      if (i === 2 * period - 1) {
        currentAdx = di.dx;
        adx[i] = currentAdx;
        adxInitialized = true;
      }
    } else {
      currentAdx = decPeriodMinusOne.times(currentAdx!).plus(di.dx).dividedBy(decPeriod);
      adx[i] = currentAdx;
    }
  }

  const lastState: ADXState | null =
    sumPlusDM && sumMinusDM && sumTR
      ? { sumPlusDM, sumMinusDM, sumTR, adx: currentAdx, adxInitialized }
      : null;

  return { plusDI, minusDI, dx, adx, lastState };
}

/**
 * Computes Wilder's Directional Movement Index and ADX from HLC bars (04 §3.7).
 */
export function computeADX(bars: readonly BarHLC[], period = 14, initialState?: ADXState | null): ADXResult {
  const len = bars.length;
  if (len < 2) {
    return {
      plusDI: new Array(len).fill(null),
      minusDI: new Array(len).fill(null),
      dx: new Array(len).fill(null),
      adx: new Array(len).fill(null),
      lastState: null,
    };
  }

  const trueRanges = computeTrueRange(bars);
  const intermediates: DirectionalMovementIntermediate[] = new Array(len);
  intermediates[0] = { plusDM: 0, minusDM: 0, tr: trueRanges[0]! };

  for (let i = 1; i < len; i++) {
    const { plusDM, minusDM } = calculateDirectionalMovement(bars[i]!, bars[i - 1]!);
    intermediates[i] = { plusDM, minusDM, tr: trueRanges[i]! };
  }

  return computeADXFromIntermediates(intermediates, period, initialState);
}

export function calculateDirectionalMovement(
  curr: BarHLC,
  prev: BarHLC,
): { plusDM: Decimal; minusDM: Decimal } {
  const upMove = new Decimal(curr.high).minus(new Decimal(prev.high));
  const downMove = new Decimal(prev.low).minus(new Decimal(curr.low));

  let plusDM = new Decimal(0);
  let minusDM = new Decimal(0);

  if (upMove.greaterThan(downMove) && upMove.isPositive()) {
    plusDM = upMove;
  }
  if (downMove.greaterThan(upMove) && downMove.isPositive()) {
    minusDM = downMove;
  }

  return { plusDM, minusDM };
}

function calculateDIAndDX(
  sumPlusDM: Decimal,
  sumMinusDM: Decimal,
  sumTR: Decimal,
  dec100: Decimal,
): { plusDI: Decimal; minusDI: Decimal; dx: Decimal } {
  if (sumTR.isZero()) {
    return { plusDI: new Decimal(0), minusDI: new Decimal(0), dx: new Decimal(0) };
  }

  const plusDI = dec100.times(sumPlusDM).dividedBy(sumTR);
  const minusDI = dec100.times(sumMinusDM).dividedBy(sumTR);

  const diff = plusDI.minus(minusDI).abs();
  const sum = plusDI.plus(minusDI);

  const dx = sum.isZero() ? new Decimal(0) : dec100.times(diff).dividedBy(sum);
  return { plusDI, minusDI, dx };
}
