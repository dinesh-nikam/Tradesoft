import type {
  CreateAgentWorkflowInput,
  DailyAttributionSummary,
  KillSwitchRecord,
  StrategyDeploymentRecord,
  StrategyLifecycleStage,
  TradeAttributionRecord,
} from '@tradesoft/contracts';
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

export interface ExecutionFunnelData {
  deployments: StrategyDeploymentRecord[];
  dailyAttribution: DailyAttributionSummary[];
  recentAttributions: TradeAttributionRecord[];
  stageCounts: Record<string, number>;
  activeKillSwitches: KillSwitchRecord[];
}

export function getExecutionFunnel(api: Api): Promise<ExecutionFunnelData> {
  return api.request<ExecutionFunnelData>('GET', '/execution/funnel');
}

export function transitionStrategyDeployment(
  api: Api,
  deploymentId: string,
  targetStage: StrategyLifecycleStage,
  reason: string,
): Promise<StrategyDeploymentRecord> {
  return api.request<StrategyDeploymentRecord>(
    'POST',
    `/execution/deployments/${encodeURIComponent(deploymentId)}/transition`,
    { targetStage, reason },
  );
}

export function engageEmergencyKillSwitch(
  api: Api,
  reason: string,
  scope: 'GLOBAL' | 'PRINCIPAL' | 'STRATEGY' = 'GLOBAL',
  strategyId?: string,
): Promise<KillSwitchRecord> {
  return api.request<KillSwitchRecord>('POST', '/execution/kill-switches/engage', {
    scope,
    ...(strategyId ? { strategyId } : {}),
    reason,
    confirmEmergencyHalt: true,
  });
}

export function disengageEmergencyKillSwitch(
  api: Api,
  killSwitchId: string,
  reason: string,
): Promise<KillSwitchRecord> {
  return api.request<KillSwitchRecord>(
    'POST',
    `/execution/kill-switches/${encodeURIComponent(killSwitchId)}/disengage`,
    { reason },
  );
}

export function triggerDailyAttribution(
  api: Api,
  sessionDate?: string,
): Promise<{ sessionDate: string; attributedCount: number }> {
  return api.request<{ sessionDate: string; attributedCount: number }>(
    'POST',
    '/execution/attribution/run',
    sessionDate ? { sessionDate } : {},
  );
}

export interface LiveL1QuoteView {
  instrumentId: string;
  bidPrice: string;
  askPrice: string;
  bidSize: string;
  askSize: string;
  lastPrice: string;
  barVolume?: string;
  timestamp: string;
}

export interface LiveShadowOrderView {
  shadowOrderId: string;
  deploymentId: string;
  strategyCode: string;
  instrumentId: string;
  symbol: string;
  exchange: string;
  side: string;
  orderType: string;
  quantity: string;
  arrivalPrice: string;
  l1BidPrice: string;
  l1AskPrice: string;
  simulatedFillPrice: string;
  slippageBps: string;
  assumedSlippageBps: string;
  implementationShortfall: string;
  signalParityMatched: boolean;
  status: string;
  sessionDate: string;
  createdAt: string;
}

export interface LiveShadowPositionView {
  principalId: string;
  instrumentId: string;
  productType: string;
  netQty: string;
  buyQty: string;
  sellQty: string;
  avgBuyPrice: string;
  avgSellPrice: string;
  realizedPnl: string;
  lastPrice: string | null;
  marketValue: string | null;
  unrealizedPnl: string;
  updatedAt: string;
}

export interface LiveExecutionStatus {
  executionMode: 'SHADOW' | 'CANARY' | 'LIVE';
  liveBrokerConfigured?: boolean;
  brokerAdapterId?: string;
  health: {
    connected: boolean;
    lastEventAt: string | null;
    errorCount: number;
  };
  metrics: {
    ticksReceived: number;
    barsReceived: number;
    gapsDetected: number;
    reconnectAttempts: number;
    streamErrors: number;
    lastHeartbeatAt: string | null;
    lastBarAt: string | null;
  };
  quotes: LiveL1QuoteView[];
  positions: LiveShadowPositionView[];
  totalUnrealizedPnl: string;
  totalRealizedPnl: string;
  recentEvents: Array<{ at: string; kind: string; summary: string }>;
  recentShadowOrders: LiveShadowOrderView[];
  lastPremarketCheck?: {
    ready: boolean;
    egressIp: string;
    reason: string | null;
    checkedAt: string;
  } | null;
  lastReconciliation?: {
    driftDetected: boolean;
    warnings: string[];
    killSwitchEngaged: boolean;
    checkedAt: string;
  } | null;
  latestBrokerSession?: {
    brokerAdapterId: string;
    sessionDate: string;
    egressIp: string;
    status: 'READY' | 'FAILED' | 'STALE';
    verifiedAt: string;
    errorMessage: string | null;
  } | null;
}

export function getLiveExecutionStatus(api: Api): Promise<LiveExecutionStatus> {
  return api.request<LiveExecutionStatus>('GET', '/execution/live/status');
}

export function injectShadowQuote(
  api: Api,
  input: {
    instrumentId: string;
    bidPrice: string;
    askPrice: string;
    lastPrice: string;
    bidSize?: string;
    askSize?: string;
  },
): Promise<LiveL1QuoteView> {
  return api.request<LiveL1QuoteView>('POST', '/execution/live/quotes', input);
}

export function placeShadowDeskOrder(
  api: Api,
  input: {
    instrumentId: string;
    exchange: 'NSE' | 'BSE' | 'NFO' | 'MCX' | 'NCDEX';
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT';
    productType: 'MIS' | 'NRML' | 'CNC';
    quantity: string;
    limitPrice?: string;
    deploymentId?: string;
  },
): Promise<{
  executionMode: 'SHADOW' | 'CANARY' | 'LIVE';
  order: { orderId: string; status: string; averageFillPrice: string | null };
  metrics: { simulatedFillPrice: string; slippageBps: string; implementationShortfall: string } | null;
}> {
  return api.request('POST', '/execution/shadow/orders', input);
}

export function placeLiveBrokerOrder(
  api: Api,
  input: {
    instrumentId: string;
    exchange: 'NSE' | 'BSE' | 'NFO' | 'MCX' | 'NCDEX';
    side: 'BUY' | 'SELL';
    orderType: 'MARKET' | 'LIMIT';
    productType: 'MIS' | 'NRML' | 'CNC';
    quantity: string;
    limitPrice?: string;
    deploymentId?: string;
  },
): Promise<{
  executionMode: 'SHADOW' | 'CANARY' | 'LIVE';
  order: { orderId: string; brokerOrderId: string | null; status: string };
}> {
  return api.request('POST', '/execution/live/orders', input);
}

export function verifyPremarketReadiness(
  api: Api,
  sessionDate?: string,
): Promise<{ ready: boolean; egressIp: string; reason: string | null; checkedAt: string }> {
  return api.request('POST', '/execution/premarket/verify', sessionDate ? { sessionDate } : {});
}

export function triggerPositionReconciliation(
  api: Api,
): Promise<{ driftDetected: boolean; warnings: string[]; killSwitchEngaged: boolean; checkedAt: string }> {
  return api.request('POST', '/execution/reconcile', {});
}

export function getKiteLoginUrl(
  api: Api,
): Promise<{ configured: boolean; connected: boolean; loginUrl: string | null }> {
  return api.request('GET', '/execution/kite/login-url');
}

export function exchangeKiteSession(
  api: Api,
  input: { requestToken?: string; callbackUrl?: string },
): Promise<{ ok: true; userId: string; loginTime: string }> {
  return api.request('POST', '/execution/kite/session', input);
}
