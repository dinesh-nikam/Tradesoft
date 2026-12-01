import { z } from 'zod';
import { INSTRUMENT_STATUSES, INSTRUMENT_TYPES } from './enums.ts';
import { uuid } from './scalars.ts';

export const dynamicGroupPredicate = z.discriminatedUnion('type', [
  z.object({ type: z.literal('EXCHANGE'), exchange: z.string().trim().min(1) }),
  z.object({ type: z.literal('SECTOR'), sectorCode: z.string().trim().min(1) }),
  z.object({ type: z.literal('INDEX'), indexSymbol: z.string().trim().min(1) }),
  z.object({ type: z.literal('INSTRUMENT_TYPE'), instrumentType: z.enum(INSTRUMENT_TYPES) }),
  z.object({ type: z.literal('STATUS'), status: z.enum(INSTRUMENT_STATUSES) }),
  z.object({ type: z.literal('SYMBOL_IN'), symbols: z.array(z.string().trim().min(1)).min(1).max(500) }),
  z.object({ type: z.literal('SYMBOL_PREFIX'), prefix: z.string().trim().min(1).max(20) }),
]);
export type DynamicGroupPredicate = z.infer<typeof dynamicGroupPredicate>;

export const dynamicGroupRule = z.object({
  combinator: z.enum(['AND', 'OR']).default('AND'),
  predicates: z.array(dynamicGroupPredicate).min(1).max(25),
});
export type DynamicGroupRule = z.infer<typeof dynamicGroupRule>;

export const resolveGroupResponse = z.object({
  asOf: z.string(),
  count: z.number().int().nonnegative(),
  instrumentIds: z.array(uuid),
});
export type ResolveGroupResponse = z.infer<typeof resolveGroupResponse>;
