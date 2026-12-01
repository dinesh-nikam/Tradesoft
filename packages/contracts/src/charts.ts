import { z } from 'zod';
import {
  assetClass,
  instrumentType,
  qualityStatus,
  renkoDirection,
  renkoPriceSource,
  timeframe,
} from './enums.ts';
import { decimals } from './decimal.ts';
import { uuid } from './scalars.ts';

export const SAVED_VIEW_KINDS = ['CHART', 'RENKO', 'SCANNER', 'RS_MATRIX', 'BREADTH'] as const;
export type SavedViewKind = (typeof SAVED_VIEW_KINDS)[number];
export const savedViewKind = z.enum(SAVED_VIEW_KINDS);

export const chartBar = z.object({
  bucketStart: z.string().datetime(),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  open: decimals.price,
  high: decimals.price,
  low: decimals.price,
  close: decimals.price,
  volume: z.string(),
  isPartial: z.boolean(),
  qualityStatus: qualityStatus,
  revision: z.number().int().nonnegative(),
});
export type ChartBar = z.infer<typeof chartBar>;

export const chartIndicatorPoint = z.object({
  bucketStart: z.string().datetime(),
  value: decimals.indicator.nullable().optional(),
  upper: decimals.price.nullable().optional(),
  middle: decimals.price.nullable().optional(),
  lower: decimals.price.nullable().optional(),
  plusDI: decimals.indicator.nullable().optional(),
  minusDI: decimals.indicator.nullable().optional(),
});
export type ChartIndicatorPoint = z.infer<typeof chartIndicatorPoint>;

export const chartRenkoBrick = z.object({
  seq: z.number().int().positive(),
  bucketStart: z.string().datetime(),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  open: decimals.price,
  high: decimals.price,
  low: decimals.price,
  close: decimals.price,
  direction: renkoDirection,
  isReversal: z.boolean(),
});
export type ChartRenkoBrick = z.infer<typeof chartRenkoBrick>;

export const chartRenkoBundle = z.object({
  brickPct: decimals.percent,
  priceSource: renkoPriceSource,
  reversalBricks: z.number().int().min(1).max(5),
  brickSizeAbs: decimals.price,
  anchorPrice: decimals.price,
  revision: z.number().int().positive(),
  bricks: z.array(chartRenkoBrick),
  truncated: z.boolean(),
});
export type ChartRenkoBundle = z.infer<typeof chartRenkoBundle>;

export const chartStats52w = z.object({
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  high252: decimals.price,
  low252: decimals.price,
  high52w: decimals.price.optional(),
  low52w: decimals.price.optional(),
  close: decimals.price,
  pctFromHigh: decimals.percent,
  pctFromLow: decimals.percent,
  sessionsUsed: z.number().int().positive(),
});
export type ChartStats52w = z.infer<typeof chartStats52w>;

export const chartSnapshot = z.object({
  asOfBucket: z.string().datetime(),
  rsi14: decimals.indicator.nullable().optional(),
  adx14: decimals.indicator.nullable().optional(),
  atr14: decimals.price.nullable().optional(),
  pctFromHigh252: decimals.percent.nullable().optional(),
});
export type ChartSnapshot = z.infer<typeof chartSnapshot>;

export const chartCorporateAction = z.object({
  id: uuid,
  actionType: z.string(),
  exDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cashAmount: decimals.price.nullable().optional(),
  ratioFrom: z.number().nullable().optional(),
  ratioTo: z.number().nullable().optional(),
});
export type ChartCorporateAction = z.infer<typeof chartCorporateAction>;

export const chartBundleResponse = z.object({
  instrument: z.object({
    id: uuid,
    symbol: z.string(),
    name: z.string(),
    exchangeCode: z.string(),
    instrumentType: instrumentType,
    assetClass: assetClass,
    tickSize: decimals.price,
    pricePrecision: z.number().int().nonnegative(),
  }),
  timeframe: timeframe,
  adjustment: z.enum(['ADJUSTED', 'RAW']),
  bars: z.array(chartBar),
  indicators: z.record(z.string(), z.array(chartIndicatorPoint)),
  overlays: z.record(z.string(), z.array(chartIndicatorPoint)).optional(),
  renko: chartRenkoBundle.nullable(),
  statistics52w: chartStats52w.nullable(),
  snapshot: chartSnapshot.nullable(),
  corporateActions: z.array(chartCorporateAction),
  meta: z.object({
    asOf: z.string().datetime(),
    timeframe: timeframe.optional(),
    adjustment: z.enum(['ADJUSTED', 'RAW']).optional(),
    barCount: z.number().int().nonnegative(),
    renkoTruncated: z.boolean(),
    warnings: z.array(z.string()),
  }),
});
export type ChartBundleResponse = z.infer<typeof chartBundleResponse>;

export const savedView = z.object({
  id: uuid,
  ownerUserId: uuid,
  kind: savedViewKind,
  name: z.string().min(1).max(100),
  config: z.record(z.string(), z.unknown()),
  isShared: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SavedView = z.infer<typeof savedView>;
