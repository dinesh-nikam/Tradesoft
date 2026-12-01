import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  runBacktest,
  type BacktestBar,
  type CostConfig,
  type EntryRule,
  type ExitRule,
  type StrategySpec,
} from '@tradesoft/engines';
import { expandGrid } from '@tradesoft/engines';
import { createBacktestSweepSchema } from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';
import { Decimal } from 'decimal.js';

export interface BacktestStrategyDto {
  id: string;
  code: string;
  name: string;
  description: string;
  spec: StrategySpec;
  specVersion: number;
  ownerUserId: string | null;
  isShared: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateStrategyInput {
  code: string;
  name: string;
  description: string;
  spec: StrategySpec;
  isShared: boolean;
}

export interface ExecuteBacktestInput {
  strategyId?: string | undefined;
  strategy?: StrategySpec | undefined;
  instrumentId: string;
  timeframe: string;
  from: string;
  to: string;
  initialCapital: string;
  positionSizePct?: string | undefined;
  /** Only the named cost fields supplied; each value is a decimal string. */
  costs?: Record<string, string> | undefined;
  allowShort?: boolean | undefined;
  executionDelayBars?: number | undefined;
  idempotencyKey?: string | undefined;
}

const fixed = (value: string | number, scale: number) => Number(value).toFixed(scale);

export async function listBacktestStrategies(
  c: pg.ClientBase,
  userId: string | null,
): Promise<BacktestStrategyDto[]> {
  const { rows } = await c.query<{
    id: string;
    code: string;
    name: string;
    description: string;
    spec: StrategySpec;
    specVersion: number;
    ownerUserId: string | null;
    isShared: boolean;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `select id::text as id, code, name, description, spec, spec_version as "specVersion",
            owner_user_id::text as "ownerUserId", is_shared as "isShared",
            created_at as "createdAt", updated_at as "updatedAt"
       from bt.strategy
      where owner_user_id is null or owner_user_id = $1::uuid or is_shared = true
      order by (owner_user_id is null) desc, code asc`,
    [userId],
  );
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function createBacktestStrategy(
  c: pg.ClientBase,
  input: CreateStrategyInput,
  userId: string,
): Promise<BacktestStrategyDto> {
  // A strategy spec is validated by the API contract; the engine re-validates on execution.
  const { rows } = await c.query<{
    id: string;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `insert into bt.strategy (code, name, description, spec, owner_user_id, is_shared)
     values ($1, $2, $3, $4::jsonb, $5, $6)
     on conflict (owner_user_id, code) where owner_user_id is not null do nothing
     returning id::text as id, created_at as "createdAt", updated_at as "updatedAt"`,
    [input.code, input.name, input.description, JSON.stringify(input.spec), userId, input.isShared],
  );
  const row = rows[0];
  if (!row) {
    throw new DomainError('VALIDATION_FAILED', `A strategy with code ${input.code} already exists`);
  }
  return {
    id: row.id,
    code: input.code,
    name: input.name,
    description: input.description,
    spec: input.spec,
    specVersion: 1,
    ownerUserId: userId,
    isShared: input.isShared,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getBacktestStrategy(
  c: pg.ClientBase,
  id: string,
  userId: string | null,
): Promise<BacktestStrategyDto> {
  const { rows } = await c.query<{
    id: string;
    code: string;
    name: string;
    description: string;
    spec: StrategySpec;
    specVersion: number;
    ownerUserId: string | null;
    isShared: boolean;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `select id::text as id, code, name, description, spec, spec_version as "specVersion",
            owner_user_id::text as "ownerUserId", is_shared as "isShared",
            created_at as "createdAt", updated_at as "updatedAt"
       from bt.strategy
      where id = $1
        and (owner_user_id is null or owner_user_id = $2::uuid or is_shared = true)`,
    [id, userId],
  );
  const r = rows[0];
  if (!r) throw new DomainError('RESOURCE_NOT_FOUND', 'No such backtest strategy');
  return { ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
}

interface InstrumentRow {
  id: string;
  symbol: string;
  name: string;
  exchangeCode: string;
}

async function loadBars(
  c: pg.ClientBase,
  instrumentId: string,
  timeframe: string,
  from: string,
  to: string,
): Promise<BacktestBar[]> {
  const { rows } = await c.query<{
    bucketStart: Date;
    sessionDate: string;
    open: string;
    high: string;
    low: string;
    close: string;
    isPartial: boolean;
    qualityStatus: string;
  }>(
    `select bucket_start as "bucketStart",
            session_date::text as "sessionDate",
            open::text as open, high::text as high, low::text as low, close::text as close,
            is_partial as "isPartial", quality_status as "qualityStatus"
       from md.market_bar
      where instrument_id = $1
        and timeframe = $2
        and session_date between $3::date and $4::date
      order by bucket_start asc`,
    [instrumentId, timeframe, from, to],
  );
  return rows.map((r) => ({
    bucketStart: r.bucketStart,
    sessionDate: r.sessionDate,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    isPartial: r.isPartial,
    qualityStatus: r.qualityStatus,
  }));
}

/**
 * Executes a backtest over stored canonical bars and persists the run, trades and equity curve.
 * The caller supplies the transaction client (05 §7.4: one transaction per API mutation).
 */
export async function executeBacktestRun(
  c: pg.ClientBase,
  input: ExecuteBacktestInput,
  userId: string | null,
): Promise<{ runId: string; reused: boolean }> {
  let strategyId: string | null = null;
  let spec: StrategySpec;

  if (input.strategyId) {
    const saved = await getBacktestStrategy(c, input.strategyId, userId);
    strategyId = saved.id;
    spec = saved.spec;
  } else if (input.strategy) {
    spec = input.strategy;
  } else {
    throw new DomainError('VALIDATION_FAILED', 'A saved strategy id or an inline strategy is required');
  }

  const idempotencyKey =
    input.idempotencyKey ??
    createHash('sha256')
      .update(
        JSON.stringify({
          strategy: spec,
          instrumentId: input.instrumentId,
          timeframe: input.timeframe,
          from: input.from,
          to: input.to,
          initialCapital: input.initialCapital,
          positionSizePct: input.positionSizePct ?? null,
          costs: input.costs ?? null,
          allowShort: input.allowShort ?? false,
          executionDelayBars: input.executionDelayBars ?? 1,
          user: userId,
        }),
      )
      .digest('hex');

  const existing = await c.query<{ id: string; status: string }>(
    `select id::text as id, status from bt.run where idempotency_key = $1`,
    [idempotencyKey],
  );
  if (existing.rows[0]) return { runId: existing.rows[0].id, reused: true };

  const instrument = await c.query<InstrumentRow>(
    `select i.id::text as id, i.symbol, i.name, e.code as "exchangeCode"
       from ref.instrument i join ref.exchange e on e.id = i.exchange_id
      where i.id = $1`,
    [input.instrumentId],
  );
  const inst = instrument.rows[0];
  if (!inst) throw new DomainError('RESOURCE_NOT_FOUND', 'No such instrument');

  const { rows: inserted } = await c.query<{ id: string }>(
    `insert into bt.run
       (strategy_id, strategy_code, strategy_spec, instrument_id, timeframe, from_date, to_date,
        config, engine_version, status, initial_capital, requested_by, idempotency_key, started_at)
     values ($1::uuid, $2, $3::jsonb, $4, $5, $6::date, $7::date, $8::jsonb, 'backtest/v1',
             'RUNNING', $9, $10::uuid, $11, now())
     returning id::text as id`,
    [
      strategyId,
      spec.code,
      JSON.stringify(spec),
      input.instrumentId,
      input.timeframe,
      input.from,
      input.to,
      JSON.stringify({
        initialCapital: input.initialCapital,
        positionSizePct: input.positionSizePct ?? '100',
        costs: input.costs ?? null,
        allowShort: input.allowShort ?? false,
        executionDelayBars: input.executionDelayBars ?? 1,
      }),
      input.initialCapital,
      userId,
      idempotencyKey,
    ],
  );
  const runId = inserted[0]!.id;

  try {
    const bars = await loadBars(c, input.instrumentId, input.timeframe, input.from, input.to);
    if (bars.length === 0) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `No stored ${input.timeframe} bars for ${inst.symbol} between ${input.from} and ${input.to}`,
      );
    }

    const costOverride = input.costs
      ? (Object.fromEntries(
          Object.entries(input.costs).filter(([, v]) => typeof v === 'string'),
        ) as unknown as Partial<CostConfig>)
      : undefined;
    const result = runBacktest(bars, {
      strategy: spec,
      initialCapital: input.initialCapital,
      positionSizePct: input.positionSizePct ?? '100',
      ...(costOverride ? { costs: costOverride } : {}),
      executionDelayBars: input.executionDelayBars ?? 1,
      allowShort: input.allowShort ?? false,
    });

    for (const t of result.trades) {
      await c.query(
        `insert into bt.trade
           (run_id, seq, side, entry_bucket, entry_session_date, entry_price, entry_index,
            exit_bucket, exit_session_date, exit_price, exit_index, quantity, gross_pnl, costs,
            net_pnl, return_pct, holding_bars, entry_reason, exit_reason)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          runId,
          t.seq,
          t.side,
          t.entryBucketStart.toISOString(),
          t.entrySessionDate,
          t.entryPrice.toFixed(4),
          t.entryIndex,
          t.exitBucketStart.toISOString(),
          t.exitSessionDate,
          t.exitPrice.toFixed(4),
          t.exitIndex,
          t.quantity.toFixed(4),
          t.grossPnl.toFixed(4),
          t.costs.toFixed(4),
          t.netPnl.toFixed(4),
          t.returnPct.toFixed(4),
          t.holdingBars,
          t.entryReason,
          t.exitReason,
        ],
      );
    }

    // The equity curve is capped so a pathological date range cannot exhaust the transaction.
    const maxPoints = 20_000;
    const points =
      result.equityCurve.length > maxPoints
        ? result.equityCurve.filter((_, i) => i % Math.ceil(result.equityCurve.length / maxPoints) === 0)
        : result.equityCurve;
    let seq = 0;
    for (const p of points) {
      seq++;
      await c.query(
        `insert into bt.equity_point (run_id, seq, bucket_start, equity, cash, position_value, in_market)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [
          runId,
          seq,
          p.bucketStart.toISOString(),
          p.equity.toFixed(4),
          p.cash.toFixed(4),
          p.positionValue.toFixed(4),
          p.inMarket,
        ],
      );
    }

    await c.query(
      `update bt.run
          set status = 'COMPLETED',
              final_equity = $2,
              metrics = $3::jsonb,
              completed_at = now()
        where id = $1`,
      [
        runId,
        result.finalEquity.toFixed(4),
        JSON.stringify(result.metrics, (_k, v) =>
          typeof v === 'object' && v !== null && typeof (v as { toFixed?: unknown }).toFixed === 'function'
            ? (v as { toString(): string }).toString()
            : v,
        ),
      ],
    );

    return { runId, reused: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await c.query(
      `update bt.run set status = 'FAILED', error = $2::jsonb, completed_at = now() where id = $1`,
      [runId, JSON.stringify({ code: 'BACKTEST_FAILED', message })],
    );
    throw error;
  }
}

/** Decimal metric values are stored as strings; integer counts and nulls keep their JSON type. */
const metricsJson = (m: Record<string, unknown> | null) =>
  m === null
    ? null
    : Object.fromEntries(
        Object.entries(m).map(([k, v]) => [k, v === null || typeof v === 'number' ? v : String(v)]),
      );

export async function getBacktestRun(c: pg.ClientBase, runId: string) {
  const { rows } = await c.query<{
    id: string;
    strategyId: string | null;
    strategyCode: string;
    strategySpec: StrategySpec;
    instrumentId: string;
    symbol: string;
    name: string;
    exchangeCode: string;
    timeframe: string;
    fromDate: string;
    toDate: string;
    status: string;
    engineVersion: string;
    initialCapital: string;
    finalEquity: string | null;
    metrics: Record<string, unknown> | null;
    error: unknown;
    requestedBy: string | null;
    createdAt: Date;
    startedAt: Date | null;
    completedAt: Date | null;
    config: { executionDelayBars?: number };
  }>(
    `select r.id::text as id,
            r.strategy_id::text as "strategyId",
            r.strategy_code as "strategyCode",
            r.strategy_spec as "strategySpec",
            r.instrument_id::text as "instrumentId",
            i.symbol, i.name, e.code as "exchangeCode",
            r.timeframe,
            r.from_date::text as "fromDate",
            r.to_date::text as "toDate",
            r.status, r.engine_version as "engineVersion",
            r.initial_capital::text as "initialCapital",
            r.final_equity::text as "finalEquity",
            r.metrics, r.error, r.requested_by::text as "requestedBy",
            r.created_at as "createdAt", r.started_at as "startedAt", r.completed_at as "completedAt",
            r.config
       from bt.run r
       join ref.instrument i on i.id = r.instrument_id
       join ref.exchange e on e.id = i.exchange_id
      where r.id = $1`,
    [runId],
  );
  const r = rows[0];
  if (!r) throw new DomainError('RESOURCE_NOT_FOUND', 'No such backtest run');

  return {
    id: r.id,
    strategyId: r.strategyId,
    strategyCode: r.strategyCode,
    strategySpec: r.strategySpec,
    instrument: { id: r.instrumentId, symbol: r.symbol, name: r.name, exchangeCode: r.exchangeCode },
    timeframe: r.timeframe,
    from: r.fromDate,
    to: r.toDate,
    status: r.status,
    engineVersion: r.engineVersion,
    initialCapital: fixed(r.initialCapital, 4),
    finalEquity: r.finalEquity === null ? null : fixed(r.finalEquity, 4),
    metrics: metricsJson(r.metrics),
    error: r.error,
    requestedBy: r.requestedBy,
    createdAt: r.createdAt.toISOString(),
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    completedAt: r.completedAt ? r.completedAt.toISOString() : null,
    config: r.config,
  };
}

export async function getBacktestTrades(c: pg.ClientBase, runId: string) {
  const { rows } = await c.query<{
    seq: number;
    side: string;
    entryBucket: Date;
    entrySessionDate: string;
    entryPrice: string;
    exitBucket: Date;
    exitSessionDate: string;
    exitPrice: string;
    quantity: string;
    grossPnl: string;
    costs: string;
    netPnl: string;
    returnPct: string;
    holdingBars: number;
    entryReason: string;
    exitReason: string;
  }>(
    `select seq, side,
            entry_bucket as "entryBucket", entry_session_date::text as "entrySessionDate",
            entry_price::text as "entryPrice",
            exit_bucket as "exitBucket", exit_session_date::text as "exitSessionDate",
            exit_price::text as "exitPrice", quantity::text as quantity,
            gross_pnl::text as "grossPnl", costs::text as costs, net_pnl::text as "netPnl",
            return_pct::text as "returnPct", holding_bars as "holdingBars",
            entry_reason as "entryReason", exit_reason as "exitReason"
       from bt.trade where run_id = $1 order by seq asc`,
    [runId],
  );
  return rows.map((t) => ({
    seq: t.seq,
    side: t.side,
    entryBucketStart: t.entryBucket.toISOString(),
    entrySessionDate: t.entrySessionDate,
    entryPrice: fixed(t.entryPrice, 4),
    exitBucketStart: t.exitBucket.toISOString(),
    exitSessionDate: t.exitSessionDate,
    exitPrice: fixed(t.exitPrice, 4),
    quantity: fixed(t.quantity, 4),
    grossPnl: fixed(t.grossPnl, 4),
    costs: fixed(t.costs, 4),
    netPnl: fixed(t.netPnl, 4),
    returnPct: fixed(t.returnPct, 4),
    holdingBars: t.holdingBars,
    entryReason: t.entryReason,
    exitReason: t.exitReason,
  }));
}

export async function getBacktestEquity(c: pg.ClientBase, runId: string) {
  const { rows } = await c.query<{
    seq: number;
    bucketStart: Date;
    equity: string;
    cash: string;
    positionValue: string;
    inMarket: boolean;
  }>(
    `select seq, bucket_start as "bucketStart", equity::text as equity, cash::text as cash,
            position_value::text as "positionValue", in_market as "inMarket"
       from bt.equity_point where run_id = $1 order by seq asc`,
    [runId],
  );
  return rows.map((p) => ({
    seq: p.seq,
    bucketStart: p.bucketStart.toISOString(),
    equity: fixed(p.equity, 4),
    cash: fixed(p.cash, 4),
    positionValue: fixed(p.positionValue, 4),
    inMarket: p.inMarket,
  }));
}

export async function listBacktestRuns(c: pg.ClientBase, limit: number, offset: number) {
  const { rows } = await c.query<{
    id: string;
    strategyCode: string;
    symbol: string;
    timeframe: string;
    status: string;
    fromDate: string;
    toDate: string;
    totalReturnPct: string | null;
    maxDrawdownPct: string | null;
    tradeCount: number | null;
    createdAt: Date;
  }>(
    `select r.id::text as id, r.strategy_code as "strategyCode", i.symbol, r.timeframe, r.status,
            r.from_date::text as "fromDate", r.to_date::text as "toDate",
            (r.metrics->>'totalReturnPct') as "totalReturnPct",
            (r.metrics->>'maxDrawdownPct') as "maxDrawdownPct",
            nullif(r.metrics->>'tradeCount','')::int as "tradeCount",
            r.created_at as "createdAt"
       from bt.run r
       join ref.instrument i on i.id = r.instrument_id
      order by r.created_at desc, r.id desc
      limit $1 offset $2`,
    [limit, offset],
  );
  return rows.map((r) => ({
    ...r,
    from: r.fromDate,
    to: r.toDate,
    createdAt: r.createdAt.toISOString(),
  }));
}

export type { EntryRule, ExitRule };

// ---------------------------------------------------------------------------
// Backtest sweep (K-3)
// ---------------------------------------------------------------------------

export interface CreateBacktestSweepInput {
  strategyId: string | null;
  strategy: unknown;
  instrumentId: string;
  timeframe: string;
  from: string;
  to: string;
  initialCapital: string;
  positionSizePct?: string;
  costs?: Record<string, string>;
  allowShort: boolean;
  executionDelayBars: number;
  dimensions: Array<{ name: string; path: string; start: string; end: string; step: string }>;
  maxCombinations: number;
}

export interface BacktestSweepDto {
  id: string;
  strategyCode: string;
  instrumentId: string;
  symbol: string;
  timeframe: string;
  fromDate: string;
  toDate: string;
  status: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  cancelledRuns: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export async function createBacktestSweep(
  c: pg.ClientBase,
  input: CreateBacktestSweepInput,
  userId: string | null,
  idempotencyKey: string | undefined,
): Promise<{ sweepId: string; reused: boolean }> {
  const grid = expandGrid(input.dimensions, input.maxCombinations);
  if (!grid) {
    throw new DomainError('VALIDATION_FAILED', 'Sweep grid exceeds maxCombinations or has invalid dimensions');
  }
  const totalRuns = grid.length;

  const key = idempotencyKey ?? createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const fingerprintKey = `sweep:${userId ?? 'anonymous'}:${key}`;

  const { rows } = await c.query<{ id: string }>(
    `insert into bt.sweep (
      strategy_id, strategy_code, strategy_spec, instrument_id, timeframe,
      from_date, to_date, initial_capital, position_size_pct, costs,
      allow_short, execution_delay_bars, dimensions, max_combinations,
      total_runs, status, idempotency_key, request_fingerprint, requested_by
    ) values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12,
      $13::jsonb, $14, $15, 'QUEUED', $16, $17, $18)
    on conflict (idempotency_key) where idempotency_key is not null do nothing
    returning id::text as id`,
    [
      input.strategyId ?? null,
      typeof input.strategy === 'object' && input.strategy !== null && 'code' in input.strategy
        ? String((input.strategy as { code: unknown }).code)
        : input.strategyId ?? 'unsaved',
      JSON.stringify(input.strategy),
      input.instrumentId,
      input.timeframe,
      input.from,
      input.to,
      input.initialCapital,
      input.positionSizePct ?? null,
      input.costs ? JSON.stringify(input.costs) : '{}',
      input.allowShort,
      input.executionDelayBars,
      JSON.stringify(input.dimensions),
      input.maxCombinations,
      totalRuns,
      fingerprintKey,
      fingerprintKey,
      userId,
    ],
  );

  if (rows.length > 0) {
    // Enqueue the sweep coordinator job.
    await c.query(
      `insert into ops.job (job_type, payload, payload_version, queue, max_attempts,
                             idempotency_key, correlation_id, priority, run_after)
       values ($1, $2::jsonb, 1, 'analytics', 3, $3, $4::uuid, 100, now())
       on conflict (idempotency_key) do nothing`,
      [
        'backtest.sweep',
        JSON.stringify({ sweepId: rows[0].id, userId, ...input }),
        `backtest.sweep:${rows[0].id}`,
        randomUUID(),
      ],
    );
    return { sweepId: rows[0].id, reused: false };
  }

  // Idempotent replay: return the existing sweep id.
  const existing = await c.query<{ id: string }>('select id::text as id from bt.sweep where idempotency_key = $1', [
    fingerprintKey,
  ]);
  return { sweepId: existing.rows[0]!.id, reused: true };
}

export async function getBacktestSweep(c: pg.ClientBase, sweepId: string): Promise<BacktestSweepDto | null> {
  const { rows } = await c.query<{
    id: string;
    strategy_code: string;
    instrument_id: string;
    symbol: string;
    timeframe: string;
    from_date: Date;
    to_date: Date;
    status: string;
    total_runs: number;
    completed_runs: number;
    failed_runs: number;
    cancelled_runs: number;
    created_at: Date;
    started_at: Date | null;
    completed_at: Date | null;
  }>(
    `select s.id::text as id, s.strategy_code, s.instrument_id::text as instrument_id,
            i.symbol, s.timeframe, s.from_date::text as from_date, s.to_date::text as to_date,
            s.status, s.total_runs, s.completed_runs, s.failed_runs, s.cancelled_runs,
            s.created_at, s.started_at, s.completed_at
       from bt.sweep s
       join ref.instrument i on i.id = s.instrument_id
      where s.id = $1`,
    [sweepId],
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    id: r.id,
    strategyCode: r.strategy_code,
    instrumentId: r.instrument_id,
    symbol: r.symbol,
    timeframe: r.timeframe,
    fromDate: r.from_date,
    toDate: r.to_date,
    status: r.status,
    totalRuns: r.total_runs,
    completedRuns: r.completed_runs,
    failedRuns: r.failed_runs,
    cancelledRuns: r.cancelled_runs,
    createdAt: r.created_at.toISOString(),
    startedAt: r.started_at?.toISOString() ?? null,
    completedAt: r.completed_at?.toISOString() ?? null,
  };
}

export async function cancelBacktestSweep(c: pg.ClientBase, sweepId: string): Promise<void> {
  await c.query(
    `update bt.sweep set status = 'CANCELLED', completed_at = now()
     where id = $1 and status in ('QUEUED', 'RUNNING')`,
    [sweepId],
  );
}

