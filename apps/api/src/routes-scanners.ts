import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createScannerSchema,
  updateScannerSchema,
  validateScannerSchema,
  createScannerRunSchema,
  type ErrorCode,
  type ScannerRun,
} from '@tradesoft/contracts';
import { getScannerConditionsRegistry, ScannerValidationError } from '@tradesoft/engines';
import {
  createScanner,
  updateScanner,
  getScannerById,
  listScanners,
  deleteScanner,
  cloneScanner,
  validateScannerDraft,
  createScannerRun,
  getScannerRun,
  listScannerRuns,
  getScannerRunResults,
  cancelScannerRun,
  ScannerPreconditionError,
} from '@tradesoft/db';
import { ApiError, withClient, uuidv7, type ApiDeps } from './platform.ts';

const uuidParam = z.object({
  id: z.string().uuid(),
});

const cloneInputSchema = z.object({
  code: z.string().min(1).max(50).optional(),
  name: z.string().min(1).max(100).optional(),
});

const listRunsQuerySchema = z.object({
  scannerId: z.string().uuid().optional(),
  status: z.enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
});

const runResultsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  cursor: z.string().optional(),
});

function principalUserId(req: FastifyRequest): string {
  if (req.principal?.kind !== 'user') {
    throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user session can access scanners');
  }
  return req.principal.userId;
}

function parseExpectedVersion(ifMatchHeader?: string): number {
  if (!ifMatchHeader) {
    throw new ApiError('PRECONDITION_REQUIRED', 'If-Match header is required for scanner updates');
  }
  // Trim quotes if wrapped, e.g. "v1", "1", v1
  const clean = ifMatchHeader.replace(/^["']|["']$/g, '').trim();
  const vStr = clean.startsWith('v') || clean.startsWith('V') ? clean.slice(1) : clean;
  const num = parseInt(vStr, 10);
  if (Number.isNaN(num) || num < 1) {
    throw new ApiError('PRECONDITION_FAILED', `Invalid If-Match format: ${ifMatchHeader}`);
  }
  return num;
}

export function registerScannerRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- GET /scanner-conditions (05 §12.7)
  app.get('/api/v1/scanner-conditions', { config: { permission: 'scanner:read' } }, async () => {
    return getScannerConditionsRegistry();
  });

  // ------------------------------------------------------------- POST /scanners/validate (05 §12.8)
  app.post(
    '/api/v1/scanners/validate',
    { config: { permission: 'scanner:write' } },
    async (req: FastifyRequest) => {
      const parsed = validateScannerSchema.parse(req.body);
      return withClient(deps.pool, async (c) => {
        try {
          return await validateScannerDraft(c, parsed);
        } catch (err: unknown) {
          if (err instanceof ScannerValidationError) {
            return {
              valid: false,
              errors: [
                {
                  path: 'conditions',
                  code: err.code,
                  message: err.message,
                },
              ],
              universeCount: 0,
            };
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- GET /scanners (05 §11.8)
  app.get('/api/v1/scanners', { config: { permission: 'scanner:read' } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);
    return withClient(deps.pool, async (c) => {
      const scanners = await listScanners(c, userId);
      return { data: scanners };
    });
  });

  // ------------------------------------------------------------- POST /scanners (05 §11.8)
  app.post(
    '/api/v1/scanners',
    { config: { permission: 'scanner:write' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const parsed = createScannerSchema.parse(req.body);

      return withClient(deps.pool, async (c) => {
        try {
          const scanner = await createScanner(c, parsed, userId);
          reply.status(201);
          reply.header('Location', `/api/v1/scanners/${scanner.id}`);
          reply.header('ETag', `"v${scanner.version}"`);
          return scanner;
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          if (err instanceof ScannerValidationError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- GET /scanners/:id (05 §11.8)
  app.get(
    '/api/v1/scanners/:id',
    { config: { permission: 'scanner:read' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const scanner = await getScannerById(c, id, userId);
        if (!scanner) {
          throw new ApiError('SCANNER_NOT_FOUND', `Scanner not found: ${id}`);
        }

        const etag = `"v${scanner.version}"`;
        reply.header('ETag', etag);

        const ifNoneMatch = req.headers['if-none-match'];
        if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `v${scanner.version}`)) {
          return reply.status(304).send();
        }

        return scanner;
      });
    },
  );

  // ------------------------------------------------------------- PUT /scanners/:id (05 §11.8, D-05-13)
  app.put(
    '/api/v1/scanners/:id',
    { config: { permission: 'scanner:write' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);
      const expectedVersion = parseExpectedVersion(req.headers['if-match']);
      const parsed = updateScannerSchema.parse(req.body);

      return withClient(deps.pool, async (c) => {
        try {
          const updated = await updateScanner(c, id, parsed, expectedVersion, userId);
          reply.header('ETag', `"v${updated.version}"`);
          return updated;
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          if (err instanceof ScannerValidationError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- DELETE /scanners/:id (05 §11.8)
  app.delete(
    '/api/v1/scanners/:id',
    { config: { permission: 'scanner:write' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);

      return withClient(deps.pool, async (c) => {
        try {
          await deleteScanner(c, id, userId);
          return reply.status(204).send();
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- POST /scanners/:id/clone (05 §11.8)
  app.post(
    '/api/v1/scanners/:id/clone',
    { config: { permission: 'scanner:write' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);
      const body = cloneInputSchema.parse(req.body ?? {});

      return withClient(deps.pool, async (c) => {
        try {
          const overrides: { code?: string; name?: string } = {};
          if (body.code !== undefined) overrides.code = body.code;
          if (body.name !== undefined) overrides.name = body.name;

          const cloned = await cloneScanner(
            c,
            id,
            userId,
            Object.keys(overrides).length > 0 ? overrides : undefined,
          );
          reply.status(201);
          reply.header('Location', `/api/v1/scanners/${cloned.id}`);
          reply.header('ETag', `"v${cloned.version}"`);
          return cloned;
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- POST /scanners/:id/runs (05 §12.9)
  app.post(
    '/api/v1/scanners/:id/runs',
    { config: { permission: 'scanner:execute' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);
      const parsed = createScannerRunSchema.parse(req.body ?? {});
      const correlationId = (req.headers['x-correlation-id'] as string) || uuidv7();
      const idempotencyKey = (req.headers['idempotency-key'] as string) || undefined;

      return withClient(deps.pool, async (c) => {
        // Enforce per-user concurrency limit (max 2 active runs)
        const { rows: countRows } = await c.query<{ count: string }>(
          `select count(*)::text as count
           from scan.scanner_run
           where requested_by = $1 and status in ('QUEUED', 'RUNNING')`,
          [userId],
        );
        const activeCount = parseInt(countRows[0]?.count ?? '0', 10);
        if (activeCount >= 2) {
          throw new ApiError('SCANNER_RUN_CONCURRENCY_LIMIT', 'Per-user concurrent run limit (2) reached', {
            headers: { 'Retry-After': '5' },
          });
        }

        try {
          const run = await createScannerRun(c, id, parsed, userId, correlationId, idempotencyKey);
          reply.status(202);
          reply.header('Location', `/api/v1/scanner-runs/${run.id}`);
          reply.header('Retry-After', '1');
          return {
            ...run,
            links: {
              self: `/api/v1/scanner-runs/${run.id}`,
              results: `/api/v1/scanner-runs/${run.id}/results`,
            },
          };
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );

  // ------------------------------------------------------------- GET /scanner-runs (05 §11.8)
  app.get('/api/v1/scanner-runs', { config: { permission: 'scanner:read' } }, async (req: FastifyRequest) => {
    const q = listRunsQuerySchema.parse(req.query ?? {});
    return withClient(deps.pool, async (c) => {
      const runs = await listScannerRuns(c, {
        ...(q.scannerId ? { scannerId: q.scannerId } : {}),
        limit: q.limit,
      });

      const data = runs.map((r: ScannerRun) => ({
        ...r,
        links: {
          self: `/api/v1/scanner-runs/${r.id}`,
          results: `/api/v1/scanner-runs/${r.id}/results`,
        },
      }));

      return {
        data,
        page: {
          limit: q.limit,
          cursor: q.cursor,
          totalCount: data.length,
        },
      };
    });
  });

  // ------------------------------------------------------------- GET /scanner-runs/:id (05 §12.9)
  app.get(
    '/api/v1/scanner-runs/:id',
    { config: { permission: 'scanner:read' } },
    async (req: FastifyRequest) => {
      const { id } = uuidParam.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const run = await getScannerRun(c, id);
        if (!run) {
          throw new ApiError('SCANNER_RUN_NOT_FOUND', `Scanner run not found: ${id}`);
        }

        return {
          ...run,
          links: {
            self: `/api/v1/scanner-runs/${run.id}`,
            results: `/api/v1/scanner-runs/${run.id}/results`,
          },
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /scanner-runs/:id/results (05 §12.10)
  app.get(
    '/api/v1/scanner-runs/:id/results',
    { config: { permission: 'scanner:read' } },
    async (req: FastifyRequest) => {
      const { id } = uuidParam.parse(req.params);
      const q = runResultsQuerySchema.parse(req.query ?? {});

      return withClient(deps.pool, async (c) => {
        const run = await getScannerRun(c, id);
        if (!run) {
          throw new ApiError('SCANNER_RUN_NOT_FOUND', `Scanner run not found: ${id}`);
        }

        if (run.status === 'QUEUED' || run.status === 'RUNNING') {
          throw new ApiError('SCANNER_RUN_NOT_TERMINAL', `Scanner run is still ${run.status}`);
        }
        if (run.status === 'FAILED') {
          const errDetail =
            run.error && typeof run.error === 'object' && 'detail' in run.error
              ? String((run.error as Record<string, unknown>).detail)
              : 'Scanner run failed';
          throw new ApiError('SCANNER_RUN_FAILED', errDetail);
        }
        if (run.status === 'CANCELLED') {
          throw new ApiError('SCANNER_RUN_CANCELLED', 'Scanner run was cancelled');
        }

        return getScannerRunResults(c, id, {
          limit: q.limit,
          ...(q.cursor ? { cursor: q.cursor } : {}),
        });
      });
    },
  );

  // ------------------------------------------------------------- GET /scanner-runs/:id/results.csv (05 §11.8)
  app.get(
    '/api/v1/scanner-runs/:id/results.csv',
    { config: { permission: 'scanner:read' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { id } = uuidParam.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const run = await getScannerRun(c, id);
        if (!run) {
          throw new ApiError('SCANNER_RUN_NOT_FOUND', `Scanner run not found: ${id}`);
        }

        if (run.status === 'QUEUED' || run.status === 'RUNNING') {
          throw new ApiError('SCANNER_RUN_NOT_TERMINAL', `Scanner run is still ${run.status}`);
        }
        if (run.status === 'FAILED') {
          const errDetail =
            run.error && typeof run.error === 'object' && 'detail' in run.error
              ? String((run.error as Record<string, unknown>).detail)
              : 'Scanner run failed';
          throw new ApiError('SCANNER_RUN_FAILED', errDetail);
        }
        if (run.status === 'CANCELLED') {
          throw new ApiError('SCANNER_RUN_CANCELLED', 'Scanner run was cancelled');
        }

        const { results } = await getScannerRunResults(c, id, { limit: 5000 });

        // Collect all distinct value keys
        const valueKeysSet = new Set<string>();
        for (const r of results) {
          for (const k of Object.keys(r.values)) {
            valueKeysSet.add(k);
          }
        }
        const valueKeys = Array.from(valueKeysSet).sort();

        const headers = ['rank', 'symbol', 'instrument_name', 'exchange_code', ...valueKeys];
        const csvRows: string[] = [headers.join(',')];

        for (const r of results) {
          const rowVals: string[] = [
            String(r.rank),
            `"${r.instrument.symbol.replace(/"/g, '""')}"`,
            `"${r.instrument.name.replace(/"/g, '""')}"`,
            `"${r.instrument.exchangeCode.replace(/"/g, '""')}"`,
          ];
          for (const k of valueKeys) {
            const v = r.values[k];
            rowVals.push(v !== null && v !== undefined ? `"${String(v).replace(/"/g, '""')}"` : '');
          }
          csvRows.push(rowVals.join(','));
        }

        const csvContent = csvRows.join('\r\n');
        reply.header('Content-Type', 'text/csv; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="scanner-run-${id}.csv"`);
        return reply.send(csvContent);
      });
    },
  );

  // ------------------------------------------------------------- POST /scanner-runs/:id/cancel (05 §11.8)
  app.post(
    '/api/v1/scanner-runs/:id/cancel',
    { config: { permission: 'scanner:execute' } },
    async (req: FastifyRequest) => {
      const userId = principalUserId(req);
      const { id } = uuidParam.parse(req.params);

      return withClient(deps.pool, async (c) => {
        try {
          return await cancelScannerRun(c, id, userId);
        } catch (err: unknown) {
          if (err instanceof ScannerPreconditionError) {
            throw new ApiError(err.code as ErrorCode, err.message);
          }
          throw err;
        }
      });
    },
  );
}
