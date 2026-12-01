import {
  AI_MODEL_CAPABILITIES,
  type AiAdapterKind,
  type AiModelCapability,
  type AiProviderCode,
  type AiProviderPort,
} from '@tradesoft/contracts';

const EXPECTED_ADAPTER_KIND: Record<AiProviderCode, AiAdapterKind> = {
  OPENAI: 'OPENAI_COMPATIBLE',
  ANTHROPIC: 'ANTHROPIC_MESSAGES',
  GEMINI: 'GEMINI_GENERATE',
  LOCAL: 'OPENAI_COMPATIBLE',
};
const KNOWN_CAPABILITIES = new Set<string>(AI_MODEL_CAPABILITIES);

export interface ProviderRegistration {
  provider: AiProviderPort;
  modelCode: string;
  modelVersion?: string;
  capabilities: readonly AiModelCapability[];
}

export interface ProviderSelection {
  providerCode: AiProviderCode;
  modelCode?: string;
  modelVersion?: string;
  requiredCapabilities?: readonly AiModelCapability[];
}

export class ProviderSelectionError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ProviderSelectionError';
    this.code = code;
    this.details = Object.freeze(details);
  }
}

interface RegisteredProvider {
  providerCode: AiProviderCode;
  modelCode: string;
  modelVersion: string | null;
  capabilities: ReadonlySet<AiModelCapability>;
  provider: AiProviderPort;
}

function registrationKey(
  providerCode: AiProviderCode,
  modelCode: string,
  modelVersion: string | null,
): string {
  return JSON.stringify([providerCode, modelCode, modelVersion]);
}

function requireModelCode(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    throw new ProviderSelectionError(
      'PROVIDER_SELECTION_INVALID',
      `${field} must be a non-empty trimmed string`,
    );
  }
  return value;
}

function validateCapabilities(
  capabilities: readonly AiModelCapability[],
  requireStructuredOutput: boolean,
): ReadonlySet<AiModelCapability> {
  if (
    !Array.isArray(capabilities) ||
    capabilities.some((capability) => !KNOWN_CAPABILITIES.has(capability))
  ) {
    throw new ProviderSelectionError('PROVIDER_REGISTRATION_INVALID', 'Provider capabilities are invalid');
  }
  const normalized = new Set(capabilities);
  if (requireStructuredOutput && !normalized.has('STRUCTURED_OUTPUT')) {
    throw new ProviderSelectionError(
      'PROVIDER_REGISTRATION_INVALID',
      'Registered providers must guarantee STRUCTURED_OUTPUT',
    );
  }
  return normalized;
}

export class ProviderRegistry {
  readonly #registrations = new Map<string, RegisteredProvider>();

  register(registration: ProviderRegistration): this {
    const expectedKind = EXPECTED_ADAPTER_KIND[registration.provider.providerCode];
    if (!expectedKind || registration.provider.adapterKind !== expectedKind) {
      throw new ProviderSelectionError(
        'PROVIDER_REGISTRATION_INVALID',
        'Provider adapter kind does not match the provider code',
      );
    }
    const modelCode = requireModelCode(registration.modelCode, 'modelCode');
    const modelVersion =
      registration.modelVersion === undefined
        ? null
        : requireModelCode(registration.modelVersion, 'modelVersion');
    const capabilities = validateCapabilities(registration.capabilities, true);
    const key = registrationKey(registration.provider.providerCode, modelCode, modelVersion);
    if (this.#registrations.has(key)) {
      throw new ProviderSelectionError(
        'PROVIDER_REGISTRATION_DUPLICATE',
        'Provider model is already registered',
      );
    }
    this.#registrations.set(key, {
      providerCode: registration.provider.providerCode,
      modelCode,
      modelVersion,
      capabilities,
      provider: registration.provider,
    });
    return this;
  }

  resolve(selection: ProviderSelection): AiProviderPort {
    if (!EXPECTED_ADAPTER_KIND[selection.providerCode]) {
      throw new ProviderSelectionError('PROVIDER_SELECTION_INVALID', 'Provider code is invalid');
    }
    const modelCode =
      selection.modelCode === undefined ? undefined : requireModelCode(selection.modelCode, 'modelCode');
    const modelVersion =
      selection.modelVersion === undefined
        ? undefined
        : requireModelCode(selection.modelVersion, 'modelVersion');
    const requiredCapabilities = validateCapabilities(
      selection.requiredCapabilities ?? ['STRUCTURED_OUTPUT'],
      false,
    );
    const candidates = [...this.#registrations.values()].filter(
      (registration) =>
        registration.providerCode === selection.providerCode &&
        (modelCode === undefined || registration.modelCode === modelCode) &&
        (modelVersion === undefined || registration.modelVersion === modelVersion),
    );
    if (candidates.length === 0) {
      throw new ProviderSelectionError(
        'PROVIDER_NOT_CONFIGURED',
        'No registered provider model matches the requested provider and model',
        {
          providerCode: selection.providerCode,
          modelCode: modelCode ?? null,
          modelVersion: modelVersion ?? null,
        },
      );
    }
    if (candidates.length > 1) {
      throw new ProviderSelectionError(
        'PROVIDER_SELECTION_AMBIGUOUS',
        'Provider model selection is ambiguous; specify an exact model version',
        { providerCode: selection.providerCode, modelCode: modelCode ?? null },
      );
    }
    const selected = candidates[0]!;
    const missingCapabilities = [...requiredCapabilities].filter(
      (capability) => !selected.capabilities.has(capability),
    );
    if (missingCapabilities.length > 0) {
      throw new ProviderSelectionError(
        'PROVIDER_CAPABILITY_MISMATCH',
        'Selected provider model does not satisfy all required capabilities',
        {
          providerCode: selection.providerCode,
          modelCode: selected.modelCode,
          modelVersion: selected.modelVersion,
          missingCapabilities,
        },
      );
    }
    return selected.provider;
  }
}

export function createProviderRegistry(
  registrations: readonly ProviderRegistration[] = [],
): ProviderRegistry {
  const registry = new ProviderRegistry();
  for (const registration of registrations) registry.register(registration);
  return registry;
}
