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

export class GeminiProvider extends JsonHttpProvider {
  constructor(options: ResolvedProviderOptions) {
    super('GEMINI', 'GEMINI_GENERATE', options);
  }

  protected authenticationHeaders(): Record<string, string> {
    return { 'x-goog-api-key': this.options.apiKey ?? '' };
  }

  protected healthPath(): string {
    return '/models';
  }

  protected buildRequest(input: ProviderGenerateInput): ProviderHttpRequest {
    const modelCode = input.modelCode.replace(/^models\//, '');
    return {
      url: `${this.options.baseUrl}/models/${encodeURIComponent(modelCode)}:generateContent`,
      init: {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...this.authenticationHeaders(),
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: input.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: input.prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: input.outputSchema,
          },
        }),
      },
    };
  }

  protected parseResponse(payload: unknown): NormalizedProviderResponse {
    const body = asRecord(payload);
    if (!body) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.body_missing');
    }
    const promptFeedback = asRecord(body.promptFeedback);
    if (typeof promptFeedback?.blockReason === 'string' && promptFeedback.blockReason.length > 0) {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.prompt_blocked');
    }
    const candidates = Array.isArray(body.candidates) ? body.candidates : [];
    const candidate = asRecord(candidates[0]);
    if (!candidate) {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.no_candidate');
    }
    if (candidate.finishReason !== undefined && candidate.finishReason !== 'STOP') {
      throw rejectedProviderOutput(this.providerCode, this.options.secrets, 'output.incomplete');
    }
    const content = asRecord(candidate.content);
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    let text = '';
    for (const part of parts) {
      const record = asRecord(part);
      if (!record) {
        throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.part_invalid');
      }
      if (record.thought === true) continue;
      if (record.functionCall !== undefined) {
        throw rejectedProviderOutput(
          this.providerCode,
          this.options.secrets,
          'output.unexpected_function_call',
        );
      }
      if (typeof record.text === 'string') text += record.text;
    }
    const usage = asRecord(body.usageMetadata);
    if (!usage) {
      throw invalidProviderResponse(this.providerCode, this.options.secrets, 'usage.missing');
    }
    return {
      text,
      inputTokens: normalizeTokenCount(
        usage.promptTokenCount,
        'promptTokenCount',
        this.providerCode,
        this.options.secrets,
      ),
      outputTokens: normalizeTokenCount(
        usage.candidatesTokenCount,
        'candidatesTokenCount',
        this.providerCode,
        this.options.secrets,
      ),
      providerRequestId: typeof body.responseId === 'string' ? body.responseId : null,
    };
  }
}

export function createGeminiProvider(options: AuthenticatedProviderOptions): AiProviderPort {
  return new GeminiProvider(
    resolveAuthenticatedProviderOptions(options, {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKeyName: 'GEMINI_API_KEY',
    }),
  );
}
