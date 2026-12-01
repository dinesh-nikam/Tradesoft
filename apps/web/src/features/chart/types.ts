import type { ChartOverlay } from '@tradesoft/contracts';

export interface ChartBarData {
  bucketStart: string;
  sessionDate: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  turnover?: string | null;
  isPartial: boolean;
  qualityStatus: string;
  revision?: number;
}

export interface RenkoBrickData {
  seq: number;
  bucketStart: string;
  sessionDate: string;
  open: string;
  high: string;
  low: string;
  close: string;
  direction: 'UP' | 'DOWN';
  isReversal: boolean;
}

export interface RenkoBundleData {
  brickPct: string;
  priceSource: string;
  reversalBricks: number;
  brickSizeAbs: string;
  anchorPrice: string;
  revision: number;
  bricks: RenkoBrickData[];
  truncated: boolean;
}

export interface Statistics52wData {
  asOfDate: string;
  high252: string;
  low252: string;
  high52w?: string;
  low52w?: string;
  close: string;
  pctFromHigh: string;
  pctFromLow: string;
  sessionsUsed: number;
}

export interface SnapshotData {
  asOfBucket?: string;
  rsi14?: string | null;
  adx14?: string | null;
  atr14?: string | null;
  pctFromHigh252?: string | null;
}

export interface CorporateActionData {
  id: string;
  actionType: string;
  exDate: string;
  cashAmount?: string | null;
  ratioFrom?: number | null;
  ratioTo?: number | null;
}

export interface ChartBundleResponse {
  instrument: {
    id: string;
    symbol: string;
    name: string;
    exchangeCode: string;
    instrumentType: string;
    assetClass: string;
    tickSize: string;
    pricePrecision: number;
  };
  timeframe: string;
  adjustment: 'RAW' | 'ADJUSTED';
  bars: ChartBarData[];
  indicators: Record<
    string,
    Array<{
      bucketStart: string;
      value: string | null;
      upper?: string | null;
      middle?: string | null;
      lower?: string | null;
    }>
  >;
  overlays?: Record<string, unknown>;
  renko: RenkoBundleData | null;
  statistics52w: Statistics52wData | null;
  snapshot: SnapshotData | null;
  corporateActions: CorporateActionData[];
  meta: {
    asOf: string;
    barCount: number;
    timeframe?: string;
    adjustment?: string;
    renkoTruncated?: boolean;
    warnings: string[];
  };
}

export interface SavedView {
  id: string;
  ownerUserId: string;
  kind: 'CHART' | 'SCANNER' | 'BREADTH' | 'MATRIX';
  name: string;
  config: {
    timeframe?: string;
    adjustment?: 'RAW' | 'ADJUSTED';
    indicators?: ChartOverlay[];
    mode?: 'CANDLE' | 'RENKO';
    renko?: {
      brickPct?: string;
      priceSource?: 'CLOSE' | 'HIGH_LOW';
      reversalBricks?: number;
    };
  };
  isShared: boolean;
  createdAt: string;
  updatedAt: string;
}
