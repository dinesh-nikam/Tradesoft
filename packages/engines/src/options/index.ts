import { Decimal, round2, round4, round6 } from '../decimal.ts';

export type OptionKind = 'C' | 'P';

export interface BlackScholesInput {
  readonly spot: string;
  readonly strike: string;
  readonly timeToExpiryYears: string;
  readonly riskFreeRatePct: string;
  readonly volatilityPct: string;
  readonly optionType: OptionKind;
}

export interface OptionGreeksResult {
  readonly theoreticalPrice: string;
  readonly delta: string;
  readonly gamma: string;
  readonly thetaPerDay: string;
  readonly vegaPerPct: string;
}

export interface ImpliedVolatilityInput {
  readonly marketPrice: string;
  readonly spot: string;
  readonly strike: string;
  readonly timeToExpiryYears: string;
  readonly riskFreeRatePct: string;
  readonly optionType: OptionKind;
}

export interface OptionChainQuoteInput {
  readonly instrumentId: string;
  readonly symbol: string;
  readonly strikePrice: string;
  readonly expiryDate: string;
  readonly optionType: OptionKind;
  readonly lotSize: number;
  readonly ltp: string | null;
  readonly bidPrice: string | null;
  readonly askPrice: string | null;
  readonly volume: string | null;
  readonly openInterest: string | null;
}

export interface OptionChainLegAnalytics {
  readonly instrumentId: string;
  readonly symbol: string;
  readonly lotSize: number;
  readonly ltp: string | null;
  readonly bidPrice: string | null;
  readonly askPrice: string | null;
  readonly midPrice: string | null;
  readonly bidAskSpread: string | null;
  readonly spreadBps: string | null;
  readonly volume: string | null;
  readonly openInterest: string | null;
  readonly ivPct: string | null;
  readonly delta: string | null;
  readonly gamma: string | null;
  readonly thetaPerDay: string | null;
  readonly vegaPerPct: string | null;
}

export interface OptionChainStrikeRow {
  readonly strikePrice: string;
  readonly call: OptionChainLegAnalytics | null;
  readonly put: OptionChainLegAnalytics | null;
}

export interface OptionChainAnalyticsResult {
  readonly pcrOi: string | null;
  readonly maxPainStrike: string | null;
  readonly rows: readonly OptionChainStrikeRow[];
}

export interface BuildOptionChainAnalyticsInput {
  readonly spotPrice: string | null;
  readonly riskFreeRatePct: string;
  readonly asOfIso: string;
  readonly contracts: readonly OptionChainQuoteInput[];
}

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const TWO = new Decimal(2);
const HALF = new Decimal('0.5');
const HUNDRED = new Decimal(100);
const DAYS_PER_YEAR = new Decimal(365);
const BPS_FACTOR = new Decimal(10000);
const INV_SQRT_2PI = new Decimal('0.3989422804014326779399460599');
const CDF_P = new Decimal('0.2316419');
const CDF_B1 = new Decimal('0.319381530');
const CDF_B2 = new Decimal('-0.356563782');
const CDF_B3 = new Decimal('1.781477937');
const CDF_B4 = new Decimal('-1.821255978');
const CDF_B5 = new Decimal('1.330274429');
const MS_PER_YEAR = new Decimal(365 * 24 * 60 * 60 * 1000);
const MIN_YEAR_FRACTION = new Decimal('0.0001');

function normalPdf(x: Decimal): Decimal {
  const exponent = HALF.neg().mul(x.mul(x));
  return INV_SQRT_2PI.mul(exponent.exp());
}

/**
 * Standard normal CDF using Abramowitz & Stegun 26.2.17 rational approximation.
 */
function normalCdf(x: Decimal): Decimal {
  const absX = x.abs();
  const t = ONE.div(ONE.plus(CDF_P.mul(absX)));
  const poly = t.mul(CDF_B1.plus(t.mul(CDF_B2.plus(t.mul(CDF_B3.plus(t.mul(CDF_B4.plus(t.mul(CDF_B5)))))))));
  const cdfPos = ONE.minus(normalPdf(absX).mul(poly));
  return x.gte(ZERO) ? cdfPos : ONE.minus(cdfPos);
}

function evaluateBlackScholesRaw(
  spot: Decimal,
  strike: Decimal,
  timeYears: Decimal,
  rate: Decimal,
  vol: Decimal,
  optionType: OptionKind,
): { price: Decimal; delta: Decimal; gamma: Decimal; thetaPerDay: Decimal; vegaPerPct: Decimal } {
  const sqrtT = timeYears.sqrt();
  const volSqrtT = vol.mul(sqrtT);
  const d1 = spot
    .div(strike)
    .ln()
    .plus(rate.plus(HALF.mul(vol).mul(vol)).mul(timeYears))
    .div(volSqrtT);
  const d2 = d1.minus(volSqrtT);
  const discount = rate.neg().mul(timeYears).exp();
  const nd1 = normalCdf(d1);
  const nd2 = normalCdf(d2);
  const pdfD1 = normalPdf(d1);

  const commonThetaTerm = spot.mul(pdfD1).mul(vol).div(TWO.mul(sqrtT)).neg();
  const gamma = pdfD1.div(spot.mul(volSqrtT));
  const vegaPerPct = spot.mul(pdfD1).mul(sqrtT).div(HUNDRED);

  if (optionType === 'C') {
    const price = spot.mul(nd1).minus(strike.mul(discount).mul(nd2));
    const delta = nd1;
    const thetaPerDay = commonThetaTerm.minus(rate.mul(strike).mul(discount).mul(nd2)).div(DAYS_PER_YEAR);
    return { price: price.lt(ZERO) ? ZERO : price, delta, gamma, thetaPerDay, vegaPerPct };
  }

  const nNegD1 = normalCdf(d1.neg());
  const nNegD2 = normalCdf(d2.neg());
  const price = strike.mul(discount).mul(nNegD2).minus(spot.mul(nNegD1));
  const delta = nd1.minus(ONE);
  const thetaPerDay = commonThetaTerm.plus(rate.mul(strike).mul(discount).mul(nNegD2)).div(DAYS_PER_YEAR);
  return { price: price.lt(ZERO) ? ZERO : price, delta, gamma, thetaPerDay, vegaPerPct };
}

/**
 * Computes Black-Scholes theoretical option price and first/second-order Greeks.
 */
export function computeBlackScholesGreeks(input: BlackScholesInput): OptionGreeksResult {
  const spot = new Decimal(input.spot);
  const strike = new Decimal(input.strike);
  const timeYears = new Decimal(input.timeToExpiryYears);
  const rate = new Decimal(input.riskFreeRatePct).div(HUNDRED);
  const vol = new Decimal(input.volatilityPct).div(HUNDRED);

  if (spot.lte(ZERO) || strike.lte(ZERO)) {
    throw new Error('Spot and strike prices must be strictly positive');
  }

  if (timeYears.lte(ZERO) || vol.lte(ZERO)) {
    const rawIntrinsic = input.optionType === 'C' ? spot.minus(strike) : strike.minus(spot);
    const intrinsic = rawIntrinsic.gt(ZERO) ? rawIntrinsic : ZERO;
    let delta = ZERO;
    if (input.optionType === 'C') {
      delta = spot.gt(strike) ? ONE : ZERO;
    } else {
      delta = spot.lt(strike) ? ONE.neg() : ZERO;
    }
    return {
      theoreticalPrice: round2(intrinsic).toFixed(2),
      delta: round4(delta).toFixed(4),
      gamma: '0.000000',
      thetaPerDay: '0.0000',
      vegaPerPct: '0.0000',
    };
  }

  const raw = evaluateBlackScholesRaw(spot, strike, timeYears, rate, vol, input.optionType);
  return {
    theoreticalPrice: round2(raw.price).toFixed(2),
    delta: round4(raw.delta).toFixed(4),
    gamma: round6(raw.gamma).toFixed(6),
    thetaPerDay: round4(raw.thetaPerDay).toFixed(4),
    vegaPerPct: round4(raw.vegaPerPct).toFixed(4),
  };
}

/**
 * Solves Black-Scholes implied volatility (%) using bracketed Newton-Raphson with bisection fallback.
 */
export function solveImpliedVolatilityPct(input: ImpliedVolatilityInput): string | null {
  const marketPrice = new Decimal(input.marketPrice);
  const spot = new Decimal(input.spot);
  const strike = new Decimal(input.strike);
  const timeYears = new Decimal(input.timeToExpiryYears);
  const rate = new Decimal(input.riskFreeRatePct).div(HUNDRED);

  if (marketPrice.lte(ZERO) || spot.lte(ZERO) || strike.lte(ZERO) || timeYears.lte(ZERO)) {
    return null;
  }

  const discount = rate.neg().mul(timeYears).exp();
  const discountedStrike = strike.mul(discount);
  const intrinsicFloor =
    input.optionType === 'C' ? spot.minus(discountedStrike) : discountedStrike.minus(spot);
  const minPrice = intrinsicFloor.gt(ZERO) ? intrinsicFloor : ZERO;
  const maxPrice = input.optionType === 'C' ? spot : discountedStrike;

  if (marketPrice.lte(minPrice) || marketPrice.gte(maxPrice)) {
    return null;
  }

  let low = new Decimal('0.0025');
  let high = new Decimal('5.00');
  let guess = new Decimal('0.20');
  const tolerance = new Decimal('0.00001');

  for (let i = 0; i < 48; i += 1) {
    const evaluated = evaluateBlackScholesRaw(spot, strike, timeYears, rate, guess, input.optionType);
    const diff = evaluated.price.minus(marketPrice);
    if (diff.abs().lte(tolerance)) {
      return round2(guess.mul(HUNDRED)).toFixed(2);
    }

    if (diff.lt(ZERO)) {
      if (guess.gt(low)) low = guess;
    } else if (guess.lt(high)) {
      high = guess;
    }

    const vegaAbs = evaluated.vegaPerPct.mul(HUNDRED);
    const nextNewton = vegaAbs.gt(new Decimal('0.0001')) ? guess.minus(diff.div(vegaAbs)) : null;
    if (nextNewton && nextNewton.gt(low) && nextNewton.lt(high)) {
      guess = nextNewton;
    } else {
      guess = low.plus(high).mul(HALF);
    }

    if (high.minus(low).lte(new Decimal('0.00005'))) {
      break;
    }
  }

  return round2(guess.mul(HUNDRED)).toFixed(2);
}

function computeTimeToExpiryYears(expiryDate: string, asOfMs: number): Decimal {
  const expiryMs = Date.parse(`${expiryDate}T10:00:00.000Z`);
  if (!Number.isFinite(expiryMs) || !Number.isFinite(asOfMs)) {
    return ZERO;
  }
  const diffMs = expiryMs - asOfMs;
  if (diffMs <= 0) {
    return MIN_YEAR_FRACTION;
  }
  const years = new Decimal(diffMs).div(MS_PER_YEAR);
  return years.lt(MIN_YEAR_FRACTION) ? MIN_YEAR_FRACTION : years;
}

function enrichContract(
  contract: OptionChainQuoteInput,
  spot: Decimal | null,
  ratePct: string,
  asOfMs: number,
): OptionChainLegAnalytics {
  const bid = contract.bidPrice ? new Decimal(contract.bidPrice) : null;
  const ask = contract.askPrice ? new Decimal(contract.askPrice) : null;
  let mid: Decimal | null = null;
  let bidAskSpread: string | null = null;
  let spreadBps: string | null = null;

  if (bid && ask && bid.gt(ZERO) && ask.gte(bid)) {
    mid = bid.plus(ask).mul(HALF);
    const spread = ask.minus(bid);
    bidAskSpread = round2(spread).toFixed(2);
    spreadBps = mid.gt(ZERO) ? round2(spread.div(mid).mul(BPS_FACTOR)).toFixed(2) : null;
  } else if (contract.ltp) {
    const ltpDec = new Decimal(contract.ltp);
    if (ltpDec.gt(ZERO)) {
      mid = ltpDec;
    }
  }

  let ivPct: string | null = null;
  let delta: string | null = null;
  let gamma: string | null = null;
  let thetaPerDay: string | null = null;
  let vegaPerPct: string | null = null;

  if (spot && spot.gt(ZERO) && mid && mid.gt(ZERO)) {
    const timeYears = computeTimeToExpiryYears(contract.expiryDate, asOfMs);
    if (timeYears.gt(ZERO)) {
      ivPct = solveImpliedVolatilityPct({
        marketPrice: mid.toFixed(4),
        spot: spot.toFixed(4),
        strike: contract.strikePrice,
        timeToExpiryYears: timeYears.toFixed(8),
        riskFreeRatePct: ratePct,
        optionType: contract.optionType,
      });
      if (ivPct) {
        const greeks = computeBlackScholesGreeks({
          spot: spot.toFixed(4),
          strike: contract.strikePrice,
          timeToExpiryYears: timeYears.toFixed(8),
          riskFreeRatePct: ratePct,
          volatilityPct: ivPct,
          optionType: contract.optionType,
        });
        delta = greeks.delta;
        gamma = greeks.gamma;
        thetaPerDay = greeks.thetaPerDay;
        vegaPerPct = greeks.vegaPerPct;
      }
    }
  }

  return {
    instrumentId: contract.instrumentId,
    symbol: contract.symbol,
    lotSize: contract.lotSize,
    ltp: contract.ltp,
    bidPrice: contract.bidPrice,
    askPrice: contract.askPrice,
    midPrice: mid ? round2(mid).toFixed(2) : null,
    bidAskSpread,
    spreadBps,
    volume: contract.volume,
    openInterest: contract.openInterest,
    ivPct,
    delta,
    gamma,
    thetaPerDay,
    vegaPerPct,
  };
}

/**
 * Aggregates live option-chain strikes with spreads, Black-Scholes IV/Greeks, PCR(OI), and Max Pain.
 */
export function buildOptionChainAnalytics(input: BuildOptionChainAnalyticsInput): OptionChainAnalyticsResult {
  const spot = input.spotPrice && new Decimal(input.spotPrice).gt(ZERO) ? new Decimal(input.spotPrice) : null;
  const asOfMs = Date.parse(input.asOfIso);

  const byStrike = new Map<
    string,
    { strikeDec: Decimal; call: OptionChainLegAnalytics | null; put: OptionChainLegAnalytics | null }
  >();

  let totalCallOi = ZERO;
  let totalPutOi = ZERO;

  for (const contract of input.contracts) {
    const strikeDec = new Decimal(contract.strikePrice);
    const strikeKey = round2(strikeDec).toFixed(2);
    const enriched = enrichContract(contract, spot, input.riskFreeRatePct, asOfMs);
    const existing = byStrike.get(strikeKey) ?? { strikeDec, call: null, put: null };

    if (contract.optionType === 'C') {
      existing.call = enriched;
      if (contract.openInterest) {
        totalCallOi = totalCallOi.plus(new Decimal(contract.openInterest));
      }
    } else {
      existing.put = enriched;
      if (contract.openInterest) {
        totalPutOi = totalPutOi.plus(new Decimal(contract.openInterest));
      }
    }
    byStrike.set(strikeKey, existing);
  }

  const sortedRows = Array.from(byStrike.entries())
    .sort((a, b) => a[1].strikeDec.cmp(b[1].strikeDec))
    .map(([strikePrice, pair]) => ({
      strikePrice,
      call: pair.call,
      put: pair.put,
      strikeDec: pair.strikeDec,
    }));

  const pcrOi = totalCallOi.gt(ZERO) ? round4(totalPutOi.div(totalCallOi)).toFixed(4) : null;

  let maxPainStrike: string | null = null;
  if (sortedRows.length > 0 && (totalCallOi.gt(ZERO) || totalPutOi.gt(ZERO))) {
    let minPain: Decimal | null = null;
    for (const candidate of sortedRows) {
      let pain = ZERO;
      for (const leg of sortedRows) {
        if (leg.call?.openInterest && candidate.strikeDec.gt(leg.strikeDec)) {
          pain = pain.plus(new Decimal(leg.call.openInterest).mul(candidate.strikeDec.minus(leg.strikeDec)));
        }
        if (leg.put?.openInterest && leg.strikeDec.gt(candidate.strikeDec)) {
          pain = pain.plus(new Decimal(leg.put.openInterest).mul(leg.strikeDec.minus(candidate.strikeDec)));
        }
      }
      if (!minPain || pain.lt(minPain)) {
        minPain = pain;
        maxPainStrike = candidate.strikePrice;
      }
    }
  }

  return {
    pcrOi,
    maxPainStrike,
    rows: sortedRows.map(({ strikePrice, call, put }) => ({ strikePrice, call, put })),
  };
}
