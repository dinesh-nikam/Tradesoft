import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Decimal } from 'decimal.js';
import type {
  DailyAttributionSummary,
  DecimalString,
  StrategyDeploymentRecord,
  StrategyLifecycleStage,
  StrategySegment,
  TradeAttributionRecord,
} from '@tradesoft/contracts';
import {
  transitionStrategyLifecycle,
  type StrategyLifecycleEvent,
  type StrategyLifecycleSnapshot,
} from '@tradesoft/domain';
import { computeIndiaStatutoryCosts, type TradingSegment } from '@tradesoft/engines';
import { recordAudit } from '../audit.ts';

function dec(v: string): DecimalString {
  return v as DecimalString;
}

interface DeploymentRow {
  id: string;
  strategy_code: string;
  strategy_name: string;
  instrument_id: string;
  segment: string;
  stage: string;
  capital_multiplier: string;
  max_allocation_inr: string;
  expected_max_drawdown_pct: string;
  current_drawdown_pct: string;
  oos_net_sharpe: string | null;
  oos_profit_factor: string | null;
  dsr_p_value: string | null;
  oos_trades: number;
  shadow_trades: number;
  shadow_trading_days: number;
  shadow_slippage_ratio: string | null;
  signal_parity_pct: string | null;
  canary_trades: number;
  rolling_10_slippage_ratio: string | null;
  rolling_10_win_rate_pct: string | null;
  expected_win_rate_pct: string | null;
  assumed_slippage_bps: string;
  algo_id: string;
  correlation_group: string;
  last_transition_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapDeployment(r: DeploymentRow): StrategyDeploymentRecord {
  return {
    id: r.id,
    strategyCode: r.strategy_code,
    strategyName: r.strategy_name,
    instrumentId: r.instrument_id,
    segment: r.segment as StrategySegment,
    stage: r.stage as StrategyLifecycleStage,
    capitalMultiplier: dec(r.capital_multiplier),
    maxAllocationInr: dec(r.max_allocation_inr),
    expectedMaxDrawdownPct: dec(r.expected_max_drawdown_pct),
    currentDrawdownPct: dec(r.current_drawdown_pct),
    oosNetSharpe: r.oos_net_sharpe !== null ? dec(r.oos_net_sharpe) : null,
    oosProfitFactor: r.oos_profit_factor !== null ? dec(r.oos_profit_factor) : null,
    dsrPValue: r.dsr_p_value !== null ? dec(r.dsr_p_value) : null,
    oosTrades: r.oos_trades,
    shadowTrades: r.shadow_trades,
    shadowTradingDays: r.shadow_trading_days,
    shadowSlippageRatio: r.shadow_slippage_ratio !== null ? dec(r.shadow_slippage_ratio) : null,
    signalParityPct: r.signal_parity_pct !== null ? dec(r.signal_parity_pct) : null,
    canaryTrades: r.canary_trades,
    rolling10SlippageRatio: r.rolling_10_slippage_ratio !== null ? dec(r.rolling_10_slippage_ratio) : null,
    rolling10WinRatePct: r.rolling_10_win_rate_pct !== null ? dec(r.rolling_10_win_rate_pct) : null,
    assumedSlippageBps: dec(r.assumed_slippage_bps),
    algoId: r.algo_id,
    correlationGroup: r.correlation_group,
    lastTransitionReason: r.last_transition_reason,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

const DEPLOYMENT_COLS = `
  id::text, strategy_code, strategy_name, instrument_id::text, segment, stage,
  capital_multiplier::text, max_allocation_inr::text, expected_max_drawdown_pct::text,
  current_drawdown_pct::text, oos_net_sharpe::text, oos_profit_factor::text,
  dsr_p_value::text, oos_trades, shadow_trades, shadow_trading_days,
  shadow_slippage_ratio::text, signal_parity_pct::text, canary_trades,
  rolling_10_slippage_ratio::text, rolling_10_win_rate_pct::text, expected_win_rate_pct::text,
  assumed_slippage_bps::text, algo_id, correlation_group, last_transition_reason,
  created_at, updated_at
`;

export async function createStrategyDeployment(
  c: pg.ClientBase,
  input: {
    strategyCode: string;
    strategyName: string;
    instrumentId: string;
    segment: StrategySegment;
    maxAllocationInr: string;
    expectedMaxDrawdownPct: string;
    assumedSlippageBps?: string | undefined;
    algoId: string;
    correlationGroup?: string | undefined;
    oosNetSharpe?: string | null | undefined;
    oosProfitFactor?: string | null | undefined;
    dsrPValue?: string | null | undefined;
    oosTrades?: number | undefined;
    expectedWinRatePct?: string | null | undefined;
  },
  actorUserId: string | null,
): Promise<StrategyDeploymentRecord> {
  const { rows } = await c.query<DeploymentRow>(
    `insert into strat.deployment (
       strategy_code, strategy_name, instrument_id, segment, max_allocation_inr,
       expected_max_drawdown_pct, assumed_slippage_bps, algo_id, correlation_group,
       oos_net_sharpe, oos_profit_factor, dsr_p_value, oos_trades, expected_win_rate_pct, created_by
     ) values (
       $1, $2, $3::uuid, $4, $5::numeric,
       $6::numeric, $7::numeric, $8, $9,
       $10::numeric, $11::numeric, $12::numeric, $13, $14::numeric, $15::uuid
     )
     returning ${DEPLOYMENT_COLS}`,
    [
      input.strategyCode,
      input.strategyName,
      input.instrumentId,
      input.segment,
      input.maxAllocationInr,
      input.expectedMaxDrawdownPct,
      input.assumedSlippageBps ?? '5',
      input.algoId,
      input.correlationGroup ?? 'DEFAULT',
      input.oosNetSharpe ?? null,
      input.oosProfitFactor ?? null,
      input.dsrPValue ?? null,
      input.oosTrades ?? 0,
      input.expectedWinRatePct ?? null,
      actorUserId,
    ],
  );
  return mapDeployment(rows[0]!);
}

export async function listStrategyDeployments(c: pg.ClientBase): Promise<StrategyDeploymentRecord[]> {
  const { rows } = await c.query<DeploymentRow>(
    `select ${DEPLOYMENT_COLS} from strat.deployment order by updated_at desc`,
  );
  return rows.map(mapDeployment);
}

export async function getStrategyDeployment(
  c: pg.ClientBase,
  id: string,
): Promise<StrategyDeploymentRecord | null> {
  const { rows } = await c.query<DeploymentRow>(
    `select ${DEPLOYMENT_COLS} from strat.deployment where id = $1::uuid`,
    [id],
  );
  return rows[0] ? mapDeployment(rows[0]) : null;
}

export async function transitionDeploymentStage(
  c: pg.ClientBase,
  params: {
    deploymentId: string;
    event: StrategyLifecycleEvent;
    actorUserId: string | null;
    correlationId?: string | undefined;
  },
): Promise<StrategyDeploymentRecord> {
  const { rows } = await c.query<DeploymentRow>(
    `select ${DEPLOYMENT_COLS} from strat.deployment where id = $1::uuid for update`,
    [params.deploymentId],
  );
  const row = rows[0];
  if (!row) throw new Error(`Strategy deployment ${params.deploymentId} not found`);

  const snapshot: StrategyLifecycleSnapshot = {
    stage: row.stage as StrategyLifecycleStage,
    capitalMultiplier: row.capital_multiplier,
    oosNetSharpe: row.oos_net_sharpe,
    oosProfitFactor: row.oos_profit_factor,
    dsrPValue: row.dsr_p_value,
    oosTrades: row.oos_trades,
    shadowTrades: row.shadow_trades,
    shadowTradingDays: row.shadow_trading_days,
    shadowSlippageRatio: row.shadow_slippage_ratio,
    signalParityPct: row.signal_parity_pct,
    canaryTrades: row.canary_trades,
    rolling10SlippageRatio: row.rolling_10_slippage_ratio,
    rolling10WinRatePct: row.rolling_10_win_rate_pct,
    expectedWinRatePct: row.expected_win_rate_pct,
    currentDrawdownPct: row.current_drawdown_pct,
    expectedMaxDrawdownPct: row.expected_max_drawdown_pct,
    updatedAt: row.updated_at.toISOString(),
    lastTransitionReason: row.last_transition_reason,
  };

  const next = transitionStrategyLifecycle(snapshot, params.event);

  const updated = await c.query<DeploymentRow>(
    `update strat.deployment
        set stage = $2,
            capital_multiplier = $3::numeric,
            last_transition_reason = $4,
            updated_at = $5::timestamptz
      where id = $1::uuid
      returning ${DEPLOYMENT_COLS}`,
    [params.deploymentId, next.stage, next.capitalMultiplier, next.lastTransitionReason, next.updatedAt],
  );

  await c.query(
    `insert into strat.deployment_transition (
       deployment_id, from_stage, to_stage, reason, actor_user_id, metrics_snapshot
     ) values ($1::uuid, $2, $3, $4, $5::uuid, $6::jsonb)`,
    [
      params.deploymentId,
      row.stage,
      next.stage,
      params.event.reason,
      params.actorUserId,
      JSON.stringify({
        oosNetSharpe: row.oos_net_sharpe,
        oosProfitFactor: row.oos_profit_factor,
        dsrPValue: row.dsr_p_value,
        shadowTrades: row.shadow_trades,
        shadowSlippageRatio: row.shadow_slippage_ratio,
      }),
    ],
  );

  await recordAudit(c, {
    action: 'strategy.lifecycle_transition',
    entityType: 'strategy_deployment',
    entityId: params.deploymentId,
    actorType: params.actorUserId ? 'USER' : 'SYSTEM',
    actorUserId: params.actorUserId,
    before: { stage: row.stage, capitalMultiplier: row.capital_multiplier },
    after: { stage: next.stage, capitalMultiplier: next.capitalMultiplier, reason: params.event.reason },
    correlationId: params.correlationId ?? randomUUID(),
  });

  return mapDeployment(updated.rows[0]!);
}

export async function listTradeAttributions(
  c: pg.ClientBase,
  limit = 100,
  sessionDate?: string,
): Promise<TradeAttributionRecord[]> {
  const { rows } = await c.query<{
    id: string;
    session_date: string;
    strategy_code: string;
    deployment_id: string | null;
    instrument_id: string;
    symbol: string;
    segment: string;
    side: string;
    quantity: string;
    arrival_price: string;
    fill_price: string;
    exit_price: string;
    gross_alpha: string;
    implementation_shortfall: string;
    stt: string;
    exchange_txn: string;
    sebi: string;
    stamp_duty: string;
    gst: string;
    brokerage: string;
    statutory_friction: string;
    net_realized_alpha: string;
    created_at: Date;
  }>(
    `select a.id::text, a.session_date::text, a.strategy_code, a.deployment_id::text,
            a.instrument_id::text, coalesce(i.symbol, 'UNKNOWN') as symbol, a.segment, a.side,
            a.quantity::text, a.arrival_price::text, a.fill_price::text, a.exit_price::text,
            a.gross_alpha::text, a.implementation_shortfall::text, a.stt::text,
            a.exchange_txn::text, a.sebi::text, a.stamp_duty::text, a.gst::text,
            a.brokerage::text, a.statutory_friction::text, a.net_realized_alpha::text,
            a.created_at
       from exec.trade_attribution a
       left join ref.instrument i on i.id = a.instrument_id
      where ($2::date is null or a.session_date = $2::date)
      order by a.session_date desc, a.created_at desc
      limit $1`,
    [limit, sessionDate ?? null],
  );
  return rows.map((r) => ({
    id: r.id,
    sessionDate: r.session_date,
    strategyCode: r.strategy_code,
    deploymentId: r.deployment_id,
    instrumentId: r.instrument_id,
    symbol: r.symbol,
    segment: r.segment as StrategySegment,
    side: r.side as 'BUY' | 'SELL',
    quantity: dec(r.quantity),
    arrivalPrice: dec(r.arrival_price),
    fillPrice: dec(r.fill_price),
    exitPrice: dec(r.exit_price),
    grossAlpha: dec(r.gross_alpha),
    implementationShortfall: dec(r.implementation_shortfall),
    stt: dec(r.stt),
    exchangeTxn: dec(r.exchange_txn),
    sebi: dec(r.sebi),
    stampDuty: dec(r.stamp_duty),
    gst: dec(r.gst),
    brokerage: dec(r.brokerage),
    statutoryFriction: dec(r.statutory_friction),
    netRealizedAlpha: dec(r.net_realized_alpha),
    createdAt: r.created_at.toISOString(),
  }));
}

export async function listDailyAttributionSummaries(
  c: pg.ClientBase,
  limit = 30,
): Promise<DailyAttributionSummary[]> {
  const { rows } = await c.query<{
    session_date: string;
    trade_count: number;
    gross_alpha: string;
    implementation_shortfall: string;
    statutory_friction: string;
    net_realized_alpha: string;
  }>(
    `select session_date::text as session_date,
            count(*)::int as trade_count,
            coalesce(sum(gross_alpha), 0)::text as gross_alpha,
            coalesce(sum(implementation_shortfall), 0)::text as implementation_shortfall,
            coalesce(sum(statutory_friction), 0)::text as statutory_friction,
            coalesce(sum(net_realized_alpha), 0)::text as net_realized_alpha
       from exec.trade_attribution
      group by session_date
      order by session_date desc
      limit $1`,
    [limit],
  );
  return rows.map((r) => ({
    sessionDate: r.session_date,
    tradeCount: r.trade_count,
    grossAlpha: dec(r.gross_alpha),
    implementationShortfall: dec(r.implementation_shortfall),
    statutoryFriction: dec(r.statutory_friction),
    netRealizedAlpha: dec(r.net_realized_alpha),
  }));
}

/**
 * Daily post-market trade & friction attribution (15:45 IST worker job).
 * Decomposes filled orders for `sessionDate` into Gross Alpha, Implementation Shortfall,
 * 2026 Indian Statutory Friction, and Net Realized Alpha.
 */
export async function runDailyPostMarketAttribution(
  c: pg.ClientBase,
  sessionDate: string,
): Promise<{ attributedCount: number }> {
  const { rows } = await c.query<{
    order_id: string;
    strategy_code: string;
    deployment_id: string | null;
    instrument_id: string;
    segment: string;
    side: string;
    filled_quantity: string;
    arrival_price: string;
    average_fill_price: string;
    close_price: string;
  }>(
    `select o.order_id::text,
            coalesce(o.strategy_id, 'UNCLASSIFIED') as strategy_code,
            o.deployment_id::text,
            o.instrument_id::text,
            coalesce(o.segment, case when o.exchange = 'NFO' then 'NFO_FUTURES' else 'NSE_EQUITY_INTRADAY' end) as segment,
            o.side,
            o.filled_quantity::text,
            coalesce(o.arrival_price, o.average_fill_price)::text as arrival_price,
            o.average_fill_price::text,
            coalesce(
              (select b.close from md.market_bar b
                where b.instrument_id = o.instrument_id and b.timeframe = '1D' and b.session_date <= $1::date
                order by b.session_date desc limit 1),
              o.average_fill_price
            )::text as close_price
       from exec.order o
      where o.status = 'FILLED'
        and o.filled_quantity > 0
        and o.average_fill_price is not null
        and (o.updated_at at time zone 'Asia/Kolkata')::date = $1::date`,
    [sessionDate],
  );

  let attributedCount = 0;

  for (const r of rows) {
    const qty = new Decimal(r.filled_quantity);
    const arrival = new Decimal(r.arrival_price);
    const fill = new Decimal(r.average_fill_price);
    const exit = new Decimal(r.close_price);
    const dir = r.side === 'BUY' ? 1 : -1;

    // Gross Alpha: signal edge from arrival price to session close / exit price
    const grossAlpha = exit.minus(arrival).times(qty).times(dir);
    // Implementation Shortfall: adverse slippage cost from arrival to actual fill
    const implShortfall = fill.minus(arrival).times(qty).times(dir);

    const segment = r.segment as TradingSegment;
    const entryCosts = computeIndiaStatutoryCosts({
      segment,
      side: r.side as 'BUY' | 'SELL',
      notional: fill.times(qty),
    });
    const exitCosts = computeIndiaStatutoryCosts({
      segment,
      side: r.side === 'BUY' ? 'SELL' : 'BUY',
      notional: exit.times(qty),
    });

    const stt = entryCosts.stt.plus(exitCosts.stt);
    const exchangeTxn = entryCosts.exchangeTxn.plus(exitCosts.exchangeTxn);
    const sebi = entryCosts.sebi.plus(exitCosts.sebi);
    const stampDuty = entryCosts.stampDuty.plus(exitCosts.stampDuty);
    const gst = entryCosts.gst.plus(exitCosts.gst);
    const brokerage = entryCosts.brokerage.plus(exitCosts.brokerage);
    const statutoryFriction = entryCosts.total.plus(exitCosts.total);

    const netRealizedAlpha = grossAlpha.minus(implShortfall).minus(statutoryFriction);

    const inserted = await c.query(
      `insert into exec.trade_attribution (
         session_date, strategy_code, deployment_id, instrument_id, segment, side,
         quantity, arrival_price, fill_price, exit_price,
         gross_alpha, implementation_shortfall, stt, exchange_txn, sebi,
         stamp_duty, gst, brokerage, statutory_friction, net_realized_alpha, source_fill_ref
       ) values (
         $1::date, $2, $3::uuid, $4::uuid, $5, $6,
         $7::numeric, $8::numeric, $9::numeric, $10::numeric,
         $11::numeric, $12::numeric, $13::numeric, $14::numeric, $15::numeric,
         $16::numeric, $17::numeric, $18::numeric, $19::numeric, $20::numeric, $21
       )
       on conflict (source_fill_ref) where source_fill_ref is not null do nothing`,
      [
        sessionDate,
        r.strategy_code,
        r.deployment_id,
        r.instrument_id,
        segment,
        r.side,
        qty.toFixed(6),
        arrival.toFixed(6),
        fill.toFixed(6),
        exit.toFixed(6),
        grossAlpha.toFixed(4),
        implShortfall.toFixed(4),
        stt.toFixed(4),
        exchangeTxn.toFixed(4),
        sebi.toFixed(4),
        stampDuty.toFixed(4),
        gst.toFixed(4),
        brokerage.toFixed(4),
        statutoryFriction.toFixed(4),
        netRealizedAlpha.toFixed(4),
        `order:${r.order_id}:${sessionDate}`,
      ],
    );
    if ((inserted.rowCount ?? 0) > 0) attributedCount++;
  }

  return { attributedCount };
}
