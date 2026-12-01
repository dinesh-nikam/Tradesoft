import { generateKeyPairSync, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  createKeyring,
  migrate,
  RevocationSet,
  seedSystemScanners,
  signAccessToken,
  type IdentityDeps,
} from '@tradesoft/db';
import { buildApp } from '../src/app.ts';

const adminUrl = testDatabaseUrl();
const ANALYST = '018f2c4a-7b31-7c9e-9a1f-2b3c4d5e6f90';

describe.skipIf(!adminUrl)('scanner api (05 §11.8, §12.7-§12.10, Phase 12)', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let analystToken: string;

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

  async function token(role: string, sub: string = randomUUID()): Promise<string> {
    const { rows } = await pool.query<{ perms: string[] }>(
      `select array_agg(p.code) as perms
       from iam.role r
       join iam.role_permission rp on rp.role_id = r.id
       join iam.permission p on p.id = rp.permission_id
       where r.code = $1`,
      [role],
    );
    const iat = Math.floor(Date.now() / 1000);
    return signAccessToken(identity.keyring, {
      iss: identity.issuer,
      aud: identity.audience,
      sub,
      sid: randomUUID(),
      ver: 1,
      roles: [role],
      perms: rows[0]?.perms ?? [],
      iat,
      exp: iat + 900,
      jti: randomUUID(),
    });
  }

  const call = async (
    method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    auth: string,
    payload?: object,
    headers?: Record<string, string>,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        authorization: `Bearer ${auth}`,
        ...(headers ?? {}),
      },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    const c = await db.connect();
    await migrate(c);

    // Create analyst user
    await c.query(
      `insert into iam.app_user (id, email, display_name, password_hash, status)
       values ($1::uuid, 'analyst@tradesoft.local', 'Test Analyst', 'dummy', 'ACTIVE')`,
      [ANALYST],
    );
    await c.query(
      `insert into iam.user_role (user_id, role_id)
       select $1::uuid, id from iam.role where code = 'ANALYST'`,
      [ANALYST],
    );

    // Seed market group and exchange
    const { rows: exRows } = await c.query<{ id: string }>(
      `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
       values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
       returning id::text`,
    );
    const { rows: grpRows } = await c.query<{ id: string }>(
      `insert into ref.market_group (code, name, group_type, description)
       values ('NIFTY500', 'Nifty 500 Index', 'INDEX', 'Nifty 500 description')
       returning id::text`,
    );
    const { rows: instRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (symbol, name, exchange_id, instrument_type, asset_class, tick_size, lot_size, status)
       values ('INFY', 'Infosys Ltd', $1, 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE')
       returning id::text`,
      [exRows[0]!.id],
    );
    await c.query(
      `insert into ref.market_group_member (group_id, instrument_id, added_on)
       values ($1, $2, '2020-01-01')`,
      [grpRows[0]!.id, instRows[0]!.id],
    );

    // Seed system scanners
    await seedSystemScanners(c);
    await c.end();

    pool = new pg.Pool({ connectionString: db.url });
    app = buildApp({
      pool,
      identity,
    });
    await app.ready();

    analystToken = await token('ANALYST', ANALYST);
  }, 300_000);

  afterAll(async () => {
    if (app) await app.close().catch(() => {});
    if (pool) await pool.end().catch(() => {});
    if (db) await db.drop().catch(() => {});
  }, 60_000);

  it('GET /scanner-conditions returns condition registry with all 37 condition types', async () => {
    const res = await call('GET', '/scanner-conditions', analystToken);
    expect(res.statusCode).toBe(200);

    const body = JSON.parse(res.body);
    expect(body.schema).toBe('scanner-conditions/v1');
    expect(body.limits.maxNodes).toBe(25);
    expect(body.limits.maxDepth).toBe(6);
    expect(body.groups).toHaveLength(6);
    expect(body.conditions.length).toBeGreaterThanOrEqual(37);
  });

  it('POST /scanners/validate validates draft conditions and universe count', async () => {
    const res = await call('POST', '/scanners/validate', analystToken, {
      universe: { type: 'GROUP', code: 'NIFTY500' },
      timeframe: '1D',
      root: {
        op: 'AND',
        children: [
          { type: 'CLOSE_ABOVE_SMA', period: 200 },
          { type: 'RSI_BELOW', value: '30' },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.valid).toBe(true);
    expect(body.normalized?.nodeCount).toBe(3);
    expect(body.normalized?.depth).toBe(2);
  });

  it('POST, GET, PUT, CLONE, DELETE /scanners lifecycle with ETag concurrency control', async () => {
    // 1. Create Scanner
    const createRes = await call('POST', '/scanners', analystToken, {
      code: 'API_TEST_SCANNER',
      name: 'API Test Scanner',
      description: 'Scanner created via REST API',
      timeframe: '1D',
      universe: { type: 'GROUP', code: 'NIFTY500' },
      logic: 'AND',
      conditions: {
        schema: 'scanner-conditions/v1',
        root: {
          op: 'AND',
          children: [{ type: 'NEW_52W_HIGH' }],
        },
      },
    });

    expect(createRes.statusCode).toBe(201);
    expect(createRes.headers.location).toMatch(/\/api\/v1\/scanners\//);
    expect(createRes.headers.etag).toBe('"v1"');

    const created = JSON.parse(createRes.body);
    const scannerId = created.id;
    expect(created.version).toBe(1);

    // 2. GET /scanners/:id
    const getRes = await call('GET', `/scanners/${scannerId}`, analystToken);
    expect(getRes.statusCode).toBe(200);
    expect(getRes.headers.etag).toBe('"v1"');

    // 3. GET with If-None-Match -> 304 Not Modified
    const notModifiedRes = await call('GET', `/scanners/${scannerId}`, analystToken, undefined, {
      'if-none-match': '"v1"',
    });
    expect(notModifiedRes.statusCode).toBe(304);

    // 4. PUT without If-Match -> 428 PRECONDITION_REQUIRED
    const missingIfMatchRes = await call('PUT', `/scanners/${scannerId}`, analystToken, {
      name: 'Updated Name Without Header',
    });
    expect(missingIfMatchRes.statusCode).toBe(428);

    // 5. PUT with stale If-Match -> 412 PRECONDITION_FAILED
    const staleRes = await call(
      'PUT',
      `/scanners/${scannerId}`,
      analystToken,
      { name: 'Updated With Stale Header' },
      { 'if-match': '"v99"' },
    );
    expect(staleRes.statusCode).toBe(412);

    // 6. PUT with valid If-Match -> 200 with incremented version
    const updateRes = await call(
      'PUT',
      `/scanners/${scannerId}`,
      analystToken,
      { name: 'Updated Scanner Name' },
      { 'if-match': '"v1"' },
    );
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.headers.etag).toBe('"v2"');
    const updated = JSON.parse(updateRes.body);
    expect(updated.version).toBe(2);
    expect(updated.name).toBe('Updated Scanner Name');

    // 7. POST /scanners/:id/clone
    const cloneRes = await call('POST', `/scanners/${scannerId}/clone`, analystToken, {
      name: 'Cloned Scanner Copy',
    });
    expect(cloneRes.statusCode).toBe(201);
    const cloned = JSON.parse(cloneRes.body);
    expect(cloned.name).toBe('Cloned Scanner Copy');
    expect(cloned.version).toBe(1);

    // Clean up clone
    await call('DELETE', `/scanners/${cloned.id}`, analystToken);

    // 8. DELETE /scanners/:id
    const delRes = await call('DELETE', `/scanners/${scannerId}`, analystToken);
    expect(delRes.statusCode).toBe(204);

    // 9. Subsequent GET -> 404
    const getGone = await call('GET', `/scanners/${scannerId}`, analystToken);
    expect(getGone.statusCode).toBe(404);
  });

  it('POST /scanners/:id/runs, GET /scanner-runs, cancel flow', async () => {
    // 1. Get system scanner ID
    const listRes = await call('GET', '/scanners', analystToken);
    expect(listRes.statusCode).toBe(200);
    const { data: scanners } = JSON.parse(listRes.body);
    const breakoutScanner = scanners.find((s: { code: string }) => s.code === 'SYS_52W_HIGH_BREAKOUT');
    expect(breakoutScanner).toBeDefined();

    // 2. Trigger run -> 202 Accepted with Location and Retry-After
    const runRes = await call('POST', `/scanners/${breakoutScanner.id}/runs`, analystToken, {
      asOf: '2026-03-13',
    });
    expect(runRes.statusCode).toBe(202);
    expect(runRes.headers.location).toMatch(/\/api\/v1\/scanner-runs\//);
    expect(runRes.headers['retry-after']).toBe('1');

    const runBody = JSON.parse(runRes.body);
    expect(runBody.status).toBe('QUEUED');
    expect(runBody.links.self).toBe(`/api/v1/scanner-runs/${runBody.id}`);
    expect(runBody.links.results).toBe(`/api/v1/scanner-runs/${runBody.id}/results`);

    // 3. GET /scanner-runs/:id
    const getRunRes = await call('GET', `/scanner-runs/${runBody.id}`, analystToken);
    expect(getRunRes.statusCode).toBe(200);
    const fetchedRun = JSON.parse(getRunRes.body);
    expect(fetchedRun.id).toBe(runBody.id);

    // 4. Cancel run -> 200 CANCELLED
    const cancelRes = await call('POST', `/scanner-runs/${runBody.id}/cancel`, analystToken);
    expect(cancelRes.statusCode).toBe(200);
    const cancelled = JSON.parse(cancelRes.body);
    expect(cancelled.status).toBe('CANCELLED');

    // 5. GET /scanner-runs/:id/results on cancelled run -> 409 SCANNER_RUN_CANCELLED
    const resultsRes = await call('GET', `/scanner-runs/${runBody.id}/results`, analystToken);
    expect(resultsRes.statusCode).toBe(409);
    const errBody = JSON.parse(resultsRes.body);
    expect(errBody.code).toBe('SCANNER_RUN_CANCELLED');
  });
});
