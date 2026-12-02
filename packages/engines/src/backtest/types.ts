import type { Decimal } from '../decimal.ts';
import type { TradingSegment } from '../costs/india-statutory-costs.ts';
import type { AllowedRegimes } from '../regime/classifier.ts';

/** A single canonical OHLCV bar handed to the backtester (04 §2). */
export interface BacktestBar {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal | number | string;
  high: Decimal | number | string;
  low: Decimal | number | string;
  close: Decimal | number | string;
  volume?: Decimal | number | string | undefined;
  isPartial?: boolean | undefined;
  qualityStatus?: string | undefined;
}

export type MaType = 'SMA' | 'EMA';
/** Position direction. */
export type Side = 'LONG' | 'SHORT';
/** Execution leg direction used for statutory charges. */
export type LegSide = 'BUY' | 'SELL';

/**
 * Entry rules are evaluated on the close of bar i and only ever consume bars 0..i.
 * Execution happens at the open of bar i + executionDelayBars, which is why the
 * engine cannot look ahead (04 §8.6, BT-2).
 */
export type EntryRule =
  | {
      type: 'MA_CROSSOVER';
      maType: MaType;
      fastPeriod: number;
      slowPeriod: number;
      direction: 'BULLISH' | 'BEARISH';
    }
  | {
      type: 'RSI_THRESHOLD';
      period: number;
      threshold: string;
      comparator: 'BELOW' | 'ABOVE';
    }
  | {
      type: 'PRICE_BREAKOUT';
      lookback: number;
      direction: 'HIGH' | 'LOW';
    }
  | {
      type: 'RENKO_DIRECTION';
      brickPct: string;
      reversalBricks?: number | undefined;
      direction: 'UP' | 'DOWN';
    };

/** Exit rules are evaluated on the close of bar i; `NONE` relies on stop, target or maxBarsInTrade. */
export type ExitRule =
  | {
      type: 'MA_CROSSOVER';
      maType: MaType;
      fastPeriod: number;
      slowPeriod: number;
      direction: 'BULLISH' | 'BEARISH';
    }
  | {
      type: 'RSI_THRESHOLD';
      period: number;
      threshold: string;
      comparator: 'BELOW' | 'ABOVE';
    }
  | { type: 'NONE' };

export interface StrategySpec {
  /** Stable identity used in results and provenance; not a display name. */
  code: string;
  entry: EntryRule;
  exit: ExitRule;
  /** Percentage distance from entry to the protective stop, e.g. `'2'` = 2 %. */
  stopLossPct?: string | undefined;
  /** Percentage distance from entry to the profit target, e.g. `'6'` = 6 %. */
  targetPct?: string | undefined;
  /** Hard time stop in bars, evaluated on the bar close. */
  maxBarsInTrade?: number | undefined;
  /** Optional causal regime gate: new entries only fire when current bar matches. */
  allowedRegimes?: AllowedRegimes | undefined;
}

/**
 * All rates are in basis points (1 bp = 0.01 %) except `gstPct`, which is a percentage
 * applied to brokerage + exchange transaction charges (04 §8.6, BT-6).
 */
export interface CostConfig {
  brokerageBps: string;
  slippageBps: string;
  sttSellBps: string;
  exchangeTxnBps: string;
  gstPct: string;
  stampDutyBuyBps: string;
  sebiBps: string;
}

/** Delivery-equity defaults for NSE/BSE, deliberately conservative (04 §8.6). */
export const DEFAULT_COST_CONFIG: CostConfig = {
  brokerageBps: '3',
  slippageBps: '5',
  sttSellBps: '10',
  exchangeTxnBps: '0.297',
  gstPct: '18',
  stampDutyBuyBps: '1.5',
  sebiBps: '0.01',
};

export interface BacktestConfig {
  strategy: StrategySpec;
  initialCapital: Decimal | number | string;
  /** Percentage of current equity committed to each new position. */
  positionSizePct?: Decimal | number | string | undefined;
  costs?: Partial<CostConfig> | undefined;
  /** Optional 2026 Indian statutory cost segment (overrides flat CostConfig rates when provided). */
  segment?: TradingSegment | undefined;
  /** Optional dynamic spread + participation slippage settings. */
  dynamicSlippage?:
    | {
        readonly baseSlippageBps?: string | undefined;
        readonly fallbackHalfSpreadBps?: string | undefined;
        readonly impactCoefficientBps?: string | undefined;
        readonly illiquidFallbackBps?: string | undefined;
      }
    | undefined;
  /** Optional causal India VIX values aligned bar-by-bar for regime classification. */
  indiaVixSeries?: ReadonlyArray<Decimal | string | number | null | undefined> | undefined;
  /** Must be >= 1: a signal on bar i is executed on bar i + delay. */
  executionDelayBars?: number | undefined;
  allowShort?: boolean | undefined;
}

export interface CostBreakdown {
  brokerage: Decimal;
  exchangeTxn: Decimal;
  stt: Decimal;
  stampDuty: Decimal;
  sebi: Decimal;
  gst: Decimal;
  total: Decimal;
}

export interface BacktestTrade {
  seq: number;
  side: Side;
  entryBucketStart: Date;
  entrySessionDate: string;
  entryPrice: Decimal;
  entryIndex: number;
  exitBucketStart: Date;
  exitSessionDate: string;
  exitPrice: Decimal;
  exitIndex: number;
  quantity: Decimal;
  grossPnl: Decimal;
  costs: Decimal;
  netPnl: Decimal;
  returnPct: Decimal;
  holdingBars: number;
  entryReason: string;
  exitReason: 'SIGNAL' | 'STOP_LOSS' | 'TARGET' | 'MAX_BARS' | 'END_OF_DATA';
}

export interface EquityPoint {
  seq: number;
  bucketStart: Date;
  equity: Decimal;
  cash: Decimal;
  positionValue: Decimal;
  inMarket: boolean;
}

export interface BacktestMetrics {
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: Decimal;
  grossProfit: Decimal;
  grossLoss: Decimal;
  profitFactor: Decimal | null;
  averageWin: Decimal;
  averageLoss: Decimal;
  riskRewardRatio: Decimal | null;
  expectancy: Decimal;
  totalReturnPct: Decimal;
  cagrPct: Decimal | null;
  maxDrawdownPct: Decimal;
  exposurePct: Decimal;
  totalCosts: Decimal;
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  finalEquity: Decimal;
  /** Provenance for the result: engine version and the inputs that produced it. */
  provenance: {
    engineVersion: string;
    executionDelayBars: number;
    barsEvaluated: number;
    barsEligible: number;
    firstBucket: string | null;
    lastBucket: string | null;
    strategyCode: string;
  };
}
