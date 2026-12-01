import { isDeepStrictEqual } from 'node:util';
import { Decimal } from 'decimal.js';
import {
  toDecimalString,
  type AiAdapterKind,
  type AiProviderCode,
  type AiProviderHealthState,
  type AiProviderPort,
  type ProviderGenerateFailure,
  type ProviderGenerateInput,
  type ProviderGenerateResult,
} from '@tradesoft/contracts';
import { z } from 'zod';

export interface ProviderPricing {
  inputPricePerMillion: string;
  outputPricePerMillion: string;
}

export interface ProviderAdapterOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  pricing?: ProviderPricing;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface AuthenticatedProviderOptions extends ProviderAdapterOptions {
  apiKey: string;
}

export interface LocalProviderOptions extends ProviderAdapterOptions {
  enabled: boolean;
  baseUrl: string;
  apiKey?: string;
}

export interface ResolvedProviderOptions {
  baseUrl: string;
  apiKey: string | null;
  timeoutMs: number;
  maxOutputTokens: number;
  pricing: ProviderPricing | null;
  fetch: typeof fetch;
  now: () => number;
  secrets: readonly string[];
}

export interface ProviderHttpRequest {
  url: string;
  init: RequestInit;
}

export interface NormalizedProviderResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  providerRequestId?: string | null;
}

export class ProviderConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderConfigurationError';
  }
}

export class ProviderError extends Error implements ProviderGenerateFailure {
  readonly code: string;
  readonly retryable: boolean;
  readonly outcome: ProviderGenerateFailure['outcome'];
  readonly redactedDetails: Record<string, unknown>;

  constructor(failure: ProviderGenerateFailure, secrets: readonly string[] = []) {
    super(redactText(failure.message, secrets));
    this.name = 'ProviderError';
    this.code = redactText(failure.code, secrets);
    this.retryable = failure.retryable;
    this.outcome = failure.outcome;
    this.redactedDetails = Object.freeze(redactDetails(failure.redactedDetails, secrets));
  }

  toJSON(): ProviderGenerateFailure {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      outcome: this.outcome,
      redactedDetails: this.redactedDetails,
    };
  }
}

const CostDecimal = Decimal.clone({ precision: 40 });
const pricingSchema = z
  .object({
    inputPricePerMillion: z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/),
    outputPricePerMillion: z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/),
  })
  .strict();

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function redactText(value: string, secrets: readonly string[]): string {
  let redacted = value;
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    variants.add(secret);
    variants.add(encodeURIComponent(secret));
    variants.add(JSON.stringify(secret).slice(1, -1));
  }
  for (const variant of [...variants].filter(Boolean).sort((a, b) => b.length - a.length)) {
    redacted = redacted.split(variant).join('[redacted]');
  }
  return redacted;
}

function redactDetails(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return redactText(value, secrets);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map((entry) => redactDetails(entry, secrets));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [redactText(key, secrets), redactDetails(entry, secrets)]),
    );
  }
  return '[redacted]';
}

function normalizeBaseUrl(value: string | undefined, fallback: string | undefined, allowHttp: false): string;
function normalizeBaseUrl(value: string, fallback: undefined, allowHttp: boolean): string;
function normalizeBaseUrl(
  value: string | undefined,
  fallback: string | undefined,
  allowHttp: boolean,
): string {
  const candidate = value ?? fallback;
  if (!candidate) throw new ProviderConfigurationError('A provider base URL is required');
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ProviderConfigurationError('Provider base URL must be a valid absolute URL');
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new ProviderConfigurationError('Provider base URL must use HTTPS');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ProviderConfigurationError(
      'Provider base URL must not contain credentials, query, or fragment',
    );
  }
  return url.href.replace(/\/+$/, '');
}

function normalizeApiKey(value: string | undefined, name: string, required: boolean): string | null {
  if (value === undefined || value === '') {
    if (required) throw new ProviderConfigurationError(`${name} is required`);
    return null;
  }
  if (!value.trim()) throw new ProviderConfigurationError(`${name} must not be blank`);
  if (/[\r\n]/.test(value)) {
    throw new ProviderConfigurationError(`${name} contains invalid header characters`);
  }
  return value;
}

function normalizePositiveInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > maximum) {
    throw new ProviderConfigurationError(`${name} must be an integer between 1 and ${maximum}`);
  }
  return resolved;
}

function normalizePricing(pricing: ProviderPricing | undefined): ProviderPricing | null {
  if (pricing === undefined) return null;
  const parsed = pricingSchema.safeParse(pricing);
  if (!parsed.success) {
    throw new ProviderConfigurationError('Provider pricing must use nonnegative decimal strings');
  }
  return parsed.data;
}

function resolveOptions(
  options: ProviderAdapterOptions,
  config: {
    apiKey: string | null;
    baseUrl: string;
  },
): ResolvedProviderOptions {
  return {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    timeoutMs: normalizePositiveInteger(options.timeoutMs, 60_000, 900_000, 'Provider timeoutMs'),
    maxOutputTokens: normalizePositiveInteger(
      options.maxOutputTokens,
      8_192,
      1_000_000,
      'Provider maxOutputTokens',
    ),
    pricing: normalizePricing(options.pricing),
    fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
    now: options.now ?? (() => performance.now()),
    secrets: config.apiKey ? [config.apiKey] : [],
  };
}

export function resolveAuthenticatedProviderOptions(
  options: AuthenticatedProviderOptions,
  defaults: { baseUrl: string; apiKeyName: string },
): ResolvedProviderOptions {
  return resolveOptions(options, {
    apiKey: normalizeApiKey(options.apiKey, defaults.apiKeyName, true),
    baseUrl: normalizeBaseUrl(options.baseUrl, defaults.baseUrl, false),
  });
}

export function resolveLocalProviderOptions(options: LocalProviderOptions): ResolvedProviderOptions {
  if (options.enabled !== true) {
    throw new ProviderConfigurationError('LOCAL provider must be explicitly enabled');
  }
  return resolveOptions(options, {
    apiKey: normalizeApiKey(options.apiKey, 'LOCAL_API_KEY', false),
    baseUrl: normalizeBaseUrl(options.baseUrl, undefined, true),
  });
}

export function providerFailure(
  providerCode: AiProviderCode,
  secrets: readonly string[],
  code: string,
  message: string,
  retryable: boolean,
  redactedDetails: Record<string, unknown> = {},
): ProviderError {
  return new ProviderError(
    {
      code,
      message,
      retryable,
      outcome: retryable ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT',
      redactedDetails: { providerCode, ...redactedDetails },
    },
    secrets,
  );
}

export function invalidProviderResponse(
  providerCode: AiProviderCode,
  secrets: readonly string[],
  reason: string,
): ProviderError {
  return providerFailure(
    providerCode,
    secrets,
    'PROVIDER_INVALID_RESPONSE',
    'Provider returned a malformed response',
    false,
    { reason },
  );
}

export function rejectedProviderOutput(
  providerCode: AiProviderCode,
  secrets: readonly string[],
  reason: string,
): ProviderError {
  return providerFailure(
    providerCode,
    secrets,
    'PROVIDER_OUTPUT_REJECTED',
    'Provider did not produce complete structured output',
    false,
    { reason },
  );
}

export function normalizeTokenCount(
  value: unknown,
  field: string,
  providerCode: AiProviderCode,
  secrets: readonly string[],
): number {
  const normalized =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw invalidProviderResponse(providerCode, secrets, `invalid.${field}`);
  }
  return normalized;
}

export function calculateProviderCost(
  inputTokens: number,
  outputTokens: number,
  pricing: ProviderPricing | null,
  providerCode: AiProviderCode,
  secrets: readonly string[],
): { cost: string | null; currency: 'USD' | null } {
  if (pricing === null) return { cost: null, currency: null };
  const cost = CostDecimal(inputTokens)
    .times(pricing.inputPricePerMillion)
    .div(1_000_000)
    .plus(CostDecimal(outputTokens).times(pricing.outputPricePerMillion).div(1_000_000));
  const serialized = toDecimalString(cost, 6);
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(serialized)) {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_COST_OVERFLOW',
      'Provider cost exceeds the supported decimal range',
      false,
      { reason: 'cost.out_of_range' },
    );
  }
  return { cost: serialized, currency: 'USD' };
}

function compileOutputSchema(
  outputSchema: Record<string, unknown>,
  providerCode: AiProviderCode,
  secrets: readonly string[],
): z.ZodType {
  if (!isRecord(outputSchema) || outputSchema.type !== 'object') {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_OUTPUT_SCHEMA_INVALID',
      'Agent output schema must be a JSON object schema',
      false,
      { reason: 'schema.top_level_not_object' },
    );
  }
  try {
    return z.fromJSONSchema(outputSchema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_OUTPUT_SCHEMA_INVALID',
      'Agent output schema is not supported',
      false,
      { reason: 'schema.compilation_failed' },
    );
  }
}

function parseStructuredOutput(
  text: string,
  validator: z.ZodType,
  providerCode: AiProviderCode,
  secrets: readonly string[],
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_INVALID_OUTPUT',
      'Provider output is not valid JSON',
      false,
      { reason: 'output.invalid_json' },
    );
  }
  if (!isRecord(parsed)) {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_INVALID_OUTPUT',
      'Provider output must be a JSON object',
      false,
      { reason: 'output.not_object' },
    );
  }
  let result: z.ZodSafeParseResult<unknown>;
  try {
    result = validator.safeParse(parsed);
  } catch {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_OUTPUT_SCHEMA_VIOLATION',
      'Provider output does not conform to the pinned output schema',
      false,
      { reason: 'output.validation_failed' },
    );
  }
  // JSON Schema defaults are annotations. Reject any converter-added or stripped data rather
  // than allowing validation to silently change the financial payload.
  if (!result.success || !isDeepStrictEqual(result.data, parsed)) {
    throw providerFailure(
      providerCode,
      secrets,
      'PROVIDER_OUTPUT_SCHEMA_VIOLATION',
      'Provider output does not conform to the pinned output schema',
      false,
      { reason: 'output.schema_mismatch' },
    );
  }
  return parsed;
}

interface RequestDeadline {
  signal: AbortSignal;
  timedOut(): boolean;
  dispose(): void;
}

function createRequestDeadline(timeoutMs: number, parentSignal: AbortSignal | undefined): RequestDeadline {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Provider request timed out', 'TimeoutError'));
  }, timeoutMs);
  const abortFromParent = (): void => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) abortFromParent();
  else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timeout);
      parentSignal?.removeEventListener('abort', abortFromParent);
    },
  };
}

function requestException(
  error: unknown,
  deadline: RequestDeadline,
  parentSignal: AbortSignal | undefined,
  providerCode: AiProviderCode,
  secrets: readonly string[],
  timeoutMs: number,
): ProviderError {
  if (parentSignal?.aborted) {
    return providerFailure(providerCode, secrets, 'PROVIDER_ABORTED', 'Provider request was aborted', false, {
      reason: 'request.aborted',
    });
  }
  if (deadline.timedOut() || (isRecord(error) && error.name === 'TimeoutError')) {
    return providerFailure(
      providerCode,
      secrets,
      'PROVIDER_TIMEOUT',
      `Provider request timed out after ${timeoutMs}ms`,
      true,
      { reason: 'request.timeout', timeoutMs },
    );
  }
  return providerFailure(
    providerCode,
    secrets,
    'PROVIDER_NETWORK_ERROR',
    'Provider request failed due to a network error',
    true,
    { reason: 'request.network' },
  );
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function requestIdFrom(headers: Headers): string | null {
  return (
    headers.get('x-request-id') ??
    headers.get('request-id') ??
    headers.get('x-amzn-requestid') ??
    headers.get('x-goog-request-id')
  );
}

export abstract class JsonHttpProvider implements AiProviderPort {
  readonly providerCode: AiProviderCode;
  readonly adapterKind: AiAdapterKind;
  protected readonly options: ResolvedProviderOptions;

  constructor(providerCode: AiProviderCode, adapterKind: AiAdapterKind, options: ResolvedProviderOptions) {
    this.providerCode = providerCode;
    this.adapterKind = adapterKind;
    this.options = options;
  }

  protected abstract buildRequest(input: ProviderGenerateInput): ProviderHttpRequest;
  protected abstract parseResponse(payload: unknown): NormalizedProviderResponse;
  protected abstract healthPath(): string;
  protected abstract authenticationHeaders(): Record<string, string>;

  async health(): Promise<AiProviderHealthState> {
    const deadline = createRequestDeadline(this.options.timeoutMs, undefined);
    try {
      const response = await this.options.fetch(`${this.options.baseUrl}${this.healthPath()}`, {
        method: 'GET',
        headers: { accept: 'application/json', ...this.authenticationHeaders() },
        signal: deadline.signal,
      });
      if (response.ok) return 'HEALTHY';
      return response.status === 429 || response.status >= 500 ? 'DEGRADED' : 'UNAVAILABLE';
    } catch {
      return 'UNAVAILABLE';
    } finally {
      deadline.dispose();
    }
  }

  async generate(input: ProviderGenerateInput): Promise<ProviderGenerateResult> {
    const startedAt = this.options.now();
    if (input.providerCode !== this.providerCode) {
      throw providerFailure(
        this.providerCode,
        this.options.secrets,
        'PROVIDER_MISMATCH',
        'Provider does not match the requested provider code',
        false,
        { reason: 'request.provider_mismatch' },
      );
    }
    if (typeof input.modelCode !== 'string' || !input.modelCode.trim()) {
      throw providerFailure(
        this.providerCode,
        this.options.secrets,
        'PROVIDER_REQUEST_INVALID',
        'Provider model code is required',
        false,
        { reason: 'request.model_missing' },
      );
    }
    const validator = compileOutputSchema(input.outputSchema, this.providerCode, this.options.secrets);
    const deadline = createRequestDeadline(this.options.timeoutMs, input.signal);
    try {
      if (input.signal?.aborted) {
        throw requestException(
          undefined,
          deadline,
          input.signal,
          this.providerCode,
          this.options.secrets,
          this.options.timeoutMs,
        );
      }
      let request: ProviderHttpRequest;
      try {
        request = this.buildRequest(input);
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        throw providerFailure(
          this.providerCode,
          this.options.secrets,
          'PROVIDER_REQUEST_INVALID',
          'Provider request could not be constructed',
          false,
          { reason: 'request.build_failed' },
        );
      }

      let response: Response;
      try {
        response = await this.options.fetch(request.url, { ...request.init, signal: deadline.signal });
      } catch (error) {
        throw requestException(
          error,
          deadline,
          input.signal,
          this.providerCode,
          this.options.secrets,
          this.options.timeoutMs,
        );
      }

      const headerRequestId = requestIdFrom(response.headers);
      if (!response.ok) {
        const retryable = isRetryableStatus(response.status);
        throw providerFailure(
          this.providerCode,
          this.options.secrets,
          'PROVIDER_HTTP_ERROR',
          `Provider request failed with HTTP ${response.status}`,
          retryable,
          { status: response.status, requestId: headerRequestId },
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        if (
          deadline.timedOut() ||
          input.signal?.aborted ||
          (isRecord(error) && error.name === 'TimeoutError')
        ) {
          throw requestException(
            error,
            deadline,
            input.signal,
            this.providerCode,
            this.options.secrets,
            this.options.timeoutMs,
          );
        }
        throw invalidProviderResponse(this.providerCode, this.options.secrets, 'response.invalid_json');
      }

      const normalized = this.parseResponse(payload);
      const output = parseStructuredOutput(
        normalized.text,
        validator,
        this.providerCode,
        this.options.secrets,
      );
      if (!Number.isSafeInteger(normalized.inputTokens + normalized.outputTokens)) {
        throw invalidProviderResponse(this.providerCode, this.options.secrets, 'usage.total_overflow');
      }
      const { cost, currency } = calculateProviderCost(
        normalized.inputTokens,
        normalized.outputTokens,
        this.options.pricing,
        this.providerCode,
        this.options.secrets,
      );
      const providerRequestId = headerRequestId ?? normalized.providerRequestId;
      return {
        output,
        inputTokens: normalized.inputTokens,
        outputTokens: normalized.outputTokens,
        cost,
        currency,
        latencyMs: Math.max(0, Math.round(this.options.now() - startedAt)),
        providerRequestId: providerRequestId
          ? redactText(providerRequestId, this.options.secrets).slice(0, 256)
          : null,
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw providerFailure(
        this.providerCode,
        this.options.secrets,
        'PROVIDER_INTERNAL_ERROR',
        'Provider request failed unexpectedly',
        false,
        { reason: 'request.internal' },
      );
    } finally {
      deadline.dispose();
    }
  }
}
