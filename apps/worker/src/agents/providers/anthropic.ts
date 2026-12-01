import type { AiProviderPort, ProviderGenerateInput } from '@tradesoft/contracts';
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

export class AnthropicProvider extends JsonHttpProvider {
  constructor(options: ResolvedProviderOptions) {
    super('ANTHROPIC', 'ANTHROPIC_MESSAGES', options);
  }

  protected authenticationHeaders(): Record<string, string> {
    return {
      'x-api-key': this.options.apiKey ?? '',
      'anthropic-version': '2023-06-01',
    };
  }

  protected healthPath(): string {
    return '/models';
  }

  protected buildRequest(input: ProviderGenerateInput): ProviderHttpRequest {
    return {
      url: `${this.options.baseUrl}/messages`,
      init: {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...this.authenticationHeaders(),
        },
        body: JSON.stringify({
          model: input.modelCode,
          max_tokens: this.options.maxOutputTokens,
          system: input.systemPrompt,
          messages: [{ role: 'user', content: input.prompt }],
          output_config: {
            format: {
              type: 'json_schema',
              schema: input.outputSchema,
            },
          },
        }),
      },
    };
  }

  protected parseResponse(payload: unknown): NormalizedProviderResponse {
    const body = asRecord(payload);
    if (!body || (body.type !== undefined && body.type !== 'message')) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.message_missing');
    }
    if (
      body.stop_reason === 'max_tokens' ||
      body.stop_reason === 'tool_use' ||
      body.stop_reason === 'pause_turn' ||
      body.stop_reason === 'refusal'
    ) {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.incomplete');
    }
    const content = Array.isArray(body.content) ? body.content : [];
    let text = '';
    let foundText = false;
    for (const part of content) {
      const block = asRecord(part);
      if (!block) {
        throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.content_invalid');
      }
      if (block.type === 'thinking' || block.type === 'redacted_thinking') continue;
      if (block.type !== 'text' || typeof block.text !== 'string') {
        throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.unexpected_block');
      }
      foundText = true;
      text += block.text;
    }
    if (!foundText) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.content_missing');
    }
    const usage = asRecord(body.usage);
    if (!usage) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'usage.missing');
    }
    return {
      text,
      inputTokens: normalizeTokenCount(
        usage.input_tokens,
        'input_tokens',
        this.providerCode,
        this.options.secrets,
      ),
      outputTokens: normalizeTokenCount(
        usage.output_tokens,
        'output_tokens',
        this.providerCode,
        this.options.secrets,
      ),
      providerRequestId: typeof body.id === 'string' ? body.id : null,
    };
  }
}

export function createAnthropicProvider(options: AuthenticatedProviderOptions): AiProviderPort {
  return new AnthropicProvider(
    resolveAuthenticatedProviderOptions(options, {
      baseUrl: 'https://api.anthropic.com/v1',
      apiKeyName: 'ANTHROPIC_API_KEY',
    }),
  );
}
