import type { ClientBase } from 'pg';
import { describe, expect, it } from 'vitest';
import { createDeterministicAgentHandlers } from '../src/agents/handlers.ts';

interface QueryResult<T> {
  rows: T[];
}

function fakeDb(handler: (sql: string) => QueryResult<Record<string, unknown>>): ClientBase {
  return {
    query: async (sql: string) => handler(sql),
  } as unknown as ClientBase;
}

const AS_OF = '2026-11-28';

function handlerInput(db: ClientBase, input: Record<string, unknown>) {
  return {
    db,
    execution: {},
    step: { input },
    definition: {},
    version: {},
    priorOutputs: {},
    signal: new AbortController().signal,
  } as never;
}

describe('deterministic agent handlers', () => {
  it('exposes the three INITIAL agents', () => {
    const handlers = createDeterministicAgentHandlers();
    expect([...handlers.keys()].sort()).toEqual([
      'BACKTESTING_VALIDATION',
      'DATA_QUALITY',
      'MARKET_RESEARCH',
    ]);
  });

  it('produces a market finding from stored facts without a provider', async () => {
    const db = fakeDb((sql) => {
      if (sql.includes('md.instrument_daily_snapshot')) {
        return {
          rows: [
            {
              symbol: 'NIFTY',
              name: 'Nifty 50',
              close: '24000.00',
              changePct: '0.50',
              exchangeCode: 'NSE',
            },
          ],
        };
      }
      return {
        rows: [
          {
            groupCode: 'NIFTY50',
            groupName: 'Nifty 50',
            sessionDate: AS_OF,
            positivePct: '60.00',
            sma5PositivePct: '55.00',
            eligibleMembers: 50,
          },
        ],
      };
    });
    const handler = createDeterministicAgentHandlers().get('MARKET_RESEARCH');
    expect(handler).toBeDefined();
    const output = await handler!.execute(handlerInput(db, { asOf: AS_OF }));
    expect(output.facts).toHaveLength(2);
    expect(output.findings).toHaveLength(1);
    expect(output.confidence).toMatchObject({ methodology: 'categorical-v1' });
    expect(output.limitations).toEqual(
      expect.arrayContaining([expect.stringContaining('no provider model')]),
    );
  });

  it('reads the latest stored backtests for BACKTESTING_VALIDATION', async () => {
    const db = fakeDb(() => ({
      rows: [
        {
          runId: '88888888-8888-4888-8888-888888888888',
          strategyCode: 'SMA_CROSS',
          symbol: 'NIFTY',
          timeframe: '1D',
          status: 'COMPLETED',
          totalReturnPct: '12.50',
          maxDrawdownPct: '4.25',
          winRatePct: '55.00',
          tradeCount: 20,
        },
      ],
    }));
    const handler = createDeterministicAgentHandlers().get('BACKTESTING_VALIDATION');
    const output = await handler!.execute(handlerInput(db, { asOf: AS_OF }));
    expect(output.facts).toEqual([expect.objectContaining({ kind: 'BACKTEST', strategyCode: 'SMA_CROSS' })]);
    expect(output.findings).toEqual([
      expect.objectContaining({ agentCode: 'BACKTEST', title: expect.any(String) }),
    ]);
  });

  it('rejects invalid step input with a non-retryable classified error', async () => {
    const handler = createDeterministicAgentHandlers().get('DATA_QUALITY');
    await expect(
      handler!.execute(
        handlerInput(
          fakeDb(() => ({ rows: [] })),
          { unexpected: true },
        ),
      ),
    ).rejects.toMatchObject({ code: 'AGENT_INPUT_INVALID', retryable: false });
  });

  it('fails closed when no stored facts exist for the requested scope', async () => {
    // No market snapshot rows and no breadth rows -> the market collector yields nothing.
    const handler = createDeterministicAgentHandlers().get('MARKET_RESEARCH');
    await expect(
      handler!.execute(
        handlerInput(
          fakeDb(() => ({ rows: [] })),
          { asOf: AS_OF },
        ),
      ),
    ).rejects.toMatchObject({ code: 'AGENT_FACTS_UNAVAILABLE', retryable: false });
  });
});
