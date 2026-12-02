import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, Secret } from '../src/index.ts';

const noSecrets = mkdtempSync(path.join(tmpdir(), 'ts-secrets-empty-'));
const devEnv = { DATABASE_URL: 'postgres://app:change-me@localhost/tradesoft' };
const workerEnv = {
  ...devEnv,
  MAIL_FROM: 'noreply@trade.example',
  MAIL_HOST: 'smtp.trade.example',
  PUBLIC_ORIGIN: 'https://trade.example',
  SMTP_PASSWORD: 'smtp-password-value',
};
const apiEnv = {
  ...devEnv,
  PUBLIC_ORIGIN: 'https://trade.example',
  JWT_SIGNING_KEY_CURRENT: 'jwt-current-value',
  MFA_ENCRYPTION_KEY: 'mfa-encryption-value',
  CURSOR_SECRET: 'cursor-secret-value',
  OPS_METRICS_TOKEN: 'ops-metrics-value',
};

function problems(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  return [];
}

describe('loadConfig', () => {
  it('applies the defaults of 07 §3.4 and the per-service pool size', () => {
    const { config } = loadConfig({ service: 'scheduler', env: devEnv, secretsDir: noSecrets });
    expect(config).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      SCHEDULER_TICK_MS: 15000,
      DATABASE_POOL_MAX: 2,
    });
  });

  it('treats an empty value as unset', () => {
    const { config } = loadConfig({
      service: 'scheduler',
      env: { ...devEnv, OTEL_EXPORTER_OTLP_ENDPOINT: '' },
      secretsDir: noSecrets,
    });
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
  });

  it('names every missing or invalid key, and never prints a value', () => {
    const found = problems(() =>
      loadConfig({ service: 'api', env: { PORT: 'eighty', CURSOR_SECRET: 'abc' }, secretsDir: noSecrets }),
    ).join('\n');
    expect(found).toMatch(/PORT/);
    expect(found).toMatch(/PUBLIC_ORIGIN: required/);
    expect(found).toMatch(/DATABASE_URL: required secret is missing/);
    expect(found).not.toMatch(/eighty|abc/);
  });

  it('enforces the production rules of 07 §3.4', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ts-secrets-'));
    writeFileSync(path.join(dir, 'DATABASE_URL'), 'postgres://app:change-me@db/tradesoft\n');
    const found = problems(() =>
      loadConfig({
        service: 'scheduler',
        env: { NODE_ENV: 'production', LOG_LEVEL: 'debug', TRUST_PROXY_HOPS: '0' },
        secretsDir: dir,
      }),
    );
    expect(found).toEqual([
      'LOG_LEVEL: debug and trace are refused in production',
      'TRUST_PROXY_HOPS: must be at least 1 in production',
      'DATABASE_URL: is a documented placeholder',
    ]);
  });

  it('reads production secrets from files only', () => {
    const found = problems(() =>
      loadConfig({
        service: 'scheduler',
        env: { NODE_ENV: 'production', DATABASE_URL: 'postgres://x' },
        secretsDir: noSecrets,
      }),
    );
    expect(found).toContain(
      `DATABASE_URL: secrets are read from ${noSecrets} in production, not from the environment`,
    );
  });

  it('prefers a mounted secret file over the environment', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ts-secrets-'));
    writeFileSync(path.join(dir, 'DATABASE_URL'), 'postgres://from-file\n');
    const { secrets } = loadConfig({ service: 'scheduler', env: devEnv, secretsDir: dir });
    expect(secrets.DATABASE_URL!.reveal()).toBe('postgres://from-file');
  });

  it('makes secrets impossible to serialise or print (06 §12.2)', () => {
    const { secrets } = loadConfig({ service: 'scheduler', env: devEnv, secretsDir: noSecrets });
    expect(() => JSON.stringify(secrets)).toThrow(/cannot be serialised/);
    expect(String(secrets.DATABASE_URL)).toBe('[secret]');
    expect(inspect(secrets)).not.toContain('change-me');
  });

  it('loads optional worker provider settings and Secret-backed keys', () => {
    const { config, secrets } = loadConfig({
      service: 'worker',
      secretsDir: noSecrets,
      env: {
        ...workerEnv,
        OPENAI_API_KEY: 'openai-secret-value',
        ANTHROPIC_API_KEY: 'anthropic-secret-value',
        GEMINI_API_KEY: 'gemini-secret-value',
        LOCAL_API_KEY: 'local-secret-value',
        OPENAI_BASE_URL: 'https://openai.gateway.example/v1',
        OPENAI_MODEL: 'gpt-pinned',
        OPENAI_INPUT_PRICE_PER_MILLION: '1.250000',
        OPENAI_OUTPUT_PRICE_PER_MILLION: '2.500000',
        LOCAL_AI_ENABLED: 'true',
        LOCAL_BASE_URL: 'http://127.0.0.1:11434/v1',
        AI_PROVIDER_TIMEOUT_MS: '45000',
        AI_PROVIDER_MAX_OUTPUT_TOKENS: '4096',
      },
    });

    expect(config).toMatchObject({
      OPENAI_BASE_URL: 'https://openai.gateway.example/v1',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com/v1',
      GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta',
      OPENAI_MODEL: 'gpt-pinned',
      OPENAI_INPUT_PRICE_PER_MILLION: '1.250000',
      OPENAI_OUTPUT_PRICE_PER_MILLION: '2.500000',
      LOCAL_AI_ENABLED: true,
      LOCAL_BASE_URL: 'http://127.0.0.1:11434/v1',
      AI_PROVIDER_TIMEOUT_MS: 45_000,
      AI_PROVIDER_MAX_OUTPUT_TOKENS: 4_096,
    });
    expect(secrets.OPENAI_API_KEY).toBeInstanceOf(Secret);
    expect(secrets.ANTHROPIC_API_KEY?.reveal()).toBe('anthropic-secret-value');
    expect(secrets.GEMINI_API_KEY?.reveal()).toBe('gemini-secret-value');
    expect(secrets.LOCAL_API_KEY?.reveal()).toBe('local-secret-value');
    expect(() => JSON.stringify(secrets)).toThrow(/cannot be serialised/);
    expect(inspect(secrets)).not.toContain('secret-value');
  });

  it('keeps provider secrets optional and local disabled by default', () => {
    const { config, secrets } = loadConfig({ service: 'worker', env: workerEnv, secretsDir: noSecrets });
    expect(config.LOCAL_AI_ENABLED).toBe(false);
    expect(config.LOCAL_BASE_URL).toBeUndefined();
    expect(secrets.OPENAI_API_KEY).toBeUndefined();
    expect(secrets.ANTHROPIC_API_KEY).toBeUndefined();
    expect(secrets.GEMINI_API_KEY).toBeUndefined();
    expect(secrets.LOCAL_API_KEY).toBeUndefined();
  });

  it('never loads provider keys or settings for api or scheduler services', () => {
    const providerEnv = {
      OPENAI_API_KEY: 'openai-must-not-load',
      OPENAI_BASE_URL: 'not-a-url',
      LOCAL_AI_ENABLED: 'true',
    };
    for (const [service, env] of [
      ['api', { ...apiEnv, ...providerEnv }],
      ['scheduler', { ...devEnv, ...providerEnv }],
    ] as const) {
      const { config, secrets } = loadConfig({ service, env, secretsDir: noSecrets });
      expect(secrets.OPENAI_API_KEY).toBeUndefined();
      expect(secrets.ANTHROPIC_API_KEY).toBeUndefined();
      expect(secrets.GEMINI_API_KEY).toBeUndefined();
      expect(secrets.LOCAL_API_KEY).toBeUndefined();
      expect(config.OPENAI_BASE_URL).toBeUndefined();
      expect(config.LOCAL_AI_ENABLED).toBeUndefined();
    }
  });

  it('preserves required worker secrets and reports names without values', () => {
    const withoutSmtp: Record<string, string | undefined> = { ...workerEnv };
    delete withoutSmtp.SMTP_PASSWORD;
    const found = problems(() =>
      loadConfig({
        service: 'worker',
        env: { ...withoutSmtp, OPENAI_API_KEY: 'openai-secret-value' },
        secretsDir: noSecrets,
      }),
    ).join('\n');
    expect(found).toContain('SMTP_PASSWORD: required secret is missing');
    expect(found).not.toContain('openai-secret-value');
  });

  it('requires an explicit local endpoint when local AI is enabled', () => {
    const found = problems(() =>
      loadConfig({
        service: 'worker',
        env: { ...workerEnv, LOCAL_AI_ENABLED: 'true', LOCAL_BASE_URL: 'http://local.example' },
        secretsDir: noSecrets,
      }),
    );
    expect(found).toEqual([]);

    const missing = problems(() =>
      loadConfig({
        service: 'worker',
        env: { ...workerEnv, LOCAL_AI_ENABLED: 'true' },
        secretsDir: noSecrets,
      }),
    );
    expect(missing).toContain('LOCAL_BASE_URL: required when LOCAL_AI_ENABLED is true');
  });

  it('reports invalid provider pricing by key without echoing the value', () => {
    const found = problems(() =>
      loadConfig({
        service: 'worker',
        env: { ...workerEnv, OPENAI_INPUT_PRICE_PER_MILLION: '-private-price-value' },
        secretsDir: noSecrets,
      }),
    ).join('\n');
    expect(found).toContain('OPENAI_INPUT_PRICE_PER_MILLION');
    expect(found).not.toContain('-private-price-value');
  });

  it('reads worker provider secrets from mounted files in production', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ts-worker-secrets-'));
    writeFileSync(path.join(dir, 'DATABASE_URL'), 'postgres://app:real-password@db/tradesoft\n');
    writeFileSync(path.join(dir, 'SMTP_PASSWORD'), 'smtp-file-password\n');
    writeFileSync(path.join(dir, 'OPENAI_API_KEY'), 'openai-file-secret\n');
    const { secrets } = loadConfig({
      service: 'worker',
      env: {
        ...workerEnv,
        NODE_ENV: 'production',
        DATABASE_URL: undefined,
        SMTP_PASSWORD: undefined,
        OPENAI_API_KEY: 'openai-env-secret',
      },
      secretsDir: dir,
    });
    expect(secrets.OPENAI_API_KEY?.reveal()).toBe('openai-file-secret');
  });

  it('rejects production provider keys from the environment without echoing them', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ts-worker-secrets-'));
    writeFileSync(path.join(dir, 'DATABASE_URL'), 'postgres://app:real-password@db/tradesoft\n');
    writeFileSync(path.join(dir, 'SMTP_PASSWORD'), 'smtp-file-password\n');
    const found = problems(() =>
      loadConfig({
        service: 'worker',
        env: {
          ...workerEnv,
          NODE_ENV: 'production',
          DATABASE_URL: undefined,
          SMTP_PASSWORD: undefined,
          OPENAI_API_KEY: 'openai-env-secret',
        },
        secretsDir: dir,
      }),
    ).join('\n');
    expect(found).toContain('OPENAI_API_KEY: secrets are read from');
    expect(found).not.toContain('openai-env-secret');
  });

  it('parses OMS_EXECUTION_MODE, LIVE_FEED_* settings, and optional Kite secrets', () => {
    const { config, secrets } = loadConfig({
      service: 'api',
      secretsDir: noSecrets,
      env: {
        ...apiEnv,
        OMS_EXECUTION_MODE: 'CANARY',
        LIVE_FEED_ENABLED: 'true',
        LIVE_FEED_TIMEFRAME: '5m',
        KITE_TOKENS: '256265,408065',
        KITE_TOKEN_MAP: '256265:NSE:NIFTY 50',
        KITE_API_KEY: 'kite-api-key-value',
        KITE_API_SECRET: 'kite-api-secret-value',
        KITE_ACCESS_TOKEN: 'kite-access-token-value',
        KITE_TOTP_SECRET: 'kite-totp-secret-value',
      },
    });
    expect(config.OMS_EXECUTION_MODE).toBe('CANARY');
    expect(config.LIVE_FEED_ENABLED).toBe(true);
    expect(config.LIVE_FEED_TIMEFRAME).toBe('5m');
    expect(config.KITE_TOKENS).toBe('256265,408065');
    expect(config.KITE_TOKEN_MAP).toBe('256265:NSE:NIFTY 50');
    expect(secrets.KITE_API_KEY?.reveal()).toBe('kite-api-key-value');
    expect(secrets.KITE_API_SECRET?.reveal()).toBe('kite-api-secret-value');
    expect(secrets.KITE_ACCESS_TOKEN?.reveal()).toBe('kite-access-token-value');
    expect(secrets.KITE_TOTP_SECRET?.reveal()).toBe('kite-totp-secret-value');
  });
});
