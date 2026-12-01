import { z } from 'zod';
import { agentReportScopeSchema } from './agents.ts';
import { decimals } from './decimal.ts';
import { instant, isoDate, uuid } from './scalars.ts';

export const CATEGORICAL_CONFIDENCE_METHODOLOGY = 'categorical-v1' as const;
export const CONFIDENCE_LEVELS = ['HIGH', 'MEDIUM', 'LOW'] as const;

export const agentReportProvenanceSchema = z
  .object({
    dataset: z.string().min(1).max(256),
    source: z.string().min(1).max(256),
    asOf: instant.nullable(),
    computedAt: instant.nullable(),
    recordCount: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type AgentReportProvenance = z.infer<typeof agentReportProvenanceSchema>;

export const agentReportIndicatorSchema = z
  .object({
    code: z.string().min(1).max(128),
    value: decimals.indicator,
    timeframe: z.string().min(1).max(16).nullable(),
    instrumentId: uuid.nullable(),
    asOf: instant.nullable(),
    source: z.string().min(1).max(256),
  })
  .strict();
export type AgentReportIndicator = z.infer<typeof agentReportIndicatorSchema>;

export const agentReportFindingSchema = z
  .object({
    position: z.number().int().min(1),
    agentCode: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Z][A-Z0-9_]*$/),
    title: z.string().min(1).max(256),
    summary: z.string().min(1).max(4000),
    bullets: z.array(z.string().min(1).max(2000)).max(100),
    metrics: z.record(z.string(), decimals.indicator),
    confidence: z.enum(CONFIDENCE_LEVELS),
    confidenceReasons: z.array(z.string().min(1).max(1000)).min(1).max(100),
  })
  .strict();
export type AgentReportFinding = z.infer<typeof agentReportFindingSchema>;

export const agentReportEvidenceSchema = z
  .object({
    id: uuid,
    findingPosition: z.number().int().min(1),
    kind: z.enum(['SUPPORTING', 'CONFLICTING']),
    dataset: z.string().min(1).max(256),
    description: z.string().min(1).max(4000),
    asOf: instant.nullable(),
    executionId: uuid.nullable(),
    researchRunId: uuid.nullable(),
    backtestRunId: uuid.nullable(),
  })
  .strict();
export type AgentReportEvidence = z.infer<typeof agentReportEvidenceSchema>;

export const agentResearchReportSchema = z
  .object({
    id: uuid,
    executionId: uuid,
    question: z.string().min(3).max(4000),
    scope: agentReportScopeSchema,
    dataProvenance: z.array(agentReportProvenanceSchema).min(1),
    methodology: z
      .object({
        version: z.string().min(1).max(32),
        description: z.string().min(1).max(4000),
        deterministicInputs: z.array(z.string().min(1).max(256)).min(1),
        steps: z.array(z.string().min(1).max(2000)).min(1),
      })
      .strict(),
    indicators: z.array(agentReportIndicatorSchema).max(1000),
    findings: z.array(agentReportFindingSchema).min(1).max(100),
    evidence: z.array(agentReportEvidenceSchema).min(1).max(1000),
    conflicts: z.array(z.string().min(1).max(4000)).max(100),
    risks: z.array(z.string().min(1).max(4000)).min(1).max(100),
    confidence: z
      .object({
        level: z.enum(CONFIDENCE_LEVELS),
        methodology: z.literal(CATEGORICAL_CONFIDENCE_METHODOLOGY),
        reasons: z.array(z.string().min(1).max(1000)).min(1).max(100),
      })
      .strict(),
    limitations: z.array(z.string().min(1).max(4000)).min(1).max(100),
    executionIds: z.array(uuid).min(1).max(1000),
    researchRunId: uuid.nullable(),
    backtestRunId: uuid.nullable(),
    markdown: z.string().min(1).max(1_000_000),
    createdAt: instant,
  })
  .strict();
export type AgentResearchReport = z.infer<typeof agentResearchReportSchema>;

export const createAgentResearchReportSchema = agentResearchReportSchema
  .omit({ id: true, createdAt: true })
  .strict();
export type CreateAgentResearchReportInput = z.infer<typeof createAgentResearchReportSchema>;

export const agentReportListQuerySchema = z
  .object({
    executionId: uuid.optional(),
    agentCode: z.string().min(1).max(64).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type AgentReportListQuery = z.infer<typeof agentReportListQuerySchema>;
