import { z } from 'zod';
import { decimals } from './decimal.ts';
import { isoDate, uuid } from './scalars.ts';
import { timeframe } from './enums.ts';

/**
 * Single breadth observation point (05 §12.5).
 */
export const breadthPoint = z.object({
  sessionDate: isoDate,
  totalMembers: z.number().int().nonnegative(),
  eligibleMembers: z.number().int().nonnegative(),
  positiveBricks: z.number().int().nonnegative(),
  negativeBricks: z.number().int().nonnegative(),
  unchangedBricks: z.number().int().nonnegative(),
  positivePct: decimals.percent,
  sma5PositivePct: decimals.percent.nullable(),
});
export type BreadthPoint = z.infer<typeof breadthPoint>;

/**
 * Historical breadth series response (05 §12.5).
 */
export const breadthResponse = z.object({
  group: z.object({
    id: uuid,
    code: z.string(),
    name: z.string(),
  }),
  timeframe: timeframe,
  brickPct: decimals.percent,
  points: z.array(breadthPoint),
  page: z.object({
    limit: z.number().int(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
  }),
  meta: z.object({
    computedAt: z.string().datetime(),
    isStale: z.boolean(),
  }),
});
export type BreadthResponse = z.infer<typeof breadthResponse>;

/**
 * Latest breadth item per group for dashboards and sector overviews (05 §11.7).
 */
export const breadthLatestItem = z.object({
  groupId: uuid,
  groupCode: z.string(),
  groupName: z.string(),
  groupType: z.string(),
  sessionDate: isoDate,
  totalMembers: z.number().int().nonnegative(),
  eligibleMembers: z.number().int().nonnegative(),
  positiveBricks: z.number().int().nonnegative(),
  negativeBricks: z.number().int().nonnegative(),
  unchangedBricks: z.number().int().nonnegative(),
  positivePct: decimals.percent,
  sma5PositivePct: decimals.percent.nullable(),
});
export type BreadthLatestItem = z.infer<typeof breadthLatestItem>;

export const breadthLatestResponse = z.object({
  asOfDate: isoDate,
  timeframe: timeframe,
  brickPct: decimals.percent,
  items: z.array(breadthLatestItem),
});
export type BreadthLatestResponse = z.infer<typeof breadthLatestResponse>;

/**
 * Sector performance item for sectors view and dashboard (08 Phase 10, 05 §11.9).
 */
export const sectorPerformanceItem = z.object({
  sectorCode: z.string(),
  sectorName: z.string(),
  advanceDeclineRatio: decimals.ratio.nullable(),
  averageChangePct: decimals.percent.nullable(),
  positiveBreadthPct: decimals.percent.nullable(),
});
export type SectorPerformanceItem = z.infer<typeof sectorPerformanceItem>;

export const sectorPerformanceResponse = z.object({
  asOfDate: isoDate,
  items: z.array(sectorPerformanceItem),
});
export type SectorPerformanceResponse = z.infer<typeof sectorPerformanceResponse>;
