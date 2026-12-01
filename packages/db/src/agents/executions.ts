import type { ClientBase } from 'pg';
import {
  agentMessageSchema,
  type AgentExecution,
  type AgentExecutionDetail,
  type AgentExecutionEvent,
  type AgentExecutionStep,
  type AgentExecutionStepStatus,
  type AgentExecutionStatus,
  type AgentMessage,
  type AgentRemoteOutcomeState,
  type AgentWorkflowDefinition,
} from '@tradesoft/contracts';
import { DomainError, evaluateWorkflowCondition, readyWorkflowSteps } from '@tradesoft/domain';
import { getAgentWorkflow } from './workflows.ts';
import { jsonb, runInTransaction } from './internal.ts';

export interface AppendAgentExecutionEventInput {
  executionId: string;
  type: string;
  payload?: Record<string, unknown>;
  actorId?: string | null;
}

export interface TransitionAgentExecutionStepInput {
  executionId: string;
  stepKey: string;
  expectedStatus: AgentExecutionStepStatus;
  status: AgentExecutionStepStatus;
  output?: Record<string, unknown> | null;
  error?: Record<string, unknown> | null;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface FinalizeAgentExecutionInput {
  executionId: string;
  status: Extract<
    AgentExecutionStatus,
    'SUCCEEDED' | 'FAILED' | 'PARTIAL' | 'CANCELLED' | 'RECONCILIATION_REQUIRED'
  >;
  remoteOutcomeState?: AgentRemoteOutcomeState;
  actorId?: string | null;
  reason?: Record<string, unknown>;
}

export interface RequestAgentExecutionCancellationInput {
  executionId: string;
  actorId?: string | null;
  reason?: string;
}

export interface ListAgentExecutionsQuery {
  workflowId?: string;
  parentExecutionId?: string;
  agentId?: string;
  status?: AgentExecutionStatus;
  cursor?: string;
  limit?: number;
}

export interface ListAgentExecutionsResult {
  items: AgentExecution[];
  nextCursor: string | null;
}

interface ExecutionRow {
  id: string;
  workflowId: string;
  workflowVersion: number;
  parentExecutionId: string | null;
  initiatedBy: string;
  status: AgentExecutionStatus;
  deadline: Date;
  budget: AgentExecution['budget'];
  idempotencyKey: string | null;
  fingerprint: string;
  remoteOutcomeState: AgentRemoteOutcomeState;
  cancellationRequestedAt: Date | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}

interface StepRow {
  executionId: string;
  stepKey: string;
  agentVersionId: string | null;
  status: AgentExecutionStepStatus;
  attemptCount: number;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
  startedAt: Date | null;
  endedAt: Date | null;
}

interface EventRow {
  id: string;
  executionId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  actorId: string | null;
  createdAt: Date;
}

const EXECUTION_COLUMNS = `
  id::text as id, workflow_id::text as "workflowId", workflow_version as "workflowVersion",
  parent_execution_id::text as "parentExecutionId", initiated_by::text as "initiatedBy", status,
  deadline, budget, idempotency_key as "idempotencyKey", fingerprint,
  remote_outcome_state as "remoteOutcomeState", cancellation_requested_at as "cancellationRequestedAt",
  created_at as "createdAt", started_at as "startedAt", completed_at as "completedAt"`;

const STEP_COLUMNS = `
  execution_id::text as "executionId", step_key as "stepKey",
  agent_version_id::text as "agentVersionId", status, attempt_count as "attemptCount",
  input, output, error, started_at as "startedAt", ended_at as "endedAt"`;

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

function stepDto(row: StepRow): AgentExecutionStep {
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

function eventDto(row: EventRow): AgentExecutionEvent {
  return {
    id: row.id,
    executionId: row.executionId,
    sequence: row.sequence,
    type: row.type,
    payload: row.payload,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null) throw new Error('invalid cursor');
    const record = value as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.createdAt !== 'string') {
      throw new Error('invalid cursor');
    }
    const createdAt = new Date(record.createdAt);
    if (!Number.isFinite(createdAt.getTime())) throw new Error('invalid cursor');
    return { createdAt, id: record.id };
  } catch {
    throw new DomainError('VALIDATION_FAILED', 'Execution cursor is invalid');
  }
}

async function loadExecution(db: ClientBase, executionId: string): Promise<ExecutionRow> {
  const { rows } = await db.query<ExecutionRow>(
    `select ${EXECUTION_COLUMNS} from ai.agent_execution where id = $1::uuid`,
    [executionId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent execution');
  return row;
}

export async function appendAgentExecutionEventInTransaction(
  db: ClientBase,
  input: AppendAgentExecutionEventInput,
): Promise<AgentExecutionEvent> {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(input.type)) {
    throw new DomainError('VALIDATION_FAILED', 'Agent execution event type is invalid');
  }
  await db.query('select id from ai.agent_execution where id = $1::uuid for update', [input.executionId]);
  const next = await db.query<{ sequence: number }>(
    'select coalesce(max(sequence), 0) + 1::integer as sequence from ai.agent_execution_event where execution_id = $1::uuid',
    [input.executionId],
  );
  const { rows } = await db.query<EventRow>(
    `insert into ai.agent_execution_event (execution_id, sequence, type, payload, actor_id)
     values ($1::uuid, $2, $3, $4::jsonb, $5::uuid)
     returning id::text as id, execution_id::text as "executionId", sequence, type, payload,
               actor_id::text as "actorId", created_at as "createdAt"`,
    [
      input.executionId,
      next.rows[0]!.sequence,
      input.type,
      jsonb(input.payload ?? {}),
      input.actorId ?? null,
    ],
  );
  return eventDto(rows[0]!);
}

export async function appendAgentExecutionEvent(
  db: ClientBase,
  input: AppendAgentExecutionEventInput,
): Promise<AgentExecutionEvent> {
  return runInTransaction(db, () => appendAgentExecutionEventInTransaction(db, input));
}

export async function beginAgentExecution(
  db: ClientBase,
  executionId: string,
): Promise<AgentExecution | null> {
  return runInTransaction(db, async () => {
    const { rows } = await db.query<ExecutionRow>(
      `update ai.agent_execution
          set status = 'RUNNING', started_at = coalesce(started_at, clock_timestamp())
        where id = $1::uuid and status = 'QUEUED' and cancellation_requested_at is null
          and deadline > clock_timestamp()
        returning ${EXECUTION_COLUMNS}`,
      [executionId],
    );
    const row = rows[0];
    if (!row) return null;
    await appendAgentExecutionEventInTransaction(db, {
      executionId,
      type: 'EXECUTION_STARTED',
      actorId: row.initiatedBy,
      payload: { workflowVersion: row.workflowVersion },
    });
    return executionDto(row);
  });
}

export async function requestAgentExecutionCancellation(
  db: ClientBase,
  input: RequestAgentExecutionCancellationInput,
): Promise<AgentExecution> {
  if (input.reason !== undefined && (input.reason.trim().length < 1 || input.reason.length > 1000)) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Cancellation reason must contain between 1 and 1000 characters',
    );
  }
  await runInTransaction(db, async () => {
    const { rows } = await db.query<ExecutionRow>(
      `select ${EXECUTION_COLUMNS} from ai.agent_execution where id = $1::uuid for update`,
      [input.executionId],
    );
    const current = rows[0];
    if (!current) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent execution');
    if (['CANCELLED', 'SUCCEEDED', 'FAILED', 'PARTIAL', 'RECONCILIATION_REQUIRED'].includes(current.status)) {
      return;
    }
    const actorId = input.actorId ?? current.initiatedBy;
    if (current.status === 'QUEUED') {
      await db.query(
        `update ai.agent_execution
            set status = 'CANCELLED', cancellation_requested_at = clock_timestamp(),
                completed_at = clock_timestamp()
          where id = $1::uuid`,
        [current.id],
      );
      const steps = await db.query<StepRow>(
        `select ${STEP_COLUMNS} from ai.agent_execution_step
          where execution_id = $1::uuid and status in ('PENDING', 'READY', 'RUNNING', 'RETRY_WAIT')
          order by step_key for update`,
        [current.id],
      );
      for (const step of steps.rows) {
        await transitionAgentExecutionStepInTransaction(db, {
          executionId: current.id,
          stepKey: step.stepKey,
          expectedStatus: step.status,
          status: 'CANCELLED',
          actorId,
        });
      }
      await db.query(
        `update ops.job set status = 'CANCELLED', completed_at = clock_timestamp()
          where idempotency_key = $1 and status = 'QUEUED'`,
        [`agent-execution:${current.id}`],
      );
      await appendAgentExecutionEventInTransaction(db, {
        executionId: current.id,
        type: 'EXECUTION_CANCELLATION_REQUESTED',
        actorId,
        payload: { reason: input.reason ?? null },
      });
      await appendAgentExecutionEventInTransaction(db, {
        executionId: current.id,
        type: 'EXECUTION_CANCELLED',
        actorId,
        payload: { reason: input.reason ?? null },
      });
      return;
    }
    if (current.status !== 'CANCELLING' || current.cancellationRequestedAt === null) {
      await db.query(
        `update ai.agent_execution set status = 'CANCELLING',
                cancellation_requested_at = coalesce(cancellation_requested_at, clock_timestamp())
          where id = $1::uuid`,
        [current.id],
      );
      await appendAgentExecutionEventInTransaction(db, {
        executionId: current.id,
        type: 'EXECUTION_CANCELLATION_REQUESTED',
        actorId,
        payload: { reason: input.reason ?? null },
      });
    }
  });
  return loadExecution(db, input.executionId).then(executionDto);
}

export async function getAgentExecutionEvents(
  db: ClientBase,
  executionId: string,
): Promise<AgentExecutionEvent[]> {
  const { rows } = await db.query<EventRow>(
    `select id::text as id, execution_id::text as "executionId", sequence, type, payload,
            actor_id::text as "actorId", created_at as "createdAt"
       from ai.agent_execution_event where execution_id = $1::uuid order by sequence`,
    [executionId],
  );
  return rows.map(eventDto);
}

export async function getAgentExecutionDetail(
  db: ClientBase,
  executionId: string,
): Promise<AgentExecutionDetail> {
  const execution = await loadExecution(db, executionId);
  const [steps, events, children, reports] = await Promise.all([
    db.query<StepRow>(
      `select ${STEP_COLUMNS} from ai.agent_execution_step
        where execution_id = $1::uuid order by step_key`,
      [executionId],
    ),
    db.query<EventRow>(
      `select id::text as id, execution_id::text as "executionId", sequence, type, payload,
              actor_id::text as "actorId", created_at as "createdAt"
         from ai.agent_execution_event where execution_id = $1::uuid order by sequence`,
      [executionId],
    ),
    db.query<{ id: string }>(
      'select id::text as id from ai.agent_execution where parent_execution_id = $1::uuid order by created_at, id',
      [executionId],
    ),
    db.query<{ id: string }>(
      'select id::text as id from ai.agent_research_report where execution_id = $1::uuid order by created_at, id',
      [executionId],
    ),
  ]);
  return {
    execution: executionDto(execution),
    steps: steps.rows.map(stepDto),
    events: events.rows.map(eventDto),
    childExecutionIds: children.rows.map((row) => row.id),
    reportIds: reports.rows.map((row) => row.id),
  };
}

export async function listAgentExecutions(
  db: ClientBase,
  query: ListAgentExecutionsQuery = {},
): Promise<ListAgentExecutionsResult> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Execution limit must be between 1 and 100');
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.workflowId) {
    params.push(query.workflowId);
    conditions.push(`e.workflow_id = $${params.length}::uuid`);
  }
  if (query.parentExecutionId) {
    params.push(query.parentExecutionId);
    conditions.push(`e.parent_execution_id = $${params.length}::uuid`);
  }
  if (query.agentId) {
    params.push(query.agentId);
    conditions.push(`exists (
      select 1
        from ai.agent_execution_step es
        join ai.agent_workflow_step ws
          on ws.workflow_id = es.workflow_id and ws.step_key = es.step_key
        join ai.agent a on a.code = ws.config->>'agentCode'
       where es.execution_id = e.id and a.id = $${params.length}::uuid
    )`);
  }
  if (query.status) {
    params.push(query.status);
    conditions.push(`e.status = $${params.length}`);
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    params.push(cursor.createdAt.toISOString(), cursor.id);
    conditions.push(
      `(date_trunc('milliseconds', e.created_at), e.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    );
  }
  params.push(limit + 1);
  const { rows } = await db.query<ExecutionRow>(
    `select ${EXECUTION_COLUMNS} from ai.agent_execution e
      ${conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''}
      order by date_trunc('milliseconds', e.created_at) desc, e.id desc
      limit $${params.length}`,
    params,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(executionDto),
    nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

export async function claimAgentExecutionStep(
  db: ClientBase,
  executionId: string,
  stepKey: string,
  actorId: string | null = null,
): Promise<AgentExecutionStep | null> {
  return runInTransaction(db, async () => {
    const { rows } = await db.query<StepRow>(
      `update ai.agent_execution_step
          set status = 'RUNNING', attempt_count = attempt_count + 1,
              started_at = coalesce(started_at, clock_timestamp()), ended_at = null,
              output = null, error = null
        where execution_id = $1::uuid and step_key = $2 and status = 'READY'
        returning ${STEP_COLUMNS}`,
      [executionId, stepKey],
    );
    const row = rows[0];
    if (!row) return null;
    await appendAgentExecutionEventInTransaction(db, {
      executionId,
      type: 'STEP_STARTED',
      actorId,
      payload: { stepKey, attemptCount: row.attemptCount },
    });
    return stepDto(row);
  });
}

export async function transitionAgentExecutionStepInTransaction(
  db: ClientBase,
  input: TransitionAgentExecutionStepInput,
): Promise<AgentExecutionStep | null> {
  const terminal = ['SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED'].includes(input.status);
  const attemptEnded = terminal || input.status === 'RETRY_WAIT';
  const { rows } = await db.query<StepRow>(
    `update ai.agent_execution_step
        set status = $3, output = $4::jsonb, error = $5::jsonb,
            ended_at = case when $6 then clock_timestamp() else null end
      where execution_id = $1::uuid and step_key = $2 and status = $7
      returning ${STEP_COLUMNS}`,
    [
      input.executionId,
      input.stepKey,
      input.status,
      input.output === undefined ? null : input.output === null ? null : jsonb(input.output),
      input.error === undefined ? null : input.error === null ? null : jsonb(input.error),
      attemptEnded,
      input.expectedStatus,
    ],
  );
  const row = rows[0];
  if (!row) return null;
  await appendAgentExecutionEventInTransaction(db, {
    executionId: input.executionId,
    type: `STEP_${input.status}`,
    actorId: input.actorId ?? null,
    payload: {
      stepKey: input.stepKey,
      attemptCount: row.attemptCount,
      ...(input.metadata ?? {}),
    },
  });
  return stepDto(row);
}

export async function transitionAgentExecutionStep(
  db: ClientBase,
  input: TransitionAgentExecutionStepInput,
): Promise<AgentExecutionStep | null> {
  return runInTransaction(db, () => transitionAgentExecutionStepInTransaction(db, input));
}

export async function recoverAgentExecutionSteps(
  db: ClientBase,
  executionId: string,
  actorId: string | null = null,
): Promise<AgentExecutionStep[]> {
  return runInTransaction(db, async () => {
    const { rows } = await db.query<StepRow>(
      `select ${STEP_COLUMNS} from ai.agent_execution_step
        where execution_id = $1::uuid and status = 'RUNNING' order by step_key for update`,
      [executionId],
    );
    const recovered: AgentExecutionStep[] = [];
    for (const row of rows) {
      const updated = await transitionAgentExecutionStepInTransaction(db, {
        executionId,
        stepKey: row.stepKey,
        expectedStatus: 'RUNNING',
        status: 'READY',
        actorId,
        metadata: { recovered: true },
      });
      if (updated) recovered.push(updated);
    }
    return recovered;
  });
}

export async function promoteRetryWaits(
  db: ClientBase,
  executionId: string,
  actorId: string | null = null,
): Promise<AgentExecutionStep[]> {
  return runInTransaction(db, async () => {
    const { rows } = await db.query<StepRow>(
      `select ${STEP_COLUMNS} from ai.agent_execution_step
        where execution_id = $1::uuid and status = 'RETRY_WAIT' order by step_key for update`,
      [executionId],
    );
    const promoted: AgentExecutionStep[] = [];
    for (const row of rows) {
      const updated = await transitionAgentExecutionStepInTransaction(db, {
        executionId,
        stepKey: row.stepKey,
        expectedStatus: 'RETRY_WAIT',
        status: 'READY',
        actorId,
        metadata: { recovered: true },
      });
      if (updated) promoted.push(updated);
    }
    return promoted;
  });
}

export async function prepareAgentExecutionSteps(
  db: ClientBase,
  execution: AgentExecution,
  actorId: string | null = null,
): Promise<AgentExecutionStep[]> {
  const workflow = await getAgentWorkflow(db, execution.workflowId, execution.workflowVersion);
  const definition = workflow.definition as AgentWorkflowDefinition;
  return runInTransaction(db, async () => {
    const { rows } = await db.query<StepRow>(
      `select ${STEP_COLUMNS} from ai.agent_execution_step
        where execution_id = $1::uuid order by step_key for update`,
      [execution.id],
    );
    const states = Object.fromEntries(rows.map((row) => [row.stepKey, row.status]));
    const readyKeys = new Set(readyWorkflowSteps(definition, states).map((step) => step.key));
    const changed: AgentExecutionStep[] = [];
    for (const row of rows) {
      if (row.status !== 'PENDING') continue;
      const step = definition.steps.find((candidate) => candidate.key === row.stepKey);
      if (!step) throw new DomainError('RESOURCE_CONFLICT', 'Execution step has no workflow definition');
      const dependenciesSatisfied = step.dependsOn.every((dependency) => {
        const status = states[dependency];
        return status === 'SUCCEEDED' || status === 'SKIPPED';
      });
      if (!dependenciesSatisfied) continue;
      const shouldRun = step.kind !== 'CONDITION' || evaluateWorkflowCondition(step.condition, states);
      if (!shouldRun && !readyKeys.has(step.key)) {
        const skipped = await transitionAgentExecutionStepInTransaction(db, {
          executionId: execution.id,
          stepKey: step.key,
          expectedStatus: 'PENDING',
          status: 'SKIPPED',
          actorId,
          metadata: { condition: step.kind === 'CONDITION' ? step.condition : undefined },
        });
        if (skipped) {
          changed.push(skipped);
          states[step.key] = 'SKIPPED';
        }
      } else if (shouldRun) {
        const ready = await transitionAgentExecutionStepInTransaction(db, {
          executionId: execution.id,
          stepKey: step.key,
          expectedStatus: 'PENDING',
          status: 'READY',
          actorId,
        });
        if (ready) {
          changed.push(ready);
          states[step.key] = 'READY';
        }
      }
    }
    return changed;
  });
}

export async function finalizeAgentExecution(
  db: ClientBase,
  input: FinalizeAgentExecutionInput,
): Promise<AgentExecution> {
  await runInTransaction(db, async () => {
    const { rows } = await db.query<ExecutionRow>(
      `select ${EXECUTION_COLUMNS} from ai.agent_execution where id = $1::uuid for update`,
      [input.executionId],
    );
    const execution = rows[0];
    if (!execution) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent execution');
    if (
      ['CANCELLED', 'SUCCEEDED', 'FAILED', 'PARTIAL', 'RECONCILIATION_REQUIRED'].includes(execution.status)
    ) {
      return;
    }
    const steps = await db.query<StepRow>(
      `select ${STEP_COLUMNS} from ai.agent_execution_step where execution_id = $1::uuid order by step_key`,
      [input.executionId],
    );
    const statuses = steps.rows.map((row) => row.status);
    if (
      input.status !== 'CANCELLED' &&
      statuses.some((status) => ['PENDING', 'READY', 'RUNNING', 'RETRY_WAIT'].includes(status))
    ) {
      throw new DomainError('RESOURCE_CONFLICT', 'Cannot finalize an execution with unfinished steps');
    }
    if (
      input.status === 'SUCCEEDED' &&
      statuses.some((status) => !['SUCCEEDED', 'SKIPPED'].includes(status))
    ) {
      throw new DomainError('RESOURCE_CONFLICT', 'Execution has unsuccessful steps');
    }
    if (
      input.status === 'CANCELLED' &&
      execution.cancellationRequestedAt === null &&
      execution.status !== 'CANCELLING'
    ) {
      throw new DomainError('RESOURCE_CONFLICT', 'Execution cancellation was not requested');
    }
    if (input.status === 'RECONCILIATION_REQUIRED' && input.remoteOutcomeState !== 'UNKNOWN') {
      throw new DomainError('VALIDATION_FAILED', 'Reconciliation requires an unknown remote outcome');
    }
    if (input.status === 'FAILED' || input.status === 'PARTIAL') {
      if (!statuses.some((status) => status === 'FAILED' || status === 'CANCELLED') && !input.reason) {
        throw new DomainError('RESOURCE_CONFLICT', 'Failed execution requires a persisted failure outcome');
      }
    }
    if (input.status === 'CANCELLED') {
      for (const step of steps.rows.filter(
        (row) => !['SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED'].includes(row.status),
      )) {
        await transitionAgentExecutionStepInTransaction(db, {
          executionId: input.executionId,
          stepKey: step.stepKey,
          expectedStatus: step.status,
          status: 'CANCELLED',
          actorId: input.actorId ?? execution.initiatedBy,
        });
      }
    }
    await db.query(
      `update ai.agent_execution set status = $2, completed_at = clock_timestamp(),
              remote_outcome_state = coalesce($3, remote_outcome_state)
        where id = $1::uuid`,
      [input.executionId, input.status, input.remoteOutcomeState ?? null],
    );
    await appendAgentExecutionEventInTransaction(db, {
      executionId: input.executionId,
      type: `EXECUTION_${input.status}`,
      actorId: input.actorId ?? execution.initiatedBy,
      payload: input.reason ?? {},
    });
  });
  return executionDto(await loadExecution(db, input.executionId));
}

export async function recordAgentMessage(db: ClientBase, input: AgentMessage): Promise<string> {
  const parsed = agentMessageSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Agent message is invalid', { issues: parsed.error.issues });
  }
  const message = parsed.data;
  const { rows } = await db.query<{ id: string }>(
    `insert into ai.agent_message (
       schema_version, workflow_id, execution_id, source_agent_version_id,
       destination_agent_version_id, type, correlation_id, causation_id, payload)
     values ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::uuid, $8::uuid, $9::jsonb)
     returning id::text as id`,
    [
      message.schemaVersion,
      message.workflowId,
      message.executionId,
      message.sourceAgentVersionId,
      message.destinationAgentVersionId,
      message.type,
      message.correlationId,
      message.causationId,
      JSON.stringify(message.payload),
    ],
  );
  return rows[0]!.id;
}
