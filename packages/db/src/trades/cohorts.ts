import type { PoolClient } from 'pg';
import { Decimal } from '@tradesoft/engines';
import { computeCohortReport, type CohortReport, type MemberPerformance } from '@tradesoft/domain';

export interface Cohort {
  id: string;
  coachUserId: string;
  name: string;
  description: string | null;
  createdAt: string;
}

export interface CohortMember {
  cohortId: string;
  userId: string;
  joinedAt: string;
}

interface CohortInput {
  name: string;
  description?: string | null | undefined;
}

interface CohortRow {
  id: string;
  coach_user_id: string;
  name: string;
  description: string | null;
  created_at: string | Date;
}

interface CohortMemberRow {
  cohort_id: string;
  user_id: string;
  joined_at: string | Date;
}

interface CohortTradeRow {
  user_id: string;
  net_pnl: string;
  mae: string | null;
  exit_timestamp: string | Date;
}

interface TradeStat {
  netPnl: string;
  mae: string | null;
  exitTimestamp: string;
}

function D(value: string | null | undefined): Decimal {
  return new Decimal(value ?? '0');
}

function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, value) => acc.plus(value), new Decimal(0));
}

function fixed(value: Decimal): string {
  return value.toFixed(6);
}

function fixedOrNull(value: Decimal | null): string | null {
  return value === null ? null : fixed(value);
}

function isoString(value: string | Date): string {
  return new Date(value).toISOString();
}

function toCohort(row: CohortRow): Cohort {
  return {
    id: String(row.id),
    coachUserId: String(row.coach_user_id),
    name: String(row.name),
    description: row.description != null ? String(row.description) : null,
    createdAt: isoString(row.created_at),
  };
}

function toCohortMember(row: CohortMemberRow): CohortMember {
  return {
    cohortId: String(row.cohort_id),
    userId: String(row.user_id),
    joinedAt: isoString(row.joined_at),
  };
}

function memberPerformance(userId: string, displayName: string, trades: TradeStat[]): MemberPerformance {
  const tradeCount = trades.length;
  const pnls = trades.map((trade) => D(trade.netPnl));
  const wins = pnls.filter((pnl) => pnl.gt(0));
  const losses = pnls.filter((pnl) => pnl.lt(0));
  const grossProfit = sum(wins);
  const grossLoss = sum(losses.map((pnl) => pnl.abs()));

  const rMultiples: Decimal[] = [];
  for (const trade of trades) {
    const risk = D(trade.mae).abs();
    if (trade.mae != null && risk.gt(0)) rMultiples.push(D(trade.netPnl).div(risk));
  }

  let peak = new Decimal(0);
  let cumulative = new Decimal(0);
  let maxDrawdown = new Decimal(0);
  const chronological = [...trades].sort((a, b) => {
    if (a.exitTimestamp < b.exitTimestamp) return -1;
    if (a.exitTimestamp > b.exitTimestamp) return 1;
    return 0;
  });
  for (const trade of chronological) {
    cumulative = cumulative.plus(D(trade.netPnl));
    if (cumulative.gt(peak)) peak = cumulative;
    const drawdown = peak.minus(cumulative);
    if (drawdown.gt(maxDrawdown)) maxDrawdown = drawdown;
  }

  return {
    userId,
    displayName,
    tradeCount,
    winRate: fixed(tradeCount > 0 ? new Decimal(wins.length).div(tradeCount) : new Decimal(0)),
    expectancy: fixed(tradeCount > 0 ? sum(pnls).div(tradeCount) : new Decimal(0)),
    avgR: fixedOrNull(rMultiples.length > 0 ? sum(rMultiples).div(rMultiples.length) : null),
    maxDrawdown: fixed(maxDrawdown),
    profitFactor: fixedOrNull(grossLoss.gt(0) ? grossProfit.div(grossLoss) : null),
  };
}

export async function createCohort(
  client: PoolClient,
  coachUserId: string,
  input: CohortInput,
): Promise<Cohort> {
  const { rows } = await client.query<CohortRow>(
    `insert into trd.coach_cohort (coach_user_id, name, description)
     values ($1, $2, $3) returning *`,
    [coachUserId, input.name, input.description ?? null],
  );
  return toCohort(rows[0]!);
}

export async function listCohortsForCoach(client: PoolClient, coachUserId: string): Promise<Cohort[]> {
  const { rows } = await client.query<CohortRow>(
    `select id, coach_user_id, name, description, created_at
       from trd.coach_cohort where coach_user_id = $1
      order by created_at desc`,
    [coachUserId],
  );
  return rows.map(toCohort);
}

export async function addCohortMember(
  client: PoolClient,
  coachUserId: string,
  cohortId: string,
  memberUserId: string,
): Promise<CohortMember | null> {
  const { rows } = await client.query<CohortMemberRow>(
    `insert into trd.cohort_member (cohort_id, user_id)
     select c.id, $3
       from trd.coach_cohort c where c.id = $1 and c.coach_user_id = $2
     on conflict (cohort_id, user_id) do nothing
     returning cohort_id, user_id, joined_at`,
    [cohortId, coachUserId, memberUserId],
  );
  return rows.length === 0 ? null : toCohortMember(rows[0]!);
}

export async function getCohortReportForCoach(
  client: PoolClient,
  coachUserId: string,
  cohortId: string,
): Promise<CohortReport | null> {
  const owned = await client.query<{ id: string; name: string }>(
    `select id, name from trd.coach_cohort where id = $1 and coach_user_id = $2`,
    [cohortId, coachUserId],
  );
  const cohort = owned.rows[0];
  if (!cohort) return null;
  const cohortName = String(cohort.name);

  const memberRows = await client.query<{ user_id: string; display_name: string }>(
    `select cm.user_id, u.display_name
       from trd.cohort_member cm join iam.app_user u on u.id = cm.user_id
      where cm.cohort_id = $1
      order by cm.joined_at, cm.user_id`,
    [cohortId],
  );
  const members = memberRows.rows.map((row) => ({
    userId: String(row.user_id),
    displayName: String(row.display_name),
  }));
  if (members.length === 0) return computeCohortReport(cohortName, []);

  const tradeRows = await client.query<CohortTradeRow>(
    `select t.user_id, t.net_pnl, t.mae, t.exit_timestamp
       from trd.completed_trade t join trd.cohort_member cm on cm.user_id = t.user_id and cm.cohort_id = $1
      order by t.user_id, t.exit_timestamp, t.id`,
    [cohortId],
  );
  const tradesByUser = new Map<string, TradeStat[]>();
  for (const row of tradeRows.rows) {
    const userId = String(row.user_id);
    const trade: TradeStat = {
      netPnl: String(row.net_pnl),
      mae: row.mae != null ? String(row.mae) : null,
      exitTimestamp: isoString(row.exit_timestamp),
    };
    const trades = tradesByUser.get(userId) ?? [];
    trades.push(trade);
    tradesByUser.set(userId, trades);
  }

  return computeCohortReport(
    cohortName,
    members.map((member) =>
      memberPerformance(member.userId, member.displayName, tradesByUser.get(member.userId) ?? []),
    ),
  );
}
