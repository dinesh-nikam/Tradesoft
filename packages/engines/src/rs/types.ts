import type { Decimal } from '../decimal.ts';

export const RS_SUPPORTED_WINDOWS = [21, 63, 126, 252] as const;
export type RSWindow = (typeof RS_SUPPORTED_WINDOWS)[number];

export type RSPriceMode = 'ADJUSTED' | 'RAW';
export type RSTrend = 'UP' | 'DOWN' | 'FLAT';

export interface RSPriceBar {
  sessionDate: string;
  close: Decimal | string;
}

export interface MemberWindowPrices {
  instrumentId: string;
  symbol: string;
  name?: string | undefined;
  sectorCode?: string | null | undefined;
  turnover?: Decimal | string | undefined;
  currentPrice: Decimal | string | null;
  anchorPrice: Decimal | string | null;
  insufficientHistory?: boolean | undefined;
  windowSeries?: readonly RSPriceBar[] | undefined;
}

export interface BaseWindowPrices {
  instrumentId: string;
  symbol: string;
  currentPrice: Decimal | string;
  anchorPrice: Decimal | string;
  windowSeries?: readonly RSPriceBar[] | undefined;
}

export interface RSMemberScoreOutput {
  instrumentId: string;
  symbol: string;
  name?: string | undefined;
  sectorCode?: string | null | undefined;
  close: string;
  ratio: string | null;
  score: string | null;
  rank: number | null;
  percentile: string | null;
  rsLineSlope: string | null;
  trend: RSTrend | null;
  isLeader: boolean;
  isLaggard: boolean;
  insufficientHistory: boolean;
}

export interface RSWindowResult {
  windowDays: RSWindow;
  memberCount: number;
  scoredCount: number;
  leaderCount: number;
  laggardCount: number;
  members: RSMemberScoreOutput[];
}
