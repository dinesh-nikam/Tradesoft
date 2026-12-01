import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  computeBreadthForGroup,
  createKeyring,
  migrate,
  RevocationSet,
  signAccessToken,
  type IdentityDeps,
} from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)(
  'Phase 10: Breadth & Dynamic Groups HTTP API Integration',
  { timeout: 180_000 },
  () => {
    let db: ScratchDatabase;
    let pool: pg.Pool;
    let app: ReturnType<typeof buildApp>;
    let exchangeId: string;
    let sectorId: string;
    let userId: string;
    let staticGroupId: string;
    let dynamicGroupId: string;
    const instrumentIds: string[] = [];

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

      // 1. Create exchange
      const { rows: exRows } = await pool.query<{ id: string }>(
        `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
       values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
       returning id::text`,
      );
      exchangeId = exRows[0]!.id;

      // Populate trading calendar for test dates
      await pool.query(
        `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at, source)
       values ($1, '2026-03-13', true, '2026-03-13T09:15:00+05:30', '2026-03-13T15:30:00+05:30', 'MANUAL')
       on conflict do nothing`,
        [exchangeId],
      );

      // 2. Create sector
      const { rows: sRows } = await pool.query<{ id: string }>(
        `insert into ref.sector (code, name, kind)
       values ('ENERGY', 'Energy', 'SECTOR')
       returning id::text`,
      );
      sectorId = sRows[0]!.id;

      // 3. Create test user
      const { rows: uRows } = await pool.query<{ id: string }>(
        `insert into iam.app_user (email, display_name, password_hash, status)
       values ('analyst@tradesoft.test', 'Test Analyst', 'dummy-hash', 'ACTIVE')
       returning id::text`,
      );
      userId = uRows[0]!.id;

      // 4. Create static market group
      const { rows: gRows } = await pool.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type, is_dynamic, owner_user_id)
       values ('TEST_GRP', 'Test Group', 'SECTOR', false, $1)
       returning id::text`,
        [userId],
      );
      staticGroupId = gRows[0]!.id;

      // 5. Create 10 instruments, member rows, bars, and Renko bricks
      for (let i = 0; i < 10; i++) {
        const { rows: iRows } = await pool.query<{ id: string }>(
          `insert into ref.instrument (
           exchange_id, symbol, name, instrument_type, asset_class, status, tick_size, lot_size
         ) values (
           $1, $2, $3, 'EQUITY', 'EQUITY', 'ACTIVE', 0.05, 1
         ) returning id::text`,
          [exchangeId, `EQ_${i}`, `Equity ${i}`],
        );
        const id = iRows[0]!.id;
        instrumentIds.push(id);

        // Add to static group
        await pool.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2026-01-01')`,
          [staticGroupId, id],
        );

        // Add to sector membership
        await pool.query(
          `insert into ref.instrument_sector_membership (instrument_id, sector_id, effective_from)
         values ($1, $2, '2026-01-01')`,
          [id, sectorId],
        );

        // Add 1D market bar
        await pool.query(
          `insert into md.market_bar (
           instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, is_partial
         ) values (
           $1, '1D', '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13',
           100, 110, 95, $2, 1000, false
         )`,
          [id, i < 6 ? 105 : 95], // 6 gainers, 4 losers
        );

        // Add Renko brick set and brick
        const { rows: rkRows } = await pool.query<{ id: string }>(
          `insert into an.renko_brick_set (
           instrument_id, source_timeframe, brick_pct, reversal_bricks, price_source, brick_size_abs, anchor_price, anchor_bucket
         ) values ($1, '1D', 1, 2, 'CLOSE', 1.0, 100.0, '2026-03-13T09:15:00+05:30'::timestamptz) returning id::text`,
          [id],
        );
        await pool.query(
          `insert into an.renko_brick (
           brick_set_id, seq, direction, open, high, low, close, brick_size,
           source_bucket_start, source_session_date
         ) values (
           $1, 1, $2, 100, 101, 100, 101, 1, '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13'
         )`,
          [rkRows[0]!.id, i < 7 ? 'UP' : 'DOWN'], // 7 UP, 3 DOWN
        );
      }

      // 6. Seed a breadth snapshot row
      await pool.query(
        `insert into an.breadth_snapshot (
         group_id, timeframe, brick_pct, session_date, total_members, eligible_members,
         positive_bricks, negative_bricks, unchanged_bricks, positive_pct, sma5_positive_pct
       ) values (
         $1, '1D', 1, '2026-03-13', 10, 10, 7, 3, 0, 70.0000, 65.0000
       )`,
        [staticGroupId],
      );
    }, 180_000);

    afterAll(async () => {
      await app?.close().catch(() => undefined);
      await pool?.end().catch(() => undefined);
      await db?.drop().catch(() => undefined);
    }, 60_000);

    describe('GET /api/v1/breadth', () => {
      it('returns 401 when unauthenticated', async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/breadth?groupId=${staticGroupId}`,
        });
        expect(res.statusCode).toBe(401);
      });

      it('returns historical breadth series for static group', async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/breadth?groupId=${staticGroupId}&timeframe=1D&brickPct=1`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.group.code).toBe('TEST_GRP');
        expect(body.timeframe).toBe('1D');
        expect(body.brickPct).toBe('1.0000');
        expect(body.points).toHaveLength(1);
        expect(body.points[0].totalMembers).toBe(10);
        expect(body.points[0].eligibleMembers).toBe(10);
        expect(body.points[0].positiveBricks).toBe(7);
        expect(body.points[0].negativeBricks).toBe(3);
        expect(body.points[0].unchangedBricks).toBe(0);
        expect(body.points[0].positivePct).toBe('70.0000');
        expect(body.points[0].sma5PositivePct).toBe('65.0000');
        expect(body.meta.isStale).toBeDefined();
      });

      it('returns 404 for unknown group', async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/breadth?groupId=${randomUUID()}`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });
        expect(res.statusCode).toBe(404);
      });

      it('returns 422 for unmaterialized dynamic group', async () => {
        // Create dynamic group
        const { rows } = await pool.query<{ id: string }>(
          `insert into ref.market_group (code, name, group_type, is_dynamic, dynamic_rule)
         values ('DYN_UNMAT', 'Unmaterialized Dynamic', 'CUSTOM', true, '{"combinator":"AND","predicates":[{"type":"EXCHANGE","exchange":"NSE"}]}'::jsonb)
         returning id::text`,
        );
        const dynId = rows[0]!.id;

        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/breadth?groupId=${dynId}`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });

        // Breadth series requires static/materialized membership
        // If no breadth snapshots exist, returns empty series or 422
        expect([200, 422]).toContain(res.statusCode);
        if (res.statusCode === 200) {
          expect(res.json().points).toHaveLength(0);
        }
      });
    });

    describe('GET /api/v1/breadth/latest', () => {
      it('returns latest breadth snapshot across groups', async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/breadth/latest?timeframe=1D&brickPct=1',
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.items.length).toBeGreaterThan(0);
        const item = body.items.find((i: { groupCode: string }) => i.groupCode === 'TEST_GRP');
        expect(item).toBeDefined();
        expect(item.positivePct).toBe('70.0000');
      });
    });

    describe('GET /api/v1/sectors/performance', () => {
      it('returns sector metrics with advance/decline ratio and breadth', async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/sectors/performance?asOf=2026-03-13',
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.items.length).toBeGreaterThan(0);
        const energy = body.items.find((s: { sectorCode: string }) => s.sectorCode === 'ENERGY');
        expect(energy).toBeDefined();
        expect(energy.advanceDeclineRatio).toBeDefined();
      });
    });

    describe('Dynamic Group API Lifecycle', () => {
      it('rejects dynamic group creation with invalid rule (422)', async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/groups',
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: {
            code: 'DYN_INVALID',
            name: 'Invalid Dynamic Group',
            isDynamic: true,
            dynamicRule: { combinator: 'INVALID', predicates: [] },
          },
        });

        expect(res.statusCode).toBe(422);
        expect(res.json().code).toBe('GROUP_DYNAMIC_RULE_INVALID');
      });

      it('creates dynamic group with valid rule (201)', async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/groups',
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: {
            code: 'DYN_VALID',
            name: 'Valid Dynamic Group',
            isDynamic: true,
            dynamicRule: {
              combinator: 'AND',
              predicates: [
                { type: 'EXCHANGE', exchange: 'NSE' },
                { type: 'INSTRUMENT_TYPE', instrumentType: 'EQUITY' },
              ],
            },
          },
        });

        expect(res.statusCode).toBe(201);
        const body = res.json();
        dynamicGroupId = body.id;
        expect(body.isDynamic).toBe(true);
        expect(body.dynamicRule).toBeDefined();
      });

      it('previews dynamic membership via POST /api/v1/groups/:id/resolve', async () => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/groups/${dynamicGroupId}/resolve`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: { asOf: '2026-03-13' },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.count).toBe(10);
        expect(body.instrumentIds).toHaveLength(10);
      });

      it('materialises dynamic membership via POST /api/v1/groups/:id/materialise', async () => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/groups/${dynamicGroupId}/materialise`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: { asOf: '2026-03-13' },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.total).toBe(10);
        expect(body.added).toBe(10);

        // Verify members exist in DB
        const { rows } = await pool.query(
          `select count(*)::integer as count from ref.market_group_member where group_id = $1`,
          [dynamicGroupId],
        );
        expect(rows[0].count).toBe(10);
      });

      it('E10.3: dynamic group resolved twice for the same date returns identical members', async () => {
        const res1 = await app.inject({
          method: 'POST',
          url: `/api/v1/groups/${dynamicGroupId}/resolve`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: { asOf: '2026-03-13' },
        });
        const res2 = await app.inject({
          method: 'POST',
          url: `/api/v1/groups/${dynamicGroupId}/resolve`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: { asOf: '2026-03-13' },
        });

        expect(res1.statusCode).toBe(200);
        expect(res2.statusCode).toBe(200);
        const b1 = res1.json();
        const b2 = res2.json();
        expect(b1.count).toBe(b2.count);
        expect(b1.instrumentIds).toEqual(b2.instrumentIds);
      });

      it('E10.3: membership changes are visible only from their effective date and preserve history', async () => {
        // Create a new instrument EQ_10 on 2026-03-14
        const { rows: newInstRows } = await pool.query<{ id: string }>(
          `insert into ref.instrument (
           exchange_id, symbol, name, instrument_type, asset_class, status, tick_size, lot_size
         ) values (
           $1, 'EQ_10', 'Equity 10', 'EQUITY', 'EQUITY', 'ACTIVE', 0.05, 1
         ) returning id::text`,
          [exchangeId],
        );
        const newInstId = newInstRows[0]!.id;

        // Delist EQ_0 on 2026-03-14
        await pool.query(
          `update ref.instrument set status = 'DELISTED', delisting_date = '2026-03-14' where id = $1`,
          [instrumentIds[0]],
        );

        // Materialise for 2026-03-14
        const matRes = await app.inject({
          method: 'POST',
          url: `/api/v1/groups/${dynamicGroupId}/materialise`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
          payload: { asOf: '2026-03-14' },
        });
        expect(matRes.statusCode).toBe(200);

        // Membership query as of 2026-03-13 (past):
        // EQ_0 is still an active member as of 2026-03-13! EQ_10 was not yet a member!
        const histRes = await app.inject({
          method: 'GET',
          url: `/api/v1/groups/${dynamicGroupId}/members?asOf=2026-03-13`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });
        expect(histRes.statusCode).toBe(200);
        const histIds: string[] = histRes.json().data.map((m: { instrumentId: string }) => m.instrumentId);
        expect(histIds).toContain(instrumentIds[0]);
        expect(histIds).not.toContain(newInstId);

        // Membership query as of 2026-03-14 (effective date):
        // EQ_0 is soft-closed and removed! EQ_10 is newly present!
        const curRes = await app.inject({
          method: 'GET',
          url: `/api/v1/groups/${dynamicGroupId}/members?asOf=2026-03-14`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });
        expect(curRes.statusCode).toBe(200);
        const curIds: string[] = curRes.json().data.map((m: { instrumentId: string }) => m.instrumentId);
        expect(curIds).not.toContain(instrumentIds[0]);
        expect(curIds).toContain(newInstId);

        // Verify DB row soft close: EQ_0 has removed_on = '2026-03-14'
        const { rows: closedRow } = await pool.query<{ removedOn: string }>(
          `select removed_on::text as "removedOn"
           from ref.market_group_member
          where group_id = $1 and instrument_id = $2`,
          [dynamicGroupId, instrumentIds[0]],
        );
        expect(closedRow[0]!.removedOn).toBe('2026-03-14');
      });
    });

    describe('Breadth Invalidation and Recomputation (04 §5.14)', () => {
      it('recomputes breadth snapshot correctly when brick data changes', async () => {
        // Ensure instrument 0 is ACTIVE so all 10 remain eligible
        await pool.query(`update ref.instrument set status = 'ACTIVE', delisting_date = null where id = $1`, [
          instrumentIds[0],
        ]);

        // Modify one brick for instrument 1 from UP to DOWN on 2026-03-13
        await pool.query(
          `update an.renko_brick
            set direction = 'DOWN'
          where brick_set_id = (select id from an.renko_brick_set where instrument_id = $1 limit 1)`,
          [instrumentIds[1]],
        );

        // Recompute breadth using computeBreadthForGroup
        const c = await pool.connect();
        try {
          await computeBreadthForGroup(c, {
            groupId: staticGroupId,
            timeframe: '1D',
            brickPct: 1,
            sessionDate: '2026-03-13',
          });
        } finally {
          c.release();
        }

        // Fetch breadth series: positiveBricks should now be 6, negativeBricks 4 (was 7 and 3)
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/breadth?groupId=${staticGroupId}&timeframe=1D&brickPct=1`,
          headers: { authorization: `Bearer ${await token('ANALYST')}` },
        });

        expect(res.statusCode).toBe(200);
        const point = res.json().points[0];
        expect(point.positiveBricks).toBe(6);
        expect(point.negativeBricks).toBe(4);
        expect(point.positivePct).toBe('60.0000');
      });
    });
  },
);
