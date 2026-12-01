import { createHash } from 'node:crypto';
import type pg from 'pg';
import {
  DomainError,
  capConfidence,
  deriveConfidence,
  planResearch,
  runResearchAgent,
  synthesizeResearch,
  type ConfidenceDecision,
  type Finding,
  type ResearchAgentCode,
  type ResearchFacts,
} from '@tradesoft/domain';
import { RESEARCH_VERSION } from '@tradesoft/engines';
import { getDashboardFreshness } from '../analytics/dashboard.ts';
import { getSectorPerformance } from '../analytics/breadth.ts';

export interface ExecuteResearchInput {
  question: string;
  agents?: ResearchAgentCode[] | undefined;
  asOf?: string | undefined;
  groupCode?: string | undefined;
  instrumentIds?: string[] | undefined;
  baseInstrumentId?: string | undefined;
  idempotencyKey?: string | undefined;
}

export const RESEARCH_AGENT_REGISTRY: {
  code: ResearchAgentCode;
  label: string;
  description: string;
  tool: string;
  requiresPermission: string;
}[] = [
  {
    code: 'MARKET',
    label: 'Market Research',
    description: 'Index performance, market direction and aggregate breadth from stored snapshots.',
    tool: 'dashboard.summary + breadth.latest',
    requiresPermission: 'dashboard:read',
  },
  {
    code: 'SECTOR',
    label: 'Sector Analysis',
    description: 'Sector strength ranking, advance/decline and breadth comparison.',
    tool: 'sectors.performance',
    requiresPermission: 'sector:read',
  },
  {
    code: 'TECHNICAL',
    label: 'Technical Analysis',
    description: 'Stored SMA/EMA state, RSI, ADX, DMI and Renko direction per instrument.',
    tool: 'indicator_snapshot + renko_brick',
    requiresPermission: 'chart:read',
  },
  {
    code: 'SCANNER',
    label: 'Scanner Research',
    description: 'Completed scanner runs and the instruments they matched.',
    tool: 'scanner.runs',
    requiresPermission: 'scanner:read',
  },
  {
    code: 'RELATIVE_STRENGTH',
    label: 'Relative Strength',
    description: 'Leaders and laggards from stored RS matrix snapshots.',
    tool: 'rs.matrix',
    requiresPermission: 'rs:read',
  },
  {
    code: 'BACKTEST',
    label: 'Backtesting',
    description: 'Completed backtests with their drawdown, return and sample size.',
    tool: 'bt.run',
    requiresPermission: 'backtest:read',
  },
  {
    code: 'DATA_QUALITY',
    label: 'Data Quality',
    description: 'Exchange freshness, failed jobs, quarantined bars and stale datasets.',
    tool: 'dashboard.freshness + ops.job',
    requiresPermission: 'dashboard:read',
  },
];

async function resolveAsOf(c: pg.ClientBase, requested?: string): Promise<string | null> {
  if (requested) return requested;
  const { rows } = await c.query<{ asOf: string | null }>(
    `select to_char(max(session_date), 'YYYY-MM-DD') as "asOf" from md.market_bar where timeframe = '1D'`,
  );
  return rows[0]?.asOf ?? null;
}

async function collectMarket(
  c: pg.ClientBase,
  asOf: string,
  groupCode?: string,
): Promise<NonNullable<ResearchFacts['market']>> {
  const { rows: indices } = await c.query<{
    symbol: string;
    name: string;
    close: string;
    changePct: string | null;
    exchangeCode: string;
  }>(
    `select i.symbol, i.name, s.close::text as close, s.change_pct::text as "changePct",
            e.code as "exchangeCode"
       from md.instrument_daily_snapshot s
       join ref.instrument i on i.id = s.instrument_id
       join ref.exchange e on e.id = i.exchange_id
      where s.session_date = $1::date
        and i.instrument_type = 'INDEX'
      order by abs(coalesce(s.change_pct, 0)) desc
      limit 10`,
    [asOf],
  );

  const { rows: breadth } = await c.query<{
    groupCode: string;
    groupName: string;
    sessionDate: string;
    positivePct: string;
    sma5PositivePct: string | null;
    eligibleMembers: number;
  }>(
    `select distinct on (b.group_id)
            g.code as "groupCode", g.name as "groupName",
            b.session_date::text as "sessionDate",
            b.positive_pct::text as "positivePct",
            b.sma5_positive_pct::text as "sma5PositivePct",
            b.eligible_members as "eligibleMembers"
       from an.breadth_snapshot b
       join ref.market_group g on g.id = b.group_id
      where b.session_date <= $1::date
        and b.timeframe = '1D'
        and b.brick_pct = 1
        and ($2::text is null or g.code = $2)
      order by b.group_id, b.session_date desc
      limit 20`,
    [asOf, groupCode ?? null],
  );

  return { indices, breadth };
}

async function collectTechnical(
  c: pg.ClientBase,
  asOf: string,
  instrumentIds?: string[],
): Promise<NonNullable<ResearchFacts['technical']>> {
  const { rows } = await c.query<{
    instrumentId: string;
    symbol: string;
    name: string;
    timeframe: string;
    sessionDate: string;
    close: string;
    sma20: string | null;
    sma50: string | null;
    rsi14: string | null;
    adx14: string | null;
    diPlus14: string | null;
    diMinus14: string | null;
    pctFromHigh252: string | null;
    computedAt: Date | null;
    renkoDirection: 'UP' | 'DOWN' | null;
  }>(
    `select distinct on (s.instrument_id)
            s.instrument_id::text as "instrumentId",
            i.symbol, i.name, s.timeframe,
            s.session_date::text as "sessionDate",
            s.close::text as close,
            s.sma_20::text as "sma20", s.sma_50::text as "sma50",
            s.rsi_14::text as "rsi14", s.adx_14::text as "adx14",
            s.di_plus_14::text as "diPlus14", s.di_minus_14::text as "diMinus14",
            s.pct_from_high_252::text as "pctFromHigh252",
            s.computed_at as "computedAt",
            rb.direction as "renkoDirection"
       from an.indicator_snapshot s
       join ref.instrument i on i.id = s.instrument_id
       left join lateral (
         select rk.direction
           from an.renko_brick_set rs
           join an.renko_brick rk on rk.brick_set_id = rs.id
          where rs.instrument_id = s.instrument_id
            and rs.source_timeframe = s.timeframe
          order by rk.seq desc
          limit 1
       ) rb on true
      where s.timeframe = '1D'
        and s.session_date <= $1::date
        and ($2::uuid[] is null or s.instrument_id = any($2::uuid[]))
      order by s.instrument_id, s.session_date desc
      limit 25`,
    [asOf, instrumentIds && instrumentIds.length > 0 ? instrumentIds : null],
  );
  return rows.map((r) => ({
    ...r,
    computedAt: r.computedAt ? r.computedAt.toISOString() : null,
  }));
}

async function collectScanners(c: pg.ClientBase): Promise<NonNullable<ResearchFacts['scanners']>> {
  const { rows } = await c.query<{
    scannerCode: string;
    scannerName: string;
    runId: string;
    asOf: Date;
    matchedCount: number | null;
    universeCount: number | null;
  }>(
    `select distinct on (d.id)
            d.code as "scannerCode", d.name as "scannerName",
            r.id::text as "runId", r.as_of as "asOf",
            r.matched_count as "matchedCount", r.universe_count as "universeCount"
       from scan.scanner_run r
       join scan.scanner_definition d on d.id = r.scanner_id
      where r.status = 'COMPLETED'
      order by d.id, r.as_of desc
      limit 10`,
  );
  if (rows.length === 0) return [];

  const runIds = rows.map((r) => r.runId);
  const { rows: results } = await c.query<{ runId: string; symbol: string }>(
    `select rr.run_id::text as "runId", i.symbol
       from scan.scanner_run_result rr
       join ref.instrument i on i.id = rr.instrument_id
      where rr.run_id = any($1::uuid[])
      order by rr.run_id, rr.rank asc`,
    [runIds],
  );
  const byRun = new Map<string, string[]>();
  for (const r of results) {
    const list = byRun.get(r.runId) ?? [];
    if (list.length < 10) list.push(r.symbol);
    byRun.set(r.runId, list);
  }

  return rows.map((r) => ({
    scannerCode: r.scannerCode,
    scannerName: r.scannerName,
    runId: r.runId,
    asOf: r.asOf.toISOString().slice(0, 10),
    matchedCount: r.matchedCount ?? 0,
    universeCount: r.universeCount,
    topSymbols: byRun.get(r.runId) ?? [],
  }));
}

async function collectRS(
  c: pg.ClientBase,
  asOf: string,
  baseInstrumentId?: string,
): Promise<ResearchFacts['rs']> {
  const { rows: snapshots } = await c.query<{
    id: string;
    groupCode: string;
    baseSymbol: string;
    asOf: string;
    windowDays: number;
  }>(
    `select s.id::text as id, g.code as "groupCode", b.symbol as "baseSymbol",
            s.as_of_date::text as "asOf", s.window_days as "windowDays"
       from an.rs_snapshot s
       join ref.market_group g on g.id = s.group_id
       join ref.instrument b on b.id = s.base_instrument_id
      where s.as_of_date <= $1::date
        and ($2::uuid is null or s.base_instrument_id = $2)
      order by s.as_of_date desc, s.window_days desc
      limit 1`,
    [asOf, baseInstrumentId ?? null],
  );
  const snap = snapshots[0];
  if (!snap) return undefined;

  const { rows } = await c.query<{
    symbol: string;
    score: string | null;
    trend: 'UP' | 'DOWN' | 'FLAT' | null;
    rank: number;
  }>(
    `select i.symbol, v.score::text as score, v.trend, v.rank
       from an.rs_value v
       join ref.instrument i on i.id = v.instrument_id
      where v.snapshot_id = $1 and v.rank is not null
      order by v.rank asc`,
    [snap.id],
  );
  const leaders = rows.slice(0, 10).map((r) => ({ symbol: r.symbol, score: r.score, trend: r.trend }));
  const laggards = rows
    .slice(-10)
    .reverse()
    .map((r) => ({ symbol: r.symbol, score: r.score, trend: r.trend }));

  return {
    groupCode: snap.groupCode,
    baseSymbol: snap.baseSymbol,
    windowDays: snap.windowDays,
    asOf: snap.asOf,
    leaders,
    laggards,
  };
}

async function collectDataQuality(
  c: pg.ClientBase,
  asOf: string | null,
): Promise<NonNullable<ResearchFacts['dataQuality']>> {
  const freshness = await getDashboardFreshness(c);
  const { rows: jobs } = await c.query<{ failed: string; queued: string }>(
    `select count(*) filter (where status = 'DEAD_LETTER')::text as failed,
            count(*) filter (where status in ('QUEUED','RUNNING'))::text as queued
       from ops.job`,
  );
  const { rows: quarantined } = await c.query<{ count: string }>(
    `select count(*)::text as count
       from md.market_bar
      where quality_status = 'QUARANTINED'
        and session_date >= coalesce($1::date, current_date) - interval '90 days'`,
    [asOf],
  );
  const { rows: stale } = await c.query<{
    indicatorStale: boolean;
    breadthStale: boolean;
    snapshotStale: boolean;
  }>(
    `with bar_latest as (select max(session_date) as d from md.market_bar where timeframe = '1D')
     select
       coalesce((select max(session_date) from an.indicator_snapshot where timeframe = '1D'), date '0001-01-01')
         < coalesce((select d from bar_latest), date '0001-01-01') as "indicatorStale",
       coalesce((select max(session_date) from an.breadth_snapshot where timeframe = '1D'), date '0001-01-01')
         < coalesce((select d from bar_latest), date '0001-01-01') as "breadthStale",
       coalesce((select max(session_date) from md.instrument_daily_snapshot), date '0001-01-01')
         < coalesce((select d from bar_latest), date '0001-01-01') as "snapshotStale"`,
  );
  const flags = stale[0];
  const staleDatasets: string[] = [];
  if (flags?.indicatorStale) staleDatasets.push('an.indicator_snapshot');
  if (flags?.breadthStale) staleDatasets.push('an.breadth_snapshot');
  if (flags?.snapshotStale) staleDatasets.push('md.instrument_daily_snapshot');

  return {
    asOf,
    exchanges: freshness.freshness.map((f) => ({
      exchange: f.exchange,
      latestBucket: f.latestBucket ? f.latestBucket.slice(0, 10) : null,
      isComplete: f.isComplete,
    })),
    failedJobs: Number(jobs[0]?.failed ?? 0),
    queuedJobs: Number(jobs[0]?.queued ?? 0),
    quarantinedBars: Number(quarantined[0]?.count ?? 0),
    staleDatasets,
  };
}

async function collectBacktests(c: pg.ClientBase): Promise<NonNullable<ResearchFacts['backtests']>> {
  const { rows } = await c.query<{
    runId: string;
    strategyCode: string;
    symbol: string;
    timeframe: string;
    status: string;
    totalReturnPct: string | null;
    maxDrawdownPct: string | null;
    winRatePct: string | null;
    tradeCount: number | null;
  }>(
    `select r.id::text as "runId", r.strategy_code as "strategyCode", i.symbol, r.timeframe, r.status,
            (r.metrics->>'totalReturnPct') as "totalReturnPct",
            (r.metrics->>'maxDrawdownPct') as "maxDrawdownPct",
            (r.metrics->>'winRatePct') as "winRatePct",
            nullif(r.metrics->>'tradeCount','')::int as "tradeCount"
       from bt.run r
       join ref.instrument i on i.id = r.instrument_id
      order by r.created_at desc
      limit 5`,
  );
  return rows.map((r) => ({
    runId: r.runId,
    strategyCode: r.strategyCode,
    instrumentSymbol: r.symbol,
    timeframe: r.timeframe,
    status: r.status,
    totalReturnPct: r.totalReturnPct,
    maxDrawdownPct: r.maxDrawdownPct,
    winRatePct: r.winRatePct,
    tradeCount: r.tradeCount,
  }));
}

interface PersistedRunRow {
  id: string;
  question: string;
  status: string;
  agents: string[];
  asOf: string | null;
  headline: string | null;
  markdown: string | null;
  conflicts: string[] | null;
  engineVersion: string;
  requestedBy: string | null;
  createdAt: Date;
  completedAt: Date | null;
  error: unknown;
}

const RUN_COLUMNS = `r.id::text as id, r.question, r.status, r.agents,
                     r.as_of::text as "asOf",
                     p.headline, p.markdown, p.conflicts,
                     r.engine_version as "engineVersion",
                     r.requested_by::text as "requestedBy",
                     r.created_at as "createdAt", r.completed_at as "completedAt", r.error`;

async function loadRun(c: pg.ClientBase, id: string) {
  const { rows } = await c.query<PersistedRunRow>(
    `select ${RUN_COLUMNS}
       from ai.research_run r
       left join ai.research_report p on p.run_id = r.id
      where r.id = $1`,
    [id],
  );
  const run = rows[0];
  if (!run) return null;

  const { rows: findingRows } = await c.query<{
    id: string;
    agentCode: string;
    title: string;
    summary: string;
    bullets: string[];
    metrics: Record<string, string>;
    confidence: string;
  }>(
    `select id::text as id, agent_code as "agentCode", title, summary, bullets, metrics, confidence
       from ai.research_finding where run_id = $1 order by position asc`,
    [id],
  );
  const { rows: citations } = await c.query<{
    findingId: string;
    tool: string;
    dataset: string;
    asOf: Date | null;
    computedAt: Date | null;
  }>(
    `select c.finding_id::text as "findingId", c.tool, c.dataset, c.as_of as "asOf", c.computed_at as "computedAt"
       from ai.research_citation c
       join ai.research_finding f on f.id = c.finding_id
      where f.run_id = $1`,
    [id],
  );

  const findings = findingRows.map((f) => ({
    agentCode: f.agentCode,
    title: f.title,
    summary: f.summary,
    bullets: f.bullets,
    metrics: f.metrics,
    confidence: f.confidence,
    citations: citations
      .filter((cit) => cit.findingId === f.id)
      .map((cit) => ({
        tool: cit.tool,
        dataset: cit.dataset,
        asOf: cit.asOf ? cit.asOf.toISOString() : null,
        computedAt: cit.computedAt ? cit.computedAt.toISOString() : null,
      })),
  }));

  return {
    id: run.id,
    question: run.question,
    status: run.status,
    agents: run.agents,
    asOf: run.asOf,
    headline: run.headline,
    markdown: run.markdown,
    conflicts: run.conflicts ?? [],
    findings,
    engineVersion: run.engineVersion,
    requestedBy: run.requestedBy,
    createdAt: run.createdAt.toISOString(),
    completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    error: run.error,
  };
}

/**
 * Runs the deterministic research pipeline: plan → collect stored facts → agents → synthesis → persist.
 * Every numeric string in the report is read from a stored analytics table (04 §10, AG-5).
 */
export interface DeterministicAgentResearchInput {
  agent: 'MARKET' | 'DATA_QUALITY' | 'BACKTEST';
  question: string;
  asOf?: string | undefined;
  groupCode?: string | undefined;
  instrumentIds?: string[] | undefined;
  baseInstrumentId?: string | undefined;
}

export interface DeterministicAgentResearchOutput {
  facts: Record<string, unknown>[];
  findings: Finding[];
  confidence: ConfidenceDecision;
  limitations: string[];
}

/**
 * Collects stored facts for the three INITIAL deterministic agents and runs the pure
 * research classifier over them. This path never invokes a provider model and never
 * computes analytics synchronously inside the API process.
 */
export async function executeDeterministicAgentResearch(
  c: pg.ClientBase,
  input: DeterministicAgentResearchInput,
): Promise<DeterministicAgentResearchOutput> {
  const asOf = await resolveAsOf(c, input.asOf);
  const facts: ResearchFacts = {};
  const flattened: Record<string, unknown>[] = [];
  const limitations = [
    'Deterministic handler: no provider model was invoked.',
    'Analytical output only; not investment advice and no orders were placed.',
  ];

  if (input.agent === 'MARKET') {
    if (!asOf) {
      limitations.push('No stored daily market session was available for the requested scope.');
    } else {
      const market = await collectMarket(c, asOf, input.groupCode);
      facts.market = market;
      for (const index of market.indices) flattened.push({ kind: 'INDEX', ...index });
      for (const breadth of market.breadth) flattened.push({ kind: 'BREADTH', ...breadth });
    }
    limitations.push('Uses stored daily snapshots and breadth; intraday data is excluded.');
  } else if (input.agent === 'DATA_QUALITY') {
    const dataQuality = await collectDataQuality(c, asOf);
    facts.dataQuality = dataQuality;
    flattened.push({ kind: 'DATA_QUALITY', ...dataQuality });
    limitations.push('Reflects stored job and dataset state at collection time.');
  } else {
    const backtests = await collectBacktests(c);
    facts.backtests = backtests;
    for (const backtest of backtests) flattened.push({ kind: 'BACKTEST', ...backtest });
    limitations.push('Reads the most recent stored backtest runs; it does not create a new run.');
  }

  if (flattened.length === 0) {
    limitations.push('No stored facts were available for the requested scope.');
  }

  const finding = runResearchAgent(input.agent, facts);
  const evidence = deriveConfidence({
    coverage: flattened.length > 0 ? 'COMPLETE' : 'INSUFFICIENT',
    freshness: asOf ? 'FRESH' : 'UNKNOWN',
    consistency: 'CONSISTENT',
    deterministic: true,
  });
  const level = capConfidence(evidence.level, finding.confidence);
  const confidence: ConfidenceDecision = {
    ...evidence,
    level,
    reasons: [...evidence.reasons, `Research finding confidence is ${finding.confidence}.`],
  };

  return { facts: flattened, findings: [finding], confidence, limitations };
}

export async function executeResearchRun(
  c: pg.ClientBase,
  input: ExecuteResearchInput,
  userId: string | null,
) {
  const plan = planResearch(input.question, input.agents);
  const asOf = await resolveAsOf(c, input.asOf);

  const idempotencyKey =
    input.idempotencyKey ??
    createHash('sha256')
      .update(
        JSON.stringify({
          question: input.question,
          agents: plan.agents,
          asOf: asOf,
          groupCode: input.groupCode ?? null,
          instrumentIds: input.instrumentIds ?? null,
          baseInstrumentId: input.baseInstrumentId ?? null,
          user: userId,
        }),
      )
      .digest('hex');

  const existing = await c.query<{ id: string }>(
    `select id::text as id from ai.research_run where idempotency_key = $1`,
    [idempotencyKey],
  );
  if (existing.rows[0]) {
    const run = await loadRun(c, existing.rows[0].id);
    return { run: run!, reused: true };
  }

  const facts: ResearchFacts = {};
  const needs = new Set(plan.agents);
  try {
    if (asOf) {
      if (needs.has('MARKET') || needs.has('DATA_QUALITY')) {
        facts.market = await collectMarket(c, asOf, input.groupCode);
      }
      if (needs.has('SECTOR')) {
        const perf = await getSectorPerformance(c, asOf);
        facts.sectors = perf.items.map((s) => ({
          code: s.sectorCode,
          name: s.sectorName,
          positiveBreadthPct: s.positiveBreadthPct,
          averageChangePct: s.averageChangePct,
          advanceDeclineRatio: s.advanceDeclineRatio,
        }));
      }
      if (needs.has('TECHNICAL')) {
        facts.technical = await collectTechnical(c, asOf, input.instrumentIds);
      }
    }
    if (needs.has('SCANNER')) facts.scanners = await collectScanners(c);
    if (needs.has('RELATIVE_STRENGTH') && asOf) {
      facts.rs = await collectRS(c, asOf, input.baseInstrumentId);
    }
    if (needs.has('BACKTEST')) facts.backtests = await collectBacktests(c);
    if (needs.has('DATA_QUALITY')) facts.dataQuality = await collectDataQuality(c, asOf);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const { rows } = await c.query<{ id: string }>(
      `insert into ai.research_run
         (question, status, agents, plan_rationale, as_of, engine_version, requested_by, error,
          completed_at, idempotency_key)
       values ($1, 'FAILED', $2, $3, $4::date, $5, $6::uuid, $7::jsonb, now(), $8)
       returning id::text as id`,
      [
        input.question,
        plan.agents,
        plan.rationale,
        asOf,
        RESEARCH_VERSION,
        userId,
        JSON.stringify({ code: 'RESEARCH_FAILED', message }),
        idempotencyKey,
      ],
    );
    const run = await loadRun(c, rows[0]!.id);
    return { run: run!, reused: false };
  }

  const findings: Finding[] = plan.agents.map((agent) => runResearchAgent(agent, facts));
  const synthesis = synthesizeResearch(input.question, findings);

  const { rows } = await c.query<{ id: string }>(
    `insert into ai.research_run
       (question, status, agents, plan_rationale, as_of, engine_version, requested_by, completed_at,
        idempotency_key)
     values ($1, 'COMPLETED', $2, $3, $4::date, $5, $6::uuid, now(), $7)
     returning id::text as id`,
    [input.question, plan.agents, plan.rationale, asOf, RESEARCH_VERSION, userId, idempotencyKey],
  );
  const runId = rows[0]!.id;

  let position = 0;
  for (const finding of findings) {
    position++;
    const inserted = await c.query<{ id: string }>(
      `insert into ai.research_finding
         (run_id, position, agent_code, title, summary, bullets, metrics, confidence)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       returning id::text as id`,
      [
        runId,
        position,
        finding.agentCode,
        finding.title,
        finding.summary,
        finding.bullets,
        JSON.stringify(finding.metrics),
        finding.confidence,
      ],
    );
    for (const citation of finding.citations) {
      await c.query(
        `insert into ai.research_citation (finding_id, tool, dataset, as_of, computed_at)
         values ($1, $2, $3, $4, $5)`,
        [inserted.rows[0]!.id, citation.tool, citation.dataset, citation.asOf, citation.computedAt],
      );
    }
  }

  await c.query(
    `insert into ai.research_report (run_id, headline, markdown, conflicts)
     values ($1, $2, $3, $4)`,
    [runId, synthesis.headline, synthesis.markdown, synthesis.conflicts],
  );

  const run = await loadRun(c, runId);
  return { run: run!, reused: false };
}

export async function getResearchRun(c: pg.ClientBase, id: string) {
  const run = await loadRun(c, id);
  if (!run) throw new DomainError('RESOURCE_NOT_FOUND', 'No such research run');
  return run;
}

export async function listResearchRuns(c: pg.ClientBase, limit: number, offset: number) {
  const { rows } = await c.query<{
    id: string;
    question: string;
    status: string;
    agents: string[];
    asOf: string | null;
    headline: string | null;
    createdAt: Date;
    completedAt: Date | null;
  }>(
    `select r.id::text as id, r.question, r.status, r.agents, r.as_of::text as "asOf",
            p.headline, r.created_at as "createdAt", r.completed_at as "completedAt"
       from ai.research_run r
       left join ai.research_report p on p.run_id = r.id
      order by r.created_at desc, r.id desc
      limit $1 offset $2`,
    [limit, offset],
  );
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    completedAt: r.completedAt ? r.completedAt.toISOString() : null,
  }));
}
