import type { ClientBase } from 'pg';
import { Decimal } from 'decimal.js';
import {
  AI_PROVIDER_ATTEMPT_OUTCOMES,
  AI_PROVIDER_HEALTH_STATES,
  nonNegativeProviderCost,
  toDecimalString,
  type AiAdapterKind,
  type AiModelCapability,
  type AiProviderAttemptOutcome,
  type AiProviderCode,
  type AiProviderHealthState,
} from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';

export interface AiProviderDto {
  id: string;
  code: AiProviderCode;
  name: string;
  adapterKind: AiAdapterKind;
  healthState: AiProviderHealthState;
  endpointHost: string | null;
  capabilitySchemaVersion: string;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface AiProviderHealthDto {
  providerId: string;
  providerCode: AiProviderCode;
  healthState: AiProviderHealthState;
  lastCheckedAt: string | null;
}

export interface AiModelConfigurationDto {
  id: string;
  providerId: string;
  providerCode: AiProviderCode;
  modelCode: string;
  modelVersion: string;
  capabilities: AiModelCapability[];
  contextWindow: number;
  maxOutputTokens: number;
  pricingVersion: string;
  inputPricePerMillion: string | null;
  outputPricePerMillion: string | null;
  currency: 'USD' | null;
  timeoutMs: number;
  maxRetries: number;
  isEnabled: boolean;
  createdAt: string;
}

export interface ListAiModelsQuery {
  providerCode?: AiProviderCode;
  enabledOnly?: boolean;
  limit?: number;
}

export interface UpdateProviderHealthInput {
  providerIdOrCode: string;
  healthState: AiProviderHealthState;
  checkedAt?: string | Date;
}

export interface RecordProviderAttemptInput {
  executionId: string;
  stepKey: string;
  providerId: string;
  modelConfigurationId: string;
  attemptNumber?: number;
  requestHash: string;
  outcome: AiProviderAttemptOutcome;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  providerRequestId?: string | null;
  redactedError?: Record<string, unknown> | null;
  startedAt?: string | Date;
  completedAt?: string | Date;
}

export interface BeginProviderAttemptInput {
  executionId: string;
  stepKey: string;
  providerId: string;
  modelConfigurationId: string;
  attemptNumber?: number;
  requestHash: string;
  startedAt?: string | Date;
}

export interface FinishProviderAttemptInput {
  providerAttemptId: string;
  outcome: AiProviderAttemptOutcome;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  providerRequestId?: string | null;
  redactedError?: Record<string, unknown> | null;
  completedAt?: string | Date;
}

export interface ProviderAttemptDto {
  id: string;
  executionId: string;
  stepKey: string;
  providerId: string;
  modelConfigurationId: string;
  attemptNumber: number;
  requestHash: string;
  outcome: AiProviderAttemptOutcome;
  inputTokens: number;
  outputTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  latencyMs: number;
  providerRequestId: string | null;
  redactedError: Record<string, unknown> | null;
  startedAt: string;
  completedAt: string | null;
}

export interface AiUsageRecordDto {
  id: string;
  providerId: string;
  modelConfigurationId: string;
  executionId: string;
  providerAttemptId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  recordedAt: string;
}

export interface RecordProviderAttemptResult {
  attempt: ProviderAttemptDto;
  usage: AiUsageRecordDto;
}

interface ProviderRow {
  id: string;
  code: AiProviderCode;
  name: string;
  adapterKind: AiAdapterKind;
  healthState: AiProviderHealthState;
  endpointHost: string | null;
  capabilitySchemaVersion: string;
  lastCheckedAt: Date | null;
  createdAt: Date;
}

interface ModelRow {
  id: string;
  providerId: string;
  providerCode: AiProviderCode;
  modelCode: string;
  modelVersion: string;
  capabilities: AiModelCapability[];
  contextWindow: number;
  maxOutputTokens: number;
  pricingVersion: string;
  inputPricePerMillion: string | null;
  outputPricePerMillion: string | null;
  currency: 'USD' | null;
  timeoutMs: number;
  maxRetries: number;
  isEnabled: boolean;
  createdAt: Date;
}

const PROVIDER_COLUMNS = `
  id::text as id, code, name, adapter_kind as "adapterKind", health_state as "healthState",
  endpoint_host as "endpointHost", capability_schema_version as "capabilitySchemaVersion",
  last_checked_at as "lastCheckedAt", created_at as "createdAt"`;

const MODEL_COLUMNS = `
  m.id::text as id, m.provider_id::text as "providerId", p.code as "providerCode",
  m.model_code as "modelCode", m.model_version as "modelVersion", m.capabilities,
  m.context_window as "contextWindow", m.max_output_tokens as "maxOutputTokens",
  m.pricing_version as "pricingVersion",
  m.input_price_per_million::text as "inputPricePerMillion",
  m.output_price_per_million::text as "outputPricePerMillion", m.currency,
  m.timeout_ms as "timeoutMs", m.max_retries as "maxRetries", m.is_enabled as "isEnabled",
  m.created_at as "createdAt"`;

function providerDto(row: ProviderRow): AiProviderDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    adapterKind: row.adapterKind,
    healthState: row.healthState,
    endpointHost: row.endpointHost,
    capabilitySchemaVersion: row.capabilitySchemaVersion,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function modelDto(row: ModelRow): AiModelConfigurationDto {
  return {
    id: row.id,
    providerId: row.providerId,
    providerCode: row.providerCode,
    modelCode: row.modelCode,
    modelVersion: row.modelVersion,
    capabilities: row.capabilities,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    pricingVersion: row.pricingVersion,
    inputPricePerMillion: row.inputPricePerMillion,
    outputPricePerMillion: row.outputPricePerMillion,
    currency: row.currency,
    timeoutMs: row.timeoutMs,
    maxRetries: row.maxRetries,
    isEnabled: row.isEnabled,
    createdAt: row.createdAt.toISOString(),
  };
}

function validDate(value: string | Date, label: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new DomainError('VALIDATION_FAILED', `${label} must be a valid timestamp`);
  }
  return date;
}

function nonNegativeInteger(value: number, label: string, maximum = 2_147_483_647): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new DomainError('VALIDATION_FAILED', `${label} must be a nonnegative integer`);
  }
  return value;
}

const SECRET_KEY =
  /(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|passwd|credential|cookie)/i;

function redactString(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/([?&](?:key|token|access_token|api_key|secret|password)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]');
}

function redactDetails(value: unknown, seen = new Set<object>()): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value !== 'object') return '[REDACTED]';
  if (seen.has(value)) throw new DomainError('VALIDATION_FAILED', 'Provider error details must be acyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => redactDetails(entry, seen));
    const output = Object.create(null) as Record<string, unknown>;
    for (const [key, entry] of Object.entries(value)) {
      output[key] = SECRET_KEY.test(key) ? '[REDACTED]' : redactDetails(entry, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

function calculateCost(
  inputPricePerMillion: string | null,
  outputPricePerMillion: string | null,
  currency: 'USD' | null,
  inputTokens: number,
  outputTokens: number,
): { cost: string | null; currency: 'USD' | null } {
  if (inputPricePerMillion === null || outputPricePerMillion === null || currency === null) {
    return { cost: null, currency: null };
  }
  const input = new Decimal(inputPricePerMillion).times(new Decimal(inputTokens)).div(1_000_000);
  const output = new Decimal(outputPricePerMillion).times(new Decimal(outputTokens)).div(1_000_000);
  const cost = toDecimalString(input.plus(output), 6);
  const parsed = nonNegativeProviderCost.safeParse(cost);
  if (!parsed.success) {
    throw new DomainError('VALIDATION_FAILED', 'Calculated provider cost is outside the supported range');
  }
  return { cost: parsed.data, currency };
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

export async function listAiProviders(db: ClientBase): Promise<AiProviderDto[]> {
  const { rows } = await db.query<ProviderRow>(
    `select ${PROVIDER_COLUMNS} from ai.ai_model_provider order by code`,
  );
  return rows.map(providerDto);
}

export async function getAiProvider(db: ClientBase, idOrCode: string): Promise<AiProviderDto> {
  const { rows } = await db.query<ProviderRow>(
    `select ${PROVIDER_COLUMNS} from ai.ai_model_provider where id::text = $1 or code = $2 limit 1`,
    [idOrCode, idOrCode],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such AI provider');
  return providerDto(row);
}

export async function listAiModelConfigurations(
  db: ClientBase,
  query: ListAiModelsQuery = {},
): Promise<AiModelConfigurationDto[]> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Model limit must be an integer between 1 and 100');
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.providerCode) {
    params.push(query.providerCode);
    conditions.push(`p.code = $${params.length}`);
  }
  if (query.enabledOnly) conditions.push('m.is_enabled');
  params.push(limit);
  const { rows } = await db.query<ModelRow>(
    `select ${MODEL_COLUMNS}
       from ai.ai_model_configuration m
       join ai.ai_model_provider p on p.id = m.provider_id
      ${conditions.length > 0 ? `where ${conditions.join(' and ')}` : ''}
      order by p.code, m.model_code, m.model_version
      limit $${params.length}`,
    params,
  );
  return rows.map(modelDto);
}

export async function getAiModelConfiguration(
  db: ClientBase,
  modelConfigurationId: string,
): Promise<AiModelConfigurationDto> {
  const { rows } = await db.query<ModelRow>(
    `select ${MODEL_COLUMNS}
       from ai.ai_model_configuration m
       join ai.ai_model_provider p on p.id = m.provider_id
      where m.id = $1::uuid`,
    [modelConfigurationId],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such AI model configuration');
  return modelDto(row);
}

export async function listAiProviderHealth(db: ClientBase): Promise<AiProviderHealthDto[]> {
  const { rows } = await db.query<{
    providerId: string;
    providerCode: AiProviderCode;
    healthState: AiProviderHealthState;
    lastCheckedAt: Date | null;
  }>(
    `select id::text as "providerId", code as "providerCode", health_state as "healthState",
            last_checked_at as "lastCheckedAt"
       from ai.ai_model_provider
      order by code`,
  );
  return rows.map((row) => ({
    ...row,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
  }));
}

export async function updateAiProviderHealth(
  db: ClientBase,
  input: UpdateProviderHealthInput,
): Promise<AiProviderHealthDto> {
  if (!AI_PROVIDER_HEALTH_STATES.includes(input.healthState)) {
    throw new DomainError('VALIDATION_FAILED', 'Provider health state is invalid');
  }
  const checkedAt = input.checkedAt ? validDate(input.checkedAt, 'checkedAt') : null;
  const { rows } = await db.query<{
    providerId: string;
    providerCode: AiProviderCode;
    healthState: AiProviderHealthState;
    lastCheckedAt: Date;
  }>(
    `update ai.ai_model_provider
        set health_state = $2, last_checked_at = coalesce($3::timestamptz, clock_timestamp())
      where id::text = $1 or code = $1
      returning id::text as "providerId", code as "providerCode", health_state as "healthState",
                last_checked_at as "lastCheckedAt"`,
    [input.providerIdOrCode, input.healthState, checkedAt],
  );
  const row = rows[0];
  if (!row) throw new DomainError('RESOURCE_NOT_FOUND', 'No such AI provider');
  return { ...row, lastCheckedAt: row.lastCheckedAt.toISOString() };
}

export async function recordProviderAttemptInTransaction(
  db: ClientBase,
  input: RecordProviderAttemptInput,
): Promise<RecordProviderAttemptResult> {
  if (!AI_PROVIDER_ATTEMPT_OUTCOMES.includes(input.outcome)) {
    throw new DomainError('VALIDATION_FAILED', 'Provider attempt outcome is invalid');
  }
  if (!/^[a-f0-9]{64}$/.test(input.requestHash)) {
    throw new DomainError('VALIDATION_FAILED', 'requestHash must be a SHA-256 hexadecimal digest');
  }
  const inputTokens = nonNegativeInteger(input.inputTokens ?? 0, 'inputTokens');
  const outputTokens = nonNegativeInteger(input.outputTokens ?? 0, 'outputTokens');
  if (inputTokens + outputTokens > 2_147_483_647) {
    throw new DomainError('VALIDATION_FAILED', 'Total token count is outside the supported range');
  }
  const latencyMs = nonNegativeInteger(input.latencyMs, 'latencyMs');
  const startedAt = input.startedAt ? validDate(input.startedAt, 'startedAt') : new Date();
  const completedAt = input.completedAt ? validDate(input.completedAt, 'completedAt') : new Date();
  if (completedAt < startedAt) {
    throw new DomainError('VALIDATION_FAILED', 'completedAt cannot precede startedAt');
  }
  if (
    input.providerRequestId &&
    (input.providerRequestId.length > 255 ||
      [...input.providerRequestId].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      }))
  ) {
    throw new DomainError('VALIDATION_FAILED', 'providerRequestId is invalid');
  }
  if (
    input.redactedError != null &&
    (typeof input.redactedError !== 'object' || Array.isArray(input.redactedError))
  ) {
    throw new DomainError('VALIDATION_FAILED', 'redactedError must be an object');
  }
  const redactedError =
    input.redactedError == null ? null : (redactDetails(input.redactedError) as Record<string, unknown>);

  const model = await db.query<ModelRow>(
    `select ${MODEL_COLUMNS}
       from ai.ai_model_configuration m
       join ai.ai_model_provider p on p.id = m.provider_id
      where m.id = $1::uuid and m.provider_id = $2::uuid
      for share of m`,
    [input.modelConfigurationId, input.providerId],
  );
  const modelRow = model.rows[0];
  if (!modelRow) {
    throw new DomainError('RESOURCE_NOT_FOUND', 'Model configuration does not belong to the provider');
  }
  const step = await db.query<{ executionId: string }>(
    `select execution_id::text as "executionId" from ai.agent_execution_step
      where execution_id = $1::uuid and step_key = $2
      for update`,
    [input.executionId, input.stepKey],
  );
  if (!step.rows[0]) throw new DomainError('RESOURCE_NOT_FOUND', 'No such execution step');

  let attemptNumber = input.attemptNumber;
  if (attemptNumber === undefined) {
    const next = await db.query<{ next: number }>(
      `select coalesce(max(attempt_number), 0) + 1::integer as next
         from ai.provider_attempt where execution_id = $1::uuid and step_key = $2`,
      [input.executionId, input.stepKey],
    );
    attemptNumber = next.rows[0]!.next;
  }
  if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1 || attemptNumber > 2_147_483_647) {
    throw new DomainError('VALIDATION_FAILED', 'attemptNumber must be a positive integer');
  }

  const priced =
    input.outcome === 'UNKNOWN'
      ? { cost: null, currency: null }
      : calculateCost(
          modelRow.inputPricePerMillion,
          modelRow.outputPricePerMillion,
          modelRow.currency,
          inputTokens,
          outputTokens,
        );
  const attempt = await db.query<ProviderAttemptDto & { startedAt: Date; completedAt: Date | null }>(
    `insert into ai.provider_attempt (
       execution_id, step_key, provider_id, model_configuration_id, attempt_number, request_hash,
       outcome, input_tokens, output_tokens, cost, currency, latency_ms, provider_request_id,
       redacted_error, started_at, completed_at)
     values ($1::uuid, $2, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10::numeric, $11, $12, $13,
             $14::jsonb, $15::timestamptz, $16::timestamptz)
     returning id::text as id, execution_id::text as "executionId", step_key as "stepKey",
               provider_id::text as "providerId", model_configuration_id::text as "modelConfigurationId",
               attempt_number as "attemptNumber", request_hash as "requestHash", outcome,
               input_tokens as "inputTokens", output_tokens as "outputTokens", cost::text as cost,
               currency, latency_ms as "latencyMs", provider_request_id as "providerRequestId",
               redacted_error as "redactedError", started_at as "startedAt", completed_at as "completedAt"`,
    [
      input.executionId,
      input.stepKey,
      input.providerId,
      input.modelConfigurationId,
      attemptNumber,
      input.requestHash,
      input.outcome,
      inputTokens,
      outputTokens,
      priced.cost,
      priced.currency,
      latencyMs,
      input.providerRequestId ?? null,
      redactedError === null ? null : JSON.stringify(redactedError),
      startedAt.toISOString(),
      completedAt.toISOString(),
    ],
  );
  const attemptRow = attempt.rows[0]!;
  const usage = await db.query<AiUsageRecordDto & { recordedAt: Date }>(
    `insert into ai.ai_usage_record (
       provider_id, model_configuration_id, execution_id, provider_attempt_id,
       input_tokens, output_tokens, total_tokens, cost, currency)
     values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8::numeric, $9)
     returning id::text as id, provider_id::text as "providerId",
               model_configuration_id::text as "modelConfigurationId", execution_id::text as "executionId",
               provider_attempt_id::text as "providerAttemptId", input_tokens as "inputTokens",
               output_tokens as "outputTokens", total_tokens as "totalTokens", cost::text as cost,
               currency, recorded_at as "recordedAt"`,
    [
      input.providerId,
      input.modelConfigurationId,
      input.executionId,
      attemptRow.id,
      inputTokens,
      outputTokens,
      inputTokens + outputTokens,
      priced.cost,
      priced.currency,
    ],
  );
  const usageRow = usage.rows[0]!;
  return {
    attempt: {
      ...attemptRow,
      startedAt: attemptRow.startedAt.toISOString(),
      completedAt: attemptRow.completedAt?.toISOString() ?? null,
    },
    usage: { ...usageRow, recordedAt: usageRow.recordedAt.toISOString() },
  };
}

export async function recordProviderAttempt(
  db: ClientBase,
  input: RecordProviderAttemptInput,
): Promise<RecordProviderAttemptResult> {
  return runInTransaction(db, () => recordProviderAttemptInTransaction(db, input));
}

export async function beginProviderAttemptInTransaction(
  db: ClientBase,
  input: BeginProviderAttemptInput,
): Promise<ProviderAttemptDto> {
  if (!/^[a-f0-9]{64}$/.test(input.requestHash)) {
    throw new DomainError('VALIDATION_FAILED', 'requestHash must be a SHA-256 hexadecimal digest');
  }
  const startedAt = input.startedAt ? validDate(input.startedAt, 'startedAt') : new Date();
  const model = await db.query<{ id: string }>(
    `select m.id::text as id from ai.ai_model_configuration m
      where m.id = $1::uuid and m.provider_id = $2::uuid for share of m`,
    [input.modelConfigurationId, input.providerId],
  );
  if (!model.rows[0]) {
    throw new DomainError('RESOURCE_NOT_FOUND', 'Model configuration does not belong to the provider');
  }
  const step = await db.query<{ executionId: string }>(
    `select execution_id::text as "executionId" from ai.agent_execution_step
      where execution_id = $1::uuid and step_key = $2 for update`,
    [input.executionId, input.stepKey],
  );
  if (!step.rows[0]) throw new DomainError('RESOURCE_NOT_FOUND', 'No such execution step');
  let attemptNumber = input.attemptNumber;
  if (attemptNumber === undefined) {
    const next = await db.query<{ next: number }>(
      `select coalesce(max(attempt_number), 0) + 1::integer as next
         from ai.provider_attempt where execution_id = $1::uuid and step_key = $2`,
      [input.executionId, input.stepKey],
    );
    attemptNumber = next.rows[0]!.next;
  }
  if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1 || attemptNumber > 2_147_483_647) {
    throw new DomainError('VALIDATION_FAILED', 'attemptNumber must be a positive integer');
  }
  const attempt = await db.query<ProviderAttemptDto & { startedAt: Date; completedAt: Date | null }>(
    `insert into ai.provider_attempt (
       execution_id, step_key, provider_id, model_configuration_id, attempt_number, request_hash,
       outcome, input_tokens, output_tokens, cost, currency, latency_ms, started_at, completed_at)
     values ($1::uuid, $2, $3::uuid, $4::uuid, $5, $6, 'UNKNOWN', 0, 0, null, null, 0,
             $7::timestamptz, null)
     returning id::text as id, execution_id::text as "executionId", step_key as "stepKey",
               provider_id::text as "providerId", model_configuration_id::text as "modelConfigurationId",
               attempt_number as "attemptNumber", request_hash as "requestHash", outcome,
               input_tokens as "inputTokens", output_tokens as "outputTokens", cost::text as cost,
               currency, latency_ms as "latencyMs", provider_request_id as "providerRequestId",
               redacted_error as "redactedError", started_at as "startedAt", completed_at as "completedAt"`,
    [
      input.executionId,
      input.stepKey,
      input.providerId,
      input.modelConfigurationId,
      attemptNumber,
      input.requestHash,
      startedAt.toISOString(),
    ],
  );
  const row = attempt.rows[0]!;
  return { ...row, startedAt: row.startedAt.toISOString(), completedAt: null };
}

export async function finishProviderAttemptInTransaction(
  db: ClientBase,
  input: FinishProviderAttemptInput,
): Promise<RecordProviderAttemptResult> {
  if (!AI_PROVIDER_ATTEMPT_OUTCOMES.includes(input.outcome)) {
    throw new DomainError('VALIDATION_FAILED', 'Provider attempt outcome is invalid');
  }
  const inputTokens = nonNegativeInteger(input.inputTokens ?? 0, 'inputTokens');
  const outputTokens = nonNegativeInteger(input.outputTokens ?? 0, 'outputTokens');
  if (inputTokens + outputTokens > 2_147_483_647) {
    throw new DomainError('VALIDATION_FAILED', 'Total token count is outside the supported range');
  }
  const latencyMs = nonNegativeInteger(input.latencyMs, 'latencyMs');
  const completedAt = input.completedAt ? validDate(input.completedAt, 'completedAt') : new Date();
  if (
    input.providerRequestId &&
    (input.providerRequestId.length > 255 ||
      [...input.providerRequestId].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      }))
  ) {
    throw new DomainError('VALIDATION_FAILED', 'providerRequestId is invalid');
  }
  if (
    input.redactedError != null &&
    (typeof input.redactedError !== 'object' || Array.isArray(input.redactedError))
  ) {
    throw new DomainError('VALIDATION_FAILED', 'redactedError must be an object');
  }
  const redactedError =
    input.redactedError == null ? null : (redactDetails(input.redactedError) as Record<string, unknown>);
  const locked = await db.query<ProviderAttemptDto & { startedAt: Date; completedAt: Date | null }>(
    `select a.id::text as id, a.execution_id::text as "executionId", a.step_key as "stepKey",
            a.provider_id::text as "providerId", a.model_configuration_id::text as "modelConfigurationId",
            a.attempt_number as "attemptNumber", a.request_hash as "requestHash", a.outcome,
            a.input_tokens as "inputTokens", a.output_tokens as "outputTokens", a.cost::text as cost,
            a.currency, a.latency_ms as "latencyMs", a.provider_request_id as "providerRequestId",
            a.redacted_error as "redactedError", a.started_at as "startedAt", a.completed_at as "completedAt"
       from ai.provider_attempt a where a.id = $1::uuid for update`,
    [input.providerAttemptId],
  );
  const attemptRow = locked.rows[0];
  if (!attemptRow) throw new DomainError('RESOURCE_NOT_FOUND', 'No such provider attempt');
  if (attemptRow.completedAt) {
    const usage = await db.query<AiUsageRecordDto & { recordedAt: Date }>(
      `select id::text as id, provider_id::text as "providerId",
              model_configuration_id::text as "modelConfigurationId", execution_id::text as "executionId",
              provider_attempt_id::text as "providerAttemptId", input_tokens as "inputTokens",
              output_tokens as "outputTokens", total_tokens as "totalTokens", cost::text as cost,
              currency, recorded_at as "recordedAt"
         from ai.ai_usage_record where provider_attempt_id = $1::uuid`,
      [attemptRow.id],
    );
    const usageRow = usage.rows[0];
    if (!usageRow)
      throw new DomainError('RESOURCE_CONFLICT', 'Finished provider attempt has no usage record');
    return {
      attempt: {
        ...attemptRow,
        startedAt: attemptRow.startedAt.toISOString(),
        completedAt: attemptRow.completedAt.toISOString(),
      },
      usage: { ...usageRow, recordedAt: usageRow.recordedAt.toISOString() },
    };
  }
  if (completedAt < attemptRow.startedAt) {
    throw new DomainError('VALIDATION_FAILED', 'completedAt cannot precede startedAt');
  }
  const model = await db.query<ModelRow>(
    `select ${MODEL_COLUMNS}
       from ai.ai_model_configuration m
       join ai.ai_model_provider p on p.id = m.provider_id
      where m.id = $1::uuid and m.provider_id = $2::uuid`,
    [attemptRow.modelConfigurationId, attemptRow.providerId],
  );
  const modelRow = model.rows[0];
  if (!modelRow) throw new DomainError('RESOURCE_NOT_FOUND', 'No such provider model configuration');
  const priced =
    input.outcome === 'UNKNOWN'
      ? { cost: null, currency: null }
      : calculateCost(
          modelRow.inputPricePerMillion,
          modelRow.outputPricePerMillion,
          modelRow.currency,
          inputTokens,
          outputTokens,
        );
  const updated = await db.query<ProviderAttemptDto & { startedAt: Date; completedAt: Date | null }>(
    `update ai.provider_attempt
        set outcome = $2, input_tokens = $3, output_tokens = $4, cost = $5::numeric, currency = $6,
            latency_ms = $7, provider_request_id = $8, redacted_error = $9::jsonb,
            completed_at = $10::timestamptz
      where id = $1::uuid
      returning id::text as id, execution_id::text as "executionId", step_key as "stepKey",
                provider_id::text as "providerId", model_configuration_id::text as "modelConfigurationId",
                attempt_number as "attemptNumber", request_hash as "requestHash", outcome,
                input_tokens as "inputTokens", output_tokens as "outputTokens", cost::text as cost,
                currency, latency_ms as "latencyMs", provider_request_id as "providerRequestId",
                redacted_error as "redactedError", started_at as "startedAt", completed_at as "completedAt"`,
    [
      attemptRow.id,
      input.outcome,
      inputTokens,
      outputTokens,
      priced.cost,
      priced.currency,
      latencyMs,
      input.providerRequestId ?? null,
      redactedError === null ? null : JSON.stringify(redactedError),
      completedAt.toISOString(),
    ],
  );
  const finished = updated.rows[0]!;
  const usage = await db.query<AiUsageRecordDto & { recordedAt: Date }>(
    `insert into ai.ai_usage_record (
       provider_id, model_configuration_id, execution_id, provider_attempt_id,
       input_tokens, output_tokens, total_tokens, cost, currency)
     values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8::numeric, $9)
     returning id::text as id, provider_id::text as "providerId",
               model_configuration_id::text as "modelConfigurationId", execution_id::text as "executionId",
               provider_attempt_id::text as "providerAttemptId", input_tokens as "inputTokens",
               output_tokens as "outputTokens", total_tokens as "totalTokens", cost::text as cost,
               currency, recorded_at as "recordedAt"`,
    [
      finished.providerId,
      finished.modelConfigurationId,
      finished.executionId,
      finished.id,
      inputTokens,
      outputTokens,
      inputTokens + outputTokens,
      priced.cost,
      priced.currency,
    ],
  );
  const usageRow = usage.rows[0]!;
  return {
    attempt: {
      ...finished,
      startedAt: finished.startedAt.toISOString(),
      completedAt: finished.completedAt?.toISOString() ?? null,
    },
    usage: { ...usageRow, recordedAt: usageRow.recordedAt.toISOString() },
  };
}

export async function beginProviderAttempt(
  db: ClientBase,
  input: BeginProviderAttemptInput,
): Promise<ProviderAttemptDto> {
  return runInTransaction(db, () => beginProviderAttemptInTransaction(db, input));
}

export async function finishProviderAttempt(
  db: ClientBase,
  input: FinishProviderAttemptInput,
): Promise<RecordProviderAttemptResult> {
  return runInTransaction(db, () => finishProviderAttemptInTransaction(db, input));
}

export async function listProviderAttempts(
  db: ClientBase,
  query: { executionId: string; limit?: number },
): Promise<ProviderAttemptDto[]> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Attempt limit must be an integer between 1 and 100');
  }
  const { rows } = await db.query<ProviderAttemptDto & { startedAt: Date; completedAt: Date | null }>(
    `select id::text as id, execution_id::text as "executionId", step_key as "stepKey",
            provider_id::text as "providerId", model_configuration_id::text as "modelConfigurationId",
            attempt_number as "attemptNumber", request_hash as "requestHash", outcome,
            input_tokens as "inputTokens", output_tokens as "outputTokens", cost::text as cost,
            currency, latency_ms as "latencyMs", provider_request_id as "providerRequestId",
            redacted_error as "redactedError", started_at as "startedAt", completed_at as "completedAt"
       from ai.provider_attempt
      where execution_id = $1::uuid
      order by started_at, id
      limit $2`,
    [query.executionId, limit],
  );
  return rows.map((row) => ({
    ...row,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  }));
}
