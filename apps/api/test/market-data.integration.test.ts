import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { createKeyring, migrate, RevocationSet, signAccessToken, type IdentityDeps } from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();
const ANALYST_ID = '018f2c4a-7b31-7c9e-9a1f-2b3c4d5e6fa0';
const INGEST_ID = '018f2c4a-7b31-7c9e-9a1f-2b3c4d5e6fa1';
const NO_ROLE_ID = '018f2c4a-7b31-7c9e-9a1f-2b3c4d5e6fa2';

describe.skipIf(!adminUrl)('market data api (05 §12.2)', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let instrumentId: string;

  const identity: IdentityDeps = {
    keyring: createKeyring(
      generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    ),
    issuer: 'https://tradesoft.test',
    audience: 'tradesoft-api',
    mfaKey: Buffer.alloc(32, 3),
    mfaKeyId: 1,
    blocklist: new Set(),
    revocations: new RevocationSet(),
  };

  async function token(role?: string, sub: string = randomUUID()): Promise<string> {
    let perms: string[] = [];
    let roles: string[] = [];
    if (role) {
      roles = [role];
      const { rows } = await pool.query<{ perms: string[] }>(
        `select array_agg(p.code) as perms
           from iam.role r
           join iam.role_permission rp on rp.role_id = r.id
           join iam.permission p on p.id = rp.permission_id
          where r.code = $1`,
        [role],
      );
      perms = rows[0]?.perms ?? [];
    }
    const iat = Math.floor(Date.now() / 1000);
    return signAccessToken(identity.keyring, {
      iss: identity.issuer,
      aud: identity.audience,
      sub,
      sid: randomUUID(),
      ver: 1,
      roles,
      perms,
      iat,
      exp: iat + 900,
      jti: randomUUID(),
    });
  }

  const call = async (method: 'GET' | 'POST', url: string, auth?: string, payload?: object) => {
    const headers: Record<string, string> = {};
    if (auth) headers.authorization = `Bearer ${auth}`;
    return app.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(payload ? { payload } : {}),
    });
  };

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    const c = await db.connect();
    try {
      await migrate(c);

      // Create users
      for (const [id, email] of [
        [ANALYST_ID, 'analyst@test.local'],
        [INGEST_ID, 'ingest@test.local'],
        [NO_ROLE_ID, 'norole@test.local'],
      ]) {
        await c.query(
          `insert into iam.app_user (id, email, password_hash, display_name, status)
           values ($1, $2, '!', 'User', 'ACTIVE')`,
          [id, email],
        );
      }

      // Assign ANALYST and INGEST_SERVICE roles
      await c.query(
        `insert into iam.user_role (user_id, role_id)
         select $1::uuid, id from iam.role where code = 'ANALYST'
         union all
         select $2::uuid, id from iam.role where code = 'INGEST_SERVICE'`,
        [ANALYST_ID, INGEST_ID],
      );

      // Create exchange
      const { rows: exRows } = await c.query<{ id: string }>(
        `insert into ref.exchange (code, name, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange', '09:15', '15:30') returning id::text`,
      );
      const exchangeId = exRows[0]!.id;

      // Create calendar entries
      await c.query(
        `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at)
         values ($1, '2026-03-12', true, '2026-03-12 03:45:00+00', '2026-03-12 10:00:00+00'),
                ($1, '2026-03-13', true, '2026-03-13 03:45:00+00', '2026-03-13 10:00:00+00')`,
        [exchangeId],
      );

      // Create instrument
      const { rows: instRows } = await c.query<{ id: string }>(
        `insert into ref.instrument (exchange_id, symbol, name, instrument_type, asset_class)
         values ($1, 'TESTSYM', 'Test Symbol', 'EQUITY', 'EQUITY') returning id::text`,
        [exchangeId],
      );
      instrumentId = instRows[0]!.id;

      // Create raw import batch
      const { rows: batchRows } = await c.query<{ id: string }>(
        `insert into md.data_source (code, name, kind)
         values ('TEST_SRC', 'Test Source', 'CSV')
         returning id::text`,
      );
      const srcId = batchRows[0]!.id;
      const { rows: impRows } = await c.query<{ id: string }>(
        `insert into md.import_batch (source_id, exchange_id, batch_type, status, correlation_id, total_rows, accepted_rows, inserted_bars, completed_at)
         values ($1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(), 2, 2, 2, now())
         returning id::text`,
        [srcId, exchangeId],
      );
      const batchId = impRows[0]!.id;

      // Seed 1D bars
      await c.query(
        `insert into md.market_bar (instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, turnover, is_partial, quality_status, revision, import_batch_id)
         values ($1, '1D', '2026-03-12 03:45:00+00', '2026-03-12', 100.0000, 110.0000, 95.0000, 105.0000, 1000, 105000.0000, false, 'VALIDATED', 1, $2),
                ($1, '1D', '2026-03-13 03:45:00+00', '2026-03-13', 105.0000, 115.0000, 102.0000, 112.0000, 1500, 168000.0000, false, 'VALIDATED', 1, $2)`,
        [instrumentId, batchId],
      );

      // Seed 15m bar
      await c.query(
        `insert into md.market_bar (instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, turnover, is_partial, quality_status, revision, import_batch_id)
         values ($1, '15m', '2026-03-12 03:45:00+00', '2026-03-12', 100.0000, 102.0000, 99.0000, 101.0000, 200, 20200.0000, false, 'VALIDATED', 1, $2)`,
        [instrumentId, batchId],
      );

      // Seed adjustment factor (1:2 split on 2026-03-13, back-adjusting earlier bars by 0.5)
      await c.query(
        `insert into md.bar_adjustment_factor (instrument_id, session_date, factor)
         values ($1, '2026-03-13', 0.5000000000)`,
        [instrumentId],
      );

      // Seed daily snapshot
      await c.query(
        `insert into md.instrument_daily_snapshot (instrument_id, session_date, open, high, low, close, prev_close, volume, turnover, change_pct)
         values ($1, '2026-03-13', 105.0000, 115.0000, 102.0000, 112.0000, 105.0000, 1500, 168000.0000, 6.6667)`,
        [instrumentId],
      );

      // Seed 52-week stat
      await c.query(
        `insert into md.instrument_stat_52w (instrument_id, as_of_date, high_252, low_252, close, pct_from_high, pct_from_low, sessions_used)
         values ($1, '2026-03-13', 115.0000, 95.0000, 112.0000, -2.6087, 17.8947, 2)`,
        [instrumentId],
      );
    } finally {
      await c.end();
    }

    pool = new pg.Pool({ connectionString: db.url, max: 5 });
    app = buildApp({ pool, identity });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  }, 60_000);

  // -------------------------------------------------------------------------- GET /market-data/bars
  it('enforces auth and permissions on GET /market-data/bars', async () => {
    // 401 without token
    const resNoAuth = await call('GET', `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D`);
    expect(resNoAuth.statusCode).toBe(401);

    // 403 when role lacks marketdata:read
    const noRoleToken = await token(undefined, NO_ROLE_ID);
    const resForbidden = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D`,
      noRoleToken,
    );
    expect(resForbidden.statusCode).toBe(403);
    expect(resForbidden.json().code).toBe('AUTHZ_FORBIDDEN');
  });

  it('GET /market-data/bars returns ADJUSTED bars by default, and RAW when requested', async () => {
    const analystToken = await token('ANALYST', ANALYST_ID);

    // 1. Default (ADJUSTED)
    const resAdjusted = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D&from=2026-03-12&to=2026-03-13`,
      analystToken,
    );
    expect(resAdjusted.statusCode).toBe(200);
    const bodyAdj = resAdjusted.json();
    expect(bodyAdj.adjustment).toBe('ADJUSTED');
    expect(bodyAdj.bars).toHaveLength(2);
    // 2026-03-12 close was 105.0000, factor is 0.5 => adjusted close is 52.5000
    expect(bodyAdj.bars[0].sessionDate).toBe('2026-03-12');
    expect(bodyAdj.bars[0].close).toBe('52.5000');
    expect(bodyAdj.bars[0].bucketStart).toBe('2026-03-12T00:00:00.000Z');
    // 2026-03-13 is on ex-date => factor is 1.0 => close is 112.0000
    expect(bodyAdj.bars[1].sessionDate).toBe('2026-03-13');
    expect(bodyAdj.bars[1].close).toBe('112.0000');
    expect(bodyAdj.meta.adjustmentApplied).toBe(true);

    // 2. Opt-in RAW
    const resRaw = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D&from=2026-03-12&to=2026-03-13&adjustment=RAW`,
      analystToken,
    );
    expect(resRaw.statusCode).toBe(200);
    const bodyRaw = resRaw.json();
    expect(bodyRaw.adjustment).toBe('RAW');
    expect(bodyRaw.bars[0].close).toBe('105.0000');
    expect(bodyRaw.bars[1].close).toBe('112.0000');
    expect(bodyRaw.meta.adjustmentApplied).toBeUndefined();
  });

  it('includeProvenance=true requires ingestion:read', async () => {
    const viewerToken = await token('VIEWER');
    const analystToken = await token('ANALYST', ANALYST_ID);

    // VIEWER has marketdata:read but lacks ingestion:read -> 403
    const resDenied = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D&includeProvenance=true`,
      viewerToken,
    );
    expect(resDenied.statusCode).toBe(403);
    expect(resDenied.json().code).toBe('BAR_INCLUDE_PROVENANCE_FORBIDDEN');

    // ANALYST has both marketdata:read and ingestion:read -> 200 with importBatchId
    const resAllowed = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D&includeProvenance=true`,
      analystToken,
    );
    expect(resAllowed.statusCode).toBe(200);
    const body = resAllowed.json();
    expect(body.bars[0].importBatchId).toBeDefined();
  });

  it('validates date range spans (intraday <= 90 days, daily <= 20 years)', async () => {
    const analystToken = await token('ANALYST', ANALYST_ID);

    // Intraday > 90 days -> 422 BAR_RANGE_TOO_LARGE
    const resIntradayLarge = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=15m&from=2026-01-01&to=2026-05-01`,
      analystToken,
    );
    expect(resIntradayLarge.statusCode).toBe(422);
    expect(resIntradayLarge.json().code).toBe('BAR_RANGE_TOO_LARGE');

    // from > to -> 422 DATE_RANGE_INVALID
    const resInverted = await call(
      'GET',
      `/market-data/bars?instrumentId=${instrumentId}&timeframe=1D&from=2026-03-15&to=2026-03-10`,
      analystToken,
    );
    expect(resInverted.statusCode).toBe(422);
    expect(resInverted.json().code).toBe('DATE_RANGE_INVALID');
  });

  // -------------------------------------------------------------------------- GET /market-data/bars/latest
  it('GET /market-data/bars/latest returns the most recent bar', async () => {
    const analystToken = await token('ANALYST', ANALYST_ID);
    const res = await call(
      'GET',
      `/market-data/bars/latest?instrumentId=${instrumentId}&timeframe=1D&adjustment=RAW`,
      analystToken,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.bar.sessionDate).toBe('2026-03-13');
    expect(body.bar.close).toBe('112.0000');
  });

  // -------------------------------------------------------------------------- GET /market-data/snapshots
  it('GET /market-data/snapshots returns snapshots for requested instruments', async () => {
    const analystToken = await token('ANALYST', ANALYST_ID);
    const res = await call(
      'GET',
      `/market-data/snapshots?instrumentIds=${instrumentId}&sessionDate=2026-03-13`,
      analystToken,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sessionDate).toBe('2026-03-13');
    expect(body.snapshots).toHaveLength(1);
    expect(body.snapshots[0].instrumentId).toBe(instrumentId);
    expect(body.snapshots[0].close).toBe('112.0000');
  });

  // -------------------------------------------------------------------------- GET /instruments/:id/statistics/52w
  it('GET /instruments/:id/statistics/52w returns 52-week statistics', async () => {
    const analystToken = await token('ANALYST', ANALYST_ID);
    const res = await call('GET', `/instruments/${instrumentId}/statistics/52w`, analystToken);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.instrumentId).toBe(instrumentId);
    expect(body.statistics).toHaveLength(1);
    expect(body.statistics[0].asOfDate).toBe('2026-03-13');
    expect(body.statistics[0].high252).toBe('115.0000');
  });
});
