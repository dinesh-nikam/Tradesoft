import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  decimals,
  exchangeSegment,
  isoDate,
  killSwitchScope,
  orderSide,
  orderType,
  productType,
  promoteStrategyRequestSchema,
  strategySegmentSchema,
  uuid,
} from '@tradesoft/contracts';
import {
  createStrategyDeployment,
  disengageKillSwitch,
  engageKillSwitch,
  getLatestBrokerSession,
  getStrategyDeployment,
  listBrokerHoldings,
  listDailyAttributionSummaries,
  listKillSwitches,
  listMfHoldings,
  listNfoOptionContracts,
  listNfoOptionUnderlyings,
  listShadowOrders,
  listStrategyDeployments,
  listTradeAttributions,
  runDailyPostMarketAttribution,
  transitionDeploymentStage,
} from '@tradesoft/db';
import { StrategyLifecycleError, type StrategyLifecycleEvent } from '@tradesoft/domain';
import { buildOptionChainAnalytics } from '@tradesoft/engines';
import { LiveShadowCoordinator, summarizePortfolioHoldings } from '@tradesoft/execution';
import { ApiError, withClient, type ApiDeps } from './platform.ts';
import { actor } from './routes-admin.ts';

const idParam = z.object({ id: uuid });

const createDeploymentBodySchema = z.object({
  strategyCode: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/),
  strategyName: z.string().min(1).max(128),
  instrumentId: uuid,
  segment: strategySegmentSchema,
  maxAllocationInr: decimals.turnover,
  expectedMaxDrawdownPct: decimals.percent,
  assumedSlippageBps: decimals.percent.optional(),
  algoId: z.string().min(1).max(64),
  correlationGroup: z.string().min(1).max(64).optional(),
  oosNetSharpe: decimals.ratio.nullable().optional(),
  oosProfitFactor: decimals.ratio.nullable().optional(),
  dsrPValue: decimals.percentile.nullable().optional(),
  oosTrades: z.number().int().nonnegative().optional(),
  expectedWinRatePct: decimals.percent.nullable().optional(),
});

const engageKillSwitchBodySchema = z.object({
  scope: killSwitchScope,
  principalId: uuid.nullable().optional(),
  strategyId: z.string().min(1).max(128).nullable().optional(),
  reason: z.string().min(3).max(512),
  confirmEmergencyHalt: z.literal(true),
});

const disengageKillSwitchBodySchema = z.object({
  reason: z.string().min(3).max(512),
});

const runAttributionBodySchema = z.object({
  sessionDate: isoDate.optional(),
});

const injectQuoteBodySchema = z.object({
  instrumentId: uuid,
  bidPrice: decimals.price,
  askPrice: decimals.price,
  bidSize: decimals.price.optional(),
  askSize: decimals.price.optional(),
  lastPrice: decimals.price,
  barVolume: decimals.price.optional(),
});

const placeShadowOrderBodySchema = z
  .object({
    instrumentId: uuid,
    exchange: exchangeSegment.default('NSE'),
    side: orderSide,
    orderType: orderType.default('MARKET'),
    productType: productType.default('MIS'),
    quantity: decimals.price,
    limitPrice: decimals.price.nullable().optional(),
    triggerPrice: decimals.price.nullable().optional(),
    deploymentId: uuid.optional(),
    strategyId: z.string().min(1).max(128).optional(),
    referenceLtp: decimals.price.optional(),
    assumedSlippageBps: decimals.percent.optional(),
    clientTag: z.string().min(1).max(128).optional(),
  })
  .superRefine((data, ctx) => {
    if ((data.orderType === 'LIMIT' || data.orderType === 'SL') && !data.limitPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'limitPrice is required for LIMIT and SL orders',
        path: ['limitPrice'],
      });
    }
    if ((data.orderType === 'SL' || data.orderType === 'SL_M') && !data.triggerPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'triggerPrice is required for SL and SL_M orders',
        path: ['triggerPrice'],
      });
    }
  });

const brokerOrderIdParam = z.object({ brokerOrderId: z.string().min(1).max(64) });

const modifyLiveOrderBodySchema = z.object({
  orderType: orderType.optional(),
  quantity: decimals.price.optional(),
  limitPrice: decimals.price.optional(),
  triggerPrice: decimals.price.optional(),
});

const kitePostbackBodySchema = z.object({
  order_id: z.string().min(1).max(64),
  status: z.string().min(1).max(64),
  order_timestamp: z.string().min(1).max(64),
  checksum: z.string().min(16).max(128),
  status_message: z.string().nullable().optional(),
  filled_quantity: z.union([z.string(), z.number().finite()]).optional(),
  pending_quantity: z.union([z.string(), z.number().finite()]).optional(),
  average_price: z.union([z.string(), z.number().finite()]).optional(),
  exchange: z.string().optional(),
  tradingsymbol: z.string().optional(),
  transaction_type: z.string().optional(),
  product: z.string().optional(),
  tag: z.string().nullable().optional(),
});

const premarketVerifyBodySchema = z.object({
  sessionDate: isoDate.optional(),
});

const kiteSessionExchangeBodySchema = z
  .object({
    requestToken: z.string().trim().min(1).max(256).optional(),
    callbackUrl: z.string().trim().min(1).max(2048).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.requestToken && !data.callbackUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide requestToken or callbackUrl containing ?request_token=...',
        path: ['requestToken'],
      });
    }
  });

const optionChainQuerySchema = z.object({
  underlying: z.string().min(1).max(32).optional(),
  expiryDate: isoDate.optional(),
  riskFreeRatePct: decimals.percent.optional(),
});

const foBasketLegBodySchema = z
  .object({
    instrumentId: uuid,
    exchange: exchangeSegment.default('NFO'),
    side: orderSide,
    orderType: orderType.default('LIMIT'),
    productType: productType.default('MIS'),
    quantity: decimals.price,
    limitPrice: decimals.price.nullable().optional(),
    triggerPrice: decimals.price.nullable().optional(),
    referenceLtp: decimals.price.optional(),
    freezeQuantity: decimals.price.optional(),
    assumedSlippageBps: decimals.percent.optional(),
  })
  .superRefine((data, ctx) => {
    if ((data.orderType === 'LIMIT' || data.orderType === 'SL') && !data.limitPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'limitPrice is required for LIMIT and SL basket legs',
        path: ['limitPrice'],
      });
    }
    if ((data.orderType === 'SL' || data.orderType === 'SL_M') && !data.triggerPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'triggerPrice is required for SL and SL_M basket legs',
        path: ['triggerPrice'],
      });
    }
  });

const placeFoBasketBodySchema = z.object({
  basketKey: z.string().min(1).max(64).optional(),
  mode: z.enum(['SHADOW', 'LIVE']).default('SHADOW'),
  strategyId: z.string().min(1).max(128).optional(),
  hedgeRecoveryBudgetMs: z.number().int().positive().max(5000).optional(),
  legs: z.array(foBasketLegBodySchema).min(1).max(10),
});

function eventForTargetStage(
  currentStage: string,
  targetStage: string,
  reason: string,
  at: string,
): StrategyLifecycleEvent {
  switch (targetStage) {
    case 'WFO_VERIFIED':
      return { kind: 'VERIFY_WFO', reason, at };
    case 'SHADOW_LIVE':
      if (currentStage === 'WFO_VERIFIED') return { kind: 'START_SHADOW', reason, at };
      if (currentStage === 'PAUSED_DRAWDOWN_LOCK') return { kind: 'UNLOCK_TO_SHADOW', reason, at };
      return { kind: 'DEMOTE_TO_SHADOW', reason, at };
    case 'CANARY_LIVE':
      return { kind: 'PROMOTE_CANARY', reason, at };
    case 'PRODUCTION_LIVE':
      return { kind: 'PROMOTE_PRODUCTION', reason, at };
    case 'PAUSED_DRAWDOWN_LOCK':
      return { kind: 'LOCK_DRAWDOWN', reason, at };
    case 'RETIRED':
      return { kind: 'RETIRE', reason, at };
    default:
      throw new ApiError('VALIDATION_FAILED', `Unsupported target stage ${targetStage}`);
  }
}

export async function registerExecutionRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { pool } = deps;
  const runtime =
    deps.executionRuntime ??
    new LiveShadowCoordinator({
      executionMode: deps.executionMode ?? 'SHADOW',
    });

  /** GET /api/v1/execution/funnel — Strategy Graduation Funnel, daily attribution & kill switches. */
  app.get('/api/v1/execution/funnel', { config: { permission: 'execution:read' } }, async () => {
    return withClient(pool, async (c) => {
      const [deployments, dailyAttribution, recentAttributions, killSwitches] = await Promise.all([
        listStrategyDeployments(c),
        listDailyAttributionSummaries(c, 30),
        listTradeAttributions(c, 100),
        listKillSwitches(c, true),
      ]);
      const stageCounts: Record<string, number> = {};
      for (const d of deployments) {
        stageCounts[d.stage] = (stageCounts[d.stage] ?? 0) + 1;
      }
      return {
        deployments,
        dailyAttribution,
        recentAttributions,
        stageCounts,
        activeKillSwitches: killSwitches,
      };
    });
  });

  /** POST /api/v1/execution/deployments — register a strategy deployment in RESEARCH_DRAFT. */
  app.post(
    '/api/v1/execution/deployments',
    { config: { permission: 'strategy:promote' } },
    async (req, reply) => {
      const body = createDeploymentBodySchema.parse(req.body);
      const userId = req.principal?.kind === 'user' ? req.principal.userId : null;
      return withClient(pool, async (c) => {
        const created = await createStrategyDeployment(c, body, userId);
        return reply
          .code(201)
          .header('location', `/api/v1/execution/deployments/${created.id}`)
          .send(created);
      });
    },
  );

  /** POST /api/v1/execution/deployments/:id/transition — promote/demote/unlock a strategy deployment. */
  app.post(
    '/api/v1/execution/deployments/:id/transition',
    { config: { permission: 'strategy:promote' } },
    async (req) => {
      const { id } = idParam.parse(req.params);
      const body = promoteStrategyRequestSchema.parse(req.body);
      const a = actor(req);

      return withClient(pool, async (c) => {
        await c.query('begin');
        try {
          const existing = await getStrategyDeployment(c, id);
          if (!existing) {
            throw new ApiError('RESOURCE_NOT_FOUND', `Strategy deployment ${id} not found`);
          }
          const event = eventForTargetStage(
            existing.stage,
            body.targetStage,
            body.reason,
            new Date().toISOString(),
          );
          const updated = await transitionDeploymentStage(c, {
            deploymentId: id,
            event,
            actorUserId: a.actorUserId,
            correlationId: a.correlationId,
          });
          await c.query('commit');
          return updated;
        } catch (err) {
          await c.query('rollback');
          if (err instanceof StrategyLifecycleError) {
            throw new ApiError('VALIDATION_FAILED', err.message);
          }
          throw err;
        }
      });
    },
  );

  /** GET /api/v1/execution/kill-switches — list trading kill-switches. */
  app.get('/api/v1/execution/kill-switches', { config: { permission: 'execution:read' } }, async () => {
    return withClient(pool, async (c) => ({
      data: await listKillSwitches(c, false),
    }));
  });

  /** POST /api/v1/execution/kill-switches/engage — two-step emergency kill-switch engagement. */
  app.post(
    '/api/v1/execution/kill-switches/engage',
    { config: { permission: 'killswitch:manage' } },
    async (req, reply) => {
      const body = engageKillSwitchBodySchema.parse(req.body);
      const a = actor(req);
      return withClient(pool, async (c) => {
        await c.query('begin');
        try {
          const record = await engageKillSwitch(c, {
            scope: body.scope,
            principalId: body.principalId ?? null,
            strategyId: body.strategyId ?? null,
            reason: body.reason,
            actorUserId: a.actorUserId,
            correlationId: a.correlationId,
          });
          await c.query('commit');
          return reply.code(201).send(record);
        } catch (err) {
          await c.query('rollback');
          throw err;
        }
      });
    },
  );

  /** POST /api/v1/execution/kill-switches/:id/disengage — disengage a kill-switch with audit reason. */
  app.post(
    '/api/v1/execution/kill-switches/:id/disengage',
    { config: { permission: 'killswitch:manage' } },
    async (req) => {
      const { id } = idParam.parse(req.params);
      const body = disengageKillSwitchBodySchema.parse(req.body);
      const a = actor(req);
      return withClient(pool, async (c) => {
        await c.query('begin');
        try {
          const updated = await disengageKillSwitch(c, id, a.actorUserId, body.reason, a.correlationId);
          if (!updated) {
            throw new ApiError('RESOURCE_NOT_FOUND', `Kill switch ${id} not found`);
          }
          await c.query('commit');
          return updated;
        } catch (err) {
          await c.query('rollback');
          throw err;
        }
      });
    },
  );

  /** POST /api/v1/execution/attribution/run — execute post-market attribution for a sessionDate. */
  app.post(
    '/api/v1/execution/attribution/run',
    { config: { permission: 'execution:write' } },
    async (req) => {
      const body = runAttributionBodySchema.parse(req.body ?? {});
      const sessionDate =
        body.sessionDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      return withClient(pool, async (c) => {
        await c.query('begin');
        try {
          const res = await runDailyPostMarketAttribution(c, sessionDate);
          await c.query('commit');
          return { sessionDate, ...res };
        } catch (err) {
          await c.query('rollback');
          throw err;
        }
      });
    },
  );

  /** GET /api/v1/execution/live/status — live Kite stream health, L1 quotes, and Shadow/Live execution state. */
  app.get('/api/v1/execution/live/status', { config: { permission: 'execution:read' } }, async (req) => {
    const principalId = req.principal?.kind === 'user' ? req.principal.userId : undefined;
    const snap = runtime.snapshot(principalId);
    const [recentShadowOrders, latestBrokerSession] = await Promise.all([
      withClient(pool, (c) => listShadowOrders(c, 50)).catch(() => []),
      withClient(pool, (c) => getLatestBrokerSession(c, snap.brokerAdapterId)).catch(() => null),
    ]);
    return {
      ...snap,
      recentShadowOrders,
      latestBrokerSession,
    };
  });

  /** POST /api/v1/execution/live/quotes — inject an L1 tick quote into Shadow runtime (blocked in LIVE mode). */
  app.post(
    '/api/v1/execution/live/quotes',
    { config: { permission: 'execution:write' } },
    async (req, reply) => {
      if (runtime.executionMode === 'LIVE') {
        throw new ApiError('VALIDATION_FAILED', 'Manual L1 quote injection is disabled in LIVE mode');
      }
      const body = injectQuoteBodySchema.parse(req.body);
      const quote = {
        instrumentId: body.instrumentId,
        bidPrice: body.bidPrice,
        askPrice: body.askPrice,
        bidSize: body.bidSize ?? '1000',
        askSize: body.askSize ?? '1000',
        lastPrice: body.lastPrice,
        ...(body.barVolume ? { barVolume: body.barVolume } : {}),
        timestamp: new Date().toISOString(),
      };
      runtime.ingestQuote(quote);
      return reply.code(201).send(quote);
    },
  );

  /** POST /api/v1/execution/shadow/orders — execute a SHADOW order against live L1 bid/ask quotes (0% real capital). */
  app.post(
    '/api/v1/execution/shadow/orders',
    { config: { permission: 'execution:write' } },
    async (req, reply) => {
      const body = placeShadowOrderBodySchema.parse(req.body);
      const principalId =
        req.principal?.kind === 'user' ? req.principal.userId : '00000000-0000-0000-0000-000000000000';
      const liveQuote = runtime.simulator.getQuote(body.instrumentId);
      const referenceLtp = body.referenceLtp ?? liveQuote?.lastPrice;
      if (!referenceLtp) {
        throw new ApiError(
          'VALIDATION_FAILED',
          'No live L1 quote available for instrument; wait for stream tick or inject a shadow quote first',
        );
      }
      const clientTag = body.clientTag ?? `shadow-${randomUUID()}`;
      const { outcome, metrics } = await runtime.placeShadowOrder({
        principalId,
        instrumentId: body.instrumentId,
        exchange: body.exchange,
        side: body.side,
        orderType: body.orderType,
        productType: body.productType,
        quantity: body.quantity,
        ...(body.limitPrice ? { limitPrice: body.limitPrice } : {}),
        ...(body.triggerPrice ? { triggerPrice: body.triggerPrice } : {}),
        ...(body.deploymentId ? { deploymentId: body.deploymentId } : {}),
        ...(body.strategyId ? { strategyId: body.strategyId } : {}),
        referenceLtp,
        clientTag,
        ...(body.assumedSlippageBps ? { assumedSlippageBps: body.assumedSlippageBps } : {}),
      });

      if (!outcome.ok) {
        if (outcome.errorCode === 'IDEMPOTENCY_CONFLICT') {
          throw new ApiError('RESOURCE_CONFLICT', outcome.errorDetail ?? 'Idempotency key conflict');
        }
        throw new ApiError(
          'VALIDATION_FAILED',
          outcome.errorDetail ?? 'Shadow order rejected by execution firewall',
        );
      }

      return reply.code(201).send({
        executionMode: runtime.executionMode,
        reused: Boolean(outcome.reused),
        order: outcome.order,
        childSlices: outcome.childSlices,
        metrics: metrics ?? null,
      });
    },
  );

  /** POST /api/v1/execution/live/orders — route a live equity/F&O order via KiteConnectBrokerAdapter (CANARY 10% or LIVE). */
  app.post(
    '/api/v1/execution/live/orders',
    { config: { permission: 'execution:write' } },
    async (req, reply) => {
      if (runtime.executionMode === 'SHADOW') {
        throw new ApiError(
          'VALIDATION_FAILED',
          'OMS_EXECUTION_MODE=SHADOW blocks live order routing; promote to CANARY or LIVE first',
        );
      }
      const body = placeShadowOrderBodySchema.parse(req.body);
      const principalId =
        req.principal?.kind === 'user' ? req.principal.userId : '00000000-0000-0000-0000-000000000000';
      const liveQuote = runtime.simulator.getQuote(body.instrumentId);
      const referenceLtp = body.referenceLtp ?? liveQuote?.lastPrice;
      if (!referenceLtp) {
        throw new ApiError(
          'VALIDATION_FAILED',
          'referenceLtp (or a live L1 quote) is required for pre-trade price-band verification',
        );
      }
      const clientTag = body.clientTag ?? `live-${randomUUID()}`;
      const outcome = await runtime.placeLiveOrder({
        principalId,
        instrumentId: body.instrumentId,
        exchange: body.exchange,
        side: body.side,
        orderType: body.orderType,
        productType: body.productType,
        quantity: body.quantity,
        ...(body.limitPrice ? { limitPrice: body.limitPrice } : {}),
        ...(body.triggerPrice ? { triggerPrice: body.triggerPrice } : {}),
        ...(body.deploymentId ? { deploymentId: body.deploymentId } : {}),
        ...(body.strategyId ? { strategyId: body.strategyId } : {}),
        referenceLtp,
        clientTag,
        ...(body.assumedSlippageBps ? { assumedSlippageBps: body.assumedSlippageBps } : {}),
      });

      if (!outcome.ok) {
        if (outcome.errorCode === 'IDEMPOTENCY_CONFLICT') {
          throw new ApiError('RESOURCE_CONFLICT', outcome.errorDetail ?? 'Idempotency key conflict');
        }
        throw new ApiError(
          'VALIDATION_FAILED',
          outcome.errorDetail ?? 'Live order rejected by pre-trade risk or broker',
        );
      }

      return reply.code(201).send({
        executionMode: runtime.executionMode,
        reused: Boolean(outcome.reused),
        order: outcome.order,
        childSlices: outcome.childSlices,
      });
    },
  );

  /** PUT /api/v1/execution/live/orders/:brokerOrderId — modify an open live Kite order. */
  app.put(
    '/api/v1/execution/live/orders/:brokerOrderId',
    { config: { permission: 'execution:write' } },
    async (req) => {
      if (runtime.executionMode === 'SHADOW') {
        throw new ApiError('VALIDATION_FAILED', 'OMS_EXECUTION_MODE=SHADOW blocks live order modification');
      }
      const { brokerOrderId } = brokerOrderIdParam.parse(req.params);
      const body = modifyLiveOrderBodySchema.parse(req.body);
      return runtime.modifyLiveOrder({
        brokerOrderId,
        ...(body.orderType ? { orderType: body.orderType } : {}),
        ...(body.quantity ? { quantity: body.quantity } : {}),
        ...(body.limitPrice ? { limitPrice: body.limitPrice } : {}),
        ...(body.triggerPrice ? { triggerPrice: body.triggerPrice } : {}),
      });
    },
  );

  /** DELETE /api/v1/execution/live/orders/:brokerOrderId — cancel an open live Kite order. */
  app.delete(
    '/api/v1/execution/live/orders/:brokerOrderId',
    { config: { permission: 'execution:write' } },
    async (req) => {
      if (runtime.executionMode === 'SHADOW') {
        throw new ApiError('VALIDATION_FAILED', 'OMS_EXECUTION_MODE=SHADOW blocks live order cancellation');
      }
      const { brokerOrderId } = brokerOrderIdParam.parse(req.params);
      const res = await runtime.cancelLiveOrder(brokerOrderId);
      return { ok: res.ok, brokerOrderId };
    },
  );

  /** POST /api/v1/execution/broker/postback — signed Kite Connect order postback webhook. */
  app.post('/api/v1/execution/broker/postback', { config: { public: true } }, async (req) => {
    const body = kitePostbackBodySchema.parse(req.body);
    if (!runtime.verifyPostback(body.order_id, body.order_timestamp, body.checksum)) {
      throw new ApiError('AUTH_TOKEN_INVALID', 'Invalid Kite postback checksum');
    }
    const res = await runtime.handleBrokerOrderUpdate(body);
    return { accepted: true, ...res };
  });

  /** POST /api/v1/execution/premarket/verify — run 08:45 IST Static IP + TOTP + Kite session check. */
  app.post(
    '/api/v1/execution/premarket/verify',
    { config: { permission: 'execution:write' } },
    async (req) => {
      const body = premarketVerifyBodySchema.parse(req.body ?? {});
      try {
        return await runtime.runPremarketReadiness(body.sessionDate);
      } catch (err) {
        throw new ApiError(
          'VALIDATION_FAILED',
          err instanceof Error ? err.message : 'Pre-market readiness check unavailable',
        );
      }
    },
  );

  /** POST /api/v1/execution/reconcile — run on-demand position reconciliation against broker. */
  app.post('/api/v1/execution/reconcile', { config: { permission: 'execution:write' } }, async (req) => {
    const principalId =
      req.principal?.kind === 'user' ? req.principal.userId : '00000000-0000-0000-0000-000000000000';
    try {
      return await runtime.runReconciliation(principalId);
    } catch (err) {
      throw new ApiError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : 'Position reconciliation unavailable',
      );
    }
  });

  /** GET /api/v1/execution/fo/option-chain — NFO option-chain ladder enriched with live quotes, IV, Greeks, PCR, and Max Pain. */
  app.get('/api/v1/execution/fo/option-chain', { config: { permission: 'execution:read' } }, async (req) => {
    const query = optionChainQuerySchema.parse(req.query);
    return withClient(pool, async (c) => {
      const underlyings = await listNfoOptionUnderlyings(c);
      const selected =
        (query.underlying
          ? underlyings.find((u) => u.symbol.toUpperCase() === query.underlying!.toUpperCase())
          : undefined) ?? underlyings[0];

      const targetSymbol = query.underlying ?? selected?.symbol ?? null;
      const availableExpiries = selected?.expiries ?? [];
      const targetExpiry = query.expiryDate ?? availableExpiries[0] ?? null;

      if (!targetSymbol) {
        return {
          executionMode: runtime.executionMode,
          underlying: null,
          underlyingId: null,
          expiryDate: null,
          availableUnderlyings: [],
          availableExpiries: [],
          spotPrice: null,
          pcrOi: null,
          maxPainStrike: null,
          rows: [],
        };
      }

      const contracts = await listNfoOptionContracts(c, targetSymbol, targetExpiry ?? undefined);
      const underlyingId = selected?.underlyingId ?? contracts[0]?.underlyingId ?? null;
      const liveSpotQuote = underlyingId ? runtime.simulator.getQuote(underlyingId) : undefined;
      const spotPrice = liveSpotQuote?.lastPrice ?? selected?.spotPrice ?? contracts[0]?.spotPrice ?? null;

      const analytics = buildOptionChainAnalytics({
        spotPrice,
        riskFreeRatePct: query.riskFreeRatePct ?? '6.50',
        asOfIso: new Date().toISOString(),
        contracts: contracts.map((row) => {
          const live = runtime.simulator.getQuote(row.instrumentId);
          return {
            instrumentId: row.instrumentId,
            symbol: row.symbol,
            strikePrice: row.strikePrice,
            expiryDate: row.expiryDate,
            optionType: row.optionType,
            lotSize: row.lotSize,
            ltp: live?.lastPrice ?? row.lastClose,
            bidPrice: live?.bidPrice ?? null,
            askPrice: live?.askPrice ?? null,
            volume: row.lastVolume,
            openInterest: row.lastOpenInterest,
          };
        }),
      });

      return {
        executionMode: runtime.executionMode,
        underlying: selected?.symbol ?? targetSymbol,
        underlyingId,
        expiryDate: targetExpiry ?? contracts[0]?.expiryDate ?? null,
        availableUnderlyings: underlyings.map((u) => ({
          underlyingId: u.underlyingId,
          symbol: u.symbol,
          spotPrice: runtime.simulator.getQuote(u.underlyingId)?.lastPrice ?? u.spotPrice,
          expiries: u.expiries,
        })),
        availableExpiries,
        spotPrice,
        pcrOi: analytics.pcrOi,
        maxPainStrike: analytics.maxPainStrike,
        rows: analytics.rows,
      };
    });
  });

  /** POST /api/v1/execution/fo/baskets — route multi-leg F&O basket through MultiLegExecutionRouter (protective BUY wings first). */
  app.post(
    '/api/v1/execution/fo/baskets',
    { config: { permission: 'execution:write' } },
    async (req, reply) => {
      const body = placeFoBasketBodySchema.parse(req.body);
      if (body.mode === 'LIVE' && runtime.executionMode === 'SHADOW') {
        throw new ApiError(
          'VALIDATION_FAILED',
          'OMS_EXECUTION_MODE=SHADOW blocks live basket routing; promote to CANARY or LIVE first',
        );
      }

      const principalId =
        req.principal?.kind === 'user' ? req.principal.userId : '00000000-0000-0000-0000-000000000000';
      const legs = body.legs.map((leg, index) => {
        const liveQuote = runtime.simulator.getQuote(leg.instrumentId);
        const referenceLtp = leg.referenceLtp ?? liveQuote?.lastPrice ?? leg.limitPrice ?? undefined;
        if (!referenceLtp) {
          throw new ApiError(
            'VALIDATION_FAILED',
            `referenceLtp (or a live L1 quote) is required for basket leg ${index + 1}`,
          );
        }
        return {
          instrumentId: leg.instrumentId,
          exchange: leg.exchange,
          side: leg.side,
          orderType: leg.orderType,
          productType: leg.productType,
          quantity: leg.quantity,
          referenceLtp,
          ...(leg.limitPrice ? { limitPrice: leg.limitPrice } : {}),
          ...(leg.triggerPrice ? { triggerPrice: leg.triggerPrice } : {}),
          ...(leg.freezeQuantity ? { freezeQuantity: leg.freezeQuantity } : {}),
          ...(leg.assumedSlippageBps ? { assumedSlippageBps: leg.assumedSlippageBps } : {}),
        };
      });

      const basketKey = body.basketKey ?? `fo-basket-${randomUUID()}`;
      const result = await runtime.executeMultiLegBasket(
        {
          basketKey,
          principalId,
          ...(body.strategyId ? { strategyId: body.strategyId } : {}),
          ...(body.hedgeRecoveryBudgetMs ? { hedgeRecoveryBudgetMs: body.hedgeRecoveryBudgetMs } : {}),
          legs,
        },
        body.mode,
      );

      if (!result.ok) {
        throw new ApiError('VALIDATION_FAILED', result.reason ?? `Multi-leg basket ${result.status}`, {
          extensions: { basketResult: result },
        });
      }

      return reply.code(201).send({
        executionMode: runtime.executionMode,
        routeMode: body.mode,
        basket: result,
      });
    },
  );

  /** GET /api/v1/execution/portfolio/holdings — read stored broker demat equity & Coin MF holdings (read-only). */
  app.get('/api/v1/execution/portfolio/holdings', { config: { permission: 'execution:read' } }, async () => {
    const statusSnap = runtime.snapshot();
    const brokerAdapterId = statusSnap.brokerAdapterId;

    return withClient(pool, async (c) => {
      const [equityRows, mfRows] = await Promise.all([
        listBrokerHoldings(c, brokerAdapterId),
        listMfHoldings(c, brokerAdapterId),
      ]);

      const cached = runtime.getLastHoldingsSync();
      if (equityRows.length === 0 && mfRows.length === 0 && cached) {
        return {
          executionMode: runtime.executionMode,
          liveBrokerConfigured: statusSnap.liveBrokerConfigured,
          readOnlySync: true,
          ...cached,
        };
      }

      const timestamps = [...equityRows.map((r) => r.syncedAt), ...mfRows.map((r) => r.syncedAt)].sort();
      const latestSyncedAt = timestamps[timestamps.length - 1] ?? null;
      const summary = summarizePortfolioHoldings({
        syncedAt: latestSyncedAt,
        brokerAdapterId,
        equityHoldings: equityRows,
        mfHoldings: mfRows,
      });

      return {
        executionMode: runtime.executionMode,
        liveBrokerConfigured: statusSnap.liveBrokerConfigured,
        readOnlySync: true,
        ...summary,
      };
    });
  });

  /** POST /api/v1/execution/portfolio/sync — pull read-only equity holdings + MF holdings from Kite Connect. */
  app.post('/api/v1/execution/portfolio/sync', { config: { permission: 'execution:write' } }, async () => {
    const statusSnap = runtime.snapshot();
    try {
      const synced = await runtime.syncPortfolioHoldings();
      return {
        executionMode: runtime.executionMode,
        liveBrokerConfigured: statusSnap.liveBrokerConfigured,
        readOnlySync: true,
        ...synced,
      };
    } catch (err) {
      throw new ApiError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : 'Read-only portfolio holdings sync unavailable',
      );
    }
  });

  /** GET /api/v1/execution/kite/login-url — return Zerodha Kite Connect v3 daily login URL & status. */
  app.get('/api/v1/execution/kite/login-url', { config: { permission: 'execution:read' } }, async () => {
    return runtime.getKiteLoginUrl();
  });

  /** POST /api/v1/execution/kite/session — exchange daily Kite OAuth request_token & hot-activate session. */
  app.post('/api/v1/execution/kite/session', { config: { permission: 'execution:write' } }, async (req) => {
    const body = kiteSessionExchangeBodySchema.parse(req.body);
    let token = body.requestToken ?? '';
    if (!token && body.callbackUrl) {
      try {
        const parsed = new URL(body.callbackUrl);
        token = parsed.searchParams.get('request_token')?.trim() ?? '';
      } catch {
        throw new ApiError('VALIDATION_FAILED', 'callbackUrl is not a valid URL');
      }
    }
    if (!token) {
      throw new ApiError('VALIDATION_FAILED', 'request_token query parameter is missing or empty');
    }
    try {
      return await runtime.exchangeKiteRequestToken(token);
    } catch (err) {
      throw new ApiError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : 'Kite session token exchange failed',
      );
    }
  });
}
