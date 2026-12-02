import { z } from 'zod';
import { decimals } from './decimal.ts';
import { uuid, instant } from './scalars.ts';

// --------------------------------------------------------------------------------- enums (05 §4.13)

export const ExchangeSegment = ['NSE', 'BSE', 'NFO', 'MCX', 'NCDEX'] as const;
export const exchangeSegment = z.enum(ExchangeSegment);
export type ExchangeSegment = z.infer<typeof exchangeSegment>;

export const OrderSide = ['BUY', 'SELL'] as const;
export const orderSide = z.enum(OrderSide);
export type OrderSide = z.infer<typeof orderSide>;

export const OrderType = ['LIMIT', 'MARKET', 'SL', 'SL_M'] as const;
export const orderType = z.enum(OrderType);
export type OrderType = z.infer<typeof orderType>;

export const ProductType = ['MIS', 'NRML', 'CNC'] as const;
export const productType = z.enum(ProductType);
export type ProductType = z.infer<typeof productType>;

export const OrderStatus = [
  'CREATED',
  'RISK_APPROVED',
  'RISK_REJECTED',
  'SUBMITTING',
  'OPEN',
  'PARTIAL_FILL',
  'FILLED',
  'CANCEL_PENDING',
  'CANCELLED',
  'BROKER_REJECTED',
  'EXPIRED',
] as const;
export const orderStatus = z.enum(OrderStatus);
export type OrderStatus = z.infer<typeof orderStatus>;

export const KillSwitchScope = ['GLOBAL', 'PRINCIPAL', 'STRATEGY'] as const;
export const killSwitchScope = z.enum(KillSwitchScope);
export type KillSwitchScope = z.infer<typeof killSwitchScope>;

// --------------------------------------------------------------------------------- request schemas

export const placeOrderRequest = z
  .object({
    instrumentId: uuid,
    exchange: exchangeSegment,
    side: orderSide,
    orderType: orderType,
    productType: productType,
    quantity: decimals.price,
    limitPrice: decimals.price.nullable().optional(),
    triggerPrice: decimals.price.nullable().optional(),
    strategyId: z.string().min(1).max(128).optional(),
    referenceLtp: decimals.price,
    clientTag: z.string().min(1).max(128).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.orderType === 'LIMIT' || data.orderType === 'SL') {
      if (data.limitPrice === undefined || data.limitPrice === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'limitPrice is required for LIMIT and SL order types',
          path: ['limitPrice'],
          fatal: true,
        });
      }
    }
    if (data.orderType === 'SL' || data.orderType === 'SL_M') {
      if (data.triggerPrice === undefined || data.triggerPrice === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'triggerPrice is required for SL and SL_M order types',
          path: ['triggerPrice'],
          fatal: true,
        });
      }
    }
  });
export type PlaceOrderRequest = z.infer<typeof placeOrderRequest>;

export const placeBasketOrderRequest = z.object({
  basketId: z.string().min(1).max(128),
  legs: z.array(placeOrderRequest).min(1).max(10),
  atomicRiskCheck: z.boolean().default(true),
});
export type PlaceBasketOrderRequest = z.infer<typeof placeBasketOrderRequest>;

// --------------------------------------------------------------------------------- resource records

export const orderRecord = z.object({
  orderId: uuid,
  parentOrderId: uuid.nullable(),
  principalId: uuid,
  strategyId: z.string().nullable(),
  instrumentId: uuid,
  exchange: exchangeSegment,
  side: orderSide,
  orderType: orderType,
  productType: productType,
  quantity: decimals.price,
  filledQuantity: decimals.price,
  remainingQuantity: decimals.price,
  limitPrice: decimals.price.nullable(),
  triggerPrice: decimals.price.nullable(),
  averageFillPrice: decimals.price.nullable(),
  status: orderStatus,
  idempotencyKey: z.string().min(1).max(128),
  requestFingerprint: z.string().min(1).max(128),
  brokerAdapterId: z.string().min(1).max(64),
  brokerOrderId: z.string().nullable(),
  rejectionCode: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  riskSnapshotJson: z.record(z.string(), z.unknown()),
  version: z.number().int().nonnegative(),
  createdAt: instant,
  updatedAt: instant,
});
export type OrderRecord = z.infer<typeof orderRecord>;

export const fillRecord = z.object({
  fillId: uuid,
  orderId: uuid,
  brokerFillId: z.string().min(1).max(128),
  fillQty: decimals.price,
  fillPrice: decimals.price,
  fillTimestamp: instant,
  rawPayloadHash: z.string().nullable(),
  createdAt: instant,
});
export type FillRecord = z.infer<typeof fillRecord>;

export const positionRecord = z.object({
  principalId: uuid,
  instrumentId: uuid,
  productType: productType,
  netQty: decimals.price,
  buyQty: decimals.price,
  sellQty: decimals.price,
  avgBuyPrice: decimals.price.nullable(),
  avgSellPrice: decimals.price.nullable(),
  realizedPnl: decimals.price,
  updatedAt: instant,
});
export type PositionRecord = z.infer<typeof positionRecord>;

export const riskPolicyConfig = z.object({
  policyId: z.string().min(1).max(128),
  principalId: uuid,
  maxOrderQty: decimals.price,
  maxOrderNotional: decimals.turnover,
  maxPriceDeviationBps: decimals.percent,
  maxPositionQty: decimals.price,
  maxUnderlyingNotional: decimals.turnover,
  maxDailyLoss: decimals.turnover,
  maxOpenOrdersPerInstrument: z.number().int().nonnegative(),
  allowedExchanges: z.array(exchangeSegment).min(1),
  allowMarketOrdersOnDerivatives: z.boolean().default(false),
  createdAt: instant,
  updatedAt: instant,
});
export type RiskPolicyConfig = z.infer<typeof riskPolicyConfig>;

export const riskViolation = z.object({
  rule: z.string().min(1).max(64),
  message: z.string().min(1).max(512),
  severity: z.enum(['HARD', 'SOFT']).default('HARD'),
  observed: decimals.price.nullable(),
  limit: decimals.price.nullable(),
});
export type RiskViolation = z.infer<typeof riskViolation>;

export const riskCheckResult = z.object({
  approved: z.boolean(),
  violations: z.array(riskViolation),
  computedMetrics: z.record(z.string(), decimals.price.nullable()),
});
export type RiskCheckResult = z.infer<typeof riskCheckResult>;

export const killSwitchRecord = z.object({
  killSwitchId: uuid,
  scope: killSwitchScope,
  principalId: uuid.nullable(),
  strategyId: z.string().nullable(),
  engaged: z.boolean(),
  reason: z.string().min(1).max(512),
  engagedAt: instant.nullable(),
  disengagedAt: instant.nullable(),
  createdAt: instant,
  updatedAt: instant,
});
export type KillSwitchRecord = z.infer<typeof killSwitchRecord>;
