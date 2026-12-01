import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createResearchRunSchema, RESEARCH_DISCLAIMERS, RESEARCH_AGENT_CODES } from '@tradesoft/contracts';
import {
  executeResearchRun,
  getResearchRun,
  listResearchRuns,
  RESEARCH_AGENT_REGISTRY,
  recordAudit,
} from '@tradesoft/db';
import { RESEARCH_VERSION } from '@tradesoft/engines';
import { ApiError, withClient, type ApiDeps } from './platform.ts';
import { actor } from './routes-admin.ts';

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function registerResearchRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { pool } = deps;

  /** GET /api/v1/research/agents — the agent registry and the mandatory disclaimers (04 §10). */
  app.get('/api/v1/research/agents', { config: { permission: 'research:read' } }, async () => ({
    engineVersion: RESEARCH_VERSION,
    disclaimers: [...RESEARCH_DISCLAIMERS],
    agents: RESEARCH_AGENT_REGISTRY,
  }));

  /** POST /api/v1/research/runs — plan, gather stored facts, run agents and persist the report. */
  app.post('/api/v1/research/runs', { config: { permission: 'research:write' } }, async (req, reply) => {
    const body = createResearchRunSchema.parse(req.body);
    const principal = req.principal;
    const userId = principal?.kind === 'user' ? principal.userId : null;
    const idempotencyKey = req.headers['idempotency-key'];
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 200)) {
      throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be a string of at most 200 characters');
    }

    return withClient(pool, async (c) => {
      const { run, reused } = await executeResearchRun(
        c,
        {
          question: body.question,
          ...(body.agents ? { agents: body.agents } : {}),
          ...(body.asOf ? { asOf: body.asOf } : {}),
          ...(body.groupCode ? { groupCode: body.groupCode } : {}),
          ...(body.instrumentIds ? { instrumentIds: body.instrumentIds } : {}),
          ...(body.baseInstrumentId ? { baseInstrumentId: body.baseInstrumentId } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        userId,
      );

      if (run.status === 'FAILED') {
        throw new ApiError(
          'VALIDATION_FAILED',
          typeof run.error === 'object' && run.error !== null && 'message' in run.error
            ? String((run.error as { message: unknown }).message)
            : 'The research run could not be executed',
        );
      }

      if (!reused) {
        await recordAudit(c, {
          ...actor(req),
          action: 'research.run_completed',
          entityType: 'research_run',
          entityId: run.id,
          after: { agents: run.agents, asOf: run.asOf, headline: run.headline },
        });
      }

      return reply
        .code(reused ? 200 : 201)
        .header('location', `/api/v1/research/runs/${run.id}`)
        .send(run);
    });
  });

  /** GET /api/v1/research/runs — recent research runs. */
  app.get('/api/v1/research/runs', { config: { permission: 'research:read' } }, async (req) => {
    const q = pageQuery.parse(req.query);
    return withClient(pool, async (c) => {
      const items = await listResearchRuns(c, q.limit, q.offset);
      return { data: items, page: { limit: q.limit, hasMore: items.length === q.limit, nextCursor: null } };
    });
  });

  /** GET /api/v1/research/runs/{id} — findings, citations and the generated report. */
  app.get('/api/v1/research/runs/:id', { config: { permission: 'research:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, (c) => getResearchRun(c, id));
  });

  /** GET /api/v1/research/agents/{code} — one agent's contract. */
  app.get('/api/v1/research/agents/:code', { config: { permission: 'research:read' } }, async (req) => {
    const { code } = z.object({ code: z.enum(RESEARCH_AGENT_CODES) }).parse(req.params);
    const agent = RESEARCH_AGENT_REGISTRY.find((a) => a.code === code);
    if (!agent) throw new ApiError('RESOURCE_NOT_FOUND', 'No such research agent');
    return agent;
  });
}
