import type { ClientBase } from 'pg';
import {
  agentToolDefinitionSchema,
  createAgentSchema,
  updateAgentSchema,
  type ApprovedAgentToolCode,
  type AgentLifecycleStatus,
  type AgentToolDefinition,
  type AiAdapterKind,
  type CreateAgentInput,
  type UpdateAgentInput,
} from '@tradesoft/contracts';
import {
  agentExecutionEligibility,
  DomainError,
  transitionAgentLifecycle,
  type AgentLifecycleEvent,
} from '@tradesoft/domain';
import { canonicalJson, jsonb, runInTransaction, sha256 } from './internal.ts';

export interface AgentSquadDto {
  id: string;
  code: string;
  name: string;
  description: string;
  agentCount: number;
  createdAt: string;
}

export interface AgentVersionDto {
  id: string;
  agentId: string;
  version: number;
  definitionHash: string;
  providerId: string;
  providerCode: string;
  modelConfigurationId: string;
  modelCode: string;
  adapterKind: AiAdapterKind;
  capabilitySchemaVersion: string;
  promptVersion: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  limits: {
    timeoutMs: number;
    maxRetries: number;
    maxConcurrency: number;
    maxDepth: number;
    maxTasks: number;
    maxCost: string;
    currency: 'USD';
  };
  createdAt: string;
}

export interface AgentCapabilityDto {
  code: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentToolGrantDto {
  toolDefinitionId: string;
  toolCode: ApprovedAgentToolCode;
  toolVersion: number;
  description: string;
  parameterScope: Record<string, unknown>;
  requiredPermissions: string[];
  timeoutMs: number;
  rateLimitPolicy: Record<string, unknown>;
  idempotencyPolicy: string;
  auditPolicy: string;
  implementationKind: string;
}

export interface AgentDto {
  id: string;
  squadId: string;
  code: string;
  name: string;
  description: string;
  status: AgentLifecycleStatus;
  currentVersionId: string | null;
  currentVersion: AgentVersionDto | null;
  capabilities: AgentCapabilityDto[];
  permissions: string[];
  toolCodes: ApprovedAgentToolCode[];
  toolGrants: AgentToolGrantDto[];
  configuration: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ListAgentsQuery {
  squadCode?: string;
  status?: AgentLifecycleStatus;
  search?: string;
  limit?: number;
}

export interface AgentMonitoringSummary {
  generatedAt: string;
  counts: {
    agents: number;
    agentVersions: number;
    workflows: number;
    executions: number;
    toolDefinitions: number;
    toolInvocations: number;
    providerAttempts: number;
    usageRecords: number;
  };
  agentsByStatus: Array<{ status: AgentLifecycleStatus; count: number }>;
  workflowsByStatus: Array<{ status: string; count: number }>;
  executionsByStatus: Array<{ status: string; count: number }>;
  stepsByStatus: Array<{ status: string; count: number }>;
  toolInvocationsByOutcome: Array<{ outcome: string; count: number }>;
  providerAttemptsByOutcome: Array<{ outcome: string; count: number }>;
  usage: {
    totalTokens: number;
    knownCost: string | null;
    currency: 'USD' | null;
    unknownCostRecords: number;
  };
  recentExecutions: Array<{
    id: string;
    workflowId: string;
    status: string;
    createdAt: string;
    completedAt: string | null;
  }>;
  recentToolInvocations: Array<{
    id: string;
    executionId: string;
    toolCode: string;
    outcome: string;
    createdAt: string;
  }>;
  recentProviderAttempts: Array<{
    id: string;
    executionId: string;
    providerId: string;
    outcome: string;
    cost: string | null;
    startedAt: string;
    completedAt: string | null;
  }>;
}

export interface TransitionAgentInput {
  agentId: string;
  event: AgentLifecycleEvent;
  expectedUpdatedAt: string | Date;
  currentVersionId?: string;
}

export interface AgentExecutionEligibility {
  agentId: string;
  eligible: boolean;
  reason?: 'AGENT_NOT_ACTIVE' | 'AGENT_ARCHIVED';
  agentVersionId: string | null;
}

interface AgentRow {
  id: string;
  squadId: string;
  code: string;
  name: string;
  description: string;
  status: AgentLifecycleStatus;
  currentVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface AgentVersionRow {
  id: string;
  agentId: string;
  version: number;
  definitionHash: string;
  providerId: string;
  providerCode: string;
  modelConfigurationId: string;
  modelCode: string;
  adapterKind: AiAdapterKind;
  capabilitySchemaVersion: string;
  promptVersion: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  timeoutMs: number;
  maxRetries: number;
  maxConcurrency: number;
  maxDepth: number;
  maxTasks: number;
  maxCost: string;
  currency: 'USD';
  createdAt: Date;
}

interface CapabilityRow {
  agentVersionId: string;
  code: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface PermissionRow {
  agentVersionId: string;
  permission: string;
}

interface ConfigurationRow {
  agentVersionId: string;
  key: string;
  value: unknown;
}

interface ToolGrantRow {
  agentVersionId: string;
  toolDefinitionId: string;
  toolCode: ApprovedAgentToolCode;
  toolVersion: number;
  description: string;
  parameterScope: Record<string, unknown>;
  requiredPermissions: string[];
  timeoutMs: number;
  rateLimitPolicy: Record<string, unknown>;
  idempotencyPolicy: string;
  auditPolicy: string;
  implementationKind: string;
}

const VERSION_COLUMNS = `
  v.id::text as id, v.agent_id::text as "agentId", v.version, v.definition_hash as "definitionHash",
  p.id::text as "providerId", p.code as "providerCode", m.id::text as "modelConfigurationId",
  m.model_code as "modelCode", p.adapter_kind as "adapterKind",
  v.capability_schema_version as "capabilitySchemaVersion", v.prompt_version as "promptVersion",
  v.input_schema as "inputSchema", v.output_schema as "outputSchema",
  v.timeout_ms as "timeoutMs", v.max_retries as "maxRetries", v.max_concurrency as "maxConcurrency",
  v.max_depth as "maxDepth", v.max_tasks as "maxTasks", v.max_cost::text as "maxCost",
  v.currency, v.created_at as "createdAt"`;

function versionDto(row: AgentVersionRow): AgentVersionDto {
  return {
    id: row.id,
    agentId: row.agentId,
    version: row.version,
    definitionHash: row.definitionHash,
    providerId: row.providerId,
    providerCode: row.providerCode,
    modelConfigurationId: row.modelConfigurationId,
    modelCode: row.modelCode,
    adapterKind: row.adapterKind,
    capabilitySchemaVersion: row.capabilitySchemaVersion,
    promptVersion: row.promptVersion,
    inputSchema: row.inputSchema,
    outputSchema: row.outputSchema,
    limits: {
      timeoutMs: row.timeoutMs,
      maxRetries: row.maxRetries,
      maxConcurrency: row.maxConcurrency,
      maxDepth: row.maxDepth,
      maxTasks: row.maxTasks,
      maxCost: row.maxCost,
      currency: row.currency,
    },
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadVersions(
  db: ClientBase,
  versionIds: readonly string[],
): Promise<Map<string, AgentVersionDto>> {
  const result = new Map<string, AgentVersionDto>();
  if (versionIds.length === 0) return result;
  const { rows } = await db.query<AgentVersionRow>(
    `select ${VERSION_COLUMNS}
       from ai.agent_version v
       join ai.ai_model_provider p on p.id = v.provider_id
       join ai.ai_model_configuration m on m.id = v.model_configuration_id
      where v.id = any($1::uuid[])
      order by v.version desc, v.id`,
    [[...versionIds]],
  );
  for (const row of rows) result.set(row.id, versionDto(row));
  return result;
}

interface AgentChildren {
  capabilities: Map<string, AgentCapabilityDto[]>;
  permissions: Map<string, string[]>;
  configuration: Map<string, Record<string, unknown>>;
  toolGrants: Map<string, AgentToolGrantDto[]>;
}

async function loadChildren(db: ClientBase, versionIds: readonly string[]): Promise<AgentChildren> {
  const children: AgentChildren = {
    capabilities: new Map(),
    permissions: new Map(),
    configuration: new Map(),
    toolGrants: new Map(),
  };
  if (versionIds.length === 0) return children;
  const ids = [[...versionIds]];

  const capabilities = await db.query<CapabilityRow>(
    `select agent_version_id as "agentVersionId", code, description, parameters
       from ai.agent_capability
      where agent_version_id = any($1::uuid[])
      order by code`,
    ids,
  );
  for (const row of capabilities.rows) {
    const list = children.capabilities.get(row.agentVersionId) ?? [];
    list.push({ code: row.code, description: row.description, parameters: row.parameters });
    children.capabilities.set(row.agentVersionId, list);
  }

  const permissions = await db.query<PermissionRow>(
    `select agent_version_id as "agentVersionId", permission
       from ai.agent_permission
      where agent_version_id = any($1::uuid[])
      order by permission`,
    ids,
  );
  for (const row of permissions.rows) {
    const list = children.permissions.get(row.agentVersionId) ?? [];
    list.push(row.permission);
    children.permissions.set(row.agentVersionId, list);
  }

  const configuration = await db.query<ConfigurationRow>(
    `select agent_version_id as "agentVersionId", key, value
       from ai.agent_configuration
      where agent_version_id = any($1::uuid[])
      order by key`,
    ids,
  );
  for (const row of configuration.rows) {
    const value = children.configuration.get(row.agentVersionId) ?? {};
    value[row.key] = row.value;
    children.configuration.set(row.agentVersionId, value);
  }

  const grants = await db.query<ToolGrantRow>(
    `select g.agent_version_id as "agentVersionId", t.id::text as "toolDefinitionId",
            t.code as "toolCode", t.version as "toolVersion", t.description,
            g.parameter_scope as "parameterScope", t.required_permissions as "requiredPermissions",
            t.timeout_ms as "timeoutMs", t.rate_limit_policy as "rateLimitPolicy",
            t.idempotency_policy as "idempotencyPolicy", t.audit_policy as "auditPolicy",
            t.implementation_kind as "implementationKind"
       from ai.agent_tool_grant g
       join ai.agent_tool_definition t on t.id = g.tool_definition_id
      where g.agent_version_id = any($1::uuid[])
      order by t.code, t.version desc`,
    ids,
  );
  for (const row of grants.rows) {
    const list = children.toolGrants.get(row.agentVersionId) ?? [];
    list.push({
      toolDefinitionId: row.toolDefinitionId,
      toolCode: row.toolCode,
      toolVersion: row.toolVersion,
      description: row.description,
      parameterScope: row.parameterScope,
      requiredPermissions: row.requiredPermissions,
      timeoutMs: row.timeoutMs,
      rateLimitPolicy: row.rateLimitPolicy,
      idempotencyPolicy: row.idempotencyPolicy,
      auditPolicy: row.auditPolicy,
      implementationKind: row.implementationKind,
    });
    children.toolGrants.set(row.agentVersionId, list);
  }

  return children;
}

function agentDto(
  row: AgentRow,
  versions: Map<string, AgentVersionDto>,
  children: AgentChildren,
  effectiveVersionId: string | null = row.currentVersionId,
): AgentDto {
  const version = row.currentVersionId ? (versions.get(row.currentVersionId) ?? null) : null;
  const versionId = effectiveVersionId;
  const grants = versionId ? (children.toolGrants.get(versionId) ?? []) : [];
  return {
    id: row.id,
    squadId: row.squadId,
    code: row.code,
    name: row.name,
    description: row.description,
    status: row.status,
    currentVersionId: row.currentVersionId,
    currentVersion: version,
    capabilities: versionId ? (children.capabilities.get(versionId) ?? []) : [],
    permissions: versionId ? (children.permissions.get(versionId) ?? []) : [],
    toolCodes: grants.map((grant) => grant.toolCode),
    toolGrants: grants,
    configuration: versionId ? (children.configuration.get(versionId) ?? {}) : {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function hydrateAgents(db: ClientBase, rows: AgentRow[]): Promise<AgentDto[]> {
  const draftIds = rows.filter((row) => row.status === 'DRAFT').map((row) => row.id);
  const draftVersions = new Map<string, string>();
  if (draftIds.length > 0) {
    const latest = await db.query<{ agentId: string; versionId: string }>(
      `select distinct on (agent_id) agent_id::text as "agentId", id::text as "versionId"
         from ai.agent_version
        where agent_id = any($1::uuid[])
        order by agent_id, version desc`,
      [draftIds],
    );
    for (const row of latest.rows) draftVersions.set(row.agentId, row.versionId);
  }
  const versionIds = rows.flatMap((row) => {
    const effective = row.currentVersionId ?? draftVersions.get(row.id);
    return effective ? [effective] : [];
  });
  const [versions, children] = await Promise.all([
    loadVersions(db, versionIds),
    loadChildren(db, versionIds),
  ]);
  return rows.map((row) =>
    agentDto(row, versions, children, row.currentVersionId ?? draftVersions.get(row.id) ?? null),
  );
}

export async function listAgentSquads(db: ClientBase): Promise<AgentSquadDto[]> {
  const { rows } = await db.query<{
    id: string;
    code: string;
    name: string;
    description: string;
    agentCount: number;
    createdAt: Date;
  }>(
    `select s.id::text as id, s.code, s.name, s.description,
            count(a.id)::integer as "agentCount", s.created_at as "createdAt"
       from ai.agent_squad s
       left join ai.agent a on a.squad_id = s.id
      group by s.id
      order by s.code`,
  );
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export async function getAgentSquad(db: ClientBase, idOrCode: string): Promise<AgentSquadDto> {
  const { rows } = await db.query<{
    id: string;
    code: string;
    name: string;
    description: string;
    agentCount: number;
    createdAt: Date;
  }>(
    `select s.id::text as id, s.code, s.name, s.description,
            count(a.id)::integer as "agentCount", s.created_at as "createdAt"
       from ai.agent_squad s
       left join ai.agent a on a.squad_id = s.id
      where s.id::text = $1 or s.code = $2
      group by s.id
      order by s.code
      limit 1`,
    [idOrCode, idOrCode],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent squad');
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export async function listAgents(db: ClientBase, query: ListAgentsQuery = {}): Promise<AgentDto[]> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Agent limit must be an integer between 1 and 100');
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.squadCode) {
    params.push(query.squadCode);
    conditions.push(
      `exists (select 1 from ai.agent_squad s where s.id = a.squad_id and s.code = $${params.length})`,
    );
  }
  if (query.status) {
    params.push(query.status);
    conditions.push(`a.status = $${params.length}`);
  }
  if (query.search) {
    params.push(query.search.toLowerCase());
    conditions.push(`strpos(lower(a.code || ' ' || a.name || ' ' || a.description), $${params.length}) > 0`);
  }
  params.push(limit);
  const { rows } = await db.query<AgentRow>(
    `select a.id::text as id, a.squad_id::text as "squadId", a.code, a.name, a.description,
            a.status, a.current_version_id::text as "currentVersionId",
            a.created_at as "createdAt", a.updated_at as "updatedAt"
       from ai.agent a
      ${conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''}
      order by a.code
      limit $${params.length}`,
    params,
  );
  return hydrateAgents(db, rows);
}

export async function getAgent(db: ClientBase, idOrCode: string): Promise<AgentDto> {
  const { rows } = await db.query<AgentRow>(
    `select a.id::text as id, a.squad_id::text as "squadId", a.code, a.name, a.description,
            a.status, a.current_version_id::text as "currentVersionId",
            a.created_at as "createdAt", a.updated_at as "updatedAt"
       from ai.agent a
      where a.id::text = $1 or a.code = $2
      order by a.code
      limit 1`,
    [idOrCode, idOrCode],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent');
  return (await hydrateAgents(db, [row]))[0]!;
}

const SECRET_CONFIGURATION_KEY =
  /(?:authorization|api[-_.]?key|access[-_.]?token|refresh[-_.]?token|password|passwd|secret|credential|cookie|private[-_.]?key)/i;

function validateConfiguration(configuration: Record<string, unknown>): void {
  canonicalJson(configuration);
  for (const key of Object.keys(configuration)) {
    if (!/^[a-z][A-Za-z0-9_.-]{1,63}$/.test(key)) {
      throw new DomainError('VALIDATION_FAILED', 'Agent configuration key is invalid', { key });
    }
    if (SECRET_CONFIGURATION_KEY.test(key)) {
      throw new DomainError('VALIDATION_FAILED', 'Agent configuration must not contain secrets', { key });
    }
  }
}

interface CreatableModelRow {
  id: string;
  providerId: string;
  adapterKind: AiAdapterKind;
  capabilities: string[];
  isEnabled: boolean;
}

async function resolveCreatableModel(db: ClientBase, input: CreateAgentInput): Promise<CreatableModelRow> {
  const { rows } = await db.query<CreatableModelRow>(
    `select m.id::text as id, p.id::text as "providerId", p.adapter_kind as "adapterKind",
            m.capabilities, m.is_enabled as "isEnabled"
       from ai.ai_model_configuration m
       join ai.ai_model_provider p on p.id = m.provider_id
      where p.code = $1 and m.model_code = $2 and m.is_enabled
      order by m.created_at, m.id`,
    [input.providerCode, input.modelCode],
  );
  if (rows.length !== 1) {
    throw new DomainError(
      'RESOURCE_CONFLICT',
      'Agent model selection must resolve to one enabled configuration',
      {
        providerCode: input.providerCode,
        modelCode: input.modelCode,
        matches: rows.length,
      },
    );
  }
  const model = rows[0]!;
  if (model.adapterKind !== input.adapterKind) {
    throw new DomainError('RESOURCE_CONFLICT', 'Agent adapter kind does not match the provider', {
      providerCode: input.providerCode,
      expected: model.adapterKind,
      supplied: input.adapterKind,
    });
  }
  if (!model.capabilities.includes('STRUCTURED_OUTPUT')) {
    throw new DomainError('RESOURCE_CONFLICT', 'Agent model must support structured output');
  }
  return model;
}

async function insertAgentVersionChildren(
  db: ClientBase,
  agentVersionId: string,
  sourceVersionId: string,
  configuration: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `insert into ai.agent_capability (agent_version_id, code, description, parameters)
     select $1::uuid, code, description, parameters from ai.agent_capability where agent_version_id = $2::uuid`,
    [agentVersionId, sourceVersionId],
  );
  await db.query(
    `insert into ai.agent_permission (agent_version_id, permission)
     select $1::uuid, permission from ai.agent_permission where agent_version_id = $2::uuid`,
    [agentVersionId, sourceVersionId],
  );
  await db.query(
    `insert into ai.agent_tool_grant (agent_version_id, tool_definition_id, parameter_scope)
     select $1::uuid, tool_definition_id, parameter_scope from ai.agent_tool_grant where agent_version_id = $2::uuid`,
    [agentVersionId, sourceVersionId],
  );
  await db.query('delete from ai.agent_configuration where agent_version_id = $1::uuid', [agentVersionId]);
  for (const [key, value] of Object.entries(configuration)) {
    await db.query(
      `insert into ai.agent_configuration (agent_version_id, key, value) values ($1::uuid, $2, $3::jsonb)`,
      [agentVersionId, key, jsonb(value)],
    );
  }
}

export async function createAgentInTransaction(db: ClientBase, rawInput: CreateAgentInput): Promise<string> {
  const parsed = createAgentSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Agent definition is invalid', {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;
  validateConfiguration(input.configuration);
  const definitionHash = sha256(canonicalJson(input));
  await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent:${input.code}`]);
  const squad = await db.query<{ id: string }>(
    'select id::text as id from ai.agent_squad where id = $1::uuid',
    [input.squadId],
  );
  if (!squad.rows[0]) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent squad');
  const existing = await db.query('select 1 from ai.agent where code = $1', [input.code]);
  if (existing.rowCount) throw new DomainError('RESOURCE_CONFLICT', 'Agent code already exists');
  const model = await resolveCreatableModel(db, input);
  const inserted = await db.query<{ id: string }>(
    `insert into ai.agent (squad_id, code, name, description, status)
     values ($1::uuid, $2, $3, $4, 'DRAFT') returning id::text as id`,
    [input.squadId, input.code, input.name, input.description],
  );
  const id = inserted.rows[0]!.id;
  const version = await db.query<{ id: string }>(
    `insert into ai.agent_version (
       agent_id, version, definition_hash, provider_id, model_configuration_id,
       capability_schema_version, prompt_version, input_schema, output_schema,
       timeout_ms, max_retries, max_concurrency, max_depth, max_tasks, max_cost, currency)
     values ($1::uuid, 1, $2, $3::uuid, $4::uuid, $5, $6, $7::jsonb, $8::jsonb,
             $9, $10, $11, $12, $13, $14::numeric, $15)
     returning id::text as id`,
    [
      id,
      definitionHash,
      model.providerId,
      model.id,
      input.capabilitySchemaVersion,
      input.promptVersion,
      JSON.stringify(input.inputSchema),
      JSON.stringify(input.outputSchema),
      input.limits.timeoutMs,
      input.limits.maxRetries,
      input.limits.maxConcurrency,
      input.limits.maxDepth,
      input.limits.maxTasks,
      input.limits.maxCost,
      input.limits.currency,
    ],
  );
  const versionId = version.rows[0]!.id;
  for (const capability of input.capabilities) {
    await db.query(
      `insert into ai.agent_capability (agent_version_id, code, description, parameters)
       values ($1::uuid, $2, $3, $4::jsonb)`,
      [versionId, capability.code, capability.description, JSON.stringify(capability.parameters)],
    );
  }
  for (const permission of input.permissions) {
    await db.query('insert into ai.agent_permission (agent_version_id, permission) values ($1::uuid, $2)', [
      versionId,
      permission,
    ]);
  }
  for (const [key, value] of Object.entries(input.configuration)) {
    await db.query(
      `insert into ai.agent_configuration (agent_version_id, key, value) values ($1::uuid, $2, $3::jsonb)`,
      [versionId, key, jsonb(value)],
    );
  }
  for (const toolCode of input.toolCodes) {
    const tool = await db.query<{ id: string }>(
      `select id::text as id from ai.agent_tool_definition
        where code = $1 and is_enabled order by version desc limit 1`,
      [toolCode],
    );
    if (!tool.rows[0]) {
      throw new DomainError('RESOURCE_CONFLICT', 'Agent tool is not approved or enabled', { toolCode });
    }
    await db.query(
      `insert into ai.agent_tool_grant (agent_version_id, tool_definition_id, parameter_scope)
       values ($1::uuid, $2::uuid, '{}'::jsonb)`,
      [versionId, tool.rows[0].id],
    );
  }
  return id;
}

export async function createAgent(db: ClientBase, rawInput: CreateAgentInput): Promise<AgentDto> {
  const agentId = await runInTransaction(db, () => createAgentInTransaction(db, rawInput));
  return getAgent(db, agentId);
}

export interface UpdateAgentCommandInput {
  agentId: string;
  expectedUpdatedAt: string | Date;
  patch: UpdateAgentInput;
  updatedBy?: string;
}

function expectedTimestamp(value: string | Date): Date {
  const expected = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(expected.getTime())) {
    throw new DomainError('PRECONDITION_FAILED', 'If-Match timestamp is invalid');
  }
  return expected;
}

export async function updateAgentInTransaction(
  db: ClientBase,
  rawInput: UpdateAgentCommandInput,
): Promise<string> {
  const parsed = updateAgentSchema.safeParse(rawInput.patch);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Agent update is invalid', { issues: parsed.error.issues });
  }
  const input = parsed.data;
  if (input.configuration) validateConfiguration(input.configuration);
  const expected = expectedTimestamp(rawInput.expectedUpdatedAt);
  const { rows } = await db.query<AgentRow>(
    `select a.id::text as id, a.squad_id::text as "squadId", a.code, a.name, a.description,
            a.status, a.current_version_id::text as "currentVersionId",
            a.created_at as "createdAt", a.updated_at as "updatedAt"
       from ai.agent a where a.id = $1::uuid or a.code = $2 for update of a`,
    [rawInput.agentId, rawInput.agentId],
  );
  const agent = rows[0];
  if (!agent) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent');
  if (Math.floor(agent.updatedAt.getTime()) !== Math.floor(expected.getTime())) {
    throw new DomainError('PRECONDITION_FAILED', 'Agent changed since the supplied If-Match timestamp');
  }
  const structural = input.configuration !== undefined || input.limits !== undefined;
  if (!structural) {
    await db.query(
      `update ai.agent set name = coalesce($2, name), description = coalesce($3, description),
              updated_at = clock_timestamp() where id = $1::uuid`,
      [agent.id, input.name ?? null, input.description ?? null],
    );
    return agent.id;
  }
  const currentVersionId = await db.query<{ id: string; version: number }>(
    `select id::text as id, version from ai.agent_version
      where agent_id = $1::uuid order by version desc limit 1`,
    [agent.id],
  );
  const current = currentVersionId.rows[0];
  if (!current) throw new DomainError('RESOURCE_CONFLICT', 'Agent has no version to update');
  const limits = await db.query<{
    timeoutMs: number;
    maxRetries: number;
    maxConcurrency: number;
    maxDepth: number;
    maxTasks: number;
    maxCost: string;
    currency: 'USD';
  }>(
    `select timeout_ms as "timeoutMs", max_retries as "maxRetries", max_concurrency as "maxConcurrency",
            max_depth as "maxDepth", max_tasks as "maxTasks", max_cost::text as "maxCost", currency
       from ai.agent_version where id = $1::uuid`,
    [current.id],
  );
  const mergedLimits = { ...limits.rows[0]!, ...input.limits };
  const validatedLimits = updateAgentSchema.shape.limits.unwrap().safeParse(mergedLimits);
  if (!validatedLimits.success) {
    throw new DomainError('VALIDATION_FAILED', 'Merged agent limits are invalid', {
      issues: validatedLimits.error.issues,
    });
  }
  const configuration = input.configuration ?? (await getAgentConfiguration(db, current.id));
  const nextVersion = current.version + 1;
  const base = await db.query<{
    providerId: string;
    modelConfigurationId: string;
    capabilitySchemaVersion: string;
    promptVersion: string;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
  }>(
    `select provider_id::text as "providerId", model_configuration_id::text as "modelConfigurationId",
            capability_schema_version as "capabilitySchemaVersion", prompt_version as "promptVersion",
            input_schema as "inputSchema", output_schema as "outputSchema"
       from ai.agent_version where id = $1::uuid`,
    [current.id],
  );
  const definition = {
    agentId: agent.id,
    version: nextVersion,
    base: base.rows[0],
    configuration,
    limits: validatedLimits.data,
  };
  const inserted = await db.query<{ id: string }>(
    `insert into ai.agent_version (
       agent_id, version, definition_hash, provider_id, model_configuration_id,
       capability_schema_version, prompt_version, input_schema, output_schema,
       timeout_ms, max_retries, max_concurrency, max_depth, max_tasks, max_cost, currency)
     values ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6, $7, $8::jsonb, $9::jsonb,
             $10, $11, $12, $13, $14, $15::numeric, $16)
     returning id::text as id`,
    [
      agent.id,
      nextVersion,
      sha256(canonicalJson(definition)),
      base.rows[0]!.providerId,
      base.rows[0]!.modelConfigurationId,
      base.rows[0]!.capabilitySchemaVersion,
      base.rows[0]!.promptVersion,
      JSON.stringify(base.rows[0]!.inputSchema),
      JSON.stringify(base.rows[0]!.outputSchema),
      validatedLimits.data.timeoutMs,
      validatedLimits.data.maxRetries,
      validatedLimits.data.maxConcurrency,
      validatedLimits.data.maxDepth,
      validatedLimits.data.maxTasks,
      validatedLimits.data.maxCost,
      validatedLimits.data.currency,
    ],
  );
  const versionId = inserted.rows[0]!.id;
  await insertAgentVersionChildren(db, versionId, current.id, configuration);
  await db.query(
    `update ai.agent set name = coalesce($2, name), description = coalesce($3, description),
            current_version_id = case when status = 'DRAFT' then null else $4::uuid end,
            updated_at = clock_timestamp() where id = $1::uuid`,
    [agent.id, input.name ?? null, input.description ?? null, versionId],
  );
  return agent.id;
}

export async function updateAgent(db: ClientBase, rawInput: UpdateAgentCommandInput): Promise<AgentDto> {
  const agentId = await runInTransaction(db, () => updateAgentInTransaction(db, rawInput));
  return getAgent(db, agentId);
}

export async function listAgentVersions(db: ClientBase, agentId: string): Promise<AgentVersionDto[]> {
  const { rows } = await db.query<AgentVersionRow>(
    `select ${VERSION_COLUMNS}
       from ai.agent_version v
       join ai.ai_model_provider p on p.id = v.provider_id
       join ai.ai_model_configuration m on m.id = v.model_configuration_id
      where v.agent_id = $1::uuid
      order by v.version desc`,
    [agentId],
  );
  return rows.map(versionDto);
}

export async function getAgentVersion(db: ClientBase, versionId: string): Promise<AgentVersionDto> {
  const { rows } = await db.query<AgentVersionRow>(
    `select ${VERSION_COLUMNS}
       from ai.agent_version v
       join ai.ai_model_provider p on p.id = v.provider_id
       join ai.ai_model_configuration m on m.id = v.model_configuration_id
      where v.id = $1::uuid`,
    [versionId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent version');
  return versionDto(row);
}

export async function listAgentCapabilities(
  db: ClientBase,
  agentVersionId: string,
): Promise<AgentCapabilityDto[]> {
  const { rows } = await db.query<CapabilityRow>(
    `select agent_version_id as "agentVersionId", code, description, parameters
       from ai.agent_capability
      where agent_version_id = $1::uuid
      order by code`,
    [agentVersionId],
  );
  return rows.map((row) => ({ code: row.code, description: row.description, parameters: row.parameters }));
}

export async function listAgentPermissions(db: ClientBase, agentVersionId: string): Promise<string[]> {
  const { rows } = await db.query<PermissionRow>(
    `select agent_version_id as "agentVersionId", permission
       from ai.agent_permission
      where agent_version_id = $1::uuid
      order by permission`,
    [agentVersionId],
  );
  return rows.map((row) => row.permission);
}

export async function getAgentConfiguration(
  db: ClientBase,
  agentVersionId: string,
): Promise<Record<string, unknown>> {
  const { rows } = await db.query<ConfigurationRow>(
    `select agent_version_id as "agentVersionId", key, value
       from ai.agent_configuration
      where agent_version_id = $1::uuid
      order by key`,
    [agentVersionId],
  );
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

export async function listAgentToolGrants(
  db: ClientBase,
  agentVersionId: string,
): Promise<AgentToolGrantDto[]> {
  const { rows } = await db.query<ToolGrantRow>(
    `select g.agent_version_id as "agentVersionId", t.id::text as "toolDefinitionId",
            t.code as "toolCode", t.version as "toolVersion", t.description,
            g.parameter_scope as "parameterScope", t.required_permissions as "requiredPermissions",
            t.timeout_ms as "timeoutMs", t.rate_limit_policy as "rateLimitPolicy",
            t.idempotency_policy as "idempotencyPolicy", t.audit_policy as "auditPolicy",
            t.implementation_kind as "implementationKind"
       from ai.agent_tool_grant g
       join ai.agent_tool_definition t on t.id = g.tool_definition_id
      where g.agent_version_id = $1::uuid
      order by t.code, t.version desc`,
    [agentVersionId],
  );
  return rows.map((row) => ({
    toolDefinitionId: row.toolDefinitionId,
    toolCode: row.toolCode,
    toolVersion: row.toolVersion,
    description: row.description,
    parameterScope: row.parameterScope,
    requiredPermissions: row.requiredPermissions,
    timeoutMs: row.timeoutMs,
    rateLimitPolicy: row.rateLimitPolicy,
    idempotencyPolicy: row.idempotencyPolicy,
    auditPolicy: row.auditPolicy,
    implementationKind: row.implementationKind,
  }));
}

export async function listAgentToolDefinitions(db: ClientBase): Promise<AgentToolDefinition[]> {
  const { rows } = await db.query<{
    id: string;
    code: ApprovedAgentToolCode;
    version: number;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    requiredPermissions: string[];
    timeoutMs: number;
    rateLimit: Record<string, unknown>;
    idempotencyPolicy: 'SAFE_RETRY' | 'RESOURCE_BACKED';
    auditPolicy: 'ALL_INVOCATIONS' | 'MUTATIONS_AND_FAILURES';
    errorContract: Record<string, unknown>;
    implementationKind: 'STORED_READ' | 'DETERMINISTIC_ENGINE' | 'PERSISTED_RUN';
    isEnabled: boolean;
    createdAt: Date;
  }>(
    `select id::text as id, code, version, description, input_schema as "inputSchema",
            output_schema as "outputSchema", required_permissions as "requiredPermissions",
            timeout_ms as "timeoutMs", rate_limit_policy as "rateLimit", idempotency_policy as "idempotencyPolicy",
            audit_policy as "auditPolicy", error_contract as "errorContract",
            implementation_kind as "implementationKind", is_enabled as "isEnabled", created_at as "createdAt"
       from ai.agent_tool_definition
      order by code, version desc`,
  );
  return rows.map((row) =>
    agentToolDefinitionSchema.parse({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }),
  );
}

export async function transitionAgent(db: ClientBase, input: TransitionAgentInput): Promise<AgentDto> {
  const expected =
    input.expectedUpdatedAt instanceof Date ? input.expectedUpdatedAt : new Date(input.expectedUpdatedAt);
  if (!Number.isFinite(expected.getTime())) {
    throw new DomainError('PRECONDITION_FAILED', 'If-Match timestamp is invalid');
  }
  const current = await db.query<{ status: AgentLifecycleStatus; updatedAt: Date }>(
    `select status, updated_at as "updatedAt" from ai.agent where id = $1::uuid`,
    [input.agentId],
  );
  const row = current.rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent');
  const transition = transitionAgentLifecycle(row.status, input.event);
  if (!transition.ok) {
    throw new DomainError('RESOURCE_CONFLICT', `Agent lifecycle transition ${input.event} is not allowed`, {
      reason: transition.reason,
      from: transition.from,
    });
  }
  if (input.event === 'REGISTER') {
    if (!input.currentVersionId) {
      throw new DomainError('VALIDATION_FAILED', 'Registering an agent requires its current version');
    }
    const version = await db.query(
      `select 1 from ai.agent_version where id = $1::uuid and agent_id = $2::uuid`,
      [input.currentVersionId, input.agentId],
    );
    if (version.rowCount !== 1) {
      throw new DomainError('VALIDATION_FAILED', 'Current version does not belong to the agent');
    }
  }

  const updated = await db.query<{ id: string }>(
    `update ai.agent
        set status = $2,
            current_version_id = case when $3 then $4::uuid else current_version_id end,
            updated_at = clock_timestamp()
      where id = $1::uuid and status = $5 and date_trunc('milliseconds', updated_at) = $6`,
    [
      input.agentId,
      transition.status,
      input.event === 'REGISTER',
      input.currentVersionId ?? null,
      row.status,
      expected.toISOString(),
    ],
  );
  if (updated.rowCount !== 1) {
    throw new DomainError('PRECONDITION_FAILED', 'Agent changed since the supplied If-Match timestamp');
  }
  return getAgent(db, input.agentId);
}

export async function getAgentExecutionEligibility(
  db: ClientBase,
  agentIdOrCode: string,
): Promise<AgentExecutionEligibility> {
  const { rows } = await db.query<{
    id: string;
    status: AgentLifecycleStatus;
    currentVersionId: string | null;
  }>(
    `select id::text as id, status, current_version_id::text as "currentVersionId"
       from ai.agent
      where id::text = $1 or code = $2
      limit 1`,
    [agentIdOrCode, agentIdOrCode],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such agent');
  const eligibility = agentExecutionEligibility(row.status);
  return {
    agentId: row.id,
    eligible: eligibility.eligible,
    ...(eligibility.eligible ? {} : { reason: eligibility.reason }),
    agentVersionId: row.currentVersionId,
  };
}

export async function getExecutableAgentVersion(
  db: ClientBase,
  agentIdOrCode: string,
): Promise<AgentVersionDto | null> {
  const eligibility = await getAgentExecutionEligibility(db, agentIdOrCode);
  if (!eligibility.eligible || !eligibility.agentVersionId) return null;
  return getAgentVersion(db, eligibility.agentVersionId);
}

export async function assertExecutableAgentVersion(
  db: ClientBase,
  agentIdOrCode: string,
): Promise<AgentVersionDto> {
  const eligibility = await getAgentExecutionEligibility(db, agentIdOrCode);
  if (!eligibility.eligible || !eligibility.agentVersionId) {
    throw new DomainError('RESOURCE_CONFLICT', 'Agent is not eligible for execution', {
      reason: eligibility.reason ?? 'AGENT_NOT_ACTIVE',
      agentId: eligibility.agentId,
    });
  }
  return getAgentVersion(db, eligibility.agentVersionId);
}

export async function getAgentMonitoringSummary(
  db: ClientBase,
  options: { recentLimit?: number } = {},
): Promise<AgentMonitoringSummary> {
  const limit = options.recentLimit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Recent monitoring limit must be between 1 and 100');
  }
  const generatedAt = new Date();
  const [
    counts,
    agents,
    workflows,
    executions,
    steps,
    tools,
    providers,
    usage,
    recentExecutions,
    recentTools,
    recentProviders,
  ] = await Promise.all([
    db.query<{
      agents: number;
      agentVersions: number;
      workflows: number;
      executions: number;
      toolDefinitions: number;
      toolInvocations: number;
      providerAttempts: number;
      usageRecords: number;
    }>(
      `select (select count(*)::integer from ai.agent) as agents,
                (select count(*)::integer from ai.agent_version) as "agentVersions",
                (select count(*)::integer from ai.agent_workflow) as workflows,
                (select count(*)::integer from ai.agent_execution) as executions,
                (select count(*)::integer from ai.agent_tool_definition) as "toolDefinitions",
                (select count(*)::integer from ai.tool_invocation) as "toolInvocations",
                (select count(*)::integer from ai.provider_attempt) as "providerAttempts",
                (select count(*)::integer from ai.ai_usage_record) as "usageRecords"`,
    ),
    db.query<{ status: AgentLifecycleStatus; count: number }>(
      'select status, count(*)::integer as count from ai.agent group by status order by status',
    ),
    db.query<{ status: string; count: number }>(
      'select status, count(*)::integer as count from ai.agent_workflow group by status order by status',
    ),
    db.query<{ status: string; count: number }>(
      'select status, count(*)::integer as count from ai.agent_execution group by status order by status',
    ),
    db.query<{ status: string; count: number }>(
      'select status, count(*)::integer as count from ai.agent_execution_step group by status order by status',
    ),
    db.query<{ outcome: string; count: number }>(
      'select outcome, count(*)::integer as count from ai.tool_invocation group by outcome order by outcome',
    ),
    db.query<{ outcome: string; count: number }>(
      'select outcome, count(*)::integer as count from ai.provider_attempt group by outcome order by outcome',
    ),
    db.query<{
      totalTokens: string;
      knownCost: string | null;
      currency: 'USD' | null;
      unknownCostRecords: number;
    }>(
      `select coalesce(sum(total_tokens), 0)::bigint::text as "totalTokens", sum(cost)::text as "knownCost",
                case when count(cost) > 0 then 'USD' else null end as currency,
                count(*) filter (where cost is null)::integer as "unknownCostRecords"
           from ai.ai_usage_record`,
    ),
    db.query<{
      id: string;
      workflowId: string;
      status: string;
      createdAt: Date;
      completedAt: Date | null;
    }>(
      `select id::text as id, workflow_id::text as "workflowId", status, created_at as "createdAt",
                completed_at as "completedAt" from ai.agent_execution order by created_at desc, id desc limit $1`,
      [limit],
    ),
    db.query<{ id: string; executionId: string; toolCode: string; outcome: string; createdAt: Date }>(
      `select i.id::text as id, i.execution_id::text as "executionId", t.code as "toolCode",
                i.outcome, i.created_at as "createdAt"
           from ai.tool_invocation i join ai.agent_tool_definition t on t.id = i.tool_definition_id
          order by i.created_at desc, i.id desc limit $1`,
      [limit],
    ),
    db.query<{
      id: string;
      executionId: string;
      providerId: string;
      outcome: string;
      cost: string | null;
      startedAt: Date;
      completedAt: Date | null;
    }>(
      `select id::text as id, execution_id::text as "executionId", provider_id::text as "providerId",
                outcome, cost::text as cost, started_at as "startedAt", completed_at as "completedAt"
           from ai.provider_attempt order by started_at desc, id desc limit $1`,
      [limit],
    ),
  ]);
  const usageRow = usage.rows[0]!;
  const totalTokens = Number(usageRow.totalTokens);
  if (!Number.isSafeInteger(totalTokens) || totalTokens < 0) {
    throw new DomainError('VALIDATION_FAILED', 'Aggregated usage exceeds the supported range');
  }
  return {
    generatedAt: generatedAt.toISOString(),
    counts: counts.rows[0]!,
    agentsByStatus: agents.rows,
    workflowsByStatus: workflows.rows,
    executionsByStatus: executions.rows,
    stepsByStatus: steps.rows,
    toolInvocationsByOutcome: tools.rows,
    providerAttemptsByOutcome: providers.rows,
    usage: {
      totalTokens,
      knownCost: usageRow.knownCost,
      currency: usageRow.currency,
      unknownCostRecords: usageRow.unknownCostRecords,
    },
    recentExecutions: recentExecutions.rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
    recentToolInvocations: recentTools.rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    })),
    recentProviderAttempts: recentProviders.rows.map((row) => ({
      ...row,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
  };
}
