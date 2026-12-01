/**
 * Facts are produced by backend read models and passed in. The research agents are pure:
 * they classify, rank and narrate strings they are given and never query a database,
 * read a clock or compute a price (04 §10).
 */
export interface MarketIndexFact {
  symbol: string;
  name: string;
  close: string;
  changePct: string | null;
  exchangeCode: string;
}

export interface BreadthFact {
  groupCode: string;
  groupName: string;
  sessionDate: string;
  positivePct: string;
  sma5PositivePct: string | null;
  eligibleMembers: number;
}

export interface SectorFact {
  code: string;
  name: string;
  positiveBreadthPct: string | null;
  averageChangePct: string | null;
  advanceDeclineRatio: string | null;
}

export interface TechnicalFact {
  instrumentId: string;
  symbol: string;
  name: string;
  timeframe: string;
  sessionDate: string;
  close: string;
  sma20: string | null;
  sma50: string | null;
  rsi14: string | null;
  adx14: string | null;
  diPlus14: string | null;
  diMinus14: string | null;
  pctFromHigh252: string | null;
  renkoDirection: 'UP' | 'DOWN' | null;
  computedAt: string | null;
}

export interface ScannerFact {
  scannerCode: string;
  scannerName: string;
  runId: string;
  asOf: string;
  matchedCount: number;
  universeCount: number | null;
  topSymbols: string[];
}

export interface RSLeaderFact {
  symbol: string;
  score: string | null;
  trend: 'UP' | 'DOWN' | 'FLAT' | null;
}

export interface RSFact {
  groupCode: string;
  baseSymbol: string;
  windowDays: number;
  asOf: string;
  leaders: RSLeaderFact[];
  laggards: RSLeaderFact[];
}

export interface DataQualityFact {
  asOf: string | null;
  exchanges: { exchange: string; latestBucket: string | null; isComplete: boolean }[];
  failedJobs: number;
  queuedJobs: number;
  quarantinedBars: number;
  staleDatasets: string[];
}

export interface BacktestFact {
  runId: string;
  strategyCode: string;
  instrumentSymbol: string;
  timeframe: string;
  status: string;
  totalReturnPct: string | null;
  maxDrawdownPct: string | null;
  winRatePct: string | null;
  tradeCount: number | null;
}

export interface ResearchFacts {
  market?: { indices: MarketIndexFact[]; breadth: BreadthFact[] } | undefined;
  sectors?: SectorFact[] | undefined;
  technical?: TechnicalFact[] | undefined;
  scanners?: ScannerFact[] | undefined;
  rs?: RSFact | undefined;
  dataQuality?: DataQualityFact | undefined;
  backtests?: BacktestFact[] | undefined;
}

export type ResearchAgentCode =
  'MARKET' | 'SECTOR' | 'TECHNICAL' | 'SCANNER' | 'RELATIVE_STRENGTH' | 'BACKTEST' | 'DATA_QUALITY';

export interface FindingCitation {
  tool: string;
  dataset: string;
  asOf: string | null;
  computedAt: string | null;
}

export interface Finding {
  agentCode: ResearchAgentCode;
  title: string;
  summary: string;
  bullets: string[];
  metrics: Record<string, string>;
  citations: FindingCitation[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface ResearchPlan {
  agents: ResearchAgentCode[];
  /** Why each agent was selected, for auditability of the orchestration decision. */
  rationale: string[];
}

export interface Synthesis {
  headline: string;
  markdown: string;
  conflicts: string[];
}
