import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createKeyring, HEAD_MIGRATION_VERSION, RevocationSet, signAccessToken } from '@tradesoft/db';
import {
  KiteConnectBrokerAdapter,
  LiveShadowCoordinator,
  PositionReconciliationService,
  PreMarketReadinessService,
  StaticIpVerifier,
} from '@tradesoft/execution';
import { buildApp } from '../src/app.ts';
import type { ApiDeps } from '../src/platform.ts';

const { privateKey } = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function createHarness(executionMode: 'SHADOW' | 'CANARY' | 'LIVE' = 'SHADOW') {
  const keyring = createKeyring(privateKey);
  const revocations = new RevocationSet();
  revocations.lastPollAt = new Date();
  const query = async (sql: string) => {
    if (sql.includes('audit.security_event') || sql.includes('audit.audit_event')) {
      return { rows: [{ id: 'audit-1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  const pool = {
    query,
    connect: async () => ({ query, release: () => {} }),
  } as unknown as pg.Pool;

  const executionRuntime = new LiveShadowCoordinator({
    executionMode,
    now: () => '2026-12-01T10:00:00.000Z',
  });

  const deps: ApiDeps = {
    pool,
    identity: {
      keyring,
      issuer: 'https://tradesoft.test',
      audience: 'tradesoft-api',
      mfaKey: Buffer.alloc(32, 7),
      mfaKeyId: 1,
      blocklist: new Set<string>(),
      revocations,
    },
    buildSha: 'test-sha',
    schemaHeadVersion: HEAD_MIGRATION_VERSION,
    executionRuntime,
    executionMode,
  };

  const app = buildApp(deps);
  const token = (perms: string[], userId = randomUUID()) =>
    signAccessToken(keyring, {
      iss: 'https://tradesoft.test',
      aud: 'tradesoft-api',
      sub: userId,
      sid: randomUUID(),
      ver: 1,
      roles: ['ADMIN'],
      perms,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });

  return { app, token, executionRuntime };
}

describe('Live Stream & Shadow Execution API', () => {
  it('enforces permissions, injects L1 quotes, fills shadow orders, and tracks live PnL', async () => {
    const { app, token, executionRuntime } = createHarness('SHADOW');
    const userId = randomUUID();
    const readOnlyToken = token(['execution:read'], userId);
    const writeToken = token(['execution:read', 'execution:write'], userId);
    const instId = randomUUID();

    // 1. execution:read cannot inject quotes or place shadow orders
    const forbiddenQuote = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/live/quotes',
      headers: { authorization: `Bearer ${readOnlyToken}` },
      payload: {
        instrumentId: instId,
        bidPrice: '1000.00',
        askPrice: '1000.50',
        lastPrice: '1000.25',
      },
    });
    expect(forbiddenQuote.statusCode).toBe(403);

    // 2. Placing shadow order without L1 quote fails cleanly with 422
    const noQuoteOrder = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/shadow/orders',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {
        instrumentId: instId,
        exchange: 'NSE',
        side: 'BUY',
        orderType: 'MARKET',
        productType: 'MIS',
        quantity: '10',
      },
    });
    expect(noQuoteOrder.statusCode).toBe(422);

    // 3. Inject L1 quote in SHADOW mode
    const quoteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/live/quotes',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {
        instrumentId: instId,
        bidPrice: '1000.00',
        askPrice: '1000.50',
        lastPrice: '1000.25',
        bidSize: '5000',
        askSize: '5000',
      },
    });
    expect(quoteRes.statusCode).toBe(201);

    // 4. Place shadow market order against live L1 quote
    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/shadow/orders',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {
        instrumentId: instId,
        exchange: 'NSE',
        side: 'BUY',
        orderType: 'MARKET',
        productType: 'MIS',
        quantity: '10',
        clientTag: 'api-shadow-1',
      },
    });
    expect(orderRes.statusCode).toBe(201);
    const orderBody = orderRes.json();
    expect(orderBody.executionMode).toBe('SHADOW');
    expect(orderBody.order.status).toBe('FILLED');
    expect(orderBody.metrics.simulatedFillPrice).toBeTruthy();

    // 5. Move live quote up -> GET /live/status reflects updated unrealized PnL
    executionRuntime.ingestQuote({
      instrumentId: instId,
      bidPrice: '1010.00',
      askPrice: '1010.50',
      bidSize: '5000',
      askSize: '5000',
      lastPrice: '1010.25',
      timestamp: '2026-12-01T10:01:00.000Z',
    });

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/live/status',
      headers: { authorization: `Bearer ${readOnlyToken}` },
    });
    expect(statusRes.statusCode).toBe(200);
    const statusBody = statusRes.json();
    expect(statusBody.executionMode).toBe('SHADOW');
    expect(statusBody.metrics.ticksReceived).toBe(2);
    expect(statusBody.positions).toHaveLength(1);
    expect(Number(statusBody.totalUnrealizedPnl)).toBeGreaterThan(0);

    await app.close();
  });

  it('blocks manual quote injection when OMS_EXECUTION_MODE=LIVE', async () => {
    const { app, token } = createHarness('LIVE');
    const writeToken = token(['execution:read', 'execution:write']);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/live/quotes',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {
        instrumentId: randomUUID(),
        bidPrice: '100.00',
        askPrice: '100.50',
        lastPrice: '100.25',
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('VALIDATION_FAILED');
    await app.close();
  });

  it('blocks live orders in SHADOW mode and routes CANARY live orders, modify/cancel, signed postbacks, readiness, and recon', async () => {
    const shadowHarness = createHarness('SHADOW');
    const shadowWriteToken = shadowHarness.token(['execution:read', 'execution:write']);
    const blockedLive = await shadowHarness.app.inject({
      method: 'POST',
      url: '/api/v1/execution/live/orders',
      headers: { authorization: `Bearer ${shadowWriteToken}` },
      payload: {
        instrumentId: randomUUID(),
        exchange: 'NSE',
        side: 'BUY',
        orderType: 'MARKET',
        productType: 'MIS',
        quantity: '1',
        referenceLtp: '100',
      },
    });
    expect(blockedLive.statusCode).toBe(422);
    await shadowHarness.app.close();

    // Now test CANARY mode with KiteConnectBrokerAdapter
    const instId = randomUUID();
    const keyring = createKeyring(privateKey);
    const revocations = new RevocationSet();
    revocations.lastPollAt = new Date();
    const query = async (sql: string) => {
      if (sql.includes('audit.security_event') || sql.includes('audit.audit_event')) {
        return { rows: [{ id: 'audit-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };
    const pool = {
      query,
      connect: async () => ({ query, release: () => {} }),
    } as unknown as pg.Pool;

    const apiSecret = 'kite-postback-secret';
    const broker = new KiteConnectBrokerAdapter({
      apiKey: 'k',
      accessToken: 't',
      apiSecret,
      instrumentSymbolMap: { [instId]: { exchange: 'NSE', tradingsymbol: 'INFY' } },
      fetchImpl: async (input, init) => {
        const url = String(input);
        const json = (b: unknown) =>
          new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
        if (url.endsWith('/orders/regular') && init?.method === 'POST') {
          return json({ status: 'success', data: { order_id: 'KITE-LIVE-99' } });
        }
        if (url.includes('/orders/regular/KITE-LIVE-99') && init?.method === 'PUT') {
          return json({ status: 'success', data: { order_id: 'KITE-LIVE-99' } });
        }
        if (url.includes('/orders/regular/KITE-LIVE-99') && init?.method === 'DELETE') {
          return json({ status: 'success', data: { order_id: 'KITE-LIVE-99' } });
        }
        if (url.endsWith('/user/profile')) {
          return json({ status: 'success', data: { user_id: 'OP1' } });
        }
        if (url.endsWith('/portfolio/positions')) {
          return json({ status: 'success', data: { net: [] } });
        }
        return json({ status: 'success', data: {} });
      },
    });
    const ipVerifier = new StaticIpVerifier('203.0.113.10', {
      getOutboundPublicIp: async () => '203.0.113.10',
    });
    const readinessService = new PreMarketReadinessService({
      ipVerifier,
      authHealth: broker,
      totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    });
    const reconciliationService = new PositionReconciliationService({ broker });

    const executionRuntime = new LiveShadowCoordinator({
      executionMode: 'CANARY',
      liveBroker: broker,
      ipVerifier,
      readinessService,
      reconciliationService,
      postbackSecret: apiSecret,
      requireStaticIpVerification: true,
    });

    const app = buildApp({
      pool,
      identity: {
        keyring,
        issuer: 'https://tradesoft.test',
        audience: 'tradesoft-api',
        mfaKey: Buffer.alloc(32, 7),
        mfaKeyId: 1,
        blocklist: new Set<string>(),
        revocations,
      },
      buildSha: 'test-sha',
      schemaHeadVersion: HEAD_MIGRATION_VERSION,
      executionRuntime,
      executionMode: 'CANARY',
    });

    const writeToken = signAccessToken(keyring, {
      iss: 'https://tradesoft.test',
      aud: 'tradesoft-api',
      sub: randomUUID(),
      sid: randomUUID(),
      ver: 1,
      roles: ['ADMIN'],
      perms: ['execution:read', 'execution:write'],
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });

    const pmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/premarket/verify',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: { sessionDate: '2026-12-02' },
    });
    expect(pmRes.statusCode).toBe(200);
    expect(pmRes.json().ready).toBe(true);

    const liveOrder = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/live/orders',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {
        instrumentId: instId,
        exchange: 'NSE',
        side: 'BUY',
        orderType: 'LIMIT',
        productType: 'MIS',
        quantity: '10',
        limitPrice: '1500',
        referenceLtp: '1500',
      },
    });
    expect(liveOrder.statusCode).toBe(201);
    expect(liveOrder.json().order.brokerOrderId).toBe('KITE-LIVE-99');

    const modRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/execution/live/orders/KITE-LIVE-99',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: { quantity: '20', limitPrice: '1505' },
    });
    expect(modRes.statusCode).toBe(200);

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/execution/live/orders/KITE-LIVE-99',
      headers: { authorization: `Bearer ${writeToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().ok).toBe(true);

    // Unsigned / tampered postback rejected with 401
    const badPostback = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/broker/postback',
      payload: {
        order_id: 'KITE-LIVE-99',
        status: 'COMPLETE',
        order_timestamp: '2026-12-02 09:30:00',
        checksum: 'deadbeef'.repeat(8),
      },
    });
    expect(badPostback.statusCode).toBe(401);

    // Signed postback accepted
    const validChecksum = createHash('sha256')
      .update(`KITE-LIVE-992026-12-02 09:30:00${apiSecret}`)
      .digest('hex');
    const goodPostback = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/broker/postback',
      payload: {
        order_id: 'KITE-LIVE-99',
        status: 'COMPLETE',
        order_timestamp: '2026-12-02 09:30:00',
        checksum: validChecksum,
        filled_quantity: 10,
        average_price: 1500,
      },
    });
    expect(goodPostback.statusCode).toBe(200);
    expect(goodPostback.json().accepted).toBe(true);

    const reconRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/reconcile',
      headers: { authorization: `Bearer ${writeToken}` },
      payload: {},
    });
    expect(reconRes.statusCode).toBe(200);
    expect(reconRes.json().driftDetected).toBe(false);

    await app.close();
  });

  it('serves live NFO option-chain analytics and routes protective multi-leg baskets', async () => {
    const underlyingId = randomUUID();
    const ce24000Id = randomUUID();
    const pe24000Id = randomUUID();
    const ce24200Id = randomUUID();

    const keyring = createKeyring(privateKey);
    const revocations = new RevocationSet();
    revocations.lastPollAt = new Date();

    const query = async (sql: string) => {
      if (sql.includes('audit.security_event') || sql.includes('audit.audit_event')) {
        return { rows: [{ id: 'audit-1' }], rowCount: 1 };
      }
      if (sql.includes('array_agg(distinct i.expiry_date::text')) {
        return {
          rows: [
            {
              underlying_id: underlyingId,
              symbol: 'NIFTY',
              spot_price: '24050.00',
              expiries: ['2026-12-31'],
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('i.strike_price::text as strike_price')) {
        return {
          rows: [
            {
              instrument_id: ce24000Id,
              symbol: 'NIFTY26DEC24000CE',
              underlying_id: underlyingId,
              underlying_symbol: 'NIFTY',
              expiry_date: '2026-12-31',
              strike_price: '24000.00',
              option_type: 'C',
              lot_size: 75,
              tick_size: '0.05',
              spot_price: '24050.00',
              last_close: '310.00',
              last_volume: '20000',
              last_open_interest: '400000',
            },
            {
              instrument_id: pe24000Id,
              symbol: 'NIFTY26DEC24000PE',
              underlying_id: underlyingId,
              underlying_symbol: 'NIFTY',
              expiry_date: '2026-12-31',
              strike_price: '24000.00',
              option_type: 'P',
              lot_size: 75,
              tick_size: '0.05',
              spot_price: '24050.00',
              last_close: '240.00',
              last_volume: '22000',
              last_open_interest: '500000',
            },
            {
              instrument_id: ce24200Id,
              symbol: 'NIFTY26DEC24200CE',
              underlying_id: underlyingId,
              underlying_symbol: 'NIFTY',
              expiry_date: '2026-12-31',
              strike_price: '24200.00',
              option_type: 'C',
              lot_size: 75,
              tick_size: '0.05',
              spot_price: '24050.00',
              last_close: '185.00',
              last_volume: '15000',
              last_open_interest: '300000',
            },
          ],
          rowCount: 3,
        };
      }
      return { rows: [], rowCount: 0 };
    };

    const pool = {
      query,
      connect: async () => ({ query, release: () => {} }),
    } as unknown as pg.Pool;

    const executionRuntime = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      now: () => '2026-12-01T10:00:00.000Z',
    });
    executionRuntime.ingestQuote({
      instrumentId: ce24000Id,
      bidPrice: '312.00',
      askPrice: '314.00',
      bidSize: '500',
      askSize: '500',
      lastPrice: '313.00',
      timestamp: '2026-12-01T10:00:00.000Z',
    });
    executionRuntime.ingestQuote({
      instrumentId: pe24000Id,
      bidPrice: '239.00',
      askPrice: '241.00',
      bidSize: '500',
      askSize: '500',
      lastPrice: '240.00',
      timestamp: '2026-12-01T10:00:00.000Z',
    });
    executionRuntime.ingestQuote({
      instrumentId: ce24200Id,
      bidPrice: '184.00',
      askPrice: '186.00',
      bidSize: '500',
      askSize: '500',
      lastPrice: '185.00',
      timestamp: '2026-12-01T10:00:00.000Z',
    });

    const app = buildApp({
      pool,
      identity: {
        keyring,
        issuer: 'https://tradesoft.test',
        audience: 'tradesoft-api',
        mfaKey: Buffer.alloc(32, 7),
        mfaKeyId: 1,
        blocklist: new Set<string>(),
        revocations,
      },
      buildSha: 'test-sha',
      schemaHeadVersion: HEAD_MIGRATION_VERSION,
      executionRuntime,
      executionMode: 'SHADOW',
    });

    const token = signAccessToken(keyring, {
      iss: 'https://tradesoft.test',
      aud: 'tradesoft-api',
      sub: randomUUID(),
      sid: randomUUID(),
      ver: 1,
      roles: ['ADMIN'],
      perms: ['execution:read', 'execution:write'],
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });

    const chainRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/fo/option-chain?underlying=NIFTY',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(chainRes.statusCode).toBe(200);
    const chain = chainRes.json();
    expect(chain.underlying).toBe('NIFTY');
    expect(chain.spotPrice).toBe('24050.00');
    expect(chain.pcrOi).not.toBeNull();
    expect(chain.maxPainStrike).not.toBeNull();
    expect(chain.rows).toHaveLength(2);
    expect(chain.rows[0].call.bidAskSpread).toBe('2.00');
    expect(chain.rows[0].call.ivPct).not.toBeNull();
    expect(chain.rows[0].call.delta).not.toBeNull();

    const basketRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/fo/baskets',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        basketKey: 'api-bull-call-1',
        mode: 'SHADOW',
        strategyId: 'BULL-CALL-API',
        legs: [
          {
            instrumentId: ce24200Id,
            exchange: 'NFO',
            side: 'SELL',
            orderType: 'LIMIT',
            productType: 'MIS',
            quantity: '75',
            limitPrice: '184.00',
          },
          {
            instrumentId: ce24000Id,
            exchange: 'NFO',
            side: 'BUY',
            orderType: 'LIMIT',
            productType: 'MIS',
            quantity: '75',
            limitPrice: '314.00',
          },
        ],
      },
    });
    expect(basketRes.statusCode).toBe(201);
    const basketBody = basketRes.json();
    expect(basketBody.basket.status).toBe('HEDGED');
    expect(basketBody.basket.legOutcomes[0].order.side).toBe('BUY');
    expect(basketBody.basket.legOutcomes[1].order.side).toBe('SELL');

    const liveBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/fo/baskets',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        mode: 'LIVE',
        legs: [
          {
            instrumentId: ce24000Id,
            exchange: 'NFO',
            side: 'BUY',
            orderType: 'MARKET',
            productType: 'MIS',
            quantity: '75',
          },
        ],
      },
    });
    expect(liveBlocked.statusCode).toBe(422);

    await app.close();
  });

  it('serves and syncs read-only demat equity & Coin MF holdings via /api/v1/execution/portfolio/*', async () => {
    const keyring = createKeyring(privateKey);
    const revocations = new RevocationSet();
    revocations.lastPollAt = new Date();

    const storedEquity: Array<Record<string, unknown>> = [];
    const storedMf: Array<Record<string, unknown>> = [];

    const query = async (sql: string, params: unknown[] = []) => {
      if (sql === 'begin' || sql === 'commit' || sql === 'rollback') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('audit.security_event') || sql.includes('audit.audit_event')) {
        return { rows: [{ id: 'audit-1' }], rowCount: 1 };
      }
      if (sql.startsWith('delete from exec.broker_holding')) {
        storedEquity.length = 0;
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith('insert into exec.broker_holding')) {
        const row = {
          holding_id: randomUUID(),
          broker_adapter_id: params[0],
          exchange: params[1],
          tradingsymbol: params[2],
          isin: params[3],
          product: params[4],
          instrument_id: params[5],
          quantity: params[6],
          t1_quantity: params[7],
          authorised_quantity: params[8],
          collateral_quantity: params[9],
          average_price: params[10],
          last_price: params[11],
          close_price: params[12],
          pnl: params[13],
          day_change: params[14],
          day_change_pct: params[15],
          synced_at: new Date(String(params[16])),
        };
        storedEquity.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes('from exec.broker_holding')) {
        return { rows: [...storedEquity], rowCount: storedEquity.length };
      }
      if (sql.startsWith('delete from exec.mf_holding')) {
        storedMf.length = 0;
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith('insert into exec.mf_holding')) {
        const row = {
          mf_holding_id: randomUUID(),
          broker_adapter_id: params[0],
          folio: params[1],
          tradingsymbol: params[2],
          fund_name: params[3],
          quantity: params[4],
          average_price: params[5],
          last_price: params[6],
          pnl: params[7],
          last_price_date: params[8],
          synced_at: new Date(String(params[9])),
        };
        storedMf.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes('from exec.mf_holding')) {
        return { rows: [...storedMf], rowCount: storedMf.length };
      }
      return { rows: [], rowCount: 0 };
    };

    const pool = {
      query,
      connect: async () => ({ query, release: () => {} }),
    } as unknown as pg.Pool;

    const broker = new KiteConnectBrokerAdapter({
      apiKey: 'k',
      apiSecret: 's',
      accessToken: 'tok',
      dbPool: pool,
      now: () => '2026-12-02T12:00:00.000Z',
      fetchImpl: async (input) => {
        const u = new URL(typeof input === 'string' ? input : input.toString());
        if (u.pathname === '/portfolio/holdings') {
          return new Response(
            JSON.stringify({
              status: 'success',
              data: [
                {
                  tradingsymbol: 'INFY',
                  exchange: 'NSE',
                  isin: 'INE009A01021',
                  product: 'CNC',
                  quantity: 20,
                  t1_quantity: 0,
                  authorised_quantity: 20,
                  collateral_quantity: 0,
                  average_price: 1500,
                  last_price: 1800,
                  close_price: 1790,
                  pnl: 6000,
                  day_change: 10,
                  day_change_percentage: 0.5587,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.pathname === '/mf/holdings') {
          return new Response(
            JSON.stringify({
              status: 'success',
              data: [
                {
                  folio: '888999',
                  tradingsymbol: 'INF174K01LS2',
                  fund: 'Kotak Emerging Equity Direct Growth',
                  quantity: 100,
                  average_price: 110,
                  last_price: 140,
                  pnl: 3000,
                  last_price_date: '2026-12-01',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: 'error' }), { status: 404 });
      },
    });

    const executionRuntime = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      liveBroker: broker,
      dbPool: pool,
      now: () => '2026-12-02T12:00:00.000Z',
    });

    const app = buildApp({
      pool,
      identity: {
        keyring,
        issuer: 'https://tradesoft.test',
        audience: 'tradesoft-api',
        mfaKey: Buffer.alloc(32, 7),
        mfaKeyId: 1,
        blocklist: new Set<string>(),
        revocations,
      },
      buildSha: 'test-sha',
      schemaHeadVersion: HEAD_MIGRATION_VERSION,
      executionRuntime,
      executionMode: 'SHADOW',
    });

    const token = signAccessToken(keyring, {
      iss: 'https://tradesoft.test',
      aud: 'tradesoft-api',
      sub: randomUUID(),
      sid: randomUUID(),
      ver: 1,
      roles: ['ADMIN'],
      perms: ['execution:read', 'execution:write'],
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });

    const emptyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/portfolio/holdings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(emptyRes.statusCode).toBe(200);
    expect(emptyRes.json().equityCount).toBe(0);
    expect(emptyRes.json().readOnlySync).toBe(true);

    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/portfolio/sync',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(syncRes.statusCode).toBe(200);
    const syncBody = syncRes.json();
    expect(syncBody.equityCount).toBe(1);
    expect(syncBody.mfCount).toBe(1);
    // INFY: 20*1800 = 36000; Kotak MF: 100*140 = 14000 -> total 50000
    expect(syncBody.totalCurrentValue).toBe('50000.00');
    expect(syncBody.totalUnrealizedPnl).toBe('9000.00');

    const loadedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/portfolio/holdings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(loadedRes.statusCode).toBe(200);
    expect(loadedRes.json().equityHoldings[0].tradingsymbol).toBe('INFY');
    expect(loadedRes.json().mfHoldings[0].folio).toBe('888999');

    await app.close();
  });

  it('exposes /api/v1/execution/kite/login-url and exchanges callbackUrl request_token cleanly', async () => {
    const keyring = createKeyring(privateKey);
    const revocations = new RevocationSet();
    revocations.lastPollAt = new Date();
    const query = async () => ({ rows: [], rowCount: 0 });
    const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as pg.Pool;

    const broker = new KiteConnectBrokerAdapter({
      apiKey: 'kite-key-live',
      apiSecret: 'kite-secret-live',
      fetchImpl: async (input, init) => {
        const u = new URL(typeof input === 'string' ? input : input.toString());
        if (u.pathname === '/session/token') {
          const params = new URLSearchParams(String(init?.body ?? ''));
          expect(params.get('request_token')).toBe('req-cb-77');
          return new Response(
            JSON.stringify({
              status: 'success',
              data: { user_id: 'OP9999', access_token: 'tok-live-77', login_time: '2026-12-02 08:42:00' },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
      },
    });

    const executionRuntime = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      liveBroker: broker,
      kiteAuth: broker,
    });

    const app = buildApp({
      pool,
      identity: {
        keyring,
        issuer: 'https://tradesoft.test',
        audience: 'tradesoft-api',
        mfaKey: Buffer.alloc(32, 7),
        mfaKeyId: 1,
        blocklist: new Set<string>(),
        revocations,
      },
      buildSha: 'test-sha',
      schemaHeadVersion: HEAD_MIGRATION_VERSION,
      executionRuntime,
      executionMode: 'SHADOW',
    });

    const token = signAccessToken(keyring, {
      iss: 'https://tradesoft.test',
      aud: 'tradesoft-api',
      sub: randomUUID(),
      sid: randomUUID(),
      ver: 1,
      roles: ['ADMIN'],
      perms: ['execution:read', 'execution:write'],
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });

    const beforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/kite/login-url',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(beforeRes.statusCode).toBe(200);
    expect(beforeRes.json()).toEqual({
      configured: true,
      connected: false,
      loginUrl: 'https://kite.zerodha.com/connect/login?v=3&api_key=kite-key-live',
    });

    const exchangeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/execution/kite/session',
      headers: { authorization: `Bearer ${token}` },
      payload: { callbackUrl: 'https://tradesoft.example/callback?request_token=req-cb-77&status=success' },
    });
    expect(exchangeRes.statusCode).toBe(200);
    expect(exchangeRes.json()).toEqual({
      ok: true,
      userId: 'OP9999',
      loginTime: '2026-12-02 08:42:00',
    });

    const afterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/execution/kite/login-url',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterRes.statusCode).toBe(200);
    expect(afterRes.json().connected).toBe(true);

    await app.close();
  });
});
