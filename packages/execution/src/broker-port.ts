// Broker execution port for order dispatch and reconciliation.
// This is the port that the OrderExecutionService depends on,
// allowing substitution of real broker adapters for paper/trading.
export interface BrokerExecutionPort {
  /** Place a new order. Returns the order record with broker-assigned ID. */
  placeOrder(order: {
    idempotencyKey: string;
    principalId: string;
    instrumentId: string;
    exchange: string;
    side: string;
    orderType: string;
    productType: string;
    quantity: string;
    limitPrice?: string;
    triggerPrice?: string;
  }): Promise<{ orderRecord: any; brokerOrderId?: string }>;

  /** Cancel an existing order. */
  cancelOrder(clientTag: string): Promise<boolean>;

  /** Get an order by client tag. */
  getOrderByClientTag(clientTag: string): Promise<any>;

  /** Get all open orders for a principal/instrument. */
  getOpenOrders(principalId: string, instrumentId?: string): Promise<any[]>;

  /** Get positions for a principal. */
  getPositions(principalId: string): Promise<any[]>;
}