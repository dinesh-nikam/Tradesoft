import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { TIMEFRAMES } from './enums.ts';
import { decimals } from './decimal.ts';
import { isoDate, uuid } from './scalars.ts';
import { strategySegmentSchema } from './strategy-lifecycle.ts';

// ---------------------------------------------------------------------------
// Strategy specification (04 §8.6)
// ---------------------------------------------------------------------------

export const BACKTEST_STRATEGY_TYPES = [
  'MA_CROSSOVER',
  'RSI_THRESHOLD',
  'PRICE_BREAKOUT',
  'RENKO_DIRECTION',
] as const;
export type BacktestStrategyType = (typeof BACKTEST_STRATEGY_TYPES)[number];

export const BACKTEST_RUN_STATUSES = ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
export type BacktestRunStatus = (typeof BACKTEST_RUN_STATUSES)[number];

export const BACKTEST_EXIT_REASONS = ['SIGNAL', 'STOP_LOSS', 'TARGET', 'MAX_BARS', 'END_OF_DATA'] as const;

const maCrossover = z
  .object({
    type: z.literal('MA_CROSSOVER'),
    maType: z.enum(['SMA', 'EMA']),
    fastPeriod: z.number().int().min(1).max(500),
    slowPeriod: z.number().int().min(2).max(1000),
    direction: z.enum(['BULLISH', 'BEARISH']),
  })
  .refine((v) => v.fastPeriod < v.slowPeriod, {
    message: 'fastPeriod must be shorter than slowPeriod',
    path: ['fastPeriod'],
  });

const rsiThreshold = z.object({
  type: z.literal('RSI_THRESHOLD'),
  period: z.number().int().min(2).max(200),
  threshold: decimals.percent,
  comparator: z.enum(['BELOW', 'ABOVE']),
});

const priceBreakout = z.object({
  type: z.literal('PRICE_BREAKOUT'),
  lookback: z.number().int().min(1).max(500),
  direction: z.enum(['HIGH', 'LOW']),
});

const renkoDirection = z.object({
  type: z.literal('RENKO_DIRECTION'),
  brickPct: decimals.percent,
  reversalBricks: z.number().int().min(1).max(5).optional(),
  direction: z.enum(['UP', 'DOWN']),
});

export const backtestEntryRuleSchema = z.discriminatedUnion('type', [
  maCrossover,
  rsiThreshold,
  priceBreakout,
  renkoDirection,
]);
export type BacktestEntryRule = z.infer<typeof backtestEntryRuleSchema>;

export const backtestExitRuleSchema = z.discriminatedUnion('type', [
  maCrossover,
  rsiThreshold,
  z.object({ type: z.literal('NONE') }),
]);
export type BacktestExitRule = z.infer<typeof backtestExitRuleSchema>;

export const allowedRegimesSchema = z
  .object({
    trend: z.array(z.enum(['TRENDING_UP', 'TRENDING_DOWN', 'MEAN_REVERTING'])).optional(),
    volatility: z.array(z.enum(['LOW_VOL', 'NORMAL_VOL', 'VOLATILITY_EXPANSION'])).optional(),
  })
  .strict();

export const backtestStrategySpecSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_.-]+$/),
    entry: backtestEntryRuleSchema,
    exit: backtestExitRuleSchema,
    stopLossPct: decimals.percent.optional(),
    targetPct: decimals.percent.optional(),
    maxBarsInTrade: z.number().int().min(1).max(5000).optional(),
    allowedRegimes: allowedRegimesSchema.optional(),
  })
  .strict();
export type BacktestStrategySpec = z.infer<typeof backtestStrategySpecSchema>;

export const backtestCostConfigSchema = z
  .object({
    brokerageBps: decimals.percent,
    slippageBps: decimals.percent,
    sttSellBps: decimals.percent,
    exchangeTxnBps: decimals.percent,
    gstPct: decimals.percent,
    stampDutyBuyBps: decimals.percent,
    sebiBps: decimals.percent,
  })
  .partial();
export type BacktestCostConfig = z.infer<typeof backtestCostConfigSchema>;

// ---------------------------------------------------------------------------
// Strategies
// ---------------------------------------------------------------------------

export const backtestStrategySchema = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  description: z.string(),
  spec: backtestStrategySpecSchema,
  specVersion: z.number().int().min(1),
  ownerUserId: uuid.nullable(),
  isShared: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BacktestStrategy = z.infer<typeof backtestStrategySchema>;

export const createBacktestStrategySchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_.-]+$/),
    name: z.string().min(1).max(128),
    description: z.string().max(2048).optional().default(''),
    spec: backtestStrategySpecSchema,
    isShared: z.boolean().optional().default(false),
  })
  .strict();
export type CreateBacktestStrategyInput = z.infer<typeof createBacktestStrategySchema>;

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export const createBacktestRunSchema = z
  .object({
    strategyId: uuid.optional(),
    strategy: backtestStrategySpecSchema.optional(),
    instrumentId: uuid,
    timeframe: z.enum(TIMEFRAMES).default('1D'),
    from: isoDate,
    to: isoDate,
    initialCapital: decimals.price,
    positionSizePct: decimals.percent.optional(),
    costs: backtestCostConfigSchema.optional(),
    segment: strategySegmentSchema.optional(),
    allowShort: z.boolean().optional().default(false),
    executionDelayBars: z.number().int().min(1).max(5).optional().default(1),
  })
  .strict()
  .refine((v) => Boolean(v.strategyId) !== Boolean(v.strategy), {
    message: 'Provide exactly one of strategyId or strategy',
  })
  .refine((v) => v.from <= v.to, { message: '`from` must not be after `to`', path: ['from'] });
export type CreateBacktestRunInput = z.infer<typeof createBacktestRunSchema>;

export const backtestMetricsSchema = z.object({
  tradeCount: z.number().int(),
  winCount: z.number().int(),
  lossCount: z.number().int(),
  winRatePct: z.string(),
  grossProfit: z.string(),
  grossLoss: z.string(),
  profitFactor: z.string().nullable(),
  averageWin: z.string(),
  averageLoss: z.string(),
  riskRewardRatio: z.string().nullable(),
  expectancy: z.string(),
  totalReturnPct: z.string(),
  cagrPct: z.string().nullable(),
  maxDrawdownPct: z.string(),
  exposurePct: z.string(),
  totalCosts: z.string(),
});
export type BacktestMetricsDto = z.infer<typeof backtestMetricsSchema>;

export const backtestTradeSchema = z.object({
  seq: z.number().int().min(1),
  side: z.enum(['LONG', 'SHORT']),
  entryBucketStart: z.string(),
  entrySessionDate: z.string(),
  entryPrice: z.string(),
  exitBucketStart: z.string(),
  exitSessionDate: z.string(),
  exitPrice: z.string(),
  quantity: z.string(),
  grossPnl: z.string(),
  costs: z.string(),
  netPnl: z.string(),
  returnPct: z.string(),
  holdingBars: z.number().int(),
  entryReason: z.string(),
  exitReason: z.enum(BACKTEST_EXIT_REASONS),
});
export type BacktestTradeDto = z.infer<typeof backtestTradeSchema>;

export const backtestRunSchema = z.object({
  id: uuid,
  strategyId: uuid.nullable(),
  strategyCode: z.string(),
  strategySpec: backtestStrategySpecSchema,
  instrument: z.object({
    id: uuid,
    symbol: z.string(),
    name: z.string(),
    exchangeCode: z.string(),
  }),
  timeframe: z.enum(TIMEFRAMES),
  from: z.string(),
  to: z.string(),
  status: z.enum(BACKTEST_RUN_STATUSES),
  engineVersion: z.string(),
  initialCapital: z.string(),
  finalEquity: z.string().nullable(),
  metrics: backtestMetricsSchema.nullable(),
  error: z.unknown().nullable(),
  requestedBy: uuid.nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});
export type BacktestRun = z.infer<typeof backtestRunSchema>;

export const backtestEquityPointSchema = z.object({
  seq: z.number().int().min(1),
  bucketStart: z.string(),
  equity: z.string(),
  cash: z.string(),
  positionValue: z.string(),
  inMarket: z.boolean(),
});
export type BacktestEquityPointDto = z.infer<typeof backtestEquityPointSchema>;

export const backtestRunDetailSchema = z.object({
  run: backtestRunSchema,
  trades: z.array(backtestTradeSchema),
  equityCurve: z.array(backtestEquityPointSchema),
  provenance: z.object({
    engineVersion: z.string(),
    executionDelayBars: z.number().int().min(1),
    biasControls: z.array(z.string()),
  }),
});
export type BacktestRunDetail = z.infer<typeof backtestRunDetailSchema>;

// ---------------------------------------------------------------------------
// Backtest parameter sweep (ADR-022 follow-up, K-3)
// ---------------------------------------------------------------------------

export const BACKTEST_SWEEP_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type BacktestSweepStatus = (typeof BACKTEST_SWEEP_STATUSES)[number];

export const backtestSweepStatusSchema = z.enum(BACKTEST_SWEEP_STATUSES);

/**
 * One dimension of a parameter grid. `start`, `end` and `step` are decimal
 * strings to avoid floating-point drift; the engine expands them deterministically
 * (BT-4: reproducible ordering, no floating point).
 */
export const sweepDimensionSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_.-]+$/),
    path: z
      .string()
      .min(1)
      .max(200)
      .describe('JSON Pointer into the request body (e.g. "/strategy/entry/fastPeriod")'),
    start: decimals.percent,
    end: decimals.percent,
    step: decimals.percent,
  })
  .strict()
  .refine((v) => {
    const start = new Decimal(v.start);
    const end = new Decimal(v.end);
    const step = new Decimal(v.step);
    return step.isPositive() && end.greaterThanOrEqualTo(start);
  }, 'step must be positive and end must be >= start');
export type SweepDimension = z.infer<typeof sweepDimensionSchema>;

export const createBacktestSweepSchema = z
  .object({
    strategyId: uuid.nullable(),
    strategy: backtestStrategySpecSchema.optional(),
    instrumentId: uuid,
    timeframe: z.enum(TIMEFRAMES).default('1D'),
    from: isoDate,
    to: isoDate,
    initialCapital: decimals.price,
    positionSizePct: decimals.percent.optional(),
    costs: backtestCostConfigSchema.optional(),
    segment: strategySegmentSchema.optional(),
    allowShort: z.boolean().optional().default(false),
    executionDelayBars: z.number().int().min(1).max(5).optional().default(1),
    dimensions: z.array(sweepDimensionSchema).min(1).max(8),
    maxCombinations: z.number().int().min(1).max(500).default(500),
  })
  .strict()
  .refine((v) => Boolean(v.strategyId) !== Boolean(v.strategy), {
    message: 'Provide exactly one of strategyId or strategy',
    path: ['strategyId'],
  })
  .refine((v) => v.from <= v.to, { message: '`from` must not be after `to`', path: ['from'] });
export type CreateBacktestSweepRequest = z.infer<typeof createBacktestSweepSchema>;

export const backtestSweepSummarySchema = z.object({
  sweepId: uuid,
  status: backtestSweepStatusSchema,
  totalRuns: z.number().int().min(0),
  completedRuns: z.number().int().min(0),
  failedRuns: z.number().int().min(0),
  cancelledRuns: z.number().int().min(0),
  bestTotalReturnPct: z.string().nullable(),
  worstTotalReturnPct: z.string().nullable(),
  bestMaxDrawdownPct: z.string().nullable(),
  averageTotalReturnPct: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});
export type BacktestSweepStatusDto = z.infer<typeof backtestSweepSummarySchema>;

export const backtestSweepResultSchema = z.object({
  sweepId: uuid,
  combinationIndex: z.number().int().min(0),
  status: backtestSweepStatusSchema,
  runId: uuid.nullable(),
  parameters: z.record(z.string(), z.string()),
  metrics: backtestMetricsSchema.nullable(),
  error: z.unknown().nullable(),
});
export type BacktestSweepResult = z.infer<typeof backtestSweepResultSchema>;

export const backtestSweepResultListSchema = z.object({
  data: z.array(backtestSweepResultSchema),
  page: z.object({
    limit: z.number().int().positive(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
  }),
});
export type BacktestSweepResultList = z.infer<typeof backtestSweepResultListSchema>;

export const cancelBacktestSweepSchema = z.object({});
export type CancelBacktestSweepRequest = z.infer<typeof cancelBacktestSweepSchema>;
