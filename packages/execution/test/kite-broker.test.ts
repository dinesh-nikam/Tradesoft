import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import {
  applyBrokerOrderUpdate,
  KiteConnectBrokerAdapter,
  LiveShadowCoordinator,
  OrderExecutionService,
  PositionReconciliationService,
  PreMarketReadinessService,
  StaticIpVerifier,
  verifyKitePostbackChecksum,
} from '../src/index.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('KiteConnectBrokerAdapter & Slice 2 Live Execution', () => {
  it('places, modifies, cancels, lists orders/positions, and verifies session via Kite v3 REST', async () => {
    const instId = randomUUID();
    const calls: Array<{ url: string; method: string; body?: string; auth?: string; version?: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        ...(headers.get('authorization') ? { auth: headers.get('authorization')! } : {}),
        ...(headers.get('x-kite-version') ? { version: headers.get('x-kite-version')! } : {}),
      });

      if (url.endsWith('/orders/regular') && init?.method === 'POST') {
        return jsonResponse({ status: 'success', data: { order_id: '261202000123456' } });
      }
      if (url.includes('/orders/regular/261202000123456') && init?.method === 'PUT') {
        return jsonResponse({ status: 'success', data: { order_id: '261202000123456' } });
      }
      if (url.includes('/orders/regular/261202000123456') && init?.method === 'DELETE') {
        return jsonResponse({ status: 'success', data: { order_id: '261202000123456' } });
      }
      if (url.endsWith('/orders')) {
        return jsonResponse({
          status: 'success',
          data: [
            {
              order_id: '261202000123456',
              exchange: 'NFO',
              tradingsymbol: 'NIFTY26DEC24500CE',
              transaction_type: 'BUY',
              order_type: 'SL-M',
              product: 'NRML',
              quantity: 75,
              filled_quantity: 0,
              pending_quantity: 75,
              price: 0,
              trigger_price: 120,
              average_price: 0,
              status: 'TRIGGER PENDING',
              tag: 'TS-ALGO:12345678',
            },
          ],
        });
      }
      if (url.endsWith('/portfolio/positions')) {
        return jsonResponse({
          status: 'success',
          data: {
            net: [
              {
                tradingsymbol: 'NIFTY26DEC24500CE',
                exchange: 'NFO',
                product: 'NRML',
                quantity: 75,
                buy_quantity: 75,
                sell_quantity: 0,
                buy_price: 122.5,
                sell_price: 0,
                realised: 0,
              },
            ],
          },
        });
      }
      if (url.endsWith('/user/profile')) {
        return jsonResponse({ status: 'success', data: { user_id: 'AB1234' } });
      }
      return jsonResponse({ status: 'error', message: 'unexpected endpoint' }, 404);
    };

    const adapter = new KiteConnectBrokerAdapter({
      apiKey: 'kite-api-key',
      accessToken: 'kite-access-token',
      apiSecret: 'kite-api-secret',
      instrumentSymbolMap: {
        [instId]: { exchange: 'NFO', tradingsymbol: 'NIFTY26DEC24500CE' },
      },
      fetchImpl: mockFetch,
      now: () => '2026-12-02T04:00:00.000Z',
    });

    const principalId = randomUUID();
    const placed = await adapter.placeOrder({
      idempotencyKey: 'kite-order-12345678',
      principalId,
      instrumentId: instId,
      exchange: 'NFO',
      side: 'BUY',
      orderType: 'SL_M',
      productType: 'NRML',
      quantity: '75',
      triggerPrice: '120',
      algoId: 'TS-ALGO-V1',
    });

    expect(placed.rejected).toBeUndefined();
    expect(placed.brokerOrderId).toBe('261202000123456');
    expect(placed.orderRecord.status).toBe('OPEN');

    const postCall = calls[0]!;
    expect(postCall.auth).toBe('token kite-api-key:kite-access-token');
    expect(postCall.version).toBe('3');
    expect(postCall.body).toContain('order_type=SL-M');
    expect(postCall.body).toContain('tradingsymbol=NIFTY26DEC24500CE');

    const modified = await adapter.modifyOrder({
      brokerOrderId: '261202000123456',
      quantity: '150',
      triggerPrice: '125',
    });
    expect(modified.brokerOrderId).toBe('261202000123456');

    const openOrders = await adapter.getOpenOrders(principalId);
    expect(openOrders).toHaveLength(1);
    expect(openOrders[0]!.orderType).toBe('SL_M');

    const positions = await adapter.getPositions(principalId);
    expect(positions).toHaveLength(1);
    expect(positions[0]!.instrumentId).toBe(instId);
    expect(positions[0]!.netQty).toBe('75.000000');
    expect(positions[0]!.avgBuyPrice).toBe('122.500000');

    expect(await adapter.verifySession('123456')).toEqual({ healthy: true });
    expect(await adapter.cancelOrder('kite-order-12345678')).toBe(true);
  });

  it('verifies Kite postback SHA-256 checksum and applies fill updates transactionally', async () => {
    const orderId = '261202000123456';
    const orderTs = '2026-12-02 09:30:00';
    const apiSecret = 'super-secret-value';
    const checksum = createHash('sha256').update(`${orderId}${orderTs}${apiSecret}`).digest('hex');

    expect(
      verifyKitePostbackChecksum({
        orderId,
        orderTimestamp: orderTs,
        checksum,
        apiSecret,
      }),
    ).toBe(true);
    expect(
      verifyKitePostbackChecksum({
        orderId,
        orderTimestamp: orderTs,
        checksum: '0'.repeat(64),
        apiSecret,
      }),
    ).toBe(false);

    const dbOrderId = randomUUID();
    const principalId = randomUUID();
    const instId = randomUUID();
    const sqlLog: string[] = [];

    const mockPool = {
      connect: async () => ({
        query: async (sql: string) => {
          sqlLog.push(sql);
          if (sql.includes('from exec.order')) {
            return {
              rows: [
                {
                  order_id: dbOrderId,
                  parent_order_id: null,
                  principal_id: principalId,
                  strategy_id: null,
                  instrument_id: instId,
                  exchange: 'NSE',
                  side: 'BUY',
                  order_type: 'MARKET',
                  product_type: 'MIS',
                  quantity: '10',
                  filled_quantity: '0',
                  remaining_quantity: '10',
                  limit_price: null,
                  trigger_price: null,
                  average_fill_price: null,
                  status: 'OPEN',
                  idempotency_key: 'tag-1',
                  request_fingerprint: 'fp-1',
                  broker_adapter_id: 'kite-connect-v3',
                  broker_order_id: orderId,
                  rejection_code: null,
                  rejection_reason: null,
                  risk_snapshot_json: {},
                  version: 2,
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes('update exec.order')) {
            return {
              rows: [
                {
                  order_id: dbOrderId,
                  parent_order_id: null,
                  principal_id: principalId,
                  strategy_id: null,
                  instrument_id: instId,
                  exchange: 'NSE',
                  side: 'BUY',
                  order_type: 'MARKET',
                  product_type: 'MIS',
                  quantity: '10',
                  filled_quantity: '10.000000',
                  remaining_quantity: '0.000000',
                  limit_price: null,
                  trigger_price: null,
                  average_fill_price: '2450.250000',
                  status: 'FILLED',
                  idempotency_key: 'tag-1',
                  request_fingerprint: 'fp-1',
                  broker_adapter_id: 'kite-connect-v3',
                  broker_order_id: orderId,
                  rejection_code: null,
                  rejection_reason: null,
                  risk_snapshot_json: {},
                  version: 3,
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes('insert into exec.fill')) {
            return { rows: [{ fill_id: randomUUID() }], rowCount: 1 };
          }
          if (sql.includes('insert into audit.audit_event')) {
            return { rows: [{ id: 'audit-1' }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      }),
    } as unknown as pg.Pool;

    const applied = await applyBrokerOrderUpdate(mockPool, {
      order_id: orderId,
      status: 'COMPLETE',
      filled_quantity: 10,
      pending_quantity: 0,
      average_price: 2450.25,
      order_timestamp: orderTs,
    });

    expect(applied.updated).toBe(true);
    expect(applied.status).toBe('FILLED');
    expect(sqlLog.some((s) => s.includes('insert into exec.fill'))).toBe(true);
    expect(sqlLog.some((s) => s.includes('insert into exec.position'))).toBe(true);
  });

  it('enforces CANARY 10% size cap, Static IP verification, and LiveShadowCoordinator Slice 2 flow', async () => {
    const instId = randomUUID();
    const principalId = randomUUID();

    const adapter = new KiteConnectBrokerAdapter({
      apiKey: 'k',
      accessToken: 't',
      apiSecret: 's',
      instrumentSymbolMap: { [instId]: { exchange: 'NSE', tradingsymbol: 'INFY' } },
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/orders/regular') && init?.method === 'POST') {
          return jsonResponse({ status: 'success', data: { order_id: 'KITE-CANARY-1' } });
        }
        if (url.endsWith('/user/profile')) {
          return jsonResponse({ status: 'success', data: { user_id: 'OP1' } });
        }
        if (url.endsWith('/portfolio/positions')) {
          return jsonResponse({ status: 'success', data: { net: [] } });
        }
        return jsonResponse({ status: 'success', data: {} });
      },
    });

    const ipVerifier = new StaticIpVerifier('203.0.113.10', {
      getOutboundPublicIp: async () => '203.0.113.10',
    });
    const readiness = new PreMarketReadinessService({
      ipVerifier,
      authHealth: adapter,
      totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    });
    const recon = new PositionReconciliationService({ broker: adapter });

    // 1. Direct OrderExecutionService in CANARY rejects > 10% size
    const canarySvc = new OrderExecutionService({
      broker: adapter,
      executionMode: 'CANARY',
      enforceExecutionModeGate: true,
      requireStaticIpVerification: true,
      ipVerifier,
      canaryMaxOrderQty: '100',
      canaryMaxOrderNotional: '100000',
    });
    const oversized = await canarySvc.executeOrder({
      principalId,
      instrumentId: instId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'LIMIT',
      productType: 'CNC',
      quantity: '150', // > 100 canary cap
      limitPrice: '100',
      referenceLtp: '100',
      clientTag: 'canary-too-big',
    });
    expect(oversized.ok).toBe(false);
    expect(oversized.errorCode).toBe('CANARY_SIZE_LIMIT_EXCEEDED');

    // 2. LiveShadowCoordinator in CANARY runs readiness, places live order within cap, and reconciles
    const coord = new LiveShadowCoordinator({
      executionMode: 'CANARY',
      liveBroker: adapter,
      ipVerifier,
      readinessService: readiness,
      reconciliationService: recon,
      postbackSecret: 's',
      requireStaticIpVerification: true,
    });

    const pm = await coord.runPremarketReadiness('2026-12-02');
    expect(pm.ready).toBe(true);
    expect(pm.egressIp).toBe('203.0.113.10');

    const liveRes = await coord.placeLiveOrder({
      principalId,
      instrumentId: instId,
      exchange: 'NSE',
      side: 'BUY',
      orderType: 'LIMIT',
      productType: 'CNC',
      quantity: '5',
      limitPrice: '1500',
      referenceLtp: '1500',
      clientTag: 'canary-ok-1',
    });
    expect(liveRes.ok).toBe(true);
    expect(liveRes.order?.brokerOrderId).toBe('KITE-CANARY-1');

    const reconRes = await coord.runReconciliation(principalId);
    expect(reconRes.driftDetected).toBe(false);
    expect(coord.snapshot(principalId).liveBrokerConfigured).toBe(true);
  });

  it('routes multi-leg F&O baskets with protective BUY wings first and enforces SHADOW gate', async () => {
    const coord = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      now: () => '2026-12-02T09:30:00.000Z',
    });
    const ceBuyId = randomUUID();
    const ceSellId = randomUUID();

    coord.ingestQuote({
      instrumentId: ceBuyId,
      bidPrice: '219.50',
      askPrice: '220.50',
      bidSize: '500',
      askSize: '500',
      lastPrice: '220.00',
      timestamp: '2026-12-02T09:30:00.000Z',
    });
    coord.ingestQuote({
      instrumentId: ceSellId,
      bidPrice: '119.50',
      askPrice: '120.50',
      bidSize: '500',
      askSize: '500',
      lastPrice: '120.00',
      timestamp: '2026-12-02T09:30:00.000Z',
    });

    // Submit SELL leg before BUY leg; MultiLegExecutionRouter must still route BUY wing first
    const basket = await coord.executeMultiLegBasket(
      {
        basketKey: 'bull-call-shadow-1',
        principalId: randomUUID(),
        strategyId: 'BULL-CALL-TEST',
        legs: [
          {
            instrumentId: ceSellId,
            exchange: 'NFO',
            side: 'SELL',
            orderType: 'LIMIT',
            productType: 'MIS',
            quantity: '75',
            limitPrice: '119.50',
            referenceLtp: '120.00',
          },
          {
            instrumentId: ceBuyId,
            exchange: 'NFO',
            side: 'BUY',
            orderType: 'LIMIT',
            productType: 'MIS',
            quantity: '75',
            limitPrice: '220.50',
            referenceLtp: '220.00',
          },
        ],
      },
      'SHADOW',
    );

    expect(basket.ok).toBe(true);
    expect(basket.status).toBe('HEDGED');
    expect(basket.legOutcomes).toHaveLength(2);
    expect(basket.legOutcomes[0]?.order?.side).toBe('BUY');
    expect(basket.legOutcomes[1]?.order?.side).toBe('SELL');

    await expect(
      coord.executeMultiLegBasket(
        {
          basketKey: 'live-blocked',
          principalId: randomUUID(),
          legs: [
            {
              instrumentId: ceBuyId,
              exchange: 'NFO',
              side: 'BUY',
              orderType: 'MARKET',
              productType: 'MIS',
              quantity: '75',
              referenceLtp: '220.00',
            },
          ],
        },
        'LIVE',
      ),
    ).rejects.toThrow(/OMS_EXECUTION_MODE=SHADOW blocks CANARY/i);
  });

  it('syncs Kite demat equity and MF holdings read-only even in SHADOW mode', async () => {
    const tcsId = randomUUID();
    const calls: Array<{ method: string; path: string }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const u = new URL(url);
      calls.push({ method, path: u.pathname });
      if (u.pathname === '/portfolio/holdings') {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: [
              {
                tradingsymbol: 'TCS',
                exchange: 'NSE',
                isin: 'INE467B01029',
                product: 'CNC',
                quantity: 10,
                t1_quantity: 2,
                authorised_quantity: 10,
                collateral_quantity: 0,
                average_price: 3500,
                last_price: 4000,
                close_price: 3950,
                pnl: 6000,
                day_change: 50,
                day_change_percentage: 1.2658,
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
                folio: '10293847',
                tradingsymbol: 'INF109K01Z48',
                fund: 'Parag Parikh Flexi Cap Direct Growth',
                quantity: 250.5,
                average_price: 60.0,
                last_price: 80.0,
                pnl: 5010.0,
                last_price_date: '2026-12-01',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 'error', message: `Unexpected ${u.pathname}` }), {
        status: 404,
      });
    };

    const adapter = new KiteConnectBrokerAdapter({
      apiKey: 'k',
      apiSecret: 's',
      accessToken: 'tok',
      fetchImpl,
      instrumentSymbolMap: { [tcsId]: { exchange: 'NSE', tradingsymbol: 'TCS' } },
      now: () => '2026-12-02T12:00:00.000Z',
    });

    const coord = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      liveBroker: adapter,
      now: () => '2026-12-02T12:00:00.000Z',
    });

    const snap = await coord.syncPortfolioHoldings();
    expect(calls).toEqual([
      { method: 'GET', path: '/portfolio/holdings' },
      { method: 'GET', path: '/mf/holdings' },
    ]);
    expect(snap.equityCount).toBe(1);
    expect(snap.mfCount).toBe(1);
    expect(snap.equityHoldings[0]?.instrumentId).toBe(tcsId);
    // (10 + 2) * 3500 = 42000; (10 + 2) * 4000 = 48000
    expect(snap.equityInvestedValue).toBe('42000.00');
    expect(snap.equityCurrentValue).toBe('48000.00');
    // 250.5 * 60 = 15030; 250.5 * 80 = 20040
    expect(snap.mfInvestedValue).toBe('15030.00');
    expect(snap.mfCurrentValue).toBe('20040.00');
    expect(snap.totalCurrentValue).toBe('68040.00');
    expect(snap.totalUnrealizedPnl).toBe('11010.00');
  });

  it('exchanges Kite OAuth request_token with SHA-256 checksum and hot-updates adapter & stream token', async () => {
    const adapter = new KiteConnectBrokerAdapter({
      apiKey: 'kite-key-1',
      apiSecret: 'kite-sec-1',
      now: () => '2026-12-02T08:40:00.000Z',
      fetchImpl: async (input, init) => {
        const u = new URL(typeof input === 'string' ? input : input.toString());
        if (u.pathname === '/session/token') {
          const body = new URLSearchParams(String(init?.body ?? ''));
          const expectedChecksum = createHash('sha256').update('kite-key-1req-abckite-sec-1').digest('hex');
          expect(body.get('api_key')).toBe('kite-key-1');
          expect(body.get('request_token')).toBe('req-abc');
          expect(body.get('checksum')).toBe(expectedChecksum);
          return new Response(
            JSON.stringify({
              status: 'success',
              data: {
                user_id: 'AB1234',
                access_token: 'fresh-access-tok',
                public_token: 'pub-1',
                login_time: '2026-12-02 08:40:00',
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: 'error' }), { status: 404 });
      },
    });

    let streamToken = '';
    const coord = new LiveShadowCoordinator({
      executionMode: 'SHADOW',
      liveBroker: adapter,
      kiteAuth: adapter,
      onKiteAccessToken: (tok) => {
        streamToken = tok;
      },
      now: () => '2026-12-02T08:40:00.000Z',
    });

    const initial = coord.getKiteLoginUrl();
    expect(initial.configured).toBe(true);
    expect(initial.connected).toBe(false);
    expect(initial.loginUrl).toBe('https://kite.zerodha.com/connect/login?v=3&api_key=kite-key-1');

    const activated = await coord.exchangeKiteRequestToken('req-abc');
    expect(activated).toEqual({
      ok: true,
      userId: 'AB1234',
      loginTime: '2026-12-02 08:40:00',
    });
    expect(streamToken).toBe('fresh-access-tok');
    expect(coord.getKiteLoginUrl().connected).toBe(true);
  });
});
