import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { HEAD_MIGRATION_VERSION, RevocationSet } from '@tradesoft/db';
import type { ApiDeps } from '../src/platform.ts';
import { buildApp } from '../src/app.ts';

function createMockDeps(
  overrides: {
    dbFails?: boolean;
    schemaVersion?: number;
    watermarkLag?: number;
    revocationPollAge?: number;
  } = {},
) {
  const revocations = new RevocationSet();
  if (overrides.revocationPollAge !== undefined) {
    revocations.lastPollAt = new Date(Date.now() - overrides.revocationPollAge * 1000);
  } else {
    revocations.lastPollAt = new Date();
  }

  const queryMock = async (sql: string | { text: string }) => {
    if (overrides.dbFails) {
      throw new Error('Connection refused (database stopped)');
    }
    const queryText = typeof sql === 'string' ? sql : sql.text;
    if (queryText.includes('SELECT 1')) {
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    }
    if (queryText.includes('ops.schema_migration')) {
      return { rows: [{ head: overrides.schemaVersion ?? HEAD_MIGRATION_VERSION }], rowCount: 1 };
    }
    if (queryText.includes('scheduler.heartbeat_at')) {
      return { rows: [{ value: new Date().toISOString() }], rowCount: 1 };
    }
    if (queryText.includes('an.analytics_watermark')) {
      return { rows: [{ lag: overrides.watermarkLag ?? 120 }], rowCount: 1 };
    }
    if (queryText.includes('ops.send_email')) {
      return { rows: [{ age: 10 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const pool = {
    query: queryMock,
    connect: async () => ({
      query: queryMock,
      release: () => {},
    }),
  } as unknown as pg.Pool;

  return {
    pool,
    identity: {
      keyring: { currentKeyId: 1, verify: () => ({ sub: 'test', sid: 'test', perms: new Set<string>() }) },
      issuer: 'http://localhost:3000',
      audience: 'tradesoft-api',
      mfaKey: Buffer.alloc(32),
      mfaKeyId: 1,
      blocklist: new Set<string>(),
      revocations,
    } as unknown as ApiDeps['identity'],
    opsMetricsToken: 'secret-ops-token-12345',
    buildSha: '4f1c9ab',
    schemaHeadVersion: HEAD_MIGRATION_VERSION,
    importRoot: 'data',
  };
}

describe('Phase 14: Operational Endpoints (07 §4.5, PRG-14)', () => {
  it('GET /healthz returns 200 { status: "ok" } unconditionally', async () => {
    const deps = createMockDeps();
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /readyz returns 200 with all 8 checks green when healthy', async () => {
    const deps = createMockDeps();
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.buildSha).toBe('4f1c9ab');
    expect(body.checks.database.ok).toBe(true);
    expect(body.checks.database.severity).toBe('fatal');
    expect(body.checks.schemaVersion.ok).toBe(true);
    expect(body.checks.schemaVersion.actual).toBe(HEAD_MIGRATION_VERSION);
    expect(body.checks.migrationsPending.pending).toBe(0);
    expect(body.checks.revocationPoll.ok).toBe(true);
    expect(body.checks.schedulerHeartbeat.severity).toBe('degraded');
    expect(body.checks.pipelineLag.severity).toBe('degraded');
    expect(body.checks.mailQueue.severity).toBe('degraded');
  });

  it('PRG-14 Induced Failure 1: database stopped triggers 503 status "failed"', async () => {
    const deps = createMockDeps({ dbFails: true });
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe('failed');
    expect(body.checks.database.ok).toBe(false);
  });

  it('PRG-14 Induced Failure 2: pending migrations / schema mismatch triggers 503 status "failed"', async () => {
    const deps = createMockDeps({ schemaVersion: HEAD_MIGRATION_VERSION - 2 }); // 2 pending
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe('failed');
    expect(body.checks.schemaVersion.ok).toBe(false);
    expect(body.checks.migrationsPending.ok).toBe(false);
    expect(body.checks.migrationsPending.pending).toBe(2);
  });

  it('PRG-14 Induced Failure 3: stale pipeline watermark triggers degraded status but 200 HTTP code', async () => {
    const deps = createMockDeps({ watermarkLag: 30_000 }); // > 6h (21,600s) lag
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    // 07 §4.5: 200 when fatal checks pass, degraded status in body for monitoring
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('degraded');
    expect(body.checks.pipelineLag.ok).toBe(false);
    expect(body.checks.pipelineLag.maxLagSeconds).toBe(30_000);
    expect(body.checks.database.ok).toBe(true);
  });

  it('GET /metrics: enforces 07 §4.5 bearer token security and returns 404 when unauthorized', async () => {
    const deps = createMockDeps();
    const app = buildApp(deps);

    // 1. Missing header -> 404 (does not leak existence)
    const resNoAuth = await app.inject({
      method: 'GET',
      url: '/metrics',
    });
    expect(resNoAuth.statusCode).toBe(404);

    // 2. Invalid token -> 404
    const resBadAuth = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(resBadAuth.statusCode).toBe(404);

    // 3. Valid token -> 200 Prometheus exposition
    const resValid = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer secret-ops-token-12345' },
    });
    expect(resValid.statusCode).toBe(200);
    expect(resValid.headers['content-type']).toContain('text/plain');
    expect(resValid.headers['cache-control']).toBe('no-store');
    const text = resValid.payload;
    expect(text).toContain('tradesoft_http_requests_total');
    expect(text).toContain('tradesoft_authz_unprotected_routes 0');
  });

  it('returns 404 for unmatched non-API routes without webDistDir while keeping 401 on unknown /api/* routes', async () => {
    const app = buildApp(createMockDeps());

    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(404);
    expect(rootRes.json().code).toBe('RESOURCE_NOT_FOUND');
    expect(rootRes.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");

    const apiRes = await app.inject({ method: 'GET', url: '/api/v1/nowhere' });
    expect(apiRes.statusCode).toBe(401);
    expect(apiRes.json().code).toBe('AUTH_TOKEN_MISSING');
  });

  it('serves SPA assets, index.html fallback, and safe 404s when webDistDir is configured', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tradesoft-spa-'));
    try {
      mkdirSync(path.join(dir, 'assets'));
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>TradeSoft</body></html>');
      writeFileSync(path.join(dir, 'favicon.svg'), '<svg></svg>');
      writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log("ok");');

      const app = buildApp({ ...createMockDeps(), webDistDir: dir });

      const root = await app.inject({ method: 'GET', url: '/' });
      expect(root.statusCode).toBe(200);
      expect(root.headers['content-type']).toContain('text/html');
      expect(root.headers['cache-control']).toBe('no-cache');
      expect(root.headers['content-security-policy']).toContain("default-src 'self'");
      expect(root.payload).toContain('TradeSoft');

      const head = await app.inject({ method: 'HEAD', url: '/' });
      expect(head.statusCode).toBe(200);
      expect(head.payload).toBe('');

      const spaRoute = await app.inject({ method: 'GET', url: '/dashboard/scanners' });
      expect(spaRoute.statusCode).toBe(200);
      expect(spaRoute.payload).toContain('TradeSoft');

      const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).toContain('application/javascript');
      expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');

      const icon = await app.inject({ method: 'GET', url: '/favicon.svg' });
      expect(icon.statusCode).toBe(200);
      expect(icon.headers['content-type']).toContain('image/svg+xml');

      const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing.js' });
      expect(missingAsset.statusCode).toBe(404);
      expect(missingAsset.json().code).toBe('RESOURCE_NOT_FOUND');

      const traversal = await app.inject({ method: 'GET', url: '/%2e%2e/package.json' });
      expect(traversal.statusCode).toBe(404);
      expect(traversal.json().code).toBe('RESOURCE_NOT_FOUND');

      const postRoot = await app.inject({ method: 'POST', url: '/' });
      expect(postRoot.statusCode).toBe(404);

      const unknownApi = await app.inject({ method: 'GET', url: '/api/v1/nowhere' });
      expect(unknownApi.statusCode).toBe(401);
      expect(unknownApi.json().code).toBe('AUTH_TOKEN_MISSING');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
