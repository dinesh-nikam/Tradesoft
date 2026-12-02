import { z } from 'zod';
import { decimals } from './decimal.ts';
import { uuid, instant, isoDate } from './scalars.ts';

export const STRATEGY_LIFECYCLE_STAGES = [
  'RESEARCH_DRAFT',
  'WFO_VERIFIED',
  'SHADOW_LIVE',
  'CANARY_LIVE',
  'PRODUCTION_LIVE',
  'PAUSED_DRAWDOWN_LOCK',
  'RETIRED',
] as const;
export const strategyLifecycleStageSchema = z.enum(STRATEGY_LIFECYCLE_STAGES);
export type StrategyLifecycleStage = z.infer<typeof strategyLifecycleStageSchema>;

export const STRATEGY_SEGMENTS = [
  'NSE_EQUITY_DELIVERY',
  'BSE_EQUITY_DELIVERY',
  'NSE_EQUITY_INTRADAY',
  'BSE_EQUITY_INTRADAY',
  'NFO_FUTURES',
  'NFO_OPTIONS',
  'MCX_FUTURES',
  'MCX_OPTIONS',
] as const;
export const strategySegmentSchema = z.enum(STRATEGY_SEGMENTS);
export type StrategySegment = z.infer<typeof strategySegmentSchema>;

export const strategyDeploymentSchema = z.object({
  id: uuid,
  strategyCode: z.string().min(1).max(64),
  strategyName: z.string().min(1).max(128),
  instrumentId: uuid,
  segment: strategySegmentSchema,
  stage: strategyLifecycleStageSchema,
  capitalMultiplier: decimals.percent,
  maxAllocationInr: decimals.turnover,
  expectedMaxDrawdownPct: decimals.percent,
  currentDrawdownPct: decimals.percent,
  oosNetSharpe: decimals.ratio.nullable(),
  oosProfitFactor: decimals.ratio.nullable(),
  dsrPValue: decimals.percentile.nullable(),
  oosTrades: z.number().int().nonnegative(),
  shadowTrades: z.number().int().nonnegative(),
  shadowTradingDays: z.number().int().nonnegative(),
  shadowSlippageRatio: decimals.ratio.nullable(),
  signalParityPct: decimals.percent.nullable(),
  canaryTrades: z.number().int().nonnegative(),
  rolling10SlippageRatio: decimals.ratio.nullable(),
  rolling10WinRatePct: decimals.percent.nullable(),
  assumedSlippageBps: decimals.percent,
  algoId: z.string().min(1).max(64),
  correlationGroup: z.string().min(1).max(64),
  lastTransitionReason: z.string().nullable(),
  updatedAt: instant,
  createdAt: instant,
});
export type StrategyDeploymentRecord = z.infer<typeof strategyDeploymentSchema>;

export const promoteStrategyRequestSchema = z.object({
  targetStage: strategyLifecycleStageSchema,
  reason: z.string().min(3).max(512),
});
export type PromoteStrategyRequest = z.infer<typeof promoteStrategyRequestSchema>;

export const tradeAttributionRecordSchema = z.object({
  id: uuid,
  sessionDate: isoDate,
  strategyCode: z.string().min(1).max(64),
  deploymentId: uuid.nullable(),
  instrumentId: uuid,
  symbol: z.string(),
  segment: strategySegmentSchema,
  side: z.enum(['BUY', 'SELL']),
  quantity: decimals.price,
  arrivalPrice: decimals.price,
  fillPrice: decimals.price,
  exitPrice: decimals.price,
  grossAlpha: decimals.turnover,
  implementationShortfall: decimals.turnover,
  stt: decimals.turnover,
  exchangeTxn: decimals.turnover,
  sebi: decimals.turnover,
  stampDuty: decimals.turnover,
  gst: decimals.turnover,
  brokerage: decimals.turnover,
  statutoryFriction: decimals.turnover,
  netRealizedAlpha: decimals.turnover,
  createdAt: instant,
});
export type TradeAttributionRecord = z.infer<typeof tradeAttributionRecordSchema>;

export const dailyAttributionSummarySchema = z.object({
  sessionDate: isoDate,
  tradeCount: z.number().int().nonnegative(),
  grossAlpha: decimals.turnover,
  implementationShortfall: decimals.turnover,
  statutoryFriction: decimals.turnover,
  netRealizedAlpha: decimals.turnover,
});
export type DailyAttributionSummary = z.infer<typeof dailyAttributionSummarySchema>;

export const strategyGraduationFunnelResponseSchema = z.object({
  deployments: z.array(strategyDeploymentSchema),
  dailyAttribution: z.array(dailyAttributionSummarySchema),
  recentAttributions: z.array(tradeAttributionRecordSchema),
  stageCounts: z.record(z.string(), z.number().int().nonnegative()),
});
export type StrategyGraduationFunnelResponse = z.infer<typeof strategyGraduationFunnelResponseSchema>;
