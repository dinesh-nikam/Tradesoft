import type { CreateAgentWorkflowInput } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import type {
  Agent,
  AgentExecution,
  AgentExecutionDetail,
  AgentResearchReport,
  AgentSquad,
  AgentToolDefinition,
  AgentWorkflow,
  AiModelConfiguration,
  AiModelProvider,
  ApiPage,
  AiUsageTotals,
  CreateAgentWorkflowResponse,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponse(label: string): Error {
  return new Error(`The ${label} endpoint returned an invalid response.`);
}

export async function getPage<T>(api: Api, path: string, label: string): Promise<ApiPage<T>> {
  const value = await api.request<unknown>('GET', path);
  if (!isRecord(value) || !Array.isArray(value.data) || !isRecord(value.page)) {
    throw invalidResponse(label);
  }
  const page = value.page;
  if (
    typeof page.limit !== 'number' ||
    typeof page.hasMore !== 'boolean' ||
    !(typeof page.nextCursor === 'string' || page.nextCursor === null)
  ) {
    throw invalidResponse(label);
  }
  return {
    data: value.data as T[],
    page: {
      limit: page.limit,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    },
  };
}

export function getAgents(api: Api, query = ''): Promise<ApiPage<Agent>> {
  return getPage<Agent>(api, `/agents${query}`, 'agent registry');
}

export function getAgentSquads(api: Api): Promise<ApiPage<AgentSquad>> {
  return getPage<AgentSquad>(api, '/agent-squads', 'agent squad');
}

export function getAgentExecutions(api: Api, query = ''): Promise<ApiPage<AgentExecution>> {
  return getPage<AgentExecution>(api, `/agent-executions${query}`, 'agent execution');
}

export function getAgentExecutionDetail(api: Api, id: string): Promise<AgentExecutionDetail> {
  return api.request<AgentExecutionDetail>('GET', `/agent-executions/${encodeURIComponent(id)}`);
}

export function getAgentWorkflow(api: Api, id: string): Promise<{ workflow: AgentWorkflow }> {
  return api.request<{ workflow: AgentWorkflow }>('GET', `/agent-workflows/${encodeURIComponent(id)}`);
}

export function getAgentTools(api: Api): Promise<ApiPage<AgentToolDefinition>> {
  return getPage<AgentToolDefinition>(api, '/agent-tools', 'agent tool');
}

export function getAgentReports(api: Api, query = ''): Promise<ApiPage<AgentResearchReport>> {
  return getPage<AgentResearchReport>(api, `/agent-reports${query}`, 'agent report');
}

export function getAgentReport(api: Api, id: string): Promise<AgentResearchReport> {
  return api.request<AgentResearchReport>('GET', `/agent-reports/${encodeURIComponent(id)}`);
}

export function getAiProviders(api: Api): Promise<ApiPage<AiModelProvider>> {
  return getPage<AiModelProvider>(api, '/ai/providers', 'AI provider');
}

export function getAiModels(api: Api): Promise<ApiPage<AiModelConfiguration>> {
  return getPage<AiModelConfiguration>(api, '/ai/models', 'AI model');
}

export function getAiUsageTotals(api: Api): Promise<AiUsageTotals> {
  return getAiUsageTotalsFromPage(api, '/ai/usage');
}

export function getAgent(api: Api, id: string): Promise<Agent> {
  return api.request<Agent>('GET', `/agents/${encodeURIComponent(id)}`);
}

export function createAgentWorkflow(
  api: Api,
  input: CreateAgentWorkflowInput,
  idempotencyKey: string,
): Promise<CreateAgentWorkflowResponse> {
  return api.request<CreateAgentWorkflowResponse>('POST', '/agent-workflows', input, {
    'idempotency-key': idempotencyKey,
  });
}

export function cancelAgentExecution(api: Api, id: string, reason: string): Promise<AgentExecution> {
  return api.request<AgentExecution>('POST', `/agent-executions/${encodeURIComponent(id)}/cancel`, {
    reason,
  });
}

export function getAiUsageTotalsForQuery(api: Api, query = ''): Promise<AiUsageTotals> {
  return getAiUsageTotalsFromPage(api, `/ai/usage${query}`);
}

export function getAiModelsForQuery(api: Api, query = ''): Promise<ApiPage<AiModelConfiguration>> {
  return getPage<AiModelConfiguration>(api, `/ai/models${query}`, 'AI model');
}

async function getAiUsageTotalsFromPage(api: Api, path: string): Promise<AiUsageTotals> {
  const value = await api.request<unknown>('GET', path);
  if (!isRecord(value) || !isRecord(value.data)) throw invalidResponse('AI usage');
  const totals = value.data;
  const { recordCount, inputTokens, outputTokens, totalTokens, unknownCostRecords, cost, currency } = totals;
  const counts = [recordCount, inputTokens, outputTokens, totalTokens, unknownCostRecords];
  if (counts.some((count) => typeof count !== 'number' || !Number.isSafeInteger(count))) {
    throw invalidResponse('AI usage');
  }
  if (!(typeof cost === 'string' || cost === null)) throw invalidResponse('AI usage');
  if (!(currency === 'USD' || currency === null)) throw invalidResponse('AI usage');
  return {
    recordCount: recordCount as number,
    inputTokens: inputTokens as number,
    outputTokens: outputTokens as number,
    totalTokens: totalTokens as number,
    unknownCostRecords: unknownCostRecords as number,
    cost,
    currency,
  };
}
