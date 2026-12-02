import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type {
  DecimalString,
  ExchangeSegment,
  OrderRecord,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionRecord,
  ProductType,
} from '@tradesoft/contracts';
import type { Secret } from '@tradesoft/config';
import {
  findOrderByBrokerId,
  findOrderByIdempotencyKey,
  recordAudit,
  recordOrderFillAndUpdatePosition,
  resolveInstrumentIdBySymbol,
  resolveSymbolByInstrumentId,
  updateOrderStatusOptimistic,
} from '@tradesoft/db';
import type {
  BrokerExecutionPort,
  BrokerHoldingSnapshot,
  BrokerMfHoldingSnapshot,
  BrokerModifyOrderRequest,
  BrokerPlaceOrderRequest,
  BrokerPlaceOrderResult,
} from './broker-port.ts';
import type { BrokerAuthHealthPort, IpLookupPort } from './sebi-compliance.ts';

function dec(v: string): DecimalString {
  return v as DecimalString;
}

function toDecString(v: string | number | null | undefined, scale = 6): string {
  if (v === null || v === undefined || v === '') return '0';
  return new Decimal(String(v)).toFixed(scale);
}

function secretValue(s: Secret | string | undefined): string | undefined {
  if (s === undefined) return undefined;
  return typeof s === 'string' ? s : s.reveal();
}

export interface KiteInstrumentSymbolRef {
  readonly exchange: ExchangeSegment | string;
  readonly tradingsymbol: string;
}

export interface KiteOrderPostback {
  readonly order_id: string;
  readonly status: string;
  readonly status_message?: string | null | undefined;
  readonly filled_quantity?: string | number | undefined;
  readonly pending_quantity?: string | number | undefined;
  readonly average_price?: string | number | undefined;
  readonly exchange?: string | undefined;
  readonly tradingsymbol?: string | undefined;
  readonly transaction_type?: string | undefined;
  readonly product?: string | undefined;
  readonly order_timestamp?: string | undefined;
  readonly tag?: string | null | undefined;
  readonly checksum?: string | undefined;
}

export interface KiteConnectAdapterConfig {
  readonly apiKey: Secret | string;
  readonly accessToken?: Secret | string | undefined;
  readonly apiSecret?: Secret | string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dbPool?: pg.Pool | undefined;
  readonly instrumentSymbolMap?: Readonly<Record<string, KiteInstrumentSymbolRef>> | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => string) | undefined;
}

interface KiteEnvelope<T> {
  status: 'success' | 'error';
  data?: T;
  message?: string;
  error_type?: string;
}

interface KiteApiOrder {
  order_id: string;
  exchange: string;
  tradingsymbol: string;
  transaction_type: 'BUY' | 'SELL';
  order_type: string;
  product: string;
  quantity: string | number;
  filled_quantity: string | number;
  pending_quantity: string | number;
  price: string | number;
  trigger_price: string | number;
  average_price: string | number;
  status: string;
  status_message?: string | null;
  tag?: string | null;
  order_timestamp?: string;
}

interface KiteApiPosition {
  tradingsymbol: string;
  exchange: string;
  product: string;
  quantity: string | number;
  buy_quantity: string | number;
  sell_quantity: string | number;
  buy_price: string | number;
  sell_price: string | number;
  realised: string | number;
}

function toKiteOrderType(orderType: string): string {
  return orderType === 'SL_M' ? 'SL-M' : orderType;
}

function fromKiteOrderType(orderType: string): OrderType {
  if (orderType === 'SL-M') return 'SL_M';
  if (orderType === 'LIMIT' || orderType === 'MARKET' || orderType === 'SL') return orderType;
  return 'LIMIT';
}

export function mapKiteStatus(kiteStatus: string, filledQty: Decimal, remainingQty: Decimal): OrderStatus {
  const s = kiteStatus.toUpperCase();
  if (s === 'COMPLETE') return 'FILLED';
  if (s === 'CANCELLED') return 'CANCELLED';
  if (s === 'REJECTED') return 'BROKER_REJECTED';
  if (s === 'EXPIRED') return 'EXPIRED';
  if (filledQty.gt(0) && remainingQty.gt(0)) return 'PARTIAL_FILL';
  return 'OPEN';
}

/**
 * Verifies Zerodha Kite Connect order postback SHA-256 checksum:
 * `sha256(order_id + order_timestamp + api_secret)` compared with timing-safe equality.
 */
export function verifyKitePostbackChecksum(params: {
  orderId: string;
  orderTimestamp: string;
  checksum: string;
  apiSecret: Secret | string;
}): boolean {
  const secret = secretValue(params.apiSecret);
  if (!secret || !params.checksum || !params.orderId || !params.orderTimestamp) return false;
  const expected = createHash('sha256')
    .update(`${params.orderId}${params.orderTimestamp}${secret}`)
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(params.checksum.toLowerCase(), 'utf8');
  return expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf);
}

/** Outbound public IP lookup for SEBI-2026 Static IP verification. */
export function createIpifyLookup(fetchImpl: typeof fetch = globalThis.fetch): IpLookupPort {
  return {
    async getOutboundPublicIp(): Promise<string> {
      const res = await fetchImpl('https://api.ipify.org?format=json', {
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) throw new Error(`IP lookup HTTP ${res.status}`);
      const json = (await res.json()) as { ip?: unknown };
      if (typeof json.ip !== 'string' || json.ip.trim().length === 0) {
        throw new Error('IP lookup returned invalid payload');
      }
      return json.ip.trim();
    },
  };
}

/**
 * Applies a broker order status update (from signed Kite postback or WebSocket text frame)
 * into `exec.order`, `exec.fill`, `exec.position`, and `audit.audit_event`.
 */
export async function applyBrokerOrderUpdate(
  dbPool: pg.Pool | undefined,
  update: KiteOrderPostback,
  brokerAdapterId = 'kite-connect-v3',
): Promise<{ updated: boolean; order?: OrderRecord; status?: OrderStatus }> {
  if (!dbPool) return { updated: false };

  const client = await dbPool.connect();
  try {
    await client.query('begin');
    const existing = await findOrderByBrokerId(client, brokerAdapterId, update.order_id);
    if (!existing) {
      await client.query('rollback');
      return { updated: false };
    }

    const filledQty =
      update.filled_quantity !== undefined
        ? new Decimal(String(update.filled_quantity))
        : new Decimal(existing.filledQuantity);
    const totalQty = new Decimal(existing.quantity);
    const remainingQty =
      update.pending_quantity !== undefined
        ? new Decimal(String(update.pending_quantity))
        : Decimal.max(0, totalQty.minus(filledQty));
    const nextStatus = mapKiteStatus(update.status, filledQty, remainingQty);
    const avgFill =
      update.average_price !== undefined && new Decimal(String(update.average_price)).gt(0)
        ? new Decimal(String(update.average_price)).toFixed(6)
        : existing.averageFillPrice;

    const prevFilled = new Decimal(existing.filledQuantity);
    const deltaFill = filledQty.minus(prevFilled);

    const updatedOrder = await updateOrderStatusOptimistic(client, existing.orderId, existing.version, {
      status: nextStatus,
      filledQuantity: filledQty.toFixed(6),
      remainingQuantity: remainingQty.toFixed(6),
      averageFillPrice: avgFill,
      ...(nextStatus === 'BROKER_REJECTED'
        ? {
            rejectionCode: 'KITE_REJECTED',
            rejectionReason: update.status_message ?? 'Order rejected by Kite/exchange',
          }
        : {}),
    });

    if (deltaFill.gt(0) && avgFill) {
      await recordOrderFillAndUpdatePosition(client, {
        orderId: existing.orderId,
        principalId: existing.principalId,
        instrumentId: existing.instrumentId,
        productType: existing.productType,
        side: existing.side,
        brokerFillId: `KITE-FILL-${update.order_id}-${filledQty.toFixed(6)}`,
        fillQty: deltaFill.toFixed(6),
        fillPrice: avgFill,
        fillTimestamp: update.order_timestamp
          ? new Date(update.order_timestamp).toISOString()
          : new Date().toISOString(),
        rawPayloadHash: createHash('sha256').update(JSON.stringify(update)).digest('hex'),
      });
    }

    await recordAudit(client, {
      action: 'order.postback',
      entityType: 'exec_order',
      entityId: existing.orderId,
      actorType: 'SYSTEM',
      actorUserId: existing.principalId,
      after: {
        brokerOrderId: update.order_id,
        kiteStatus: update.status,
        mappedStatus: nextStatus,
        filledQuantity: filledQty.toFixed(6),
      },
      correlationId: randomUUID(),
    });

    await client.query('commit');
    return { updated: true, order: updatedOrder, status: nextStatus };
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Zerodha Kite Connect v3 live broker adapter implementing `BrokerExecutionPort`
 * and `BrokerAuthHealthPort` for NSE Equities and NFO Futures & Options.
 */
export class KiteConnectBrokerAdapter implements BrokerExecutionPort, BrokerAuthHealthPort {
  readonly adapterId = 'kite-connect-v3';
  private readonly apiKey: Secret | string;
  private accessToken: Secret | string | undefined;
  private readonly apiSecret: Secret | string | undefined;
  private readonly baseUrl: string;
  private readonly dbPool: pg.Pool | undefined;
  private readonly symbolMap: Readonly<Record<string, KiteInstrumentSymbolRef>>;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private readonly clientTagToBrokerId = new Map<string, string>();

  constructor(config: KiteConnectAdapterConfig) {
    this.apiKey = config.apiKey;
    this.accessToken = config.accessToken;
    this.apiSecret = config.apiSecret;
    this.baseUrl = (config.baseUrl ?? 'https://api.kite.trade').replace(/\/+$/, '');
    this.dbPool = config.dbPool;
    this.symbolMap = config.instrumentSymbolMap ?? {};
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.now = config.now ?? (() => new Date().toISOString());
  }

  hasAccessToken(): boolean {
    return Boolean(secretValue(this.accessToken)?.trim());
  }

  setAccessToken(token: Secret | string): void {
    this.accessToken = token;
  }

  getLoginUrl(): string {
    const key = secretValue(this.apiKey) ?? '';
    return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(key)}`;
  }

  /**
   * Exchanges a daily Kite OAuth `request_token` for an `access_token` via POST `/session/token`
   * using SHA-256(api_key + request_token + api_secret) and hot-updates this adapter instance.
   */
  async exchangeRequestToken(requestToken: string): Promise<{
    userId: string;
    accessToken: string;
    publicToken: string | null;
    loginTime: string;
  }> {
    const cleanToken = requestToken.trim();
    const apiKey = secretValue(this.apiKey)?.trim();
    const apiSecret = secretValue(this.apiSecret)?.trim();
    if (!cleanToken) {
      throw new Error('Kite request_token is required');
    }
    if (!apiKey || !apiSecret) {
      throw new Error('KITE_API_KEY and KITE_API_SECRET are required to exchange a Kite session token');
    }

    const checksum = createHash('sha256').update(`${apiKey}${cleanToken}${apiSecret}`).digest('hex');
    const resp = await this.request<{
      user_id?: string;
      access_token?: string;
      public_token?: string | null;
      login_time?: string;
    }>('POST', '/session/token', {
      api_key: apiKey,
      request_token: cleanToken,
      checksum,
    });

    if (resp.status !== 'success' || !resp.data?.access_token) {
      throw new Error(resp.message ?? 'Kite /session/token exchange failed');
    }

    this.accessToken = resp.data.access_token;
    return {
      userId: resp.data.user_id ?? 'OPERATOR',
      accessToken: resp.data.access_token,
      publicToken: resp.data.public_token ?? null,
      loginTime: resp.data.login_time ?? this.now(),
    };
  }

  private authHeaders(): Record<string, string> {
    return {
      'X-Kite-Version': '3',
      Authorization: `token ${secretValue(this.apiKey) ?? ''}:${secretValue(this.accessToken) ?? ''}`,
    };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    apiPath: string,
    formParams?: Record<string, string>,
  ): Promise<KiteEnvelope<T>> {
    const headers: Record<string, string> = { ...this.authHeaders() };
    let body: string | undefined;
    if (formParams) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(formParams).toString();
    }
    const res = await this.fetchImpl(`${this.baseUrl}${apiPath}`, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    const text = await res.text();
    let parsed: KiteEnvelope<T>;
    try {
      parsed = JSON.parse(text) as KiteEnvelope<T>;
    } catch {
      return {
        status: 'error',
        error_type: `HTTP_${res.status}`,
        message: text || `Kite HTTP ${res.status}`,
      };
    }
    if (!res.ok && parsed.status !== 'error') {
      return {
        status: 'error',
        error_type: `HTTP_${res.status}`,
        message: parsed.message ?? `Kite HTTP ${res.status}`,
      };
    }
    return parsed;
  }

  private async resolveSymbol(
    instrumentId: string,
    fallbackExchange: string,
  ): Promise<KiteInstrumentSymbolRef> {
    const mapped = this.symbolMap[instrumentId];
    if (mapped) return mapped;
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        const row = await resolveSymbolByInstrumentId(c, instrumentId);
        if (row) return { exchange: row.exchange, tradingsymbol: row.symbol };
      } finally {
        c.release();
      }
    }
    throw new Error(
      `Unable to resolve Kite tradingsymbol for instrument ${instrumentId} (${fallbackExchange})`,
    );
  }

  private async resolveInstrumentId(exchange: string, tradingsymbol: string): Promise<string> {
    for (const [instId, ref] of Object.entries(this.symbolMap)) {
      if (
        ref.exchange.toUpperCase() === exchange.toUpperCase() &&
        ref.tradingsymbol.toUpperCase() === tradingsymbol.toUpperCase()
      ) {
        return instId;
      }
    }
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        const resolved = await resolveInstrumentIdBySymbol(c, exchange, tradingsymbol);
        if (resolved) return resolved;
      } finally {
        c.release();
      }
    }
    return `${exchange.toUpperCase()}:${tradingsymbol.toUpperCase()}`;
  }

  private async resolveOptionalUuidInstrumentId(
    exchange: string,
    tradingsymbol: string,
  ): Promise<string | null> {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const [instId, ref] of Object.entries(this.symbolMap)) {
      if (
        ref.exchange.toUpperCase() === exchange.toUpperCase() &&
        ref.tradingsymbol.toUpperCase() === tradingsymbol.toUpperCase() &&
        uuidRe.test(instId)
      ) {
        return instId;
      }
    }
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        return await resolveInstrumentIdBySymbol(c, exchange, tradingsymbol);
      } finally {
        c.release();
      }
    }
    return null;
  }

  async placeOrder(order: BrokerPlaceOrderRequest): Promise<BrokerPlaceOrderResult> {
    const nowIso = this.now();
    const orderId = randomUUID();
    const sym = await this.resolveSymbol(order.instrumentId, order.exchange);

    // Kite order tag has a 20-character limit; embed algoId + idempotency prefix.
    const tagPrefix = (order.algoId ?? 'TS').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 11);
    const tagSuffix = order.idempotencyKey.replace(/[^A-Za-z0-9]/g, '').slice(-8);
    const kiteTag = `${tagPrefix}:${tagSuffix}`.slice(0, 20);

    const params: Record<string, string> = {
      exchange: String(sym.exchange),
      tradingsymbol: sym.tradingsymbol,
      transaction_type: order.side,
      order_type: toKiteOrderType(order.orderType),
      product: order.productType,
      quantity: new Decimal(order.quantity).toFixed(0),
      validity: 'DAY',
      tag: kiteTag,
    };
    if (order.limitPrice !== undefined && (order.orderType === 'LIMIT' || order.orderType === 'SL')) {
      params.price = new Decimal(order.limitPrice).toFixed(2);
    }
    if (order.triggerPrice !== undefined && (order.orderType === 'SL' || order.orderType === 'SL_M')) {
      params.trigger_price = new Decimal(order.triggerPrice).toFixed(2);
    }

    const resp = await this.request<{ order_id: string }>('POST', '/orders/regular', params);
    if (resp.status !== 'success' || !resp.data?.order_id) {
      const rejectionCode = resp.error_type ?? 'KITE_ORDER_ERROR';
      const rejectionReason = resp.message ?? 'Kite Connect rejected order';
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
        brokerOrderId: null,
        rejectionCode,
        rejectionReason,
        riskSnapshotJson: {},
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      return {
        orderRecord: rejected,
        brokerOrderId: '',
        rejected: true,
        rejectionCode,
        rejectionReason,
      };
    }

    const brokerOrderId = resp.data.order_id;
    this.clientTagToBrokerId.set(order.idempotencyKey, brokerOrderId);

    const openRecord: OrderRecord = {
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
      status: 'OPEN',
      idempotencyKey: order.idempotencyKey,
      requestFingerprint: order.idempotencyKey,
      brokerAdapterId: this.adapterId,
      brokerOrderId,
      rejectionCode: null,
      rejectionReason: null,
      riskSnapshotJson: { kiteTag, algoId: order.algoId ?? null },
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return {
      orderRecord: openRecord,
      brokerOrderId,
    };
  }

  async modifyOrder(req: BrokerModifyOrderRequest): Promise<BrokerPlaceOrderResult> {
    const params: Record<string, string> = {};
    if (req.orderType) params.order_type = toKiteOrderType(req.orderType);
    if (req.quantity) params.quantity = new Decimal(req.quantity).toFixed(0);
    if (req.limitPrice !== undefined) params.price = new Decimal(req.limitPrice).toFixed(2);
    if (req.triggerPrice !== undefined) params.trigger_price = new Decimal(req.triggerPrice).toFixed(2);

    const resp = await this.request<{ order_id: string }>(
      'PUT',
      `/orders/regular/${encodeURIComponent(req.brokerOrderId)}`,
      params,
    );
    if (resp.status !== 'success') {
      throw new Error(resp.message ?? `Kite modify order failed (${resp.error_type ?? 'ERROR'})`);
    }

    const nowIso = this.now();
    const record: OrderRecord = {
      orderId: randomUUID(),
      parentOrderId: null,
      principalId: '00000000-0000-0000-0000-000000000000',
      strategyId: null,
      instrumentId: '00000000-0000-0000-0000-000000000000',
      exchange: 'NSE',
      side: 'BUY',
      orderType: req.orderType ?? 'LIMIT',
      productType: 'MIS',
      quantity: dec(req.quantity ?? '0'),
      filledQuantity: dec('0'),
      remainingQuantity: dec(req.quantity ?? '0'),
      limitPrice: req.limitPrice ? dec(req.limitPrice) : null,
      triggerPrice: req.triggerPrice ? dec(req.triggerPrice) : null,
      averageFillPrice: null,
      status: 'OPEN',
      idempotencyKey: req.brokerOrderId,
      requestFingerprint: req.brokerOrderId,
      brokerAdapterId: this.adapterId,
      brokerOrderId: resp.data?.order_id ?? req.brokerOrderId,
      rejectionCode: null,
      rejectionReason: null,
      riskSnapshotJson: {},
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return {
      orderRecord: record,
      brokerOrderId: resp.data?.order_id ?? req.brokerOrderId,
    };
  }

  async cancelOrder(clientTagOrBrokerOrderId: string): Promise<boolean> {
    let brokerOrderId = this.clientTagToBrokerId.get(clientTagOrBrokerOrderId) ?? clientTagOrBrokerOrderId;
    if (this.dbPool && brokerOrderId === clientTagOrBrokerOrderId) {
      const c = await this.dbPool.connect();
      try {
        const found = await findOrderByIdempotencyKey(
          c,
          '00000000-0000-0000-0000-000000000000',
          clientTagOrBrokerOrderId,
        ).catch(() => null);
        if (found?.brokerOrderId) brokerOrderId = found.brokerOrderId;
      } finally {
        c.release();
      }
    }
    const resp = await this.request<{ order_id: string }>(
      'DELETE',
      `/orders/regular/${encodeURIComponent(brokerOrderId)}`,
    );
    return resp.status === 'success';
  }

  async getOrderByClientTag(clientTag: string): Promise<OrderRecord | null> {
    const resp = await this.request<KiteApiOrder[]>('GET', '/orders');
    if (resp.status !== 'success' || !Array.isArray(resp.data)) return null;
    const suffix = clientTag.replace(/[^A-Za-z0-9]/g, '').slice(-8);
    const match = resp.data.find(
      (o) => o.order_id === clientTag || (typeof o.tag === 'string' && o.tag.endsWith(suffix)),
    );
    if (!match) return null;
    return this.mapApiOrder('00000000-0000-0000-0000-000000000000', match);
  }

  private async mapApiOrder(principalId: string, o: KiteApiOrder): Promise<OrderRecord> {
    const qty = new Decimal(String(o.quantity));
    const filled = new Decimal(String(o.filled_quantity));
    const pending = new Decimal(String(o.pending_quantity));
    const instId = await this.resolveInstrumentId(o.exchange, o.tradingsymbol);
    const nowIso = o.order_timestamp ? new Date(o.order_timestamp).toISOString() : this.now();
    return {
      orderId: randomUUID(),
      parentOrderId: null,
      principalId,
      strategyId: null,
      instrumentId: instId,
      exchange: o.exchange as ExchangeSegment,
      side: o.transaction_type,
      orderType: fromKiteOrderType(o.order_type),
      productType: o.product as ProductType,
      quantity: dec(qty.toFixed(6)),
      filledQuantity: dec(filled.toFixed(6)),
      remainingQuantity: dec(pending.toFixed(6)),
      limitPrice: new Decimal(String(o.price)).gt(0) ? dec(toDecString(o.price)) : null,
      triggerPrice: new Decimal(String(o.trigger_price)).gt(0) ? dec(toDecString(o.trigger_price)) : null,
      averageFillPrice: new Decimal(String(o.average_price)).gt(0) ? dec(toDecString(o.average_price)) : null,
      status: mapKiteStatus(o.status, filled, pending),
      idempotencyKey: o.tag ?? o.order_id,
      requestFingerprint: o.order_id,
      brokerAdapterId: this.adapterId,
      brokerOrderId: o.order_id,
      rejectionCode: null,
      rejectionReason: o.status_message ?? null,
      riskSnapshotJson: { kiteTag: o.tag ?? null },
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  async getOpenOrders(principalId: string, instrumentId?: string): Promise<OrderRecord[]> {
    const resp = await this.request<KiteApiOrder[]>('GET', '/orders');
    if (resp.status !== 'success' || !Array.isArray(resp.data)) return [];
    const activeStatuses = new Set([
      'OPEN',
      'TRIGGER PENDING',
      'OPEN PENDING',
      'VALIDATION PENDING',
      'PUT ORDER REQ RECEIVED',
      'MODIFY ORDER REQ RECEIVED',
      'MODIFY PENDING',
    ]);
    const out: OrderRecord[] = [];
    for (const o of resp.data) {
      if (!activeStatuses.has(o.status.toUpperCase())) continue;
      const mapped = await this.mapApiOrder(principalId, o);
      if (!instrumentId || mapped.instrumentId === instrumentId) out.push(mapped);
    }
    return out;
  }

  async getPositions(principalId: string): Promise<PositionRecord[]> {
    const resp = await this.request<{ net?: KiteApiPosition[]; day?: KiteApiPosition[] }>(
      'GET',
      '/portfolio/positions',
    );
    if (resp.status !== 'success' || !resp.data) {
      throw new Error(resp.message ?? 'Failed to fetch Kite positions');
    }
    const netRows = resp.data.net ?? [];
    const nowIso = this.now();
    const out: PositionRecord[] = [];
    for (const p of netRows) {
      const instrumentId = await this.resolveInstrumentId(p.exchange, p.tradingsymbol);
      out.push({
        principalId,
        instrumentId,
        productType: p.product as ProductType,
        netQty: dec(toDecString(p.quantity)),
        buyQty: dec(toDecString(p.buy_quantity)),
        sellQty: dec(toDecString(p.sell_quantity)),
        avgBuyPrice: dec(toDecString(p.buy_price)),
        avgSellPrice: dec(toDecString(p.sell_price)),
        realizedPnl: dec(toDecString(p.realised)),
        updatedAt: nowIso,
      });
    }
    return out;
  }

  /**
   * Read-only demat equity/ETF holdings sync via Kite Connect `/portfolio/holdings`.
   */
  async getHoldings(): Promise<BrokerHoldingSnapshot[]> {
    const resp = await this.request<
      Array<{
        tradingsymbol: string;
        exchange: string;
        isin?: string | null;
        product?: string;
        quantity: number | string;
        t1_quantity?: number | string;
        authorised_quantity?: number | string;
        collateral_quantity?: number | string;
        average_price: number | string;
        last_price: number | string;
        close_price?: number | string;
        pnl: number | string;
        day_change?: number | string;
        day_change_percentage?: number | string;
      }>
    >('GET', '/portfolio/holdings');

    if (resp.status !== 'success' || !Array.isArray(resp.data)) {
      throw new Error(resp.message ?? 'Failed to fetch Kite equity holdings');
    }

    const out: BrokerHoldingSnapshot[] = [];
    for (const h of resp.data) {
      const exchange = (h.exchange || 'NSE').toUpperCase();
      const instrumentId = await this.resolveOptionalUuidInstrumentId(exchange, h.tradingsymbol);
      out.push({
        exchange,
        tradingsymbol: h.tradingsymbol,
        isin: h.isin ?? null,
        product: h.product ?? 'CNC',
        instrumentId,
        quantity: toDecString(h.quantity),
        t1Quantity: toDecString(h.t1_quantity ?? 0),
        authorisedQuantity: toDecString(h.authorised_quantity ?? 0),
        collateralQuantity: toDecString(h.collateral_quantity ?? 0),
        averagePrice: toDecString(h.average_price),
        lastPrice: toDecString(h.last_price),
        closePrice: toDecString(h.close_price ?? 0),
        pnl: toDecString(h.pnl),
        dayChange: toDecString(h.day_change ?? 0),
        dayChangePct: toDecString(h.day_change_percentage ?? 0, 4),
      });
    }
    return out;
  }

  /**
   * Strictly read-only Mutual Fund holdings sync via Kite Coin `/mf/holdings` (MF SIP placement deferred).
   */
  async getMfHoldings(): Promise<BrokerMfHoldingSnapshot[]> {
    const resp = await this.request<
      Array<{
        folio: string;
        tradingsymbol: string;
        fund: string;
        quantity: number | string;
        average_price: number | string;
        last_price: number | string;
        pnl: number | string;
        last_price_date?: string | null;
      }>
    >('GET', '/mf/holdings');

    if (resp.status !== 'success' || !Array.isArray(resp.data)) {
      throw new Error(resp.message ?? 'Failed to fetch Kite mutual fund holdings');
    }

    return resp.data.map((m) => ({
      folio: m.folio,
      tradingsymbol: m.tradingsymbol,
      fundName: m.fund,
      quantity: toDecString(m.quantity),
      averagePrice: toDecString(m.average_price),
      lastPrice: toDecString(m.last_price),
      pnl: toDecString(m.pnl),
      lastPriceDate: m.last_price_date ? m.last_price_date.slice(0, 10) : null,
    }));
  }

  async verifySession(totpCode: string): Promise<{ healthy: boolean; message?: string }> {
    if (!/^\d{6}$/.test(totpCode)) {
      return { healthy: false, message: 'Invalid TOTP format generated for Kite session check' };
    }
    const resp = await this.request<{ user_id?: string; exchanges?: string[] }>('GET', '/user/profile');
    if (resp.status !== 'success' || !resp.data?.user_id) {
      return {
        healthy: false,
        message: resp.message ?? 'Kite /user/profile failed; regenerate daily access token',
      };
    }
    return { healthy: true };
  }

  verifyPostbackChecksum(orderId: string, orderTimestamp: string, checksum: string): boolean {
    if (!this.apiSecret) return false;
    return verifyKitePostbackChecksum({
      orderId,
      orderTimestamp,
      checksum,
      apiSecret: this.apiSecret,
    });
  }
}
