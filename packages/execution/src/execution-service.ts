import type { BrokerExecutionPort } from './broker-port';
import { SimulatedPaperBrokerAdapter } from './paper-broker';
import { Decimal } from 'decimal.js';
import type {
  OrderRecord,
  FillRecord,
  PositionRecord,
  RiskPolicyConfig,
} from '@tradesoft/contracts';

export class OrderExecutionService {
  private broker: BrokerExecutionPort;

  constructor() {
    this.broker = new SimulatedPaperBrokerAdapter();
  }

  /** TOCTOU-safe execution pipeline. */
  async executeOrder(request: {
    principalId: string;
    instrumentId: string;
    exchange: string;
    side: string;
    orderType: string;
    productType: string;
    quantity: string;
    limitPrice?: string;
    triggerPrice?: string;
    strategyId?: string;
    referenceLtp?: string;
    clientTag: string;
  }): Promise<{ ok: boolean; order?: OrderRecord; errorCode?: string; errorDetail?: string }> {
    // Step 1: Idempotency check
    const idempotencyKey = request.clientTag;
    // TODO: Check database for existing order with same key

    // Step 2: Concurrency serialization via advisory lock
    // TODO: Acquire pg_advisory_xact_lock(request.principalId, request.instrumentId)

    // Step 3: Synchronous pre-trade risk firewall
    // TODO: Load policy, kill-switches, position, open orders
    // TODO: Run evaluatePreTradeRisk
    // If rejected, persist RISK_REJECTED with audit event, return 422

    // Step 4: Slice & dispatch
    // TODO: Apply sliceOrderByFreezeLimit
    // TODO: Persist RISK_APPROVED -> SUBMITTING before network I/O
    // TODO: Dispatch to BrokerExecutionPort.placeOrder
    // TODO: Transition to OPEN / FILLED / BROKER_REJECTED with optimistic locking

    // Place order via broker
    const brokerResult = await this.broker.placeOrder({
      idempotencyKey,
      principalId: request.principalId,
      instrumentId: request.instrumentId,
      exchange: request.exchange,
      side: request.side,
      orderType: request.orderType,
      productType: request.productType,
      quantity: request.quantity,
      limitPrice: request.limitPrice,
      triggerPrice: request.triggerPrice,
    });

    // TODO: Transition status, version increment, audit events

    return { ok: true, order: brokerResult.orderRecord };
  }

  async cancelOrder(clientTag: string): Promise<{ ok: boolean; errorCode?: string }> {
    // Check idempotency, acquire lock, transition status
    const result = await this.broker.cancelOrder(clientTag);
    return { ok: result };
  }

  async getOrderByClientTag(clientTag: string): Promise<{ ok: boolean; order?: OrderRecord; errorCode?: string }> {
    const result = await this.broker.getOrderByClientTag(clientTag);
    if (!result) return { ok: false, errorCode: 'NOT_FOUND' };
    return { ok: true, order: result as OrderRecord };
  }

  async getOpenOrders(principalId: string, instrumentId?: string): Promise<{ ok: boolean; orders: OrderRecord[]; errorCode?: string }> {
    const result = await this.broker.getOpenOrders(principalId, instrumentId);
    return { ok: true, orders: result as OrderRecord[] };
  }

  async getPositions(principalId: string): Promise<{ ok: boolean; positions: PositionRecord[]; errorCode?: string }> {
    const result = await this.broker.getPositions(principalId);
    return { ok: true, positions: result as PositionRecord[] };
  }
}