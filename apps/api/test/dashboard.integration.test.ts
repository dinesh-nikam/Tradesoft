import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { createKeyring, migrate, RevocationSet, signAccessToken, type IdentityDeps } from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)(
  'Phase 13: Dashboard Endpoints HTTP API Integration (05 §11.9, §12.15, §12.16)',
  { timeout: 180_000 },
  () => {
    let db: ScratchDatabase;
    let pool: pg.Pool;
    let app: ReturnType<typeof buildApp>;
    let exchangeId: string;
    let userId: string;
    const sessionDate = '2026-03-13';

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
      const c = await db.connect();
      await migrate(c);
      await c.end();

      pool = new pg.Pool({ connectionString: db.url });
      app = buildApp({
        pool,
        identity,
      });
      await app.ready();

      // Seed Exchange
      const { rows: exRows } = await pool.query<{ id: string }>(
        `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
         returning id::text`,
      );
      exchangeId = exRows[0]!.id;
      // market_bar rejects bars on dates that are not trading days of their exchange.
      await pool.query(
        `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at)
         values ($1, $2::date, true, ($2 || 'T09:15:00+05:30')::timestamptz, ($2 || 'T15:30:00+05:30')::timestamptz)`,
        [exchangeId, sessionDate],
      );

      // Seed App User
      const { rows: uRows } = await pool.query<{ id: string }>(
        `insert into iam.app_user (email, display_name, password_hash, status)
         values ('dashboard-analyst@test.local', 'Dashboard Analyst', 'hash', 'ACTIVE')
         returning id::text`,
      );
      userId = uRows[0]!.id;

      // Seed Benchmark Instrument
      const { rows: benchRows } = await pool.query<{ id: string }>(
        `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id, status)
         values ('NIFTY50', 'Nifty 50 Index', 'INDEX', 'EQUITY', $1, 'ACTIVE')
         returning id::text`,
        [exchangeId],
      );
      const benchmarkId = benchRows[0]!.id;

      // Seed Equity Instrument
      const { rows: eqRows } = await pool.query<{ id: string }>(
        `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id, status)
         values ('INFY', 'Infosys Ltd', 'EQUITY', 'EQUITY', $1, 'ACTIVE')
         returning id::text`,
        [exchangeId],
      );
      const eqId = eqRows[0]!.id;

      // Seed Daily Snapshots
      await pool.query(
        `insert into md.instrument_daily_snapshot (
           instrument_id, session_date, open, high, low, close, prev_close, change_pct, volume, turnover, computed_at
         ) values
           ($1, $3::date, 22500, 22500, 22500, 22500, 22400, 0.4464, 1000000, 10000000, now()),
           ($2, $3::date, 1500, 1500, 1500, 1500, 1450, 3.4483, 2000000, 3000000, now())`,
        [benchmarkId, eqId, sessionDate],
      );

      // Seed Market Bar for completeness check
      await pool.query(
        `insert into md.market_bar (
           instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, turnover, quality_status, is_partial
         ) values
           ($1, '1D', ($2 || 'T09:15:00+05:30')::timestamptz, $2::date, 22400, 22550, 22380, 22500, 1000000, 10000000, 'VALIDATED', false)`,
        [benchmarkId, sessionDate],
      );
    }, 180_000);

    afterAll(async () => {
      await app?.close();
      await pool?.end();
      await db?.drop();
    }, 60_000);

    it('rejects unauthenticated GET /api/v1/dashboard with 401', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/dashboard',
      });
      expect(res.statusCode).toBe(401);
    });

    it('rejects principal lacking dashboard:read with 403', async () => {
      // Role VIEWER does not have dashboard:read by default unless granted
      const t = await token(); // no role => 0 permissions
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/dashboard',
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(403);
    });

    it('allows analyst with dashboard:read to query GET /api/v1/dashboard', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/dashboard?exchange=NSE&asOfDate=${sessionDate}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);

      const body = res.json();
      expect(body.asOfDate).toBe(sessionDate);
      expect(body.exchange).toBe('NSE');
      expect(body.benchmarks).toBeDefined();
      expect(body.topGainers).toBeDefined();
      expect(body.topLosers).toBeDefined();
    });

    it('returns GET /api/v1/dashboard/freshness with 200', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/dashboard/freshness',
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);

      const body = res.json();
      expect(body.asOf).toBeDefined();
      expect(Array.isArray(body.freshness)).toBe(true);
    });

    it('returns GET /api/v1/market/quotes filterable by exchange', async () => {
      const t = await token('ANALYST');
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/market/quotes?exchange=NSE&asOfDate=${sessionDate}`,
        headers: { authorization: `Bearer ${t}` },
      });
      expect(res.statusCode).toBe(200);

      const body = res.json();
      expect(body.asOfDate).toBe(sessionDate);
      expect(Array.isArray(body.items)).toBe(true);
    });
  },
);
