import type { ClientBase } from 'pg';
import type { Config, Secrets } from '@tradesoft/config';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listModels: vi.fn(),
}));

vi.mock('@tradesoft/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tradesoft/db')>();
  return { ...actual, listAiModelConfigurations: mocks.listModels };
});

import { createAgentProviderRegistry } from '../src/agents/providers/bootstrap.ts';
import { ProviderSelectionError } from '../src/agents/providers/registry.ts';

const db = {} as ClientBase;
const config = {
  OPENAI_BASE_URL: 'https://api.openai.com/v1',
  ANTHROPIC_BASE_URL: 'https://api.anthropic.com/v1',
  GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta',
  LOCAL_AI_ENABLED: false,
} as Config;
const secrets = {} as Secrets;

describe('agent provider bootstrap', () => {
  it('requests a model page size the repository accepts', async () => {
    mocks.listModels.mockResolvedValue([]);
    const registry = await createAgentProviderRegistry(db, config, secrets);
    expect(mocks.listModels).toHaveBeenCalledWith(db, { enabledOnly: true, limit: 100 });
    expect(() => registry.resolve({ providerCode: 'OPENAI' })).toThrow(ProviderSelectionError);
  });
});
