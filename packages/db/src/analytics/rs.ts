import type pg from 'pg';
import { Decimal, computeRSWindow } from '@tradesoft/engines';
import type {
  BaseWindowPrices,
  MemberWindowPrices,
  RSPriceBar,
  RSPriceMode,
  RSWindow,
} from '@tradesoft/engines';
import { DomainError } from '@tradesoft/domain';
import type {
  RSMatrixResponse,
  RSMatrixRow,
  RSMatrixFinding,
  DecimalString,
  RSScore,
  RSPercentile,
  RSSlope,
} from '@tradesoft/contracts';
import { recordAudit } from '../audit.ts';
import { resolveDynamicGroup } from './dynamic-groups.ts';

export interface ComputeRSOptions {
  asOfDate?: string | undefined;
  windows?: RSWindow[] | undefined;
  priceMode?: RSPriceMode | undefined;
  methodologyVersion?: string | undefined;
  correlationId?: string | undefined;
}

export interface RSComputationResult {
  asOfDate: string;
  windows: RSWindow[];
  snapshotIds: Record<number, string>;
  memberCount: number;
  scoredCounts: Record<number, number>;
  adjustedInstruments: number;
  findings: RSMatrixFinding[];
}

/**
 * Resolves window anchor session date W trading sessions before asOfDate (04 §7.3).
 * W in {21, 63, 126, 252} calendar-independent trading sessions.
 */
export async function resolveWindowAnchorDate(
  client: pg.ClientBase,
  exchangeId: string | null,
  baseInstrumentId: string,
  asOfDate: string,
  windowDays: number,
): Promise<string | null> {
  if (exchangeId) {
    const { rows: calRows } = await client.query<{ anchor_date: string }>(
      `select to_char(calendar_date, 'YYYY-MM-DD') as anchor_date
         from ref.trading_calendar
        where exchange_id = $1
          and is_trading_day = true
          and calendar_date <= $2::date
        order by calendar_date desc
        offset $3
        limit 1`,
      [exchangeId, asOfDate, windowDays],
    );
    if (calRows.length > 0 && calRows[0]?.anchor_date) {
      return calRows[0].anchor_date;
    }
  }

  // Fallback: use trading sessions from base instrument's daily bars
  const { rows: barRows } = await client.query<{ anchor_date: string }>(
    `select to_char(session_date, 'YYYY-MM-DD') as anchor_date
       from md.market_bar
      where instrument_id = $1
        and timeframe = '1D'
        and session_date <= $2::date
        and quality_status <> 'QUARANTINED'
      order by session_date desc
      offset $3
      limit 1`,
    [baseInstrumentId, asOfDate, windowDays],
  );

  return barRows[0]?.anchor_date ?? null;
}

/**
 * Split & bonus back-adjustment factor (04 §7.2).
 * factor(instrument, from, to) = Π over corporate actions where
 * action_type in ('SPLIT','BONUS') and from < ex_date <= to of (ratio_from / ratio_to)
 */
export async function getCorporateActionFactors(
  client: pg.ClientBase | pg.Pool,
  fromDate: string,
  toDate: string,
  instrumentIds?: string[],
): Promise<Map<string, Decimal>> {
  const factors = new Map<string, Decimal>();

  const { rows } = await client.query<{
    instrument_id: string;
    ratio_from: string;
    ratio_to: string;
  }>(
    `select instrument_id, ratio_from::text, ratio_to::text
       from ref.corporate_action
      where action_type in ('SPLIT', 'BONUS')
        and ex_date > $1::date
        and ex_date <= $2::date
        and ($3::uuid[] is null or instrument_id = any($3::uuid[]))
      order by ex_date asc`,
    [fromDate, toDate, instrumentIds && instrumentIds.length > 0 ? instrumentIds : null],
  );

  for (const row of rows) {
    const from = new Decimal(row.ratio_from);
    const to = new Decimal(row.ratio_to);
    if (to.isZero()) continue;
    const ratio = from.dividedBy(to);
    const currentFactor = factors.get(row.instrument_id) ?? new Decimal(1);
    factors.set(row.instrument_id, currentFactor.times(ratio));
  }

  return factors;
}

/**
 * Computes RS snapshots and values for a group against a base instrument (04 §7, 08 Phase 11).
 */
export async function computeRSForGroup(
  client: pg.ClientBase,
  groupId: string,
  baseInstrumentId: string,
  options: ComputeRSOptions = {},
): Promise<RSComputationResult> {
  const windows: RSWindow[] = options.windows ?? [21, 63, 126, 252];
  const priceMode: RSPriceMode = options.priceMode ?? 'ADJUSTED';
  const methodologyVersion = options.methodologyVersion ?? 'ratio-of-returns/v1';

  // Acquire transaction advisory lock
  await client.query(`select pg_advisory_xact_lock(ops.lock_key_64('rs:' || $1 || ':' || $2))`, [
    groupId,
    baseInstrumentId,
  ]);

  // 1. Verify group exists
  const { rows: groupRows } = await client.query<{
    id: string;
    code: string;
    name: string;
    is_dynamic: boolean;
  }>(`select id, code, name, is_dynamic from ref.market_group where id = $1`, [groupId]);

  if (groupRows.length === 0) {
    throw new DomainError('GROUP_NOT_FOUND', `Market group ${groupId} not found`);
  }
  const group = groupRows[0]!;

  // 2. Verify base instrument exists
  const { rows: baseRows } = await client.query<{
    id: string;
    symbol: string;
    name: string;
    exchange_id: string | null;
  }>(`select id, symbol, name, exchange_id from ref.instrument where id = $1`, [baseInstrumentId]);

  if (baseRows.length === 0) {
    throw new DomainError('RS_BASE_INVALID', `Base instrument ${baseInstrumentId} not found`);
  }
  const baseInst = baseRows[0]!;

  // 3. Resolve group members
  let memberRows: {
    instrument_id: string;
    symbol: string;
    name: string;
    sector_code: string | null;
  }[] = [];

  const asOfDateCandidate = options.asOfDate;

  if (group.is_dynamic) {
    // If dynamic, attempt to resolve via dynamic group compiler or materialized members
    const dateForDynamic = asOfDateCandidate ?? new Date().toISOString().slice(0, 10);
    const resolvedIds = await resolveDynamicGroup(client, groupId, dateForDynamic);
    if (resolvedIds.length > 0) {
      const { rows } = await client.query<{
        instrument_id: string;
        symbol: string;
        name: string;
        sector_code: string | null;
      }>(
        `select i.id as instrument_id, i.symbol, i.name, sec.sector_code
           from ref.instrument i
           left join lateral (
             select s.code as sector_code
               from ref.instrument_sector_membership ism
               join ref.sector s on s.id = ism.sector_id and s.kind = 'SECTOR'
              where ism.instrument_id = i.id
                and (ism.effective_to is null or ism.effective_to > current_date)
              limit 1
           ) sec on true
          where i.id = any($1::uuid[])
          order by i.symbol asc`,
        [resolvedIds],
      );
      memberRows = rows;
    }
  }

  if (memberRows.length === 0) {
    const { rows } = await client.query<{
      instrument_id: string;
      symbol: string;
      name: string;
      sector_code: string | null;
    }>(
      `select m.instrument_id, i.symbol, i.name, sec.sector_code
         from ref.market_group_member m
         join ref.instrument i on i.id = m.instrument_id
         left join lateral (
           select s.code as sector_code
             from ref.instrument_sector_membership ism
             join ref.sector s on s.id = ism.sector_id and s.kind = 'SECTOR'
            where ism.instrument_id = i.id
              and (ism.effective_to is null or ism.effective_to > current_date)
            limit 1
         ) sec on true
        where m.group_id = $1
          and ($2::date is null or (m.added_on <= $2::date and (m.removed_on is null or m.removed_on > $2::date)))
        order by i.symbol asc`,
      [groupId, asOfDateCandidate ?? null],
    );
    memberRows = rows;
  }

  // Deduplicate memberRows by instrument_id
  const seenMemberIds = new Set<string>();
  memberRows = memberRows.filter((m) => {
    if (seenMemberIds.has(m.instrument_id)) return false;
    seenMemberIds.add(m.instrument_id);
    return true;
  });

  // 05 §12.6: The cap is 5,000 members, above which 422 RS_GROUP_TOO_LARGE asks the user to narrow the group
  if (memberRows.length > 5000) {
    throw new DomainError('RS_GROUP_TOO_LARGE', `More than 5,000 members (${memberRows.length})`);
  }

  // Base instrument must not be a member of the group (05 §12.6)
  if (memberRows.some((m) => m.instrument_id === baseInstrumentId)) {
    throw new DomainError('RS_BASE_INVALID', 'Base instrument is a member of the group');
  }

  // 4. Resolve asOfDate if not provided
  let asOfDate = options.asOfDate;
  if (!asOfDate) {
    const { rows: latestRows } = await client.query<{ latest_date: string }>(
      `select to_char(max(session_date), 'YYYY-MM-DD') as latest_date
         from md.market_bar
        where instrument_id = $1
          and timeframe = '1D'
          and quality_status <> 'QUARANTINED'`,
      [baseInstrumentId],
    );
    asOfDate = latestRows[0]?.latest_date;
  }

  if (!asOfDate) {
    throw new DomainError('RS_BASE_INVALID', 'Base instrument has no daily bars');
  }

  // Verify base has a bar at asOfDate
  const { rows: baseCurrentRows } = await client.query<{ close: string }>(
    `select close::text
       from md.market_bar
      where instrument_id = $1
        and timeframe = '1D'
        and session_date = $2::date
        and quality_status <> 'QUARANTINED'`,
    [baseInstrumentId, asOfDate],
  );

  if (baseCurrentRows.length === 0 || !baseCurrentRows[0]?.close) {
    throw new DomainError('RS_BASE_INVALID', `Base instrument missing daily bar on asOfDate ${asOfDate}`);
  }
  const baseCurrentPrice = baseCurrentRows[0].close;

  const memberIds = memberRows.map((m) => m.instrument_id);
  const snapshotIds: Record<number, string> = {};
  const scoredCounts: Record<number, number> = {};
  const findings: RSMatrixFinding[] = [];
  let adjustedInstrumentsCount = 0;

  // 5. Compute each requested window
  for (const windowDays of windows) {
    const anchorDate = await resolveWindowAnchorDate(
      client,
      baseInst.exchange_id,
      baseInstrumentId,
      asOfDate,
      windowDays,
    );

    if (!anchorDate) {
      // Calendar history insufficient for base instrument in this window
      throw new DomainError(
        'RS_BASE_INVALID',
        `Base instrument has insufficient history for window ${windowDays}`,
      );
    }

    // Base bar at anchor date
    const { rows: baseAnchorRows } = await client.query<{ close: string }>(
      `select close::text
         from md.market_bar
        where instrument_id = $1
          and timeframe = '1D'
          and session_date = $2::date
          and quality_status <> 'QUARANTINED'`,
      [baseInstrumentId, anchorDate],
    );

    if (baseAnchorRows.length === 0 || !baseAnchorRows[0]?.close) {
      // 04 §7.3: Base instrument missing a bar at either endpoint fails with BASE_INSUFFICIENT_HISTORY
      throw new DomainError(
        'RS_BASE_INVALID',
        `Base instrument missing daily bar at window anchor ${anchorDate}`,
      );
    }

    let baseAnchorPrice = baseAnchorRows[0].close;

    // Corporate action adjustment factors for this window
    let factors = new Map<string, Decimal>();
    if (priceMode === 'ADJUSTED') {
      factors = await getCorporateActionFactors(client, anchorDate, asOfDate);
      const baseFactor = factors.get(baseInstrumentId);
      if (baseFactor) {
        baseAnchorPrice = new Decimal(baseAnchorPrice).times(baseFactor).toString();
      }
    }

    // Base window series between anchorDate and asOfDate for slope computation
    const { rows: baseSeriesRows } = await client.query<{ close: string; session_date: string }>(
      `select close::text, to_char(session_date, 'YYYY-MM-DD') as session_date
         from md.market_bar
        where instrument_id = $1
          and timeframe = '1D'
          and session_date >= $2::date
          and session_date <= $3::date
          and quality_status <> 'QUARANTINED'
        order by session_date asc`,
      [baseInstrumentId, anchorDate, asOfDate],
    );
    const baseWindowSeries: RSPriceBar[] = baseSeriesRows.map((r) => ({
      sessionDate: r.session_date,
      close: r.close,
    }));

    const base: BaseWindowPrices = {
      instrumentId: baseInstrumentId,
      symbol: baseInst.symbol,
      currentPrice: baseCurrentPrice,
      anchorPrice: baseAnchorPrice,
      windowSeries: baseWindowSeries.length >= 20 ? baseWindowSeries : undefined,
    };

    // Fetch members' current bars (at asOfDate)
    const { rows: memberCurrentBars } = await client.query<{
      instrument_id: string;
      close: string;
      turnover: string | null;
      quality_status: string;
    }>(
      `select instrument_id, close::text, turnover::text, quality_status
         from md.market_bar
        where instrument_id = any($1::uuid[])
          and timeframe = '1D'
          and session_date = $2::date`,
      [memberIds, asOfDate],
    );
    const currentBarMap = new Map(memberCurrentBars.map((r) => [r.instrument_id, r]));

    // Fetch members' anchor bars (at anchorDate)
    const { rows: memberAnchorBars } = await client.query<{
      instrument_id: string;
      close: string;
      quality_status: string;
    }>(
      `select instrument_id, close::text, quality_status
         from md.market_bar
        where instrument_id = any($1::uuid[])
          and timeframe = '1D'
          and session_date = $2::date`,
      [memberIds, anchorDate],
    );
    const anchorBarMap = new Map(memberAnchorBars.map((r) => [r.instrument_id, r]));

    // Fetch members' window series for slope computation
    const { rows: memberSeriesBars } = await client.query<{
      instrument_id: string;
      close: string;
      session_date: string;
    }>(
      `select instrument_id, close::text, to_char(session_date, 'YYYY-MM-DD') as session_date
         from md.market_bar
        where instrument_id = any($1::uuid[])
          and timeframe = '1D'
          and session_date >= $2::date
          and session_date <= $3::date
          and quality_status <> 'QUARANTINED'
        order by instrument_id, session_date asc`,
      [memberIds, anchorDate, asOfDate],
    );

    const seriesByMember = new Map<string, RSPriceBar[]>();
    for (const sb of memberSeriesBars) {
      let list = seriesByMember.get(sb.instrument_id);
      if (!list) {
        list = [];
        seriesByMember.set(sb.instrument_id, list);
      }
      list.push({ sessionDate: sb.session_date, close: sb.close });
    }

    const memberInputs: MemberWindowPrices[] = [];

    for (const mem of memberRows) {
      const curBar = currentBarMap.get(mem.instrument_id);
      const ancBar = anchorBarMap.get(mem.instrument_id);

      const isCurrentQuarantined = curBar?.quality_status === 'QUARANTINED';
      const isAnchorQuarantined = ancBar?.quality_status === 'QUARANTINED';

      if (!curBar || !ancBar || isCurrentQuarantined || isAnchorQuarantined) {
        memberInputs.push({
          instrumentId: mem.instrument_id,
          symbol: mem.symbol,
          name: mem.name,
          sectorCode: mem.sector_code,
          currentPrice: curBar ? curBar.close : null,
          anchorPrice: ancBar ? ancBar.close : null,
          turnover: curBar?.turnover ?? undefined,
          insufficientHistory: true,
        });
        continue;
      }

      const rawCurrent = new Decimal(curBar.close);
      const rawAnchor = new Decimal(ancBar.close);

      // Check for Corporate Action Gate (04 §7.2, E11.3)
      const factor = priceMode === 'ADJUSTED' ? factors.get(mem.instrument_id) : undefined;
      if (factor) {
        adjustedInstrumentsCount++;
      }

      let isDiscontinuity = false;
      if (priceMode === 'ADJUSTED' && !factor && !rawAnchor.isZero()) {
        const ratio = rawCurrent.dividedBy(rawAnchor);
        // If price dropped by > 35% without any corporate action
        if (ratio.lessThan(new Decimal('0.65'))) {
          isDiscontinuity = true;
          const dropPct = new Decimal(1).minus(ratio).times(100).toFixed(2);
          findings.push({
            instrumentId: mem.instrument_id,
            symbol: mem.symbol,
            code: 'UNEXPLAINED_PRICE_DISCONTINUITY',
            message: `Unexplained price drop of ${dropPct}% across window ${windowDays} with no corporate action recorded.`,
          });
        }
      }

      if (isDiscontinuity) {
        memberInputs.push({
          instrumentId: mem.instrument_id,
          symbol: mem.symbol,
          name: mem.name,
          sectorCode: mem.sector_code,
          currentPrice: curBar.close,
          anchorPrice: ancBar.close,
          turnover: curBar.turnover ?? undefined,
          insufficientHistory: true,
        });
        continue;
      }

      // Apply adjustment factor to anchor price: adjusted_close(t0) = close(t0) * factor
      const effectiveAnchor = factor ? rawAnchor.times(factor).toString() : ancBar.close;

      const memSeries = seriesByMember.get(mem.instrument_id);
      memberInputs.push({
        instrumentId: mem.instrument_id,
        symbol: mem.symbol,
        name: mem.name,
        sectorCode: mem.sector_code,
        currentPrice: curBar.close,
        anchorPrice: effectiveAnchor,
        turnover: curBar.turnover ?? undefined,
        windowSeries: memSeries && memSeries.length >= 20 ? memSeries : undefined,
        insufficientHistory: false,
      });
    }

    // Call pure calculation engine
    const res = computeRSWindow(windowDays, memberInputs, base);
    scoredCounts[windowDays] = res.scoredCount;

    // Upsert into an.rs_snapshot
    const { rows: snapRows } = await client.query<{ id: string }>(
      `insert into an.rs_snapshot (
         group_id, base_instrument_id, as_of_date, window_days,
         methodology_version, price_mode, member_count, computed_at
       ) values ($1, $2, $3::date, $4, $5, $6, $7, now())
       on conflict (group_id, base_instrument_id, as_of_date, window_days, methodology_version)
       do update set
         price_mode = excluded.price_mode,
         member_count = excluded.member_count,
         computed_at = excluded.computed_at
       returning id`,
      [groupId, baseInstrumentId, asOfDate, windowDays, methodologyVersion, priceMode, memberRows.length],
    );

    const snapshotId = snapRows[0]!.id;
    snapshotIds[windowDays] = snapshotId;

    // Delete existing values for this snapshot
    await client.query(`delete from an.rs_value where snapshot_id = $1`, [snapshotId]);

    // Batch insert rs_value rows
    if (res.members.length > 0) {
      const valueParams: unknown[] = [];
      const valueTuples: string[] = [];

      let idx = 1;
      for (const m of res.members) {
        valueTuples.push(
          `($${idx}, $${idx + 1}, $${idx + 2}, $${idx + 3}, $${idx + 4}, $${idx + 5}, $${idx + 6}, $${idx + 7}, $${idx + 8}, $${idx + 9}, $${idx + 10})`,
        );
        valueParams.push(
          snapshotId,
          m.instrumentId,
          m.ratio,
          m.score,
          m.rank,
          m.percentile,
          m.rsLineSlope,
          m.trend,
          m.isLeader,
          m.isLaggard,
          m.insufficientHistory,
        );
        idx += 11;
      }

      await client.query(
        `insert into an.rs_value (
           snapshot_id, instrument_id, ratio, score, rank, percentile,
           rs_line_slope, trend, is_leader, is_laggard, insufficient_history
         ) values ${valueTuples.join(', ')}
         on conflict (snapshot_id, instrument_id) do update set
           ratio = excluded.ratio,
           score = excluded.score,
           rank = excluded.rank,
           percentile = excluded.percentile,
           rs_line_slope = excluded.rs_line_slope,
           trend = excluded.trend,
           is_leader = excluded.is_leader,
           is_laggard = excluded.is_laggard,
           insufficient_history = excluded.insufficient_history`,
        valueParams,
      );
    }

    // Audit event (04 §7.2)
    await recordAudit(client, {
      action: 'analytics.compute_rs',
      entityType: 'an.rs_snapshot',
      entityId: snapshotId,
      actorType: 'SYSTEM',
      metadata: {
        groupId,
        baseInstrumentId,
        asOfDate,
        windowDays,
        memberCount: memberRows.length,
        scoredCount: res.scoredCount,
        adjustedInstruments: adjustedInstrumentsCount,
        findingsCount: findings.length,
      },
      correlationId: options.correlationId ?? crypto.randomUUID(),
    });
  }

  return {
    asOfDate,
    windows,
    snapshotIds,
    memberCount: memberRows.length,
    scoredCounts,
    adjustedInstruments: adjustedInstrumentsCount,
    findings,
  };
}

export interface GetRSMatrixQuery {
  groupId: string;
  baseInstrumentId: string;
  windows: RSWindow[];
  priceMode?: RSPriceMode | undefined;
  asOf?: string | undefined;
  sortWindow?: RSWindow | undefined;
  includeAllTrends?: boolean | undefined;
}

/**
 * Retrieves RS Matrix response for HTTP API GET /api/v1/rs/matrix (05 §12.6, 04 §7.9).
 */
export async function getRSMatrix(
  client: pg.ClientBase,
  query: GetRSMatrixQuery,
  options: { allowCompute?: boolean | undefined } = {},
): Promise<RSMatrixResponse> {
  const windows = query.windows;
  const priceMode = query.priceMode ?? 'ADJUSTED';

  // 1. Verify group
  const { rows: groupRows } = await client.query<{
    id: string;
    code: string;
    name: string;
  }>(`select id, code, name from ref.market_group where id = $1`, [query.groupId]);

  if (groupRows.length === 0) {
    throw new DomainError('GROUP_NOT_FOUND', `Market group ${query.groupId} not found`);
  }
  const group = groupRows[0]!;

  // 2. Verify base
  const { rows: baseRows } = await client.query<{
    id: string;
    symbol: string;
    name: string;
  }>(`select id, symbol, name from ref.instrument where id = $1`, [query.baseInstrumentId]);

  if (baseRows.length === 0) {
    throw new DomainError('RS_BASE_INVALID', `Base instrument ${query.baseInstrumentId} not found`);
  }
  const base = baseRows[0]!;

  // 3. Resolve asOfDate
  let asOfDate = query.asOf;
  if (!asOfDate) {
    const { rows: latestSnapRows } = await client.query<{ as_of_date: string }>(
      `select to_char(as_of_date, 'YYYY-MM-DD') as as_of_date
         from an.rs_snapshot
        where group_id = $1
          and base_instrument_id = $2
          and price_mode = $3
        order by as_of_date desc
        limit 1`,
      [query.groupId, query.baseInstrumentId, priceMode],
    );
    asOfDate = latestSnapRows[0]?.as_of_date;
  }

  if (!asOfDate && options.allowCompute) {
    const computed = await computeRSForGroup(client, query.groupId, query.baseInstrumentId, {
      windows,
      priceMode,
    });
    asOfDate = computed.asOfDate;
  }

  if (!asOfDate) {
    throw new DomainError('RS_NOT_COMPUTED', `No snapshot for that (group, base, window, asOf)`);
  }

  // 4. Fetch snapshots
  const { rows: snapshots } = await client.query<{
    id: string;
    window_days: number;
    member_count: number;
    computed_at: Date;
    methodology_version: string;
  }>(
    `select id, window_days, member_count, computed_at, methodology_version
       from an.rs_snapshot
      where group_id = $1
        and base_instrument_id = $2
        and as_of_date = $3::date
        and price_mode = $4
        and window_days = any($5::int[])`,
    [query.groupId, query.baseInstrumentId, asOfDate, priceMode, windows],
  );

  if (snapshots.length === 0) {
    if (options.allowCompute) {
      await computeRSForGroup(client, query.groupId, query.baseInstrumentId, {
        asOfDate,
        windows,
        priceMode,
      });
      return getRSMatrix(client, query, { allowCompute: false });
    }
    throw new DomainError('RS_NOT_COMPUTED', `No snapshot for that (group, base, window, asOf)`);
  }

  const existingWindows = new Set(snapshots.map((s) => s.window_days));
  const missingWindows = windows.filter((w) => !existingWindows.has(w));

  // Determine sortWindow (05 §12.6): defaults to 63 if present, else first requested window
  const sortWindow =
    query.sortWindow ?? (existingWindows.has(63) ? 63 : ((snapshots[0]?.window_days as RSWindow) ?? 63));

  const snapshotIds = snapshots.map((s) => s.id);

  // 5. Query member values and metadata
  const { rows: memberValues } = await client.query<{
    snapshot_id: string;
    window_days: number;
    instrument_id: string;
    symbol: string;
    name: string;
    sector_code: string | null;
    close: string | null;
    ratio: string | null;
    score: string | null;
    rank: number | null;
    percentile: string | null;
    rs_line_slope: string | null;
    trend: 'UP' | 'DOWN' | 'FLAT' | null;
    is_leader: boolean;
    is_laggard: boolean;
    insufficient_history: boolean;
  }>(
    `select s.id as snapshot_id, s.window_days,
            v.instrument_id, i.symbol, i.name, sec.code as sector_code,
            b.close::text as close,
            v.ratio::text, v.score::text, v.rank, v.percentile::text,
            v.rs_line_slope::text, v.trend,
            v.is_leader, v.is_laggard, v.insufficient_history
       from an.rs_snapshot s
       join an.rs_value v on v.snapshot_id = s.id
       join ref.instrument i on i.id = v.instrument_id
       left join lateral (
         select s.code
           from ref.instrument_sector_membership ism
           join ref.sector s on s.id = ism.sector_id and s.kind = 'SECTOR'
          where ism.instrument_id = i.id
            and (ism.effective_to is null or ism.effective_to > current_date)
          limit 1
       ) sec on true
       left join md.market_bar b on (b.instrument_id = v.instrument_id and b.timeframe = '1D' and b.session_date = s.as_of_date)
      where s.id = any($1::uuid[])
      order by i.symbol asc`,
    [snapshotIds],
  );

  // Group by instrument
  const memberMap = new Map<
    string,
    {
      instrumentId: string;
      symbol: string;
      name: string;
      sectorCode: string | null;
      close: string;
      scores: Record<string, string | null>;
      ranks: Record<string, number | null>;
      percentiles: Record<string, string | null>;
      slopes: Record<string, string | null>;
      trends: Record<string, 'UP' | 'DOWN' | 'FLAT' | null>;
      sortRank: number | null;
      sortTrend: 'UP' | 'DOWN' | 'FLAT' | null;
      isLeader: boolean;
      isLaggard: boolean;
      insufficientHistory: boolean;
    }
  >();

  for (const row of memberValues) {
    let item = memberMap.get(row.instrument_id);
    if (!item) {
      item = {
        instrumentId: row.instrument_id,
        symbol: row.symbol,
        name: row.name,
        sectorCode: row.sector_code,
        close: row.close ? new Decimal(row.close).toFixed(4) : '0.0000',
        scores: {},
        ranks: {},
        percentiles: {},
        slopes: {},
        trends: {},
        sortRank: null,
        sortTrend: null,
        isLeader: false,
        isLaggard: false,
        insufficientHistory: false,
      };
      memberMap.set(row.instrument_id, item);
    }

    const wKey = String(row.window_days);
    item.scores[wKey] = row.score ? new Decimal(row.score).toFixed(6) : null;
    item.ranks[wKey] = row.rank;
    item.percentiles[wKey] = row.percentile ? new Decimal(row.percentile).toFixed(6) : null;
    item.slopes[wKey] = row.rs_line_slope ? new Decimal(row.rs_line_slope).toFixed(8) : null;
    item.trends[wKey] = row.trend;

    if (row.window_days === sortWindow) {
      item.sortRank = row.rank;
      item.sortTrend = row.trend;
      item.isLeader = row.is_leader;
      item.isLaggard = row.is_laggard;
      item.insufficientHistory = row.insufficient_history;
    }
  }

  // 05 §12.6: Rows are ordered by (ranks[sortWindow] ASC NULLS LAST, symbol ASC)
  const rows: RSMatrixRow[] = Array.from(memberMap.values())
    .sort((a, b) => {
      if (a.sortRank !== null && b.sortRank !== null) {
        if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
      } else if (a.sortRank !== null) {
        return -1;
      } else if (b.sortRank !== null) {
        return 1;
      }
      return a.symbol.localeCompare(b.symbol);
    })
    .map((m) => ({
      instrumentId: m.instrumentId,
      symbol: m.symbol,
      name: m.name,
      sectorCode: m.sectorCode,
      close: m.close as DecimalString,
      scores: m.scores as Record<string, RSScore | null>,
      ranks: m.ranks,
      percentiles: m.percentiles as Record<string, RSPercentile | null>,
      slopes: m.slopes as Record<string, RSSlope | null>,
      trend: m.sortTrend,
      isLeader: m.isLeader,
      isLaggard: m.isLaggard,
      insufficientHistory: m.insufficientHistory,
    }));

  const memberCount = rows.length;
  const scoredCount = rows.filter(
    (r) => !r.insufficientHistory && r.ranks[String(sortWindow)] != null,
  ).length;
  const leaderCount = rows.filter((r) => r.isLeader).length;
  const laggardCount = rows.filter((r) => r.isLaggard).length;

  const latestComputedAt = snapshots.reduce(
    (acc, s) => (s.computed_at > acc ? s.computed_at : acc),
    snapshots[0]!.computed_at,
  );

  const isStale = Date.now() - latestComputedAt.getTime() > 24 * 60 * 60 * 1000;

  const rowTrends: Record<string, Record<string, 'UP' | 'DOWN' | 'FLAT' | null>> = {};
  if (query.includeAllTrends) {
    for (const [id, m] of memberMap.entries()) {
      rowTrends[id] = m.trends;
    }
  }

  return {
    group: {
      id: group.id,
      code: group.code,
      name: group.name,
    },
    base: {
      id: base.id,
      symbol: base.symbol,
      name: base.name,
    },
    asOfDate,
    methodologyVersion: snapshots[0]!.methodology_version,
    priceMode,
    memberCount,
    scoredCount,
    windows: Array.from(existingWindows) as RSWindow[],
    sortWindow,
    rows,
    meta: {
      computedAt: latestComputedAt.toISOString(),
      leaderCount,
      laggardCount,
      isStale,
      missingWindows,
      rowTrends: query.includeAllTrends ? rowTrends : undefined,
    },
  };
}
