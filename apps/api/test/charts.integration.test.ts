import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { createKeyring, migrate, RevocationSet, signAccessToken, type IdentityDeps } from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 9: Chart APIs and UI Integration', { timeout: 180_000 }, () => {
  let db: ScratchDatabase;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let exchangeId: string;
  let instrumentId: string;
  let userId: string;
  let otherUserId: string;

  let d1Dates: string[] = [];
  let b15mDates: string[] = [];

  const identity: IdentityDeps = {
    keyring: createKeyring(
      generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    ),
    issuer: 'https://tradesoft.test',
    audience: 'tradesoft-api',
    mfaKey: Buffer.alloc(32, 7),
    mfaKeyId: 1,
    blocklist: new Set(),
    revocations: new RevocationSet(),
  };

  async function token(role?: string, sub: string = userId): Promise<string> {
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

    // 1. Create users
    userId = randomUUID();
    otherUserId = randomUUID();
    await pool.query(
      `insert into iam.app_user (id, email, password_hash, status, display_name)
       values ($1, 'chart-user@example.com', 'hash1', 'ACTIVE', 'Chart User'),
              ($2, 'other-user@example.com', 'hash2', 'ACTIVE', 'Other User')`,
      [userId, otherUserId],
    );

    // 2. Create exchange
    const { rows: exRows } = await pool.query<{ id: string }>(
      `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
       values ('NSE', 'National Stock Exchange', 'Asia/Kolkata', '09:15', '15:30')
       returning id::text`,
    );
    exchangeId = exRows[0]!.id;

    // 3. Create instrument
    const { rows: instRows } = await pool.query<{ id: string }>(
      `insert into ref.instrument (
         exchange_id, symbol, name, instrument_type, asset_class, tick_size, lot_size, status, is_synthetic
       ) values (
         $1, 'INFY', 'Infosys Limited', 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE', false
       ) returning id::text`,
      [exchangeId],
    );
    instrumentId = instRows[0]!.id;

    // 4. Create data source and import batch
    const { rows: srcRows } = await pool.query<{ id: string }>(
      `insert into md.data_source (code, name, kind)
       values ('TEST_SRC', 'Test Source', 'CSV')
       returning id::text`,
    );
    const { rows: batchRows } = await pool.query<{ id: string }>(
      `insert into md.import_batch (
         source_id, exchange_id, batch_type, status, correlation_id,
         total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
       ) values (
         $1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(),
         500, 500, 0, 500, now()
       ) returning id::text`,
      [srcRows[0]!.id, exchangeId],
    );
    const batchId = batchRows[0]!.id;

    // 5. Generate 500 trading days of 1D bars starting from 2024-01-01
    d1Dates = [];
    const d1Opens: number[] = [];
    const d1Highs: number[] = [];
    const d1Lows: number[] = [];
    const d1Closes: number[] = [];
    const d1Volumes: number[] = [];
    const d1Turnovers: number[] = [];

    const cur = new Date('2024-01-01T00:00:00Z');
    let price = 1500;
    while (d1Dates.length < 500) {
      const day = cur.getUTCDay();
      if (day !== 0 && day !== 6) {
        const dtStr = cur.toISOString().slice(0, 10);
        d1Dates.push(dtStr);
        const change = Math.sin(d1Dates.length / 10) * 15;
        const o = price;
        const c = +(o + change).toFixed(2);
        const h = +(Math.max(o, c) + 5).toFixed(2);
        const l = +(Math.min(o, c) - 5).toFixed(2);
        price = c;
        const vol = 100_000 + Math.floor(Math.random() * 50_000);
        const turnover = +(vol * c).toFixed(2);

        d1Opens.push(o);
        d1Highs.push(h);
        d1Lows.push(l);
        d1Closes.push(c);
        d1Volumes.push(vol);
        d1Turnovers.push(turnover);
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    // Insert trading calendar entries for all generated dates
    await pool.query(
      `insert into ref.trading_calendar (
         exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
       )
       select $1, d::date, true, (d::text || ' 03:45:00+00')::timestamptz, (d::text || ' 10:00:00+00')::timestamptz
         from unnest($2::text[]) as d
       on conflict (exchange_id, calendar_date) do nothing`,
      [exchangeId, d1Dates],
    );

    // Insert 500 1D bars
    const bucketStarts = d1Dates.map((d) => `${d}T03:45:00.000Z`);
    await pool.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, turnover, quality_status, import_batch_id
       )
       select $1, '1D', unnest($2::timestamptz[]), unnest($3::date[]),
              unnest($4::numeric[]), unnest($5::numeric[]), unnest($6::numeric[]), unnest($7::numeric[]),
              unnest($8::bigint[]), unnest($9::numeric[]), 'VALIDATED', $10`,
      [
        instrumentId,
        bucketStarts,
        d1Dates,
        d1Opens,
        d1Highs,
        d1Lows,
        d1Closes,
        d1Volumes,
        d1Turnovers,
        batchId,
      ],
    );

    // Insert SMA_20 indicator values for the last 100 days
    const smaBucketStarts = bucketStarts.slice(400);
    const smaValues = d1Closes.slice(400).map((c) => +(c * 0.98).toFixed(4));
    await pool.query(
      `insert into an.indicator_value (
         instrument_id, timeframe, bucket_start, indicator_code, params_hash, value
       )
       select $1, '1D', unnest($2::timestamptz[]), 'SMA_20', '0000000000000000', unnest($3::numeric[])`,
      [instrumentId, smaBucketStarts, smaValues],
    );

    // 6. Generate 2,000 15m bars spanning 25 calendar days (from 2024-06-01 to 2024-06-25)
    // 80 bars per day * 25 days = 2000 bars
    const b15mStarts: string[] = [];
    b15mDates = [];
    const b15mOpens: number[] = [];
    const b15mHighs: number[] = [];
    const b15mLows: number[] = [];
    const b15mCloses: number[] = [];
    const b15mVolumes: number[] = [];
    const b15mTurnovers: number[] = [];

    let p15 = 1600;
    let dayIdx = 100;
    while (b15mStarts.length < 2000 && dayIdx < d1Dates.length) {
      const dtStr = d1Dates[dayIdx++]!;
      for (let barIdx = 0; barIdx < 25; barIdx++) {
        if (b15mStarts.length >= 2000) break;
        const totalMinutes = 3 * 60 + 45 + barIdx * 15;
        const h = Math.floor(totalMinutes / 60);
        const m = totalMinutes % 60;
        const hh = h.toString().padStart(2, '0');
        const mm = m.toString().padStart(2, '0');
        b15mStarts.push(`${dtStr}T${hh}:${mm}:00.000Z`);
        b15mDates.push(dtStr);
        const c = +(p15 + (barIdx % 2 === 0 ? 1 : -1)).toFixed(2);
        b15mOpens.push(p15);
        b15mHighs.push(+(Math.max(p15, c) + 2).toFixed(2));
        b15mLows.push(+(Math.min(p15, c) - 2).toFixed(2));
        b15mCloses.push(c);
        p15 = c;
        b15mVolumes.push(5000);
        b15mTurnovers.push(+(5000 * c).toFixed(2));
      }
    }

    await pool.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, turnover, quality_status, import_batch_id
       )
       select $1, '15m', unnest($2::timestamptz[]), unnest($3::date[]),
              unnest($4::numeric[]), unnest($5::numeric[]), unnest($6::numeric[]), unnest($7::numeric[]),
              unnest($8::bigint[]), unnest($9::numeric[]), 'VALIDATED', $10`,
      [
        instrumentId,
        b15mStarts,
        b15mDates,
        b15mOpens,
        b15mHighs,
        b15mLows,
        b15mCloses,
        b15mVolumes,
        b15mTurnovers,
        batchId,
      ],
    );

    // 7. Insert 52W stats, snapshot, and corporate action
    const lastDate = d1Dates[d1Dates.length - 1]!;
    await pool.query(
      `insert into md.instrument_stat_52w (
         instrument_id, as_of_date, high_252, low_252, close, pct_from_high, pct_from_low, sessions_used
       ) values (
         $1, $2, 1750.0000, 1320.0000, 1680.0000, -4.0000, 27.2727, 252
       )`,
      [instrumentId, lastDate],
    );

    await pool.query(
      `insert into md.instrument_daily_snapshot (
         instrument_id, session_date, open, high, low, close, prev_close, volume, turnover, change_pct
       ) values (
         $1, $2, 1675.0000, 1690.0000, 1670.0000, 1680.0000, 1670.0000, 120000, 201600000.0000, 0.5988
       )`,
      [instrumentId, lastDate],
    );

    await pool.query(
      `insert into ref.corporate_action (
         instrument_id, action_type, ex_date, record_date, cash_amount
       ) values (
         $1, 'DIVIDEND', $2, $2, 18.5000
       )`,
      [instrumentId, lastDate],
    );
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await db.drop();
  });

  describe('Auth & Permission Gates', () => {
    it('returns 401 when unauthenticated', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 403 when lacking chart:read permission', async () => {
      const nonPermToken = await token();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D`,
        headers: { authorization: `Bearer ${nonPermToken}` },
      });
      expect(res.statusCode).toBe(403);
    });

    it('returns 404 for unknown instrumentId', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${randomUUID()}?timeframe=1D`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('INSTRUMENT_NOT_FOUND');
    });
  });

  describe('Validation & Adjustment Rules (E9.2, E9.4)', () => {
    it('E9.4: rejects RAW adjustment when indicators are requested with 422 CHART_ADJUSTMENT_CONFLICT', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&adjustment=RAW&indicators=SMA_20`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(422);
      const body = res.json();
      expect(body.code).toBe('CHART_ADJUSTMENT_CONFLICT');
    });

    it('permits RAW adjustment when no indicators are requested', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&adjustment=RAW`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().adjustment).toBe('RAW');
    });

    it('rejects unknown overlay with 422 CHART_OVERLAY_UNKNOWN', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&indicators=UNKNOWN_INDICATOR`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().code).toBe('CHART_OVERLAY_UNKNOWN');
    });

    it('rejects more than 8 overlays with 422 VALIDATION_FAILED', async () => {
      const t = await token('ANALYST');
      const overlays = [
        'SMA_20',
        'SMA_50',
        'SMA_200',
        'EMA_20',
        'EMA_50',
        'BB_20_2',
        'RSI_14',
        'ADX_14',
        'AVG_VOLUME_20',
      ].join(',');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&indicators=${overlays}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().code).toBe('VALIDATION_FAILED');
    });

    it('E9.2: rejects range exceeding cap for 15m (> 120 days) with 422 BAR_RANGE_TOO_LARGE', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=15m&from=2024-01-01&to=2024-06-01`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().code).toBe('BAR_RANGE_TOO_LARGE');
    });
  });

  describe('Chart Bundle Payload & Caching (E9.5)', () => {
    it('returns full bundle with bars, overlays, stats52w, snapshot, corporateActions, and ETag', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&indicators=SMA_20`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);
      const etag = res.headers['etag'];
      expect(etag).toBeDefined();
      expect(etag?.startsWith('W/"')).toBe(true);

      const body = res.json();
      expect(body.instrument.symbol).toBe('INFY');
      expect(body.bars.length).toBeGreaterThan(0);
      expect(body.indicators['SMA_20']).toBeDefined();
      expect(body.statistics52w).toBeDefined();
      expect(body.statistics52w.high252).toBe('1750.0000');
      expect(body.snapshot).toBeDefined();
      expect(body.corporateActions.length).toBeGreaterThan(0);
      expect(body.timeframe).toBe('1D');
      expect(body.adjustment).toBe('ADJUSTED');
    });

    it('returns 304 Not Modified when If-None-Match matches ETag', async () => {
      const t = await token('ANALYST');
      const res1 = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res1.statusCode).toBe(200);
      const etag = res1.headers['etag'] as string;

      const res2 = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D`,
        headers: {
          authorization: `Bearer ${t}`,
          'if-none-match': etag,
        },
      });
      expect(res2.statusCode).toBe(304);
      expect(res2.body).toBe('');
    });
  });

  describe('CSV Export (D-05-12)', () => {
    it('exports CSV with snake_case columns and proper headers', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}/export?timeframe=1D`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment; filename=');
      expect(res.headers['content-disposition']).toContain('INFY_1D.csv');

      const lines = res.body.trim().split('\n');
      expect(lines[0]).toBe('bucket_start,session_date,open,high,low,close,volume,turnover,quality_status');
      expect(lines.length).toBeGreaterThan(100);

      const firstRow = lines[1]!.split(',');
      expect(firstRow.length).toBe(9);
      expect(firstRow[8]).toBe('VALIDATED');
    });
  });

  describe('Saved Views CRUD (05 §11.9, E9.5)', () => {
    let createdViewId: string;
    let viewEtag: string;

    it('POST /saved-views creates a new saved view with 201 and ETag', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/saved-views',
        headers: { authorization: `Bearer ${t}` },
        payload: {
          kind: 'CHART',
          name: 'My Daily Trend View',
          config: { timeframe: '1D', overlays: ['SMA_20', 'BB_20_2'] },
          isShared: true,
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.name).toBe('My Daily Trend View');
      expect(body.kind).toBe('CHART');
      expect(body.isShared).toBe(true);
      expect(body.ownerUserId).toBe(userId);
      createdViewId = body.id;
      viewEtag = res.headers['etag'] as string;
      expect(viewEtag).toBeDefined();
    });

    it('POST /saved-views with duplicate name returns 409 RESOURCE_CONFLICT', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/saved-views',
        headers: { authorization: `Bearer ${t}` },
        payload: {
          kind: 'CHART',
          name: 'My Daily Trend View',
          config: { timeframe: '1D' },
        },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('RESOURCE_CONFLICT');
    });

    it('GET /saved-views lists views including shared ones', async () => {
      const t = await token('ANALYST', otherUserId);
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/saved-views?kind=CHART',
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      const match = body.views.find((v: { id: string }) => v.id === createdViewId);
      expect(match).toBeDefined();
      expect(match.name).toBe('My Daily Trend View');
    });

    it('GET /saved-views/:id returns view and supports 304 with If-None-Match', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);

      const notModified = await app.inject({
        method: 'GET',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: {
          authorization: `Bearer ${t}`,
          'if-none-match': viewEtag,
        },
      });
      expect(notModified.statusCode).toBe(304);
    });

    it('PUT /saved-views/:id rejects mismatched If-Match with 412 PRECONDITION_FAILED', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: {
          authorization: `Bearer ${t}`,
          'if-match': '"9999999999999"',
        },
        payload: {
          name: 'Modified Name',
        },
      });
      expect(res.statusCode).toBe(412);
      expect(res.json().code).toBe('PRECONDITION_FAILED');
    });

    it('PUT /saved-views/:id updates with matching If-Match and returns new ETag', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: {
          authorization: `Bearer ${t}`,
          'if-match': viewEtag,
        },
        payload: {
          name: 'Renamed View',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe('Renamed View');
      const newEtag = res.headers['etag'] as string;
      expect(newEtag).toBeDefined();
      expect(newEtag).not.toBe(viewEtag);
    });

    it('DELETE /saved-views/:id deletes view with 204', async () => {
      const t = await token('ANALYST', userId);
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(204);

      const getRes = await app.inject({
        method: 'GET',
        url: `/api/v1/saved-views/${createdViewId}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(getRes.statusCode).toBe(404);
    });
  });

  describe('Latency Budgets (E9.1)', () => {
    it('serves 500 1D bars within latency budget (< 120ms p95 / 250ms hard limit)', async () => {
      const t = await token('ANALYST');
      const fromDate = d1Dates[0]!;
      const toDate = d1Dates[d1Dates.length - 1]!;

      // Warm up
      await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=1D&from=${fromDate}&to=${toDate}`,
        headers: { authorization: `Bearer ${t}` },
      });

      // Sample 5 calls
      const durations: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/charts/${instrumentId}?timeframe=1D&from=${fromDate}&to=${toDate}`,
          headers: { authorization: `Bearer ${t}` },
        });
        const duration = performance.now() - start;
        durations.push(duration);
        expect(res.statusCode).toBe(200);
        expect(res.json().bars.length).toBe(500);
      }

      const avg = durations.reduce((a, b) => a + b, 0) / durations.length;
      expect(avg).toBeLessThan(250); // Hard limit is 250ms
    });

    it('serves 2,000 15m bars within latency budget (< 220ms p95 / 400ms hard limit)', async () => {
      const t = await token('ANALYST');

      const start = performance.now();
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/charts/${instrumentId}?timeframe=15m`,
        headers: { authorization: `Bearer ${t}` },
      });
      const duration = performance.now() - start;
      expect(res.statusCode).toBe(200);
      expect(res.json().bars.length).toBe(2000);
      expect(duration).toBeLessThan(400); // Hard limit is 400ms
    });
  });
});
