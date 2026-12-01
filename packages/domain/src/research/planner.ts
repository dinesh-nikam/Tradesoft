import type { ResearchAgentCode, ResearchPlan } from './types.ts';

interface IntentRule {
  agent: ResearchAgentCode;
  keywords: readonly string[];
  rationale: string;
}

/** Deterministic intent routing: no model call, no randomness, identical input => identical plan. */
const INTENTS: readonly IntentRule[] = [
  {
    agent: 'MARKET',
    keywords: ['market', 'nifty', 'index', 'indices', 'overview', 'sentiment', 'benchmark'],
    rationale: 'The question asks about the market or an index as a whole.',
  },
  {
    agent: 'SECTOR',
    keywords: ['sector', 'industry', 'rotation', 'breadth', 'strongest', 'weakest'],
    rationale: 'The question asks about sector strength or rotation.',
  },
  {
    agent: 'TECHNICAL',
    keywords: ['technical', 'rsi', 'ema', 'sma', 'adx', 'dmi', 'moving average', 'renko', 'overbought'],
    rationale: 'The question refers to technical indicator state.',
  },
  {
    agent: 'SCANNER',
    keywords: ['scan', 'scanner', 'screen', 'signals', 'breakout', 'qualified'],
    rationale: 'The question asks which instruments a scanner selected.',
  },
  {
    agent: 'RELATIVE_STRENGTH',
    keywords: ['relative', 'strength', 'leader', 'lagger', 'outperform', 'underperform', 'vs'],
    rationale: 'The question asks for relative performance or leadership.',
  },
  {
    agent: 'BACKTEST',
    keywords: [
      'backtest',
      'strategy',
      'drawdown',
      'cagr',
      'win rate',
      'expectancy',
      'historical performance',
    ],
    rationale: 'The question refers to historical strategy performance.',
  },
  {
    agent: 'DATA_QUALITY',
    keywords: ['data', 'quality', 'missing', 'stale', 'gap', 'ingestion', 'freshness'],
    rationale: 'The question refers to data availability or integrity.',
  },
];

const DEFAULT_AGENTS: readonly ResearchAgentCode[] = ['MARKET', 'SECTOR', 'TECHNICAL', 'DATA_QUALITY'];

/**
 * Chooses the agents for a research question (04 §10, AG-2). Data quality is always
 * appended: a finding that does not state its data coverage is not citable research.
 */
export function planResearch(question: string, requested?: readonly ResearchAgentCode[]): ResearchPlan {
  if (requested && requested.length > 0) {
    const agents = [...new Set([...requested, 'DATA_QUALITY' as const])];
    return {
      agents,
      rationale: ['Caller explicitly selected the agents; DATA_QUALITY is always included.'],
    };
  }

  const text = question.toLowerCase();
  const selected: ResearchAgentCode[] = [];
  const rationale: string[] = [];

  for (const rule of INTENTS) {
    const hit = rule.keywords.some((k) => text.includes(k));
    if (hit && !selected.includes(rule.agent)) {
      selected.push(rule.agent);
      rationale.push(`${rule.agent}: ${rule.rationale}`);
    }
  }

  if (selected.length === 0) {
    for (const agent of DEFAULT_AGENTS) {
      selected.push(agent);
      rationale.push(`${agent}: default breadth-first research plan (no specific intent matched).`);
    }
  }

  if (!selected.includes('DATA_QUALITY')) {
    selected.push('DATA_QUALITY');
    rationale.push('DATA_QUALITY: always appended so every report states its data coverage.');
  }

  return { agents: selected, rationale };
}
