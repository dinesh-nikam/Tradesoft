import { describe, expect, it } from 'vitest';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DataQualityReport, JournalChart } from '@tradesoft/db';
import type { AnomalySurface, CohortReport } from '@tradesoft/domain';
import type { ApiDeps } from '../src/platform.ts';
import { registerTradeRoutes } from '../src/routes-trades.ts';

describe('Trade API surface', () => {
  it('returns MFE, MAE and exit efficiency columns from GET /trades', async () => {
    const queries: string[] = [];
    let tradesHandler: ((req: FastifyRequest) => Promise<unknown>) | null = null;
    const app = {
      get: (path: string, _options: unknown, handler: (req: FastifyRequest) => Promise<unknown>) => {
        if (path === '/api/v1/trades') tradesHandler = handler;
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('from trd.completed_trade')) {
          return {
            rows: [
              {
                id: 'trade-1',
                instrument_symbol: 'RELIANCE',
                side: 'LONG',
                quantity: '10',
                entry_price: '100',
                exit_price: '110',
                entry_timestamp: '2024-02-01T00:00:00Z',
                exit_timestamp: '2024-02-01T01:00:00Z',
                net_pnl: '100',
                setup_code: 'breakout',
                mfe: '12.0000',
                mae: '-1.5000',
                exit_efficiency: '0.8333',
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const deps = {
      pool: {
        connect: async () => ({ query: client.query, release: () => {} }),
      },
    } as unknown as ApiDeps;

    registerTradeRoutes(app, deps);
    expect(tradesHandler).not.toBeNull();
    const result = (await tradesHandler!({
      principal: { kind: 'user', userId: 'user-1' },
    } as unknown as FastifyRequest)) as { items: Array<Record<string, string>> };

    const sql = queries.join(' ');
    expect(sql).toContain('mfe, mae, exit_efficiency');
    expect(result.items[0]?.mfe).toBe('12.0000');
    expect(result.items[0]?.mae).toBe('-1.5000');
    expect(result.items[0]?.exit_efficiency).toBe('0.8333');
  });

  it('returns the latest stored edge audit report', async () => {
    const queries: string[] = [];
    let auditHandler: ((req: FastifyRequest) => Promise<unknown>) | null = null;
    const app = {
      get: (path: string, _options: unknown, handler: (req: FastifyRequest) => Promise<unknown>) => {
        if (path === '/api/v1/trades/audit/latest') auditHandler = handler;
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        return {
          rows: [
            {
              id: 'audit-1',
              trade_count: 10,
              win_count: 6,
              loss_count: 4,
              win_rate: '0.6000',
              expectancy: '12.5000',
              profit_factor: '2.1000',
              confidence_level: 'HIGH',
              report_json: { flags: ['revenge_trade'], setups: [] },
            },
          ],
        };
      },
    };
    const deps = {
      pool: { connect: async () => ({ query: client.query, release: () => {} }) },
    } as unknown as ApiDeps;

    registerTradeRoutes(app, deps);
    expect(auditHandler).not.toBeNull();
    const result = (await auditHandler!({
      principal: { kind: 'user', userId: 'user-1' },
      query: {},
    } as unknown as FastifyRequest)) as { item: Record<string, unknown> };

    expect(queries.join(' ')).toContain('from trd.edge_audit');
    expect(result.item).toMatchObject({
      id: 'audit-1',
      trade_count: 10,
      confidence_level: 'HIGH',
      report_json: { flags: ['revenge_trade'], setups: [] },
    });
  });

  it('orders the portfolio drawdown equity curve by exit date', async () => {
    const queries: string[] = [];
    let riskHandler: ((req: FastifyRequest) => Promise<unknown>) | null = null;
    const app = {
      get: (path: string, _options: unknown, handler: (req: FastifyRequest) => Promise<unknown>) => {
        if (path === '/api/v1/portfolio/risk') riskHandler = handler;
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('left join ref.instrument')) {
          return {
            rows: [
              {
                instrument_symbol: 'RELIANCE',
                side: 'LONG',
                quantity: '10',
                entry_price: '100',
                net_pnl: '10',
                setup_code: 'breakout',
                sector_code: 'FINANCE',
              },
            ],
          };
        }
        return {
          rows: [
            { net_pnl: '10', exit_timestamp: '2024-02-02T00:00:00Z' },
            { net_pnl: '-5', exit_timestamp: '2024-02-01T00:00:00Z' },
          ],
        };
      },
    };
    const deps = {
      pool: { connect: async () => ({ query: client.query, release: () => {} }) },
    } as unknown as ApiDeps;

    registerTradeRoutes(app, deps);
    expect(riskHandler).not.toBeNull();
    const result = (await riskHandler!({
      principal: { kind: 'user', userId: 'user-1' },
    } as unknown as FastifyRequest)) as { drawdown: { maxDrawdown: string } };

    expect(queries.join(' ')).toContain('select net_pnl, exit_timestamp');
    expect(queries.join(' ')).toContain('order by exit_timestamp asc');
    expect(result.drawdown.maxDrawdown).toBe('5.0000');
  });
});

describe('Alert and insider API surface', () => {
  interface RouteOptions {
    config?: { permission?: string; authenticated?: boolean };
  }

  interface Captured {
    queries: string[];
    handlers: Map<string, (req: FastifyRequest) => Promise<unknown>>;
    configs: Map<string, RouteOptions>;
    deps: ApiDeps;
  }

  type QueryResult = { rows: Array<Record<string, unknown>>; rowCount: number };

  function capture(mock?: (sql: string, params?: unknown[]) => QueryResult): Captured {
    const queries: string[] = [];
    const handlers = new Map<string, (req: FastifyRequest) => Promise<unknown>>();
    const configs = new Map<string, RouteOptions>();
    const register =
      (method: string) =>
      (path: string, options: RouteOptions, handler: (req: FastifyRequest) => Promise<unknown>) => {
        const key = `${method} ${path}`;
        handlers.set(key, handler);
        configs.set(key, options);
      };
    const app = {
      get: register('GET'),
      post: register('POST'),
      patch: register('PATCH'),
      delete: register('DELETE'),
    } as unknown as FastifyInstance;
    const deps = {
      pool: {
        connect: async () => ({
          query: async (sql: string, params?: unknown[]) => {
            queries.push(sql);
            return mock?.(sql, params) ?? { rows: [], rowCount: 0 };
          },
          release: () => {},
        }),
      },
    } as unknown as ApiDeps;
    registerTradeRoutes(app, deps);
    return { queries, handlers, configs, deps };
  }

  const principal = { principal: { kind: 'user', userId: 'user-1' } } as unknown as FastifyRequest;

  it('creates, lists and deletes user-scoped alert rules with decimal-string thresholds', async () => {
    const ruleRow = {
      id: '22222222-2222-4222-8222-222222222222',
      user_id: 'user-1',
      symbol: 'RELIANCE',
      condition: 'PRICE_ABOVE',
      threshold: '250.5000',
      is_active: true,
      created_at: '2024-02-01T00:00:00Z',
    };
    const captured = capture((sql) => ({
      rows: sql.includes('insert into trd.alert_rule') ? [ruleRow] : [],
      rowCount: sql.includes('delete from trd.alert_rule') ? 1 : 0,
    }));
    const create = captured.handlers.get('POST /api/v1/alerts');
    const list = captured.handlers.get('GET /api/v1/alerts');
    const remove = captured.handlers.get('DELETE /api/v1/alerts/:id');
    expect(create && list && remove).toBeTruthy();

    const created = (await create!({
      ...principal,
      body: { symbol: 'RELIANCE', condition: 'PRICE_ABOVE', threshold: '250.5000' },
    } as unknown as FastifyRequest)) as Record<string, unknown>;
    expect(created).toMatchObject({ symbol: 'RELIANCE', condition: 'PRICE_ABOVE' });

    const listed = (await list!(principal)) as { items: Array<Record<string, unknown>> };
    expect(Array.isArray(listed.items)).toBe(true);
    const deleted = (await remove!({
      ...principal,
      params: { id: '11111111-1111-4111-8111-111111111111' },
    } as unknown as FastifyRequest)) as Record<string, unknown>;
    expect(deleted).toEqual({ deleted: true });
    const sql = captured.queries.join(' ');
    expect(sql).toContain('insert into trd.alert_rule');
    expect(sql).toContain('from trd.alert_rule where user_id = $1');
    expect(sql).toContain('delete from trd.alert_rule where id = $1 and user_id = $2');
  });

  it('lists alert events with their JSON payload', async () => {
    const captured = capture();
    const handler = captured.handlers.get('GET /api/v1/alerts/events');
    expect(handler).toBeTruthy();
    const result = (await handler!(principal)) as { items: Array<Record<string, unknown>> };
    expect(Array.isArray(result.items)).toBe(true);
    expect(captured.queries.join(' ')).toContain('from trd.alert_event where user_id = $1');
  });

  it('evaluates alerts only for the principal and records the triggered signal', async () => {
    const params: unknown[][] = [];
    const insertedPayloads: Record<string, unknown>[] = [];
    const captured = capture((sql, callParams = []) => {
      params.push(callParams);
      if (sql.includes('coalesce($1::date')) return { rows: [{ session_date: '2024-02-02' }], rowCount: 1 };
      if (sql.includes('from trd.alert_rule r')) {
        return {
          rows: [
            {
              ruleId: 'rule-1',
              userId: 'user-1',
              symbol: 'RELIANCE',
              condition: 'PRICE_ABOVE',
              threshold: '100.0000',
              sessionDate: '2024-02-02',
              close: '105.2500',
              prevClose: '104.0000',
              rsi14: '61.000000',
              volume: '2000',
              avgVolume20: '1000',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('insert into trd.alert_event')) {
        const payload = JSON.parse(String(callParams[3])) as Record<string, unknown>;
        insertedPayloads.push(payload);
        return {
          rows: [
            {
              id: 'event-1',
              rule_id: 'rule-1',
              user_id: 'user-1',
              symbol: 'RELIANCE',
              triggered_at: '2024-02-02T10:00:00.000Z',
              payload,
              acknowledged: false,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const handler = captured.handlers.get('POST /api/v1/alerts/evaluate');
    expect(handler).toBeTruthy();

    const result = (await handler!({
      ...principal,
      body: { asOfDate: '2024-02-02' },
    } as unknown as FastifyRequest)) as { recorded: number; events: Array<Record<string, unknown>> };

    expect(result.recorded).toBe(1);
    expect(result.events[0]).toMatchObject({
      condition: 'PRICE_ABOVE',
      value: '105.2500',
      threshold: '100.0000',
      sessionDate: '2024-02-02',
    });
    expect(insertedPayloads[0]).toEqual({
      condition: 'PRICE_ABOVE',
      value: '105.2500',
      threshold: '100.0000',
      sessionDate: '2024-02-02',
      symbol: 'RELIANCE',
    });
    const ruleQueryParams = params.find((call) => call.length === 2 && call[0] === 'user-1');
    expect(ruleQueryParams).toEqual(['user-1', '2024-02-02']);
  });

  it('lists insider transactions with an optional symbol filter', async () => {
    const captured = capture();
    const handler = captured.handlers.get('GET /api/v1/insider');
    expect(handler).toBeTruthy();
    const result = (await handler!({
      ...principal,
      query: { symbol: 'RELIANCE' },
    } as unknown as FastifyRequest)) as { items: Array<Record<string, unknown>> };
    expect(Array.isArray(result.items)).toBe(true);
    expect(captured.queries.join(' ')).toContain('from trd.insider_transaction where instrument_symbol = $1');
  });

  it('declares an explicit permission on every trade surface route', () => {
    const captured = capture();
    const expected: Record<string, string> = {
      'POST /api/v1/trades/import': 'trade:write',
      'POST /api/v1/trades/import-broker': 'trade:write',
      'POST /api/v1/trades/audit': 'trade:write',
      'GET /api/v1/trades/audit/latest': 'trade:read',
      'GET /api/v1/trades': 'trade:read',
      'GET /api/v1/trades/pnl-calendar': 'trade:read',
      'GET /api/v1/anomalies': 'trade:read',
      'POST /api/v1/trades/enrich-mfe': 'trade:write',
      'GET /api/v1/portfolio/risk': 'trade:read',
      'POST /api/v1/alerts': 'alert:write',
      'GET /api/v1/alerts': 'alert:read',
      'DELETE /api/v1/alerts/:id': 'alert:write',
      'GET /api/v1/alerts/events': 'alert:read',
      'POST /api/v1/alerts/evaluate': 'alert:write',
      'POST /api/v1/journal': 'journal:write',
      'GET /api/v1/journal': 'journal:read',
      'GET /api/v1/journal/chart/:tradeId': 'journal:read',
      'PATCH /api/v1/journal/:id': 'journal:write',
      'POST /api/v1/insider': 'insider:write',
      'GET /api/v1/insider': 'insider:read',
      'GET /api/v1/analyst/context': 'analyst:read',
      'GET /api/v1/data-quality': 'trade:read',
      'GET /api/v1/trading-progress': 'trade:read',
      'GET /api/v1/cohorts': 'coach:read',
      'POST /api/v1/cohorts': 'coach:write',
      'POST /api/v1/cohorts/:id/members': 'coach:write',
      'GET /api/v1/cohorts/:id/report': 'coach:read',
    };
    expect(captured.configs.size).toBe(Object.keys(expected).length);
    for (const [key, permission] of Object.entries(expected)) {
      expect(captured.configs.get(key)?.config?.permission, key).toBe(permission);
    }
  });
});

describe('Journal chart API surface', () => {
  const TRADE_ID = '33333333-3333-4333-8333-333333333333';
  const INSTRUMENT_ID = '44444444-4444-4444-8444-444444444444';
  const JOURNAL_ID = '55555555-5555-4555-8555-555555555555';
  const ROUTE = 'GET /api/v1/journal/chart/:tradeId';

  interface RouteOptions {
    config?: { permission?: string };
  }

  interface QueryCall {
    sql: string;
    params: unknown[];
  }

  interface Captured {
    queries: QueryCall[];
    handlers: Map<string, (req: FastifyRequest) => Promise<unknown>>;
    configs: Map<string, RouteOptions>;
  }

  function capture(responder: (sql: string, params: unknown[]) => Record<string, unknown>[]): Captured {
    const queries: QueryCall[] = [];
    const handlers = new Map<string, (req: FastifyRequest) => Promise<unknown>>();
    const configs = new Map<string, RouteOptions>();
    const app = {
      get: (path: string, options: RouteOptions, handler: (req: FastifyRequest) => Promise<unknown>) => {
        handlers.set(`GET ${path}`, handler);
        configs.set(`GET ${path}`, options);
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const deps = {
      pool: {
        connect: async () => ({
          query: async (sql: string, params: unknown[] = []) => {
            queries.push({ sql, params });
            return { rows: responder(sql, params), rowCount: 0 };
          },
          release: () => {},
        }),
      },
    } as unknown as ApiDeps;
    registerTradeRoutes(app, deps);
    return { queries, handlers, configs };
  }

  const tradeRow = {
    id: TRADE_ID,
    instrument_id: null,
    instrument_symbol: 'RELIANCE',
    side: 'LONG',
    quantity: '10.0000',
    entry_price: '100.0000',
    exit_price: '110.0000',
    entry_timestamp: '2024-02-01T09:15:00.000Z',
    exit_timestamp: '2024-02-03T15:30:00.000Z',
    gross_pnl: '100.0000',
    charges: '2.0000',
    net_pnl: '98.0000',
    r_multiple: '1.500000',
    setup_code: 'breakout',
    mfe: '12.0000',
    mae: '-1.5000',
    exit_efficiency: '0.8333',
  };

  const barRows = [
    {
      bucket_start: '2024-01-31T00:00:00.000Z',
      session_date: '2024-01-31',
      open: '99.0000',
      high: '101.0000',
      low: '98.0000',
      close: '100.0000',
      volume: '1000',
      is_partial: false,
      quality_status: 'VALIDATED',
      revision: 1,
    },
    {
      bucket_start: '2024-02-01T00:00:00.000Z',
      session_date: '2024-02-01',
      open: '100.0000',
      high: '102.0000',
      low: '99.0000',
      close: '101.0000',
      volume: '1100',
      is_partial: false,
      quality_status: 'VALIDATED',
      revision: 1,
    },
    {
      bucket_start: '2024-02-02T00:00:00.000Z',
      session_date: '2024-02-02',
      open: '101.0000',
      high: '103.0000',
      low: '100.0000',
      close: '102.0000',
      volume: '1200',
      is_partial: false,
      quality_status: 'VALIDATED',
      revision: 1,
    },
    {
      bucket_start: '2024-02-03T00:00:00.000Z',
      session_date: '2024-02-03',
      open: '102.0000',
      high: '111.0000',
      low: '101.0000',
      close: '110.0000',
      volume: '1300',
      is_partial: false,
      quality_status: 'VALIDATED',
      revision: 1,
    },
  ];

  const journalRows = [
    {
      id: JOURNAL_ID,
      trade_id: TRADE_ID,
      instrument_symbol: 'RELIANCE',
      entry_timestamp: '2024-02-02T10:00:00.000Z',
      thesis: 'Breakout above range',
      entry_reasoning: 'Volume confirmation',
      risk_plan: 'Stop below 98',
      exit_reasoning: 'Target hit',
      post_trade_review: 'Followed plan',
      tags: ['breakout'],
      created_at: '2024-02-02T10:05:00.000Z',
      updated_at: '2024-02-02T10:05:00.000Z',
    },
    {
      id: '66666666-6666-4666-8666-666666666666',
      trade_id: TRADE_ID,
      instrument_symbol: 'RELIANCE',
      entry_timestamp: null,
      thesis: 'Undated review',
      entry_reasoning: null,
      risk_plan: null,
      exit_reasoning: null,
      post_trade_review: null,
      tags: [],
      created_at: '2024-02-04T10:05:00.000Z',
      updated_at: '2024-02-04T10:05:00.000Z',
    },
  ];

  function respond(sql: string): Record<string, unknown>[] {
    if (sql.includes('from trd.completed_trade')) return [tradeRow];
    if (sql.includes('from ref.instrument')) return [{ id: INSTRUMENT_ID }];
    if (sql.includes('from md.market_bar')) return barRows;
    if (sql.includes('from trd.trade_journal_entry')) return journalRows;
    return [];
  }

  const principal = { principal: { kind: 'user', userId: 'user-1' } } as unknown as FastifyRequest;

  it('serves user-scoped trade, bars and journal markers as decimal strings', async () => {
    const captured = capture(respond);
    const handler = captured.handlers.get(ROUTE);
    expect(handler).toBeTruthy();
    expect(captured.configs.get(ROUTE)?.config?.permission).toBe('journal:read');

    const result = (await handler!({
      ...principal,
      params: { tradeId: TRADE_ID },
    } as unknown as FastifyRequest)) as JournalChart;

    const sql = captured.queries.map((q) => q.sql).join(' ');
    expect(sql).toContain('from trd.completed_trade');
    expect(sql).toContain('where id = $1 and user_id = $2');
    expect(captured.queries[0]?.params).toEqual([TRADE_ID, 'user-1']);
    expect(sql).toContain('select id from ref.instrument where symbol = $1 limit 1');
    expect(sql).toContain("where instrument_id = $1 and timeframe = '1D'");
    expect(sql).toContain('session_date between $2::date and $3::date');
    expect(sql).toContain('from trd.trade_journal_entry where user_id = $1 and trade_id = $2');

    const barQuery = captured.queries.find((q) => q.sql.includes('from md.market_bar'));
    expect(barQuery?.params).toEqual([INSTRUMENT_ID, '2024-01-31', '2024-02-04']);
    const journalQuery = captured.queries.find((q) => q.sql.includes('from trd.trade_journal_entry'));
    expect(journalQuery?.params).toEqual(['user-1', TRADE_ID]);

    expect(result.trade).toMatchObject({
      id: TRADE_ID,
      instrumentId: INSTRUMENT_ID,
      instrumentSymbol: 'RELIANCE',
      side: 'LONG',
      quantity: '10.0000',
      entryPrice: '100.0000',
      exitPrice: '110.0000',
      netPnl: '98.0000',
      setupCode: 'breakout',
    });
    expect(result.bars).toEqual(
      barRows.map((b) => ({
        bucketStart: b.bucket_start,
        sessionDate: b.session_date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        isPartial: b.is_partial,
        qualityStatus: b.quality_status,
        revision: b.revision,
      })),
    );
    expect(result.markers.map(({ kind, time, text }) => ({ kind, time, text }))).toEqual([
      { kind: 'ENTRY', time: '2024-02-01', text: 'ENTRY LONG @ 100.0000' },
      { kind: 'JOURNAL', time: '2024-02-02', text: 'Breakout above range' },
      { kind: 'EXIT', time: '2024-02-03', text: 'EXIT @ 110.0000' },
    ]);
    expect(result.journalEntries).toHaveLength(2);
    expect(result.journalEntries[0]).toMatchObject({
      id: JOURNAL_ID,
      thesis: 'Breakout above range',
      tags: ['breakout'],
    });
  });

  it('rejects non-uuid trade ids and non-user principals before querying', async () => {
    const captured = capture(respond);
    const handler = captured.handlers.get(ROUTE);
    expect(handler).toBeTruthy();

    await expect(
      handler!({ ...principal, params: { tradeId: 'not-a-uuid' } } as unknown as FastifyRequest),
    ).rejects.toThrow();
    await expect(
      handler!({
        principal: { kind: 'apiKey', keyId: 'key-1', perms: new Set(['journal:read']) },
        params: { tradeId: TRADE_ID },
      } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'AUTHZ_FORBIDDEN' });
    expect(captured.queries).toHaveLength(0);
  });

  it('reports a missing completed trade as RESOURCE_NOT_FOUND', async () => {
    const captured = capture(() => []);
    const handler = captured.handlers.get(ROUTE);
    expect(handler).toBeTruthy();

    await expect(
      handler!({ ...principal, params: { tradeId: TRADE_ID } } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
});

describe('Anomaly API surface', () => {
  const ROUTE = 'GET /api/v1/anomalies';
  const principal = { principal: { kind: 'user', userId: 'user-1' } } as unknown as FastifyRequest;

  interface RouteOptions {
    config?: { permission?: string };
  }

  interface QueryCall {
    sql: string;
    params: unknown[];
  }

  function capture(rows: Array<Record<string, unknown>>) {
    const queries: QueryCall[] = [];
    const handlers = new Map<string, (req: FastifyRequest) => Promise<unknown>>();
    const configs = new Map<string, RouteOptions>();
    const app = {
      get: (path: string, options: RouteOptions, handler: (req: FastifyRequest) => Promise<unknown>) => {
        handlers.set(`GET ${path}`, handler);
        configs.set(`GET ${path}`, options);
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const deps = {
      pool: {
        connect: async () => ({
          query: async (sql: string, params: unknown[] = []) => {
            queries.push({ sql, params });
            return { rows, rowCount: rows.length };
          },
          release: () => {},
        }),
      },
    } as unknown as ApiDeps;
    registerTradeRoutes(app, deps);
    return { queries, handlers, configs };
  }

  const calendarRows = [
    { d: '2024-02-01', pnl: '10', cnt: 2 },
    { d: '2024-02-02', pnl: '11', cnt: 1 },
    { d: '2024-02-03', pnl: '9', cnt: 3 },
    { d: '2024-02-04', pnl: '10', cnt: 1 },
    { d: '2024-02-05', pnl: '500', cnt: 1 },
    { d: '2024-02-06', pnl: '-100', cnt: 1 },
  ];

  it('serves the user-scoped anomaly surface from the stored P&L calendar', async () => {
    const captured = capture(calendarRows);
    const handler = captured.handlers.get(ROUTE);
    expect(handler).toBeTruthy();
    expect(captured.configs.get(ROUTE)?.config?.permission).toBe('trade:read');

    const result = (await handler!({
      ...principal,
      query: { userId: 'attacker-1' },
    } as unknown as FastifyRequest)) as AnomalySurface;

    expect(captured.queries).toHaveLength(1);
    expect(captured.queries[0]?.sql).toContain('from trd.completed_trade');
    expect(captured.queries[0]?.sql).toContain('where user_id = $1');
    expect(captured.queries[0]?.sql).toContain('sum(net_pnl)::text as pnl');
    expect(captured.queries[0]?.params).toEqual(['user-1']);

    expect(result.summary).toEqual({
      dayCount: 6,
      anomalyCount: 2,
      totalPnl: '440.000000',
      medianPnl: '10.000000',
      dispersion: '1.000000',
      dispersionMethod: 'MAD',
      threshold: '2.000000',
    });
    expect(result.items).toEqual([
      {
        date: '2024-02-05',
        pnl: '500',
        tradeCount: 1,
        deviation: '490.000000',
        score: '330.505000',
        direction: 'SPIKE',
      },
      {
        date: '2024-02-06',
        pnl: '-100',
        tradeCount: 1,
        deviation: '-110.000000',
        score: '-74.195000',
        direction: 'DROP',
      },
    ]);
  });

  it('rejects non-user principals before querying trade data', async () => {
    const captured = capture(calendarRows);
    const handler = captured.handlers.get(ROUTE);

    await expect(
      handler!({
        principal: { kind: 'apiKey', keyId: 'key-1', perms: new Set(['trade:read']) },
      } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'AUTHZ_FORBIDDEN' });
    expect(captured.queries).toHaveLength(0);
  });
});

describe('Cohort API surface', () => {
  const COACH_ID = '11111111-1111-4111-8111-111111111111';
  const COHORT_ID = '22222222-2222-4222-8222-222222222222';
  const MEMBER_ID = '33333333-3333-4333-8333-333333333333';

  interface RouteOptions {
    config?: { permission?: string };
  }

  interface QueryCall {
    sql: string;
    params: unknown[];
  }

  interface Captured {
    handlers: Map<string, (req: FastifyRequest) => Promise<unknown>>;
    configs: Map<string, RouteOptions>;
    queries: QueryCall[];
  }

  function capture(responder: (call: QueryCall) => Array<Record<string, unknown>>): Captured {
    const handlers = new Map<string, (req: FastifyRequest) => Promise<unknown>>();
    const configs = new Map<string, RouteOptions>();
    const queries: QueryCall[] = [];
    const register =
      (method: string) =>
      (path: string, options: RouteOptions, handler: (req: FastifyRequest) => Promise<unknown>) => {
        handlers.set(`${method} ${path}`, handler);
        configs.set(`${method} ${path}`, options);
      };
    const app = {
      get: register('GET'),
      post: register('POST'),
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const deps = {
      pool: {
        connect: async () => ({
          query: async (sql: string, params: unknown[] = []) => {
            const call = { sql: sql.replace(/\s+/g, ' ').trim(), params };
            queries.push(call);
            return { rows: responder(call), rowCount: 0 };
          },
          release: () => {},
        }),
      },
    } as unknown as ApiDeps;
    registerTradeRoutes(app, deps);
    return { handlers, configs, queries };
  }

  const cohortRow = {
    id: COHORT_ID,
    coach_user_id: COACH_ID,
    name: 'Batch A',
    description: 'Q1 cohort',
    created_at: '2024-02-01T00:00:00.000Z',
  };

  function respond(call: QueryCall): Array<Record<string, unknown>> {
    const { sql } = call;
    if (sql.includes('insert into trd.coach_cohort')) return [cohortRow];
    if (sql.includes('from trd.coach_cohort where id = $1 and coach_user_id = $2')) {
      return [{ id: COHORT_ID, name: 'Batch A' }];
    }
    if (sql.includes('from trd.coach_cohort where coach_user_id = $1')) return [cohortRow];
    if (sql.includes('insert into trd.cohort_member')) {
      return [{ cohort_id: COHORT_ID, user_id: MEMBER_ID, joined_at: '2024-02-01T00:00:00.000Z' }];
    }
    if (sql.includes('from trd.cohort_member cm')) {
      return [{ user_id: MEMBER_ID, display_name: 'Alice' }];
    }
    if (sql.includes('from trd.completed_trade t')) {
      return [
        {
          user_id: MEMBER_ID,
          net_pnl: '100.0000',
          mae: '-10.0000',
          exit_timestamp: '2024-02-01T00:00:00.000Z',
        },
      ];
    }
    return [];
  }

  const principal = { principal: { kind: 'user', userId: COACH_ID } } as unknown as FastifyRequest;
  const permissions: Record<string, string> = {
    'GET /api/v1/cohorts': 'coach:read',
    'POST /api/v1/cohorts': 'coach:write',
    'POST /api/v1/cohorts/:id/members': 'coach:write',
    'GET /api/v1/cohorts/:id/report': 'coach:read',
  };

  it('declares coach read and write permissions on each cohort route', () => {
    const captured = capture(respond);
    const cohortRoutes = [...captured.configs.keys()].filter((route) => route.includes('/cohorts'));
    expect(cohortRoutes).toHaveLength(Object.keys(permissions).length);
    for (const [route, permission] of Object.entries(permissions)) {
      expect(captured.configs.get(route)?.config?.permission, route).toBe(permission);
    }
  });

  it('creates and lists cohorts scoped to the coach principal', async () => {
    const captured = capture(respond);
    const create = captured.handlers.get('POST /api/v1/cohorts');
    const list = captured.handlers.get('GET /api/v1/cohorts');
    expect(create && list).toBeTruthy();

    const created = (await create!({
      ...principal,
      body: { name: 'Batch A', description: 'Q1 cohort', coachUserId: MEMBER_ID },
    } as unknown as FastifyRequest)) as Record<string, unknown>;
    expect(created).toMatchObject({
      id: COHORT_ID,
      coachUserId: COACH_ID,
      name: 'Batch A',
      description: 'Q1 cohort',
    });
    const listed = (await list!(principal)) as { items: Array<Record<string, unknown>> };
    expect(listed.items[0]).toMatchObject({ id: COHORT_ID, coachUserId: COACH_ID });

    expect(captured.queries[0]?.params).toEqual([COACH_ID, 'Batch A', 'Q1 cohort']);
    expect(captured.queries[1]?.params).toEqual([COACH_ID]);
    const sql = captured.queries.map((query) => query.sql).join(' ');
    expect(sql).toContain('insert into trd.coach_cohort');
    expect(sql).toContain('from trd.coach_cohort where coach_user_id = $1');
  });

  it('adds a member and serves a decimal-string cohort report for the owning coach', async () => {
    const captured = capture(respond);
    const add = captured.handlers.get('POST /api/v1/cohorts/:id/members');
    const report = captured.handlers.get('GET /api/v1/cohorts/:id/report');
    expect(add && report).toBeTruthy();

    const added = (await add!({
      ...principal,
      params: { id: COHORT_ID },
      body: { userId: MEMBER_ID },
    } as unknown as FastifyRequest)) as Record<string, unknown>;
    expect(added).toMatchObject({ cohortId: COHORT_ID, userId: MEMBER_ID });

    const result = (await report!({
      ...principal,
      params: { id: COHORT_ID },
    } as unknown as FastifyRequest)) as CohortReport;
    expect(result).toMatchObject({
      cohortName: 'Batch A',
      memberCount: 1,
      aggregateTradeCount: 1,
      aggregateWinRate: '1.000000',
      aggregateExpectancy: '100.000000',
      topPerformer: 'Alice',
      bottomPerformer: 'Alice',
      spreadExpectancy: '0.000000',
      members: [
        {
          userId: MEMBER_ID,
          displayName: 'Alice',
          tradeCount: 1,
          winRate: '1.000000',
          expectancy: '100.000000',
          avgR: '10.000000',
          maxDrawdown: '0.000000',
          profitFactor: null,
        },
      ],
    });

    const sql = captured.queries.map((query) => query.sql).join(' ');
    expect(sql).toContain('from trd.coach_cohort c where c.id = $1 and c.coach_user_id = $2');
    expect(sql).toContain('on conflict (cohort_id, user_id) do nothing');
    expect(sql).toContain('from trd.coach_cohort where id = $1 and coach_user_id = $2');
    expect(sql).toContain('from trd.cohort_member cm join iam.app_user u on u.id = cm.user_id');
    expect(sql).toContain('from trd.completed_trade t join trd.cohort_member cm on cm.user_id = t.user_id');
    expect(
      captured.queries.find((query) => query.sql.includes('insert into trd.cohort_member'))?.params,
    ).toEqual([COHORT_ID, COACH_ID, MEMBER_ID]);
    expect(
      captured.queries.find((query) => query.sql.includes('from trd.completed_trade t'))?.params,
    ).toEqual([COHORT_ID]);
  });

  it('rejects invalid ids, bodies and non-user principals before querying', async () => {
    const captured = capture(respond);
    const add = captured.handlers.get('POST /api/v1/cohorts/:id/members');
    const report = captured.handlers.get('GET /api/v1/cohorts/:id/report');
    const create = captured.handlers.get('POST /api/v1/cohorts');

    await expect(
      add!({
        ...principal,
        params: { id: 'not-a-uuid' },
        body: { userId: MEMBER_ID },
      } as unknown as FastifyRequest),
    ).rejects.toThrow();
    await expect(
      add!({
        ...principal,
        params: { id: COHORT_ID },
        body: { userId: 'not-a-uuid' },
      } as unknown as FastifyRequest),
    ).rejects.toThrow();
    await expect(
      report!({ ...principal, params: { id: 'not-a-uuid' } } as unknown as FastifyRequest),
    ).rejects.toThrow();
    await expect(
      create!({ ...principal, body: { name: '' } } as unknown as FastifyRequest),
    ).rejects.toThrow();
    await expect(
      report!({
        principal: { kind: 'apiKey', keyId: 'key-1', perms: new Set(['coach:read']) },
        params: { id: COHORT_ID },
      } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'AUTHZ_FORBIDDEN' });
    expect(captured.queries).toHaveLength(0);
  });

  it('reports a missing cohort or member as RESOURCE_NOT_FOUND', async () => {
    const captured = capture(() => []);
    const add = captured.handlers.get('POST /api/v1/cohorts/:id/members');
    const report = captured.handlers.get('GET /api/v1/cohorts/:id/report');

    await expect(
      add!({
        ...principal,
        params: { id: COHORT_ID },
        body: { userId: MEMBER_ID },
      } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      report!({ ...principal, params: { id: COHORT_ID } } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
});

describe('Data quality API surface', () => {
  const ROUTE = 'GET /api/v1/data-quality';
  const principal = { principal: { kind: 'user', userId: 'user-1' } } as unknown as FastifyRequest;

  interface RouteOptions {
    config?: { permission?: string };
  }

  interface QueryCall {
    sql: string;
    params: unknown[];
  }

  function capture(rows: Array<Record<string, unknown>>) {
    const queries: QueryCall[] = [];
    const handlers = new Map<string, (req: FastifyRequest) => Promise<unknown>>();
    const configs = new Map<string, RouteOptions>();
    const app = {
      get: (path: string, options: RouteOptions, handler: (req: FastifyRequest) => Promise<unknown>) => {
        handlers.set(`GET ${path}`, handler);
        configs.set(`GET ${path}`, options);
      },
      post: () => {},
      patch: () => {},
      delete: () => {},
    } as unknown as FastifyInstance;
    const deps = {
      pool: {
        connect: async () => ({
          query: async (sql: string, params: unknown[] = []) => {
            queries.push({ sql, params });
            return { rows, rowCount: rows.length };
          },
          release: () => {},
        }),
      },
    } as unknown as ApiDeps;
    registerTradeRoutes(app, deps);
    return { queries, handlers, configs };
  }

  const qualityRow = {
    total_trades: 10,
    first_trade: '2024-02-01T09:15:00.000Z',
    last_trade: '2024-02-05T15:30:00.000Z',
    distinct_days: 5,
    classified_trades: 3,
    trades_with_r: 4,
    trades_with_mfe: 2,
    trades_with_mae: 1,
  };

  it('serves user-scoped completeness counts with trade:read access', async () => {
    const captured = capture([qualityRow]);
    const handler = captured.handlers.get(ROUTE);
    expect(handler).toBeTruthy();
    expect(captured.configs.get(ROUTE)?.config?.permission).toBe('trade:read');

    const result = (await handler!({
      ...principal,
      query: { userId: 'attacker-1' },
    } as unknown as FastifyRequest)) as DataQualityReport;

    expect(captured.queries).toHaveLength(1);
    expect(captured.queries[0]?.sql).toContain('from trd.completed_trade where user_id = $1');
    expect(captured.queries[0]?.params).toEqual(['user-1']);
    expect(result).toEqual({
      totalTrades: 10,
      firstTrade: '2024-02-01T09:15:00.000Z',
      lastTrade: '2024-02-05T15:30:00.000Z',
      distinctTradingDays: 5,
      classifiedTrades: 3,
      unclassifiedTrades: 7,
      tradesWithRMultiple: 4,
      tradesWithMFE: 2,
      tradesWithMAE: 1,
      dataQualityNotes: [
        'WARNING: Fewer than 30 trades. Edge audit metrics have LOW confidence. Behavioral flags may not trigger.',
        'WARNING: Less than 50% of trades have setup codes. Setup analytics are unreliable.',
        'NOTE: Less than 50% of trades have MFE/MAE enrichment. Exit efficiency analysis is incomplete.',
      ],
    });
  });

  it('rejects non-user principals before querying trade data', async () => {
    const captured = capture([qualityRow]);
    const handler = captured.handlers.get(ROUTE);

    await expect(
      handler!({
        principal: { kind: 'apiKey', keyId: 'key-1', perms: new Set(['trade:read']) },
      } as unknown as FastifyRequest),
    ).rejects.toMatchObject({ code: 'AUTHZ_FORBIDDEN' });
    expect(captured.queries).toHaveLength(0);
  });

  it('omits notes once sample size, classification and enrichment thresholds are met', async () => {
    const captured = capture([
      {
        ...qualityRow,
        total_trades: 40,
        classified_trades: 20,
        trades_with_mfe: 20,
        trades_with_mae: 20,
      },
    ]);
    const handler = captured.handlers.get(ROUTE);
    const result = (await handler!(principal)) as DataQualityReport;
    expect(result.unclassifiedTrades).toBe(20);
    expect(result.dataQualityNotes).toEqual([]);
  });

  it('reports null dates and only the sample-size note for an empty history', async () => {
    const captured = capture([
      {
        total_trades: 0,
        first_trade: null,
        last_trade: null,
        distinct_days: 0,
        classified_trades: 0,
        trades_with_r: 0,
        trades_with_mfe: 0,
        trades_with_mae: 0,
      },
    ]);
    const handler = captured.handlers.get(ROUTE);
    const result = (await handler!(principal)) as DataQualityReport;
    expect(result.firstTrade).toBeNull();
    expect(result.lastTrade).toBeNull();
    expect(result.dataQualityNotes).toEqual([
      'WARNING: Fewer than 30 trades. Edge audit metrics have LOW confidence. Behavioral flags may not trigger.',
    ]);
  });
});
