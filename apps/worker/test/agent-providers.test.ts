import type { AiProviderPort, ProviderGenerateInput } from '@tradesoft/contracts';
import { describe, expect, it } from 'vitest';
import { createAnthropicProvider } from '../src/agents/providers/anthropic.ts';
import { createGeminiProvider } from '../src/agents/providers/gemini.ts';
import { createLocalProvider } from '../src/agents/providers/local.ts';
import { createOpenAiProvider } from '../src/agents/providers/openai.ts';
import { createProviderRegistry, ProviderSelectionError } from '../src/agents/providers/registry.ts';
import { ProviderError } from '../src/agents/providers/types.ts';

const API_KEY = 'sk-provider-secret-value';
const outputSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    value: { type: 'string', pattern: '^-?[0-9]+(?:\\.[0-9]+)?$' },
  },
  required: ['summary', 'value'],
  additionalProperties: false,
};

function generateInput(overrides: Partial<ProviderGenerateInput> = {}): ProviderGenerateInput {
  return {
    executionId: '11111111-1111-4111-8111-111111111111',
    stepKey: 'analyse',
    providerCode: 'OPENAI',
    modelCode: 'model-1',
    modelVersion: '1',
    promptVersion: 'prompt-v1',
    systemPrompt: 'Return only the pinned JSON object.',
    prompt: 'Analyse the stored facts.',
    outputSchema,
    ...overrides,
  };
}

function jsonResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: options.headers ?? { 'content-type': 'application/json' },
  });
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function recordingFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fake = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call.url, call.init);
  }) as typeof fetch;
  return { fetch: fake, calls };
}

function requestBody(call: FetchCall | undefined): Record<string, unknown> {
  if (!call || typeof call.init.body !== 'string') throw new Error('Expected a JSON request body');
  return JSON.parse(call.init.body) as Record<string, unknown>;
}

function openAiResponse(
  text: string,
  usage: Record<string, unknown> = { prompt_tokens: 10, completion_tokens: 5 },
): Response {
  return jsonResponse({
    id: 'openai-response-id',
    choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage,
  });
}

function abortingFetch(): { fetch: typeof fetch; calls: FetchCall[] } {
  return recordingFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal;
        if (!signal) {
          reject(new Error('Missing abort signal'));
          return;
        }
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
}

async function captureFailure(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error('Expected provider generation to fail');
}

describe('worker AI provider adapters', () => {
  it('uses the OpenAI-compatible structured API and normalizes usage and cost', async () => {
    const fake = recordingFetch(() =>
      jsonResponse(
        {
          id: 'openai-response-id',
          choices: [
            {
              message: { role: 'assistant', content: JSON.stringify({ summary: 'ok', value: '12.50' }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: '1000', completion_tokens: '500', total_tokens: 1500 },
        },
        { headers: { 'x-request-id': 'openai-request-id' } },
      ),
    );
    let clock = 0;
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      pricing: { inputPricePerMillion: '1.000000', outputPricePerMillion: '2.000000' },
      fetch: fake.fetch,
      now: () => (clock += 10),
    });

    const result = await provider.generate(generateInput());

    expect(result).toEqual({
      output: { summary: 'ok', value: '12.50' },
      inputTokens: 1000,
      outputTokens: 500,
      cost: '0.002000',
      currency: 'USD',
      latencyMs: 10,
      providerRequestId: 'openai-request-id',
    });
    expect(fake.calls[0]?.url).toBe('https://openai.example/v1/chat/completions');
    expect(new Headers(fake.calls[0]?.init.headers).get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(requestBody(fake.calls[0])).toMatchObject({
      model: 'model-1',
      messages: [
        { role: 'system', content: 'Return only the pinned JSON object.' },
        { role: 'user', content: 'Analyse the stored facts.' },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'agent_output', strict: true, schema: outputSchema },
      },
    });
  });

  it('uses Anthropic Messages with the pinned schema and null cost when pricing is unknown', async () => {
    const fake = recordingFetch(() =>
      jsonResponse({
        id: 'anthropic-response-id',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify({ summary: 'ok', value: '7' }) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 20, output_tokens: 8 },
      }),
    );
    const provider = createAnthropicProvider({
      apiKey: API_KEY,
      baseUrl: 'https://anthropic.example/v1',
      fetch: fake.fetch,
    });

    const result = await provider.generate(
      generateInput({ providerCode: 'ANTHROPIC', modelCode: 'claude-1' }),
    );

    expect(result).toMatchObject({
      output: { summary: 'ok', value: '7' },
      inputTokens: 20,
      outputTokens: 8,
      cost: null,
      currency: null,
      providerRequestId: 'anthropic-response-id',
    });
    expect(fake.calls[0]?.url).toBe('https://anthropic.example/v1/messages');
    const headers = new Headers(fake.calls[0]?.init.headers);
    expect(headers.get('x-api-key')).toBe(API_KEY);
    expect(headers.get('anthropic-version')).toBe('2023-06-01');
    expect(requestBody(fake.calls[0])).toMatchObject({
      model: 'claude-1',
      max_tokens: 8192,
      system: 'Return only the pinned JSON object.',
      output_config: { format: { type: 'json_schema', schema: outputSchema } },
    });
  });

  it('uses Gemini generateContent without putting the key in the URL', async () => {
    const fake = recordingFetch(() =>
      jsonResponse({
        responseId: 'gemini-response-id',
        candidates: [
          {
            content: { parts: [{ text: JSON.stringify({ summary: 'ok', value: '9' }) }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, totalTokenCount: 1500 },
      }),
    );
    const provider = createGeminiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://gemini.example/v1beta',
      pricing: { inputPricePerMillion: '0.500000', outputPricePerMillion: '2.000000' },
      fetch: fake.fetch,
    });

    const result = await provider.generate(
      generateInput({ providerCode: 'GEMINI', modelCode: 'models/gemini-test' }),
    );

    expect(result).toMatchObject({
      output: { summary: 'ok', value: '9' },
      inputTokens: 1000,
      outputTokens: 500,
      cost: '0.001500',
      currency: 'USD',
      providerRequestId: 'gemini-response-id',
    });
    expect(fake.calls[0]?.url).toBe('https://gemini.example/v1beta/models/gemini-test:generateContent');
    expect(fake.calls[0]?.url).not.toContain(API_KEY);
    expect(new Headers(fake.calls[0]?.init.headers).get('x-goog-api-key')).toBe(API_KEY);
    expect(requestBody(fake.calls[0])).toMatchObject({
      systemInstruction: { parts: [{ text: 'Return only the pinned JSON object.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Analyse the stored facts.' }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: outputSchema },
    });
  });

  it('supports an explicitly enabled local OpenAI-compatible provider without credentials', async () => {
    const fake = recordingFetch(() =>
      openAiResponse(JSON.stringify({ summary: 'local', value: '1' }), {
        prompt_tokens: 3,
        completion_tokens: 2,
      }),
    );
    const provider = createLocalProvider({
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      fetch: fake.fetch,
    });

    const result = await provider.generate(
      generateInput({ providerCode: 'LOCAL', modelCode: 'local-model' }),
    );

    expect(result).toMatchObject({
      output: { summary: 'local', value: '1' },
      inputTokens: 3,
      outputTokens: 2,
      cost: null,
      currency: null,
    });
    expect(provider.adapterKind).toBe('OPENAI_COMPATIBLE');
    expect(fake.calls[0]?.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(new Headers(fake.calls[0]?.init.headers).get('authorization')).toBeNull();
  });

  it('classifies timeouts as retryable', async () => {
    const fake = abortingFetch();
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      timeoutMs: 5,
      fetch: fake.fetch,
    });

    const failure = await captureFailure(provider.generate(generateInput()));

    expect(failure).toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      retryable: true,
      outcome: 'FAILED_RETRYABLE',
      redactedDetails: { reason: 'request.timeout', timeoutMs: 5 },
    });
    expect(fake.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('honors caller cancellation as a permanent failure', async () => {
    const fake = abortingFetch();
    const controller = new AbortController();
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    const pending = provider.generate(generateInput({ signal: controller.signal }));
    controller.abort();
    const failure = await captureFailure(pending);

    expect(failure).toMatchObject({
      code: 'PROVIDER_ABORTED',
      retryable: false,
      outcome: 'FAILED_PERMANENT',
    });
    expect(fake.calls[0]?.init.signal?.aborted).toBe(true);
  });

  it.each([
    [429, true],
    [503, true],
    [400, false],
    [401, false],
  ] as const)('classifies HTTP %i with retryable=%s', async (status, retryable) => {
    const fake = recordingFetch(() => jsonResponse({ error: 'provider failure' }, { status }));
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    const failure = await captureFailure(provider.generate(generateInput()));

    expect(failure).toMatchObject({
      code: 'PROVIDER_HTTP_ERROR',
      retryable,
      outcome: retryable ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT',
      redactedDetails: { status },
    });
  });

  it('classifies fetch network errors as retryable', async () => {
    const fake = recordingFetch(() => {
      throw new TypeError(`network failed with ${API_KEY}`);
    });
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    const failure = await captureFailure(provider.generate(generateInput()));

    expect(failure).toMatchObject({ code: 'PROVIDER_NETWORK_ERROR', retryable: true });
    expect(JSON.stringify(failure)).not.toContain(API_KEY);
  });

  it.each([
    ['free text', 'PROVIDER_INVALID_OUTPUT'],
    ['[]', 'PROVIDER_INVALID_OUTPUT'],
    ['null', 'PROVIDER_INVALID_OUTPUT'],
    ['{"summary":"missing value"}', 'PROVIDER_OUTPUT_SCHEMA_VIOLATION'],
    ['{"summary":"wrong type","value":1}', 'PROVIDER_OUTPUT_SCHEMA_VIOLATION'],
    ['{"summary":"extra","value":"1","extra":true}', 'PROVIDER_OUTPUT_SCHEMA_VIOLATION'],
  ] as const)('rejects malformed structured output: %s', async (text, code) => {
    const fake = recordingFetch(() => openAiResponse(text));
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    const failure = await captureFailure(provider.generate(generateInput()));

    expect(failure).toMatchObject({ code, retryable: false, outcome: 'FAILED_PERMANENT' });
  });

  it('rejects malformed provider envelopes and invalid token usage', async () => {
    const malformed = recordingFetch(() => jsonResponse({ choices: [] }));
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: malformed.fetch,
    });
    expect(await captureFailure(provider.generate(generateInput()))).toMatchObject({
      code: 'PROVIDER_INVALID_RESPONSE',
      redactedDetails: { reason: 'response.choices_missing' },
    });

    const invalidUsage = recordingFetch(() =>
      openAiResponse(JSON.stringify({ summary: 'ok', value: '1' }), {
        prompt_tokens: -1,
        completion_tokens: 2,
      }),
    );
    const secondProvider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: invalidUsage.fetch,
    });
    expect(await captureFailure(secondProvider.generate(generateInput()))).toMatchObject({
      code: 'PROVIDER_INVALID_RESPONSE',
      redactedDetails: { reason: 'invalid.prompt_tokens' },
    });
  });

  it('rejects incomplete Anthropic and Gemini output instead of parsing partial JSON', async () => {
    const anthropic = recordingFetch(() =>
      jsonResponse({
        type: 'message',
        content: [{ type: 'text', text: '{"summary":"partial"' }],
        stop_reason: 'max_tokens',
        usage: { input_tokens: 1, output_tokens: 2 },
      }),
    );
    const anthropicProvider = createAnthropicProvider({
      apiKey: API_KEY,
      baseUrl: 'https://anthropic.example/v1',
      fetch: anthropic.fetch,
    });
    expect(
      await captureFailure(anthropicProvider.generate(generateInput({ providerCode: 'ANTHROPIC' }))),
    ).toMatchObject({ code: 'PROVIDER_OUTPUT_REJECTED' });

    const gemini = recordingFetch(() =>
      jsonResponse({
        candidates: [{ content: { parts: [{ text: '{"summary":"partial"' }] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
      }),
    );
    const geminiProvider = createGeminiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://gemini.example/v1beta',
      fetch: gemini.fetch,
    });
    expect(
      await captureFailure(geminiProvider.generate(generateInput({ providerCode: 'GEMINI' }))),
    ).toMatchObject({ code: 'PROVIDER_OUTPUT_REJECTED' });
  });

  it('requires explicit local enablement and named cloud credentials', () => {
    expect(() => createLocalProvider({ enabled: false, baseUrl: 'http://127.0.0.1:11434/v1' })).toThrow(
      /explicitly enabled/,
    );
    expect(() => createLocalProvider({ enabled: true, baseUrl: '' })).toThrow(/base URL is required/);
    expect(() => createOpenAiProvider({ apiKey: '' })).toThrow(/OPENAI_API_KEY is required/);
  });

  it('redacts secrets from structured failures and request identifiers', async () => {
    const fake = recordingFetch(() =>
      jsonResponse(
        { error: { message: `provider echoed ${API_KEY}` } },
        { status: 503, headers: { 'x-request-id': `request-${API_KEY}` } },
      ),
    );
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    const failure = await captureFailure(provider.generate(generateInput()));
    const serialized = JSON.stringify(failure);

    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toContain('provider echoed');
    expect(serialized).toContain('[redacted]');
    expect(failure.redactedDetails.requestId).toBe('request-[redacted]');
  });

  it('reports health without generating or exposing credentials', async () => {
    const fake = recordingFetch(() => new Response(null, { status: 503 }));
    const provider = createOpenAiProvider({
      apiKey: API_KEY,
      baseUrl: 'https://openai.example/v1',
      fetch: fake.fetch,
    });

    expect(await provider.health()).toBe('DEGRADED');
    expect(fake.calls[0]?.url).toBe('https://openai.example/v1/models');
    expect(fake.calls[0]?.init.method).toBe('GET');
  });
});

describe('provider registry', () => {
  function registryFixture(): {
    registry: ReturnType<typeof createProviderRegistry>;
    openai: AiProviderPort;
    anthropic: AiProviderPort;
  } {
    const openai = createOpenAiProvider({ apiKey: API_KEY, baseUrl: 'https://openai.example/v1' });
    const anthropic = createAnthropicProvider({ apiKey: API_KEY, baseUrl: 'https://anthropic.example/v1' });
    return {
      openai,
      anthropic,
      registry: createProviderRegistry([
        { provider: openai, modelCode: 'gpt-1', capabilities: ['STRUCTURED_OUTPUT'] },
        {
          provider: anthropic,
          modelCode: 'claude-1',
          capabilities: ['STRUCTURED_OUTPUT', 'TOOL_USE'],
        },
      ]),
    };
  }

  it('selects the exact registered provider and model', () => {
    const { registry, openai, anthropic } = registryFixture();
    expect(registry.resolve({ providerCode: 'OPENAI', modelCode: 'gpt-1' })).toBe(openai);
    expect(
      registry.resolve({
        providerCode: 'ANTHROPIC',
        modelCode: 'claude-1',
        requiredCapabilities: ['TOOL_USE'],
      }),
    ).toBe(anthropic);
  });

  it('never falls back when required capabilities are missing', () => {
    const { registry } = registryFixture();
    expect(() =>
      registry.resolve({
        providerCode: 'OPENAI',
        modelCode: 'gpt-1',
        requiredCapabilities: ['STRUCTURED_OUTPUT', 'TOOL_USE'],
      }),
    ).toThrow(ProviderSelectionError);
    try {
      registry.resolve({
        providerCode: 'OPENAI',
        modelCode: 'gpt-1',
        requiredCapabilities: ['TOOL_USE'],
      });
    } catch (error) {
      expect(error).toMatchObject({
        code: 'PROVIDER_CAPABILITY_MISMATCH',
        details: { missingCapabilities: ['TOOL_USE'] },
      });
    }
  });

  it('never falls back to another provider or model when the requested one is absent', () => {
    const { registry } = registryFixture();
    expect(() => registry.resolve({ providerCode: 'GEMINI', modelCode: 'gemini-1' })).toThrow(
      /No registered provider model matches/,
    );
    expect(() => registry.resolve({ providerCode: 'OPENAI', modelCode: 'gpt-2' })).toThrow(
      /No registered provider model matches/,
    );
  });

  it('rejects registrations that cannot guarantee structured output', () => {
    const { registry, openai } = registryFixture();
    expect(() =>
      registry.register({ provider: openai, modelCode: 'unstructured', capabilities: ['TOOL_USE'] }),
    ).toThrow(/STRUCTURED_OUTPUT/);
  });
});
