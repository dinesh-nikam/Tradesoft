import type { Decimal } from '../decimal.ts';

/** One OHLC bar, ascending in time. Levels are computed from stored bars only (04 §11.4). */
export interface LevelBar {
  sessionDate: string;
  high: Decimal | number | string;
  low: Decimal | number | string;
  close: Decimal | number | string;
}

export const PIVOT_METHODS = ['CLASSIC', 'FIBONACCI', 'CAMARILLA'] as const;
export type PivotMethod = (typeof PIVOT_METHODS)[number];

export interface PivotSet {
  method: PivotMethod;
  pivot: Decimal;
  r1: Decimal;
  r2: Decimal;
  r3: Decimal;
  s1: Decimal;
  s2: Decimal;
  s3: Decimal;
}

export const SWING_KINDS = ['SUPPORT', 'RESISTANCE'] as const;
export type SwingKind = (typeof SWING_KINDS)[number];

/** A cluster of swing pivots. `price` is the cluster midpoint, `low`/`high` its tolerance band. */
export interface SwingZone {
  kind: SwingKind;
  price: Decimal;
  low: Decimal;
  high: Decimal;
  touches: number;
  lastSessionDate: string;
}

export type TradeDirection = 'LONG' | 'SHORT';

export interface PositionSizeInput {
  capital: Decimal | number | string;
  riskPct: Decimal | number | string;
  entry: Decimal | number | string;
  stop: Decimal | number | string;
  target?: Decimal | number | string | undefined;
  lotSize?: number | undefined;
  /** Cap on notional as a percentage of capital; defaults to 100 (no leverage). */
  maxNotionalPct?: Decimal | number | string | undefined;
}

export interface PositionSizePlan {
  direction: TradeDirection;
  units: number;
  notional: Decimal;
  riskAmount: Decimal;
  stopDistance: Decimal;
  targetDistance: Decimal | null;
  rewardRiskRatio: Decimal | null;
}

export type TradeBias = 'LONG' | 'SHORT' | 'NEUTRAL';

export interface LevelsPlanInput {
  bars: readonly LevelBar[];
  methods?: readonly PivotMethod[] | undefined;
  swingLookback?: number | undefined;
  /** Band width that merges nearby swing pivots, as a percentage of the zone price. Default 0.5%. */
  zoneTolerancePct?: Decimal | number | string | undefined;
  maxZones?: number | undefined;
  capital?: Decimal | number | string | undefined;
  riskPct?: Decimal | number | string | undefined;
  atrMultiple?: Decimal | number | string | undefined;
  targetMultiple?: Decimal | number | string | undefined;
  lotSize?: number | undefined;
}

export interface LevelsPlan {
  sessionDate: string;
  close: Decimal;
  atr: Decimal | null;
  atrMultiple: Decimal;
  pivots: PivotSet[];
  support: SwingZone[];
  resistance: SwingZone[];
  bias: TradeBias;
  sizePlan: PositionSizePlan | null;
  notes: string[];
}
