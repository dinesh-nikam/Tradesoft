import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { createKeyring, migrate, RevocationSet, signAccessToken, type IdentityDeps } from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)(
  'Phase 11: RS Matrix HTTP API Integration (05 §12.6, 04 §7)',
  { timeout: 180_000 },
  () => {
    let db: ScratchDatabase;
    let pool: pg.Pool;
    let app: ReturnType<typeof buildApp>;
    let exchangeId: string;
    let userId: string;
    let baseId: string;
    let relianceId: string;
    let groupId: string;
    const asOfDate = '2026-03-13';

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
      pool = new pg.Pool({ connectionString: db.url });
      const client = await pool.connect();
      try {
        await migrate(client);
      } finally {
        client.release();
      }

      app = buildApp({
        pool,
        identity,
      });
      await app.ready();

      // 1. Create exchange
      const { rows: exRows } = await pool.query<{ id: string }>(
        `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
         returning id::text`,
      );
      exchangeId = exRows[0]!.id;

      // 2. Insert trading calendar sessions using generate_series
      await pool.query(
        `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at)
         select $1, d::date,
                extract(isodow from d) < 6 as is_trading,
                case when extract(isodow from d) < 6 then (to_char(d, 'YYYY-MM-DD') || 'T09:15:00+05:30')::timestamptz else null end,
                case when extract(isodow from d) < 6 then (to_char(d, 'YYYY-MM-DD') || 'T15:30:00+05:30')::timestamptz else null end
         from generate_series('2025-08-01'::date, '2026-03-20'::date, '1 day'::interval) d
         on conflict (exchange_id, calendar_date) do nothing`,
        [exchangeId],
      );

      // 3. Create test user
      const { rows: uRows } = await pool.query<{ id: string }>(
        `insert into iam.app_user (email, display_name, password_hash)
         values ('test@tradesoft.test', 'Test Analyst', 'hash')
         returning id::text`,
      );
      userId = uRows[0]!.id;

      // 4. Base instrument NIFTY50
      const { rows: bRows } = await pool.query<{ id: string }>(
        `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('NIFTY50', 'Nifty 50 Index', 'INDEX', 'EQUITY', $1) returning id::text`,
        [exchangeId],
      );
      baseId = bRows[0]!.id;

      // 5. Member instrument RELIANCE
      const { rows: rRows } = await pool.query<{ id: string }>(
        `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('RELIANCE', 'Reliance Industries Ltd', 'EQUITY', 'EQUITY', $1) returning id::text`,
        [exchangeId],
      );
      relianceId = rRows[0]!.id;

      // 6. Market group
      const { rows: gRows } = await pool.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type)
         values ('NIFTY50_CONSTITUENTS', 'Nifty 50 Constituents', 'INDEX') returning id::text`,
      );
      groupId = gRows[0]!.id;

      await pool.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2025-01-01')`,
        [groupId, relianceId],
      );

      // 7. Insert bars for W = 63 worked example
      const { rows: anchorRows } = await pool.query<{ anchor_date: string }>(
        `select to_char(calendar_date, 'YYYY-MM-DD') as anchor_date
           from ref.trading_calendar
          where exchange_id = $1 and is_trading_day = true and calendar_date <= $2::date
          order by calendar_date desc
          offset 63 limit 1`,
        [exchangeId, asOfDate],
      );
      const anchorDate = anchorRows[0]!.anchor_date;

      await pool.query(
        `insert into md.market_bar (
           instrument_id, timeframe, bucket_start, session_date,
           open, high, low, close, volume, turnover, quality_status
         ) values
         ($1, '1D', ($3 || 'T09:15:00+05:30')::timestamptz, $3::date, 23400.0, 23450.0, 23380.0, 23402.30, 100000, 2340230000, 'VALIDATED'),
         ($1, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, 24100.0, 24150.0, 24080.0, 24118.75, 120000, 2894250000, 'VALIDATED'),
         ($2, '1D', ($3 || 'T09:15:00+05:30')::timestamptz, $3::date, 2740.0, 2750.0, 2735.0, 2741.10, 50000, 137055000, 'VALIDATED'),
         ($2, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, 2980.0, 2995.0, 2975.0, 2987.40, 60000, 179244000, 'VALIDATED')
         on conflict (instrument_id, timeframe, bucket_start) do update set close = excluded.close`,
        [baseId, relianceId, anchorDate, asOfDate],
      );
    }, 180_000);

    afterAll(async () => {
      await app?.close();
      await pool?.end();
      await db?.drop();
    }, 60_000);

    it('requires authentication for GET /api/v1/rs/matrix', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${groupId}&baseInstrumentId=${baseId}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('requires rs:read permission for GET /api/v1/rs/matrix', async () => {
      const t = await token(); // user with zero permissions
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${groupId}&baseInstrumentId=${baseId}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(403);
    });

    it('returns 200 with worked example of 04 §7.7 for ANALYST role', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${groupId}&baseInstrumentId=${baseId}&windows=63&asOf=${asOfDate}&priceMode=ADJUSTED`,
        headers: { authorization: `Bearer ${t}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(body.group.id).toBe(groupId);
      expect(body.base.id).toBe(baseId);
      expect(body.asOfDate).toBe(asOfDate);
      expect(body.methodologyVersion).toBe('ratio-of-returns/v1');
      expect(body.priceMode).toBe('ADJUSTED');
      expect(body.memberCount).toBe(1);
      expect(body.scoredCount).toBe(1);
      expect(body.windows).toEqual([63]);

      expect(body.rows.length).toBe(1);
      const row = body.rows[0];
      expect(row.symbol).toBe('RELIANCE');
      expect(row.ranks['63']).toBe(1);
      expect(row.percentiles['63']).toBe('1.000000');
      expect(parseFloat(row.scores['63'])).toBeCloseTo(5.744, 2);
      expect(row.isLeader).toBe(false);
      expect(row.isLaggard).toBe(false);
      expect(row.insufficientHistory).toBe(false);
    });

    it('supports symbol and group code lookup', async () => {
      const t = await token('VIEWER');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=NIFTY50_CONSTITUENTS&baseInstrumentId=NIFTY50&windows=63&asOf=${asOfDate}`,
        headers: { authorization: `Bearer ${t}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.group.code).toBe('NIFTY50_CONSTITUENTS');
      expect(body.base.symbol).toBe('NIFTY50');
      expect(body.rows.length).toBe(1);
    });

    it('returns 422 RS_WINDOW_INVALID on unsupported window size', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${groupId}&baseInstrumentId=${baseId}&windows=10`,
        headers: { authorization: `Bearer ${t}` },
      });

      expect(res.statusCode).toBe(422);
      const problem = res.json();
      expect(problem.code).toBe('RS_WINDOW_INVALID');
    });

    it('returns 422 RS_PRICE_MODE_INVALID on invalid priceMode', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${groupId}&baseInstrumentId=${baseId}&priceMode=TOTAL_RETURN`,
        headers: { authorization: `Bearer ${t}` },
      });

      expect(res.statusCode).toBe(422);
      const problem = res.json();
      expect(problem.code).toBe('RS_PRICE_MODE_INVALID');
    });

    it('returns 422 RS_BASE_INVALID when base instrument is a member of the group', async () => {
      const t = await token('ANALYST');
      // Create a group containing baseId
      const { rows: grp } = await pool.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type)
         values ('GRP_WITH_BASE', 'Group with Base', 'CUSTOM') returning id::text`,
      );
      const gId = grp[0]!.id;
      await pool.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2025-01-01')`,
        [gId, baseId],
      );

      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/rs/matrix?groupId=${gId}&baseInstrumentId=${baseId}`,
        headers: { authorization: `Bearer ${t}` },
      });

      expect(res.statusCode).toBe(422);
      const problem = res.json();
      expect(problem.code).toBe('RS_BASE_INVALID');
    });

    it('POST /api/v1/rs/compute triggers recomputation', async () => {
      const t = await token('ADMIN');
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/rs/compute',
        headers: { authorization: `Bearer ${t}` },
        payload: {
          groupId,
          baseInstrumentId: baseId,
          asOfDate,
          windows: [63],
          priceMode: 'ADJUSTED',
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.memberCount).toBe(1);
      expect(body.snapshotIds['63']).toBeDefined();
    });
  },
);
