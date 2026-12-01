import { z } from 'zod';
import { isoDate, uuid } from '@tradesoft/contracts';
import { executeDeterministicAgentResearch } from '@tradesoft/db';
import {
  AgentStepExecutionError,
  type DeterministicAgentHandler,
  type DeterministicAgentHandlerInput,
} from './runtime.ts';

const deterministicStepInputSchema = z
  .object({
    question: z.string().trim().min(1).max(2000).optional(),
    asOf: isoDate.optional(),
    instrumentIds: z.array(uuid).max(100).optional(),
    timeframes: z.array(z.string().trim().min(1).max(16)).max(16).optional(),
    parameters: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const RESEARCH_AGENT_BY_HANDLER = {
  MARKET_RESEARCH: 'MARKET',
  DATA_QUALITY: 'DATA_QUALITY',
  BACKTESTING_VALIDATION: 'BACKTEST',
} as const;

function optionalString(
  parameters: Record<string, unknown>,
  key: string,
  maxLength: number,
): string | undefined {
  const value = parameters[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new AgentStepExecutionError({
      code: 'AGENT_INPUT_INVALID',
      message: `Agent parameter ${key} must be a non-empty string`,
      retryable: false,
      details: { parameter: key },
    });
  }
  return value;
}

function optionalUuid(parameters: Record<string, unknown>, key: string): string | undefined {
  const value = parameters[key];
  if (value === undefined) return undefined;
  const parsed = uuid.safeParse(value);
  if (!parsed.success) {
    throw new AgentStepExecutionError({
      code: 'AGENT_INPUT_INVALID',
      message: `Agent parameter ${key} must be a UUID`,
      retryable: false,
      details: { parameter: key },
    });
  }
  return parsed.data;
}

function deterministicHandler(
  handlerCode: keyof typeof RESEARCH_AGENT_BY_HANDLER,
): DeterministicAgentHandler {
  const researchAgentCode = RESEARCH_AGENT_BY_HANDLER[handlerCode];
  return {
    async execute(input: DeterministicAgentHandlerInput): Promise<Record<string, unknown>> {
      const parsed = deterministicStepInputSchema.safeParse(input.step.input);
      if (!parsed.success) {
        throw new AgentStepExecutionError({
          code: 'AGENT_INPUT_INVALID',
          message: 'Deterministic agent step input is invalid',
          retryable: false,
          details: { issues: parsed.error.issues.map((issue) => issue.path.join('.')) },
        });
      }
      const { parameters } = parsed.data;
      const result = await executeDeterministicAgentResearch(input.db, {
        agent: researchAgentCode,
        question: parsed.data.question ?? `${handlerCode} deterministic analysis`,
        ...(parsed.data.asOf ? { asOf: parsed.data.asOf } : {}),
        ...(parsed.data.instrumentIds ? { instrumentIds: parsed.data.instrumentIds } : {}),
        ...(optionalString(parameters, 'groupCode', 64)
          ? { groupCode: optionalString(parameters, 'groupCode', 64) }
          : {}),
        ...(optionalUuid(parameters, 'baseInstrumentId')
          ? { baseInstrumentId: optionalUuid(parameters, 'baseInstrumentId') }
          : {}),
      });
      // Fail closed: a deterministic analytical agent must not report a successful
      // result when no stored facts exist at the requested scope. Emitting an empty
      // LOW-confidence finding would look like a real analysis to downstream steps.
      if (result.facts.length === 0) {
        throw new AgentStepExecutionError({
          code: 'AGENT_FACTS_UNAVAILABLE',
          message: `Deterministic agent ${handlerCode} has no stored facts at the requested scope`,
          retryable: false,
          details: {
            handlerCode,
            agentCode: researchAgentCode,
            asOf: parsed.data.asOf ?? null,
          },
        });
      }
      return {
        facts: result.facts,
        findings: result.findings,
        confidence: result.confidence,
        limitations: result.limitations,
      };
    },
  };
}

/**
 * INITIAL deterministic handlers. The runtime selects these before attempting a provider
 * step, so the seeded MARKET_RESEARCH, DATA_QUALITY and BACKTESTING_VALIDATION agents
 * remain fully functional without any provider credentials.
 */
export function createDeterministicAgentHandlers(): ReadonlyMap<string, DeterministicAgentHandler> {
  return new Map(
    (Object.keys(RESEARCH_AGENT_BY_HANDLER) as (keyof typeof RESEARCH_AGENT_BY_HANDLER)[]).map(
      (handlerCode) => [handlerCode, deterministicHandler(handlerCode)],
    ),
  );
}
