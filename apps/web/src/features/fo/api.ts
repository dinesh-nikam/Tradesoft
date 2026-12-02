import type { OrderSide, OrderType, ProductType } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';

export type OmsExecutionMode = 'SHADOW' | 'CANARY' | 'LIVE';

export interface OptionChainLeg {
  readonly instrumentId: string;
  readonly symbol: string;
  readonly lotSize: number;
  readonly ltp: string | null;
  readonly bidPrice: string | null;
  readonly askPrice: string | null;
  readonly midPrice: string | null;
  readonly bidAskSpread: string | null;
  readonly spreadBps: string | null;
  readonly volume: string | null;
  readonly openInterest: string | null;
  readonly ivPct: string | null;
  readonly delta: string | null;
  readonly gamma: string | null;
  readonly thetaPerDay: string | null;
  readonly vegaPerPct: string | null;
}

export interface OptionChainRow {
  readonly strikePrice: string;
  readonly call: OptionChainLeg | null;
  readonly put: OptionChainLeg | null;
}

export interface OptionChainUnderlying {
  readonly underlyingId: string;
  readonly symbol: string;
  readonly spotPrice: string | null;
  readonly expiries: readonly string[];
}

export interface OptionChainSnapshot {
  readonly executionMode: OmsExecutionMode;
  readonly underlying: string | null;
  readonly underlyingId: string | null;
  readonly expiryDate: string | null;
  readonly availableUnderlyings: readonly OptionChainUnderlying[];
  readonly availableExpiries: readonly string[];
  readonly spotPrice: string | null;
  readonly pcrOi: string | null;
  readonly maxPainStrike: string | null;
  readonly rows: readonly OptionChainRow[];
}

export interface FoBasketLegPayload {
  readonly instrumentId: string;
  readonly exchange: 'NFO';
  readonly side: OrderSide;
  readonly orderType: OrderType;
  readonly productType: ProductType;
  readonly quantity: string;
  readonly limitPrice?: string | null;
  readonly referenceLtp?: string;
}

export interface PlaceFoBasketPayload {
  readonly basketKey?: string;
  readonly mode: 'SHADOW' | 'LIVE';
  readonly strategyId?: string;
  readonly legs: readonly FoBasketLegPayload[];
}

export interface FoBasketLegOutcome {
  readonly legIndex: number;
  readonly side: OrderSide;
  readonly instrumentId: string;
  readonly outcome: {
    readonly ok: boolean;
    readonly errorCode?: string;
    readonly errorDetail?: string;
  };
}

export interface FoBasketResponse {
  readonly executionMode: OmsExecutionMode;
  readonly routeMode: 'SHADOW' | 'LIVE';
  readonly basket: {
    readonly ok: boolean;
    readonly basketId: string;
    readonly status: 'HEDGED' | 'FLATTENED' | 'PARTIAL_RECOVERY' | 'FAILED';
    readonly legOutcomes: readonly FoBasketLegOutcome[];
    readonly hedgeRecoveryMs?: number;
    readonly killSwitchEngaged: boolean;
    readonly reason?: string;
  };
}

export async function getFoOptionChain(
  api: Api,
  params: { underlying?: string; expiryDate?: string; riskFreeRatePct?: string } = {},
): Promise<OptionChainSnapshot> {
  const qs = new URLSearchParams();
  if (params.underlying) qs.set('underlying', params.underlying);
  if (params.expiryDate) qs.set('expiryDate', params.expiryDate);
  if (params.riskFreeRatePct) qs.set('riskFreeRatePct', params.riskFreeRatePct);
  const suffix = qs.toString();
  return api.request<OptionChainSnapshot>(
    'GET',
    `/api/v1/execution/fo/option-chain${suffix ? `?${suffix}` : ''}`,
  );
}

export async function placeFoBasket(api: Api, payload: PlaceFoBasketPayload): Promise<FoBasketResponse> {
  return api.request<FoBasketResponse>('POST', '/api/v1/execution/fo/baskets', payload);
}
