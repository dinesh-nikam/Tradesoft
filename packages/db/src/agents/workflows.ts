import { createHash } from 'node:crypto';
import type { ClientBase } from 'pg';
import {
  agentWorkflowDefinitionSchema,
  type AgentExecution,
  type AgentExecutionStep,
  type AgentWorkflow,
  type AgentWorkflowDefinition,
  type AgentWorkflowStatus,
  type AgentWorkflowStep,
} from '@tradesoft/contracts';
import { DomainError, validateWorkflowDefinition } from '@tradesoft/domain';
import { enqueue } from '../jobs.ts';
import { assertExecutableAgentVersion } from './registry.ts';

export const AGENT_EXECUTION_JOB_TYPE = 'agent.execute';

export type AgentWorkflowDto = AgentWorkflow;
export type AgentExecutionDto = AgentExecution;

export interface CreateAgentWorkflowInput {
  workflow: AgentWorkflowDefinition;
  createdBy: string;
  version?: number;
  publish?: boolean;
}

export interface WorkflowStepDto {
  workflowId: string;
  stepKey: string;
  kind: AgentWorkflowStep['kind'];
  config: Record<string, unknown>;
  position: number;
  timeoutMs: number;
  maxRetries: number;
}

export interface WorkflowDependencyDto {
  workflowId: string;
  stepKey: string;
  dependsOnStepKey: string;
}

export interface AgentWorkflowDetailDto {
  workflow: AgentWorkflow;
  steps: WorkflowStepDto[];
  dependencies: WorkflowDependencyDto[];
}

export interface ListAgentWorkflowsQuery {
  code?: string;
  status?: AgentWorkflowStatus;
  limit?: number;
}

export interface StartAgentWorkflowExecutionInput {
  workflowIdOrCode: string;
  workflowVersion?: number;
  initiatedBy: string;
  input?: Record<string, unknown>;
  idempotencyKey?: string | null;
  parentExecutionId?: string | null;
}

export interface StartAgentWorkflowExecutionResult {
  execution: AgentExecution;
  jobId: string;
  replayed: boolean;
}

interface WorkflowRow {
  id: string;
  code: string;
  version: number;
  name: string;
  description: string;
  status: AgentWorkflowStatus;
  definition: AgentWorkflowDefinition;
  budget: AgentWorkflowDefinition['budget'];
  definitionHash: string;
  createdBy: string;
  createdAt: Date;
  publishedAt: Date | null;
}

interface ExecutionRow {
  id: string;
  workflowId: string;
  workflowVersion: number;
  parentExecutionId: string | null;
  initiatedBy: string;
  status: AgentExecution['status'];
  deadline: Date;
  budget: AgentWorkflowDefinition['budget'];
  idempotencyKey: string | null;
  fingerprint: string;
  remoteOutcomeState: AgentExecution['remoteOutcomeState'];
  cancellationRequestedAt: Date | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}

interface ExecutionStepRow {
  executionId: string;
  stepKey: string;
  agentVersionId: string | null;
  status: AgentExecutionStep['status'];
  attemptCount: number;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
  startedAt: Date | null;
  endedAt: Date | null;
}

const WORKFLOW_COLUMNS = `
  id::text as id, code, version, name, description, status, definition, budget,
  definition_hash as "definitionHash", created_by::text as "createdBy", created_at as "createdAt",
  published_at as "publishedAt"`;

function workflowDto(row: WorkflowRow): AgentWorkflow {
  return {
    id: row.id,
    code: row.code,
    version: row.version,
    name: row.name,
    description: row.description,
    status: row.status,
    definition: row.definition,
    budget: row.budget,
    definitionHash: row.definitionHash,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
  };
}

function executionDto(row: ExecutionRow): AgentExecution {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowVersion: row.workflowVersion,
    parentExecutionId: row.parentExecutionId,
    initiatedBy: row.initiatedBy,
    status: row.status,
    deadline: row.deadline.toISOString(),
    budget: row.budget,
    idempotencyKey: row.idempotencyKey,
    fingerprint: row.fingerprint,
    remoteOutcomeState: row.remoteOutcomeState,
    cancellationRequestedAt: row.cancellationRequestedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

function executionStepDto(row: ExecutionStepRow): AgentExecutionStep {
  return {
    executionId: row.executionId,
    stepKey: row.stepKey,
    agentVersionId: row.agentVersionId,
    status: row.status,
    attemptCount: row.attemptCount,
    input: row.input,
    output: row.output,
    error: row.error,
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}

function canonicalize(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new DomainError('VALIDATION_FAILED', 'Workflow values must be finite');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new DomainError('VALIDATION_FAILED', 'Workflow values must be JSON-serializable');
  }
  if (seen.has(value)) throw new DomainError('VALIDATION_FAILED', 'Workflow values must be acyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => canonicalize(entry, seen));
    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new DomainError('VALIDATION_FAILED', 'Workflow values must be plain JSON objects');
    }
    const record = value as Record<string, unknown>;
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) output[key] = canonicalize(record[key], seen);
    return output;
  } finally {
    seen.delete(value);
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, new Set()));
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function fingerprintWorkflowDefinition(definition: AgentWorkflowDefinition): string {
  return sha256(canonicalJson(definition));
}

export function fingerprintAgentExecutionRequest(input: {
  workflowId: string;
  workflowVersion: number;
  definitionHash: string;
  workflowInput: Record<string, unknown>;
  parentExecutionId: string | null;
}): string {
  return sha256(
    canonicalJson({
      workflowId: input.workflowId,
      workflowVersion: input.workflowVersion,
      definitionHash: input.definitionHash,
      input: input.workflowInput,
      parentExecutionId: input.parentExecutionId,
    }),
  );
}

function validatedDefinition(value: unknown): AgentWorkflowDefinition {
  const parsed = agentWorkflowDefinitionSchema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Agent workflow definition is invalid', {
      issues: parsed.error.issues,
    });
  }
  const issues = validateWorkflowDefinition(parsed.data);
  if (issues.length > 0) {
    throw new DomainError('VALIDATION_FAILED', 'Agent workflow definition violates domain policy', {
      issues,
    });
  }
  return parsed.data;
}

function stepConfig(step: AgentWorkflowStep): Record<string, unknown> {
  switch (step.kind) {
    case 'AGENT':
      return { agentCode: step.agentCode, input: step.input };
    case 'TOOL':
      return { agentCode: step.agentCode, toolCode: step.toolCode, arguments: step.arguments };
    case 'CONDITION':
      return { condition: step.condition };
  }
}

async function runInTransaction<T>(db: ClientBase, operation: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    const result = await operation();
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  }
}

async function lockWorkflowCode(db: ClientBase, code: string): Promise<void> {
  await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent-workflow:${code}`]);
}

async function insertWorkflowRows(
  db: ClientBase,
  workflow: AgentWorkflowDefinition,
  createdBy: string,
  version: number,
  publish: boolean,
): Promise<string> {
  const definitionHash = fingerprintWorkflowDefinition(workflow);
  const inserted = await db.query<{ id: string }>(
    `insert into ai.agent_workflow (
       code, version, name, description, status, definition, budget, definition_hash, created_by, published_at)
     values ($1, $2, $3, $4, 'DRAFT', $5::jsonb, $6::jsonb, $7, $8::uuid, null)
     returning id::text as id`,
    [
      workflow.code,
      version,
      workflow.name,
      workflow.description,
      JSON.stringify(workflow),
      JSON.stringify(workflow.budget),
      definitionHash,
      createdBy,
    ],
  );
  const workflowId = inserted.rows[0]!.id;
  for (const [position, step] of workflow.steps.entries()) {
    await db.query(
      `insert into ai.agent_workflow_step (
         workflow_id, step_key, kind, config, position, timeout_ms, max_retries)
       values ($1::uuid, $2, $3, $4::jsonb, $5, $6, $7)`,
      [
        workflowId,
        step.key,
        step.kind,
        JSON.stringify(stepConfig(step)),
        position,
        step.timeoutMs,
        step.maxRetries,
      ],
    );
    for (const dependency of step.dependsOn) {
      await db.query(
        `insert into ai.agent_workflow_dependency (workflow_id, step_key, depends_on_step_key)
         values ($1::uuid, $2, $3)`,
        [workflowId, step.key, dependency],
      );
    }
  }
  if (publish) {
    await db.query(
      `update ai.agent_workflow set status = 'PUBLISHED', published_at = clock_timestamp() where id = $1::uuid`,
      [workflowId],
    );
  }
  return workflowId;
}

export async function createAgentWorkflow(
  db: ClientBase,
  input: CreateAgentWorkflowInput,
): Promise<AgentWorkflow> {
  const workflow = validatedDefinition(input.workflow);
  if (input.version !== undefined && (!Number.isSafeInteger(input.version) || input.version < 1)) {
    throw new DomainError('VALIDATION_FAILED', 'Workflow version must be a positive integer');
  }
  const id = await runInTransaction(db, async () => {
    await lockWorkflowCode(db, workflow.code);
    let version = input.version;
    if (version === undefined) {
      const latest = await db.query<{ version: number | null }>(
        'select max(version) as version from ai.agent_workflow where code = $1',
        [workflow.code],
      );
      version = (latest.rows[0]?.version ?? 0) + 1;
    }
    const existing = await db.query('select 1 from ai.agent_workflow where code = $1 and version = $2', [
      workflow.code,
      version,
    ]);
    if (existing.rowCount) {
      throw new DomainError('RESOURCE_CONFLICT', 'Workflow version already exists', {
        code: workflow.code,
        version,
      });
    }
    return insertWorkflowRows(db, workflow, input.createdBy, version, input.publish ?? true);
  });
  return getAgentWorkflow(db, id);
}

export async function createAgentWorkflowDraft(
  db: ClientBase,
  input: Omit<CreateAgentWorkflowInput, 'publish'>,
): Promise<AgentWorkflow> {
  return createAgentWorkflow(db, { ...input, publish: false });
}

export async function publishAgentWorkflow(db: ClientBase, workflowId: string): Promise<AgentWorkflow> {
  await runInTransaction(db, async () => {
    const { rows } = await db.query<WorkflowRow>(
      `select ${WORKFLOW_COLUMNS} from ai.agent_workflow where id = $1::uuid for update`,
      [workflowId],
    );
    const row = rows[0];
    if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent workflow');
    if (row.status !== 'DRAFT') {
      throw new DomainError('RESOURCE_CONFLICT', 'Only draft workflows can be published');
    }
    const definition = validatedDefinition(row.definition);
    if (fingerprintWorkflowDefinition(definition) !== row.definitionHash) {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored workflow definition does not match its hash');
    }
    await db.query(
      `update ai.agent_workflow set status = 'PUBLISHED', published_at = clock_timestamp() where id = $1::uuid`,
      [workflowId],
    );
  });
  return getAgentWorkflow(db, workflowId);
}

export async function archiveAgentWorkflow(db: ClientBase, workflowId: string): Promise<AgentWorkflow> {
  const result = await db.query(
    `update ai.agent_workflow set status = 'ARCHIVED' where id = $1::uuid and status <> 'ARCHIVED'`,
    [workflowId],
  );
  if (result.rowCount !== 1) {
    const existing = await db.query<{ status: AgentWorkflowStatus }>(
      'select status from ai.agent_workflow where id = $1::uuid',
      [workflowId],
    );
    if (!existing.rows[0]) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent workflow');
    if (existing.rows[0].status === 'ARCHIVED') return getAgentWorkflow(db, workflowId);
    throw new DomainError('RESOURCE_CONFLICT', 'Workflow cannot be archived');
  }
  return getAgentWorkflow(db, workflowId);
}

export async function getAgentWorkflow(
  db: ClientBase,
  idOrCode: string,
  version?: number,
): Promise<AgentWorkflow> {
  const { rows } = await db.query<WorkflowRow>(
    `select ${WORKFLOW_COLUMNS}
       from ai.agent_workflow
      where id::text = $1 or (code = $2 and ($3::integer is null or version = $3))
      order by version desc
      limit 1`,
    [idOrCode, idOrCode, version ?? null],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent workflow');
  return workflowDto(row);
}

export async function getPublishedAgentWorkflow(
  db: ClientBase,
  code: string,
  version?: number,
): Promise<AgentWorkflow> {
  const { rows } = await db.query<WorkflowRow>(
    `select ${WORKFLOW_COLUMNS}
       from ai.agent_workflow
      where code = $1 and status = 'PUBLISHED' and ($2::integer is null or version = $2)
      order by version desc
      limit 1`,
    [code, version ?? null],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such published agent workflow');
  return workflowDto(row);
}

export async function listAgentWorkflows(
  db: ClientBase,
  query: ListAgentWorkflowsQuery = {},
): Promise<AgentWorkflow[]> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Workflow limit must be an integer between 1 and 100');
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.code) {
    params.push(query.code);
    conditions.push(`code = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    conditions.push(`status = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await db.query<WorkflowRow>(
    `select ${WORKFLOW_COLUMNS} from ai.agent_workflow
      ${conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''}
      order by code, version desc
      limit $${params.length}`,
    params,
  );
  return rows.map(workflowDto);
}

export async function getAgentWorkflowSteps(db: ClientBase, workflowId: string): Promise<WorkflowStepDto[]> {
  const { rows } = await db.query<WorkflowStepDto>(
    `select workflow_id::text as "workflowId", step_key as "stepKey", kind, config, position,
            timeout_ms as "timeoutMs", max_retries as "maxRetries"
       from ai.agent_workflow_step
      where workflow_id = $1::uuid
      order by position, step_key`,
    [workflowId],
  );
  return rows;
}

export async function getAgentWorkflowDependencies(
  db: ClientBase,
  workflowId: string,
): Promise<WorkflowDependencyDto[]> {
  const { rows } = await db.query<WorkflowDependencyDto>(
    `select workflow_id::text as "workflowId", step_key as "stepKey",
            depends_on_step_key as "dependsOnStepKey"
       from ai.agent_workflow_dependency
      where workflow_id = $1::uuid
      order by step_key, depends_on_step_key`,
    [workflowId],
  );
  return rows;
}

export async function getAgentWorkflowDetail(
  db: ClientBase,
  idOrCode: string,
  version?: number,
): Promise<AgentWorkflowDetailDto> {
  const workflow = await getAgentWorkflow(db, idOrCode, version);
  const [steps, dependencies] = await Promise.all([
    getAgentWorkflowSteps(db, workflow.id),
    getAgentWorkflowDependencies(db, workflow.id),
  ]);
  return { workflow, steps, dependencies };
}

async function loadExecution(db: ClientBase, executionId: string): Promise<ExecutionRow> {
  const { rows } = await db.query<ExecutionRow>(
    `select id::text as id, workflow_id::text as "workflowId", workflow_version as "workflowVersion",
            parent_execution_id::text as "parentExecutionId", initiated_by::text as "initiatedBy", status,
            deadline, budget, idempotency_key as "idempotencyKey", fingerprint,
            remote_outcome_state as "remoteOutcomeState", cancellation_requested_at as "cancellationRequestedAt",
            created_at as "createdAt", started_at as "startedAt", completed_at as "completedAt"
       from ai.agent_execution where id = $1::uuid`,
    [executionId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent execution');
  return row;
}

async function existingExecutionJobId(db: ClientBase, executionId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `select id::text as id from ops.job where idempotency_key = $1`,
    [`agent-execution:${executionId}`],
  );
  if (!rows[0]) {
    throw new DomainError('RESOURCE_CONFLICT', 'Idempotent execution has no durable job');
  }
  return rows[0].id;
}

async function assertWorkflowAgentsAndTools(
  db: ClientBase,
  definition: AgentWorkflowDefinition,
): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  for (const step of definition.steps) {
    if (step.kind === 'AGENT') {
      const version = await assertExecutableAgentVersion(db, step.agentCode);
      versions.set(step.agentCode, version.id);
    } else if (step.kind === 'TOOL') {
      const agentVersion = await assertExecutableAgentVersion(db, step.agentCode);
      versions.set(step.agentCode, agentVersion.id);
      const tool = await db.query<{ id: string }>(
        `select t.id::text as id
           from ai.agent_tool_definition t
           join ai.agent_tool_grant g on g.tool_definition_id = t.id
          where t.code = $1 and t.is_enabled and g.agent_version_id = $2::uuid
          order by t.version desc limit 1`,
        [step.toolCode, agentVersion.id],
      );
      if (!tool.rows[0]) {
        throw new DomainError('RESOURCE_CONFLICT', 'Workflow tool is not available to its agent', {
          toolCode: step.toolCode,
          agentCode: step.agentCode,
        });
      }
    }
  }
  return versions;
}

export async function startAgentWorkflowExecution(
  db: ClientBase,
  input: StartAgentWorkflowExecutionInput,
): Promise<StartAgentWorkflowExecutionResult> {
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 128) {
      throw new DomainError('VALIDATION_FAILED', 'Idempotency key must contain between 1 and 128 characters');
    }
  }
  const workflowInput = input.input ?? {};
  canonicalJson(workflowInput);

  return runInTransaction(db, async () => {
    const { rows } = await db.query<WorkflowRow>(
      `select ${WORKFLOW_COLUMNS}
         from ai.agent_workflow
        where id::text = $1
           or (code = $2 and ($3::integer is not null or status = 'PUBLISHED')
               and ($3::integer is null or version = $3))
        order by version desc
        limit 1`,
      [input.workflowIdOrCode, input.workflowIdOrCode, input.workflowVersion ?? null],
    );
    const workflow = rows[0];
    if (!workflow) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent workflow');

    const fingerprint = fingerprintAgentExecutionRequest({
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      definitionHash: workflow.definitionHash,
      workflowInput,
      parentExecutionId: input.parentExecutionId ?? null,
    });

    if (input.idempotencyKey) {
      await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `agent-execution:${workflow.id}:${input.idempotencyKey}`,
      ]);
      const existing = await db.query<ExecutionRow>(
        `select id::text as id, workflow_id::text as "workflowId", workflow_version as "workflowVersion",
                parent_execution_id::text as "parentExecutionId", initiated_by::text as "initiatedBy", status,
                deadline, budget, idempotency_key as "idempotencyKey", fingerprint,
                remote_outcome_state as "remoteOutcomeState", cancellation_requested_at as "cancellationRequestedAt",
                created_at as "createdAt", started_at as "startedAt", completed_at as "completedAt"
           from ai.agent_execution
          where workflow_id = $1::uuid and idempotency_key = $2`,
        [workflow.id, input.idempotencyKey],
      );
      const replay = existing.rows[0];
      if (replay) {
        if (replay.fingerprint !== fingerprint) {
          throw new DomainError(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency key was already used for a different request',
          );
        }
        return {
          execution: executionDto(replay),
          jobId: await existingExecutionJobId(db, replay.id),
          replayed: true,
        };
      }
    }

    if (workflow.status !== 'PUBLISHED') {
      throw new DomainError('RESOURCE_CONFLICT', 'Only published workflows can be executed', {
        status: workflow.status,
      });
    }
    const definition = validatedDefinition(workflow.definition);
    if (canonicalJson(definition.budget) !== canonicalJson(workflow.budget)) {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored workflow budget does not match its definition');
    }
    const agentVersions = await assertWorkflowAgentsAndTools(db, definition);

    if (input.parentExecutionId) {
      const parent = await db.query('select 1 from ai.agent_execution where id = $1::uuid', [
        input.parentExecutionId,
      ]);
      if (!parent.rowCount) throw new DomainError('RESOURCE_NOT_FOUND', 'No such parent execution');
    }

    const inserted = await db.query<{ id: string }>(
      `insert into ai.agent_execution (
         workflow_id, workflow_version, initiated_by, parent_execution_id, status, deadline, budget,
         idempotency_key, fingerprint)
       values ($1::uuid, $2, $3::uuid, $4::uuid, 'QUEUED',
               clock_timestamp() + ($5::integer * interval '1 millisecond'), $6::jsonb, $7, $8)
       returning id::text as id`,
      [
        workflow.id,
        workflow.version,
        input.initiatedBy,
        input.parentExecutionId ?? null,
        definition.budget.maxDurationMs,
        JSON.stringify(definition.budget),
        input.idempotencyKey ?? null,
        fingerprint,
      ],
    );
    const executionId = inserted.rows[0]!.id;

    for (const step of definition.steps) {
      const rootReady =
        step.dependsOn.length === 0 && (step.kind !== 'CONDITION' || step.condition.type === 'ALWAYS');
      const stepInput =
        step.kind === 'AGENT'
          ? { ...workflowInput, ...step.input }
          : step.kind === 'TOOL'
            ? step.arguments
            : {};
      const agentVersionId = step.kind === 'CONDITION' ? null : agentVersions.get(step.agentCode);
      if (step.kind !== 'CONDITION' && !agentVersionId) {
        throw new DomainError('RESOURCE_CONFLICT', 'Workflow step has no pinned agent version');
      }
      await db.query(
        `insert into ai.agent_execution_step (
           execution_id, workflow_id, step_key, agent_version_id, status, input)
         values ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::jsonb)`,
        [
          executionId,
          workflow.id,
          step.key,
          agentVersionId ?? null,
          rootReady ? 'READY' : 'PENDING',
          JSON.stringify(stepInput),
        ],
      );
    }

    await db.query(
      `insert into ai.agent_execution_event (execution_id, sequence, type, payload, actor_id)
       values ($1::uuid, 1, 'EXECUTION_QUEUED', $2::jsonb, $3::uuid)`,
      [executionId, JSON.stringify({ input: workflowInput }), input.initiatedBy],
    );

    const job = await enqueue(db, {
      type: AGENT_EXECUTION_JOB_TYPE,
      payload: { executionId, workflowId: workflow.id, workflowVersion: workflow.version },
      payloadVersion: 1,
      queue: 'analytics',
      maxAttempts: 3,
      idempotencyKey: `agent-execution:${executionId}`,
      correlationId: executionId,
    });
    return { execution: executionDto(await loadExecution(db, executionId)), jobId: job.id, replayed: false };
  });
}

export async function getAgentExecution(db: ClientBase, executionId: string): Promise<AgentExecution> {
  return executionDto(await loadExecution(db, executionId));
}

export async function getAgentExecutionSteps(
  db: ClientBase,
  executionId: string,
): Promise<AgentExecutionStep[]> {
  const { rows } = await db.query<ExecutionStepRow>(
    `select execution_id::text as "executionId", step_key as "stepKey",
            agent_version_id::text as "agentVersionId", status, attempt_count as "attemptCount",
            input, output, error, started_at as "startedAt", ended_at as "endedAt"
       from ai.agent_execution_step
      where execution_id = $1::uuid
      order by step_key`,
    [executionId],
  );
  return rows.map(executionStepDto);
}
