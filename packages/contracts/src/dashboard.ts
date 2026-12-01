import { z } from 'zod';
import { decimals, int64String } from './decimal.ts';
import { isoDate, uuid } from './scalars.ts';

export const dashboardBenchmark = z.object({
  instrumentId: uuid,
  symbol: z.string(),
  close: decimals.price,
  change: decimals.price.nullable(),
  changePct: decimals.percent.nullable(),
  high52w: decimals.price.nullable(),
  low52w: decimals.price.nullable(),
  turnover: decimals.turnover.nullable(),
});
export type DashboardBenchmark = z.infer<typeof dashboardBenchmark>;

export const dashboardSector = z.object({
  sectorCode: z.string(),
  sectorName: z.string(),
  advanceDeclineRatio: decimals.ratio.nullable(),
  averageChangePct: decimals.percent.nullable(),
  positiveBreadthPct: decimals.percent.nullable(),
});
export type DashboardSector = z.infer<typeof dashboardSector>;

export const dashboardMover = z.object({
  instrumentId: uuid,
  symbol: z.string(),
  name: z.string(),
  close: decimals.price,
  changePct: decimals.percent.nullable(),
  volume: int64String,
  avgVolume20: decimals.indicator.nullable(),
  volumeSpikeRatio: decimals.ratio.nullable(),
  near52wHigh: z.boolean(),
});
export type DashboardMover = z.infer<typeof dashboardMover>;

export const dashboardResponse = z.object({
  asOfDate: isoDate,
  exchange: z.string(),
  freshness: z.object({
    isComplete: z.boolean(),
    lastBatchCompletedAt: z.string().datetime().nullable(),
    computedAt: z.string().datetime().nullable().optional(),
  }),
  counts: z
    .object({
      instruments: z.number().int().nonnegative(),
      activeInstruments: z.number().int().nonnegative(),
      exchanges: z.number().int().nonnegative(),
    })
    .optional(),
  benchmarks: z.array(dashboardBenchmark),
  sectorPerformance: z.array(dashboardSector),
  topGainers: z.array(dashboardMover),
  topLosers: z.array(dashboardMover),
  topVolume: z.array(dashboardMover).optional(),
  breadthSummary: z
    .object({
      groupCode: z.string(),
      brickPct: decimals.percent,
      positivePct: decimals.percent,
      sma5PositivePct: decimals.percent.nullable(),
    })
    .nullable(),
});
export type DashboardResponse = z.infer<typeof dashboardResponse>;

export const dashboardFreshnessItem = z.object({
  exchange: z.string(),
  timeframe: z.string(),
  latestBucket: z.string().datetime().nullable(),
  isComplete: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type DashboardFreshnessItem = z.infer<typeof dashboardFreshnessItem>;

export const dashboardFreshnessResponse = z.object({
  asOf: z.string().datetime(),
  freshness: z.array(dashboardFreshnessItem),
});
export type DashboardFreshnessResponse = z.infer<typeof dashboardFreshnessResponse>;
