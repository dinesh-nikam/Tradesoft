import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '@tradesoft/domain';
import { executeBacktestRun } from '../src/backtest/index.ts';
import { backtestExecuteJob, backtestExecutePayloadSchema } from '../src/backtest/jobs.ts';
import { PermanentError, RetryableError, type JobContext } from '../src/jobs.ts';

vi.mock('../src/backtest/index.ts', () => ({
  executeBacktestRun: vi.fn(),
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const INSTRUMENT_ID = '33333333-3333-4333-8333-333333333333';
const STRATEGY_ID = '44444444-4444-4444-8444-444444444444';
const STRATEGY = {
  code: 'MA_CROSS',
  entry: {
    type: 'MA_CROSSOVER',
    maType: 'SMA',
    fastPeriod: 5,
    slowPeriod: 20,
    direction: 'BULLISH',
  },
  exit: { type: 'NONE' },
} as const;

const validPayload = {
  strategy: STRATEGY,
  instrumentId: INSTRUMENT_ID,
  from: '2024-01-01',
  to: '2024-02-01',
  initialCapital: '100000',
  userId: USER_ID,
};

function jobContext(): JobContext {
  return {
    client: { query: vi.fn() } as unknown as JobContext['client'],
    jobId: 'job-1',
    attempt: 1,
    correlationId: 'correlation-1',
    signal: new AbortController().signal,
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.mocked(executeBacktestRun).mockReset();
});

describe('backtest.execute job', () => {
  it('validates the request with the API contract and applies its defaults', () => {
    const parsed = backtestExecutePayloadSchema.parse(validPayload);

    expect(parsed).toMatchObject({
      ...validPayload,
      timeframe: '1D',
      allowShort: false,
      executionDelayBars: 1,
    });
    expect(parsed.userId).toBe(USER_ID);
  });

  it.each([
    { label: 'missing user', payload: { ...validPayload, userId: undefined } },
    { label: 'invalid user', payload: { ...validPayload, userId: 'not-a-uuid' } },
    {
      label: 'both strategy selectors',
      payload: { ...validPayload, strategyId: STRATEGY_ID },
    },
    {
      label: 'no strategy selector',
      payload: { ...validPayload, strategy: undefined },
    },
    { label: 'unknown field', payload: { ...validPayload, extra: true } },
    { label: 'empty idempotency key', payload: { ...validPayload, idempotencyKey: '' } },
    {
      label: 'oversized idempotency key',
      payload: { ...validPayload, idempotencyKey: 'x'.repeat(201) },
    },
  ])('rejects $label at the job boundary', ({ payload }) => {
    expect(() => backtestExecutePayloadSchema.parse(payload)).toThrow(PermanentError);
  });

  it('uses a stable request-scoped idempotency key', () => {
    const job = backtestExecuteJob();
    const first = backtestExecutePayloadSchema.parse(validPayload);
    const second = backtestExecutePayloadSchema.parse(validPayload);

    expect(job.idempotencyKey(first)).toMatch(new RegExp(`^backtest:${USER_ID}:[a-f0-9]{64}$`));
    expect(job.idempotencyKey(second)).toBe(job.idempotencyKey(first));
    expect(
      job.idempotencyKey(backtestExecutePayloadSchema.parse({ ...validPayload, instrumentId: STRATEGY_ID })),
    ).not.toBe(job.idempotencyKey(first));
    expect(
      job.idempotencyKey(backtestExecutePayloadSchema.parse({ ...validPayload, userId: OTHER_USER_ID })),
    ).not.toBe(job.idempotencyKey(first));
  });

  it('preserves a supplied request idempotency key', () => {
    const job = backtestExecuteJob();
    const parsed = backtestExecutePayloadSchema.parse({
      ...validPayload,
      idempotencyKey: 'request-123',
    });

    expect(job.idempotencyKey(parsed)).toBe(`backtest:${USER_ID}:request-123`);
  });

  it('runs on the analytics queue with bounded transactional retries', () => {
    expect(backtestExecuteJob()).toMatchObject({
      type: 'backtest.execute',
      payloadVersion: 1,
      queue: 'analytics',
      executionMode: 'transactional',
      maxAttempts: 3,
      baseDelayMs: 30_000,
      maxDelayMs: 300_000,
    });
  });

  it('invokes executeBacktestRun with the validated input, user, and matching idempotency key', async () => {
    vi.mocked(executeBacktestRun).mockResolvedValue({ runId: 'run-1', reused: false });
    const job = backtestExecuteJob();
    const parsed = backtestExecutePayloadSchema.parse(validPayload);
    const ctx = jobContext();

    await job.handle(parsed, ctx);

    expect(executeBacktestRun).toHaveBeenCalledOnce();
    expect(executeBacktestRun).toHaveBeenCalledWith(
      ctx.client,
      {
        strategy: STRATEGY,
        instrumentId: INSTRUMENT_ID,
        timeframe: '1D',
        from: '2024-01-01',
        to: '2024-02-01',
        initialCapital: '100000',
        allowShort: false,
        executionDelayBars: 1,
        idempotencyKey: job.idempotencyKey(parsed),
      },
      USER_ID,
    );
    expect(ctx.log.info).toHaveBeenCalledWith({ runId: 'run-1', reused: false }, 'backtest executed');
  });

  it('retries transient failures and dead-letters permanent domain failures', async () => {
    const job = backtestExecuteJob();
    const parsed = backtestExecutePayloadSchema.parse(validPayload);

    vi.mocked(executeBacktestRun).mockRejectedValueOnce(new Error('connection lost'));
    await expect(job.handle(parsed, jobContext())).rejects.toBeInstanceOf(RetryableError);

    vi.mocked(executeBacktestRun).mockRejectedValueOnce(new DomainError('VALIDATION_FAILED', 'No bars'));
    await expect(job.handle(parsed, jobContext())).rejects.toBeInstanceOf(PermanentError);
  });
});
