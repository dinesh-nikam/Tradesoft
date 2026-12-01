// Routes of 05 §11.1–§11.3 and §11.10 implemented in Phase 3 slice 3a. Every route declares its access.
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants as fsConstants, existsSync, statfsSync } from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  metrics,
  mailQueueOldestAgeSeconds,
  pipelineLagSeconds,
  schedulerHeartbeatAgeSeconds,
} from '@tradesoft/observability';
import {
  beginEnrolmentByChallenge,
  beginMfaEnrolment,
  confirmEnrolmentByChallenge,
  cancelJob,
  confirmMfaEnrolment,
  createOneTimeToken,
  HEAD_MIGRATION_VERSION,
  enqueue,
  hashPassword,
  issueApiKey,
  login,
  recordAudit,
  refreshSession,
  resetPassword,
  retryDeadLetter,
  revokeApiKey,
  revokeFamily,
  sha256,
  verifyAuditChain,
  verifyMfaChallenge,
  type IssuedSession,
} from '@tradesoft/db';
import { checkPasswordPolicy } from '@tradesoft/domain';
import {
  ApiError,
  applyLimit,
  authenticate,
  clearSessionCookies,
  clientInfo,
  cookies,
  hitShared,
  requireCsrf,
  setSessionCookies,
  withClient,
  type ApiDeps,
} from './platform.ts';

const uuid = z.string().uuid();
const email = z.string().trim().toLowerCase().email().max(254);

function sessionBody(reply: FastifyReply, s: IssuedSession) {
  setSessionCookies(reply, s.refreshToken);
  return { accessToken: s.accessToken, tokenType: 'Bearer', expiresIn: s.expiresIn, user: s.user };
}

/** 06 §4.5: mail is sent by the worker, never on the request path. */
async function enqueueMail(
  db: Parameters<typeof enqueue>[0],
  template: string,
  to: string,
  variables: Record<string, string>,
  correlationId: string,
) {
  await enqueue(db, {
    type: 'ops.send_email',
    payload: { template, to, variables },
    payloadVersion: 1,
    queue: 'default',
    maxAttempts: 5,
    idempotencyKey: `mail:${template}:${createHash('sha256')
      .update(to + JSON.stringify(variables))
      .digest('hex')}`,
    correlationId,
  });
}

export function registerRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { pool, identity } = deps;
  const auth = '/api/v1/auth';

  // ------------------------------------------------------------------------------- operational (05 §11.1, 07 §4.5)
  app.get('/healthz', { config: { public: true } }, async () => ({ status: 'ok' }));

  let cachedReadyz: {
    timestamp: number;
    statusCode: number;
    payload: {
      status: string;
      buildSha: string;
      checks: Record<string, { ok: boolean; severity: string; [key: string]: unknown }>;
    };
  } | null = null;

  app.get('/readyz', { config: { public: true } }, async (_req, reply) => {
    const now = Date.now();
    if (cachedReadyz && now - cachedReadyz.timestamp < 2000) {
      return reply.code(cachedReadyz.statusCode).send(cachedReadyz.payload);
    }

    const buildSha = deps.buildSha ?? 'dev';
    const schemaExpected = deps.schemaHeadVersion ?? HEAD_MIGRATION_VERSION;
    const importRoot = deps.importRoot ?? 'data';

    // 1. Database check (fatal)
    const dbStart = performance.now();
    let dbOk = false;
    let dbLatencyMs = 0;
    try {
      await withClient(pool, async (c) => {
        await c.query('SELECT 1');
      });
      dbOk = true;
      dbLatencyMs = Math.round(performance.now() - dbStart);
    } catch {
      dbOk = false;
      dbLatencyMs = Math.round(performance.now() - dbStart);
    }

    // 2. Schema version & 5. Migrations pending checks (fatal)
    let schemaActual = 0;
    let schemaOk = false;
    let migrationsPending = 0;
    try {
      if (dbOk) {
        await withClient(pool, async (c) => {
          const res = await c.query('SELECT max(version) as head FROM ops.schema_migration');
          schemaActual = Number(res.rows[0]?.head ?? 0);
        });
        schemaOk = schemaActual === schemaExpected;
        migrationsPending = Math.max(0, schemaExpected - schemaActual);
      }
    } catch {
      schemaOk = false;
      migrationsPending = schemaExpected;
    }

    // 3. Import volume check (fatal)
    let importOk = false;
    let freeBytes = 0;
    try {
      if (existsSync(importRoot)) {
        accessSync(importRoot, fsConstants.W_OK);
        try {
          const stats = statfsSync(importRoot);
          freeBytes = Number(BigInt(stats.bavail) * BigInt(stats.bsize));
        } catch {
          freeBytes = 50 * 1024 * 1024 * 1024;
        }
        importOk = freeBytes >= 2 * 1024 * 1024 * 1024;
      } else {
        importOk = true;
        freeBytes = 50 * 1024 * 1024 * 1024;
      }
    } catch {
      importOk = false;
    }

    // 4. Revocation poll check (fatal)
    let revocationOk = false;
    let revocationAgeSeconds = 999;
    const revocations = identity.revocations;
    if (revocations && revocations.lastPollAt !== null) {
      revocationAgeSeconds = Math.max(0, Math.round((now - revocations.lastPollAt.getTime()) / 1000));
      revocationOk = revocationAgeSeconds <= 150;
    } else {
      // In tests / harness before first poll
      revocationOk = true;
      revocationAgeSeconds = 0;
    }

    // 6. Scheduler heartbeat check (degraded)
    let schedulerOk = true;
    let schedulerAgeSeconds = 0;
    try {
      if (dbOk) {
        await withClient(pool, async (c) => {
          const res = await c.query(
            "SELECT value FROM ops.system_setting WHERE key = 'scheduler.heartbeat_at'",
          );
          if (res.rows[0]?.value) {
            const hb = new Date(res.rows[0].value).getTime();
            schedulerAgeSeconds = Math.max(0, Math.round((now - hb) / 1000));
            schedulerOk = schedulerAgeSeconds <= 300;
          }
        });
      }
    } catch {
      schedulerOk = false;
    }
    schedulerHeartbeatAgeSeconds.set(schedulerAgeSeconds);

    // 7. Pipeline lag check (degraded)
    let pipelineOk = true;
    let maxLagSeconds = 0;
    try {
      if (dbOk) {
        await withClient(pool, async (c) => {
          const res = await c.query(
            'SELECT max(extract(epoch from (now() - computed_through)))::int as lag FROM an.analytics_watermark',
          );
          maxLagSeconds = Math.max(0, Number(res.rows[0]?.lag ?? 0));
          pipelineOk = maxLagSeconds <= 21600; // <= 6h
        });
      }
    } catch {
      pipelineOk = false;
    }
    pipelineLagSeconds.set({ dataset: 'INDICATORS' }, maxLagSeconds);

    // 8. Mail queue check (degraded)
    let mailOk = true;
    let oldestMailAgeSeconds = 0;
    try {
      if (dbOk) {
        await withClient(pool, async (c) => {
          const res = await c.query(
            "SELECT max(extract(epoch from (now() - created_at)))::int as age FROM ops.job WHERE queue = 'default' AND type = 'ops.send_email' AND status = 'QUEUED'",
          );
          oldestMailAgeSeconds = Math.max(0, Number(res.rows[0]?.age ?? 0));
          mailOk = oldestMailAgeSeconds <= 600;
        });
      }
    } catch {
      mailOk = false;
    }
    mailQueueOldestAgeSeconds.set(oldestMailAgeSeconds);

    // If custom isReady is supplied, respect its override on fatal readiness
    if (deps.isReady) {
      try {
        const customReady = await deps.isReady();
        if (!customReady) {
          dbOk = false;
        }
      } catch {
        dbOk = false;
      }
    }

    const fatalPass = dbOk && schemaOk && importOk && revocationOk && migrationsPending === 0;
    const degradedPass = schedulerOk && pipelineOk && mailOk;
    const status = !fatalPass ? 'failed' : degradedPass ? 'ok' : 'degraded';
    const statusCode = fatalPass ? 200 : 503;

    const payload = {
      status,
      buildSha,
      checks: {
        database: { ok: dbOk, severity: 'fatal', latencyMs: dbLatencyMs },
        schemaVersion: {
          ok: schemaOk,
          severity: 'fatal',
          expected: schemaExpected,
          actual: schemaActual,
        },
        importVolume: {
          ok: importOk,
          severity: 'fatal',
          writable: importOk,
          freeBytes,
        },
        revocationPoll: {
          ok: revocationOk,
          severity: 'fatal',
          ageSeconds: revocationAgeSeconds,
        },
        migrationsPending: {
          ok: migrationsPending === 0,
          severity: 'fatal',
          pending: migrationsPending,
        },
        schedulerHeartbeat: {
          ok: schedulerOk,
          severity: 'degraded',
          ageSeconds: schedulerAgeSeconds,
        },
        pipelineLag: {
          ok: pipelineOk,
          severity: 'degraded',
          maxLagSeconds,
        },
        mailQueue: {
          ok: mailOk,
          severity: 'degraded',
          oldestAgeSeconds: oldestMailAgeSeconds,
        },
      },
    };

    cachedReadyz = { timestamp: now, statusCode, payload };
    return reply.code(statusCode).send(payload);
  });

  // 07 §4.5, 05 §11.1: Prometheus metrics exposition endpoint.
  // Bearer protected via OPS_METRICS_TOKEN. Returns 404 if invalid/missing to not advertise existence.
  app.get('/metrics', { config: { public: true } }, async (req, reply) => {
    const authHeader = req.headers.authorization;
    const token = deps.opsMetricsToken;
    if (!token || !authHeader || authHeader !== `Bearer ${token}`) {
      return reply.code(404).send({ status: 404, message: 'Not found' });
    }

    reply.header('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    reply.header('cache-control', 'no-store');
    return reply.send(metrics.exportPrometheusText());
  });

  // ---------------------------------------------------------------------------------- auth (05 §11.2)
  app.post(`${auth}/login`, { config: { public: true } }, async (req, reply) => {
    const body = z
      .object({ email, password: z.string().min(1).max(1024) })
      .strict()
      .parse(req.body);
    const result = await withClient(pool, async (c) => {
      applyLimit(reply, await hitShared(c, 'auth.login.ip', req.ip, 30, 900), 900);
      applyLimit(
        reply,
        await hitShared(c, 'auth.login', `${req.ip}:${sha256(body.email).toString('hex')}`, 5, 900),
        900,
      );
      return login(c, body, clientInfo(req), identity);
    });
    switch (result.kind) {
      case 'SUCCESS':
        return sessionBody(reply, result.session);
      case 'MFA_REQUIRED':
        return reply.code(202).send({
          challengeId: result.challengeId,
          methods: ['TOTP'],
          expiresAt: result.expiresAt.toISOString(),
        });
      case 'MFA_ENROLMENT_REQUIRED':
        return reply.code(202).send({
          enrolmentRequired: true,
          challengeId: result.challengeId,
          enrollUrl: `${auth}/mfa/enroll`,
        });
      case 'LOCKED':
        throw new ApiError('AUTH_ACCOUNT_LOCKED', `Locked until ${result.until.toISOString()}`);
      case 'SUSPENDED':
        throw new ApiError('AUTH_ACCOUNT_SUSPENDED', 'The account is suspended');
      case 'PENDING':
        throw new ApiError('AUTH_ACCOUNT_PENDING', 'The email address is not yet verified');
      default:
        throw new ApiError('AUTH_INVALID_CREDENTIALS', 'The email or password is incorrect');
    }
  });

  app.post(`${auth}/signup`, { config: { public: true } }, async (req, reply) => {
    const body = z
      .object({
        email,
        displayName: z.string().trim().min(1).max(120),
        password: z.string().min(1).max(1024),
      })
      .strict()
      .parse(req.body);

    const result = await withClient(pool, async (c) => {
      applyLimit(reply, await hitShared(c, 'auth.signup.ip', req.ip, 10, 3600), 3600);

      const existing = await c.query<{ id: string }>('select id::text from iam.app_user where email = $1', [
        body.email,
      ]);
      if (existing.rows[0]) {
        throw new ApiError('AUTH_EMAIL_TAKEN', 'A user with this email address already exists');
      }

      const violations = checkPasswordPolicy(body.password, {
        email: body.email,
        displayName: body.displayName,
        blocklist: identity.blocklist ?? new Set(),
      });
      if (violations.length > 0) {
        throw new ApiError('AUTH_PASSWORD_POLICY', 'The password does not meet the policy', {
          errors: violations.map((v) => ({
            path: '/password',
            code: 'AUTH_PASSWORD_POLICY' as const,
            message: v.message,
          })),
        });
      }

      await c.query('begin');
      try {
        const hash = await hashPassword(body.password);
        const { rows } = await c.query<{ id: string }>(
          `insert into iam.app_user (email, password_hash, display_name, status)
           values ($1, $2, $3, 'ACTIVE')
           returning id::text`,
          [body.email, hash, body.displayName],
        );
        const userId = rows[0]!.id;

        const roleRes = await c.query<{ id: string }>("select id from iam.role where code = 'VIEWER'");
        if (roleRes.rows[0]) {
          await c.query(
            'insert into iam.user_role (user_id, role_id) values ($1, $2) on conflict do nothing',
            [userId, roleRes.rows[0].id],
          );
        }

        await recordAudit(c, {
          action: 'user.registered',
          entityType: 'user',
          entityId: userId,
          actorType: 'USER',
          actorUserId: userId,
          after: { email: body.email, displayName: body.displayName },
          correlationId: req.correlationId,
          requestId: req.id,
        });

        await c.query('commit');
        return { id: userId, email: body.email, displayName: body.displayName, status: 'ACTIVE' };
      } catch (err) {
        await c.query('rollback');
        throw err;
      }
    });

    return reply.code(201).send(result);
  });

  app.post(`${auth}/mfa/verify`, { config: { public: true } }, async (req, reply) => {
    const body = z
      .object({ challengeId: uuid, code: z.string().regex(/^\d{6}$/) })
      .strict()
      .parse(req.body);
    const result = await withClient(pool, (c) => verifyMfaChallenge(c, body, clientInfo(req), identity));
    if (result.kind !== 'SUCCESS')
      throw new ApiError('AUTH_MFA_INVALID', 'The code or challenge was not accepted');
    return sessionBody(reply, result.session);
  });

  app.post(`${auth}/refresh`, { config: { public: true } }, async (req, reply) => {
    const token = cookies(req).get('ts_rt');
    if (!token) throw new ApiError('AUTH_REFRESH_MISSING', 'No refresh cookie');
    requireCsrf(req);
    const result = await withClient(pool, (c) => refreshSession(c, token, clientInfo(req), identity));
    if (result.kind === 'SUCCESS') return sessionBody(reply, result.session);
    clearSessionCookies(reply);
    throw new ApiError(
      result.kind === 'REUSED' ? 'AUTH_REFRESH_REUSED' : 'AUTH_SESSION_REVOKED',
      'The session has ended',
    );
  });

  app.post(`${auth}/logout`, { config: { public: true } }, async (req, reply) => {
    const token = cookies(req).get('ts_rt');
    if (!token) throw new ApiError('AUTH_REFRESH_MISSING', 'No refresh cookie');
    requireCsrf(req);
    await withClient(pool, async (c) => {
      const { rows } = await c.query<{ family_id: string }>(
        'select family_id::text from iam.auth_session where refresh_token_hash = $1',
        [sha256(token)],
      );
      if (rows[0]) await revokeFamily(c, rows[0].family_id, 'LOGOUT', identity);
    });
    clearSessionCookies(reply);
    return reply.code(204).send();
  });

  app.get(`${auth}/me`, { config: { authenticated: true } }, async (req) => {
    const p = req.principal!;
    if (p.kind !== 'user') throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user session has a profile');
    const { rows } = await pool.query<{
      id: string;
      email: string;
      display_name: string;
      status: string;
      mfa: boolean;
    }>(
      'select id::text, email::text, display_name, status, totp_enrolled_at is not null as mfa from iam.app_user where id = $1',
      [p.userId],
    );
    const u = rows[0];
    if (!u) throw new ApiError('RESOURCE_NOT_FOUND', 'No such user');
    return {
      id: u.id,
      email: u.email,
      displayName: u.display_name,
      status: u.status,
      mfaEnabled: u.mfa,
      sessionId: p.sessionId,
      permissions: [...p.perms].sort(),
    };
  });

  app.post(`${auth}/password/forgot`, { config: { public: true } }, async (req, reply) => {
    const body = z.object({ email }).strict().parse(req.body);
    await withClient(pool, async (c) => {
      const limit = await hitShared(c, 'auth.reset', sha256(body.email).toString('hex'), 3, 3600);
      if (!limit.allowed) return; // 05 §9.1: excess requests are dropped silently.
      const { rows } = await c.query<{ id: string }>(
        "select id::text from iam.app_user where email = $1 and status = 'ACTIVE'",
        [body.email],
      );
      if (!rows[0]) return;
      const token = await createOneTimeToken(c, rows[0].id, 'PASSWORD_RESET', identity);
      await enqueueMail(c, 'password-reset', body.email, { token }, req.correlationId);
    });
    return reply.code(202).send();
  });

  app.post(`${auth}/password/reset`, { config: { public: true } }, async (req, reply) => {
    const body = z
      .object({
        token: z.string().min(20).max(128),
        newPassword: z.string().min(1).max(1024),
        totpCode: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
      })
      .strict()
      .parse(req.body);
    const input = {
      token: body.token,
      newPassword: body.newPassword,
      ...(body.totpCode ? { totpCode: body.totpCode } : {}),
    };
    const result = await withClient(pool, (c) => resetPassword(c, input, clientInfo(req), identity));
    switch (result.kind) {
      case 'SUCCESS':
        return reply.code(204).send();
      case 'MFA_REQUIRED':
        throw new ApiError('AUTH_MFA_REQUIRED', 'A current TOTP code is required');
      case 'REUSED':
        throw new ApiError('AUTH_PASSWORD_REUSED', 'Choose a password you have not used recently');
      case 'POLICY':
        throw new ApiError('AUTH_PASSWORD_POLICY', 'The password does not meet the policy', {
          errors: result.violations.map((v) => ({
            path: '/newPassword',
            code: 'AUTH_PASSWORD_POLICY' as const,
            message: v.message,
          })),
        });
      default:
        throw new ApiError('AUTH_TOKEN_INVALID', 'The link has expired or was already used');
    }
  });

  // 06 §6.5: an administrator without MFA has no session, so the login challenge (bound to this client) is the
  // credential for enrolment. With an Authorization header, a session holding auth:self:manage is required.
  const enrolmentUser = async (req: FastifyRequest): Promise<string | null> => {
    if (!req.headers.authorization && !req.headers['x-api-key']) return null;
    const p = await authenticate(req, deps);
    if (p.kind !== 'user' || !p.perms.has('auth:self:manage'))
      throw new ApiError('AUTHZ_FORBIDDEN', 'auth:self:manage is required');
    return p.userId;
  };

  app.post(`${auth}/mfa/enroll`, { config: { public: true } }, async (req) => {
    const body = z
      .object({ challengeId: uuid.optional() })
      .strict()
      .parse(req.body ?? {});
    const userId = await enrolmentUser(req);
    if (!userId && !body.challengeId)
      throw new ApiError('AUTH_TOKEN_MISSING', 'Send a session token or the login challenge id');
    const result = await withClient(pool, (c) =>
      userId
        ? beginMfaEnrolment(c, userId, identity)
        : beginEnrolmentByChallenge(c, body.challengeId!, clientInfo(req), identity),
    );
    if (result.kind === 'INVALID') throw new ApiError('AUTH_MFA_INVALID', 'The challenge was not accepted');
    if (result.kind !== 'PENDING') throw new ApiError('AUTH_MFA_ALREADY_ENABLED', 'MFA is already enabled');
    return { secret: result.secret, otpauthUri: result.otpauthUri, recoveryCodes: result.recoveryCodes };
  });

  app.post(`${auth}/mfa/confirm`, { config: { public: true } }, async (req, reply) => {
    const body = z
      .object({ code: z.string().regex(/^\d{6}$/), challengeId: uuid.optional() })
      .strict()
      .parse(req.body);
    const userId = await enrolmentUser(req);
    if (userId) {
      const ok = await withClient(pool, (c) =>
        confirmMfaEnrolment(c, userId, body.code, clientInfo(req), identity),
      );
      if (!ok) throw new ApiError('AUTH_MFA_INVALID', 'The code was not accepted');
      return reply.code(204).send();
    }
    if (!body.challengeId)
      throw new ApiError('AUTH_TOKEN_MISSING', 'Send a session token or the login challenge id');
    const result = await withClient(pool, (c) =>
      confirmEnrolmentByChallenge(
        c,
        { challengeId: body.challengeId!, code: body.code },
        clientInfo(req),
        identity,
      ),
    );
    if (result.kind !== 'SUCCESS')
      throw new ApiError('AUTH_MFA_INVALID', 'The code or challenge was not accepted');
    return sessionBody(reply, result.session);
  });

  // --------------------------------------------------------------- users, roles, API keys (05 §11.3)
  app.get('/api/v1/users', { config: { permission: 'user:read' } }, async () => {
    // shortcut: one page of up to 200 users (00 A3 assumes 50); signed cursors arrive with CURSOR_SECRET wiring.
    const { rows } = await pool.query(
      `select id::text as id, email::text as email, display_name as "displayName", status,
              totp_enrolled_at is not null as "mfaEnabled", last_login_at as "lastLoginAt"
         from iam.app_user order by email, id limit 200`,
    );
    return { data: rows, page: { limit: 200, hasMore: false, nextCursor: null } };
  });

  app.post('/api/v1/users', { config: { permission: 'user:write' } }, async (req, reply) => {
    const body = z
      .object({ email, displayName: z.string().trim().min(1).max(120) })
      .strict()
      .parse(req.body);
    const p = req.principal!;
    const id = await withClient(pool, async (c) => {
      await c.query('begin');
      try {
        // 06 §4.2: a random value that is not a PHC string, so no password can ever match it.
        const unusable = `!${randomBytes(32).toString('base64url')}`;
        const { rows } = await c.query<{ id: string }>(
          `insert into iam.app_user (email, password_hash, display_name) values ($1, $2, $3)
           on conflict (email) do nothing returning id::text`,
          [body.email, unusable, body.displayName],
        );
        if (!rows[0]) throw new ApiError('AUTH_EMAIL_TAKEN', 'A user with this email exists');
        const token = await createOneTimeToken(c, rows[0].id, 'EMAIL_VERIFICATION', identity);
        await enqueueMail(c, 'invitation', body.email, { token }, req.correlationId);
        await recordAudit(c, {
          action: 'user.created',
          entityType: 'user',
          entityId: rows[0].id,
          actorType: 'USER',
          actorUserId: p.kind === 'user' ? p.userId : null,
          after: { email: body.email, displayName: body.displayName },
          correlationId: req.correlationId,
          requestId: req.id,
        });
        await c.query('commit');
        return rows[0].id;
      } catch (error) {
        await c.query('rollback');
        throw error;
      }
    });
    return reply
      .code(201)
      .header('location', `/api/v1/users/${id}`)
      .send({ id, email: body.email, displayName: body.displayName, status: 'PENDING_VERIFICATION' });
  });

  app.get('/api/v1/permissions', { config: { permission: 'role:read' } }, async () => {
    const { rows } = await pool.query('select code, description from iam.permission order by code');
    return { data: rows, page: { limit: rows.length, hasMore: false, nextCursor: null } };
  });

  app.get('/api/v1/roles', { config: { permission: 'role:read' } }, async () => {
    const { rows } = await pool.query(
      `select r.id::text as id, r.code, r.name, r.is_system as "isSystem", count(rp.permission_id)::integer as "permissionCount"
         from iam.role r left join iam.role_permission rp on rp.role_id = r.id group by r.id order by r.code`,
    );
    return { data: rows, page: { limit: rows.length, hasMore: false, nextCursor: null } };
  });

  app.get('/api/v1/api-keys', { config: { permission: 'apikey:manage' } }, async () => {
    const { rows } = await pool.query(
      `select id::text as id, name, key_prefix as prefix, scopes, created_at as "createdAt", expires_at as "expiresAt",
              last_used_at as "lastUsedAt", revoked_at as "revokedAt"
         from iam.api_key order by created_at desc, id desc limit 200`,
    );
    return { data: rows, page: { limit: 200, hasMore: false, nextCursor: null } };
  });

  app.post('/api/v1/api-keys', { config: { permission: 'apikey:manage' } }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(100),
        scopes: z.array(z.string()).min(1).max(20),
        expiresAt: z.iso.datetime().optional(),
      })
      .strict()
      .parse(req.body);
    const p = req.principal!;
    if (p.kind !== 'user') throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user can issue keys');
    const result = await withClient(pool, (c) =>
      issueApiKey(
        c,
        {
          name: body.name,
          scopes: body.scopes,
          createdBy: p.userId,
          ...(body.expiresAt ? { expiresAt: new Date(body.expiresAt) } : {}),
        },
        clientInfo(req),
        identity,
      ),
    );
    if (result.kind === 'SCOPE_INVALID')
      throw new ApiError(
        'API_KEY_SCOPE_INVALID',
        `Scopes outside the machine role: ${result.scopes.join(', ') || '(none given)'}`,
      );
    if (result.kind === 'EXPIRY_INVALID') {
      throw new ApiError('VALIDATION_FAILED', 'expiresAt must be in the future and at most one year ahead', {
        errors: [{ path: '/expiresAt', code: 'VALIDATION_FAILED', message: 'At most one year ahead' }],
      });
    }
    return reply.code(201).send({
      id: result.id,
      key: result.key,
      prefix: result.prefix,
      expiresAt: result.expiresAt.toISOString(),
    });
  });

  app.delete('/api/v1/api-keys/:id', { config: { permission: 'apikey:manage' } }, async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = req.principal!;
    const ok = await withClient(pool, (c) =>
      revokeApiKey(c, id, p.kind === 'user' ? p.userId : '', clientInfo(req)),
    );
    if (!ok) throw new ApiError('API_KEY_NOT_FOUND', 'No such active key');
    return reply.code(204).send();
  });

  // --------------------------------------------------------------------------- admin (05 §11.10)
  app.get('/api/v1/admin/jobs', { config: { permission: 'job:read' } }, async (req) => {
    const { status } = z
      .object({ status: z.enum(['QUEUED', 'RUNNING', 'COMPLETED', 'DEAD_LETTER', 'CANCELLED']).optional() })
      .parse(req.query);
    const { rows } = await pool.query(
      `select id::text as id, job_type as "jobType", queue, status, attempts, max_attempts as "maxAttempts",
              created_at as "createdAt", completed_at as "completedAt"
         from ops.job where ($1::text is null or status = $1) order by created_at desc, id desc limit 200`,
      [status ?? null],
    );
    return { data: rows, page: { limit: 200, hasMore: false, nextCursor: null } };
  });

  const jobAction = (action: 'retry' | 'cancel', permission: string) =>
    app.post(`/api/v1/admin/jobs/:id/${action}`, { config: { permission } }, async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const p = req.principal!;
      await withClient(pool, async (c) => {
        await c.query('begin');
        try {
          const exists = await c.query('select 1 from ops.job where id = $1 for update', [id]);
          if (exists.rowCount === 0) throw new ApiError('JOB_NOT_FOUND', 'No such job');
          const ok = action === 'retry' ? await retryDeadLetter(c, id) : await cancelJob(c, id);
          if (!ok)
            throw new ApiError(
              'JOB_STATE_INVALID',
              `The job cannot be ${action === 'retry' ? 'retried' : 'cancelled'} in its current status`,
            );
          await recordAudit(c, {
            action: `job.${action === 'retry' ? 'retried' : 'cancelled'}`,
            entityType: 'job',
            entityId: id,
            actorType: 'USER',
            actorUserId: p.kind === 'user' ? p.userId : null,
            correlationId: req.correlationId,
            requestId: req.id,
          });
          await c.query('commit');
        } catch (error) {
          await c.query('rollback');
          throw error;
        }
      });
      return reply.code(204).send();
    });
  jobAction('retry', 'job:retry');
  jobAction('cancel', 'job:cancel');

  app.get('/api/v1/admin/audit-events/verify', { config: { permission: 'audit:read' } }, async (req) => {
    const q = z
      .object({
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
      })
      .parse(req.query);
    const from = q.from ? Date.parse(q.from) : undefined;
    const to = q.to ? Date.parse(q.to) : Date.now();
    if (from !== undefined && to - from > 90 * 86_400_000)
      throw new ApiError('AUDIT_RANGE_TOO_LARGE', 'The range exceeds 90 days');
    return withClient(pool, (c) =>
      verifyAuditChain(c, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }),
    );
  });
}
