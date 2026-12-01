import { z } from 'zod';
import { decimals } from './decimal.ts';

export const tradeSide = z.enum(['BUY', 'SELL']);
export type TradeSide = z.infer<typeof tradeSide>;

export const completedTradeSide = z.enum(['LONG', 'SHORT']);

export const tradeImportBatchStatus = z.enum([
  'RECEIVED',
  'VALIDATING',
  'VALIDATED',
  'PROCESSING',
  'COMPLETED',
  'VALIDATION_FAILED',
  'PROCESSING_FAILED',
  'RECONCILIATION_FAILED',
]);

export const normalizedTradeLegInput = z.object({
  instrumentSymbol: z.string().min(1).max(32),
  side: tradeSide,
  quantity: decimals.price,
  price: decimals.price,
  tradeTimestamp: z.string().datetime(),
  brokerage: decimals.price.optional(),
  taxes: decimals.price.optional(),
  otherCharges: decimals.price.optional(),
  setupCode: z.string().max(64).optional(),
  notes: z.string().max(500).optional(),
});
export type NormalizedTradeLegInput = z.infer<typeof normalizedTradeLegInput>;

export const csvImportRequest = z.object({
  filename: z.string().min(1).max(255),
  csvContent: z.string().min(1),
  brokerHint: z.string().max(64).optional(),
});
export type CsvImportRequest = z.infer<typeof csvImportRequest>;

export const importBatchSummary = z.object({
  id: z.string().uuid(),
  status: tradeImportBatchStatus,
  totalRows: z.number().int().nonnegative(),
  acceptedRows: z.number().int().nonnegative(),
  rejectedRows: z.number().int().nonnegative(),
  matchedTrades: z.number().int().nonnegative(),
  unmatchedRows: z.number().int().nonnegative(),
  receivedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});
export type ImportBatchSummary = z.infer<typeof importBatchSummary>;

export const completedTrade = z.object({
  id: z.string().uuid(),
  instrumentSymbol: z.string(),
  side: completedTradeSide,
  quantity: decimals.price,
  entryPrice: decimals.price,
  exitPrice: decimals.price,
  entryTimestamp: z.string().datetime(),
  exitTimestamp: z.string().datetime(),
  holdingMinutes: z.number().int().nullable(),
  grossPnl: decimals.price,
  charges: decimals.price,
  netPnl: decimals.price,
  rMultiple: decimals.indicator.nullable(),
  setupCode: z.string().nullable(),
});
export type CompletedTrade = z.infer<typeof completedTrade>;

export const edgeAuditReport = z.object({
  tradeCount: z.number().int().nonnegative(),
  winCount: z.number().int().nonnegative(),
  lossCount: z.number().int().nonnegative(),
  winRate: decimals.percent.nullable(),
  avgWin: decimals.price.nullable(),
  avgLoss: decimals.price.nullable(),
  expectancy: decimals.price.nullable(),
  profitFactor: decimals.ratio.nullable(),
  payoffRatio: decimals.ratio.nullable(),
  maxDrawdown: decimals.price.nullable(),
  avgR: decimals.indicator.nullable(),
  consecutiveLosses: z.number().int().nonnegative().nullable(),
  recoveryFactor: decimals.ratio.nullable(),
  confidenceLevel: z.enum(['LOW', 'MODERATE', 'HIGH']),
  calculationVersion: z.string(),
  computedAt: z.string().datetime(),
});
export type EdgeAuditReport = z.infer<typeof edgeAuditReport>;
