import { z } from 'zod';
import { renkoDirection, renkoPriceSource, timeframe } from './enums.ts';
import { decimals } from './decimal.ts';
import { uuid } from './scalars.ts';

export const renkoBrick = z.object({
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
export type RenkoBrick = z.infer<typeof renkoBrick>;

export const renkoBrickSet = z.object({
  id: uuid,
  instrumentId: uuid,
  sourceTimeframe: timeframe,
  brickPct: decimals.percent,
  priceSource: renkoPriceSource,
  reversalBricks: z.number().int().min(1).max(5),
  brickSizeAbs: decimals.price,
  anchorPrice: decimals.price,
  anchorBucket: z.string().datetime(),
  revision: z.number().int().positive(),
  brickCount: z.number().int().nonnegative(),
  lastBrickClose: decimals.price.nullable(),
  lastBrickAt: z.string().datetime().nullable(),
  computedAt: z.string().datetime().nullable(),
});
export type RenkoBrickSet = z.infer<typeof renkoBrickSet>;
