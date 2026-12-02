import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Secret } from '@tradesoft/config';
import {
  attachAlgoMetadata,
  ExchangeTokenBucketRateLimiter,
  generateTotp,
  LiveShadowCoordinator,
  MultiLegExecutionRouter,
  OrderExecutionService,
  PositionReconciliationService,
  PreMarketReadinessService,
  ShadowOrderBookSimulator,
  StaticIpVerifier,
  type BrokerExecutionPort,
  type BrokerPlaceOrderRequest,
  type BrokerPlaceOrderResult,
} from '../src/index.ts';
import type {
  BarStreamEvent,
  MarketDataPort,
  SubscribeBarsRequest,
  SubscriptionHandle,
} from '@tradesoft/domain';

describe('SEBI-2026 Compliance Guards', () => {
  it('StaticIpVerifier fails closed on missing config, IP drift, or lookup error', async () => {
    const unconfigured = new StaticIpVerifier(undefined, {
      getOutboundPublicIp: async () => '203.0.113.10',
    });
    expect((await unconfigured.verify()).verified).toBe(false);

    const drifted = new StaticIpVerifier('203.0.113.10', {
      getOutboundPublicIp: async () => '198.51.100.42',
    });
    const driftRes = await drifted.verify();
    expect(driftRes.verified).toBe(false);
    expect(driftRes.reason).toContain('drifted');

    const matching = new StaticIpVerifier('203.0.113.10', {
      getOutboundPublicIp: async () => '203.0.113.10',
    });
    expect((await matching.verify()).verified).toBe(true);
  });

  it('generates RFC 6238 TOTP and verifies 08:45 AM IST pre-market session readiness', async () => {
    // RFC 6238 test vector secret "12345678901234567890" in base32 = GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    const secret = new Secret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const code = generateTotp(secret, 59_000, 30, 8);
    expect(code).toBe('94287082');

    let seenTotp = '';
    const readiness = new PreMarketReadinessService({
      ipVerifier: new StaticIpVerifier('203.0.113.10', {
        getOutboundPublicIp: async () => '203.0.113.10',
      }),
      authHealth: {
        adapterId: 'zerodha-kite',
        verifySession: async (totp) => {
          seenTotp = totp;
          return { healthy: true };
        },
      },
      totpSecret: secret,
    });

    const res = await readiness.runReadinessCheck({
      sessionDate: '2026-12-01',
      nowMs: 1_796_094_900_000,
    });
    expect(res.ready).toBe(true);
    expect(res.egressIp).toBe('203.0.113.10');
    expect(seenTotp).toHaveLength(6);
  });

  it('enforces < 10 OPS rate limit and prioritizes EXIT/hedge orders over ENTRY orders', async () => {
    expect(() => new ExchangeTokenBucketRateLimiter(10)).toThrow(RangeError);

    const limiter = new ExchangeTokenBucketRateLimiter(2); // 2 OPS -> drains bucket after 2 immediate calls
    const orderLog: string[] = [];

    // Exhaust initial 2 tokens immediately
    await limiter.acquire('NFO', false);
    await limiter.acquire('NFO', false);

    // Queue an ENTRY first, then an EXIT; EXIT must resolve before ENTRY
    const entryPromise = limiter.acquire('NFO', false).then(() => orderLog.push('ENTRY'));
    const exitPromise = limiter.acquire('NFO', true).then(() => orderLog.push('EXIT'));

    await Promise.all([entryPromise, exitPromise]);
    expect(orderLog[0]).toBe('EXIT');
    expect(orderLog[1]).toBe('ENTRY');
  });

  it('attaches mandatory algoId metadata to broker payloads', () => {
    const tagged = attachAlgoMetadata(
      {
        idempotencyKey: 'k1',
        principalId: randomUUID(),
        instrumentId: randomUUID(),
        exchange: 'NFO',
        side: 'BUY',
        orderType: 'LIMIT',
        productType: 'NRML',
        quantity: '75',
        limitPrice: '24000',
      },
      'TS-STRAT-01',
    );
    expect(tagged.algoId).toBe('TS-STRAT-01');
  });
});

describe('ShadowOrderBookSimulator & MultiLegExecutionRouter', () => {
  it('simulates L1 bid/ask matching and measures Implementation Shortfall & Signal Parity', async () => {
    const sim = new ShadowOrderBookSimulator({
      now: () => '2026-12-01T09:30:00.000Z',
    });
    const instId = randomUUID();
    const principalId = randomUUID();

    sim.updateQuote({
      instrumentId: instId,
      bidPrice: '1000.00',
      askPrice: '1001.00',
      bidSize: '5000',
      askSize: '5000',
      lastPrice: '1000.50',
      barVolume: '100000',
      timestamp: '2026-12-01T09:30:00.000Z',
    });

    const svc = new OrderExecutionService({ broker: sim, defaultAlgoId: 'ALGO-SHADOW-1' });
    const out = await svc.executeOrder({
      principalId,
      instrumentId: instId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'MIS',
      quantity: '100',
      referenceLtp: '1000.50',
      clientTag: 'shd-1',
      assumedSlippageBps: '5',
    });

    expect(out.ok).toBe(true);
    expect(out.order?.status).toBe('FILLED');
    const metrics = sim.getShadowMetrics('shd-1')!;
    expect(metrics).toBeDefined();
    expect(Number(metrics.simulatedFillPrice)).toBeGreaterThanOrEqual(1001.0);
    expect(metrics.signalParityMatched).toBe(true);

    // Non-crossing LIMIT order rests as OPEN
    const limitOut = await svc.executeOrder({
      principalId,
      instrumentId: instId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'LIMIT',
      productType: 'MIS',
      quantity: '50',
      limitPrice: '995.00',
      referenceLtp: '1000.50',
      clientTag: 'shd-limit-rest',
    });
    expect(limitOut.ok).toBe(true);
    expect(limitOut.order?.status).toBe('OPEN');
  });

  it('orders BUY protective wings before SELL legs and emergency-flattens within 250ms if Leg 2 fails', async () => {
    const dispatchedSides: string[] = [];
    const sim = new ShadowOrderBookSimulator({ now: () => '2026-12-01T10:00:00.000Z' });
    const wingInst = randomUUID();
    const shortInst = randomUUID();
    const principalId = randomUUID();

    sim.updateQuote({
      instrumentId: wingInst,
      bidPrice: '50.00',
      askPrice: '50.50',
      bidSize: '10000',
      askSize: '10000',
      lastPrice: '50.25',
      barVolume: '100000',
      timestamp: '2026-12-01T10:00:00.000Z',
    });

    const flakyBroker: BrokerExecutionPort = {
      adapterId: 'flaky-test-broker',
      async placeOrder(order: BrokerPlaceOrderRequest): Promise<BrokerPlaceOrderResult> {
        dispatchedSides.push(`${order.side}:${order.instrumentId === wingInst ? 'WING' : 'SHORT'}`);
        if (order.instrumentId === shortInst && order.side === 'SELL') {
          const base = await sim.placeOrder({ ...order, instrumentId: wingInst });
          return {
            ...base,
            orderRecord: {
              ...base.orderRecord,
              status: 'BROKER_REJECTED',
              rejectionCode: 'MARGIN_SHORTFALL',
            },
            rejected: true,
            rejectionCode: 'MARGIN_SHORTFALL',
            rejectionReason: 'Insufficient peak margin for short leg',
          };
        }
        return sim.placeOrder(order);
      },
      cancelOrder: (tag) => sim.cancelOrder(tag),
      getOrderByClientTag: (tag) => sim.getOrderByClientTag(tag),
      getOpenOrders: (p, i) => sim.getOpenOrders(p, i),
      getPositions: (p) => sim.getPositions(p),
    };

    const executor = new OrderExecutionService({ broker: flakyBroker });
    const router = new MultiLegExecutionRouter(executor);

    // Deliberately pass SELL leg first in input array; router must reorder BUY wing first!
    const basketRes = await router.executeBasket({
      basketKey: 'iron-condor-1',
      principalId,
      strategyId: 'STRAT_IC',
      hedgeRecoveryBudgetMs: 250,
      legs: [
        {
          instrumentId: shortInst,
          exchange: 'NFO',
          side: 'SELL',
          orderType: 'LIMIT',
          productType: 'NRML',
          quantity: '75',
          limitPrice: '120',
          referenceLtp: '120',
        },
        {
          instrumentId: wingInst,
          exchange: 'NFO',
          side: 'BUY',
          orderType: 'LIMIT',
          productType: 'NRML',
          quantity: '75',
          limitPrice: '55',
          referenceLtp: '50.25',
        },
      ],
    });

    expect(dispatchedSides).toEqual(['BUY:WING', 'SELL:SHORT', 'SELL:WING']);
    expect(basketRes.ok).toBe(false);
    expect(basketRes.status).toBe('FLATTENED');
    expect(basketRes.hedgeRecoveryMs).toBeLessThan(250);
    expect(basketRes.killSwitchEngaged).toBe(false);

    // Verify reconciliation detects clean zero net position after emergency flatten
    const recon = new PositionReconciliationService({ broker: sim });
    const reconRes = await recon.reconcile(principalId);
    expect(reconRes.driftDetected).toBe(false);
  });

  it('enforces OMS_EXECUTION_MODE=SHADOW gate and computes live shadow PnL in LiveShadowCoordinator', async () => {
    const fakeBroker: BrokerExecutionPort = {
      adapterId: 'kite-connect-live-v1',
      placeOrder: async () => {
        throw new Error('should never run');
      },
      cancelOrder: async () => false,
      getOrderByClientTag: async () => null,
      getOpenOrders: async () => [],
      getPositions: async () => [],
    };
    expect(
      () =>
        new OrderExecutionService({
          broker: fakeBroker,
          executionMode: 'SHADOW',
          enforceExecutionModeGate: true,
        }),
    ).toThrow(/OMS_EXECUTION_MODE=SHADOW refuses non-shadow broker adapter/);

    const instId = randomUUID();
    const principalId = randomUUID();
    let capturedSink: ((ev: BarStreamEvent) => void | Promise<void>) | null = null;
    const mockMarketData: MarketDataPort = {
      subscribeBars: async (_sub: SubscribeBarsRequest, sink): Promise<SubscriptionHandle> => {
        capturedSink = sink;
        return {
          id: 'mock-kite-1',
          unsubscribe: () => {},
          health: () => ({ connected: true, lastEventAt: '2026-12-01T09:16:00.000Z', errorCount: 0 }),
        };
      },
    };

    const coord = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      marketData: mockMarketData,
      now: () => '2026-12-01T09:16:00.000Z',
    });

    expect(() => coord.assertModeAllows('CANARY')).toThrow(/blocks CANARY execution/);
    await coord.startStream({ instrumentIds: [instId], timeframes: ['15m'], mode: 'realtime' });

    coord.ingestQuote({
      instrumentId: instId,
      bidPrice: '100.0000',
      askPrice: '100.2000',
      bidSize: '5000',
      askSize: '5000',
      lastPrice: '100.1000',
      barVolume: '50000',
      timestamp: '2026-12-01T09:16:00.000Z',
    });

    const { outcome, metrics } = await coord.placeShadowOrder({
      principalId,
      instrumentId: instId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'MIS',
      quantity: '10',
      referenceLtp: '100.1000',
      clientTag: 'shadow-live-test-1',
    });

    expect(outcome.ok).toBe(true);
    expect(metrics?.simulatedFillPrice).toBeTruthy();

    // Subsequent tick moves higher -> unrealized PnL updates against new LTP
    coord.ingestQuote({
      instrumentId: instId,
      bidPrice: '105.0000',
      askPrice: '105.2000',
      bidSize: '5000',
      askSize: '5000',
      lastPrice: '105.1000',
      barVolume: '60000',
      timestamp: '2026-12-01T09:17:00.000Z',
    });

    await capturedSink!({
      kind: 'bar',
      bar: {
        instrumentId: instId,
        timeframe: '15m',
        barTimestamp: '2026-12-01T03:45:00.000Z',
        sessionDate: '2026-12-01',
        open: '100.1000',
        high: '105.2000',
        low: '100.0000',
        close: '105.1000',
        volume: '60000',
        isPartial: true,
        sourceId: 'kite-ws',
        revision: 1,
      },
    });

    const snap = coord.snapshot(principalId);
    expect(snap.executionMode).toBe('SHADOW');
    expect(snap.health.connected).toBe(true);
    expect(snap.metrics.ticksReceived).toBe(2);
    expect(snap.metrics.barsReceived).toBe(1);
    expect(snap.positions).toHaveLength(1);
    expect(Number(snap.totalUnrealizedPnl)).toBeGreaterThan(0);
    coord.stopStream();
  });
});
