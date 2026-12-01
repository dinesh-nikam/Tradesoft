import { z } from 'zod';
import { isoDate, uuid } from './scalars.ts';
import { decimals } from './decimal.ts';

/**
 * The deterministic research agents of 04 §10 / the AI research layer.
 * Every numeric value an agent reports originates from a stored backend computation;
 * the agents classify, rank and narrate, they never calculate indicator values.
 */
export const RESEARCH_AGENT_CODES = [
  'MARKET',
  'SECTOR',
  'TECHNICAL',
  'SCANNER',
  'RELATIVE_STRENGTH',
  'BACKTEST',
  'DATA_QUALITY',
] as const;
export type ResearchAgentCode = (typeof RESEARCH_AGENT_CODES)[number];

export const RESEARCH_RUN_STATUSES = ['COMPLETED', 'FAILED'] as const;
export type ResearchRunStatus = (typeof RESEARCH_RUN_STATUSES)[number];

export const researchAgentMetaSchema = z.object({
  code: z.enum(RESEARCH_AGENT_CODES),
  label: z.string(),
  description: z.string(),
  tool: z.string(),
  requiresPermission: z.string(),
});
export type ResearchAgentMeta = z.infer<typeof researchAgentMetaSchema>;

export const researchCitationSchema = z.object({
  tool: z.string(),
  dataset: z.string(),
  asOf: z.string().nullable(),
  computedAt: z.string().nullable(),
});
export type ResearchCitation = z.infer<typeof researchCitationSchema>;

export const researchFindingSchema = z.object({
  agentCode: z.enum(RESEARCH_AGENT_CODES),
  title: z.string(),
  summary: z.string(),
  bullets: z.array(z.string()),
  metrics: z.record(z.string(), z.string()),
  citations: z.array(researchCitationSchema),
  /** How confident the finding is, based on data coverage rather than opinion. */
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
});
export type ResearchFinding = z.infer<typeof researchFindingSchema>;

export const createResearchRunSchema = z
  .object({
    question: z.string().trim().min(3).max(4000),
    agents: z.array(z.enum(RESEARCH_AGENT_CODES)).min(1).max(7).optional(),
    asOf: isoDate.optional(),
    groupCode: z.string().min(1).max(64).optional(),
    instrumentIds: z.array(uuid).min(1).max(20).optional(),
    baseInstrumentId: uuid.optional(),
  })
  .strict();
export type CreateResearchRunInput = z.infer<typeof createResearchRunSchema>;

export const researchRunSchema = z.object({
  id: uuid,
  question: z.string(),
  status: z.enum(RESEARCH_RUN_STATUSES),
  agents: z.array(z.enum(RESEARCH_AGENT_CODES)),
  asOf: z.string().nullable(),
  headline: z.string().nullable(),
  markdown: z.string().nullable(),
  conflicts: z.array(z.string()),
  findings: z.array(researchFindingSchema),
  engineVersion: z.string(),
  requestedBy: uuid.nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  error: z.unknown().nullable(),
});
export type ResearchRun = z.infer<typeof researchRunSchema>;

export const researchRunSummarySchema = z.object({
  id: uuid,
  question: z.string(),
  status: z.enum(RESEARCH_RUN_STATUSES),
  agents: z.array(z.enum(RESEARCH_AGENT_CODES)),
  asOf: z.string().nullable(),
  headline: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type ResearchRunSummary = z.infer<typeof researchRunSummarySchema>;

export const researchPricePointSchema = z.object({
  sessionDate: isoDate,
  close: decimals.price,
});

export const researchAgentsResponseSchema = z.object({
  engineVersion: z.string(),
  disclaimers: z.array(z.string()),
  agents: z.array(researchAgentMetaSchema),
});
export type ResearchAgentsResponse = z.infer<typeof researchAgentsResponseSchema>;

export const RESEARCH_DISCLAIMERS = [
  'Analytical output only. Nothing here is investment advice or a guaranteed trading signal.',
  'Every price and indicator value is read from TradeSoft backend calculations and cited to its dataset.',
  'Findings classify stored data; they do not forecast prices.',
] as const;
