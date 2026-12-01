import { Decimal } from '../decimal.ts';
import type { CostBreakdown, CostConfig, LegSide, Side } from './types.ts';
import { DEFAULT_COST_CONFIG } from './types.ts';

const BPS = new Decimal(10_000);
const HUNDRED = new Decimal(100);

/** Merge a partial cost override with the documented delivery-equity defaults. */
export function resolveCosts(override?: Partial<CostConfig> | undefined): CostConfig {
  return { ...DEFAULT_COST_CONFIG, ...(override ?? {}) };
}

/**
 * Statutory and broker charges for one leg of a trade (04 §8.6, BT-6).
 * Every component is linear in turnover, so callers pass the traded notional only.
 */
export function computeTradeCosts(
  side: LegSide,
  turnover: Decimal | number | string,
  config: CostConfig,
): CostBreakdown {
  const notional = new Decimal(turnover);
  if (notional.isNegative() || !notional.isFinite()) {
    throw new RangeError('Turnover must be a finite, non-negative value');
  }
  const perBp = (rate: string) => notional.times(new Decimal(rate)).dividedBy(BPS);

  const brokerage = perBp(config.brokerageBps);
  const exchangeTxn = perBp(config.exchangeTxnBps);
  const sebi = perBp(config.sebiBps);
  const stt = side === 'SELL' ? perBp(config.sttSellBps) : new Decimal(0);
  const stampDuty = side === 'BUY' ? perBp(config.stampDutyBuyBps) : new Decimal(0);
  const gst = brokerage.plus(exchangeTxn).times(new Decimal(config.gstPct)).dividedBy(HUNDRED);

  const total = brokerage.plus(exchangeTxn).plus(sebi).plus(stt).plus(stampDuty).plus(gst);

  return { brokerage, exchangeTxn, stt, stampDuty, sebi, gst, total };
}

/** Slippage moves the fill against the trader: buys fill higher, sells fill lower. */
export function applySlippage(price: Decimal, side: Side, entry: boolean, slippageBps: string): Decimal {
  const drift = price.times(new Decimal(slippageBps)).dividedBy(BPS);
  // Opening a short is a sell; closing a long is also a sell. Only the aggressor side slips.
  const isBuyLeg = (side === 'LONG') === entry;
  return isBuyLeg ? price.plus(drift) : price.minus(drift);
}
