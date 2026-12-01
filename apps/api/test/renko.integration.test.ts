import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  createKeyring,
  migrate,
  RevocationSet,
  signAccessToken,
  computeRenkoForInstrument,
  type IdentityDeps,
} from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 8: Renko API integration (05 §12.4)', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let exchangeId: string;
  let instrumentId: string;
  let batchId: string;
  const calendarDates: string[] = [];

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
      const roleCode = role.toUpperCase();
      roles = [roleCode];
      const { rows } = await pool.query<{ perms: string[] }>(
        `select array_agg(p.code) as perms
           from iam.role r
           join iam.role_permission rp on rp.role_id = r.id
           join iam.permission p on p.id = rp.permission_id
          where r.code = $1`,
        [roleCode],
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
      exp: iat + 3600,
      jti: randomUUID(),
    });
  }

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    const client = await db.connect();
    await migrate(client);
    await client.end();

    pool = new pg.Pool({ connectionString: db.url, max: 8 });
    app = buildApp({ pool, identity });

    // 1. Create exchange
    const { rows: exRows } = await pool.query<{ id: string }>(
      `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
       values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
       returning id::text`,
    );
    exchangeId = exRows[0]!.id;

    // 2. Generate 30 calendar dates
    const d = new Date('2025-10-01T00:00:00Z');
    while (calendarDates.length < 30) {
      const day = d.getUTCDay();
      if (day !== 0 && day !== 6) {
        calendarDates.push(d.toISOString().slice(0, 10));
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }

    await pool.query(
      `insert into ref.trading_calendar (
         exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
       )
       select $1, d::date, true, (d::text || ' 03:45:00+00')::timestamptz, (d::text || ' 10:00:00+00')::timestamptz
         from unnest($2::text[]) as d`,
      [exchangeId, calendarDates],
    );

    // 3. Create instrument
    const { rows: instRows } = await pool.query<{ id: string }>(
      `insert into ref.instrument (
         exchange_id, symbol, name, instrument_type, asset_class, tick_size, lot_size, status, is_synthetic
       ) values (
         $1, 'TCS', 'Tata Consultancy Services Ltd', 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE', false
       ) returning id::text`,
      [exchangeId],
    );
    instrumentId = instRows[0]!.id;

    // 4. Create data source and import batch
    const { rows: srcRows } = await pool.query<{ id: string }>(
      `insert into md.data_source (code, name, kind)
       values ('TEST_EOD', 'Test EOD', 'CSV')
       returning id::text`,
    );
    const srcId = srcRows[0]!.id;

    const { rows: batchRows } = await pool.query<{ id: string }>(
      `insert into md.import_batch (
         source_id, exchange_id, batch_type, status, correlation_id,
         total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
       ) values (
         $1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(),
         30, 30, 0, 30, now()
       ) returning id::text`,
      [srcId, exchangeId],
    );
    batchId = batchRows[0]!.id;

    // 5. Insert 30 bars with an up-trend and reversal down-trend
    const bStarts: string[] = [];
    const bDates: string[] = [];
    const opens: number[] = [];
    const highs: number[] = [];
    const lows: number[] = [];
    const closes: number[] = [];
    const vols: number[] = [];

    let p = 3000;
    for (let i = 0; i < 30; i++) {
      const dt = calendarDates[i]!;
      bStarts.push(`${dt}T03:45:00.000Z`);
      bDates.push(dt);
      const delta = i < 16 ? 40 : -45;
      const open = p;
      const close = p + delta;
      const high = Math.max(open, close) + 10;
      const low = Math.min(open, close) - 10;
      p = close;

      opens.push(open);
      highs.push(high);
      lows.push(low);
      closes.push(close);
      vols.push(200_000);
    }

    await pool.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, is_partial, quality_status, import_batch_id
       )
       select $1, '1D', b_start::timestamptz, s_date::date,
              o, h, l, c, v, false, 'VALIDATED', $8
         from unnest(
           $2::text[], $3::text[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $9::bigint[]
         ) as t(b_start, s_date, o, h, l, c, v)`,
      [instrumentId, bStarts, bDates, opens, highs, lows, closes, batchId, vols],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
    if (db) await db.drop();
  });

  it('401 when unauthenticated', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1`,
    });
    expect(res.statusCode).toBe(401);
  });

  it('403 when principal lacks analytics:read', async () => {
    // Generate a valid token with no roles/permissions
    const t = await token();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it('404 RESOURCE_NOT_FOUND when instrument does not exist', async () => {
    const t = await token('ANALYST');
    const fakeId = randomUUID();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${fakeId}/renko?brickPct=1`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('422 VALIDATION_FAILED when brickPct is omitted', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('VALIDATION_FAILED');
  });

  it('422 RENKO_BRICK_PCT_INVALID for unconfigured percentage', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=4.0`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('RENKO_BRICK_PCT_INVALID');
  });

  it('422 RENKO_REVERSAL_INVALID when reversalBricks is outside 1..5', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&reversalBricks=6`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('RENKO_REVERSAL_INVALID');
  });

  it('422 RENKO_PRICE_SOURCE_INVALID when priceSource is invalid', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&priceSource=OPEN`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('RENKO_PRICE_SOURCE_INVALID');
  });

  it('422 RENKO_RANGE_TOO_LARGE when limit > 2000', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&limit=2500`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('RENKO_RANGE_TOO_LARGE');
  });

  it('404 RENKO_SET_NOT_FOUND when set has not yet been computed', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=0.5`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('RENKO_SET_NOT_FOUND');
  });

  it('200 OK returns complete Renko series and set header per 05 §12.4', async () => {
    // 1. Compute Renko set for brickPct = 1
    await computeRenkoForInstrument(pool, {
      instrumentId,
      sourceTimeframe: '1D',
      brickPct: 1,
      reversalBricks: 2,
      priceSource: 'CLOSE',
    });

    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1`,
      headers: { authorization: `Bearer ${t}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();

    // Verify instrument
    expect(body.instrument).toEqual({
      id: instrumentId,
      symbol: 'TCS',
    });

    // Verify set header
    expect(body.set).toMatchObject({
      sourceTimeframe: '1D',
      brickPct: '1.0000',
      priceSource: 'CLOSE',
      reversalBricks: 2,
      revision: 1,
    });
    expect(Number(body.set.brickCount)).toBeGreaterThan(0);
    expect(Number(body.set.brickSizeAbs)).toBe(30.4); // 3040 * 1% = 30.40
    expect(body.set.anchorPrice).toBe('3040.0000');

    // Verify bricks
    expect(Array.isArray(body.bricks)).toBe(true);
    expect(body.bricks.length).toBe(body.set.brickCount);
    const b0 = body.bricks[0];
    expect(b0).toHaveProperty('seq', 1);
    expect(b0).toHaveProperty('bucketStart');
    expect(b0).toHaveProperty('sessionDate');
    expect(b0).toHaveProperty('open');
    expect(b0).toHaveProperty('high');
    expect(b0).toHaveProperty('low');
    expect(b0).toHaveProperty('close');
    expect(b0).toHaveProperty('direction');
    expect(b0).toHaveProperty('isReversal');

    // Page metadata
    expect(body.page).toEqual({
      limit: 300,
      hasMore: false,
      nextCursor: null,
    });
    expect(body.truncated).toBe(false);
  });

  it('supports pagination via limit and cursor', async () => {
    const t = await token('ANALYST');

    // Fetch page 1 with limit=5
    const res1 = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&limit=5&cursor=0`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json();
    expect(body1.bricks.length).toBe(5);
    expect(body1.page.hasMore).toBe(true);
    expect(body1.page.nextCursor).toBe('5');
    expect(body1.bricks[0].seq).toBe(1);
    expect(body1.bricks[4].seq).toBe(5);

    // Fetch page 2 using nextCursor
    const res2 = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&limit=5&cursor=${body1.page.nextCursor}`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res2.statusCode).toBe(200);
    const body2 = res2.json();
    expect(body2.bricks[0].seq).toBe(6);
  });

  it('supports range filtering with from and to', async () => {
    const t = await token('ANALYST');
    const midDate = calendarDates[15]!;

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko?brickPct=1&from=${midDate}`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const b of body.bricks) {
      expect(b.sessionDate >= midDate).toBe(true);
    }
  });

  it('GET /api/v1/instruments/:id/renko/sets returns configured sets', async () => {
    const t = await token('ANALYST');
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/instruments/${instrumentId}/renko/sets`,
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.instrument.symbol).toBe('TCS');
    expect(Array.isArray(body.sets)).toBe(true);
    expect(body.sets.length).toBeGreaterThanOrEqual(1);
    expect(body.sets[0].brickPct).toBe('1.0000');
  });
});
