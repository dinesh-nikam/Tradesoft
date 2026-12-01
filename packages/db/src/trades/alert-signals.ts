import type { ClientBase, Pool } from 'pg';
import { evaluateAlertCondition } from '@tradesoft/domain';
import { PermanentError, RetryableError, type JobDefinition } from '../jobs.ts';
import type { AlertEvent } from './alerts.ts';

// Alert-only signal evaluation: stored snapshots in, stored alert events out. Nothing here executes
// a trade, computes indicators on the request path, or reads market_bar directly.

type Queryable = ClientBase | Pool;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface EvaluateAlertSignalsOptions {
  /** Exchange-local session date; defaults to the newest stored daily snapshot. */
  asOfDate?: string;
  /** Restrict evaluation to one principal; omitted for the scheduled all-users job. */
  userId?: string;
}

export interface AlertSignalEvaluation extends AlertEvent {
  condition: string;
  value: string | null;
  threshold: string;
  sessionDate: string;
}

export interface AlertSignalResult {
  asOfDate: string | null;
  evaluated: number;
  triggered: number;
  recorded: number;
  duplicatesSkipped: number;
  events: AlertSignalEvaluation[];
}

interface RuleSnapshotRow {
  ruleId: string;
  userId: string;
  symbol: string;
  condition: string;
  threshold: string;
  sessionDate: string;
  close: string;
  prevClose: string | null;
  rsi14: string | null;
  volume: string;
  avgVolume20: string | null;
}

interface InsertedEventRow {
  id: string;
  rule_id: string;
  user_id: string;
  symbol: string;
  triggered_at: string | Date;
  payload: Record<string, unknown>;
  acknowledged: boolean;
}

function checkDate(value: string | undefined, field: string): void {
  if (value !== undefined && !DATE_PATTERN.test(value)) {
    throw new Error(`${field} must be a YYYY-MM-DD date`);
  }
}

function rowToEvaluation(row: InsertedEventRow): AlertSignalEvaluation {
  const payload = row.payload ?? {};
  return {
    id: String(row.id),
    ruleId: String(row.rule_id),
    userId: String(row.user_id),
    symbol: String(row.symbol),
    triggeredAt: new Date(row.triggered_at).toISOString(),
    payload,
    acknowledged: Boolean(row.acknowledged),
    condition: String(payload['condition'] ?? ''),
    value: typeof payload['value'] === 'string' ? payload['value'] : null,
    threshold: String(payload['threshold'] ?? ''),
    sessionDate: String(payload['sessionDate'] ?? ''),
  };
}

/**
 * Evaluates every active rule against the latest stored daily/indicator snapshot for its symbol.
 * One event per rule and session is enforced by the existing event payload (`sessionDate`), so a
 * scheduled retry or a manual re-run cannot produce duplicate signals.
 */
export async function evaluateAlertSignals(
  client: Queryable,
  options: EvaluateAlertSignalsOptions = {},
): Promise<AlertSignalResult> {
  checkDate(options.asOfDate, 'asOfDate');

  const asOf = await client.query<{ session_date: string | Date | null }>(
    `select coalesce($1::date, (select max(session_date) from md.instrument_daily_snapshot))::text as session_date`,
    [options.asOfDate ?? null],
  );
  const sessionDate = asOf.rows[0]?.session_date;
  const asOfDate =
    sessionDate === null || sessionDate === undefined ? null : String(sessionDate).slice(0, 10);
  if (asOfDate === null) {
    return { asOfDate, evaluated: 0, triggered: 0, recorded: 0, duplicatesSkipped: 0, events: [] };
  }

  const { rows } = await client.query<RuleSnapshotRow>(
    `select r.id::text as "ruleId", r.user_id::text as "userId", r.symbol, r.condition,
            r.threshold::text as threshold, d.session_date::text as "sessionDate",
            d.close::text as close, d.prev_close::text as "prevClose",
            k.rsi_14::text as "rsi14", coalesce(k.volume, d.volume)::text as volume,
            k.avg_volume_20::text as "avgVolume20"
       from trd.alert_rule r
       join lateral (
         select s.* from md.instrument_daily_snapshot s
           join ref.instrument i on i.id = s.instrument_id
          where i.symbol = r.symbol and s.session_date <= $2::date
          order by s.session_date desc, s.instrument_id
          limit 1
       ) d on true
       left join lateral (
         select k.* from an.indicator_snapshot k
          where k.instrument_id = d.instrument_id and k.timeframe = '1D' and k.session_date <= $2::date
          order by k.session_date desc
          limit 1
       ) k on true
      where r.is_active and ($1::uuid is null or r.user_id = $1::uuid)
      order by r.created_at, r.id`,
    [options.userId ?? null, asOfDate],
  );

  const result: AlertSignalResult = {
    asOfDate,
    evaluated: rows.length,
    triggered: 0,
    recorded: 0,
    duplicatesSkipped: 0,
    events: [],
  };

  for (const row of rows) {
    const evaluation = evaluateAlertCondition(row.condition, row.threshold, {
      close: row.close,
      prevClose: row.prevClose,
      rsi14: row.rsi14,
      volume: row.volume,
      avgVolume20: row.avgVolume20,
    });
    if (!evaluation.triggered) continue;
    result.triggered++;

    const payload = {
      condition: evaluation.condition,
      value: evaluation.value,
      threshold: evaluation.threshold,
      sessionDate: row.sessionDate,
      symbol: row.symbol,
    };
    const inserted = await client.query<InsertedEventRow>(
      `insert into trd.alert_event (rule_id, user_id, symbol, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (rule_id, (payload->>'sessionDate'), (payload->>'condition')) do nothing
       returning *`,
      [row.ruleId, row.userId, row.symbol, JSON.stringify(payload)],
    );
    const event = inserted.rows[0];
    if (!event) {
      result.duplicatesSkipped++;
      continue;
    }
    result.events.push(rowToEvaluation(event));
    result.recorded++;
  }
  return result;
}

// ------------------------------------------------------------------------------------- job runtime

export interface EvaluateAlertSignalsPayload {
  asOfDate?: string;
  userId?: string;
  /** Injected by ops.job_schedule; the UTC date is used when asOfDate is not pinned explicitly. */
  scheduledFor?: string;
}

export const evaluateAlertSignalsPayloadSchema = {
  parse(input: unknown): EvaluateAlertSignalsPayload {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PermanentError('Invalid alert signal payload');
    }
    const obj = input as Record<string, unknown>;
    const asOfDate = typeof obj.asOfDate === 'string' ? obj.asOfDate : undefined;
    checkDate(asOfDate, 'asOfDate');
    const scheduledFor = typeof obj.scheduledFor === 'string' ? obj.scheduledFor : undefined;
    if (scheduledFor !== undefined && Number.isNaN(Date.parse(scheduledFor))) {
      throw new PermanentError('scheduledFor must be an ISO timestamp');
    }
    const userId = typeof obj.userId === 'string' && obj.userId.length > 0 ? obj.userId : undefined;
    return {
      ...(asOfDate ? { asOfDate } : {}),
      ...(userId ? { userId } : {}),
      ...(scheduledFor ? { scheduledFor } : {}),
    };
  },
};

function payloadDate(payload: EvaluateAlertSignalsPayload): string | undefined {
  return payload.asOfDate ?? payload.scheduledFor?.slice(0, 10);
}

export function evaluateAlertSignalsJob(): JobDefinition<EvaluateAlertSignalsPayload> {
  return {
    type: 'alerts.evaluate_signals',
    payloadVersion: 1,
    payloadSchema: evaluateAlertSignalsPayloadSchema,
    queue: 'maintenance',
    maxAttempts: 3,
    baseDelayMs: 30_000,
    maxDelayMs: 600_000,
    idempotencyKey: (p) => `alerts:evaluate:${payloadDate(p) ?? 'latest'}:${p.userId ?? 'all'}`,
    handle: async (p, ctx) => {
      try {
        const asOfDate = payloadDate(p);
        const result = await evaluateAlertSignals(ctx.client, {
          ...(asOfDate ? { asOfDate } : {}),
          ...(p.userId ? { userId: p.userId } : {}),
        });
        ctx.log.info(
          {
            asOfDate: result.asOfDate,
            evaluated: result.evaluated,
            triggered: result.triggered,
            recorded: result.recorded,
            duplicatesSkipped: result.duplicatesSkipped,
          },
          'alert signals evaluated',
        );
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };
}
