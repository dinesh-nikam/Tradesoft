import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import pgModule from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  createStrategyDeployment,
  engageKillSwitch,
  migrate,
  runDailyPostMarketAttribution,
  transitionDeploymentStage,
} from '@tradesoft/db';
import {
  MultiLegExecutionRouter,
  OrderExecutionService,
  PositionReconciliationService,
  ShadowOrderBookSimulator,
  StaticIpVerifier,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('OMS Execution, Shadow Simulator & Lifecycle (Integration)', () => {
  let db: ScratchDatabase;
  let pool: pg.Pool;
  let userId: string;
  let nseInstrumentId: string;
  let nfoInstrumentId: string;

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    const c = await db.connect();
    try {
      await migrate(c);
      const u = await c.query<{ id: string }>(
        `insert into iam.app_user (email, display_name, password_hash, status)
         values ('trader@tradesoft.local', 'Quant Trader', 'hash', 'ACTIVE')
         returning id::text`,
      );
      userId = u.rows[0]!.id;

      await c.query(
        `insert into ref.exchange (code, name, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange', '09:15:00', '15:30:00'),
                ('NFO', 'NSE Futures & Options', '09:15:00', '15:30:00')
         on conflict (code) do nothing`,
      );
      const exNse = await c.query<{ id: string }>(`select id::text from ref.exchange where code = 'NSE'`);
      const exNfo = await c.query<{ id: string }>(`select id::text from ref.exchange where code = 'NFO'`);

      const i1 = await c.query<{ id: string }>(
        `insert into ref.instrument (exchange_id, symbol, series, name, instrument_type, asset_class, lot_size, tick_size, status)
         values ($1::uuid, 'RELIANCE', 'EQ', 'Reliance Industries', 'EQUITY', 'EQUITY', 1, 0.05, 'ACTIVE')
         returning id::text`,
        [exNse.rows[0]!.id],
      );
      nseInstrumentId = i1.rows[0]!.id;

      const i2 = await c.query<{ id: string }>(
        `insert into ref.instrument (exchange_id, symbol, series, name, instrument_type, asset_class, lot_size, tick_size, status, option_type, strike_price)
         values ($1::uuid, 'NIFTY26DEC24000CE', 'OPT', 'NIFTY 24000 CE', 'OPTION', 'EQUITY', 75, 0.05, 'ACTIVE', 'C', 24000)
         returning id::text`,
        [exNfo.rows[0]!.id],
      );
      nfoInstrumentId = i2.rows[0]!.id;

      await c.query(
        `insert into exec.risk_policy (
           principal_id, max_order_qty, max_order_notional, max_price_deviation_bps,
           max_position_qty, max_underlying_notional, max_daily_loss,
           max_open_orders_per_instrument, allowed_exchanges, allow_market_orders_on_derivatives
         ) values ($1::uuid, 5000, 5000000, 500, 5000, 10000000, 50000, 10, array['NSE','NFO'], true)`,
        [userId],
      );
    } finally {
      await c.end();
    }

    pool = new pgModule.Pool({ connectionString: db.url, max: 4 });
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  it('persists TOCTOU-safe orders, freeze slices, fills, positions, and post-market attribution', async () => {
    const sim = new ShadowOrderBookSimulator({ dbPool: pool });
    sim.updateQuote({
      instrumentId: nfoInstrumentId,
      bidPrice: '150.00',
      askPrice: '150.50',
      bidSize: '10000',
      askSize: '10000',
      lastPrice: '150.25',
      barVolume: '100000',
      timestamp: '2026-12-01T10:15:00.000Z',
    });

    const svc = new OrderExecutionService({
      broker: sim,
      dbPool: pool,
      ipVerifier: new StaticIpVerifier('203.0.113.10', { getOutboundPublicIp: async () => '203.0.113.10' }),
      requireStaticIpVerification: true,
    });

    // Freeze limit 150 on 300 qty -> deterministic 2 slices (:slice:0 and :slice:1)
    const out = await svc.executeOrder({
      principalId: userId,
      instrumentId: nfoInstrumentId,
      exchange: 'NFO',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'NRML',
      quantity: '300',
      freezeQuantity: '150',
      strategyId: 'STRAT_ALPHA',
      segment: 'NFO_OPTIONS',
      referenceLtp: '150.25',
      clientTag: 'nfo-freeze-test-1',
    });

    expect(out.ok).toBe(true);
    expect(out.order?.status).toBe('FILLED');
    expect(out.childSlices).toHaveLength(2);
    expect(out.childSlices![0]!.idempotencyKey).toBe('nfo-freeze-test-1:slice:0');
    expect(out.childSlices![1]!.idempotencyKey).toBe('nfo-freeze-test-1:slice:1');

    // Idempotent replay returns existing order without duplicating fills
    const replay = await svc.executeOrder({
      principalId: userId,
      instrumentId: nfoInstrumentId,
      exchange: 'NFO',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'NRML',
      quantity: '300',
      freezeQuantity: '150',
      strategyId: 'STRAT_ALPHA',
      segment: 'NFO_OPTIONS',
      referenceLtp: '150.25',
      clientTag: 'nfo-freeze-test-1',
    });
    expect(replay.ok).toBe(true);
    expect(replay.reused).toBe(true);

    // Conflicting payload on same idempotency key fails closed
    const conflict = await svc.executeOrder({
      principalId: userId,
      instrumentId: nfoInstrumentId,
      exchange: 'NFO',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'NRML',
      quantity: '375',
      referenceLtp: '150.25',
      clientTag: 'nfo-freeze-test-1',
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.errorCode).toBe('IDEMPOTENCY_CONFLICT');

    // Verify exec.position reflects 300 netQty
    const posRes = await svc.getPositions(userId);
    expect(posRes.positions.some((p) => p.instrumentId === nfoInstrumentId && Number(p.netQty) === 300)).toBe(
      true,
    );

    // Run daily attribution worker function
    const c = await pool.connect();
    try {
      const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const attr = await runDailyPostMarketAttribution(c, todayIst);
      expect(attr.attributedCount).toBeGreaterThanOrEqual(2);
    } finally {
      c.release();
    }
  });

  it('tracks strategy lifecycle promotions and shadow fill metrics in PostgreSQL', async () => {
    const c = await pool.connect();
    let depId: string;
    try {
      const dep = await createStrategyDeployment(
        c,
        {
          strategyCode: `STRAT_INT_${randomUUID().slice(0, 6)}`,
          strategyName: 'NIFTY Mean Reversion',
          instrumentId: nseInstrumentId,
          segment: 'NSE_EQUITY_INTRADAY',
          maxAllocationInr: '1000000',
          expectedMaxDrawdownPct: '10',
          assumedSlippageBps: '10',
          algoId: 'TS-MR-01',
          oosNetSharpe: '1.50',
          oosProfitFactor: '1.75',
          dsrPValue: '0.01',
          oosTrades: 140,
        },
        userId,
      );
      depId = dep.id;

      const v1 = await transitionDeploymentStage(c, {
        deploymentId: depId,
        event: { kind: 'VERIFY_WFO', reason: 'Passed WFO', at: new Date().toISOString() },
        actorUserId: userId,
      });
      expect(v1.stage).toBe('WFO_VERIFIED');

      const v2 = await transitionDeploymentStage(c, {
        deploymentId: depId,
        event: { kind: 'START_SHADOW', reason: 'Start shadow', at: new Date().toISOString() },
        actorUserId: userId,
      });
      expect(v2.stage).toBe('SHADOW_LIVE');
    } finally {
      c.release();
    }

    const sim = new ShadowOrderBookSimulator({ dbPool: pool });
    sim.updateQuote({
      instrumentId: nseInstrumentId,
      bidPrice: '2500.00',
      askPrice: '2500.50',
      bidSize: '5000',
      askSize: '5000',
      lastPrice: '2500.25',
      barVolume: '1000000',
      timestamp: '2026-12-01T11:00:00.000Z',
    });

    await sim.placeOrder({
      idempotencyKey: `shadow-dep-${randomUUID()}`,
      principalId: userId,
      instrumentId: nseInstrumentId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'MIS',
      quantity: '10',
      referenceLtp: '2500.25',
      deploymentId: depId,
      assumedSlippageBps: '10',
      sessionDate: '2026-12-01',
    });

    const c2 = await pool.connect();
    try {
      const check = await c2.query<{ shadow_trades: number }>(
        'select shadow_trades from strat.deployment where id = $1::uuid',
        [depId],
      );
      expect(check.rows[0]!.shadow_trades).toBe(1);

      // Verify reconciliation triggers PRINCIPAL kill switch on drift
      const recon = new PositionReconciliationService({ broker: sim, dbPool: pool });
      const drift = await recon.reconcile(userId);
      expect(drift.driftDetected).toBe(true);
      expect(drift.killSwitchEngaged).toBe(true);
    } finally {
      c2.release();
    }

    // Verify engaged kill switch blocks subsequent orders
    const svc = new OrderExecutionService({ broker: sim, dbPool: pool });
    const blocked = await svc.executeOrder({
      principalId: userId,
      instrumentId: nseInstrumentId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'MARKET',
      productType: 'MIS',
      quantity: '10',
      referenceLtp: '2500',
      clientTag: `blocked-${randomUUID()}`,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errorCode).toBe('RISK_REJECTED');

    // Engage explicit strategy kill-switch test
    const c3 = await pool.connect();
    try {
      const ks = await engageKillSwitch(c3, {
        scope: 'STRATEGY',
        strategyId: 'STRAT_TEST',
        reason: 'Manual test',
        actorUserId: userId,
      });
      expect(ks.engaged).toBe(true);
    } finally {
      c3.release();
    }
    void MultiLegExecutionRouter;
  });
});
