import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import {
  addCohortMember,
  createCohort,
  getCohortReportForCoach,
  listCohortsForCoach,
} from '../src/trades/cohorts.ts';

const COACH_ID = '11111111-1111-4111-8111-111111111111';
const COHORT_ID = '22222222-2222-4222-8222-222222222222';
const ALICE_ID = '33333333-3333-4333-8333-333333333333';
const BOB_ID = '44444444-4444-4444-8444-444444444444';

interface QueryCall {
  sql: string;
  params: unknown[];
}

type Row = Record<string, unknown>;

function recordingClient(responder: (call: QueryCall) => Row[]): {
  client: PoolClient;
  calls: QueryCall[];
} {
  const calls: QueryCall[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      const call: QueryCall = { sql: sql.replace(/\s+/g, ' ').trim(), params };
      calls.push(call);
      const rows = responder(call);
      return { rows, rowCount: rows.length };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

describe('Cohort persistence', () => {
  it('creates and lists cohorts only for the owning coach', async () => {
    const row = {
      id: COHORT_ID,
      coach_user_id: COACH_ID,
      name: 'Batch A',
      description: 'Q1 cohort',
      created_at: '2024-02-01T00:00:00.000Z',
    };
    const { client, calls } = recordingClient(() => [row]);

    const created = await createCohort(client, COACH_ID, { name: 'Batch A', description: 'Q1 cohort' });
    expect(created).toEqual({
      id: COHORT_ID,
      coachUserId: COACH_ID,
      name: 'Batch A',
      description: 'Q1 cohort',
      createdAt: '2024-02-01T00:00:00.000Z',
    });
    expect(calls[0]?.params).toEqual([COACH_ID, 'Batch A', 'Q1 cohort']);
    expect(calls[0]?.sql).toContain('insert into trd.coach_cohort (coach_user_id, name, description)');
    expect(calls[0]?.sql).toContain('returning *');

    const listed = await listCohortsForCoach(client, COACH_ID);
    expect(listed).toEqual([created]);
    expect(calls[1]?.params).toEqual([COACH_ID]);
    expect(calls[1]?.sql).toContain('from trd.coach_cohort where coach_user_id = $1');
  });

  it('adds a member only to a cohort owned by the coach', async () => {
    const { client, calls } = recordingClient((call) =>
      call.sql.includes('insert into trd.cohort_member')
        ? [
            {
              cohort_id: COHORT_ID,
              user_id: ALICE_ID,
              joined_at: '2024-02-01T00:00:00.000Z',
            },
          ]
        : [],
    );

    const member = await addCohortMember(client, COACH_ID, COHORT_ID, ALICE_ID);
    expect(member).toEqual({
      cohortId: COHORT_ID,
      userId: ALICE_ID,
      joinedAt: '2024-02-01T00:00:00.000Z',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toEqual([COHORT_ID, COACH_ID, ALICE_ID]);
    expect(calls[0]?.sql).toContain('from trd.coach_cohort c where c.id = $1 and c.coach_user_id = $2');
    expect(calls[0]?.sql).toContain('on conflict (cohort_id, user_id) do nothing');
  });

  it('returns null when the cohort is not owned by the coach or the member already exists', async () => {
    const { client } = recordingClient(() => []);
    await expect(addCohortMember(client, COACH_ID, COHORT_ID, ALICE_ID)).resolves.toBeNull();
  });

  it('returns null for a report when the coach does not own the cohort', async () => {
    const { client, calls } = recordingClient(() => []);
    await expect(getCohortReportForCoach(client, COACH_ID, COHORT_ID)).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toEqual([COHORT_ID, COACH_ID]);
    expect(calls[0]?.sql).toContain('from trd.coach_cohort where id = $1 and coach_user_id = $2');
  });
});

describe('Cohort reporting', () => {
  it('computes decimal member stats from coach-scoped completed trades', async () => {
    const trades: Row[] = [
      {
        user_id: BOB_ID,
        net_pnl: '50.0000',
        mae: '-25.0000',
        exit_timestamp: '2024-02-01T00:00:00.000Z',
      },
      {
        user_id: ALICE_ID,
        net_pnl: '-40.0000',
        mae: '-20.0000',
        exit_timestamp: '2024-02-02T00:00:00.000Z',
      },
      {
        user_id: ALICE_ID,
        net_pnl: '100.0000',
        mae: '-10.0000',
        exit_timestamp: '2024-02-01T00:00:00.000Z',
      },
      {
        user_id: BOB_ID,
        net_pnl: '-10.0000',
        mae: '-5.0000',
        exit_timestamp: '2024-02-02T00:00:00.000Z',
      },
      {
        user_id: ALICE_ID,
        net_pnl: '60.0000',
        mae: null,
        exit_timestamp: '2024-02-03T00:00:00.000Z',
      },
    ];
    const { client, calls } = recordingClient((call) => {
      if (call.sql.includes('from trd.coach_cohort where id = $1')) {
        return [{ id: COHORT_ID, name: 'Batch A' }];
      }
      if (call.sql.includes('from trd.cohort_member cm')) {
        return [
          { user_id: ALICE_ID, display_name: 'Alice' },
          { user_id: BOB_ID, display_name: 'Bob' },
        ];
      }
      if (call.sql.includes('from trd.completed_trade t')) return trades;
      return [];
    });

    const report = await getCohortReportForCoach(client, COACH_ID, COHORT_ID);
    expect(report).toEqual({
      cohortName: 'Batch A',
      memberCount: 2,
      aggregateTradeCount: 5,
      aggregateWinRate: '0.600000',
      aggregateExpectancy: '32.000000',
      topPerformer: 'Alice',
      bottomPerformer: 'Bob',
      members: [
        {
          userId: ALICE_ID,
          displayName: 'Alice',
          tradeCount: 3,
          winRate: '0.666667',
          expectancy: '40.000000',
          avgR: '4.000000',
          maxDrawdown: '40.000000',
          profitFactor: '4.000000',
        },
        {
          userId: BOB_ID,
          displayName: 'Bob',
          tradeCount: 2,
          winRate: '0.500000',
          expectancy: '20.000000',
          avgR: '0.000000',
          maxDrawdown: '10.000000',
          profitFactor: '5.000000',
        },
      ],
      spreadExpectancy: '20.000000',
    });

    expect(calls).toHaveLength(3);
    expect(calls[1]?.params).toEqual([COHORT_ID]);
    expect(calls[2]?.params).toEqual([COHORT_ID]);
    const sql = calls.map((call) => call.sql).join(' ');
    expect(sql).toContain('from trd.cohort_member cm join iam.app_user u on u.id = cm.user_id');
    expect(sql).toContain('where cm.cohort_id = $1');
    expect(sql).toContain('from trd.completed_trade t join trd.cohort_member cm on cm.user_id = t.user_id');
    expect(sql).toContain('and cm.cohort_id = $1');
  });

  it('leaves avgR and profit factor null when MAE and losing trades are absent', async () => {
    const { client } = recordingClient((call) => {
      if (call.sql.includes('from trd.coach_cohort where id = $1')) {
        return [{ id: COHORT_ID, name: 'Winners' }];
      }
      if (call.sql.includes('from trd.cohort_member cm')) {
        return [{ user_id: ALICE_ID, display_name: 'Alice' }];
      }
      if (call.sql.includes('from trd.completed_trade t')) {
        return [{ user_id: ALICE_ID, net_pnl: '25.0000', mae: null, exit_timestamp: '2024-02-01T00:00:00Z' }];
      }
      return [];
    });

    const report = await getCohortReportForCoach(client, COACH_ID, COHORT_ID);
    expect(report?.members[0]).toEqual({
      userId: ALICE_ID,
      displayName: 'Alice',
      tradeCount: 1,
      winRate: '1.000000',
      expectancy: '25.000000',
      avgR: null,
      maxDrawdown: '0.000000',
      profitFactor: null,
    });
  });

  it('returns an empty report without reading trades when the cohort has no members', async () => {
    const { client, calls } = recordingClient((call) => {
      if (call.sql.includes('from trd.coach_cohort where id = $1')) {
        return [{ id: COHORT_ID, name: 'Empty' }];
      }
      return [];
    });

    const report = await getCohortReportForCoach(client, COACH_ID, COHORT_ID);
    expect(report).toEqual({
      cohortName: 'Empty',
      memberCount: 0,
      aggregateTradeCount: 0,
      aggregateWinRate: '0',
      aggregateExpectancy: '0',
      topPerformer: null,
      bottomPerformer: null,
      members: [],
      spreadExpectancy: '0',
    });
    expect(calls).toHaveLength(2);
  });
});
