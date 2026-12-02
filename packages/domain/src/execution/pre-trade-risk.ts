// Synchronous pre-trade risk firewall. Pure, zero I/O, decimal.js only.
// Enforces 6 hard circuit breakers before any broker dispatch.
import { Decimal } from 'decimal.js';
import type {
  DecimalString,
  PlaceOrderRequest,
  RiskPolicyConfig,
  RiskViolation,
  RiskCheckResult,
  KillSwitchRecord,
  OrderRecord,
  ExchangeSegment,
} from '@tradesoft/contracts';

export interface InstrumentMeta {
  instrumentId: string;
  status: string; // 'ACTIVE' | 'SUSPENDED' | 'DELISTED'
  lotSize: string;
  underlyingId: string | null;
  tickSize: string;
}

export interface PositionSnapshot {
  netQty: string;
  realizedPnl: string;
  unrealizedPnl: string;
}

export interface DailyPnl {
  realizedPnl: string;
  unrealizedPnl: string;
}

export interface PreTradeRiskInput {
  intent: PlaceOrderRequest;
  policy: RiskPolicyConfig;
  killSwitches: KillSwitchRecord[];
  instrumentMeta: InstrumentMeta;
  currentPosition: PositionSnapshot | null;
  openOrders: OrderRecord[];
  dailyPnl: DailyPnl;
}

export interface PreTradeRiskResult extends RiskCheckResult {
  computedMetrics: Record<string, DecimalString | null>;
}

function D(v: string | null | undefined): Decimal {
  return new Decimal(v ?? '0');
}

function decStr(v: Decimal | string): DecimalString {
  return (typeof v === 'string' ? v : v.toString()) as DecimalString;
}

function violation(
  rule: string,
  message: string,
  observed: string | null,
  limit: string | null,
): RiskViolation {
  return {
    rule,
    message,
    severity: 'HARD',
    observed: observed === null ? null : (observed as DecimalString),
    limit: limit === null ? null : (limit as DecimalString),
  };
}

function isKillSwitchActive(ks: KillSwitchRecord, intent: PlaceOrderRequest): boolean {
  if (!ks.engaged) return false;
  if (ks.scope === 'GLOBAL') return true;
  if (ks.scope === 'PRINCIPAL') return true;
  if (ks.scope === 'STRATEGY') return ks.strategyId === (intent.strategyId ?? null);
  return false;
}

export function evaluatePreTradeRisk(input: PreTradeRiskInput): PreTradeRiskResult {
  const { intent, policy, killSwitches, instrumentMeta, currentPosition, openOrders, dailyPnl } = input;
  const violations: RiskViolation[] = [];
  const metrics: Record<string, DecimalString | null> = {};

  const quantity = D(intent.quantity);
  const referenceLtp = D(intent.referenceLtp);
  const limitPrice = intent.limitPrice != null ? D(intent.limitPrice) : null;

  // Effective notional: limit price for LIMIT/SL, reference LTP otherwise.
  const effectivePrice = limitPrice ?? referenceLtp;
  const effectiveNotional = quantity.mul(effectivePrice);
  metrics.effectiveNotional = decStr(effectiveNotional);
  metrics.effectivePrice = decStr(effectivePrice);

  // ---- Breaker 1: Kill-switch halt + daily loss ----
  for (const ks of killSwitches) {
    if (isKillSwitchActive(ks, intent)) {
      violations.push(
        violation('KILL_SWITCH', `Kill switch engaged (${ks.scope}): ${ks.reason}`, null, null),
      );
      break;
    }
  }
  const totalPnl = D(dailyPnl.realizedPnl).plus(D(dailyPnl.unrealizedPnl));
  metrics.totalDailyPnl = decStr(totalPnl);
  if (totalPnl.lte(D(policy.maxDailyLoss).negated())) {
    violations.push(
      violation(
        'MAX_DAILY_LOSS',
        `Daily loss ${totalPnl} exceeds limit ${D(policy.maxDailyLoss).negated()}`,
        totalPnl.toString(),
        D(policy.maxDailyLoss).negated().toString(),
      ),
    );
  }

  // ---- Breaker 2: Instrument & lot integrity ----
  if (instrumentMeta.status !== 'ACTIVE') {
    violations.push(
      violation('INSTRUMENT_NOT_ACTIVE', `Instrument status is ${instrumentMeta.status}`, null, null),
    );
  }
  if (!policy.allowedExchanges.includes(intent.exchange as ExchangeSegment)) {
    violations.push(
      violation(
        'EXCHANGE_NOT_ALLOWED',
        `Exchange ${intent.exchange} is not in allowed list (${policy.allowedExchanges.join(',')})`,
        null,
        null,
      ),
    );
  }
  const lotSize = D(instrumentMeta.lotSize);
  if (lotSize.lte(0) || !quantity.mod(lotSize).isZero()) {
    violations.push(
      violation(
        'LOT_MISMATCH',
        `Quantity ${quantity} is not a multiple of lot size ${lotSize}`,
        quantity.toString(),
        lotSize.toString(),
      ),
    );
  }

  // ---- Breaker 3: Max single-order quantity & notional ----
  if (quantity.gt(D(policy.maxOrderQty))) {
    violations.push(
      violation(
        'MAX_ORDER_QTY',
        `Quantity ${quantity} exceeds max ${policy.maxOrderQty}`,
        quantity.toString(),
        policy.maxOrderQty,
      ),
    );
  }
  if (effectiveNotional.gt(D(policy.maxOrderNotional))) {
    violations.push(
      violation(
        'MAX_ORDER_NOTIONAL',
        `Notional ${effectiveNotional} exceeds max ${policy.maxOrderNotional}`,
        effectiveNotional.toString(),
        policy.maxOrderNotional,
      ),
    );
  }

  // ---- Breaker 4: Fat-finger LTP collar + options market-order ban ----
  if ((intent.orderType === 'LIMIT' || intent.orderType === 'SL') && limitPrice != null) {
    const deviation = limitPrice.minus(referenceLtp).abs().div(referenceLtp).mul(10000);
    metrics.priceDeviationBps = decStr(deviation);
    if (deviation.gt(D(policy.maxPriceDeviationBps))) {
      violations.push(
        violation(
          'PRICE_COLLAR',
          `Price deviation ${deviation} bps exceeds max ${policy.maxPriceDeviationBps} bps`,
          deviation.toString(),
          policy.maxPriceDeviationBps,
        ),
      );
    }
  }
  if (intent.exchange === 'NFO' && intent.orderType === 'MARKET' && !policy.allowMarketOrdersOnDerivatives) {
    violations.push(
      violation('DERIVATIVE_MARKET_ORDER', 'Market orders on NFO derivatives are disabled', null, null),
    );
  }

  // ---- Breaker 5: Projected net position & underlying gross exposure ----
  const currentNet = currentPosition ? D(currentPosition.netQty) : new Decimal(0);
  const signedIntent = intent.side === 'BUY' ? quantity : quantity.negated();
  let projectedNet = currentNet.plus(signedIntent);
  for (const oo of openOrders) {
    if (
      oo.instrumentId === intent.instrumentId &&
      oo.status !== 'FILLED' &&
      oo.status !== 'CANCELLED' &&
      oo.status !== 'EXPIRED' &&
      oo.status !== 'BROKER_REJECTED' &&
      oo.status !== 'RISK_REJECTED'
    ) {
      const ooQty = D(oo.remainingQuantity);
      projectedNet = projectedNet.plus(oo.side === 'BUY' ? ooQty : ooQty.negated());
    }
  }
  metrics.projectedNetPositionQty = decStr(projectedNet);
  if (projectedNet.abs().gt(D(policy.maxPositionQty))) {
    violations.push(
      violation(
        'MAX_POSITION_QTY',
        `Projected position ${projectedNet.abs()} exceeds max ${policy.maxPositionQty}`,
        projectedNet.abs().toString(),
        policy.maxPositionQty,
      ),
    );
  }
  const projectedUnderlyingNotional = effectiveNotional.abs();
  metrics.projectedUnderlyingNotional = decStr(projectedUnderlyingNotional);
  if (projectedUnderlyingNotional.gt(D(policy.maxUnderlyingNotional))) {
    violations.push(
      violation(
        'MAX_UNDERLYING_NOTIONAL',
        `Underlying notional ${projectedUnderlyingNotional} exceeds max ${policy.maxUnderlyingNotional}`,
        projectedUnderlyingNotional.toString(),
        policy.maxUnderlyingNotional,
      ),
    );
  }

  // ---- Breaker 6: Open order velocity & self-trade prevention ----
  const workingOrders = openOrders.filter(
    (oo) =>
      oo.instrumentId === intent.instrumentId &&
      oo.status !== 'FILLED' &&
      oo.status !== 'CANCELLED' &&
      oo.status !== 'EXPIRED' &&
      oo.status !== 'BROKER_REJECTED' &&
      oo.status !== 'RISK_REJECTED',
  );
  metrics.workingOrderCount = decStr(String(workingOrders.length));
  if (workingOrders.length >= policy.maxOpenOrdersPerInstrument) {
    violations.push(
      violation(
        'MAX_OPEN_ORDERS',
        `Working orders ${workingOrders.length} >= max ${policy.maxOpenOrdersPerInstrument}`,
        String(workingOrders.length),
        String(policy.maxOpenOrdersPerInstrument),
      ),
    );
  }
  if (limitPrice != null) {
    for (const oo of workingOrders) {
      if (oo.orderType !== 'LIMIT' || oo.limitPrice == null) continue;
      const restingPrice = D(oo.limitPrice);
      if (intent.side === 'BUY' && oo.side === 'SELL' && limitPrice.gte(restingPrice)) {
        violations.push(
          violation(
            'SELF_TRADE',
            `BUY limit ${limitPrice} crosses resting SELL limit ${restingPrice}`,
            limitPrice.toString(),
            restingPrice.toString(),
          ),
        );
        break;
      }
      if (intent.side === 'SELL' && oo.side === 'BUY' && limitPrice.lte(restingPrice)) {
        violations.push(
          violation(
            'SELF_TRADE',
            `SELL limit ${limitPrice} crosses resting BUY limit ${restingPrice}`,
            limitPrice.toString(),
            restingPrice.toString(),
          ),
        );
        break;
      }
    }
  }

  const approved = violations.length === 0;
  return { approved, violations, computedMetrics: metrics };
}

/**
 * Evaluates all basket legs sequentially against a cumulative projected exposure
 * accumulator. If leg k fails, the entire basket is rejected before leg 0 is submitted.
 */
export function evaluateBasketPreTradeRisk(
  legs: PlaceOrderRequest[],
  baseInput: Omit<PreTradeRiskInput, 'intent' | 'openOrders'>,
  workingOrders: OrderRecord[],
): { approved: boolean; violations: RiskViolation[]; perLeg: PreTradeRiskResult[] } {
  const perLeg: PreTradeRiskResult[] = [];
  const allViolations: RiskViolation[] = [];
  let cumulativeNotional = new Decimal(0);
  const cumulativePosition = new Map<string, Decimal>();

  for (const leg of legs) {
    const legPosition = cumulativePosition.get(leg.instrumentId) ?? new Decimal(0);
    const result = evaluatePreTradeRisk({
      ...baseInput,
      intent: leg,
      currentPosition: { netQty: legPosition.toString(), realizedPnl: '0', unrealizedPnl: '0' },
      openOrders: workingOrders,
    });
    const legNotional = D(result.computedMetrics.effectiveNotional ?? '0');
    cumulativeNotional = cumulativeNotional.plus(legNotional);
    const signedQty = leg.side === 'BUY' ? D(leg.quantity) : D(leg.quantity).negated();
    cumulativePosition.set(leg.instrumentId, legPosition.plus(signedQty));

    perLeg.push(result);
    if (!result.approved) {
      allViolations.push(...result.violations);
    }
  }

  if (cumulativeNotional.gt(D(baseInput.policy.maxOrderNotional))) {
    allViolations.push(
      violation(
        'BASKET_CUMULATIVE_NOTIONAL',
        `Basket cumulative notional ${cumulativeNotional} exceeds max ${baseInput.policy.maxOrderNotional}`,
        cumulativeNotional.toString(),
        baseInput.policy.maxOrderNotional,
      ),
    );
  }

  return { approved: allViolations.length === 0, violations: allViolations, perLeg };
}
