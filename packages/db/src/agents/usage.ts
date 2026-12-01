import type { ClientBase } from 'pg';
import type { AiProviderCode } from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';

export interface AiUsageSummaryDto {
  providerId: string;
  providerCode: AiProviderCode;
  modelConfigurationId: string;
  modelCode: string;
  modelVersion: string;
  executionId: string | null;
  recordCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  unknownCostRecords: number;
}

export interface AiUsageTotalsDto {
  recordCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  unknownCostRecords: number;
}

export interface AiUsageSummaryQuery {
  providerCode?: AiProviderCode;
  modelCode?: string;
  executionId?: string;
  from?: string;
  to?: string;
  limit?: number;
}

interface UsageAggregateRow {
  providerId: string;
  providerCode: AiProviderCode;
  modelConfigurationId: string;
  modelCode: string;
  modelVersion: string;
  executionId: string | null;
  recordCount: number;
  inputTokens: string;
  outputTokens: string;
  totalTokens: string;
  cost: string | null;
  currency: 'USD' | null;
  unknownCostRecords: number;
}

interface UsageTotalsRow {
  recordCount: number;
  inputTokens: string;
  outputTokens: string;
  totalTokens: string;
  cost: string | null;
  currency: 'USD' | null;
  unknownCostRecords: number;
}

const AGGREGATE_COLUMNS = `
  count(*)::integer as "recordCount",
  coalesce(sum(u.input_tokens), 0)::bigint as "inputTokens",
  coalesce(sum(u.output_tokens), 0)::bigint as "outputTokens",
  coalesce(sum(u.total_tokens), 0)::bigint as "totalTokens",
  sum(u.cost)::text as cost,
  case when count(u.cost) > 0 then 'USD' else null end as currency,
  count(*) filter (where u.cost is null)::integer as "unknownCostRecords"`;

function safeTokenCount(value: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new DomainError('VALIDATION_FAILED', 'Aggregated token count exceeds the supported range');
  }
  return count;
}

function aggregateDto(row: UsageAggregateRow): AiUsageSummaryDto {
  return {
    providerId: row.providerId,
    providerCode: row.providerCode,
    modelConfigurationId: row.modelConfigurationId,
    modelCode: row.modelCode,
    modelVersion: row.modelVersion,
    executionId: row.executionId,
    recordCount: row.recordCount,
    inputTokens: safeTokenCount(row.inputTokens),
    outputTokens: safeTokenCount(row.outputTokens),
    totalTokens: safeTokenCount(row.totalTokens),
    cost: row.cost,
    currency: row.currency,
    unknownCostRecords: row.unknownCostRecords,
  };
}

function totalsDto(row: UsageTotalsRow): AiUsageTotalsDto {
  return {
    recordCount: row.recordCount,
    inputTokens: safeTokenCount(row.inputTokens),
    outputTokens: safeTokenCount(row.outputTokens),
    totalTokens: safeTokenCount(row.totalTokens),
    cost: row.cost,
    currency: row.currency,
    unknownCostRecords: row.unknownCostRecords,
  };
}

function usageConditions(query: AiUsageSummaryQuery): { sql: string; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.providerCode) {
    params.push(query.providerCode);
    conditions.push(`p.code = $${params.length}`);
  }
  if (query.modelCode) {
    params.push(query.modelCode);
    conditions.push(`m.model_code = $${params.length}`);
  }
  if (query.executionId) {
    params.push(query.executionId);
    conditions.push(`u.execution_id = $${params.length}::uuid`);
  }
  if (query.from) {
    params.push(query.from);
    conditions.push(`u.recorded_at >= $${params.length}::date`);
  }
  if (query.to) {
    params.push(query.to);
    conditions.push(`u.recorded_at < ($${params.length}::date + interval '1 day')`);
  }
  if (query.from && query.to && query.from > query.to) {
    throw new DomainError('VALIDATION_FAILED', 'Usage from date cannot be after the to date');
  }
  return { sql: conditions.length > 0 ? `where ${conditions.join(' and ')}` : '', params };
}

export async function getAiUsageSummary(
  db: ClientBase,
  query: AiUsageSummaryQuery = {},
): Promise<AiUsageSummaryDto[]> {
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new DomainError('VALIDATION_FAILED', 'Usage limit must be an integer between 1 and 100');
  }
  const filter = usageConditions(query);
  const params = [...filter.params, limit];
  const { rows } = await db.query<UsageAggregateRow>(
    `select u.provider_id::text as "providerId", p.code as "providerCode",
            u.model_configuration_id::text as "modelConfigurationId", m.model_code as "modelCode",
            m.model_version as "modelVersion", u.execution_id::text as "executionId",
            ${AGGREGATE_COLUMNS}
       from ai.ai_usage_record u
       join ai.ai_model_provider p on p.id = u.provider_id
       join ai.ai_model_configuration m on m.id = u.model_configuration_id
      ${filter.sql}
      group by u.provider_id, p.code, u.model_configuration_id, m.model_code, m.model_version, u.execution_id
      order by p.code, m.model_code, u.execution_id nulls last
      limit $${params.length}`,
    params,
  );
  return rows.map(aggregateDto);
}

export async function getExecutionUsageSummary(
  db: ClientBase,
  executionId: string,
): Promise<AiUsageTotalsDto> {
  const { rows } = await db.query<UsageTotalsRow>(
    `select ${AGGREGATE_COLUMNS} from ai.ai_usage_record u where u.execution_id = $1::uuid`,
    [executionId],
  );
  return totalsDto(rows[0]!);
}

export async function getAiUsageTotals(
  db: ClientBase,
  query: Omit<AiUsageSummaryQuery, 'limit'> = {},
): Promise<AiUsageTotalsDto> {
  const filter = usageConditions(query);
  const { rows } = await db.query<UsageTotalsRow>(
    `select ${AGGREGATE_COLUMNS}
       from ai.ai_usage_record u
       join ai.ai_model_provider p on p.id = u.provider_id
       join ai.ai_model_configuration m on m.id = u.model_configuration_id
      ${filter.sql}`,
    filter.params,
  );
  return totalsDto(rows[0]!);
}
