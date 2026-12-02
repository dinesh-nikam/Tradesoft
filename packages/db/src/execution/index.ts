import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type {
  DecimalString,
  ExchangeSegment,
  KillSwitchRecord,
  KillSwitchScope,
  OrderRecord,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionRecord,
  ProductType,
  RiskPolicyConfig,
} from '@tradesoft/contracts';
import type { DailyPnl, InstrumentMeta, PositionSnapshot } from '@tradesoft/domain';
import { recordAudit } from '../audit.ts';

function dec(v: string): DecimalString {
  return v as DecimalString;
}

interface OrderRow {
  order_id: string;
  parent_order_id: string | null;
  principal_id: string;
  strategy_id: string | null;
  instrument_id: string;
  exchange: string;
  side: string;
  order_type: string;
  product_type: string;
  quantity: string;
  filled_quantity: string;
  remaining_quantity: string;
  limit_price: string | null;
  trigger_price: string | null;
  average_fill_price: string | null;
  status: string;
  idempotency_key: string;
  request_fingerprint: string;
  broker_adapter_id: string;
  broker_order_id: string | null;
  rejection_code: string | null;
  rejection_reason: string | null;
  risk_snapshot_json: Record<string, unknown>;
  version: number;
  created_at: Date;
  updated_at: Date;
}

function mapOrderRow(r: OrderRow): OrderRecord {
  return {
    orderId: r.order_id,
    parentOrderId: r.parent_order_id,
    principalId: r.principal_id,
    strategyId: r.strategy_id,
    instrumentId: r.instrument_id,
    exchange: r.exchange as ExchangeSegment,
    side: r.side as OrderSide,
    orderType: r.order_type as OrderType,
    productType: r.product_type as ProductType,
    quantity: dec(r.quantity),
    filledQuantity: dec(r.filled_quantity),
    remainingQuantity: dec(r.remaining_quantity),
    limitPrice: r.limit_price !== null ? dec(r.limit_price) : null,
    triggerPrice: r.trigger_price !== null ? dec(r.trigger_price) : null,
    averageFillPrice: r.average_fill_price !== null ? dec(r.average_fill_price) : null,
    status: r.status as OrderStatus,
    idempotencyKey: r.idempotency_key,
    requestFingerprint: r.request_fingerprint,
    brokerAdapterId: r.broker_adapter_id,
    brokerOrderId: r.broker_order_id,
    rejectionCode: r.rejection_code,
    rejectionReason: r.rejection_reason,
    riskSnapshotJson: r.risk_snapshot_json ?? {},
    version: r.version,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function acquireExecutionAdvisoryLock(
  c: pg.ClientBase,
  principalId: string,
  instrumentId: string,
): Promise<void> {
  await c.query('select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [principalId, instrumentId]);
}

export async function findOrderByIdempotencyKey(
  c: pg.ClientBase,
  principalId: string,
  idempotencyKey: string,
): Promise<OrderRecord | null> {
  const { rows } = await c.query<OrderRow>(
    `select order_id::text, parent_order_id::text, principal_id::text, strategy_id,
            instrument_id::text, exchange, side, order_type, product_type,
            quantity::text, filled_quantity::text, remaining_quantity::text,
            limit_price::text, trigger_price::text, average_fill_price::text,
            status, idempotency_key, request_fingerprint, broker_adapter_id,
            broker_order_id, rejection_code, rejection_reason,
            risk_snapshot_json, version, created_at, updated_at
       from exec.order
      where principal_id = $1 and idempotency_key = $2`,
    [principalId, idempotencyKey],
  );
  return rows[0] ? mapOrderRow(rows[0]) : null;
}

export interface InsertOrderParams {
  orderId?: string | undefined;
  parentOrderId?: string | null | undefined;
  principalId: string;
  strategyId?: string | null | undefined;
  deploymentId?: string | null | undefined;
  instrumentId: string;
  exchange: string;
  side: string;
  orderType: string;
  productType: string;
  quantity: string;
  limitPrice?: string | null | undefined;
  triggerPrice?: string | null | undefined;
  arrivalPrice?: string | null | undefined;
  algoId?: string | null | undefined;
  segment?: string | null | undefined;
  parentBasketId?: string | null | undefined;
  isExitPriority?: boolean | undefined;
  status: OrderStatus;
  idempotencyKey: string;
  requestFingerprint: string;
  brokerAdapterId: string;
  rejectionCode?: string | null | undefined;
  rejectionReason?: string | null | undefined;
  riskSnapshotJson?: Record<string, unknown> | undefined;
}

export async function insertOrderRecord(c: pg.ClientBase, p: InsertOrderParams): Promise<OrderRecord> {
  const { rows } = await c.query<OrderRow>(
    `insert into exec.order (
       order_id, parent_order_id, principal_id, strategy_id, deployment_id,
       instrument_id, exchange, side, order_type, product_type,
       quantity, filled_quantity, remaining_quantity, limit_price, trigger_price,
       arrival_price, algo_id, segment, parent_basket_id, is_exit_priority,
       status, idempotency_key, request_fingerprint, broker_adapter_id,
       rejection_code, rejection_reason, risk_snapshot_json
     ) values (
       coalesce($1::uuid, gen_random_uuid()), $2::uuid, $3::uuid, $4, $5::uuid,
       $6::uuid, $7, $8, $9, $10,
       $11::numeric, 0, $11::numeric, $12::numeric, $13::numeric,
       $14::numeric, $15, $16, $17::uuid, $18,
       $19, $20, $21, $22,
       $23, $24, coalesce($25::jsonb, '{}')
     )
     returning order_id::text, parent_order_id::text, principal_id::text, strategy_id,
               instrument_id::text, exchange, side, order_type, product_type,
               quantity::text, filled_quantity::text, remaining_quantity::text,
               limit_price::text, trigger_price::text, average_fill_price::text,
               status, idempotency_key, request_fingerprint, broker_adapter_id,
               broker_order_id, rejection_code, rejection_reason,
               risk_snapshot_json, version, created_at, updated_at`,
    [
      p.orderId ?? null,
      p.parentOrderId ?? null,
      p.principalId,
      p.strategyId ?? null,
      p.deploymentId ?? null,
      p.instrumentId,
      p.exchange,
      p.side,
      p.orderType,
      p.productType,
      p.quantity,
      p.limitPrice ?? null,
      p.triggerPrice ?? null,
      p.arrivalPrice ?? null,
      p.algoId ?? null,
      p.segment ?? null,
      p.parentBasketId ?? null,
      p.isExitPriority ?? false,
      p.status,
      p.idempotencyKey,
      p.requestFingerprint,
      p.brokerAdapterId,
      p.rejectionCode ?? null,
      p.rejectionReason ?? null,
      p.riskSnapshotJson ? JSON.stringify(p.riskSnapshotJson) : '{}',
    ],
  );
  return mapOrderRow(rows[0]!);
}

export async function updateOrderStatusOptimistic(
  c: pg.ClientBase,
  orderId: string,
  expectedVersion: number,
  patch: {
    status: OrderStatus;
    brokerOrderId?: string | null | undefined;
    filledQuantity?: string | undefined;
    remainingQuantity?: string | undefined;
    averageFillPrice?: string | null | undefined;
    rejectionCode?: string | null | undefined;
    rejectionReason?: string | null | undefined;
  },
): Promise<OrderRecord> {
  const { rows } = await c.query<OrderRow>(
    `update exec.order
        set status = $3,
            broker_order_id = coalesce($4, broker_order_id),
            filled_quantity = coalesce($5::numeric, filled_quantity),
            remaining_quantity = coalesce($6::numeric, remaining_quantity),
            average_fill_price = coalesce($7::numeric, average_fill_price),
            rejection_code = coalesce($8, rejection_code),
            rejection_reason = coalesce($9, rejection_reason),
            version = version + 1,
            updated_at = now()
      where order_id = $1::uuid and version = $2
      returning order_id::text, parent_order_id::text, principal_id::text, strategy_id,
                instrument_id::text, exchange, side, order_type, product_type,
                quantity::text, filled_quantity::text, remaining_quantity::text,
                limit_price::text, trigger_price::text, average_fill_price::text,
                status, idempotency_key, request_fingerprint, broker_adapter_id,
                broker_order_id, rejection_code, rejection_reason,
                risk_snapshot_json, version, created_at, updated_at`,
    [
      orderId,
      expectedVersion,
      patch.status,
      patch.brokerOrderId ?? null,
      patch.filledQuantity ?? null,
      patch.remainingQuantity ?? null,
      patch.averageFillPrice ?? null,
      patch.rejectionCode ?? null,
      patch.rejectionReason ?? null,
    ],
  );
  if (!rows[0]) {
    throw new Error(`Optimistic lock failure on exec.order ${orderId} (expected version ${expectedVersion})`);
  }
  return mapOrderRow(rows[0]);
}

export async function recordOrderFillAndUpdatePosition(
  c: pg.ClientBase,
  params: {
    orderId: string;
    principalId: string;
    instrumentId: string;
    productType: ProductType;
    side: OrderSide;
    brokerFillId: string;
    fillQty: string;
    fillPrice: string;
    fillTimestamp: string;
    rawPayloadHash: string;
  },
): Promise<void> {
  const inserted = await c.query<{ fill_id: string }>(
    `insert into exec.fill (
       order_id, broker_fill_id, fill_qty, fill_price, fill_timestamp, raw_payload_hash
     ) values ($1::uuid, $2, $3::numeric, $4::numeric, $5::timestamptz, $6)
     on conflict (order_id, broker_fill_id) do nothing
     returning fill_id::text`,
    [
      params.orderId,
      params.brokerFillId,
      params.fillQty,
      params.fillPrice,
      params.fillTimestamp,
      params.rawPayloadHash,
    ],
  );
  if (inserted.rows.length === 0) return;

  const existing = await c.query<{
    net_qty: string;
    buy_qty: string;
    sell_qty: string;
    avg_buy_price: string;
    avg_sell_price: string;
    realized_pnl: string;
  }>(
    `select net_qty::text, buy_qty::text, sell_qty::text,
            avg_buy_price::text, avg_sell_price::text, realized_pnl::text
       from exec.position
      where principal_id = $1::uuid and instrument_id = $2::uuid and product_type = $3
      for update`,
    [params.principalId, params.instrumentId, params.productType],
  );

  const fq = new Decimal(params.fillQty);
  const fp = new Decimal(params.fillPrice);

  let netQty = new Decimal(existing.rows[0]?.net_qty ?? '0');
  let buyQty = new Decimal(existing.rows[0]?.buy_qty ?? '0');
  let sellQty = new Decimal(existing.rows[0]?.sell_qty ?? '0');
  let avgBuy = new Decimal(existing.rows[0]?.avg_buy_price ?? '0');
  let avgSell = new Decimal(existing.rows[0]?.avg_sell_price ?? '0');
  let realized = new Decimal(existing.rows[0]?.realized_pnl ?? '0');

  if (params.side === 'BUY') {
    if (netQty.isNegative() && avgSell.gt(0)) {
      const closed = Decimal.min(fq, netQty.abs());
      realized = realized.plus(avgSell.minus(fp).times(closed));
    }
    const newBuyQty = buyQty.plus(fq);
    avgBuy = newBuyQty.gt(0) ? buyQty.times(avgBuy).plus(fq.times(fp)).dividedBy(newBuyQty) : fp;
    buyQty = newBuyQty;
    netQty = netQty.plus(fq);
  } else {
    if (netQty.gt(0) && avgBuy.gt(0)) {
      const closed = Decimal.min(fq, netQty);
      realized = realized.plus(fp.minus(avgBuy).times(closed));
    }
    const newSellQty = sellQty.plus(fq);
    avgSell = newSellQty.gt(0) ? sellQty.times(avgSell).plus(fq.times(fp)).dividedBy(newSellQty) : fp;
    sellQty = newSellQty;
    netQty = netQty.minus(fq);
  }

  await c.query(
    `insert into exec.position (
       principal_id, instrument_id, product_type,
       net_qty, buy_qty, sell_qty, avg_buy_price, avg_sell_price, realized_pnl, updated_at
     ) values ($1::uuid, $2::uuid, $3, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::numeric, now())
     on conflict (principal_id, instrument_id, product_type) do update
       set net_qty = excluded.net_qty,
           buy_qty = excluded.buy_qty,
           sell_qty = excluded.sell_qty,
           avg_buy_price = excluded.avg_buy_price,
           avg_sell_price = excluded.avg_sell_price,
           realized_pnl = excluded.realized_pnl,
           updated_at = now()`,
    [
      params.principalId,
      params.instrumentId,
      params.productType,
      netQty.toFixed(6),
      buyQty.toFixed(6),
      sellQty.toFixed(6),
      avgBuy.toFixed(6),
      avgSell.toFixed(6),
      realized.toFixed(6),
    ],
  );
}

export interface LoadedRiskContext {
  policy: RiskPolicyConfig;
  killSwitches: KillSwitchRecord[];
  instrumentMeta: InstrumentMeta;
  currentPosition: PositionSnapshot | null;
  openOrders: OrderRecord[];
  dailyPnl: DailyPnl;
}

export async function loadExecutionRiskContext(
  c: pg.ClientBase,
  principalId: string,
  instrumentId: string,
  strategyId?: string | null,
): Promise<LoadedRiskContext> {
  const policyRes = await c.query<{
    policy_id: string;
    principal_id: string;
    max_order_qty: string;
    max_order_notional: string;
    max_price_deviation_bps: string;
    max_position_qty: string;
    max_underlying_notional: string;
    max_daily_loss: string;
    max_open_orders_per_instrument: number;
    allowed_exchanges: string[];
    allow_market_orders_on_derivatives: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `select policy_id::text, principal_id::text,
            max_order_qty::text, max_order_notional::text, max_price_deviation_bps::text,
            max_position_qty::text, max_underlying_notional::text, max_daily_loss::text,
            max_open_orders_per_instrument, allowed_exchanges,
            allow_market_orders_on_derivatives, created_at, updated_at
       from exec.risk_policy
      where principal_id = $1::uuid`,
    [principalId],
  );

  const nowIso = new Date().toISOString();
  const pr = policyRes.rows[0];
  const policy: RiskPolicyConfig = pr
    ? {
        policyId: pr.policy_id,
        principalId: pr.principal_id,
        maxOrderQty: dec(pr.max_order_qty),
        maxOrderNotional: dec(pr.max_order_notional),
        maxPriceDeviationBps: dec(pr.max_price_deviation_bps),
        maxPositionQty: dec(pr.max_position_qty),
        maxUnderlyingNotional: dec(pr.max_underlying_notional),
        maxDailyLoss: dec(pr.max_daily_loss),
        maxOpenOrdersPerInstrument: pr.max_open_orders_per_instrument,
        allowedExchanges: (pr.allowed_exchanges.length > 0
          ? pr.allowed_exchanges
          : ['NSE', 'BSE', 'NFO', 'MCX']) as ExchangeSegment[],
        allowMarketOrdersOnDerivatives: pr.allow_market_orders_on_derivatives,
        createdAt: pr.created_at.toISOString(),
        updatedAt: pr.updated_at.toISOString(),
      }
    : {
        policyId: 'default-fail-safe',
        principalId,
        maxOrderQty: dec('100000'),
        maxOrderNotional: dec('10000000'),
        maxPriceDeviationBps: dec('500'),
        maxPositionQty: dec('100000'),
        maxUnderlyingNotional: dec('20000000'),
        maxDailyLoss: dec('100000'),
        maxOpenOrdersPerInstrument: 20,
        allowedExchanges: ['NSE', 'BSE', 'NFO', 'MCX'],
        allowMarketOrdersOnDerivatives: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

  const ksRes = await c.query<{
    kill_switch_id: string;
    scope: string;
    principal_id: string | null;
    strategy_id: string | null;
    engaged: boolean;
    reason: string;
    engaged_at: Date | null;
    disengaged_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `select kill_switch_id::text, scope, principal_id::text, strategy_id,
            engaged, reason, engaged_at, disengaged_at, created_at, updated_at
       from exec.kill_switch
      where engaged = true
        and (
          scope = 'GLOBAL'
          or (scope = 'PRINCIPAL' and principal_id = $1::uuid)
          or (scope = 'STRATEGY' and ($2::text is not null and strategy_id = $2::text))
        )`,
    [principalId, strategyId ?? null],
  );

  const killSwitches: KillSwitchRecord[] = ksRes.rows.map((k) => ({
    killSwitchId: k.kill_switch_id,
    scope: k.scope as KillSwitchScope,
    principalId: k.principal_id,
    strategyId: k.strategy_id,
    engaged: k.engaged,
    reason: k.reason,
    engagedAt: k.engaged_at?.toISOString() ?? null,
    disengagedAt: k.disengaged_at?.toISOString() ?? null,
    createdAt: k.created_at.toISOString(),
    updatedAt: k.updated_at.toISOString(),
  }));

  const instRes = await c.query<{
    id: string;
    status: string;
    lot_size: number;
    underlying_id: string | null;
    tick_size: string;
  }>(
    `select id::text, status, lot_size, underlying_id::text, tick_size::text
       from ref.instrument
      where id = $1::uuid`,
    [instrumentId],
  );
  const inst = instRes.rows[0];
  const instrumentMeta: InstrumentMeta = inst
    ? {
        instrumentId: inst.id,
        status: inst.status,
        lotSize: String(inst.lot_size),
        underlyingId: inst.underlying_id,
        tickSize: inst.tick_size,
      }
    : {
        instrumentId,
        status: 'SUSPENDED',
        lotSize: '1',
        underlyingId: null,
        tickSize: '0.05',
      };

  const posRes = await c.query<{ net_qty: string; realized_pnl: string }>(
    `select coalesce(sum(net_qty), 0)::text as net_qty,
            coalesce(sum(realized_pnl), 0)::text as realized_pnl
       from exec.position
      where principal_id = $1::uuid and instrument_id = $2::uuid`,
    [principalId, instrumentId],
  );
  const posRow = posRes.rows[0];
  const currentPosition: PositionSnapshot | null = posRow
    ? { netQty: posRow.net_qty, realizedPnl: posRow.realized_pnl, unrealizedPnl: '0' }
    : null;

  const totalPnlRes = await c.query<{ realized_pnl: string }>(
    `select coalesce(sum(realized_pnl), 0)::text as realized_pnl
       from exec.position
      where principal_id = $1::uuid`,
    [principalId],
  );
  const dailyPnl: DailyPnl = {
    realizedPnl: totalPnlRes.rows[0]?.realized_pnl ?? '0',
    unrealizedPnl: '0',
  };

  const openOrders = await listExecOpenOrders(c, principalId, instrumentId);

  return { policy, killSwitches, instrumentMeta, currentPosition, openOrders, dailyPnl };
}

export async function listExecOpenOrders(
  c: pg.ClientBase,
  principalId: string,
  instrumentId?: string,
): Promise<OrderRecord[]> {
  const { rows } = await c.query<OrderRow>(
    `select order_id::text, parent_order_id::text, principal_id::text, strategy_id,
            instrument_id::text, exchange, side, order_type, product_type,
            quantity::text, filled_quantity::text, remaining_quantity::text,
            limit_price::text, trigger_price::text, average_fill_price::text,
            status, idempotency_key, request_fingerprint, broker_adapter_id,
            broker_order_id, rejection_code, rejection_reason,
            risk_snapshot_json, version, created_at, updated_at
       from exec.order
      where principal_id = $1::uuid
        and ($2::uuid is null or instrument_id = $2::uuid)
        and status in ('CREATED','RISK_APPROVED','SUBMITTING','OPEN','PARTIAL_FILL','CANCEL_PENDING')
      order by created_at desc`,
    [principalId, instrumentId ?? null],
  );
  return rows.map(mapOrderRow);
}

export async function listExecPositions(c: pg.ClientBase, principalId: string): Promise<PositionRecord[]> {
  const { rows } = await c.query<{
    principal_id: string;
    instrument_id: string;
    product_type: string;
    net_qty: string;
    buy_qty: string;
    sell_qty: string;
    avg_buy_price: string;
    avg_sell_price: string;
    realized_pnl: string;
    updated_at: Date;
  }>(
    `select principal_id::text, instrument_id::text, product_type,
            net_qty::text, buy_qty::text, sell_qty::text,
            avg_buy_price::text, avg_sell_price::text, realized_pnl::text, updated_at
       from exec.position
      where principal_id = $1::uuid
      order by updated_at desc`,
    [principalId],
  );
  return rows.map((r) => ({
    principalId: r.principal_id,
    instrumentId: r.instrument_id,
    productType: r.product_type as ProductType,
    netQty: dec(r.net_qty),
    buyQty: dec(r.buy_qty),
    sellQty: dec(r.sell_qty),
    avgBuyPrice: dec(r.avg_buy_price),
    avgSellPrice: dec(r.avg_sell_price),
    realizedPnl: dec(r.realized_pnl),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function engageKillSwitch(
  c: pg.ClientBase,
  params: {
    scope: KillSwitchScope;
    principalId?: string | null | undefined;
    strategyId?: string | null | undefined;
    reason: string;
    actorUserId?: string | null | undefined;
    correlationId?: string | undefined;
  },
): Promise<KillSwitchRecord> {
  const { rows } = await c.query<{
    kill_switch_id: string;
    scope: string;
    principal_id: string | null;
    strategy_id: string | null;
    engaged: boolean;
    reason: string;
    engaged_at: Date | null;
    disengaged_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `insert into exec.kill_switch (scope, principal_id, strategy_id, engaged, reason, engaged_at)
     values ($1, $2::uuid, $3, true, $4, now())
     returning kill_switch_id::text, scope, principal_id::text, strategy_id,
               engaged, reason, engaged_at, disengaged_at, created_at, updated_at`,
    [params.scope, params.principalId ?? null, params.strategyId ?? null, params.reason],
  );
  const k = rows[0]!;
  await recordAudit(c, {
    action: 'killswitch.engaged',
    entityType: 'kill_switch',
    entityId: k.kill_switch_id,
    actorType: params.actorUserId ? 'USER' : 'SYSTEM',
    actorUserId: params.actorUserId ?? null,
    after: { scope: k.scope, principalId: k.principal_id, strategyId: k.strategy_id, reason: k.reason },
    correlationId: params.correlationId ?? randomUUID(),
  });
  return {
    killSwitchId: k.kill_switch_id,
    scope: k.scope as KillSwitchScope,
    principalId: k.principal_id,
    strategyId: k.strategy_id,
    engaged: k.engaged,
    reason: k.reason,
    engagedAt: k.engaged_at?.toISOString() ?? null,
    disengagedAt: k.disengaged_at?.toISOString() ?? null,
    createdAt: k.created_at.toISOString(),
    updatedAt: k.updated_at.toISOString(),
  };
}

export async function disengageKillSwitch(
  c: pg.ClientBase,
  killSwitchId: string,
  actorUserId: string | null,
  reason: string,
  correlationId?: string,
): Promise<KillSwitchRecord | null> {
  const { rows } = await c.query<{
    kill_switch_id: string;
    scope: string;
    principal_id: string | null;
    strategy_id: string | null;
    engaged: boolean;
    reason: string;
    engaged_at: Date | null;
    disengaged_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `update exec.kill_switch
        set engaged = false,
            disengaged_at = now(),
            reason = $2,
            updated_at = now()
      where kill_switch_id = $1::uuid
      returning kill_switch_id::text, scope, principal_id::text, strategy_id,
                engaged, reason, engaged_at, disengaged_at, created_at, updated_at`,
    [killSwitchId, reason],
  );
  const k = rows[0];
  if (!k) return null;
  await recordAudit(c, {
    action: 'killswitch.disengaged',
    entityType: 'kill_switch',
    entityId: k.kill_switch_id,
    actorType: actorUserId ? 'USER' : 'SYSTEM',
    actorUserId,
    after: { engaged: false, reason },
    correlationId: correlationId ?? randomUUID(),
  });
  return {
    killSwitchId: k.kill_switch_id,
    scope: k.scope as KillSwitchScope,
    principalId: k.principal_id,
    strategyId: k.strategy_id,
    engaged: k.engaged,
    reason: k.reason,
    engagedAt: k.engaged_at?.toISOString() ?? null,
    disengagedAt: k.disengaged_at?.toISOString() ?? null,
    createdAt: k.created_at.toISOString(),
    updatedAt: k.updated_at.toISOString(),
  };
}

export async function listKillSwitches(c: pg.ClientBase, activeOnly = false): Promise<KillSwitchRecord[]> {
  const { rows } = await c.query<{
    kill_switch_id: string;
    scope: string;
    principal_id: string | null;
    strategy_id: string | null;
    engaged: boolean;
    reason: string;
    engaged_at: Date | null;
    disengaged_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `select kill_switch_id::text, scope, principal_id::text, strategy_id,
            engaged, reason, engaged_at, disengaged_at, created_at, updated_at
       from exec.kill_switch
      where ($1::boolean = false or engaged = true)
      order by created_at desc`,
    [activeOnly],
  );
  return rows.map((k) => ({
    killSwitchId: k.kill_switch_id,
    scope: k.scope as KillSwitchScope,
    principalId: k.principal_id,
    strategyId: k.strategy_id,
    engaged: k.engaged,
    reason: k.reason,
    engagedAt: k.engaged_at?.toISOString() ?? null,
    disengagedAt: k.disengaged_at?.toISOString() ?? null,
    createdAt: k.created_at.toISOString(),
    updatedAt: k.updated_at.toISOString(),
  }));
}

export async function recordShadowOrder(
  c: pg.ClientBase,
  params: {
    deploymentId: string;
    principalId: string;
    instrumentId: string;
    exchange: string;
    side: OrderSide;
    orderType: OrderType;
    quantity: string;
    arrivalPrice: string;
    l1BidPrice: string;
    l1AskPrice: string;
    simulatedFillPrice: string;
    slippageBps: string;
    assumedSlippageBps: string;
    implementationShortfall: string;
    signalParityMatched: boolean;
    sessionDate: string;
  },
): Promise<string> {
  const { rows } = await c.query<{ shadow_order_id: string }>(
    `insert into exec.shadow_order (
       deployment_id, principal_id, instrument_id, exchange, side, order_type,
       quantity, arrival_price, l1_bid_price, l1_ask_price, simulated_fill_price,
       slippage_bps, assumed_slippage_bps, implementation_shortfall,
       signal_parity_matched, session_date
     ) values (
       $1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
       $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric,
       $12::numeric, $13::numeric, $14::numeric, $15, $16::date
     )
     returning shadow_order_id::text`,
    [
      params.deploymentId,
      params.principalId,
      params.instrumentId,
      params.exchange,
      params.side,
      params.orderType,
      params.quantity,
      params.arrivalPrice,
      params.l1BidPrice,
      params.l1AskPrice,
      params.simulatedFillPrice,
      params.slippageBps,
      params.assumedSlippageBps,
      params.implementationShortfall,
      params.signalParityMatched,
      params.sessionDate,
    ],
  );

  // Recompute cumulative shadow metrics on strat.deployment
  await c.query(
    `update strat.deployment d
        set shadow_trades = sub.cnt,
            shadow_trading_days = sub.days,
            shadow_slippage_ratio = case
              when d.assumed_slippage_bps > 0 then round(sub.avg_slip / d.assumed_slippage_bps, 8)
              else 1
            end,
            signal_parity_pct = sub.parity_pct,
            updated_at = now()
       from (
         select count(*)::int as cnt,
                count(distinct session_date)::int as days,
                coalesce(avg(slippage_bps), 0) as avg_slip,
                round(100.0 * count(*) filter (where signal_parity_matched) / greatest(count(*), 1), 4) as parity_pct
           from exec.shadow_order
          where deployment_id = $1::uuid
       ) sub
      where d.id = $1::uuid`,
    [params.deploymentId],
  );

  return rows[0]!.shadow_order_id;
}

export async function createMultiLegBasket(
  c: pg.ClientBase,
  params: {
    clientBasketKey: string;
    principalId: string;
    strategyId?: string | null | undefined;
    legCount: number;
  },
): Promise<string> {
  const { rows } = await c.query<{ basket_id: string }>(
    `insert into exec.multi_leg_basket (client_basket_key, principal_id, strategy_id, leg_count, status)
     values ($1, $2::uuid, $3, $4, 'PENDING')
     on conflict (principal_id, client_basket_key) do update
       set updated_at = now()
     returning basket_id::text`,
    [params.clientBasketKey, params.principalId, params.strategyId ?? null, params.legCount],
  );
  return rows[0]!.basket_id;
}

export async function updateMultiLegBasketStatus(
  c: pg.ClientBase,
  basketId: string,
  status: 'PENDING' | 'HEDGED' | 'PARTIAL_RECOVERY' | 'FLATTENED' | 'FAILED',
  hedgeRecoveryMs?: number | null,
  failureReason?: string | null,
): Promise<void> {
  await c.query(
    `update exec.multi_leg_basket
        set status = $2,
            hedge_recovery_ms = coalesce($3, hedge_recovery_ms),
            failure_reason = coalesce($4, failure_reason),
            updated_at = now()
      where basket_id = $1::uuid`,
    [basketId, status, hedgeRecoveryMs ?? null, failureReason ?? null],
  );
}

export async function upsertBrokerSession(
  c: pg.ClientBase,
  params: {
    brokerAdapterId: string;
    sessionDate: string;
    egressIp: string;
    status: 'READY' | 'FAILED' | 'STALE';
    errorMessage?: string | null | undefined;
  },
): Promise<void> {
  await c.query(
    `insert into exec.broker_session (broker_adapter_id, session_date, egress_ip, status, error_message, verified_at)
     values ($1, $2::date, $3, $4, $5, now())
     on conflict (broker_adapter_id, session_date) do update
       set egress_ip = excluded.egress_ip,
           status = excluded.status,
           error_message = excluded.error_message,
           verified_at = now()`,
    [params.brokerAdapterId, params.sessionDate, params.egressIp, params.status, params.errorMessage ?? null],
  );
}

export interface ShadowOrderView {
  shadowOrderId: string;
  deploymentId: string;
  strategyCode: string;
  instrumentId: string;
  symbol: string;
  exchange: string;
  side: string;
  orderType: string;
  quantity: string;
  arrivalPrice: string;
  l1BidPrice: string;
  l1AskPrice: string;
  simulatedFillPrice: string;
  slippageBps: string;
  assumedSlippageBps: string;
  implementationShortfall: string;
  signalParityMatched: boolean;
  status: string;
  sessionDate: string;
  createdAt: string;
}

export async function listShadowOrders(
  c: pg.ClientBase,
  limit = 50,
  deploymentId?: string,
): Promise<ShadowOrderView[]> {
  const { rows } = await c.query<{
    shadow_order_id: string;
    deployment_id: string;
    strategy_code: string;
    instrument_id: string;
    symbol: string;
    exchange: string;
    side: string;
    order_type: string;
    quantity: string;
    arrival_price: string;
    l1_bid_price: string;
    l1_ask_price: string;
    simulated_fill_price: string;
    slippage_bps: string;
    assumed_slippage_bps: string;
    implementation_shortfall: string;
    signal_parity_matched: boolean;
    status: string;
    session_date: string;
    created_at: Date;
  }>(
    `select s.shadow_order_id::text,
            s.deployment_id::text,
            coalesce(d.strategy_code, 'MANUAL') as strategy_code,
            s.instrument_id::text,
            coalesce(i.symbol, s.instrument_id::text) as symbol,
            s.exchange,
            s.side,
            s.order_type,
            s.quantity::text,
            s.arrival_price::text,
            s.l1_bid_price::text,
            s.l1_ask_price::text,
            s.simulated_fill_price::text,
            s.slippage_bps::text,
            s.assumed_slippage_bps::text,
            s.implementation_shortfall::text,
            s.signal_parity_matched,
            s.status,
            s.session_date::text,
            s.created_at
       from exec.shadow_order s
       left join strat.deployment d on d.id = s.deployment_id
       left join ref.instrument i on i.id = s.instrument_id
      where ($1::uuid is null or s.deployment_id = $1::uuid)
      order by s.created_at desc
      limit $2`,
    [deploymentId ?? null, limit],
  );
  return rows.map((r) => ({
    shadowOrderId: r.shadow_order_id,
    deploymentId: r.deployment_id,
    strategyCode: r.strategy_code,
    instrumentId: r.instrument_id,
    symbol: r.symbol,
    exchange: r.exchange,
    side: r.side,
    orderType: r.order_type,
    quantity: dec(r.quantity),
    arrivalPrice: dec(r.arrival_price),
    l1BidPrice: dec(r.l1_bid_price),
    l1AskPrice: dec(r.l1_ask_price),
    simulatedFillPrice: dec(r.simulated_fill_price),
    slippageBps: dec(r.slippage_bps),
    assumedSlippageBps: dec(r.assumed_slippage_bps),
    implementationShortfall: dec(r.implementation_shortfall),
    signalParityMatched: r.signal_parity_matched,
    status: r.status,
    sessionDate: r.session_date,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function findOrderByBrokerId(
  c: pg.ClientBase,
  brokerAdapterId: string,
  brokerOrderId: string,
): Promise<OrderRecord | null> {
  const { rows } = await c.query<OrderRow>(
    `select order_id::text, parent_order_id::text, principal_id::text, strategy_id,
            instrument_id::text, exchange, side, order_type, product_type,
            quantity::text, filled_quantity::text, remaining_quantity::text,
            limit_price::text, trigger_price::text, average_fill_price::text,
            status, idempotency_key, request_fingerprint, broker_adapter_id,
            broker_order_id, rejection_code, rejection_reason,
            risk_snapshot_json, version, created_at, updated_at
       from exec.order
      where broker_adapter_id = $1 and broker_order_id = $2`,
    [brokerAdapterId, brokerOrderId],
  );
  return rows[0] ? mapOrderRow(rows[0]) : null;
}

export async function resolveInstrumentIdBySymbol(
  c: pg.ClientBase,
  exchange: string,
  symbol: string,
): Promise<string | null> {
  const { rows } = await c.query<{ id: string }>(
    `select i.id::text as id
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
      where upper(e.code) = upper($1) and upper(i.symbol) = upper($2) and i.status = 'ACTIVE'
      limit 1`,
    [exchange, symbol],
  );
  return rows[0]?.id ?? null;
}

export async function resolveSymbolByInstrumentId(
  c: pg.ClientBase,
  instrumentId: string,
): Promise<{ exchange: string; symbol: string } | null> {
  const { rows } = await c.query<{ exchange: string; symbol: string }>(
    `select upper(e.code) as exchange, i.symbol
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
      where i.id = $1::uuid
      limit 1`,
    [instrumentId],
  );
  return rows[0] ?? null;
}

export interface BrokerSessionView {
  sessionId: string;
  brokerAdapterId: string;
  sessionDate: string;
  egressIp: string;
  status: 'READY' | 'FAILED' | 'STALE';
  verifiedAt: string;
  errorMessage: string | null;
}

export async function getLatestBrokerSession(
  c: pg.ClientBase,
  brokerAdapterId: string,
): Promise<BrokerSessionView | null> {
  const { rows } = await c.query<{
    session_id: string;
    broker_adapter_id: string;
    session_date: string;
    egress_ip: string;
    status: string;
    verified_at: Date;
    error_message: string | null;
  }>(
    `select session_id::text, broker_adapter_id, session_date::text, egress_ip,
            status, verified_at, error_message
       from exec.broker_session
      where broker_adapter_id = $1
      order by session_date desc, verified_at desc
      limit 1`,
    [brokerAdapterId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    sessionId: r.session_id,
    brokerAdapterId: r.broker_adapter_id,
    sessionDate: r.session_date,
    egressIp: r.egress_ip,
    status: r.status as BrokerSessionView['status'],
    verifiedAt: r.verified_at.toISOString(),
    errorMessage: r.error_message,
  };
}

export interface NfoUnderlyingSummary {
  underlyingId: string;
  symbol: string;
  spotPrice: DecimalString | null;
  expiries: string[];
}

export interface NfoOptionContractRow {
  instrumentId: string;
  symbol: string;
  underlyingId: string;
  underlyingSymbol: string;
  expiryDate: string;
  strikePrice: DecimalString;
  optionType: 'C' | 'P';
  lotSize: number;
  tickSize: DecimalString;
  spotPrice: DecimalString | null;
  lastClose: DecimalString | null;
  lastVolume: DecimalString | null;
  lastOpenInterest: DecimalString | null;
}

export async function listNfoOptionUnderlyings(c: pg.ClientBase): Promise<NfoUnderlyingSummary[]> {
  const { rows } = await c.query<{
    underlying_id: string;
    symbol: string;
    spot_price: string | null;
    expiries: string[];
  }>(
    `select u.id::text as underlying_id,
            u.symbol as symbol,
            sb.close::text as spot_price,
            array_agg(distinct i.expiry_date::text order by i.expiry_date::text) as expiries
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
       join ref.instrument u on u.id = i.underlying_id
       left join lateral (
         select b.close
           from md.market_bar b
          where b.instrument_id = u.id
          order by b.bucket_start desc
          limit 1
       ) sb on true
      where upper(e.code) = 'NFO'
        and i.instrument_type = 'OPTION'
        and i.status = 'ACTIVE'
        and i.expiry_date is not null
        and i.strike_price is not null
        and i.option_type in ('C', 'P')
      group by u.id, u.symbol, sb.close
      order by u.symbol asc`,
  );
  return rows.map((r) => ({
    underlyingId: r.underlying_id,
    symbol: r.symbol,
    spotPrice: r.spot_price !== null ? dec(r.spot_price) : null,
    expiries: r.expiries,
  }));
}

export async function listNfoOptionContracts(
  c: pg.ClientBase,
  underlyingSymbol: string,
  expiryDate?: string,
): Promise<NfoOptionContractRow[]> {
  const params: unknown[] = [underlyingSymbol];
  let expiryClause = '';
  if (expiryDate) {
    params.push(expiryDate);
    expiryClause = `and i.expiry_date = $${params.length}::date`;
  }
  const { rows } = await c.query<{
    instrument_id: string;
    symbol: string;
    underlying_id: string;
    underlying_symbol: string;
    expiry_date: string;
    strike_price: string;
    option_type: string;
    lot_size: number;
    tick_size: string;
    spot_price: string | null;
    last_close: string | null;
    last_volume: string | null;
    last_open_interest: string | null;
  }>(
    `select i.id::text as instrument_id,
            i.symbol,
            u.id::text as underlying_id,
            u.symbol as underlying_symbol,
            i.expiry_date::text as expiry_date,
            i.strike_price::text as strike_price,
            i.option_type,
            i.lot_size,
            i.tick_size::text as tick_size,
            sb.close::text as spot_price,
            ob.close::text as last_close,
            ob.volume::text as last_volume,
            ob.open_interest::text as last_open_interest
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
       join ref.instrument u on u.id = i.underlying_id
       left join lateral (
         select b.close
           from md.market_bar b
          where b.instrument_id = u.id
          order by b.bucket_start desc
          limit 1
       ) sb on true
       left join lateral (
         select b.close, b.volume, b.open_interest
           from md.market_bar b
          where b.instrument_id = i.id
          order by b.bucket_start desc
          limit 1
       ) ob on true
      where upper(e.code) = 'NFO'
        and upper(u.symbol) = upper($1)
        and i.instrument_type = 'OPTION'
        and i.status = 'ACTIVE'
        and i.expiry_date is not null
        and i.strike_price is not null
        and i.option_type in ('C', 'P')
        ${expiryClause}
      order by i.expiry_date asc, i.strike_price asc, i.option_type asc`,
    params,
  );
  return rows.map((r) => ({
    instrumentId: r.instrument_id,
    symbol: r.symbol,
    underlyingId: r.underlying_id,
    underlyingSymbol: r.underlying_symbol,
    expiryDate: r.expiry_date,
    strikePrice: dec(r.strike_price),
    optionType: r.option_type === 'P' ? 'P' : 'C',
    lotSize: Number(r.lot_size),
    tickSize: dec(r.tick_size),
    spotPrice: r.spot_price !== null ? dec(r.spot_price) : null,
    lastClose: r.last_close !== null ? dec(r.last_close) : null,
    lastVolume: r.last_volume !== null ? dec(r.last_volume) : null,
    lastOpenInterest: r.last_open_interest !== null ? dec(r.last_open_interest) : null,
  }));
}

export interface UpsertBrokerHoldingInput {
  exchange: string;
  tradingsymbol: string;
  isin: string | null;
  product: string;
  instrumentId: string | null;
  quantity: string;
  t1Quantity: string;
  authorisedQuantity: string;
  collateralQuantity: string;
  averagePrice: string;
  lastPrice: string;
  closePrice: string;
  pnl: string;
  dayChange: string;
  dayChangePct: string;
}

export interface BrokerHoldingRecord {
  holdingId: string;
  brokerAdapterId: string;
  exchange: string;
  tradingsymbol: string;
  isin: string | null;
  product: string;
  instrumentId: string | null;
  quantity: DecimalString;
  t1Quantity: DecimalString;
  authorisedQuantity: DecimalString;
  collateralQuantity: DecimalString;
  averagePrice: DecimalString;
  lastPrice: DecimalString;
  closePrice: DecimalString;
  pnl: DecimalString;
  dayChange: DecimalString;
  dayChangePct: DecimalString;
  syncedAt: string;
}

export interface UpsertMfHoldingInput {
  folio: string;
  tradingsymbol: string;
  fundName: string;
  quantity: string;
  averagePrice: string;
  lastPrice: string;
  pnl: string;
  lastPriceDate: string | null;
}

export interface MfHoldingRecord {
  mfHoldingId: string;
  brokerAdapterId: string;
  folio: string;
  tradingsymbol: string;
  fundName: string;
  quantity: DecimalString;
  averagePrice: DecimalString;
  lastPrice: DecimalString;
  pnl: DecimalString;
  lastPriceDate: string | null;
  syncedAt: string;
}

function mapBrokerHoldingRow(r: {
  holding_id: string;
  broker_adapter_id: string;
  exchange: string;
  tradingsymbol: string;
  isin: string | null;
  product: string;
  instrument_id: string | null;
  quantity: string;
  t1_quantity: string;
  authorised_quantity: string;
  collateral_quantity: string;
  average_price: string;
  last_price: string;
  close_price: string;
  pnl: string;
  day_change: string;
  day_change_pct: string;
  synced_at: Date;
}): BrokerHoldingRecord {
  return {
    holdingId: r.holding_id,
    brokerAdapterId: r.broker_adapter_id,
    exchange: r.exchange,
    tradingsymbol: r.tradingsymbol,
    isin: r.isin,
    product: r.product,
    instrumentId: r.instrument_id,
    quantity: dec(r.quantity),
    t1Quantity: dec(r.t1_quantity),
    authorisedQuantity: dec(r.authorised_quantity),
    collateralQuantity: dec(r.collateral_quantity),
    averagePrice: dec(r.average_price),
    lastPrice: dec(r.last_price),
    closePrice: dec(r.close_price),
    pnl: dec(r.pnl),
    dayChange: dec(r.day_change),
    dayChangePct: dec(r.day_change_pct),
    syncedAt: r.synced_at.toISOString(),
  };
}

function mapMfHoldingRow(r: {
  mf_holding_id: string;
  broker_adapter_id: string;
  folio: string;
  tradingsymbol: string;
  fund_name: string;
  quantity: string;
  average_price: string;
  last_price: string;
  pnl: string;
  last_price_date: string | null;
  synced_at: Date;
}): MfHoldingRecord {
  return {
    mfHoldingId: r.mf_holding_id,
    brokerAdapterId: r.broker_adapter_id,
    folio: r.folio,
    tradingsymbol: r.tradingsymbol,
    fundName: r.fund_name,
    quantity: dec(r.quantity),
    averagePrice: dec(r.average_price),
    lastPrice: dec(r.last_price),
    pnl: dec(r.pnl),
    lastPriceDate: r.last_price_date,
    syncedAt: r.synced_at.toISOString(),
  };
}

export async function replaceBrokerHoldingsSnapshot(
  c: pg.ClientBase,
  brokerAdapterId: string,
  syncedAtIso: string,
  rows: readonly UpsertBrokerHoldingInput[],
): Promise<BrokerHoldingRecord[]> {
  await c.query(`delete from exec.broker_holding where broker_adapter_id = $1`, [brokerAdapterId]);
  const stored: BrokerHoldingRecord[] = [];
  for (const row of rows) {
    const res = await c.query<Parameters<typeof mapBrokerHoldingRow>[0]>(
      `insert into exec.broker_holding (
         broker_adapter_id, exchange, tradingsymbol, isin, product, instrument_id,
         quantity, t1_quantity, authorised_quantity, collateral_quantity,
         average_price, last_price, close_price, pnl, day_change, day_change_pct, synced_at
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::timestamptz)
       returning holding_id::text, broker_adapter_id, exchange, tradingsymbol, isin, product,
                 instrument_id::text, quantity::text, t1_quantity::text, authorised_quantity::text,
                 collateral_quantity::text, average_price::text, last_price::text, close_price::text,
                 pnl::text, day_change::text, day_change_pct::text, synced_at`,
      [
        brokerAdapterId,
        row.exchange,
        row.tradingsymbol,
        row.isin,
        row.product,
        row.instrumentId,
        row.quantity,
        row.t1Quantity,
        row.authorisedQuantity,
        row.collateralQuantity,
        row.averagePrice,
        row.lastPrice,
        row.closePrice,
        row.pnl,
        row.dayChange,
        row.dayChangePct,
        syncedAtIso,
      ],
    );
    if (res.rows[0]) stored.push(mapBrokerHoldingRow(res.rows[0]));
  }
  return stored;
}

export async function listBrokerHoldings(
  c: pg.ClientBase,
  brokerAdapterId?: string,
): Promise<BrokerHoldingRecord[]> {
  const params: unknown[] = [];
  let where = '';
  if (brokerAdapterId) {
    params.push(brokerAdapterId);
    where = 'where broker_adapter_id = $1';
  }
  const { rows } = await c.query<Parameters<typeof mapBrokerHoldingRow>[0]>(
    `select holding_id::text, broker_adapter_id, exchange, tradingsymbol, isin, product,
            instrument_id::text, quantity::text, t1_quantity::text, authorised_quantity::text,
            collateral_quantity::text, average_price::text, last_price::text, close_price::text,
            pnl::text, day_change::text, day_change_pct::text, synced_at
       from exec.broker_holding
      ${where}
      order by tradingsymbol asc, exchange asc`,
    params,
  );
  return rows.map(mapBrokerHoldingRow);
}

export async function replaceMfHoldingsSnapshot(
  c: pg.ClientBase,
  brokerAdapterId: string,
  syncedAtIso: string,
  rows: readonly UpsertMfHoldingInput[],
): Promise<MfHoldingRecord[]> {
  await c.query(`delete from exec.mf_holding where broker_adapter_id = $1`, [brokerAdapterId]);
  const stored: MfHoldingRecord[] = [];
  for (const row of rows) {
    const res = await c.query<Parameters<typeof mapMfHoldingRow>[0]>(
      `insert into exec.mf_holding (
         broker_adapter_id, folio, tradingsymbol, fund_name,
         quantity, average_price, last_price, pnl, last_price_date, synced_at
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::timestamptz)
       returning mf_holding_id::text, broker_adapter_id, folio, tradingsymbol, fund_name,
                 quantity::text, average_price::text, last_price::text, pnl::text,
                 last_price_date::text, synced_at`,
      [
        brokerAdapterId,
        row.folio,
        row.tradingsymbol,
        row.fundName,
        row.quantity,
        row.averagePrice,
        row.lastPrice,
        row.pnl,
        row.lastPriceDate,
        syncedAtIso,
      ],
    );
    if (res.rows[0]) stored.push(mapMfHoldingRow(res.rows[0]));
  }
  return stored;
}

export async function listMfHoldings(c: pg.ClientBase, brokerAdapterId?: string): Promise<MfHoldingRecord[]> {
  const params: unknown[] = [];
  let where = '';
  if (brokerAdapterId) {
    params.push(brokerAdapterId);
    where = 'where broker_adapter_id = $1';
  }
  const { rows } = await c.query<Parameters<typeof mapMfHoldingRow>[0]>(
    `select mf_holding_id::text, broker_adapter_id, folio, tradingsymbol, fund_name,
            quantity::text, average_price::text, last_price::text, pnl::text,
            last_price_date::text, synced_at
       from exec.mf_holding
      ${where}
      order by fund_name asc, folio asc, tradingsymbol asc`,
    params,
  );
  return rows.map(mapMfHoldingRow);
}
