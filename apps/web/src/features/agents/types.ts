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
} from '@tradesoft/contracts';

export interface PageInfo {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface ApiPage<T> {
  data: T[];
  page: PageInfo;
}

export interface AiUsageTotals {
  recordCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  unknownCostRecords: number;
}

export interface CreateAgentWorkflowResponse {
  execution: AgentExecution;
  jobId: string;
  replayed: boolean;
  workflow: AgentWorkflow;
}

export interface AgentOverviewResources {
  agents: Agent[];
  squads: AgentSquad[];
  executions: AgentExecution[];
  providers: AiModelProvider[];
  usage: AiUsageTotals | null;
  agentsHasMore: boolean;
  executionsHasMore: boolean;
  usageRestricted: boolean;
  errors: Partial<Record<'agents' | 'squads' | 'executions' | 'providers' | 'usage', string>>;
}

export type {
  Agent,
  AgentExecution,
  AgentExecutionDetail,
  AgentResearchReport,
  AgentSquad,
  AgentToolDefinition,
  AgentWorkflow,
  AiModelConfiguration,
  AiModelProvider,
};
