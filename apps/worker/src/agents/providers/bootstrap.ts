import type pg from 'pg';
import type { AiProviderCode, AiProviderPort } from '@tradesoft/contracts';
import type { Config, Secrets } from '@tradesoft/config';
import { listAiModelConfigurations, type AiModelConfigurationDto } from '@tradesoft/db';
import { createAnthropicProvider } from './anthropic.ts';
import { createGeminiProvider } from './gemini.ts';
import { createLocalProvider } from './local.ts';
import { createOpenAiProvider } from './openai.ts';
import { createProviderRegistry, type ProviderRegistry } from './registry.ts';
import type { ProviderPricing } from './types.ts';

function pricing(model: AiModelConfigurationDto): ProviderPricing | undefined {
  if (model.inputPricePerMillion === null || model.outputPricePerMillion === null) return undefined;
  return {
    inputPricePerMillion: model.inputPricePerMillion,
    outputPricePerMillion: model.outputPricePerMillion,
  };
}

function buildProvider(
  model: AiModelConfigurationDto,
  config: Config,
  secrets: Secrets,
): AiProviderPort | null {
  const providerCode: AiProviderCode = model.providerCode;
  const modelPricing = pricing(model);
  const common = {
    timeoutMs: model.timeoutMs,
    maxOutputTokens: model.maxOutputTokens,
    ...(modelPricing === undefined ? {} : { pricing: modelPricing }),
  };
  switch (providerCode) {
    case 'OPENAI': {
      const apiKey = secrets.OPENAI_API_KEY?.reveal();
      if (!apiKey) return null;
      return createOpenAiProvider({
        apiKey,
        baseUrl: config.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        ...common,
      });
    }
    case 'ANTHROPIC': {
      const apiKey = secrets.ANTHROPIC_API_KEY?.reveal();
      if (!apiKey) return null;
      return createAnthropicProvider({
        apiKey,
        baseUrl: config.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com/v1',
        ...common,
      });
    }
    case 'GEMINI': {
      const apiKey = secrets.GEMINI_API_KEY?.reveal();
      if (!apiKey) return null;
      return createGeminiProvider({
        apiKey,
        baseUrl: config.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
        ...common,
      });
    }
    case 'LOCAL': {
      if (!config.LOCAL_AI_ENABLED || !config.LOCAL_BASE_URL) return null;
      const apiKey = secrets.LOCAL_API_KEY?.reveal();
      return createLocalProvider({
        enabled: true,
        baseUrl: config.LOCAL_BASE_URL,
        ...(apiKey ? { apiKey } : {}),
        ...common,
      });
    }
  }
}

/**
 * Registers every enabled model configuration whose provider credentials are present.
 * Missing credentials are not fatal: deterministic INITIAL agents do not require a
 * provider, and provider-backed agents fail closed at resolution time.
 */
export async function createAgentProviderRegistry(
  db: pg.ClientBase,
  config: Config,
  secrets: Secrets,
): Promise<ProviderRegistry> {
  // The repository caps this page at 100; the catalogue has four providers, so one page is sufficient.
  const models = await listAiModelConfigurations(db, { enabledOnly: true, limit: 100 });
  const registry = createProviderRegistry();
  for (const model of models) {
    const provider = buildProvider(model, config, secrets);
    if (!provider) continue;
    registry.register({
      provider,
      modelCode: model.modelCode,
      modelVersion: model.modelVersion,
      capabilities: model.capabilities,
    });
  }
  return registry;
}
