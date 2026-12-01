import { z } from 'zod';
import { decimals } from './decimal.ts';
import { uuid } from './scalars.ts';

export const PIVOT_METHODS = ['CLASSIC', 'FIBONACCI', 'CAMARILLA'] as const;
export const pivotMethod = z.enum(PIVOT_METHODS);
export type PivotMethod = z.infer<typeof pivotMethod>;

export const swingKind = z.enum(['SUPPORT', 'RESISTANCE']);
export const tradeBias = z.enum(['LONG', 'SHORT', 'NEUTRAL']);
export const tradeDirection = z.enum(['LONG', 'SHORT']);

export const pivotSetSchema = z.object({
  method: pivotMethod,
  pivot: decimals.price,
  r1: decimals.price,
  r2: decimals.price,
  r3: decimals.price,
  s1: decimals.price,
  s2: decimals.price,
  s3: decimals.price,
});
export type PivotSetDto = z.infer<typeof pivotSetSchema>;

export const swingZoneSchema = z.object({
  kind: swingKind,
  price: decimals.price,
  low: decimals.price,
  high: decimals.price,
  touches: z.number().int().positive(),
  lastSessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type SwingZoneDto = z.infer<typeof swingZoneSchema>;

export const positionSizePlanSchema = z.object({
  direction: tradeDirection,
  units: z.number().int().nonnegative(),
  notional: decimals.price,
  riskAmount: decimals.price,
  stopDistance: decimals.price,
  targetDistance: decimals.price.nullable(),
  rewardRiskRatio: decimals.ratio.nullable(),
});
export type PositionSizePlanDto = z.infer<typeof positionSizePlanSchema>;

export const levelsPlanSchema = z.object({
  instrumentId: uuid,
  symbol: z.string(),
  timeframe: z.string(),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  close: decimals.price,
  atr: decimals.price.nullable(),
  atrMultiple: decimals.ratio,
  pivots: z.array(pivotSetSchema),
  support: z.array(swingZoneSchema),
  resistance: z.array(swingZoneSchema),
  bias: tradeBias,
  sizePlan: positionSizePlanSchema.nullable(),
  notes: z.array(z.string()),
});
export type LevelsPlanDto = z.infer<typeof levelsPlanSchema>;

/** Query of `GET /api/v1/instruments/:instrumentId/levels` after coercion. */
export const levelsQuerySchema = z.object({
  timeframe: z.string().optional(),
  lookback: z.coerce.number().int().min(20).max(400).default(200),
  methods: z
    .string()
    .default(PIVOT_METHODS.join(','))
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim().toUpperCase())
        .filter(Boolean),
    )
    .pipe(
      z
        .array(pivotMethod)
        .min(1, 'At least one pivot method is required')
        .refine((list) => new Set(list).size === list.length, 'Pivot methods must be unique'),
    ),
  swingLookback: z.coerce.number().int().min(1).max(5).default(2),
  zoneTolerancePct: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .default('0.5'),
  maxZones: z.coerce.number().int().min(1).max(5).default(3),
  capital: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .optional(),
  riskPct: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .optional(),
  atrMultiple: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .default('1.5'),
  targetMultiple: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .default('2'),
  lotSize: z.coerce.number().int().min(1).max(100_000).default(1),
});
export type LevelsQuery = z.infer<typeof levelsQuerySchema>;
