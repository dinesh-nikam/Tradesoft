import { z } from 'zod';
import { decimals, decimalString } from './decimal.ts';
import { isoDate, uuid } from './scalars.ts';

export const rsPriceMode = z.enum(['ADJUSTED', 'RAW']);
export type RSPriceMode = z.infer<typeof rsPriceMode>;

export const rsTrend = z.enum(['UP', 'DOWN', 'FLAT']);
export type RSTrend = z.infer<typeof rsTrend>;

export const RS_SUPPORTED_WINDOWS = [21, 63, 126, 252] as const;

export const rsWindow = z.union([z.literal(21), z.literal(63), z.literal(126), z.literal(252)]);
export type RSWindow = z.infer<typeof rsWindow>;

export const rsSlope = decimalString(18, 8);
export type RSSlope = z.infer<typeof rsSlope>;

export const rsScore = decimalString(18, 6);
export type RSScore = z.infer<typeof rsScore>;

export const rsPercentile = decimals.percentile;
export type RSPercentile = z.infer<typeof rsPercentile>;

/**
 * Query schema for GET /api/v1/rs/matrix (05 §12.6).
 */
export const rsMatrixQuery = z.object({
  groupId: uuid,
  baseInstrumentId: uuid,
  windows: z
    .union([
      z.array(rsWindow),
      z.string().transform((val) => {
        if (!val.trim()) return [21, 63, 126, 252] as RSWindow[];
        return val.split(',').map((w) => parseInt(w.trim(), 10)) as RSWindow[];
      }),
    ])
    .optional()
    .default([21, 63, 126, 252])
    .pipe(z.array(rsWindow).min(1)),
  asOf: isoDate.optional(),
  priceMode: rsPriceMode.default('ADJUSTED'),
  sortWindow: rsWindow.optional(),
  includeAllTrends: z.coerce.boolean().optional().default(false),
});
export type RSMatrixQuery = z.infer<typeof rsMatrixQuery>;

/**
 * Single member row in the RS Matrix (05 §12.6, 04 §7.9).
 */
export const rsMatrixRow = z.object({
  instrumentId: uuid,
  symbol: z.string(),
  name: z.string(),
  sectorCode: z.string().nullable(),
  close: z.string(),
  scores: z.record(z.string(), z.string().nullable()),
  ranks: z.record(z.string(), z.number().int().positive().nullable()),
  percentiles: z.record(z.string(), z.string().nullable()),
  slopes: z.record(z.string(), z.string().nullable()),
  trend: rsTrend.nullable(),
  isLeader: z.boolean(),
  isLaggard: z.boolean(),
  insufficientHistory: z.boolean(),
});
export type RSMatrixRow = z.infer<typeof rsMatrixRow>;

/**
 * Data quality finding reported when price discontinuity is detected (04 §7.2, E11.3).
 */
export const rsMatrixFinding = z.object({
  instrumentId: uuid,
  symbol: z.string(),
  code: z.string(),
  message: z.string(),
});
export type RSMatrixFinding = z.infer<typeof rsMatrixFinding>;

/**
 * Response schema for GET /api/v1/rs/matrix (05 §12.6).
 */
export const rsMatrixResponse = z.object({
  group: z.object({
    id: uuid,
    code: z.string(),
    name: z.string().optional(),
  }),
  base: z.object({
    id: uuid,
    symbol: z.string(),
    name: z.string().optional(),
  }),
  asOfDate: isoDate,
  methodologyVersion: z.string(),
  priceMode: rsPriceMode,
  memberCount: z.number().int().nonnegative(),
  scoredCount: z.number().int().nonnegative(),
  windows: z.array(rsWindow),
  sortWindow: rsWindow,
  rows: z.array(rsMatrixRow),
  meta: z.object({
    computedAt: z.string().datetime(),
    leaderCount: z.number().int().nonnegative(),
    laggardCount: z.number().int().nonnegative(),
    isStale: z.boolean(),
    missingWindows: z.array(rsWindow),
    findings: z.array(rsMatrixFinding).optional(),
    rowTrends: z.record(z.string(), z.record(z.string(), rsTrend.nullable())).optional(),
  }),
});
export type RSMatrixResponse = z.infer<typeof rsMatrixResponse>;
