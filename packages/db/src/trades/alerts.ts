import type { PoolClient } from 'pg';

export interface AlertRule {
  id: string;
  userId: string;
  symbol: string;
  condition: string;
  threshold: string;
  isActive: boolean;
  createdAt: string;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  userId: string;
  symbol: string;
  triggeredAt: string;
  payload: Record<string, unknown>;
  acknowledged: boolean;
}

export async function createAlertRule(
  client: PoolClient,
  userId: string,
  symbol: string,
  condition: string,
  threshold: string,
): Promise<AlertRule> {
  const { rows } = await client.query(
    `insert into trd.alert_rule (user_id, symbol, condition, threshold)
     values ($1,$2,$3,$4) returning *`,
    [userId, symbol, condition, threshold],
  );
  return rowToRule(rows[0]);
}

export async function listAlertRules(client: PoolClient, userId: string): Promise<AlertRule[]> {
  const { rows } = await client.query(
    `select * from trd.alert_rule where user_id = $1 order by created_at desc`,
    [userId],
  );
  return rows.map(rowToRule);
}

export async function deleteAlertRule(client: PoolClient, userId: string, id: string): Promise<boolean> {
  const { rowCount } = await client.query(`delete from trd.alert_rule where id = $1 and user_id = $2`, [
    id,
    userId,
  ]);
  return (rowCount ?? 0) > 0;
}

export async function listAlertEvents(client: PoolClient, userId: string): Promise<AlertEvent[]> {
  const { rows } = await client.query(
    `select * from trd.alert_event where user_id = $1 order by triggered_at desc limit 100`,
    [userId],
  );
  return rows.map(rowToEvent);
}

export async function recordAlertEvent(
  client: PoolClient,
  ruleId: string,
  userId: string,
  symbol: string,
  payload: Record<string, unknown>,
): Promise<AlertEvent> {
  const { rows } = await client.query(
    `insert into trd.alert_event (rule_id, user_id, symbol, payload) values ($1,$2,$3,$4) returning *`,
    [ruleId, userId, symbol, JSON.stringify(payload)],
  );
  return rowToEvent(rows[0]);
}

function rowToRule(r: Record<string, unknown>): AlertRule {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    symbol: String(r.symbol),
    condition: String(r.condition),
    threshold: String(r.threshold),
    isActive: Boolean(r.is_active),
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

function rowToEvent(r: Record<string, unknown>): AlertEvent {
  return {
    id: String(r.id),
    ruleId: String(r.rule_id),
    userId: String(r.user_id),
    symbol: String(r.symbol),
    triggeredAt: new Date(String(r.triggered_at)).toISOString(),
    payload: (r.payload as Record<string, unknown>) ?? {},
    acknowledged: Boolean(r.acknowledged),
  };
}
