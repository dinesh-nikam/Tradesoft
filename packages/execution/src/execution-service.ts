import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type {
  DecimalString,
  OrderRecord,
  PlaceOrderRequest,
  PositionRecord,
  RiskViolation,
} from '@tradesoft/contracts';
import {
  acquireExecutionAdvisoryLock,
  findOrderByIdempotencyKey,
  insertOrderRecord,
  listExecOpenOrders,
  listExecPositions,
  loadExecutionRiskContext,
  recordAudit,
  recordOrderFillAndUpdatePosition,
  updateOrderStatusOptimistic,
} from '@tradesoft/db';
import { evaluatePreTradeRisk, sliceOrderByFreezeLimit } from '@tradesoft/domain';
import type { BrokerExecutionPort, BrokerModifyOrderRequest, BrokerPlaceOrderResult } from './broker-port.ts';
import { attachAlgoMetadata, ExchangeTokenBucketRateLimiter, StaticIpVerifier } from './sebi-compliance.ts';
import { ShadowOrderBookSimulator } from './shadow-simulator.ts';

export interface ExecuteOrderRequest {
  readonly principalId: string;
  readonly instrumentId: string;
  readonly exchange: 'NSE' | 'BSE' | 'NFO' | 'MCX' | 'NCDEX';
  readonly side: 'BUY' | 'SELL';
  readonly orderType: 'LIMIT' | 'MARKET' | 'SL' | 'SL_M';
  readonly productType: 'MIS' | 'NRML' | 'CNC';
  readonly quantity: string;
  readonly limitPrice?: string | undefined;
  readonly triggerPrice?: string | undefined;
  readonly strategyId?: string | undefined;
  readonly deploymentId?: string | undefined;
  readonly segment?: string | undefined;
  readonly algoId?: string | undefined;
  readonly referenceLtp: string;
  readonly clientTag: string;
  readonly freezeQuantity?: string | undefined;
  readonly isExitPriority?: boolean | undefined;
  readonly parentBasketId?: string | undefined;
  readonly assumedSlippageBps?: string | undefined;
  readonly sessionDate?: string | undefined;
}

export interface ExecuteOrderOutcome {
  readonly ok: boolean;
  readonly reused?: boolean | undefined;
  readonly order?: OrderRecord | undefined;
  readonly childSlices?: OrderRecord[] | undefined;
  readonly errorCode?: string | undefined;
  readonly errorDetail?: string | undefined;
  readonly violations?: RiskViolation[] | undefined;
}

export type OmsExecutionMode = 'SHADOW' | 'CANARY' | 'LIVE';

export interface OrderExecutionServiceDeps {
  readonly broker?: BrokerExecutionPort | undefined;
  readonly dbPool?: pg.Pool | undefined;
  readonly ipVerifier?: StaticIpVerifier | undefined;
  readonly rateLimiter?: ExchangeTokenBucketRateLimiter | undefined;
  readonly defaultAlgoId?: string | undefined;
  readonly requireStaticIpVerification?: boolean | undefined;
  readonly executionMode?: OmsExecutionMode | undefined;
  readonly enforceExecutionModeGate?: boolean | undefined;
  readonly canaryMaxOrderQty?: string | undefined;
  readonly canaryMaxOrderNotional?: string | undefined;
}

function fingerprintRequest(req: ExecuteOrderRequest): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        principalId: req.principalId,
        instrumentId: req.instrumentId,
        exchange: req.exchange,
        side: req.side,
        orderType: req.orderType,
        productType: req.productType,
        quantity: req.quantity,
        limitPrice: req.limitPrice ?? null,
        triggerPrice: req.triggerPrice ?? null,
        strategyId: req.strategyId ?? null,
        referenceLtp: req.referenceLtp,
      }),
    )
    .digest('hex');
}

function dec(v: string): DecimalString {
  return v as DecimalString;
}

export class OrderExecutionService {
  private readonly broker: BrokerExecutionPort;
  private readonly dbPool: pg.Pool | undefined;
  private readonly ipVerifier: StaticIpVerifier | undefined;
  private readonly rateLimiter: ExchangeTokenBucketRateLimiter;
  private readonly defaultAlgoId: string;
  private readonly requireStaticIpVerification: boolean;
  readonly executionMode: OmsExecutionMode;
  private readonly canaryMaxOrderQty: string;
  private readonly canaryMaxOrderNotional: string;

  constructor(deps: OrderExecutionServiceDeps = {}) {
    this.executionMode = deps.executionMode ?? 'SHADOW';
    this.broker = deps.broker ?? new ShadowOrderBookSimulator();
    if (
      deps.enforceExecutionModeGate &&
      this.executionMode === 'SHADOW' &&
      this.broker.adapterId !== 'shadow-order-book-v1'
    ) {
      throw new Error(
        `OMS_EXECUTION_MODE=SHADOW refuses non-shadow broker adapter (${this.broker.adapterId})`,
      );
    }
    this.dbPool = deps.dbPool;
    this.ipVerifier = deps.ipVerifier;
    this.rateLimiter = deps.rateLimiter ?? new ExchangeTokenBucketRateLimiter(8);
    this.defaultAlgoId = deps.defaultAlgoId ?? 'TS-ALGO-V1';
    this.requireStaticIpVerification = deps.requireStaticIpVerification ?? false;
    this.canaryMaxOrderQty = deps.canaryMaxOrderQty ?? '10000';
    this.canaryMaxOrderNotional = deps.canaryMaxOrderNotional ?? '1000000';
  }

  private checkCanarySizeCap(
    request: ExecuteOrderRequest,
    policyMaxQty: string,
    policyMaxNotional: string,
  ): ExecuteOrderOutcome | null {
    if (this.executionMode !== 'CANARY') return null;
    const reqQty = new Decimal(request.quantity);
    const reqNotional = reqQty.times(new Decimal(request.limitPrice ?? request.referenceLtp));
    const capQty = new Decimal(policyMaxQty).times('0.10');
    const capNotional = new Decimal(policyMaxNotional).times('0.10');
    if (reqQty.gt(capQty) || reqNotional.gt(capNotional)) {
      return {
        ok: false,
        errorCode: 'CANARY_SIZE_LIMIT_EXCEEDED',
        errorDetail: `CANARY mode caps order size at 10% (max qty ${capQty.toFixed(2)}, max notional ${capNotional.toFixed(2)})`,
      };
    }
    return null;
  }

  /**
   * TOCTOU-safe, SEBI-2026 compliant execution pipeline:
   * 1. Idempotency + SHA-256 fingerprint check
   * 2. pg_advisory_xact_lock(principalId, instrumentId)
   * 3. Static IP egress check (when enabled) + synchronous 6-breaker Pre-Trade Risk Firewall
   * 4. Freeze-limit slicing
   * 5. Durable SUBMITTING state persisted BEFORE broker network I/O
   * 6. Priority-queued < 8 OPS rate-limited dispatch with mandatory algoId tag
   * 7. Optimistic version transition + fill/position/audit persistence
   */
  async executeOrder(request: ExecuteOrderRequest): Promise<ExecuteOrderOutcome> {
    const idempotencyKey = request.clientTag;
    const fingerprint = fingerprintRequest(request);
    const algoId = request.algoId?.trim() || this.defaultAlgoId;

    if (!this.dbPool) {
      return this.executeWithoutDb(request, idempotencyKey, fingerprint, algoId);
    }

    // Phase 1: Transactional pre-trade gate & durable SUBMITTING write before network I/O
    const client = await this.dbPool.connect();
    let committedSlices: OrderRecord[] = [];
    let parentOrder: OrderRecord | null = null;

    try {
      await client.query('begin');
      await acquireExecutionAdvisoryLock(client, request.principalId, request.instrumentId);

      // 1. Idempotency check
      const existing = await findOrderByIdempotencyKey(client, request.principalId, idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== fingerprint) {
          await client.query('rollback');
          return {
            ok: false,
            errorCode: 'IDEMPOTENCY_CONFLICT',
            errorDetail: `Idempotency key ${idempotencyKey} already used with a different request payload`,
          };
        }
        await client.query('commit');
        return { ok: true, reused: true, order: existing };
      }

      // 2. SEBI Static IP check (fail closed when enabled)
      if (this.requireStaticIpVerification) {
        if (!this.ipVerifier) {
          await client.query('rollback');
          return {
            ok: false,
            errorCode: 'STATIC_IP_UNCONFIGURED',
            errorDetail: 'StaticIpVerifier is required for live execution',
          };
        }
        const ipRes = await this.ipVerifier.verify(client);
        if (!ipRes.verified) {
          await client.query('commit'); // Commit kill-switch engagement if triggered
          return {
            ok: false,
            errorCode: 'STATIC_IP_MISMATCH',
            errorDetail: ipRes.reason ?? 'Static IP verification failed',
          };
        }
      }

      // 3. Synchronous Pre-Trade Risk Firewall
      const riskCtx = await loadExecutionRiskContext(
        client,
        request.principalId,
        request.instrumentId,
        request.strategyId,
      );

      const canaryRejection = this.checkCanarySizeCap(
        request,
        riskCtx.policy.maxOrderQty,
        riskCtx.policy.maxOrderNotional,
      );
      if (canaryRejection) {
        await client.query('rollback');
        return canaryRejection;
      }

      const intent: PlaceOrderRequest = {
        instrumentId: request.instrumentId,
        exchange: request.exchange,
        side: request.side,
        orderType: request.orderType,
        productType: request.productType,
        quantity: dec(request.quantity),
        limitPrice: request.limitPrice ? dec(request.limitPrice) : null,
        triggerPrice: request.triggerPrice ? dec(request.triggerPrice) : null,
        ...(request.strategyId ? { strategyId: request.strategyId } : {}),
        referenceLtp: dec(request.referenceLtp),
        clientTag: request.clientTag,
      };

      const riskResult = evaluatePreTradeRisk({
        intent,
        ...riskCtx,
      });

      if (!riskResult.approved) {
        const rejected = await insertOrderRecord(client, {
          principalId: request.principalId,
          strategyId: request.strategyId,
          deploymentId: request.deploymentId,
          instrumentId: request.instrumentId,
          exchange: request.exchange,
          side: request.side,
          orderType: request.orderType,
          productType: request.productType,
          quantity: request.quantity,
          limitPrice: request.limitPrice,
          triggerPrice: request.triggerPrice,
          arrivalPrice: request.referenceLtp,
          algoId,
          segment: request.segment,
          parentBasketId: request.parentBasketId,
          isExitPriority: request.isExitPriority,
          status: 'RISK_REJECTED',
          idempotencyKey,
          requestFingerprint: fingerprint,
          brokerAdapterId: this.broker.adapterId,
          rejectionCode: riskResult.violations[0]?.rule ?? 'RISK_REJECTED',
          rejectionReason: riskResult.violations.map((v) => v.message).join('; '),
          riskSnapshotJson: riskResult as unknown as Record<string, unknown>,
        });
        await recordAudit(client, {
          action: 'order.risk_rejected',
          entityType: 'exec_order',
          entityId: rejected.orderId,
          actorType: 'USER',
          actorUserId: request.principalId,
          after: { violations: riskResult.violations },
          correlationId: randomUUID(),
        });
        await client.query('commit');
        return {
          ok: false,
          order: rejected,
          errorCode: 'RISK_REJECTED',
          errorDetail: rejected.rejectionReason ?? 'Pre-trade risk firewall rejected order',
          violations: riskResult.violations,
        };
      }

      // 4. Freeze-limit slicing
      const freezeQty = request.freezeQuantity ?? riskCtx.policy.maxOrderQty;
      const baseOrderForSlice: OrderRecord = {
        orderId: randomUUID(),
        parentOrderId: null,
        principalId: request.principalId,
        strategyId: request.strategyId ?? null,
        instrumentId: request.instrumentId,
        exchange: request.exchange,
        side: request.side,
        orderType: request.orderType,
        productType: request.productType,
        quantity: dec(request.quantity),
        filledQuantity: dec('0'),
        remainingQuantity: dec(request.quantity),
        limitPrice: request.limitPrice ? dec(request.limitPrice) : null,
        triggerPrice: request.triggerPrice ? dec(request.triggerPrice) : null,
        averageFillPrice: null,
        status: 'CREATED',
        idempotencyKey,
        requestFingerprint: fingerprint,
        brokerAdapterId: this.broker.adapterId,
        brokerOrderId: null,
        rejectionCode: null,
        rejectionReason: null,
        riskSnapshotJson: riskResult as unknown as Record<string, unknown>,
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { slices, sliceCount } = sliceOrderByFreezeLimit({
        order: baseOrderForSlice,
        freezeQuantity: freezeQty,
        lotSize: riskCtx.instrumentMeta.lotSize,
        parentIdempotencyKey: idempotencyKey,
      });

      // 5. Persist durable SUBMITTING state BEFORE broker network I/O
      if (sliceCount === 1) {
        const persisted = await insertOrderRecord(client, {
          orderId: baseOrderForSlice.orderId,
          principalId: request.principalId,
          strategyId: request.strategyId,
          deploymentId: request.deploymentId,
          instrumentId: request.instrumentId,
          exchange: request.exchange,
          side: request.side,
          orderType: request.orderType,
          productType: request.productType,
          quantity: request.quantity,
          limitPrice: request.limitPrice,
          triggerPrice: request.triggerPrice,
          arrivalPrice: request.referenceLtp,
          algoId,
          segment: request.segment,
          parentBasketId: request.parentBasketId,
          isExitPriority: request.isExitPriority,
          status: 'SUBMITTING',
          idempotencyKey,
          requestFingerprint: fingerprint,
          brokerAdapterId: this.broker.adapterId,
          riskSnapshotJson: riskResult as unknown as Record<string, unknown>,
        });
        parentOrder = persisted;
        committedSlices = [persisted];
      } else {
        parentOrder = await insertOrderRecord(client, {
          orderId: baseOrderForSlice.orderId,
          principalId: request.principalId,
          strategyId: request.strategyId,
          deploymentId: request.deploymentId,
          instrumentId: request.instrumentId,
          exchange: request.exchange,
          side: request.side,
          orderType: request.orderType,
          productType: request.productType,
          quantity: request.quantity,
          limitPrice: request.limitPrice,
          triggerPrice: request.triggerPrice,
          arrivalPrice: request.referenceLtp,
          algoId,
          segment: request.segment,
          parentBasketId: request.parentBasketId,
          isExitPriority: request.isExitPriority,
          status: 'SUBMITTING',
          idempotencyKey,
          requestFingerprint: fingerprint,
          brokerAdapterId: this.broker.adapterId,
          riskSnapshotJson: riskResult as unknown as Record<string, unknown>,
        });
        for (const s of slices) {
          const child = await insertOrderRecord(client, {
            parentOrderId: parentOrder.orderId,
            principalId: request.principalId,
            strategyId: request.strategyId,
            deploymentId: request.deploymentId,
            instrumentId: request.instrumentId,
            exchange: request.exchange,
            side: request.side,
            orderType: request.orderType,
            productType: request.productType,
            quantity: s.quantity,
            limitPrice: request.limitPrice,
            triggerPrice: request.triggerPrice,
            arrivalPrice: request.referenceLtp,
            algoId,
            segment: request.segment,
            parentBasketId: request.parentBasketId,
            isExitPriority: request.isExitPriority,
            status: 'SUBMITTING',
            idempotencyKey: s.idempotencyKey,
            requestFingerprint: fingerprint,
            brokerAdapterId: this.broker.adapterId,
            riskSnapshotJson: riskResult as unknown as Record<string, unknown>,
          });
          committedSlices.push(child);
        }
      }

      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }

    // Phase 2: Rate-limited broker network dispatch & durable fill/status transition
    const updatedSlices: OrderRecord[] = [];
    let anyRejected = false;
    let firstRejectionReason: string | undefined;

    for (const slice of committedSlices) {
      await this.rateLimiter.acquire(slice.exchange, request.isExitPriority === true);
      const taggedPayload = attachAlgoMetadata(
        {
          idempotencyKey: slice.idempotencyKey,
          principalId: slice.principalId,
          instrumentId: slice.instrumentId,
          exchange: slice.exchange,
          side: slice.side,
          orderType: slice.orderType,
          productType: slice.productType,
          quantity: slice.quantity,
          limitPrice: slice.limitPrice ?? undefined,
          triggerPrice: slice.triggerPrice ?? undefined,
          referenceLtp: request.referenceLtp,
          algoId,
          isExitPriority: request.isExitPriority,
          deploymentId: request.deploymentId,
          assumedSlippageBps: request.assumedSlippageBps,
          sessionDate: request.sessionDate,
        },
        this.defaultAlgoId,
      );

      const brokerResult = await this.broker.placeOrder(taggedPayload);

      const c2 = await this.dbPool.connect();
      try {
        await c2.query('begin');
        if (brokerResult.rejected || brokerResult.orderRecord.status === 'BROKER_REJECTED') {
          anyRejected = true;
          firstRejectionReason =
            firstRejectionReason ?? brokerResult.rejectionReason ?? 'Broker rejected order';
          const updated = await updateOrderStatusOptimistic(c2, slice.orderId, slice.version, {
            status: 'BROKER_REJECTED',
            brokerOrderId: brokerResult.brokerOrderId,
            rejectionCode: brokerResult.rejectionCode ?? 'BROKER_REJECTED',
            rejectionReason: brokerResult.rejectionReason ?? 'Broker rejected order',
          });
          updatedSlices.push(updated);
        } else if (brokerResult.orderRecord.status === 'FILLED') {
          const fillPrice =
            brokerResult.fillPrice ?? brokerResult.orderRecord.averageFillPrice ?? request.referenceLtp;
          const fillQty = brokerResult.filledQuantity ?? slice.quantity;
          const updated = await updateOrderStatusOptimistic(c2, slice.orderId, slice.version, {
            status: 'FILLED',
            brokerOrderId: brokerResult.brokerOrderId,
            filledQuantity: fillQty,
            remainingQuantity: '0',
            averageFillPrice: fillPrice,
          });
          await recordOrderFillAndUpdatePosition(c2, {
            orderId: slice.orderId,
            principalId: slice.principalId,
            instrumentId: slice.instrumentId,
            productType: slice.productType,
            side: slice.side,
            brokerFillId: brokerResult.brokerFillId ?? `FILL-${slice.orderId}`,
            fillQty,
            fillPrice,
            fillTimestamp: new Date().toISOString(),
            rawPayloadHash: createHash('sha256').update(JSON.stringify(brokerResult)).digest('hex'),
          });
          await recordAudit(c2, {
            action: 'order.filled',
            entityType: 'exec_order',
            entityId: slice.orderId,
            actorType: 'SYSTEM',
            actorUserId: slice.principalId,
            after: { brokerOrderId: brokerResult.brokerOrderId, fillPrice, fillQty, algoId },
            correlationId: randomUUID(),
          });
          updatedSlices.push(updated);
        } else {
          const updated = await updateOrderStatusOptimistic(c2, slice.orderId, slice.version, {
            status: 'OPEN',
            brokerOrderId: brokerResult.brokerOrderId,
          });
          updatedSlices.push(updated);
        }
        await c2.query('commit');
      } catch (err) {
        await c2.query('rollback');
        throw err;
      } finally {
        c2.release();
      }
    }

    // Aggregate parent order status if sliced into multiple children
    if (committedSlices.length > 1 && parentOrder) {
      const totalFilled = updatedSlices.reduce((acc, s) => acc.plus(s.filledQuantity), new Decimal(0));
      const totalQty = new Decimal(parentOrder.quantity);
      const allFilled = totalFilled.eq(totalQty);
      const weightedValue = updatedSlices.reduce(
        (acc, s) => acc.plus(new Decimal(s.filledQuantity).times(s.averageFillPrice ?? '0')),
        new Decimal(0),
      );
      const avgFill = totalFilled.gt(0) ? weightedValue.dividedBy(totalFilled).toFixed(6) : null;
      const parentStatus =
        anyRejected && totalFilled.isZero() ? 'BROKER_REJECTED' : allFilled ? 'FILLED' : 'OPEN';

      const c3 = await this.dbPool.connect();
      try {
        parentOrder = await updateOrderStatusOptimistic(c3, parentOrder.orderId, parentOrder.version, {
          status: parentStatus,
          filledQuantity: totalFilled.toFixed(6),
          remainingQuantity: totalQty.minus(totalFilled).toFixed(6),
          averageFillPrice: avgFill,
        });
      } finally {
        c3.release();
      }
    } else if (updatedSlices[0]) {
      parentOrder = updatedSlices[0];
    }

    return {
      ok: !anyRejected,
      order: parentOrder ?? undefined,
      childSlices: updatedSlices.length > 1 ? updatedSlices : undefined,
      ...(anyRejected ? { errorCode: 'BROKER_REJECTED', errorDetail: firstRejectionReason } : {}),
    };
  }

  private async executeWithoutDb(
    request: ExecuteOrderRequest,
    idempotencyKey: string,
    fingerprint: string,
    algoId: string,
  ): Promise<ExecuteOrderOutcome> {
    if (this.requireStaticIpVerification) {
      if (!this.ipVerifier) {
        return { ok: false, errorCode: 'STATIC_IP_UNCONFIGURED', errorDetail: 'StaticIpVerifier missing' };
      }
      const ipRes = await this.ipVerifier.verify();
      if (!ipRes.verified) {
        return {
          ok: false,
          errorCode: 'STATIC_IP_MISMATCH',
          errorDetail: ipRes.reason ?? 'Static IP mismatch',
        };
      }
    }

    const canaryRejection = this.checkCanarySizeCap(
      request,
      new Decimal(this.canaryMaxOrderQty).times(10).toFixed(4),
      new Decimal(this.canaryMaxOrderNotional).times(10).toFixed(4),
    );
    if (canaryRejection) return canaryRejection;

    await this.rateLimiter.acquire(request.exchange, request.isExitPriority === true);
    const tagged = attachAlgoMetadata(
      {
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
        referenceLtp: request.referenceLtp,
        algoId,
        isExitPriority: request.isExitPriority,
        deploymentId: request.deploymentId,
        assumedSlippageBps: request.assumedSlippageBps,
        sessionDate: request.sessionDate,
      },
      this.defaultAlgoId,
    );
    const result = await this.broker.placeOrder(tagged);
    const order: OrderRecord = { ...result.orderRecord, requestFingerprint: fingerprint };
    return {
      ok: !result.rejected && order.status !== 'BROKER_REJECTED',
      order,
      ...(result.rejected
        ? { errorCode: result.rejectionCode ?? 'BROKER_REJECTED', errorDetail: result.rejectionReason }
        : {}),
    };
  }

  async cancelOrder(clientTag: string): Promise<{ ok: boolean; errorCode?: string }> {
    await this.rateLimiter.acquire('NFO', true);
    const result = await this.broker.cancelOrder(clientTag);
    return { ok: result };
  }

  async modifyOrder(request: BrokerModifyOrderRequest): Promise<BrokerPlaceOrderResult> {
    if (!this.broker.modifyOrder) {
      throw new Error(`Broker adapter ${this.broker.adapterId} does not support order modification`);
    }
    await this.rateLimiter.acquire('NFO', false);
    return this.broker.modifyOrder(request);
  }

  async getOrderByClientTag(
    clientTag: string,
  ): Promise<{ ok: boolean; order?: OrderRecord; errorCode?: string }> {
    const result = await this.broker.getOrderByClientTag(clientTag);
    if (!result) return { ok: false, errorCode: 'NOT_FOUND' };
    return { ok: true, order: result };
  }

  async getOpenOrders(
    principalId: string,
    instrumentId?: string,
  ): Promise<{ ok: boolean; orders: OrderRecord[]; errorCode?: string }> {
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        return { ok: true, orders: await listExecOpenOrders(c, principalId, instrumentId) };
      } finally {
        c.release();
      }
    }
    return { ok: true, orders: await this.broker.getOpenOrders(principalId, instrumentId) };
  }

  async getPositions(
    principalId: string,
  ): Promise<{ ok: boolean; positions: PositionRecord[]; errorCode?: string }> {
    if (this.dbPool) {
      const c = await this.dbPool.connect();
      try {
        return { ok: true, positions: await listExecPositions(c, principalId) };
      } finally {
        c.release();
      }
    }
    return { ok: true, positions: await this.broker.getPositions(principalId) };
  }
}
