import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type {
  DecimalString,
  ExchangeSegment,
  OrderRecord,
  OrderSide,
  OrderType,
  PositionRecord,
  ProductType,
} from '@tradesoft/contracts';
import { recordShadowOrder } from '@tradesoft/db';
import { applyDynamicSlippagePrice, computeDynamicSlippageBps } from '@tradesoft/engines';
import type {
  BrokerExecutionPort,
  BrokerModifyOrderRequest,
  BrokerPlaceOrderRequest,
  BrokerPlaceOrderResult,
  L1Quote,
} from './broker-port.ts';

function dec(v: string): DecimalString {
  return v as DecimalString;
}

export interface ShadowFillMetrics {
  readonly arrivalPrice: string;
  readonly simulatedFillPrice: string;
  readonly slippageBps: string;
  readonly assumedSlippageBps: string;
  readonly slippageRatio: string;
  readonly implementationShortfall: string;
  readonly signalParityMatched: boolean;
}

/**
 * Shadow-Live Order Book Simulator:
 * Matches strategy intents against real-time L1 bid/ask quotes & bar volume without routing real capital.
 * Measures Implementation Shortfall and Signal Parity against backtest assumptions.
 */
export class ShadowOrderBookSimulator implements BrokerExecutionPort {
  readonly adapterId = 'shadow-order-book-v1';
  private readonly quotes = new Map<string, L1Quote>();
  private readonly orders = new Map<string, OrderRecord>();
  private readonly positions = new Map<string, PositionRecord>();
  private readonly lastMetrics = new Map<string, ShadowFillMetrics>();
  private readonly dbPool: pg.Pool | undefined;
  private readonly now: () => string;

  constructor(options?: { dbPool?: pg.Pool | undefined; now?: () => string }) {
    this.dbPool = options?.dbPool;
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  updateQuote(quote: L1Quote): void {
    this.quotes.set(quote.instrumentId, quote);
  }

  getQuote(instrumentId: string): L1Quote | undefined {
    return this.quotes.get(instrumentId);
  }

  getQuotes(): L1Quote[] {
    return [...this.quotes.values()];
  }

  listOrders(principalId?: string): OrderRecord[] {
    const all = [...this.orders.values()];
    return principalId ? all.filter((o) => o.principalId === principalId) : all;
  }

  listAllPositions(): PositionRecord[] {
    return [...this.positions.values()];
  }

  getShadowMetrics(idempotencyKey: string): ShadowFillMetrics | undefined {
    return this.lastMetrics.get(idempotencyKey);
  }

  async placeOrder(order: BrokerPlaceOrderRequest): Promise<BrokerPlaceOrderResult> {
    const existing = this.orders.get(order.idempotencyKey);
    if (existing) {
      return {
        orderRecord: existing,
        brokerOrderId: existing.brokerOrderId ?? `SHD-${existing.orderId}`,
      };
    }

    const quote = this.quotes.get(order.instrumentId);
    const nowIso = this.now();
    const orderId = randomUUID();
    const brokerOrderId = `SHD-${orderId.slice(0, 12)}`;

    if (!quote) {
      const rejected: OrderRecord = {
        orderId,
        parentOrderId: null,
        principalId: order.principalId,
        strategyId: null,
        instrumentId: order.instrumentId,
        exchange: order.exchange as ExchangeSegment,
        side: order.side as OrderSide,
        orderType: order.orderType as OrderType,
        productType: order.productType as ProductType,
        quantity: dec(order.quantity),
        filledQuantity: dec('0'),
        remainingQuantity: dec(order.quantity),
        limitPrice: order.limitPrice ? dec(order.limitPrice) : null,
        triggerPrice: order.triggerPrice ? dec(order.triggerPrice) : null,
        averageFillPrice: null,
        status: 'BROKER_REJECTED',
        idempotencyKey: order.idempotencyKey,
        requestFingerprint: order.idempotencyKey,
        brokerAdapterId: this.adapterId,
        brokerOrderId,
        rejectionCode: 'NO_LIVE_QUOTE',
        rejectionReason: `No L1 quote available for instrument ${order.instrumentId}`,
        riskSnapshotJson: {},
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.orders.set(order.idempotencyKey, rejected);
      return {
        orderRecord: rejected,
        brokerOrderId,
        rejected: true,
        rejectionCode: 'NO_LIVE_QUOTE',
        rejectionReason: rejected.rejectionReason ?? 'No L1 quote',
      };
    }

    const bid = new Decimal(quote.bidPrice);
    const ask = new Decimal(quote.askPrice);
    const ltp = new Decimal(quote.lastPrice);
    const arrival = new Decimal(order.referenceLtp ?? quote.lastPrice);
    const qty = new Decimal(order.quantity);
    const assumedBps = new Decimal(order.assumedSlippageBps ?? '5');

    // Compute dynamic spread + participation slippage from L1 quote
    const { slippageBps } = computeDynamicSlippageBps({
      baseSlippageBps: '1',
      orderQty: qty,
      barVolume: quote.barVolume ?? (order.side === 'BUY' ? quote.askSize : quote.bidSize),
      bidPrice: bid,
      askPrice: ask,
    });

    // Check LIMIT order crossing against L1 quote
    if (order.orderType === 'LIMIT' && order.limitPrice) {
      const limit = new Decimal(order.limitPrice);
      const crosses = order.side === 'BUY' ? limit.gte(ask) : limit.lte(bid);
      if (!crosses) {
        const resting: OrderRecord = {
          orderId,
          parentOrderId: null,
          principalId: order.principalId,
          strategyId: null,
          instrumentId: order.instrumentId,
          exchange: order.exchange as ExchangeSegment,
          side: order.side as OrderSide,
          orderType: order.orderType as OrderType,
          productType: order.productType as ProductType,
          quantity: dec(order.quantity),
          filledQuantity: dec('0'),
          remainingQuantity: dec(order.quantity),
          limitPrice: dec(order.limitPrice),
          triggerPrice: order.triggerPrice ? dec(order.triggerPrice) : null,
          averageFillPrice: null,
          status: 'OPEN',
          idempotencyKey: order.idempotencyKey,
          requestFingerprint: order.idempotencyKey,
          brokerAdapterId: this.adapterId,
          brokerOrderId,
          rejectionCode: null,
          rejectionReason: null,
          riskSnapshotJson: {},
          version: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.orders.set(order.idempotencyKey, resting);
        return { orderRecord: resting, brokerOrderId };
      }
    }

    const baseTouch = order.side === 'BUY' ? ask : bid;
    const slipped = applyDynamicSlippagePrice(
      order.side === 'BUY' ? Decimal.max(baseTouch, ltp) : Decimal.min(baseTouch, ltp),
      order.side,
      slippageBps,
    );
    const fillPrice =
      order.orderType === 'LIMIT' && order.limitPrice
        ? order.side === 'BUY'
          ? Decimal.min(slipped, new Decimal(order.limitPrice))
          : Decimal.max(slipped, new Decimal(order.limitPrice))
        : slipped;

    const dir = order.side === 'BUY' ? 1 : -1;
    const shortfall = fillPrice.minus(arrival).times(qty).times(dir);
    const realizedBps = arrival.gt(0)
      ? fillPrice.minus(arrival).times(dir).dividedBy(arrival).times(10_000).abs()
      : slippageBps;
    const slippageRatio = assumedBps.gt(0) ? realizedBps.dividedBy(assumedBps) : new Decimal(1);
    const parityMatched = ltp.gt(0) && arrival.minus(ltp).abs().dividedBy(ltp).lte('0.01');

    const metrics: ShadowFillMetrics = {
      arrivalPrice: arrival.toFixed(4),
      simulatedFillPrice: fillPrice.toFixed(4),
      slippageBps: realizedBps.toFixed(4),
      assumedSlippageBps: assumedBps.toFixed(4),
      slippageRatio: slippageRatio.toFixed(4),
      implementationShortfall: shortfall.toFixed(4),
      signalParityMatched: parityMatched,
    };
    this.lastMetrics.set(order.idempotencyKey, metrics);

    const filledOrder: OrderRecord = {
      orderId,
      parentOrderId: null,
      principalId: order.principalId,
      strategyId: null,
      instrumentId: order.instrumentId,
      exchange: order.exchange as ExchangeSegment,
      side: order.side as OrderSide,
      orderType: order.orderType as OrderType,
      productType: order.productType as ProductType,
      quantity: dec(order.quantity),
      filledQuantity: dec(order.quantity),
      remainingQuantity: dec('0'),
      limitPrice: order.limitPrice ? dec(order.limitPrice) : null,
      triggerPrice: order.triggerPrice ? dec(order.triggerPrice) : null,
      averageFillPrice: dec(fillPrice.toFixed(4)),
      status: 'FILLED',
      idempotencyKey: order.idempotencyKey,
      requestFingerprint: order.idempotencyKey,
      brokerAdapterId: this.adapterId,
      brokerOrderId,
      rejectionCode: null,
      rejectionReason: null,
      riskSnapshotJson: metrics as unknown as Record<string, unknown>,
      version: 2,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.orders.set(order.idempotencyKey, filledOrder);
    this.applyInMemoryPosition(order, fillPrice, nowIso);

    if (this.dbPool && order.deploymentId) {
      const c = await this.dbPool.connect();
      try {
        await recordShadowOrder(c, {
          deploymentId: order.deploymentId,
          principalId: order.principalId,
          instrumentId: order.instrumentId,
          exchange: order.exchange,
          side: order.side,
          orderType: order.orderType,
          quantity: order.quantity,
          arrivalPrice: arrival.toFixed(6),
          l1BidPrice: bid.toFixed(6),
          l1AskPrice: ask.toFixed(6),
          simulatedFillPrice: fillPrice.toFixed(6),
          slippageBps: realizedBps.toFixed(4),
          assumedSlippageBps: assumedBps.toFixed(4),
          implementationShortfall: shortfall.toFixed(6),
          signalParityMatched: parityMatched,
          sessionDate: order.sessionDate ?? nowIso.slice(0, 10),
        });
      } finally {
        c.release();
      }
    }

    return {
      orderRecord: filledOrder,
      brokerOrderId,
      fillPrice: fillPrice.toFixed(4),
      filledQuantity: order.quantity,
      brokerFillId: `SHD-FILL-${orderId.slice(0, 8)}`,
    };
  }

  private applyInMemoryPosition(order: BrokerPlaceOrderRequest, fillPrice: Decimal, nowIso: string): void {
    const key = `${order.principalId}|${order.instrumentId}|${order.productType}`;
    const prev = this.positions.get(key);
    const qty = new Decimal(order.quantity);
    let net = new Decimal(prev?.netQty ?? '0');
    let buyQty = new Decimal(prev?.buyQty ?? '0');
    let sellQty = new Decimal(prev?.sellQty ?? '0');
    let avgBuy = new Decimal(prev?.avgBuyPrice ?? '0');
    let avgSell = new Decimal(prev?.avgSellPrice ?? '0');
    let realized = new Decimal(prev?.realizedPnl ?? '0');

    if (order.side === 'BUY') {
      if (net.isNegative() && avgSell.gt(0)) {
        realized = realized.plus(avgSell.minus(fillPrice).times(Decimal.min(qty, net.abs())));
      }
      const nextBuy = buyQty.plus(qty);
      avgBuy = buyQty.times(avgBuy).plus(qty.times(fillPrice)).dividedBy(nextBuy);
      buyQty = nextBuy;
      net = net.plus(qty);
    } else {
      if (net.gt(0) && avgBuy.gt(0)) {
        realized = realized.plus(fillPrice.minus(avgBuy).times(Decimal.min(qty, net)));
      }
      const nextSell = sellQty.plus(qty);
      avgSell = sellQty.times(avgSell).plus(qty.times(fillPrice)).dividedBy(nextSell);
      sellQty = nextSell;
      net = net.minus(qty);
    }

    this.positions.set(key, {
      principalId: order.principalId,
      instrumentId: order.instrumentId,
      productType: order.productType,
      netQty: dec(net.toFixed(4)),
      buyQty: dec(buyQty.toFixed(4)),
      sellQty: dec(sellQty.toFixed(4)),
      avgBuyPrice: dec(avgBuy.toFixed(4)),
      avgSellPrice: dec(avgSell.toFixed(4)),
      realizedPnl: dec(realized.toFixed(4)),
      updatedAt: nowIso,
    });
  }

  async cancelOrder(clientTag: string): Promise<boolean> {
    const o = this.orders.get(clientTag);
    if (!o || o.status === 'FILLED' || o.status === 'CANCELLED') return false;
    this.orders.set(clientTag, { ...o, status: 'CANCELLED', updatedAt: this.now(), version: o.version + 1 });
    return true;
  }

  async modifyOrder(req: BrokerModifyOrderRequest): Promise<BrokerPlaceOrderResult> {
    const entry = [...this.orders.entries()].find(([, o]) => o.brokerOrderId === req.brokerOrderId);
    if (!entry) {
      throw new Error(`Shadow order ${req.brokerOrderId} not found`);
    }
    const [key, existing] = entry;
    const nextQty = req.quantity ?? existing.quantity;
    const nextRemaining = new Decimal(nextQty).minus(existing.filledQuantity).toFixed(4);
    const updated: OrderRecord = {
      ...existing,
      orderType: (req.orderType ?? existing.orderType) as OrderType,
      quantity: dec(nextQty),
      remainingQuantity: dec(Decimal.max(0, nextRemaining).toFixed(4)),
      limitPrice: req.limitPrice !== undefined ? dec(req.limitPrice) : existing.limitPrice,
      triggerPrice: req.triggerPrice !== undefined ? dec(req.triggerPrice) : existing.triggerPrice,
      version: existing.version + 1,
      updatedAt: this.now(),
    };
    this.orders.set(key, updated);
    return { orderRecord: updated, brokerOrderId: req.brokerOrderId };
  }

  async getOrderByClientTag(clientTag: string): Promise<OrderRecord | null> {
    return this.orders.get(clientTag) ?? null;
  }

  async getOpenOrders(principalId: string, instrumentId?: string): Promise<OrderRecord[]> {
    return [...this.orders.values()].filter(
      (o) =>
        o.principalId === principalId &&
        (!instrumentId || o.instrumentId === instrumentId) &&
        (o.status === 'OPEN' || o.status === 'PARTIAL_FILL' || o.status === 'SUBMITTING'),
    );
  }

  async getPositions(principalId: string): Promise<PositionRecord[]> {
    return [...this.positions.values()].filter((p) => p.principalId === principalId);
  }
}
