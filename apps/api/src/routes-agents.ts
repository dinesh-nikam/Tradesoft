import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AI_PROVIDER_CODES,
  agentExecutionListQuerySchema,
  agentLifecycleCommandSchema,
  agentListQuerySchema,
  agentReportListQuerySchema,
  agentSquadSchema,
  agentToolDefinitionSchema,
  aiModelConfigurationSchema,
  aiModelProviderSchema,
  createAgentSchema,
  createAgentWorkflowSchema,
  instant as instantSchema,
  isoDate,
  updateAgentSchema,
} from '@tradesoft/contracts';
import * as db from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';
import { actor, inTx, userOf } from './routes-admin.ts';

const {
  createAgentInTransaction,
  createAgentWorkflow,
  getAgent,
  getAgentExecutionDetail,
  getAgentResearchReport,
  getAgentWorkflowDetail,
  getAiUsageTotals,
  listAgentExecutions,
  listAgentResearchReports,
  listAgentSquads,
  listAgentToolDefinitions,
  listAgents,
  listAiModelConfigurations,
  listAiProviders,
  recordAudit,
  requestAgentExecutionCancellation,
  startAgentWorkflowExecution,
  transitionAgent,
  updateAgentInTransaction,
} = db;

const idParam = z.object({ id: z.string().uuid() });
const agentListQuery = agentListQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const executionListQuery = agentExecutionListQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const reportListQuery = agentReportListQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const modelListQuery = z.object({
  providerCode: z.enum(AI_PROVIDER_CODES).optional(),
  enabledOnly: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const usageQuery = z.object({
  providerCode: z.enum(AI_PROVIDER_CODES).optional(),
  modelCode: z.string().min(1).max(128).optional(),
  executionId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
const cancellationSchema = z.object({ reason: z.string().trim().min(1).max(1000) }).strict();

const etag = (updatedAt: string) => `"${updatedAt}"`;
const page = <T>(data: T, limit: number, nextCursor: string | null = null, hasMore = false) => ({
  data,
  page: { limit, hasMore, nextCursor },
});

function ifMatchTags(value: string | string[] | undefined): string[] {
  if (value === undefined || (typeof value === 'string' && value.trim().length === 0))
    throw new ApiError('PRECONDITION_REQUIRED', 'If-Match is required');
  if (typeof value !== 'string') throw new ApiError('PRECONDITION_FAILED', 'If-Match is malformed');
  const tags = value.split(',').map((tag) => tag.trim());
  if (
    tags.length === 0 ||
    tags.some((tag) => {
      const match = /^(?:W\/)?"([^"]+)"$/.exec(tag);
      return !match || !instantSchema.safeParse(match[1]).success;
    })
  )
    throw new ApiError('PRECONDITION_FAILED', 'If-Match is malformed');
  return tags.map((tag) => tag.replace(/^W\//, '').slice(1, -1));
}

function expectedUpdatedAt(tags: string[], updatedAt: string): string {
  if (!tags.includes(updatedAt))
    throw new ApiError('PRECONDITION_FAILED', 'The agent changed since it was read');
  return updatedAt;
}

function idempotencyKey(value: string | string[] | undefined): string {
  if (value === undefined || (typeof value === 'string' && value.trim().length === 0))
    throw new ApiError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key is required');
  if (typeof value !== 'string' || value.length > 128)
    throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be a string of at most 128 characters');
  return value;
}

export function registerAgentRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { pool } = deps;

  app.get('/api/v1/agents', { config: { permission: 'agent:read' } }, async (req) => {
    const q = agentListQuery.parse(req.query);
    const limit = q.limit ?? 100;
    const items = await withClient(pool, (c) =>
      listAgents(c, {
        ...(q.squadCode !== undefined ? { squadCode: q.squadCode } : {}),
        ...(q.status !== undefined ? { status: q.status } : {}),
        ...(q.search !== undefined ? { search: q.search } : {}),
        limit,
      }),
    );
    return page(items, limit, null, items.length === limit);
  });

  app.get('/api/v1/agents/:id', { config: { permission: 'agent:read' } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const agent = await withClient(pool, (c) => getAgent(c, id));
    reply.header('etag', etag(agent.updatedAt));
    return agent;
  });

  app.post('/api/v1/agents', { config: { permission: 'agent:write' } }, async (req, reply) => {
    const body = createAgentSchema.parse(req.body);
    const agent = await inTx(pool, async (c) => {
      const agentId = await createAgentInTransaction(c, body);
      const created = await getAgent(c, agentId);
      await recordAudit(c, {
        ...actor(req),
        action: 'agent.created',
        entityType: 'agent',
        entityId: created.id,
        after: created,
      });
      return created;
    });
    return reply
      .code(201)
      .header('location', `/api/v1/agents/${agent.id}`)
      .header('etag', etag(agent.updatedAt))
      .send(agent);
  });

  app.put('/api/v1/agents/:id', { config: { permission: 'agent:write' } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const tags = ifMatchTags(req.headers['if-match']);
    const patch = updateAgentSchema.parse(req.body);
    const agent = await inTx(pool, async (c) => {
      const before = await getAgent(c, id);
      const expected = expectedUpdatedAt(tags, before.updatedAt);
      await updateAgentInTransaction(c, {
        agentId: before.id,
        expectedUpdatedAt: expected,
        patch,
      });
      const updated = await getAgent(c, before.id);
      await recordAudit(c, {
        ...actor(req),
        action: 'agent.updated',
        entityType: 'agent',
        entityId: updated.id,
        before,
        after: updated,
      });
      return updated;
    });
    reply.header('etag', etag(agent.updatedAt));
    return agent;
  });

  const lifecycle = (event: 'ACTIVATE' | 'DISABLE') => async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = idParam.parse(req.params);
    const tags = ifMatchTags(req.headers['if-match']);
    const { reason } = agentLifecycleCommandSchema.parse(req.body);
    const agent = await inTx(pool, async (c) => {
      const before = await getAgent(c, id);
      const expected = expectedUpdatedAt(tags, before.updatedAt);
      const updated = await transitionAgent(c, { agentId: before.id, event, expectedUpdatedAt: expected });
      await recordAudit(c, {
        ...actor(req),
        action: event === 'ACTIVATE' ? 'agent.activated' : 'agent.disabled',
        entityType: 'agent',
        entityId: updated.id,
        before,
        after: updated,
        metadata: { reason },
      });
      return updated;
    });
    reply.header('etag', etag(agent.updatedAt));
    return agent;
  };

  app.post('/api/v1/agents/:id/activate', { config: { permission: 'agent:write' } }, lifecycle('ACTIVATE'));
  app.post('/api/v1/agents/:id/disable', { config: { permission: 'agent:write' } }, lifecycle('DISABLE'));

  app.get('/api/v1/agents/:id/executions', { config: { permission: 'agent:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const q = executionListQuery.parse(req.query);
    const limit = q.limit ?? 100;
    const result = await withClient(pool, async (c) => {
      const agent = await getAgent(c, id);
      return listAgentExecutions(c, {
        ...(q.workflowId !== undefined ? { workflowId: q.workflowId } : {}),
        ...(q.status !== undefined ? { status: q.status } : {}),
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
        agentId: agent.id,
        limit,
      });
    });
    return page(result.items, limit, result.nextCursor, result.nextCursor !== null);
  });

  app.get('/api/v1/agent-squads', { config: { permission: 'agent:read' } }, async () => {
    const items = agentSquadSchema.array().parse(await withClient(pool, (c) => listAgentSquads(c)));
    return page(items, 100);
  });

  app.get('/api/v1/agent-tools', { config: { permission: 'agent:read' } }, async () => {
    const items = agentToolDefinitionSchema
      .array()
      .parse(await withClient(pool, (c) => listAgentToolDefinitions(c)));
    return page(items, 100);
  });

  app.post('/api/v1/agent-workflows', { config: { permission: 'agent:execute' } }, async (req, reply) => {
    const key = idempotencyKey(req.headers['idempotency-key']);
    const body = createAgentWorkflowSchema.parse(req.body);
    const createdBy = userOf(req);
    const result = await withClient(pool, async (c) => {
      const workflow = await createAgentWorkflow(c, { workflow: body.workflow, createdBy, publish: true });
      await recordAudit(c, {
        ...actor(req),
        action: 'workflow.created',
        entityType: 'agent_workflow',
        entityId: workflow.id,
        after: workflow,
      });
      const started = await startAgentWorkflowExecution(c, {
        workflowIdOrCode: workflow.id,
        initiatedBy: createdBy,
        input: body.input,
        idempotencyKey: key,
      });
      await recordAudit(c, {
        ...actor(req),
        action: 'workflow.execution_requested',
        entityType: 'agent_workflow',
        entityId: workflow.id,
        after: { executionId: started.execution.id, jobId: started.jobId, replayed: started.replayed },
      });
      return { execution: started.execution, jobId: started.jobId, replayed: started.replayed, workflow };
    });
    return reply.code(202).header('location', `/api/v1/agent-executions/${result.execution.id}`).send(result);
  });

  app.get('/api/v1/agent-workflows/:id', { config: { permission: 'agent:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, (c) => getAgentWorkflowDetail(c, id));
  });

  app.post('/api/v1/agent-executions/:id/cancel', { config: { permission: 'agent:cancel' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = cancellationSchema.parse(req.body);
    const actorId = userOf(req);
    return withClient(pool, async (c) => {
      const execution = await requestAgentExecutionCancellation(c, { executionId: id, actorId, reason });
      await recordAudit(c, {
        ...actor(req),
        action: 'agent_execution.cancellation_requested',
        entityType: 'agent_execution',
        entityId: execution.id,
        after: execution,
        metadata: { reason },
      });
      return execution;
    });
  });

  app.get('/api/v1/agent-executions', { config: { permission: 'agent:read' } }, async (req) => {
    const q = executionListQuery.parse(req.query);
    const limit = q.limit ?? 100;
    const result = await withClient(pool, (c) =>
      listAgentExecutions(c, {
        ...(q.agentId !== undefined ? { agentId: q.agentId } : {}),
        ...(q.workflowId !== undefined ? { workflowId: q.workflowId } : {}),
        ...(q.status !== undefined ? { status: q.status } : {}),
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
        limit,
      }),
    );
    return page(result.items, limit, result.nextCursor, result.nextCursor !== null);
  });

  app.get('/api/v1/agent-executions/:id', { config: { permission: 'agent:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, (c) => getAgentExecutionDetail(c, id));
  });

  app.get('/api/v1/ai/providers', { config: { permission: 'agent:read' } }, async () => {
    const items = aiModelProviderSchema.array().parse(await withClient(pool, (c) => listAiProviders(c)));
    return page(items, 100);
  });

  app.get('/api/v1/ai/models', { config: { permission: 'agent:read' } }, async (req) => {
    const q = modelListQuery.parse(req.query);
    const items = aiModelConfigurationSchema.array().parse(
      await withClient(pool, (c) =>
        listAiModelConfigurations(c, {
          ...(q.providerCode !== undefined ? { providerCode: q.providerCode } : {}),
          ...(q.enabledOnly !== undefined ? { enabledOnly: q.enabledOnly } : {}),
          ...(q.limit !== undefined ? { limit: q.limit } : {}),
        }),
      ),
    );
    return page(items, q.limit ?? 100);
  });

  app.get('/api/v1/ai/usage', { config: { permission: 'ai:usage:read' } }, async (req) => {
    const q = usageQuery.parse(req.query);
    const totals = await withClient(pool, (c) =>
      getAiUsageTotals(c, {
        ...(q.providerCode !== undefined ? { providerCode: q.providerCode } : {}),
        ...(q.modelCode !== undefined ? { modelCode: q.modelCode } : {}),
        ...(q.executionId !== undefined ? { executionId: q.executionId } : {}),
        ...(q.from !== undefined ? { from: q.from } : {}),
        ...(q.to !== undefined ? { to: q.to } : {}),
      }),
    );
    return page(totals, 1);
  });

  app.get('/api/v1/agent-reports', { config: { permission: 'agent:read' } }, async (req) => {
    const q = reportListQuery.parse(req.query);
    const limit = q.limit ?? 50;
    const result = await withClient(pool, (c) =>
      listAgentResearchReports(c, {
        ...(q.executionId !== undefined ? { executionId: q.executionId } : {}),
        ...(q.agentCode !== undefined ? { agentCode: q.agentCode } : {}),
        ...(q.from !== undefined ? { from: q.from } : {}),
        ...(q.to !== undefined ? { to: q.to } : {}),
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
        limit,
      }),
    );
    return page(result.items, limit, result.nextCursor, result.nextCursor !== null);
  });

  app.get('/api/v1/agent-reports/:id', { config: { permission: 'agent:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, (c) => getAgentResearchReport(c, id));
  });
}
