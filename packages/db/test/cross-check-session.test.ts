import { describe, expect, it } from 'vitest';
import { runExternalCrossChecks } from '../src/analytics/cross-check.ts';

interface QueryCall {
  sql: string;
  params: unknown[];
}

function fakeClient(sessionDate: string | null) {
  const calls: QueryCall[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: [{ session_date: sessionDate }], rowCount: 1 };
    },
  };
  return { calls, client: client as unknown as Parameters<typeof runExternalCrossChecks>[0] };
}

describe('external cross-check session selection (04 §11.4)', () => {
  it('clamps a scheduled date to the latest session on or before it in one query', async () => {
    const { calls, client } = fakeClient('2026-11-27');

    const result = await runExternalCrossChecks(client, '2026-11-28');

    expect(result.sessionDate).toBe('2026-11-27');
    expect(calls[0]?.params).toEqual(['2026-11-28']);
    expect(calls[0]?.sql).toContain('session_date <= $1::date');
    expect(calls.filter(({ sql }) => sql.includes('coalesce('))).toHaveLength(1);
  });

  it('passes a null date when none is scheduled so the overall latest session wins', async () => {
    const { calls, client } = fakeClient('2026-11-27');

    const result = await runExternalCrossChecks(client);

    expect(result.sessionDate).toBe('2026-11-27');
    expect(calls[0]?.params).toEqual([null]);
    expect(calls.filter(({ sql }) => sql.includes('coalesce('))).toHaveLength(1);
  });

  it('reports N/A and runs no checks when there are no bars at all', async () => {
    const { client } = fakeClient(null);

    const result = await runExternalCrossChecks(client, '2026-11-28');

    expect(result).toEqual({
      sessionDate: 'N/A',
      checkedCount: 0,
      checksRun: 0,
      findings: [],
      discrepancies: [],
    });
  });
});
