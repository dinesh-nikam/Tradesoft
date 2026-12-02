import type { OrderRecord, PositionRecord } from '@tradesoft/contracts';

export interface L1Quote {
  readonly instrumentId: string;
  readonly bidPrice: string;
  readonly askPrice: string;
  readonly bidSize: string;
  readonly askSize: string;
  readonly lastPrice: string;
  readonly barVolume?: string | undefined;
  readonly timestamp: string;
}

export interface BrokerPlaceOrderRequest {
  readonly idempotencyKey: string;
  readonly principalId: string;
  readonly instrumentId: string;
  readonly exchange: string;
  readonly side: 'BUY' | 'SELL';
  readonly orderType: 'LIMIT' | 'MARKET' | 'SL' | 'SL_M';
  readonly productType: 'MIS' | 'NRML' | 'CNC';
  readonly quantity: string;
  readonly limitPrice?: string | undefined;
  readonly triggerPrice?: string | undefined;
  readonly referenceLtp?: string | undefined;
  readonly algoId?: string | undefined;
  readonly isExitPriority?: boolean | undefined;
  readonly deploymentId?: string | undefined;
  readonly assumedSlippageBps?: string | undefined;
  readonly sessionDate?: string | undefined;
}

export interface BrokerPlaceOrderResult {
  readonly orderRecord: OrderRecord;
  readonly brokerOrderId: string;
  readonly fillPrice?: string | undefined;
  readonly filledQuantity?: string | undefined;
  readonly brokerFillId?: string | undefined;
  readonly rejected?: boolean | undefined;
  readonly rejectionCode?: string | undefined;
  readonly rejectionReason?: string | undefined;
}

export interface BrokerModifyOrderRequest {
  readonly brokerOrderId: string;
  readonly orderType?: 'LIMIT' | 'MARKET' | 'SL' | 'SL_M' | undefined;
  readonly quantity?: string | undefined;
  readonly limitPrice?: string | undefined;
  readonly triggerPrice?: string | undefined;
}

export interface BrokerHoldingSnapshot {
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

export interface BrokerMfHoldingSnapshot {
  readonly folio: string;
  readonly tradingsymbol: string;
  readonly fundName: string;
  readonly quantity: string;
  readonly averagePrice: string;
  readonly lastPrice: string;
  readonly pnl: string;
  readonly lastPriceDate: string | null;
}

export interface BrokerExecutionPort {
  readonly adapterId: string;
  placeOrder(order: BrokerPlaceOrderRequest): Promise<BrokerPlaceOrderResult>;
  modifyOrder?(order: BrokerModifyOrderRequest): Promise<BrokerPlaceOrderResult>;
  cancelOrder(clientTag: string): Promise<boolean>;
  getOrderByClientTag(clientTag: string): Promise<OrderRecord | null>;
  getOpenOrders(principalId: string, instrumentId?: string): Promise<OrderRecord[]>;
  getPositions(principalId: string): Promise<PositionRecord[]>;
  getHoldings?(): Promise<BrokerHoldingSnapshot[]>;
  getMfHoldings?(): Promise<BrokerMfHoldingSnapshot[]>;
}
