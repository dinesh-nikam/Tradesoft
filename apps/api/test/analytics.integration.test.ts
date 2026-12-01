import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  createKeyring,
  migrate,
  RevocationSet,
  signAccessToken,
  computeIndicatorsForInstrument,
  computeIndicatorSnapshot,
  computeRenkoForInstrument,
  type IdentityDeps,
} from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('analytics api (05 §12.3, §12.17)', { timeout: 120_000 }, () => {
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
    pool = new pg.Pool({ connectionString: db.url });
    const c = await pool.connect();
    try {
      await migrate(c);

      // 1. Create exchange
      const { rows: exRows } = await c.query<{ id: string }>(
        `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
         returning id::text`,
      );
      exchangeId = exRows[0]!.id;

      // 2. Generate 90 weekday trading calendar sessions
      const d = new Date('2025-10-01T00:00:00Z');
      const endDate = new Date('2026-03-01T00:00:00Z');
      while (d <= endDate && calendarDates.length < 90) {
        const day = d.getUTCDay();
        if (day !== 0 && day !== 6) {
          calendarDates.push(d.toISOString().slice(0, 10));
        }
        d.setUTCDate(d.getUTCDate() + 1);
      }

      for (const dt of calendarDates) {
        await c.query(
          `insert into ref.trading_calendar (
             exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
           ) values (
             $1, $2::date, true, ($2::text || ' 03:45:00+00')::timestamptz, ($2::text || ' 10:00:00+00')::timestamptz
           )`,
          [exchangeId, dt],
        );
      }

      // 3. Create instrument
      const { rows: instRows } = await c.query<{ id: string }>(
        `insert into ref.instrument (
           exchange_id, symbol, name, instrument_type, asset_class, tick_size, lot_size, status, is_synthetic
         ) values (
           $1, 'INFY', 'Infosys Ltd', 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE', false
         ) returning id::text`,
        [exchangeId],
      );
      instrumentId = instRows[0]!.id;

      // 4. Create data source and import batch
      const { rows: srcRows } = await c.query<{ id: string }>(
        `insert into md.data_source (code, name, kind)
         values ('TEST_EOD', 'Test EOD', 'CSV')
         returning id::text`,
      );
      const srcId = srcRows[0]!.id;

      const { rows: bRows } = await c.query<{ id: string }>(
        `insert into md.import_batch (
           source_id, exchange_id, batch_type, status, correlation_id,
           total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
         ) values (
           $1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(),
           70, 70, 0, 70, now()
         ) returning id::text`,
        [srcId, exchangeId],
      );
      batchId = bRows[0]!.id;

      // 5. Seed 70 consecutive 1D bars in a single unnest query
      const barDates: string[] = [];
      const barBuckets: Date[] = [];
      const barOpens: number[] = [];
      const barHighs: number[] = [];
      const barLows: number[] = [];
      const barCloses: number[] = [];
      const barVolumes: number[] = [];
      const barTurnovers: number[] = [];

      for (let i = 0; i < 70; i++) {
        const dt = calendarDates[i]!;
        const bucketStart = new Date(`${dt}T03:45:00.000Z`);
        const p = 1500 + i * 3;
        barDates.push(dt);
        barBuckets.push(bucketStart);
        barOpens.push(p - 2);
        barHighs.push(p + 5);
        barLows.push(p - 3);
        barCloses.push(p);
        barVolumes.push(50_000 + i * 500);
        barTurnovers.push((50_000 + i * 500) * p);
      }

      await c.query(
        `insert into md.market_bar (
           instrument_id, timeframe, bucket_start, session_date,
           open, high, low, close, volume, turnover,
           delivery_volume, delivery_pct, open_interest,
           is_partial, quality_status, import_batch_id
         )
         select $1, '1D', u.bucket_start, u.session_date::date,
                u.open, u.high, u.low, u.close, u.volume, u.turnover,
                25000, 50.0, null,
                false, 'VALIDATED', $2
           from unnest(
             $3::timestamptz[],
             $4::text[],
             $5::numeric[],
             $6::numeric[],
             $7::numeric[],
             $8::numeric[],
             $9::bigint[],
             $10::numeric[]
           ) as u(bucket_start, session_date, open, high, low, close, volume, turnover)`,
        [
          instrumentId,
          batchId,
          barBuckets,
          barDates,
          barOpens,
          barHighs,
          barLows,
          barCloses,
          barVolumes,
          barTurnovers,
        ],
      );

      // Compute indicators and snapshot
      await computeIndicatorsForInstrument(c, {
        instrumentId,
        timeframe: '1D',
      });
      await computeIndicatorSnapshot(c, {
        instrumentId,
        timeframe: '1D',
      });
      await computeRenkoForInstrument(c, {
        instrumentId,
        sourceTimeframe: '1D',
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
      });
    } finally {
      c.release();
    }

    app = buildApp({
      pool,
      identity,
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
    if (db) await db.drop();
  }, 30_000);

  it('GET /instruments/:id/indicators requires authentication and analytics:read', async () => {
    const unauth = await call('GET', `/instruments/${instrumentId}/indicators`);
    expect(unauth.statusCode).toBe(401);

    const noPermToken = await token(); // no roles/perms
    const forbidden = await call('GET', `/instruments/${instrumentId}/indicators`, noPermToken);
    expect(forbidden.statusCode).toBe(403);
  });

  it('GET /instruments/:id/indicators returns indicator series for authorized analyst', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/indicators`, analystToken);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.instrumentId).toBe(instrumentId);
    expect(body.timeframe).toBe('1D');
    expect(Array.isArray(body.series)).toBe(true);
    expect(body.series.length).toBeGreaterThan(0);

    const codes = new Set(body.series.map((s: { indicatorCode: string }) => s.indicatorCode));
    expect(codes.has('SMA_20')).toBe(true);
    expect(codes.has('RSI_14')).toBe(true);
  });

  it('GET /instruments/:id/indicators filters by indicators param', async () => {
    const analystToken = await token('ANALYST');
    const res = await call(
      'GET',
      `/instruments/${instrumentId}/indicators?indicators=SMA_20,RSI_14`,
      analystToken,
    );
    expect(res.statusCode).toBe(200);

    const body = res.json();
    const codes = new Set(body.series.map((s: { indicatorCode: string }) => s.indicatorCode));
    expect(codes.has('SMA_20')).toBe(true);
    expect(codes.has('RSI_14')).toBe(true);
    expect(codes.has('SMA_50')).toBe(false);
  });

  it('GET /instruments/:id/indicators/latest returns current indicator snapshot', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/indicators/latest`, analystToken);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.instrumentId).toBe(instrumentId);
    expect(body.timeframe).toBe('1D');
    expect(body.close).toBeDefined();
    expect(body.sma20).not.toBeNull();
    expect(body.sma50).not.toBeNull();
    expect(body.ema20).not.toBeNull();
    expect(body.rsi14).not.toBeNull();
    expect(body.adx14).not.toBeNull();
    expect(body.avgVolume20).not.toBeNull();
    expect(body.high52w).not.toBeNull();
    expect(body.extra?.zigzag).toBeDefined();
  });

  it('GET /instruments/:id/indicators/latest returns 404 for unknown instrument', async () => {
    const analystToken = await token('ANALYST');
    const fakeId = randomUUID();
    const res = await call('GET', `/instruments/${fakeId}/indicators/latest`, analystToken);
    expect(res.statusCode).toBe(404);
  });

  it('GET /instruments/:id/zigzag returns deterministic swing pivots and Fibonacci levels', async () => {
    const analystToken = await token('ANALYST');
    const res = await call(
      'GET',
      `/instruments/${instrumentId}/zigzag?threshold=3.0&maxPivots=50`,
      analystToken,
    );
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.instrumentId).toBe(instrumentId);
    expect(body.timeframe).toBe('1D');
    expect(body.thresholdPct).toBe(3.0);
    expect(Array.isArray(body.pivots)).toBe(true);
    expect(Array.isArray(body.currentLevels)).toBe(true);

    if (body.currentLevels.length > 0) {
      const ratios = body.currentLevels.map((l: { ratio: number }) => l.ratio);
      expect(ratios).toContain(0.382);
      expect(ratios).toContain(0.5);
      expect(ratios).toContain(0.618);
    }
  });

  // ------------------------------------------------------------- GET /instruments/:id/renko (05 §12.4)
  it('GET /instruments/:id/renko requires brickPct query param', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/renko`, analystToken);
    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.code).toBe('VALIDATION_FAILED');
  });

  it('GET /instruments/:id/renko validates brickPct against allowed 8 values (05 §5.2.6)', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/renko?brickPct=1.23`, analystToken);
    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.code).toBe('RENKO_BRICK_PCT_INVALID');
  });

  it('GET /instruments/:id/renko returns 404 RENKO_SET_NOT_FOUND when set not computed', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/renko?brickPct=2`, analystToken);
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.code).toBe('RENKO_SET_NOT_FOUND');
  });

  it('GET /instruments/:id/renko returns Renko set header and bricks for authorized analyst (05 §12.4)', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/renko?brickPct=1`, analystToken);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.instrument.id).toBe(instrumentId);
    expect(body.set.sourceTimeframe).toBe('1D');
    expect(body.set.brickPct).toBe('1.0000');
    expect(body.set.reversalBricks).toBe(2);
    expect(body.set.priceSource).toBe('CLOSE');
    expect(body.set.brickCount).toBeGreaterThan(0);
    expect(Array.isArray(body.bricks)).toBe(true);
    expect(body.bricks.length).toBeGreaterThan(0);

    // Verify first brick shape
    const first = body.bricks[0]!;
    expect(first.seq).toBe(1);
    expect(first.bucketStart).toBeDefined();
    expect(first.sessionDate).toBeDefined();
    expect(first.open).toBeDefined();
    expect(first.close).toBeDefined();
    expect(first.high).toBeDefined();
    expect(first.low).toBeDefined();
    expect(first.direction).toBe('UP');
    expect(first.isReversal).toBe(false);
  });

  it('GET /instruments/:id/renko/sets returns array of computed sets for instrument', async () => {
    const analystToken = await token('ANALYST');
    const res = await call('GET', `/instruments/${instrumentId}/renko/sets`, analystToken);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.instrument.id).toBe(instrumentId);
    expect(Array.isArray(body.sets)).toBe(true);
    expect(body.sets.length).toBeGreaterThanOrEqual(1);
    expect(body.sets[0]!.brickPct).toBe('1.0000');
  });
});
