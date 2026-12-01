import { describe, expect, it } from 'vitest';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDeps } from '../src/platform.ts';
import { registerAdminRoutes } from '../src/routes-admin.ts';

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

interface Captured {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  options: { config?: { permission?: string; authenticated?: boolean; public?: boolean } } | undefined;
  handler: Handler;
}

const ROW = {
  id: '0190f0d0-0000-7000-8000-000000000001',
  code: 'analytics.cross_check_external.weekly',
  jobType: 'analytics.cross_check_external',
  queue: 'maintenance',
  cron: '30 18 * * 6',
  timezone: 'Asia/Kolkata',
  isEnabled: true,
  nextRunAt: null,
  lastEnqueuedAt: null,
};

function harness(options: { insertError?: { code?: string } } = {}) {
  const captured: Captured[] = [];
  const queries: { sql: string; params?: unknown[] }[] = [];
  const record =
    (method: Captured['method']) => (url: string, options: Captured['options'], handler: Handler) => {
      captured.push({ method, url, options, handler });
    };
  const app = {
    get: record('GET'),
    post: record('POST'),
    put: record('PUT'),
    patch: record('PATCH'),
    delete: record('DELETE'),
  } as unknown as FastifyInstance;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, ...(params ? { params } : {}) });
      if (sql.includes('insert into ops.job_schedule')) {
        if (options.insertError) throw Object.assign(new Error('duplicate key'), options.insertError);
        return { rows: [ROW], rowCount: 1 };
      }
      if (sql.includes('insert into audit.audit_event')) return { rows: [{ id: 'audit-1' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  };
  const deps = { pool: { connect: async () => client } } as unknown as ApiDeps;

  registerAdminRoutes(app, deps);
  const route = captured.find((r) => r.method === 'POST' && r.url === '/api/v1/admin/job-schedules');
  if (!route) throw new Error('POST /api/v1/admin/job-schedules is not registered');
  return { route, queries };
}

function fakeReply() {
  const reply = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    code(status: number) {
      this.statusCode = status;
      return this;
    },
    header(key: string, value: string) {
      this.headers[key.toLowerCase()] = value;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return reply as unknown as FastifyReply & {
    statusCode: number;
    headers: Record<string, string>;
    body: unknown;
  };
}

function fakeRequest(body: unknown): FastifyRequest {
  return {
    body,
    principal: { kind: 'user', userId: 'user-1', sessionId: 'session-1', perms: new Set(['settings:write']) },
    correlationId: 'corr-1',
    id: 'req-1',
    ip: '127.0.0.1',
    headers: {},
  } as unknown as FastifyRequest;
}

const valid = {
  code: 'analytics.cross_check_external.weekly',
  jobType: 'analytics.cross_check_external',
  queue: 'maintenance',
  cron: '30 18 * * 6',
  payload: {},
};

describe('POST /api/v1/admin/job-schedules', () => {
  it('requires the settings:write permission', () => {
    const { route } = harness();
    expect(route.options?.config?.permission).toBe('settings:write');
  });

  it('creates a schedule, audits it and returns 201 with a location', async () => {
    const { route, queries } = harness();
    const reply = fakeReply();
    await route.handler(fakeRequest(valid), reply);

    expect(reply.statusCode).toBe(201);
    expect(reply.headers['location']).toBe(`/api/v1/admin/job-schedules/${ROW.id}`);
    expect(reply.body).toEqual(ROW);
    expect(queries.map((q) => q.sql.trim().split(/\s+/).slice(0, 2).join(' '))).toContain('insert into');
    const audit = queries.find((q) => q.sql.includes('insert into audit.audit_event'));
    expect(audit).toBeDefined();
    expect(audit!.params?.[0]).toBe('job_schedule.created');
  });

  it('rejects a job type with no definition before touching the database', async () => {
    const { route, queries } = harness();
    await expect(
      route.handler(fakeRequest({ ...valid, jobType: 'analytics.not_a_job' }), fakeReply()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(queries).toHaveLength(0);
  });

  it('rejects an invalid cron expression before touching the database', async () => {
    const { route, queries } = harness();
    await expect(
      route.handler(fakeRequest({ ...valid, cron: 'not a cron at all' }), fakeReply()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(queries).toHaveLength(0);
  });

  it('maps a duplicate code to 409 JOB_SCHEDULE_EXISTS and rolls back', async () => {
    const { route, queries } = harness({ insertError: { code: '23505' } });
    await expect(route.handler(fakeRequest(valid), fakeReply())).rejects.toMatchObject({
      code: 'JOB_SCHEDULE_EXISTS',
    });
    expect(queries.some((q) => q.sql === 'rollback')).toBe(true);
  });
});
