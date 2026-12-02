import type { Api } from '../../lib/api.ts';

export type OmsExecutionMode = 'SHADOW' | 'CANARY' | 'LIVE';

export interface EquityHoldingView {
  readonly exchange: string;
  readonly tradingsymbol: string;
  readonly isin: string | null;
  readonly product: string;
  readonly instrumentId: string | null;
  readonly quantity: string;
  readonly t1Quantity: string;
  readonly authorisedQuantity: string;
  readonly collateralQuantity: string;
  readonly averagePrice: string;
  readonly lastPrice: string;
  readonly closePrice: string;
  readonly pnl: string;
  readonly dayChange: string;
  readonly dayChangePct: string;
}

export interface MfHoldingView {
  readonly folio: string;
  readonly tradingsymbol: string;
  readonly fundName: string;
  readonly quantity: string;
  readonly averagePrice: string;
  readonly lastPrice: string;
  readonly pnl: string;
  readonly lastPriceDate: string | null;
}

export interface PortfolioHoldingsSnapshot {
  readonly executionMode: OmsExecutionMode;
  readonly liveBrokerConfigured: boolean;
  readonly readOnlySync: boolean;
  readonly syncedAt: string | null;
  readonly brokerAdapterId: string;
  readonly equityCount: number;
  readonly mfCount: number;
  readonly equityInvestedValue: string;
  readonly equityCurrentValue: string;
  readonly equityUnrealizedPnl: string;
  readonly mfInvestedValue: string;
  readonly mfCurrentValue: string;
  readonly mfUnrealizedPnl: string;
  readonly totalCurrentValue: string;
  readonly totalUnrealizedPnl: string;
  readonly equityHoldings: readonly EquityHoldingView[];
  readonly mfHoldings: readonly MfHoldingView[];
}

export async function getPortfolioHoldings(api: Api): Promise<PortfolioHoldingsSnapshot> {
  return api.request<PortfolioHoldingsSnapshot>('GET', '/api/v1/execution/portfolio/holdings');
}

export async function syncPortfolioHoldings(api: Api): Promise<PortfolioHoldingsSnapshot> {
  return api.request<PortfolioHoldingsSnapshot>('POST', '/api/v1/execution/portfolio/sync', {});
}
