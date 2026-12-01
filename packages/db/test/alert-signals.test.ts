import { describe, expect, it } from 'vitest';
import {
  evaluateAlertSignals,
  evaluateAlertSignalsJob,
  evaluateAlertSignalsPayloadSchema,
} from '../src/trades/alert-signals.ts';

interface QueryCall {
  sql: string;
  params: unknown[];
}

const ruleRow = {
  ruleId: 'rule-1',
  userId: 'user-1',
  symbol: 'RELIANCE',
  condition: 'PRICE_ABOVE',
  threshold: '100.0000',
  sessionDate: '2024-02-02',
  close: '105.2500',
  prevClose: '104.0000',
  rsi14: '61.000000',
  volume: '2000',
  avgVolume20: '1000',
};

function eventRow(payload: Record<string, unknown>) {
  return {
    id: 'event-1',
    rule_id: 'rule-1',
    user_id: 'user-1',
    symbol: 'RELIANCE',
    triggered_at: '2024-02-02T10:00:00.000Z',
    payload,
    acknowledged: false,
  };
}

function fakeClient(responder: (call: QueryCall) => { rows: unknown[]; rowCount: number }) {
  const calls: QueryCall[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      const call = { sql, params };
      calls.push(call);
      const result = responder(call);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
  return { calls, client: client as unknown as Parameters<typeof evaluateAlertSignals>[0] };
}

describe('evaluateAlertSignals', () => {
  it('evaluates principal-scoped rules over stored snapshots and records the signal payload', async () => {
    let payload: Record<string, unknown> | null = null;
    const { calls, client } = fakeClient(({ sql, params }) => {
      if (sql.includes('coalesce($1::date')) {
        return { rows: [{ session_date: '2024-02-02' }], rowCount: 1 };
      }
      if (sql.includes('from trd.alert_rule r')) {
        expect(params).toEqual(['user-1', '2024-02-02']);
        expect(sql).toContain('an.indicator_snapshot');
        expect(sql).toContain('md.instrument_daily_snapshot');
        return { rows: [ruleRow], rowCount: 1 };
      }
      if (sql.includes('insert into trd.alert_event')) {
        expect(sql).toContain(
          `on conflict (rule_id, (payload->>'sessionDate'), (payload->>'condition')) do nothing`,
        );
        expect(params).toEqual([
          'rule-1',
          'user-1',
          'RELIANCE',
          JSON.stringify({
            condition: 'PRICE_ABOVE',
            value: '105.2500',
            threshold: '100.0000',
            sessionDate: '2024-02-02',
            symbol: 'RELIANCE',
          }),
        ]);
        payload = JSON.parse(String(params[3])) as Record<string, unknown>;
        return { rows: [eventRow(payload)], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await evaluateAlertSignals(client, { userId: 'user-1', asOfDate: '2024-02-02' });

    expect(result).toMatchObject({
      asOfDate: '2024-02-02',
      evaluated: 1,
      triggered: 1,
      recorded: 1,
      duplicatesSkipped: 0,
    });
    expect(payload).toEqual({
      condition: 'PRICE_ABOVE',
      value: '105.2500',
      threshold: '100.0000',
      sessionDate: '2024-02-02',
      symbol: 'RELIANCE',
    });
    expect(result.events[0]).toMatchObject({
      ruleId: 'rule-1',
      symbol: 'RELIANCE',
      condition: 'PRICE_ABOVE',
      value: '105.2500',
      sessionDate: '2024-02-02',
      triggeredAt: '2024-02-02T10:00:00.000Z',
    });
    expect(calls.map((c) => c.sql)).toHaveLength(3);
  });

  it('counts an atomic insert conflict as a duplicate without a second write', async () => {
    const { calls, client } = fakeClient(({ sql }) => {
      if (sql.includes('coalesce($1::date')) {
        return { rows: [{ session_date: '2024-02-02' }], rowCount: 1 };
      }
      if (sql.includes('from trd.alert_rule r')) return { rows: [ruleRow], rowCount: 1 };
      if (sql.includes('insert into trd.alert_event')) {
        expect(sql).toContain('on conflict');
        expect(sql).not.toContain('select 1 from trd.alert_event');
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await evaluateAlertSignals(client, { asOfDate: '2024-02-02' });
    expect(result).toMatchObject({ triggered: 1, recorded: 0, duplicatesSkipped: 1 });
    expect(result.events).toEqual([]);
    expect(calls.filter((c) => c.sql.includes('trd.alert_event'))).toHaveLength(1);
  });

  it('does not evaluate anything when no daily snapshot exists', async () => {
    const { calls, client } = fakeClient(() => ({ rows: [{ session_date: null }], rowCount: 1 }));
    const result = await evaluateAlertSignals(client);
    expect(result).toEqual({
      asOfDate: null,
      evaluated: 0,
      triggered: 0,
      recorded: 0,
      duplicatesSkipped: 0,
      events: [],
    });
    expect(calls).toHaveLength(1);
  });

  it('rejects a malformed as-of date', async () => {
    const { client } = fakeClient(() => ({ rows: [], rowCount: 0 }));
    await expect(evaluateAlertSignals(client, { asOfDate: '02/02/2024' })).rejects.toThrow(
      /asOfDate must be a YYYY-MM-DD date/,
    );
  });
});

describe('evaluateAlertSignals job', () => {
  it('parses scheduled payloads and keys one job per rule scope and date', () => {
    const job = evaluateAlertSignalsJob();
    expect(job.type).toBe('alerts.evaluate_signals');
    expect(job.queue).toBe('maintenance');
    const parsed = evaluateAlertSignalsPayloadSchema.parse({
      scheduledFor: '2024-02-02T11:15:00.000Z',
    });
    expect(parsed).toEqual({ scheduledFor: '2024-02-02T11:15:00.000Z' });
    expect(job.idempotencyKey(parsed)).toBe('alerts:evaluate:2024-02-02:all');
    expect(job.idempotencyKey({ userId: 'user-1' })).toBe('alerts:evaluate:latest:user-1');
    expect(() => evaluateAlertSignalsPayloadSchema.parse({ asOfDate: 'bad' })).toThrow();
  });

  it('runs the evaluator inside the job transaction with the derived date', async () => {
    const { client } = fakeClient(({ sql }) => {
      if (sql.includes('coalesce($1::date')) {
        return { rows: [{ session_date: '2024-02-02' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const logs: string[] = [];
    const job = evaluateAlertSignalsJob();
    await job.handle(
      { scheduledFor: '2024-02-02T11:15:00.000Z' },
      {
        client: client as never,
        jobId: 'job-1',
        attempt: 1,
        correlationId: 'corr-1',
        signal: new AbortController().signal,
        log: {
          info: (_obj, msg) => logs.push(msg),
          warn: () => {},
          error: () => {},
        },
      },
    );
    expect(logs).toEqual(['alert signals evaluated']);
  });
});
