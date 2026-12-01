import { z } from 'zod';
import { decimals } from './decimal.ts';
import { isoDate, uuid } from './scalars.ts';

export const zigzagPivot = z.object({
  index: z.number().int().nonnegative(),
  date: isoDate,
  price: decimals.price,
  type: z.enum(['HIGH', 'LOW']),
  provisional: z.boolean(),
});
export type ZigzagPivot = z.infer<typeof zigzagPivot>;

export const fibonacciLevel = z.object({
  ratio: decimals.ratio,
  price: decimals.price,
});
export type FibonacciLevel = z.infer<typeof fibonacciLevel>;

export const zigzagResponse = z.object({
  instrumentId: uuid,
  timeframe: z.string(),
  thresholdPct: decimals.percent,
  pivots: z.array(zigzagPivot),
  currentLevels: z.array(fibonacciLevel),
  truncated: z.boolean(),
});
export type ZigzagResponse = z.infer<typeof zigzagResponse>;
