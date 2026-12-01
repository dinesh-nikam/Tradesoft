import { z } from 'zod';

// Database values, unchanged on the wire (05 §4.5). Sources: 02 §5 check constraints, 01 §3.
export const TIMEFRAMES = ['15m', '60m', '75m', '120m', '240m', '1D', '1W', '1M', '3M', '1Y'] as const;
export const timeframe = z.enum(TIMEFRAMES);
export type Timeframe = z.infer<typeof timeframe>;

export const IMPORT_BATCH_STATUSES = [
  'RECEIVED',
  'VALIDATING',
  'VALIDATED',
  'PROCESSING',
  'COMPLETED',
  'VALIDATION_FAILED',
  'PROCESSING_FAILED',
  'RECONCILIATION_FAILED',
] as const;
export const importBatchStatus = z.enum(IMPORT_BATCH_STATUSES);
export type ImportBatchStatus = z.infer<typeof importBatchStatus>;

export const JOB_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'DEAD_LETTER', 'CANCELLED'] as const;
export const jobStatus = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof jobStatus>;

export const SCANNER_RUN_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export const scannerRunStatus = z.enum(SCANNER_RUN_STATUSES);
export type ScannerRunStatus = z.infer<typeof scannerRunStatus>;

export const USER_STATUSES = [
  'PENDING_VERIFICATION',
  'ACTIVE',
  'LOCKED',
  'SUSPENDED',
  'DEACTIVATED',
] as const;
export const userStatus = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof userStatus>;

export const INSTRUMENT_STATUSES = ['ACTIVE', 'SUSPENDED', 'DELISTED'] as const;
export const instrumentStatus = z.enum(INSTRUMENT_STATUSES);
export type InstrumentStatus = z.infer<typeof instrumentStatus>;

export const INSTRUMENT_TYPES = [
  'EQUITY',
  'INDEX',
  'FUTURE',
  'OPTION',
  'ETF',
  'BOND',
  'CURRENCY',
  'FUND',
] as const;
export const instrumentType = z.enum(INSTRUMENT_TYPES);
export type InstrumentType = z.infer<typeof instrumentType>;

export const ASSET_CLASSES = ['EQUITY', 'COMMODITY', 'FX', 'FIXED_INCOME', 'RATE'] as const;
export const assetClass = z.enum(ASSET_CLASSES);
export type AssetClass = z.infer<typeof assetClass>;

export const BAR_QUALITY_STATUSES = ['VALIDATED', 'CORRECTED', 'QUARANTINED'] as const;
export const barQualityStatus = z.enum(BAR_QUALITY_STATUSES);
export type BarQualityStatus = z.infer<typeof barQualityStatus>;
export const qualityStatus = barQualityStatus;
export type QualityStatus = BarQualityStatus;

// Chart indicator overlay identifiers (05 §12.3.1)
export const CHART_OVERLAYS = [
  'SMA_20',
  'SMA_50',
  'SMA_200',
  'EMA_20',
  'EMA_50',
  'BB_20_2',
  'RSI_14',
  'ADX_14',
  'DMI_14',
  'DMI_PLUS_14',
  'DMI_MINUS_14',
  'AVG_VOLUME_5',
  'AVG_VOLUME_10',
  'AVG_VOLUME_20',
  'AVG_VOLUME_50',
] as const;
export const chartOverlay = z.enum(CHART_OVERLAYS);
export type ChartOverlay = z.infer<typeof chartOverlay>;

// Volume spike reference periods (04 §8.3)
export const VOLUME_SPIKE_REFERENCES = ['AVG_5', 'AVG_10', 'AVG_20', 'AVG_50', 'PREV'] as const;
export const volumeSpikeReference = z.enum(VOLUME_SPIKE_REFERENCES);
export type VolumeSpikeReference = z.infer<typeof volumeSpikeReference>;

// Renko constants and enums (04 §5.1, 02 §5.4, 05 §12.4)
export const RENKO_BRICK_PERCENTAGES = [0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5] as const;
export const renkoBrickPercentage = z.union([
  z.literal(0.1),
  z.literal(0.15),
  z.literal(0.25),
  z.literal(0.5),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(5),
]);
export type RenkoBrickPercentage = z.infer<typeof renkoBrickPercentage>;

export const RENKO_PRICE_SOURCES = ['CLOSE', 'HIGH_LOW'] as const;
export const renkoPriceSource = z.enum(RENKO_PRICE_SOURCES);
export type RenkoPriceSource = z.infer<typeof renkoPriceSource>;

export const RENKO_DIRECTIONS = ['UP', 'DOWN'] as const;
export const renkoDirection = z.enum(RENKO_DIRECTIONS);
export type RenkoDirection = z.infer<typeof renkoDirection>;
