import type { AiProviderPort } from '@tradesoft/contracts';
import { OpenAiCompatibleProvider } from './openai.ts';
import {
  resolveLocalProviderOptions,
  type LocalProviderOptions,
  type ResolvedProviderOptions,
} from './types.ts';

export class LocalProvider extends OpenAiCompatibleProvider {
  constructor(options: ResolvedProviderOptions) {
    super('LOCAL', options);
  }
}

export function createLocalProvider(options: LocalProviderOptions): AiProviderPort {
  return new LocalProvider(resolveLocalProviderOptions(options));
}
