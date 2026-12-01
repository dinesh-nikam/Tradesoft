import type { ClientBase } from 'pg';
import {
  agentToolDefinitionSchema,
  agentToolErrorSchema,
  agentToolOutputSchema,
  type AgentToolDefinition,
  type AgentToolError,
  type AgentToolOutput,
  type AgentToolRateLimit,
  type ApprovedAgentToolCode,
} from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';
import { createScannerRun, getScannerRun, getScannerRunResults } from '../analytics/scanners.ts';
import { getBacktestEquity, getBacktestRun, getBacktestTrades } from '../backtest/index.ts';
import { getInstrument, resolveSymbol } from '../reference/index.ts';
import { canonicalJson, jsonb, runInTransaction, sha256 } from './internal.ts';
import { recordAgentAudit } from './audit.ts';

export const AGENT_STANDARD_INDICATOR_PARAMS_HASH = 'a4f9b2c8e10d3715';

/** Canonical digest used for tool arguments and replayable results. */
export function agentToolDigest(value: unknown): string {
  return sha256(canonicalJson(value));
}

const STANDARD_INDICATOR_CODES = new Set([
  'SMA_20',
  'SMA_50',
  'SMA_200',
  'EMA_20',
  'EMA_50',
  'RSI_14',
  'ADX_14',
  'DI_PLUS_14',
  'DI_MINUS_14',
  'ATR_14',
  'BB_UPPER_20_2',
  'BB_MIDDLE_20_2',
  'BB_LOWER_20_2',
  'AVG_VOLUME_5',
  'AVG_VOLUME_10',
  'AVG_VOLUME_20',
  'AVG_VOLUME_50',
]);

export type ToolInvocationAuthorizationDecision =
  'ALLOWED' | 'ACTOR_FORBIDDEN' | 'AGENT_FORBIDDEN' | 'SCOPE_FORBIDDEN';

export type ToolInvocationOutcome =
  'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'RATE_LIMITED' | 'REJECTED' | 'UNKNOWN';

export interface ApprovedToolInvocationContext {
  executionId: string;
  workflowId: string;
  stepKey: string;
  actorId: string;
  agentVersionId: string;
  requestedAgentVersionId: string;
  agentId: string;
  providerId: string;
  actorPermissions: string[];
  agentPermissions: string[];
  tool: AgentToolDefinition;
  parameterScope: Record<string, unknown> | null;
  authorizationDecision: ToolInvocationAuthorizationDecision;
}

export interface ToolInvocationReplay {
  id: string;
  actorId: string;
  agentVersionId: string;
  stepKey: string;
  argumentDigest: string;
  resultDigest: string | null;
  outcome: ToolInvocationOutcome;
  error: AgentToolError | null;
  output: AgentToolOutput | null;
}

export interface StartApprovedToolInvocationInput {
  context: ApprovedToolInvocationContext;
  argumentDigest: string;
  rateLimitBucket: string;
  idempotencyKey: string | null;
}

export type StartApprovedToolInvocationResult =
  | { kind: 'STARTED'; invocationId: string }
  | { kind: 'REPLAY'; replay: ToolInvocationReplay }
  | { kind: 'RATE_LIMITED'; invocationId: string; retryAfterSeconds: number };

export interface RecordRejectedToolInvocationInput {
  context: ApprovedToolInvocationContext;
  authorizationDecision: ToolInvocationAuthorizationDecision;
  argumentDigest: string;
  rateLimitBucket: string;
  idempotencyKey: string | null;
  error: AgentToolError;
}

export interface RecordRejectedToolInvocationResult {
  invocationId: string;
  replay: ToolInvocationReplay | null;
}

export type CompleteApprovedToolInvocationInput = {
  invocationId: string;
  executionId: string;
  agentId: string;
  agentVersionId: string;
  actorId: string;
  toolCode: ApprovedAgentToolCode;
  toolVersion: number;
  argumentDigest: string;
  latencyMs: number;
} & (
  | { outcome: 'SUCCEEDED'; output: AgentToolOutput; resultDigest: string }
  | { outcome: 'FAILED' | 'TIMED_OUT'; error: AgentToolError }
);

interface ExecutionStepRow {
  workflowId: string;
  pinnedAgentVersionId: string | null;
}

interface AgentVersionContextRow {
  id: string;
  agentId: string;
  providerId: string;
  agentStatus: string;
}

interface ActorContextRow {
  status: string;
  permissions: string[];
}

interface ToolDefinitionRow {
  id: string;
  code: ApprovedAgentToolCode;
  version: number;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  requiredPermissions: string[];
  timeoutMs: number;
  rateLimit: AgentToolRateLimit;
  idempotencyPolicy: 'SAFE_RETRY' | 'RESOURCE_BACKED';
  auditPolicy: 'ALL_INVOCATIONS' | 'MUTATIONS_AND_FAILURES';
  errorContract: AgentToolError;
  implementationKind: 'STORED_READ' | 'DETERMINISTIC_ENGINE' | 'PERSISTED_RUN';
  isEnabled: boolean;
  createdAt: Date;
  parameterScope: Record<string, unknown> | null;
  granted: boolean;
}

interface InvocationReplayRow {
  id: string;
  actorId: string;
  agentVersionId: string;
  stepKey: string;
  argumentDigest: string;
  resultDigest: string | null;
  outcome: ToolInvocationOutcome;
  error: unknown;
  metadata: unknown;
}

export interface AgentMarketOverviewInput {
  groupCode?: string | undefined;
  asOf?: string | undefined;
}

export interface AgentInstrumentDataInput {
  instrumentId?: string | undefined;
  symbol?: string | undefined;
  exchangeCode?: string | undefined;
}

export interface AgentHistoricalCandlesInput {
  instrumentId: string;
  timeframe: string;
  from: string;
  to: string;
  limit: number;
}

export interface AgentStoredIndicatorsInput {
  instrumentId: string;
  timeframe: string;
  indicators: string[];
  from?: string | undefined;
  to?: string | undefined;
}

export interface AgentStoredRenkoInput {
  instrumentId: string;
  timeframe: string;
  brickPct: string;
  priceSource: 'CLOSE' | 'HIGH_LOW';
}

export interface AgentSectorBreadthInput {
  groupCode?: string | undefined;
  asOf?: string | undefined;
}

export interface AgentScannerResultsInput {
  scannerRunId: string;
}

export interface AgentStrategyPerformanceInput {
  runId: string;
}

export interface AgentMarketDataHealthInput {
  exchangeCode?: string | undefined;
  asOf?: string | undefined;
}

function dateInstant(date: string): string {
  return `${date}T00:00:00.000Z`;
}

function followingDateInstant(date: string): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString();
}

function instant(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function provenance(
  dataset: string,
  source: string,
  asOf: string | null,
  computedAt: string | null,
): AgentToolOutput['provenance'][number] {
  return { dataset, source, asOf, computedAt };
}

function toolOutput(
  data: Record<string, unknown>,
  sources: AgentToolOutput['provenance'],
  asOf: string | null,
): AgentToolOutput {
  return agentToolOutputSchema.parse({ data, provenance: sources, asOf });
}

function idempotencyLockKey(input: {
  executionId: string;
  toolDefinitionId: string;
  idempotencyKey: string | null;
}): string | null {
  if (!input.idempotencyKey) return null;
  return `agent-tool-idem:${input.executionId}:${input.toolDefinitionId}:${input.idempotencyKey}`;
}

async function acquireIdempotencyLock(
  db: ClientBase,
  input: { executionId: string; toolDefinitionId: string; idempotencyKey: string | null },
): Promise<void> {
  const key = idempotencyLockKey(input);
  if (key) await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
}

export async function loadApprovedToolInvocationContext(
  db: ClientBase,
  input: {
    actorId: string;
    agentVersionId: string;
    executionId: string;
    stepKey: string;
    toolCode: ApprovedAgentToolCode;
  },
): Promise<ApprovedToolInvocationContext> {
  const step = await db.query<ExecutionStepRow>(
    `select e.workflow_id::text as "workflowId", s.agent_version_id::text as "pinnedAgentVersionId"
       from ai.agent_execution_step s
       join ai.agent_execution e on e.id = s.execution_id
      where s.execution_id = $1::uuid and s.step_key = $2`,
    [input.executionId, input.stepKey],
  );
  const stepRow = step.rows[0];
  if (!stepRow) throw new DomainError('RESOURCE_NOT_FOUND', 'Agent execution step was not found');

  const actor = await db.query<ActorContextRow>(
    `select u.status,
            coalesce(array_agg(distinct p.code) filter (where p.code is not null), '{}') as permissions
       from iam.app_user u
       left join iam.user_role ur on ur.user_id = u.id
       left join iam.role r on r.id = ur.role_id
       left join iam.role_permission rp on rp.role_id = r.id
       left join iam.permission p on p.id = rp.permission_id
      where u.id = $1::uuid
      group by u.status`,
    [input.actorId],
  );
  const actorRow = actor.rows[0];
  if (!actorRow) throw new DomainError('RESOURCE_NOT_FOUND', 'Actor was not found');

  const versionIds = [...new Set([input.agentVersionId, stepRow.pinnedAgentVersionId])].filter(
    (value): value is string => value !== null,
  );
  const versions = await db.query<AgentVersionContextRow>(
    `select v.id::text as id, v.agent_id::text as "agentId", v.provider_id::text as "providerId",
            a.status as "agentStatus"
       from ai.agent_version v
       join ai.agent a on a.id = v.agent_id
      where v.id = any($1::uuid[])`,
    [versionIds],
  );
  const requestedVersion = versions.rows.find((row) => row.id === input.agentVersionId);
  if (!requestedVersion) throw new DomainError('RESOURCE_NOT_FOUND', 'Agent version was not found');
  const effectiveVersion = stepRow.pinnedAgentVersionId
    ? versions.rows.find((row) => row.id === stepRow.pinnedAgentVersionId)
    : undefined;
  if (stepRow.pinnedAgentVersionId && !effectiveVersion) {
    throw new DomainError('RESOURCE_NOT_FOUND', 'Pinned agent version was not found');
  }
  const version = effectiveVersion ?? requestedVersion;

  const toolResult = await db.query<ToolDefinitionRow>(
    `select t.id::text as id, t.code, t.version, t.description,
            t.input_schema as "inputSchema", t.output_schema as "outputSchema",
            t.required_permissions as "requiredPermissions", t.timeout_ms as "timeoutMs",
            t.rate_limit_policy as "rateLimit", t.idempotency_policy as "idempotencyPolicy",
            t.audit_policy as "auditPolicy", t.error_contract as "errorContract",
            t.implementation_kind as "implementationKind", t.is_enabled as "isEnabled",
            t.created_at as "createdAt", g.parameter_scope as "parameterScope",
            g.agent_version_id is not null as granted
       from ai.agent_tool_definition t
       left join ai.agent_tool_grant g
         on g.tool_definition_id = t.id and g.agent_version_id = $2::uuid
      where t.code = $1
      order by g.agent_version_id is not null desc, t.is_enabled desc, t.version desc
      limit 1`,
    [input.toolCode, stepRow.pinnedAgentVersionId],
  );
  const toolRow = toolResult.rows[0];
  if (!toolRow) throw new DomainError('RESOURCE_NOT_FOUND', 'Approved tool definition was not found');
  const tool = agentToolDefinitionSchema.parse({
    id: toolRow.id,
    code: toolRow.code,
    version: toolRow.version,
    description: toolRow.description,
    inputSchema: toolRow.inputSchema,
    outputSchema: toolRow.outputSchema,
    requiredPermissions: toolRow.requiredPermissions,
    timeoutMs: toolRow.timeoutMs,
    rateLimit: toolRow.rateLimit,
    idempotencyPolicy: toolRow.idempotencyPolicy,
    auditPolicy: toolRow.auditPolicy,
    errorContract: toolRow.errorContract,
    implementationKind: toolRow.implementationKind,
    isEnabled: toolRow.isEnabled,
    createdAt: toolRow.createdAt.toISOString(),
  });

  const permissions = await db.query<{ permission: string }>(
    `select permission from ai.agent_permission where agent_version_id = $1::uuid order by permission`,
    [version.id],
  );
  const agentPermissions = permissions.rows.map((row) => row.permission);
  const actorPermissions = actorRow.permissions;
  const actorAllowed =
    actorRow.status === 'ACTIVE' &&
    tool.requiredPermissions.every((permission) => actorPermissions.includes(permission));
  const pinMatches = stepRow.pinnedAgentVersionId === input.agentVersionId;
  const agentAllowed =
    pinMatches &&
    version.agentStatus === 'ACTIVE' &&
    toolRow.granted &&
    tool.isEnabled &&
    tool.requiredPermissions.every((permission) => agentPermissions.includes(permission));
  const authorizationDecision: ToolInvocationAuthorizationDecision = !actorAllowed
    ? 'ACTOR_FORBIDDEN'
    : !agentAllowed
      ? 'AGENT_FORBIDDEN'
      : 'ALLOWED';

  return {
    executionId: input.executionId,
    workflowId: stepRow.workflowId,
    stepKey: input.stepKey,
    actorId: input.actorId,
    agentVersionId: version.id,
    requestedAgentVersionId: input.agentVersionId,
    agentId: version.agentId,
    providerId: version.providerId,
    actorPermissions,
    agentPermissions,
    tool,
    parameterScope: pinMatches ? toolRow.parameterScope : null,
    authorizationDecision,
  };
}

function parseReplay(row: InvocationReplayRow): ToolInvocationReplay {
  let parsedError: AgentToolError | null = null;
  if (row.error !== null) {
    const candidate = agentToolErrorSchema.safeParse(row.error);
    if (!candidate.success) {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored tool invocation error is invalid');
    }
    parsedError = candidate.data;
  }
  let output: AgentToolOutput | null = null;
  if (row.outcome === 'SUCCEEDED') {
    if (!row.resultDigest || !isRecord(row.metadata) || typeof row.metadata.outputCanonical !== 'string') {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored tool invocation has no replayable output');
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(row.metadata.outputCanonical);
    } catch {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored tool invocation output is invalid');
    }
    const parsedOutput = agentToolOutputSchema.safeParse(decoded);
    if (!parsedOutput.success) {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored tool invocation output is invalid');
    }
    if (sha256(canonicalJson(parsedOutput.data)) !== row.resultDigest) {
      throw new DomainError('RESOURCE_CONFLICT', 'Stored tool invocation result digest does not match');
    }
    output = parsedOutput.data;
  }
  return {
    id: row.id,
    actorId: row.actorId,
    agentVersionId: row.agentVersionId,
    stepKey: row.stepKey,
    argumentDigest: row.argumentDigest,
    resultDigest: row.resultDigest,
    outcome: row.outcome,
    error: parsedError,
    output,
  };
}

export async function findToolInvocationReplay(
  db: ClientBase,
  input: {
    executionId: string;
    toolDefinitionId: string;
    idempotencyKey: string | null;
  },
): Promise<ToolInvocationReplay | null> {
  if (!input.idempotencyKey) return null;
  const { rows } = await db.query<InvocationReplayRow>(
    `select i.id::text as id, i.actor_id::text as "actorId",
            i.agent_version_id::text as "agentVersionId", i.step_key as "stepKey",
            i.argument_digest as "argumentDigest", i.result_digest as "resultDigest",
            i.outcome, i.error, e.metadata
       from ai.tool_invocation i
       left join audit.audit_event e
         on e.id = i.audit_event_id and e.occurred_at = i.audit_event_occurred_at
      where i.execution_id = $1::uuid and i.tool_definition_id = $2::uuid
        and i.idempotency_key = $3`,
    [input.executionId, input.toolDefinitionId, input.idempotencyKey],
  );
  return rowIsPresent(rows[0]) ? parseReplay(rows[0]) : null;
}

function rowIsPresent<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertToolInvocationReplayMatches(
  replay: ToolInvocationReplay,
  expected: {
    actorId: string;
    agentVersionId: string;
    stepKey: string;
    argumentDigest: string;
  },
): void {
  if (
    replay.actorId !== expected.actorId ||
    replay.agentVersionId !== expected.agentVersionId ||
    replay.stepKey !== expected.stepKey ||
    replay.argumentDigest !== expected.argumentDigest
  ) {
    throw new DomainError(
      'IDEMPOTENCY_KEY_REUSED',
      'Idempotency key was already used for a different request',
    );
  }
}

interface InsertInvocationInput {
  context: ApprovedToolInvocationContext;
  authorizationDecision: ToolInvocationAuthorizationDecision;
  argumentDigest: string;
  resultDigest: string | null;
  rateLimitBucket: string;
  idempotencyKey: string | null;
  outcome: ToolInvocationOutcome;
  latencyMs: number | null;
  error: AgentToolError | null;
}

async function insertInvocation(db: ClientBase, input: InsertInvocationInput): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into ai.tool_invocation (
       execution_id, step_key, tool_definition_id, actor_id, agent_version_id,
       authorization_decision, argument_digest, result_digest, rate_limit_bucket,
       idempotency_key, outcome, latency_ms, error)
     values ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
     returning id::text as id`,
    [
      input.context.executionId,
      input.context.stepKey,
      input.context.tool.id,
      input.context.actorId,
      input.context.agentVersionId,
      input.authorizationDecision,
      input.argumentDigest,
      input.resultDigest,
      input.rateLimitBucket,
      input.idempotencyKey,
      input.outcome,
      input.latencyMs,
      input.error ? jsonb(input.error) : null,
    ],
  );
  return rows[0]!.id;
}

async function linkInvocationAudit(
  db: ClientBase,
  input: {
    invocationId: string;
    context: ApprovedToolInvocationContext;
    action: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const link = await recordAgentAudit(db, {
    executionId: input.context.executionId,
    agentId: input.context.agentId,
    agentVersionId: input.context.agentVersionId,
    actorId: input.context.actorId,
    action: input.action,
    entityType: 'tool_invocation',
    metadata: {
      ...input.metadata,
      invocationId: input.invocationId,
      toolCode: input.context.tool.code,
      toolVersion: input.context.tool.version,
    },
  });
  await db.query(
    `update ai.tool_invocation set audit_event_id = $2::bigint, audit_event_occurred_at = $3::timestamptz
      where id = $1::uuid`,
    [input.invocationId, link.auditEventId, link.auditEventOccurredAt],
  );
}

export async function recordRejectedToolInvocation(
  db: ClientBase,
  input: RecordRejectedToolInvocationInput,
): Promise<RecordRejectedToolInvocationResult> {
  return runInTransaction(db, async () => {
    await acquireIdempotencyLock(db, {
      executionId: input.context.executionId,
      toolDefinitionId: input.context.tool.id,
      idempotencyKey: input.idempotencyKey,
    });
    const replay = await findToolInvocationReplay(db, {
      executionId: input.context.executionId,
      toolDefinitionId: input.context.tool.id,
      idempotencyKey: input.idempotencyKey,
    });
    if (replay) {
      assertToolInvocationReplayMatches(replay, {
        actorId: input.context.actorId,
        agentVersionId: input.context.requestedAgentVersionId,
        stepKey: input.context.stepKey,
        argumentDigest: input.argumentDigest,
      });
      return { invocationId: replay.id, replay };
    }
    const invocationId = await insertInvocation(db, {
      context: input.context,
      authorizationDecision: input.authorizationDecision,
      argumentDigest: input.argumentDigest,
      resultDigest: null,
      rateLimitBucket: input.rateLimitBucket,
      idempotencyKey: input.idempotencyKey,
      outcome: 'REJECTED',
      latencyMs: 0,
      error: input.error,
    });
    await linkInvocationAudit(db, {
      invocationId,
      context: input.context,
      action: 'agent.tool_rejected',
      metadata: {
        authorizationDecision: input.authorizationDecision,
        argumentDigest: input.argumentDigest,
        error: input.error,
      },
    });
    return { invocationId, replay: null };
  });
}

export async function startApprovedToolInvocation(
  db: ClientBase,
  input: StartApprovedToolInvocationInput,
): Promise<StartApprovedToolInvocationResult> {
  return runInTransaction(db, async () => {
    await acquireIdempotencyLock(db, {
      executionId: input.context.executionId,
      toolDefinitionId: input.context.tool.id,
      idempotencyKey: input.idempotencyKey,
    });
    const replay = await findToolInvocationReplay(db, {
      executionId: input.context.executionId,
      toolDefinitionId: input.context.tool.id,
      idempotencyKey: input.idempotencyKey,
    });
    if (replay) {
      assertToolInvocationReplayMatches(replay, {
        actorId: input.context.actorId,
        agentVersionId: input.context.requestedAgentVersionId,
        stepKey: input.context.stepKey,
        argumentDigest: input.argumentDigest,
      });
      return { kind: 'REPLAY', replay };
    }

    const policy = input.context.tool.rateLimit;
    const { rows } = await db.query<{ hits: number; windowStart: Date }>(
      `insert into ops.rate_limit_counter (bucket_key, window_start, hits)
       values (
         $1,
         to_timestamp(floor(extract(epoch from now()) / $2) * $2),
         1
       )
       on conflict (bucket_key, window_start)
       do update set hits = ops.rate_limit_counter.hits + 1
       returning hits, window_start as "windowStart"`,
      [input.rateLimitBucket, policy.windowSeconds],
    );
    const counter = rows[0]!;
    if (counter.hits > policy.limit) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((counter.windowStart.getTime() + policy.windowSeconds * 1000 - Date.now()) / 1000),
      );
      const error: AgentToolError = {
        code: 'RATE_LIMITED',
        message: 'Approved tool rate limit exceeded',
        retryable: true,
        details: { retryAfterSeconds, limit: policy.limit, windowSeconds: policy.windowSeconds },
      };
      const invocationId = await insertInvocation(db, {
        context: input.context,
        authorizationDecision: 'ALLOWED',
        argumentDigest: input.argumentDigest,
        resultDigest: null,
        rateLimitBucket: input.rateLimitBucket,
        idempotencyKey: input.idempotencyKey,
        outcome: 'RATE_LIMITED',
        latencyMs: 0,
        error,
      });
      await linkInvocationAudit(db, {
        invocationId,
        context: input.context,
        action: 'agent.tool_rate_limited',
        metadata: {
          argumentDigest: input.argumentDigest,
          rateLimitBucket: input.rateLimitBucket,
          error,
        },
      });
      return { kind: 'RATE_LIMITED', invocationId, retryAfterSeconds };
    }

    const invocationId = await insertInvocation(db, {
      context: input.context,
      authorizationDecision: 'ALLOWED',
      argumentDigest: input.argumentDigest,
      resultDigest: null,
      rateLimitBucket: input.rateLimitBucket,
      idempotencyKey: input.idempotencyKey,
      outcome: 'UNKNOWN',
      latencyMs: null,
      error: null,
    });
    await linkInvocationAudit(db, {
      invocationId,
      context: input.context,
      action: 'agent.tool_invoked',
      metadata: {
        argumentDigest: input.argumentDigest,
        rateLimitBucket: input.rateLimitBucket,
      },
    });
    return { kind: 'STARTED', invocationId };
  });
}

export async function completeApprovedToolInvocation(
  db: ClientBase,
  input: CompleteApprovedToolInvocationInput,
): Promise<void> {
  await runInTransaction(db, async () => {
    const succeeded = input.outcome === 'SUCCEEDED';
    const action = succeeded
      ? 'agent.tool_succeeded'
      : input.outcome === 'TIMED_OUT'
        ? 'agent.tool_timed_out'
        : 'agent.tool_failed';
    const metadata: Record<string, unknown> = {
      argumentDigest: input.argumentDigest,
      outcome: input.outcome,
      latencyMs: input.latencyMs,
      ...(succeeded
        ? { resultDigest: input.resultDigest, outputCanonical: canonicalJson(input.output) }
        : { error: input.error }),
    };
    const link = await recordAgentAudit(db, {
      executionId: input.executionId,
      agentId: input.agentId,
      agentVersionId: input.agentVersionId,
      actorId: input.actorId,
      action,
      entityType: 'tool_invocation',
      metadata: {
        ...metadata,
        toolCode: input.toolCode,
        toolVersion: input.toolVersion,
      },
    });
    const { rowCount } = await db.query(
      `update ai.tool_invocation
          set outcome = $2, result_digest = $3, latency_ms = $4, error = $5::jsonb,
              audit_event_id = $6::bigint, audit_event_occurred_at = $7::timestamptz
        where id = $1::uuid and outcome = 'UNKNOWN'`,
      [
        input.invocationId,
        input.outcome,
        succeeded ? input.resultDigest : null,
        input.latencyMs,
        succeeded ? null : jsonb(input.error),
        link.auditEventId,
        link.auditEventOccurredAt,
      ],
    );
    if (rowCount !== 1) {
      throw new DomainError('RESOURCE_CONFLICT', 'Tool invocation is not awaiting completion');
    }
  });
}

export async function getAgentMarketOverview(
  db: ClientBase,
  input: AgentMarketOverviewInput,
): Promise<AgentToolOutput> {
  if (input.groupCode) {
    const { rows } = await db.query<{ id: string }>(
      'select id::text as id from ref.market_group where code = $1',
      [input.groupCode],
    );
    if (!rows[0]) throw new DomainError('GROUP_NOT_FOUND', 'No such market group');
  }

  const scope = `
    from md.instrument_daily_snapshot s
    join ref.instrument i on i.id = s.instrument_id
    join ref.exchange e on e.id = i.exchange_id
    where ($1::date is null or s.session_date = $1::date)
      and ($2::text is null or exists (
        select 1 from ref.market_group_member m
        join ref.market_group g on g.id = m.group_id
        where m.instrument_id = i.id and g.code = $2
          and m.added_on <= s.session_date
          and (m.removed_on is null or m.removed_on > s.session_date)
      ))`;
  const dateResult = await db.query<{ asOf: string | null }>(
    `select to_char(max(s.session_date), 'YYYY-MM-DD') as "asOf" ${scope}`,
    [input.asOf ?? null, input.groupCode ?? null],
  );
  const asOfDate = dateResult.rows[0]?.asOf ?? null;
  if (!asOfDate) throw new DomainError('DASHBOARD_NOT_READY', 'No stored daily market snapshot is available');

  const stats = await db.query<{
    instrumentCount: number;
    advances: number;
    declines: number;
    unchanged: number;
    totalVolume: string;
    totalTurnover: string | null;
    computedAt: Date | null;
  }>(
    `select count(*)::integer as "instrumentCount",
            count(*) filter (where s.change_pct > 0)::integer as advances,
            count(*) filter (where s.change_pct < 0)::integer as declines,
            count(*) filter (where s.change_pct = 0)::integer as unchanged,
            coalesce(sum(s.volume), 0)::text as "totalVolume",
            sum(s.turnover)::text as "totalTurnover", max(s.computed_at) as "computedAt" ${scope}`,
    [asOfDate, input.groupCode ?? null],
  );
  const leaders = await db.query<{
    kind: 'GAINER' | 'LOSER' | 'MOST_ACTIVE';
    instrumentId: string;
    symbol: string;
    name: string;
    exchangeCode: string;
    changePct: string | null;
    volume: string;
  }>(
    `with scoped as (
       select i.id::text as "instrumentId", i.symbol, i.name, e.code as "exchangeCode",
              s.change_pct::text as "changePct", s.volume::text as volume
         from md.instrument_daily_snapshot s
         join ref.instrument i on i.id = s.instrument_id
         join ref.exchange e on e.id = i.exchange_id
        where s.session_date = $1::date
          and ($2::text is null or exists (
            select 1 from ref.market_group_member m
            join ref.market_group g on g.id = m.group_id
            where m.instrument_id = i.id and g.code = $2
              and m.added_on <= s.session_date
              and (m.removed_on is null or m.removed_on > s.session_date)
          ))
     ), ranked as (
       select 'GAINER'::text as kind, * from scoped
         where "changePct" is not null order by ("changePct"::numeric) desc, symbol limit 5
     )
     select * from ranked
     union all
     select 'LOSER'::text as kind, * from scoped
         where "changePct" is not null order by ("changePct"::numeric) asc, symbol limit 5
     union all
     select 'MOST_ACTIVE'::text as kind, * from scoped order by volume::bigint desc, symbol limit 5`,
    [asOfDate, input.groupCode ?? null],
  );
  const breadth = await db.query<{
    groupId: string;
    groupCode: string;
    groupName: string;
    positivePct: string;
    sma5PositivePct: string | null;
    eligibleMembers: number;
    computedAt: Date;
  }>(
    `select distinct on (g.id) g.id::text as "groupId", g.code as "groupCode", g.name as "groupName",
            b.positive_pct::text as "positivePct", b.sma5_positive_pct::text as "sma5PositivePct",
            b.eligible_members as "eligibleMembers", b.computed_at as "computedAt"
       from an.breadth_snapshot b
       join ref.market_group g on g.id = b.group_id
      where b.timeframe = '1D' and b.brick_pct = 1 and b.session_date = $1::date
        and ($2::text is null or g.code = $2)
      order by g.id`,
    [asOfDate, input.groupCode ?? null],
  );
  const summary = stats.rows[0]!;
  const computedAt = [summary.computedAt, ...breadth.rows.map((row) => row.computedAt)]
    .map((value) => instant(value))
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1);
  return toolOutput(
    {
      status: 'READY',
      asOfDate,
      groupCode: input.groupCode ?? null,
      counts: {
        instruments: summary.instrumentCount,
        advances: summary.advances,
        declines: summary.declines,
        unchanged: summary.unchanged,
      },
      totalVolume: summary.totalVolume,
      totalTurnover: summary.totalTurnover,
      leaders: {
        gainers: leaders.rows.filter((row) => row.kind === 'GAINER'),
        losers: leaders.rows.filter((row) => row.kind === 'LOSER'),
        mostActive: leaders.rows.filter((row) => row.kind === 'MOST_ACTIVE'),
      },
      breadth: breadth.rows,
    },
    [
      provenance(
        'md.instrument_daily_snapshot',
        'tradesoft.market_data',
        dateInstant(asOfDate),
        computedAt ?? null,
      ),
      provenance('an.breadth_snapshot', 'tradesoft.analytics', dateInstant(asOfDate), computedAt ?? null),
    ],
    dateInstant(asOfDate),
  );
}

export async function getAgentInstrumentData(
  db: ClientBase,
  input: AgentInstrumentDataInput,
): Promise<AgentToolOutput> {
  let instrumentId = input.instrumentId;
  if (!instrumentId && input.symbol && input.exchangeCode) {
    const latest = await db.query<{ asOf: string | null }>(
      `select to_char(max(b.session_date), 'YYYY-MM-DD') as "asOf"
         from md.market_bar b
         join ref.instrument i on i.id = b.instrument_id
         join ref.exchange e on e.id = i.exchange_id
        where e.code = $1 and i.symbol = $2`,
      [input.exchangeCode, input.symbol],
    );
    const asOfDate = latest.rows[0]?.asOf;
    if (!asOfDate) {
      return toolOutput(
        {
          status: 'UNSUPPORTED',
          reasonCode: 'SYMBOL_AS_OF_REQUIRED',
          message: 'Symbol resolution requires a stored market date; supply instrumentId instead',
          selector: { symbol: input.symbol, exchangeCode: input.exchangeCode },
        },
        [provenance('ref.instrument', 'tradesoft.reference', null, null)],
        null,
      );
    }
    const resolved = await resolveSymbol(db, {
      exchangeCode: input.exchangeCode,
      symbol: input.symbol,
      asOf: asOfDate,
    });
    if (resolved.kind === 'UNKNOWN') throw new DomainError('INSTRUMENT_NOT_FOUND', 'No such instrument');
    if (resolved.kind === 'AMBIGUOUS') {
      throw new DomainError('RESOURCE_CONFLICT', 'Instrument symbol is ambiguous', {
        instrumentIds: resolved.instrumentIds,
      });
    }
    instrumentId = resolved.instrumentId;
  }
  if (!instrumentId) throw new DomainError('VALIDATION_FAILED', 'instrumentId or symbol is required');
  const instrument = await getInstrument(db, instrumentId);
  if (
    (input.symbol && input.symbol !== instrument.symbol) ||
    (input.exchangeCode && input.exchangeCode !== instrument.exchangeCode)
  ) {
    throw new DomainError('VALIDATION_FAILED', 'Instrument selectors do not identify the same instrument');
  }

  const snapshot = await db.query<{
    sessionDate: string;
    open: string;
    high: string;
    low: string;
    close: string;
    prevClose: string | null;
    volume: string;
    turnover: string | null;
    deliveryPct: string | null;
    openInterest: string | null;
    changePct: string | null;
    computedAt: Date;
  }>(
    `select session_date::text as "sessionDate", open::text as open, high::text as high,
            low::text as low, close::text as close, prev_close::text as "prevClose",
            volume::text as volume, turnover::text as turnover, delivery_pct::text as "deliveryPct",
            open_interest::text as "openInterest", change_pct::text as "changePct", computed_at as "computedAt"
       from md.instrument_daily_snapshot where instrument_id = $1::uuid
      order by session_date desc limit 1`,
    [instrumentId],
  );
  const bar = await db.query<{
    bucketStart: Date;
    sessionDate: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    turnover: string | null;
    qualityStatus: string;
    revision: number;
    updatedAt: Date;
  }>(
    `select bucket_start as "bucketStart", session_date::text as "sessionDate",
            open::text as open, high::text as high, low::text as low, close::text as close,
            volume::text as volume, turnover::text as turnover, quality_status as "qualityStatus",
            revision, updated_at as "updatedAt"
       from md.market_bar where instrument_id = $1::uuid and timeframe = '1D'
      order by bucket_start desc limit 1`,
    [instrumentId],
  );
  const snapshotRow = snapshot.rows[0];
  const barRow = bar.rows[0];
  const asOf = snapshotRow ? dateInstant(snapshotRow.sessionDate) : instant(barRow?.bucketStart);
  const computedAt =
    [snapshotRow?.computedAt, barRow?.updatedAt]
      .map((value) => instant(value))
      .filter((value): value is string => value !== null)
      .sort()
      .at(-1) ?? null;
  return toolOutput(
    {
      status: snapshotRow || barRow ? 'READY' : 'REFERENCE_ONLY',
      instrument,
      dailySnapshot: snapshotRow
        ? { ...snapshotRow, computedAt: snapshotRow.computedAt.toISOString() }
        : null,
      latestDailyBar: barRow
        ? {
            ...barRow,
            bucketStart: barRow.bucketStart.toISOString(),
            updatedAt: barRow.updatedAt.toISOString(),
          }
        : null,
    },
    [
      provenance('ref.instrument', 'tradesoft.reference', null, null),
      provenance('md.instrument_daily_snapshot', 'tradesoft.market_data', asOf, computedAt),
      provenance('md.market_bar', 'tradesoft.market_data', asOf, computedAt),
    ],
    asOf,
  );
}

export async function getAgentHistoricalCandles(
  db: ClientBase,
  input: AgentHistoricalCandlesInput,
): Promise<AgentToolOutput> {
  await getInstrument(db, input.instrumentId);
  const { rows } = await db.query<{
    bucketStart: Date;
    sessionDate: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    turnover: string | null;
    deliveryVolume: string | null;
    deliveryPct: string | null;
    openInterest: string | null;
    isPartial: boolean;
    qualityStatus: string;
    revision: number;
    updatedAt: Date;
  }>(
    `select bucket_start as "bucketStart", session_date::text as "sessionDate",
            open::text as open, high::text as high, low::text as low, close::text as close,
            volume::text as volume, turnover::text as turnover,
            delivery_volume::text as "deliveryVolume", delivery_pct::text as "deliveryPct",
            open_interest::text as "openInterest", is_partial as "isPartial",
            quality_status as "qualityStatus", revision, updated_at as "updatedAt"
       from md.market_bar
      where instrument_id = $1::uuid and timeframe = $2
        and session_date >= $3::date and session_date <= $4::date
      order by bucket_start asc limit $5`,
    [input.instrumentId, input.timeframe, input.from, input.to, input.limit + 1],
  );
  const truncated = rows.length > input.limit;
  const candles = rows.slice(0, input.limit).map((row) => ({
    ...row,
    bucketStart: row.bucketStart.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
  const asOf = candles.at(-1)?.bucketStart ?? null;
  const computedAt =
    candles
      .map((row) => row.updatedAt)
      .sort()
      .at(-1) ?? null;
  return toolOutput(
    {
      instrumentId: input.instrumentId,
      timeframe: input.timeframe,
      from: input.from,
      to: input.to,
      candles,
      truncated,
    },
    [provenance('md.market_bar', 'tradesoft.market_data', asOf, computedAt)],
    asOf,
  );
}

export async function getAgentStoredIndicators(
  db: ClientBase,
  input: AgentStoredIndicatorsInput,
): Promise<AgentToolOutput> {
  const supported = input.indicators.filter((code) => STANDARD_INDICATOR_CODES.has(code));
  const unsupported = input.indicators.filter((code) => !STANDARD_INDICATOR_CODES.has(code));
  const { rows } = await db.query<{
    bucketStart: Date;
    indicatorCode: string;
    value: string;
    computedAt: Date;
  }>(
    `select bucket_start as "bucketStart", indicator_code as "indicatorCode",
            value::text as value, computed_at as "computedAt"
       from an.indicator_value
      where instrument_id = $1::uuid and timeframe = $2 and params_hash = $3
        and indicator_code = any($4::text[])
        and ($5::timestamptz is null or bucket_start >= $5::timestamptz)
        and ($6::timestamptz is null or bucket_start < $6::timestamptz)
      order by bucket_start asc, indicator_code asc limit 5001`,
    [
      input.instrumentId,
      input.timeframe,
      AGENT_STANDARD_INDICATOR_PARAMS_HASH,
      supported,
      input.from ? dateInstant(input.from) : null,
      input.to ? followingDateInstant(input.to) : null,
    ],
  );
  const truncated = rows.length > 5000;
  const values = rows.slice(0, 5000).map((row) => ({
    ...row,
    bucketStart: row.bucketStart.toISOString(),
    computedAt: row.computedAt.toISOString(),
  }));
  const present = new Set(values.map((row) => row.indicatorCode));
  const missing = supported.filter((code) => !present.has(code));
  const status =
    missing.length > 0
      ? unsupported.length > 0
        ? 'PARTIAL'
        : 'PENDING'
      : unsupported.length > 0
        ? 'PARTIAL'
        : 'COMPUTED';
  const asOf = values.at(-1)?.bucketStart ?? null;
  const computedAt =
    values
      .map((row) => row.computedAt)
      .sort()
      .at(-1) ?? null;
  return toolOutput(
    {
      status,
      instrumentId: input.instrumentId,
      timeframe: input.timeframe,
      paramsHash: AGENT_STANDARD_INDICATOR_PARAMS_HASH,
      values,
      unsupportedIndicators: unsupported,
      missingIndicators: missing,
      truncated,
    },
    [provenance('an.indicator_value', 'tradesoft.analytics', asOf, computedAt)],
    asOf,
  );
}

export async function getAgentStoredRenko(
  db: ClientBase,
  input: AgentStoredRenkoInput,
): Promise<AgentToolOutput> {
  const { rows: sets } = await db.query<{
    id: string;
    revision: number;
    brickCount: number;
    brickSizeAbs: string;
    anchorPrice: string;
    anchorBucket: Date;
    lastBrickClose: string | null;
    lastBrickAt: Date | null;
    computedAt: Date | null;
  }>(
    `select id::text as id, revision, brick_count as "brickCount", brick_size_abs::text as "brickSizeAbs",
            anchor_price::text as "anchorPrice", anchor_bucket as "anchorBucket",
            last_brick_close::text as "lastBrickClose", last_brick_at as "lastBrickAt", computed_at as "computedAt"
       from an.renko_brick_set
      where instrument_id = $1::uuid and source_timeframe = $2 and brick_pct = $3::numeric
        and reversal_bricks = 2 and price_source = $4`,
    [input.instrumentId, input.timeframe, input.brickPct, input.priceSource],
  );
  const set = sets[0];
  if (!set) {
    return toolOutput(
      {
        status: 'PENDING',
        instrumentId: input.instrumentId,
        timeframe: input.timeframe,
        brickPct: input.brickPct,
        reversalBricks: 2,
        priceSource: input.priceSource,
        reasonCode: 'RENKO_NOT_COMPUTED',
      },
      [provenance('an.renko_brick_set', 'tradesoft.analytics', null, null)],
      null,
    );
  }
  const { rows } = await db.query<{
    seq: string;
    direction: 'UP' | 'DOWN';
    open: string;
    high: string;
    low: string;
    close: string;
    brickSize: string;
    isReversal: boolean;
    sourceBucketStart: Date;
    sourceSessionDate: string;
  }>(
    `select seq::text as seq, direction, open::text as open, high::text as high, low::text as low,
            close::text as close, brick_size::text as "brickSize", is_reversal as "isReversal",
            source_bucket_start as "sourceBucketStart", source_session_date::text as "sourceSessionDate"
       from an.renko_brick where brick_set_id = $1::uuid
      order by seq desc limit 501`,
    [set.id],
  );
  const truncated = rows.length > 500;
  const bricks = rows
    .slice(0, 500)
    .reverse()
    .map((row) => ({
      ...row,
      sourceBucketStart: row.sourceBucketStart.toISOString(),
    }));
  const asOf = bricks.at(-1)?.sourceBucketStart ?? instant(set.anchorBucket);
  return toolOutput(
    {
      status: 'COMPUTED',
      brickSet: {
        ...set,
        anchorBucket: set.anchorBucket.toISOString(),
        lastBrickAt: instant(set.lastBrickAt),
        computedAt: instant(set.computedAt),
      },
      bricks,
      truncated,
    },
    [provenance('an.renko_brick', 'tradesoft.analytics', asOf, instant(set.computedAt))],
    asOf,
  );
}

export async function getAgentSectorBreadth(
  db: ClientBase,
  input: AgentSectorBreadthInput,
): Promise<AgentToolOutput> {
  if (input.groupCode) {
    const { rows } = await db.query<{ id: string }>(
      'select id::text as id from ref.market_group where code = $1',
      [input.groupCode],
    );
    if (!rows[0]) throw new DomainError('GROUP_NOT_FOUND', 'No such market group');
  }
  let asOfDate = input.asOf ?? null;
  if (!asOfDate) {
    const { rows } = await db.query<{ asOf: string | null }>(
      `select to_char(max(b.session_date), 'YYYY-MM-DD') as "asOf"
         from an.breadth_snapshot b
         join ref.market_group g on g.id = b.group_id
        where b.timeframe = '1D' and b.brick_pct = 1 and ($1::text is null or g.code = $1)`,
      [input.groupCode ?? null],
    );
    asOfDate = rows[0]?.asOf ?? null;
  }
  if (!asOfDate) {
    return toolOutput(
      { status: 'NOT_COMPUTED', groupCode: input.groupCode ?? null, points: [] },
      [provenance('an.breadth_snapshot', 'tradesoft.analytics', null, null)],
      null,
    );
  }
  const { rows } = await db.query<{
    groupId: string;
    groupCode: string;
    groupName: string;
    sessionDate: string;
    totalMembers: number;
    eligibleMembers: number;
    positiveBricks: number;
    negativeBricks: number;
    unchangedBricks: number;
    positivePct: string;
    sma5PositivePct: string | null;
    computedAt: Date;
  }>(
    `select distinct on (g.id) g.id::text as "groupId", g.code as "groupCode", g.name as "groupName",
            b.session_date::text as "sessionDate", b.total_members as "totalMembers",
            b.eligible_members as "eligibleMembers", b.positive_bricks as "positiveBricks",
            b.negative_bricks as "negativeBricks", b.unchanged_bricks as "unchangedBricks",
            b.positive_pct::text as "positivePct", b.sma5_positive_pct::text as "sma5PositivePct",
            b.computed_at as "computedAt"
       from an.breadth_snapshot b
       join ref.market_group g on g.id = b.group_id
      where b.timeframe = '1D' and b.brick_pct = 1 and b.session_date = $1::date
        and ($2::text is null or g.code = $2)
      order by g.id limit 501`,
    [asOfDate, input.groupCode ?? null],
  );
  const truncated = rows.length > 500;
  const points = rows.slice(0, 500).map((row) => ({
    ...row,
    computedAt: row.computedAt.toISOString(),
  }));
  const computedAt =
    points
      .map((row) => row.computedAt)
      .sort()
      .at(-1) ?? null;
  return toolOutput(
    {
      status: points.length > 0 ? 'COMPUTED' : 'NOT_COMPUTED',
      groupCode: input.groupCode ?? null,
      timeframe: '1D',
      brickPct: '1.0000',
      points,
      truncated,
    },
    [provenance('an.breadth_snapshot', 'tradesoft.analytics', dateInstant(asOfDate), computedAt)],
    dateInstant(asOfDate),
  );
}

export async function executeAgentScanner(
  db: ClientBase,
  input: { scannerId: string; asOf?: string | undefined; parameters: Record<string, unknown> },
  context: { actorId: string; executionId: string; stepKey: string; toolCode: ApprovedAgentToolCode },
  idempotencyKey: string | null,
): Promise<AgentToolOutput> {
  if (Object.keys(input.parameters).length > 0) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Approved scanner execution does not accept parameter overrides',
    );
  }
  const run = await runInTransaction(db, () =>
    createScannerRun(
      db,
      input.scannerId,
      { asOf: input.asOf ? dateInstant(input.asOf) : undefined, parameters: {} },
      context.actorId,
      context.executionId,
      idempotencyKey
        ? `agent-tool:${context.executionId}:${context.stepKey}:${context.toolCode}:${idempotencyKey}`
        : undefined,
    ),
  );
  return toolOutput(
    { status: 'QUEUED', run },
    [provenance('scan.scanner_run', 'tradesoft.scanner', run.asOf, run.createdAt)],
    run.asOf,
  );
}

export async function getAgentScannerResults(
  db: ClientBase,
  input: AgentScannerResultsInput,
): Promise<AgentToolOutput> {
  const run = await getScannerRun(db, input.scannerRunId);
  if (!run) throw new DomainError('SCANNER_RUN_NOT_FOUND', 'Scanner run was not found');
  if (run.status === 'QUEUED' || run.status === 'RUNNING') {
    return toolOutput(
      { status: run.status, run },
      [provenance('scan.scanner_run', 'tradesoft.scanner', run.asOf, run.startedAt ?? run.createdAt)],
      run.asOf,
    );
  }
  if (run.status === 'FAILED' || run.status === 'CANCELLED') {
    return toolOutput(
      { status: run.status, run },
      [provenance('scan.scanner_run', 'tradesoft.scanner', run.asOf, run.completedAt)],
      run.asOf,
    );
  }
  const results = await getScannerRunResults(db, input.scannerRunId, { limit: 500 });
  return toolOutput(
    { status: 'COMPLETED', ...results },
    [provenance('scan.scanner_run_result', 'tradesoft.scanner', run.asOf, run.completedAt)],
    run.asOf,
  );
}

export async function getAgentStrategyPerformance(
  db: ClientBase,
  input: AgentStrategyPerformanceInput,
): Promise<AgentToolOutput> {
  const run = await getBacktestRun(db, input.runId);
  const [trades, equityCurve] = await Promise.all([
    getBacktestTrades(db, input.runId),
    getBacktestEquity(db, input.runId),
  ]);
  return toolOutput(
    { status: run.status, run, trades, equityCurve },
    [
      provenance('bt.run', 'tradesoft.backtest', dateInstant(run.to), run.completedAt),
      provenance('bt.trade', 'tradesoft.backtest', dateInstant(run.to), run.completedAt),
      provenance('bt.equity_point', 'tradesoft.backtest', dateInstant(run.to), run.completedAt),
    ],
    dateInstant(run.to),
  );
}

export async function getAgentMarketDataHealth(
  db: ClientBase,
  input: AgentMarketDataHealthInput,
): Promise<AgentToolOutput> {
  let exchangeId: string | null = null;
  if (input.exchangeCode) {
    const { rows } = await db.query<{ id: string }>(
      'select id::text as id from ref.exchange where code = $1',
      [input.exchangeCode],
    );
    if (!rows[0]) throw new DomainError('EXCHANGE_NOT_FOUND', 'Unknown exchange');
    exchangeId = rows[0].id;
  }
  let asOfDate = input.asOf ?? null;
  if (!asOfDate) {
    const { rows } = await db.query<{ asOf: string | null }>(
      `select to_char(max(b.session_date), 'YYYY-MM-DD') as "asOf"
         from md.market_bar b join ref.instrument i on i.id = b.instrument_id
        where b.timeframe = '1D' and ($1::uuid is null or i.exchange_id = $1::uuid)`,
      [exchangeId],
    );
    asOfDate = rows[0]?.asOf ?? null;
  }
  const freshness = await db.query<{
    exchange: string;
    activeInstruments: number;
    instrumentsWithDailyBars: number;
    latestSnapshotDate: string | null;
    latestSnapshotComputedAt: Date | null;
  }>(
    `select e.code as exchange,
            count(distinct i.id) filter (where i.status = 'ACTIVE')::integer as "activeInstruments",
            count(distinct i.id) filter (where b.id is not null)::integer as "instrumentsWithDailyBars",
            max(s.session_date)::text as "latestSnapshotDate",
            max(s.computed_at) as "latestSnapshotComputedAt"
       from ref.exchange e
       left join ref.instrument i on i.exchange_id = e.id
       left join md.market_bar b on b.instrument_id = i.id and b.timeframe = '1D'
         and ($1::date is null or b.session_date = $1::date)
       left join md.instrument_daily_snapshot s on s.instrument_id = i.id
         and ($1::date is null or s.session_date = $1::date)
      where ($2::uuid is null or e.id = $2::uuid)
      group by e.code order by e.code`,
    [asOfDate, exchangeId],
  );
  const jobs = await db.query<{
    queued: number;
    running: number;
    completed: number;
    deadLetter: number;
    cancelled: number;
  }>(
    `select count(*) filter (where status = 'QUEUED')::integer as queued,
            count(*) filter (where status = 'RUNNING')::integer as running,
            count(*) filter (where status = 'COMPLETED')::integer as completed,
            count(*) filter (where status = 'DEAD_LETTER')::integer as "deadLetter",
            count(*) filter (where status = 'CANCELLED')::integer as cancelled
       from ops.job`,
  );
  const quarantined = await db.query<{ count: number }>(
    `select count(*)::integer as count
       from md.market_bar b join ref.instrument i on i.id = b.instrument_id
      where b.quality_status = 'QUARANTINED' and ($1::uuid is null or i.exchange_id = $1::uuid)
        and ($2::date is null or b.session_date <= $2::date)`,
    [exchangeId, asOfDate],
  );
  const rejected = await db.query<{ count: number }>(
    `select count(*)::integer as count
       from md.ingestion_reject r join md.import_batch b on b.id = r.import_batch_id
      where ($1::uuid is null or b.exchange_id = $1::uuid)
        and ($2::date is null or b.received_at::date <= $2::date)`,
    [exchangeId, asOfDate],
  );
  const issues = await db.query<{ count: number }>(
    `select count(*)::integer as count
       from md.bar_quality_issue q join ref.instrument i on i.id = q.instrument_id
      where q.resolved_at is null and ($1::uuid is null or i.exchange_id = $1::uuid)
        and ($2::date is null or q.session_date <= $2::date)`,
    [exchangeId, asOfDate],
  );
  const watermarks = await db.query<{
    dataset: string;
    computedThrough: Date;
    updatedAt: Date;
  }>(
    `select w.dataset, max(w.computed_through) as "computedThrough", max(w.updated_at) as "updatedAt"
       from an.analytics_watermark w join ref.instrument i on i.id = w.instrument_id
      where ($1::uuid is null or i.exchange_id = $1::uuid)
      group by w.dataset order by w.dataset`,
    [exchangeId],
  );
  const stale = await db.query<{ staleDatasets: string[] }>(
    `with latest as (
       select max(b.session_date) as d
         from md.market_bar b join ref.instrument i on i.id = b.instrument_id
        where b.timeframe = '1D' and ($1::uuid is null or i.exchange_id = $1::uuid)
     ), indicator_latest as (
       select max(s.session_date) as d
         from an.indicator_snapshot s join ref.instrument i on i.id = s.instrument_id
        where s.timeframe = '1D' and ($1::uuid is null or i.exchange_id = $1::uuid)
     ), breadth_latest as (
       select max(b.session_date) as d
         from an.breadth_snapshot b join ref.market_group_member m on m.group_id = b.group_id
         join ref.instrument i on i.id = m.instrument_id
        where b.timeframe = '1D' and b.brick_pct = 1 and ($1::uuid is null or i.exchange_id = $1::uuid)
     ), snapshot_latest as (
       select max(s.session_date) as d
         from md.instrument_daily_snapshot s join ref.instrument i on i.id = s.instrument_id
        where ($1::uuid is null or i.exchange_id = $1::uuid)
     )
     select coalesce(array_remove(array[
       case when latest.d is not null and coalesce(indicator_latest.d, date '0001-01-01') < latest.d
         then 'an.indicator_snapshot' end,
       case when latest.d is not null and coalesce(breadth_latest.d, date '0001-01-01') < latest.d
         then 'an.breadth_snapshot' end,
       case when latest.d is not null and coalesce(snapshot_latest.d, date '0001-01-01') < latest.d
         then 'md.instrument_daily_snapshot' end
     ], null), '{}') as "staleDatasets" from latest`,
    [exchangeId],
  );
  return toolOutput(
    {
      status: 'READY',
      asOfDate,
      exchangeCode: input.exchangeCode ?? null,
      freshness: freshness.rows.map((row) => ({
        ...row,
        latestSnapshotComputedAt: instant(row.latestSnapshotComputedAt),
      })),
      jobs: jobs.rows[0],
      quality: {
        quarantinedBars: quarantined.rows[0]?.count ?? 0,
        rejectedRows: rejected.rows[0]?.count ?? 0,
        openQualityIssues: issues.rows[0]?.count ?? 0,
        staleDatasets: stale.rows[0]?.staleDatasets ?? [],
      },
      watermarks: watermarks.rows.map((row) => ({
        dataset: row.dataset,
        computedThrough: row.computedThrough.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    },
    [
      provenance('md.market_bar', 'tradesoft.market_data', asOfDate ? dateInstant(asOfDate) : null, null),
      provenance(
        'md.instrument_daily_snapshot',
        'tradesoft.market_data',
        asOfDate ? dateInstant(asOfDate) : null,
        null,
      ),
      provenance(
        'md.bar_quality_issue',
        'tradesoft.market_data',
        asOfDate ? dateInstant(asOfDate) : null,
        null,
      ),
      provenance('ops.job', 'tradesoft.jobs', null, null),
      provenance('an.analytics_watermark', 'tradesoft.analytics', null, null),
    ],
    asOfDate ? dateInstant(asOfDate) : null,
  );
}
