import type { AiProviderCode, AiProviderPort, ProviderGenerateInput } from '@tradesoft/contracts';
import {
  asRecord,
  invalidProviderResponse,
  JsonHttpProvider,
  normalizeTokenCount,
  rejectedProviderOutput,
  resolveAuthenticatedProviderOptions,
  type AuthenticatedProviderOptions,
  type NormalizedProviderResponse,
  type ProviderHttpRequest,
  type ResolvedProviderOptions,
} from './types.ts';

export class OpenAiCompatibleProvider extends JsonHttpProvider {
  constructor(providerCode: 'OPENAI' | 'LOCAL', options: ResolvedProviderOptions) {
    super(providerCode, 'OPENAI_COMPATIBLE', options);
  }

  protected authenticationHeaders(): Record<string, string> {
    return this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {};
  }

  protected healthPath(): string {
    return '/models';
  }

  protected buildRequest(input: ProviderGenerateInput): ProviderHttpRequest {
    return {
      url: `${this.options.baseUrl}/chat/completions`,
      init: {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...this.authenticationHeaders(),
        },
        body: JSON.stringify({
          model: input.modelCode,
          messages: [
            { role: 'system', content: input.systemPrompt },
            { role: 'user', content: input.prompt },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'agent_output',
              strict: true,
              schema: input.outputSchema,
            },
          },
        }),
      },
    };
  }

  protected parseResponse(payload: unknown): NormalizedProviderResponse {
    const body = asRecord(payload);
    const choices = Array.isArray(body?.choices) ? body.choices : [];
    const choice = asRecord(choices[0]);
    const message = asRecord(choice?.message);
    if (!body || !choice || !message) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.choices_missing');
    }
    if (typeof message.refusal === 'string' && message.refusal.length > 0) {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.refusal');
    }
    if (
      choice.finish_reason !== undefined &&
      choice.finish_reason !== null &&
      choice.finish_reason !== 'stop'
    ) {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.incomplete');
    }
    const usage = asRecord(body.usage);
    if (!usage) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'usage.missing');
    }
    return {
      text: extractTextContent(message.content, this.providerCode, this.options.secrets),
      inputTokens: normalizeTokenCount(
        usage.prompt_tokens,
        'prompt_tokens',
        this.providerCode,
        this.options.secrets,
      ),
      outputTokens: normalizeTokenCount(
        usage.completion_tokens,
        'completion_tokens',
        this.providerCode,
        this.options.secrets,
      ),
      providerRequestId: typeof body.id === 'string' ? body.id : null,
    };
  }
}

function extractTextContent(
  content: unknown,
  providerCode: AiProviderCode,
  secrets: readonly string[],
): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    throw invalidProviderResponse(providerCode, secrets, 'response.content_missing');
  }
  let text = '';
  for (const part of content) {
    const record = asRecord(part);
    if (!record || (record.type !== undefined && record.type !== 'text') || typeof record.text !== 'string') {
      throw invalidProviderResponse(providerCode, secrets, 'response.content_invalid');
    }
    text += record.text;
  }
  return text;
}

export class OpenAiProvider extends OpenAiCompatibleProvider {
  constructor(options: ResolvedProviderOptions) {
    super('OPENAI', options);
  }
}

export function createOpenAiProvider(options: AuthenticatedProviderOptions): AiProviderPort {
  return new OpenAiProvider(
    resolveAuthenticatedProviderOptions(options, {
      baseUrl: 'https://api.openai.com/v1',
      apiKeyName: 'OPENAI_API_KEY',
    }),
  );
}
