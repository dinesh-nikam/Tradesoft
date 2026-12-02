import { Decimal, round4 } from '../decimal.ts';

export const INDIA_STATUTORY_COST_VERSION = 'in-costs/2026-v1';

const BPS = new Decimal(10_000);
const HUNDRED = new Decimal(100);

export const TRADING_SEGMENTS = [
  'NSE_EQUITY_DELIVERY',
  'BSE_EQUITY_DELIVERY',
  'NSE_EQUITY_INTRADAY',
  'BSE_EQUITY_INTRADAY',
  'NFO_FUTURES',
  'NFO_OPTIONS',
  'MCX_FUTURES',
  'MCX_OPTIONS',
] as const;

export type TradingSegment = (typeof TRADING_SEGMENTS)[number];
export type TradeLegSide = 'BUY' | 'SELL';

export interface StatutoryRateSchedule {
  readonly version: string;
  readonly segment: TradingSegment;
  /** Brokerage in basis points of turnover (optional when flat brokerage applies). */
  readonly brokerageBps: string;
  /** Flat brokerage per executed order in INR (applied if > 0; capped at 2.5% of notional per SEBI rule if needed). */
  readonly flatBrokerageInr: string;
  /** STT rate in bps on BUY leg. */
  readonly sttBuyBps: string;
  /** STT rate in bps on SELL leg (or premium on options sell). */
  readonly sttSellBps: string;
  /** STT rate in bps on intrinsic value when an option is exercised. */
  readonly sttExerciseBps: string;
  /** Exchange transaction charge in bps (NSE/BSE/MCX). */
  readonly exchangeTxnBps: string;
  /** SEBI turnover fee in bps. */
  readonly sebiBps: string;
  /** Stamp duty in bps on BUY leg. */
  readonly stampDutyBuyBps: string;
  /** GST percentage applied to (brokerage + exchangeTxn + sebi). */
  readonly gstPct: string;
}

/**
 * 2026 Indian statutory fee & tax rate tables by segment (K-8 resolution).
 * Rates are expressed in basis points (1 bp = 0.01% = 0.0001) except gstPct (%).
 */
export const INDIA_2026_STATUTORY_SCHEDULES: Readonly<Record<TradingSegment, StatutoryRateSchedule>> = {
  NSE_EQUITY_DELIVERY: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'NSE_EQUITY_DELIVERY',
    brokerageBps: '0',
    flatBrokerageInr: '0',
    sttBuyBps: '10', // 0.10%
    sttSellBps: '10', // 0.10%
    sttExerciseBps: '0',
    exchangeTxnBps: '0.297', // 0.00297%
    sebiBps: '0.01', // 0.0001%
    stampDutyBuyBps: '1.5', // 0.015%
    gstPct: '18',
  },
  BSE_EQUITY_DELIVERY: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'BSE_EQUITY_DELIVERY',
    brokerageBps: '0',
    flatBrokerageInr: '0',
    sttBuyBps: '10',
    sttSellBps: '10',
    sttExerciseBps: '0',
    exchangeTxnBps: '0.375', // 0.00375%
    sebiBps: '0.01',
    stampDutyBuyBps: '1.5',
    gstPct: '18',
  },
  NSE_EQUITY_INTRADAY: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'NSE_EQUITY_INTRADAY',
    brokerageBps: '3', // 0.03% or flat ₹20 cap in live broker configs
    flatBrokerageInr: '0',
    sttBuyBps: '0',
    sttSellBps: '2.5', // 0.025%
    sttExerciseBps: '0',
    exchangeTxnBps: '0.297',
    sebiBps: '0.01',
    stampDutyBuyBps: '0.3', // 0.003%
    gstPct: '18',
  },
  BSE_EQUITY_INTRADAY: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'BSE_EQUITY_INTRADAY',
    brokerageBps: '3',
    flatBrokerageInr: '0',
    sttBuyBps: '0',
    sttSellBps: '2.5',
    sttExerciseBps: '0',
    exchangeTxnBps: '0.375',
    sebiBps: '0.01',
    stampDutyBuyBps: '0.3',
    gstPct: '18',
  },
  NFO_FUTURES: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'NFO_FUTURES',
    brokerageBps: '0',
    flatBrokerageInr: '20',
    sttBuyBps: '0',
    sttSellBps: '5', // 0.05% (2026 STT on futures sell)
    sttExerciseBps: '0',
    exchangeTxnBps: '0.173', // 0.00173% NSE NFO futures
    sebiBps: '0.01', // 0.0001%
    stampDutyBuyBps: '0.2', // 0.002%
    gstPct: '18',
  },
  NFO_OPTIONS: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'NFO_OPTIONS',
    brokerageBps: '0',
    flatBrokerageInr: '20',
    sttBuyBps: '0',
    sttSellBps: '15', // 0.15% on sell premium
    sttExerciseBps: '15', // 0.15% on intrinsic value if exercised
    exchangeTxnBps: '3.503', // 0.03503% NSE options premium
    sebiBps: '0.01', // 0.0001%
    stampDutyBuyBps: '0.3', // 0.003%
    gstPct: '18',
  },
  MCX_FUTURES: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'MCX_FUTURES',
    brokerageBps: '0',
    flatBrokerageInr: '20',
    sttBuyBps: '0',
    sttSellBps: '1', // 0.01% CTT on sell
    sttExerciseBps: '0',
    exchangeTxnBps: '0.21', // 0.0021%
    sebiBps: '0.01',
    stampDutyBuyBps: '0.2', // 0.002%
    gstPct: '18',
  },
  MCX_OPTIONS: {
    version: INDIA_STATUTORY_COST_VERSION,
    segment: 'MCX_OPTIONS',
    brokerageBps: '0',
    flatBrokerageInr: '20',
    sttBuyBps: '0',
    sttSellBps: '5', // 0.05% CTT on options sell
    sttExerciseBps: '1',
    exchangeTxnBps: '4.18', // 0.0418%
    sebiBps: '0.01',
    stampDutyBuyBps: '0.3', // 0.003%
    gstPct: '18',
  },
};

export interface IndiaStatutoryCostInput {
  readonly segment: TradingSegment;
  readonly side: TradeLegSide;
  /** Traded notional = fillPrice * quantity (or premium * quantity for options). */
  readonly notional: Decimal | string | number;
  /** When true for options, computes exercise STT on intrinsicNotional (or notional). */
  readonly isExercised?: boolean | undefined;
  /** Intrinsic value * quantity for exercised ITM options. */
  readonly intrinsicNotional?: Decimal | string | number | undefined;
  /** Optional overrides against the segment schedule. */
  readonly scheduleOverride?: Partial<StatutoryRateSchedule> | undefined;
}

export interface IndiaStatutoryCostBreakdown {
  readonly version: string;
  readonly segment: TradingSegment;
  readonly brokerage: Decimal;
  readonly exchangeTxn: Decimal;
  readonly sebi: Decimal;
  readonly stt: Decimal;
  readonly stampDuty: Decimal;
  readonly gst: Decimal;
  readonly total: Decimal;
}

function nonNegFinite(value: Decimal | string | number, label: string): Decimal {
  const d = new Decimal(value);
  if (!d.isFinite() || d.isNegative()) {
    throw new RangeError(`${label} must be a finite, non-negative decimal`);
  }
  return d;
}

/**
 * Exact 2026 Indian statutory and brokerage cost calculator.
 * GST (18%) applies to (brokerage + exchangeTxn + sebi).
 */
export function computeIndiaStatutoryCosts(input: IndiaStatutoryCostInput): IndiaStatutoryCostBreakdown {
  const base = INDIA_2026_STATUTORY_SCHEDULES[input.segment];
  const schedule: StatutoryRateSchedule = input.scheduleOverride
    ? { ...base, ...input.scheduleOverride }
    : base;

  const notional = nonNegFinite(input.notional, 'notional');
  const perBp = (basis: Decimal, bps: string) => basis.times(new Decimal(bps)).dividedBy(BPS);

  let brokerage = new Decimal(0);
  if (!notional.isZero()) {
    const bpsBrok = perBp(notional, schedule.brokerageBps);
    const flatBrok = new Decimal(schedule.flatBrokerageInr);
    if (bpsBrok.isZero() && flatBrok.gt(0)) {
      brokerage = flatBrok;
    } else if (flatBrok.gt(0) && bpsBrok.gt(0)) {
      // Discount broker cap: min(bps, flat) when both are specified.
      brokerage = Decimal.min(bpsBrok, flatBrok);
    } else {
      brokerage = bpsBrok;
    }
  }

  const exchangeTxn = perBp(notional, schedule.exchangeTxnBps);
  const sebi = perBp(notional, schedule.sebiBps);

  let stt = new Decimal(0);
  if (input.isExercised && (input.segment === 'NFO_OPTIONS' || input.segment === 'MCX_OPTIONS')) {
    const intrinsic =
      input.intrinsicNotional !== undefined
        ? nonNegFinite(input.intrinsicNotional, 'intrinsicNotional')
        : notional;
    stt = perBp(intrinsic, schedule.sttExerciseBps);
  } else if (input.side === 'SELL') {
    stt = perBp(notional, schedule.sttSellBps);
  } else {
    stt = perBp(notional, schedule.sttBuyBps);
  }

  const stampDuty = input.side === 'BUY' ? perBp(notional, schedule.stampDutyBuyBps) : new Decimal(0);

  // Statutory rule: 18% GST on brokerage + exchange transaction charges + SEBI turnover charges.
  const gst = brokerage.plus(exchangeTxn).plus(sebi).times(new Decimal(schedule.gstPct)).dividedBy(HUNDRED);

  const total = brokerage.plus(exchangeTxn).plus(sebi).plus(stt).plus(stampDuty).plus(gst);

  return {
    version: schedule.version,
    segment: input.segment,
    brokerage,
    exchangeTxn,
    sebi,
    stt,
    stampDuty,
    gst,
    total,
  };
}

export interface DynamicSlippageInput {
  /** Minimum baseline slippage in bps (e.g. '5'). */
  readonly baseSlippageBps: Decimal | string | number;
  /** Order quantity (shares/contracts). */
  readonly orderQty: Decimal | string | number;
  /** Current bar or depth volume. If <= 0, applies illiquidFallbackBps. */
  readonly barVolume?: Decimal | string | number | undefined;
  /** Optional L1 bid price for exact half-spread calculation. */
  readonly bidPrice?: Decimal | string | number | undefined;
  /** Optional L1 ask price for exact half-spread calculation. */
  readonly askPrice?: Decimal | string | number | undefined;
  /** Fallback half-spread in bps when L1 quotes are absent (default '0'). */
  readonly fallbackHalfSpreadBps?: Decimal | string | number | undefined;
  /** Square-root participation impact coefficient in bps (default '100', i.e. 100 * sqrt(q / V)). */
  readonly impactCoefficientBps?: Decimal | string | number | undefined;
  /** Penalty bps applied when barVolume is zero/missing (default '50'). */
  readonly illiquidFallbackBps?: Decimal | string | number | undefined;
}

export interface DynamicSlippageResult {
  readonly slippageBps: Decimal;
  readonly halfSpreadBps: Decimal;
  readonly volumeImpactBps: Decimal;
}

/**
 * Dynamic spread and square-root market impact slippage:
 *   slippageBps = max(baseSlippageBps, halfSpreadBps + volumeParticipationImpact)
 */
export function computeDynamicSlippageBps(input: DynamicSlippageInput): DynamicSlippageResult {
  const base = nonNegFinite(input.baseSlippageBps, 'baseSlippageBps');
  const orderQty = nonNegFinite(input.orderQty, 'orderQty');

  let halfSpreadBps =
    input.fallbackHalfSpreadBps !== undefined
      ? nonNegFinite(input.fallbackHalfSpreadBps, 'fallbackHalfSpreadBps')
      : new Decimal(0);

  if (input.bidPrice !== undefined && input.askPrice !== undefined) {
    const bid = nonNegFinite(input.bidPrice, 'bidPrice');
    const ask = nonNegFinite(input.askPrice, 'askPrice');
    if (bid.gt(0) && ask.greaterThanOrEqualTo(bid)) {
      const mid = bid.plus(ask).dividedBy(2);
      if (mid.gt(0)) {
        halfSpreadBps = ask.minus(bid).dividedBy(2).dividedBy(mid).times(BPS);
      }
    }
  }

  let volumeImpactBps = new Decimal(0);
  if (orderQty.gt(0)) {
    const impactCoeff =
      input.impactCoefficientBps !== undefined
        ? nonNegFinite(input.impactCoefficientBps, 'impactCoefficientBps')
        : new Decimal(100);
    const illiquidFallback =
      input.illiquidFallbackBps !== undefined
        ? nonNegFinite(input.illiquidFallbackBps, 'illiquidFallbackBps')
        : new Decimal(50);

    if (input.barVolume === undefined) {
      volumeImpactBps = new Decimal(0);
    } else {
      const barVol = nonNegFinite(input.barVolume, 'barVolume');
      if (barVol.isZero()) {
        volumeImpactBps = illiquidFallback;
      } else {
        const participation = orderQty.dividedBy(barVol);
        volumeImpactBps = impactCoeff.times(participation.sqrt());
      }
    }
  }

  const combined = halfSpreadBps.plus(volumeImpactBps);
  const slippageBps = round4(Decimal.max(base, combined));

  return {
    slippageBps,
    halfSpreadBps: round4(halfSpreadBps),
    volumeImpactBps: round4(volumeImpactBps),
  };
}

/**
 * Applies adverse slippage to a reference price based on the aggressor leg side.
 */
export function applyDynamicSlippagePrice(
  referencePrice: Decimal | string | number,
  legSide: TradeLegSide,
  slippageBps: Decimal | string | number,
): Decimal {
  const price = nonNegFinite(referencePrice, 'referencePrice');
  const bps = nonNegFinite(slippageBps, 'slippageBps');
  const drift = price.times(bps).dividedBy(BPS);
  return legSide === 'BUY' ? price.plus(drift) : Decimal.max(new Decimal('0.0001'), price.minus(drift));
}
