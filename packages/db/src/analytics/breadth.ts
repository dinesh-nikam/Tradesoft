import type pg from 'pg';
import { DomainError } from '@tradesoft/domain';
import {
  computeBreadthPoint,
  computeBreadthSMA5,
  type BreadthMemberInput,
  type BreadthPointOutput,
} from '@tradesoft/engines';

export interface ComputeBreadthOptions {
  groupId: string;
  timeframe?: string | undefined;
  brickPct?: number | undefined;
  sessionDate: string;
}

/**
 * Computes and upserts a breadth snapshot row for (groupId, timeframe, brickPct, sessionDate) (04 §6).
 */
export async function computeBreadthForGroup(
  c: pg.ClientBase,
  opts: ComputeBreadthOptions,
): Promise<BreadthPointOutput> {
  const timeframe = opts.timeframe ?? '1D';
  const brickPct = opts.brickPct ?? 1;
  const sessionDate = opts.sessionDate;

  // Lock per group x timeframe x brick_pct to serialize concurrent recomputes
  await c.query(`select pg_advisory_xact_lock(ops.lock_key_64('breadth:' || $1 || ':' || $2 || ':' || $3))`, [
    opts.groupId,
    timeframe,
    brickPct.toString(),
  ]);

  // Validate market group
  const { rows: groupRows } = await c.query<{
    id: string;
    code: string;
    name: string;
    isDynamic: boolean;
  }>(
    `select id, code, name, is_dynamic as "isDynamic"
       from ref.market_group
      where id = $1`,
    [opts.groupId],
  );

  if (groupRows.length === 0) {
    throw new DomainError('GROUP_NOT_FOUND', `Market group ${opts.groupId} not found`);
  }

  const group = groupRows[0]!;

  // 04 §6.6: Breadth is forbidden for dynamic groups unless materialized for this date
  if (group.isDynamic) {
    const { rows: countRows } = await c.query<{ count: string }>(
      `select count(*)::text as count
         from ref.market_group_member
        where group_id = $1
          and added_on <= $2::date
          and (removed_on is null or removed_on > $2::date)`,
      [opts.groupId, sessionDate],
    );
    if (!countRows[0] || parseInt(countRows[0].count, 10) === 0) {
      throw new DomainError(
        'BREADTH_GROUP_INELIGIBLE',
        'Dynamic group has no materialized membership for date ' + sessionDate,
      );
    }
  }

  // Query member inputs for session_date evaluating all 5 eligibility conditions (04 §6.2)
  const { rows: memberRows } = await c.query<{
    instrumentId: string;
    isGroupMemberActive: boolean;
    instrumentStatus: 'ACTIVE' | 'SUSPENDED' | 'DELISTED';
    delistingDate: string | null;
    hasTradedToday: boolean;
    qualityStatus: 'VALIDATED' | 'CORRECTED' | 'QUARANTINED' | null;
    hasRenkoBrickSet: boolean;
    latestBrickDirection: 'UP' | 'DOWN' | null;
    latestBrickSessionDate: string | null;
  }>(
    `select
       m.instrument_id::text as "instrumentId",
       (m.added_on <= $2::date and (m.removed_on is null or m.removed_on > $2::date)) as "isGroupMemberActive",
       i.status as "instrumentStatus",
       i.delisting_date::text as "delistingDate",
       (bar.bucket_start is not null) as "hasTradedToday",
       bar.quality_status as "qualityStatus",
       (latest_brick.seq is not null) as "hasRenkoBrickSet",
       latest_brick.direction as "latestBrickDirection",
       latest_brick.source_session_date::text as "latestBrickSessionDate"
     from ref.market_group_member m
     join ref.instrument i on i.id = m.instrument_id
     left join lateral (
       select b.bucket_start, b.quality_status
         from md.market_bar b
        where b.instrument_id = m.instrument_id
          and b.session_date = $2::date
          and b.timeframe = $3
          and b.is_partial = false
        limit 1
     ) bar on true
     left join lateral (
       select rk.seq, rk.direction, rk.source_session_date
         from an.renko_brick_set s
         join an.renko_brick rk on rk.brick_set_id = s.id
        where s.instrument_id = m.instrument_id
          and s.source_timeframe = $3
          and s.brick_pct = $4
          and rk.source_session_date <= $2::date
        order by rk.seq desc
        limit 1
     ) latest_brick on true
     where m.group_id = $1
       and m.added_on <= $2::date
       and (m.removed_on is null or m.removed_on > $2::date)`,
    [opts.groupId, sessionDate, timeframe, brickPct],
  );

  const memberInputs: BreadthMemberInput[] = memberRows.map((r) => ({
    instrumentId: r.instrumentId,
    isGroupMemberActive: r.isGroupMemberActive,
    instrumentStatus: r.instrumentStatus,
    delistingDate: r.delistingDate,
    hasTradedToday: r.hasTradedToday,
    qualityStatus: r.qualityStatus,
    hasRenkoBrickSet: r.hasRenkoBrickSet,
    latestBrickDirection: r.latestBrickDirection,
    latestBrickSessionDate: r.latestBrickSessionDate,
  }));

  // Fetch the previous 4 positive_pct rows (04 §6.4)
  const { rows: prevRows } = await c.query<{ positivePct: string }>(
    `select positive_pct::text as "positivePct"
       from an.breadth_snapshot
      where group_id = $1
        and timeframe = $2
        and brick_pct = $3
        and session_date < $4::date
      order by session_date desc
      limit 4`,
    [opts.groupId, timeframe, brickPct, sessionDate],
  );

  // Chronological order: oldest to newest
  const previous4 = prevRows.map((r) => r.positivePct).reverse();

  // Pure engine computation
  const point = computeBreadthPoint(sessionDate, memberInputs, previous4);

  // Upsert into an.breadth_snapshot
  await c.query(
    `insert into an.breadth_snapshot
       (group_id, timeframe, brick_pct, session_date, total_members, eligible_members,
        positive_bricks, negative_bricks, unchanged_bricks, positive_pct, sma5_positive_pct, computed_at)
     values
       ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, now())
     on conflict (group_id, timeframe, brick_pct, session_date)
     do update set
       total_members = excluded.total_members,
       eligible_members = excluded.eligible_members,
       positive_bricks = excluded.positive_bricks,
       negative_bricks = excluded.negative_bricks,
       unchanged_bricks = excluded.unchanged_bricks,
       positive_pct = excluded.positive_pct,
       sma5_positive_pct = excluded.sma5_positive_pct,
       computed_at = now()`,
    [
      opts.groupId,
      timeframe,
      brickPct,
      sessionDate,
      point.totalMembers,
      point.eligibleMembers,
      point.positiveBricks,
      point.negativeBricks,
      point.unchangedBricks,
      point.positivePct,
      point.sma5PositivePct,
    ],
  );

  // 04 §6.4: Cascade recompute SMA5 on subsequent up to 4 sessions
  const { rows: nextSessions } = await c.query<{ sessionDate: string }>(
    `select session_date::text as "sessionDate"
       from an.breadth_snapshot
      where group_id = $1
        and timeframe = $2
        and brick_pct = $3
        and session_date > $4::date
      order by session_date asc
      limit 4`,
    [opts.groupId, timeframe, brickPct, sessionDate],
  );

  for (const next of nextSessions) {
    const { rows: windowRows } = await c.query<{ positivePct: string }>(
      `select positive_pct::text as "positivePct"
         from an.breadth_snapshot
        where group_id = $1
          and timeframe = $2
          and brick_pct = $3
          and session_date <= $4::date
        order by session_date desc
        limit 5`,
      [opts.groupId, timeframe, brickPct, next.sessionDate],
    );

    if (windowRows.length === 5) {
      const cur = windowRows[0]!.positivePct;
      const prev4 = windowRows
        .slice(1)
        .map((r) => r.positivePct)
        .reverse();
      const updatedSma = computeBreadthSMA5(cur, prev4);
      await c.query(
        `update an.breadth_snapshot
            set sma5_positive_pct = $1
          where group_id = $2
            and timeframe = $3
            and brick_pct = $4
            and session_date = $5::date`,
        [updatedSma, opts.groupId, timeframe, brickPct, next.sessionDate],
      );
    }
  }

  return point;
}

export interface GetBreadthOptions {
  groupId: string;
  timeframe?: string | undefined;
  brickPct?: number | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
}

export async function getBreadthSeries(c: pg.ClientBase, opts: GetBreadthOptions) {
  const timeframe = opts.timeframe ?? '1D';
  const brickPct = opts.brickPct ?? 1;
  const limit = Math.min(opts.limit ?? 250, 1000);

  // Load group
  const { rows: groupRows } = await c.query<{
    id: string;
    code: string;
    name: string;
    isDynamic: boolean;
  }>(
    `select id, code, name, is_dynamic as "isDynamic"
       from ref.market_group
      where id = $1`,
    [opts.groupId],
  );

  if (groupRows.length === 0) {
    throw new DomainError('GROUP_NOT_FOUND', `Group ${opts.groupId} not found`);
  }

  const group = groupRows[0]!;

  const params: unknown[] = [opts.groupId, timeframe, brickPct];
  let where = 'where group_id = $1 and timeframe = $2 and brick_pct = $3';
  let paramIdx = 4;

  if (opts.from) {
    where += ` and session_date >= $${paramIdx++}::date`;
    params.push(opts.from);
  }
  if (opts.to) {
    where += ` and session_date <= $${paramIdx++}::date`;
    params.push(opts.to);
  }

  params.push(limit + 1);
  const limitParam = `$${paramIdx}`;

  const { rows } = await c.query<{
    sessionDate: string;
    totalMembers: number;
    eligibleMembers: number;
    positiveBricks: number;
    negativeBricks: number;
    unchangedBricks: number;
    positivePct: string;
    sma5PositivePct: string | null;
    computedAt: string;
  }>(
    `select
       session_date::text as "sessionDate",
       total_members as "totalMembers",
       eligible_members as "eligibleMembers",
       positive_bricks as "positiveBricks",
       negative_bricks as "negativeBricks",
       unchanged_bricks as "unchangedBricks",
       positive_pct::text as "positivePct",
       sma5_positive_pct::text as "sma5PositivePct",
       computed_at::text as "computedAt"
     from an.breadth_snapshot
     ${where}
     order by session_date asc
     limit ${limitParam}`,
    params,
  );

  const hasMore = rows.length > limit;
  const points = rows.slice(0, limit);

  // Check staleness (05 §12.5): newest point computed_at vs newest completed batch
  const latestComputedAt =
    points.length > 0 ? points[points.length - 1]!.computedAt : new Date().toISOString();
  let isStale = false;
  if (points.length > 0) {
    const { rows: batchRows } = await c.query<{ completedAt: string }>(
      `select completed_at::text as "completedAt"
         from md.import_batch
        where status = 'COMPLETED'
        order by completed_at desc
        limit 1`,
    );
    if (batchRows.length > 0 && batchRows[0]!.completedAt) {
      isStale = new Date(latestComputedAt).getTime() < new Date(batchRows[0]!.completedAt).getTime();
    }
  }

  return {
    group: { id: group.id, code: group.code, name: group.name },
    timeframe,
    brickPct: Number(brickPct).toFixed(4),
    points: points.map((p) => ({
      sessionDate: p.sessionDate,
      totalMembers: p.totalMembers,
      eligibleMembers: p.eligibleMembers,
      positiveBricks: p.positiveBricks,
      negativeBricks: p.negativeBricks,
      unchangedBricks: p.unchangedBricks,
      positivePct: Number(p.positivePct).toFixed(4),
      sma5PositivePct: p.sma5PositivePct ? Number(p.sma5PositivePct).toFixed(4) : null,
    })),
    page: { limit, hasMore, nextCursor: null },
    meta: {
      computedAt: new Date(latestComputedAt).toISOString(),
      isStale,
    },
  };
}

export async function getLatestBreadth(
  c: pg.ClientBase,
  opts: {
    timeframe?: string | undefined;
    brickPct?: number | undefined;
    groupType?: string | undefined;
  } = {},
) {
  const timeframe = opts.timeframe ?? '1D';
  const brickPct = opts.brickPct ?? 1;

  let groupFilter = '';
  const params: unknown[] = [timeframe, brickPct];
  if (opts.groupType) {
    groupFilter = 'and g.group_type = $3';
    params.push(opts.groupType);
  }

  const { rows } = await c.query<{
    groupId: string;
    groupCode: string;
    groupName: string;
    groupType: string;
    sessionDate: string;
    totalMembers: number;
    eligibleMembers: number;
    positiveBricks: number;
    negativeBricks: number;
    unchangedBricks: number;
    positivePct: string;
    sma5PositivePct: string | null;
  }>(
    `select distinct on (b.group_id)
       b.group_id::text as "groupId",
       g.code as "groupCode",
       g.name as "groupName",
       g.group_type as "groupType",
       b.session_date::text as "sessionDate",
       b.total_members as "totalMembers",
       b.eligible_members as "eligibleMembers",
       b.positive_bricks as "positiveBricks",
       b.negative_bricks as "negativeBricks",
       b.unchanged_bricks as "unchangedBricks",
       b.positive_pct::text as "positivePct",
       b.sma5_positive_pct::text as "sma5PositivePct"
     from an.breadth_snapshot b
     join ref.market_group g on g.id = b.group_id
    where b.timeframe = $1
      and b.brick_pct = $2
      ${groupFilter}
    order by b.group_id, b.session_date desc`,
    params,
  );

  const asOfDate = rows.length > 0 ? rows[0]!.sessionDate : new Date().toISOString().slice(0, 10);

  return {
    asOfDate,
    timeframe,
    brickPct: Number(brickPct).toFixed(4),
    items: rows.map((r) => ({
      groupId: r.groupId,
      groupCode: r.groupCode,
      groupName: r.groupName,
      groupType: r.groupType,
      sessionDate: r.sessionDate,
      totalMembers: r.totalMembers,
      eligibleMembers: r.eligibleMembers,
      positiveBricks: r.positiveBricks,
      negativeBricks: r.negativeBricks,
      unchangedBricks: r.unchangedBricks,
      positivePct: Number(r.positivePct).toFixed(4),
      sma5PositivePct: r.sma5PositivePct ? Number(r.sma5PositivePct).toFixed(4) : null,
    })),
  };
}

export async function getSectorPerformance(c: pg.ClientBase, asOfDate?: string) {
  let asOf = asOfDate;
  if (!asOf) {
    const { rows: maxRows } = await c.query<{ max_date: string | null }>(
      `select to_char(max(session_date), 'YYYY-MM-DD') as max_date from md.market_bar where timeframe = '1D'`,
    );
    asOf = maxRows[0]?.max_date ?? new Date().toISOString().slice(0, 10);
  }

  // Query sector advance/decline ratio and average change pct from 1D market bars
  // joined with sector breadth from an.breadth_snapshot where available
  const { rows } = await c.query<{
    sectorCode: string;
    sectorName: string;
    advances: string;
    declines: string;
    avgChangePct: string | null;
    positiveBreadthPct: string | null;
  }>(
    `with sector_bars as (
       select
         s.id as sector_id,
         s.code as sector_code,
         s.name as sector_name,
         b.close,
         coalesce(prev_bar.close, b.open) as prev_close,
         case
           when coalesce(prev_bar.close, b.open) > 0
             then ((b.close - coalesce(prev_bar.close, b.open)) / coalesce(prev_bar.close, b.open) * 100)
           else 0
         end as change_pct
       from ref.sector s
       join ref.instrument_sector_membership ism on ism.sector_id = s.id
         and ism.effective_from <= $1::date
         and (ism.effective_to is null or ism.effective_to > $1::date)
       join ref.instrument i on i.id = ism.instrument_id and i.status = 'ACTIVE'
       join md.market_bar b on b.instrument_id = i.id
         and b.session_date = $1::date
         and b.timeframe = '1D'
         and b.quality_status <> 'QUARANTINED'
         and b.is_partial = false
       left join lateral (
         select pb.close
           from md.market_bar pb
          where pb.instrument_id = b.instrument_id
            and pb.timeframe = '1D'
            and pb.session_date < b.session_date
            and pb.quality_status <> 'QUARANTINED'
            and pb.is_partial = false
          order by pb.session_date desc
          limit 1
       ) prev_bar on true
     ),
     sector_stats as (
       select
         sector_id,
         sector_code,
         sector_name,
         count(*) filter (where close > prev_close) as advances,
         count(*) filter (where close < prev_close) as declines,
         avg(change_pct) as avg_change_pct
       from sector_bars
       group by sector_id, sector_code, sector_name
     ),
     sector_breadth as (
       select distinct on (g.code)
         g.code as group_code,
         case
           when g.code like 'SECTOR_%' then substring(g.code from 8)
           else g.code
         end as sector_code,
         bs.positive_pct
       from ref.market_group g
       join an.breadth_snapshot bs on bs.group_id = g.id
         and bs.timeframe = '1D'
         and bs.brick_pct = 1
         and bs.session_date <= $1::date
       where g.group_type = 'SECTOR'
       order by g.code, bs.session_date desc
     )
     select
       s.code as "sectorCode",
       s.name as "sectorName",
       coalesce(st.advances, 0)::text as advances,
       coalesce(st.declines, 0)::text as declines,
       st.avg_change_pct::text as "avgChangePct",
       sb.positive_pct::text as "positiveBreadthPct"
     from ref.sector s
     left join sector_stats st on st.sector_id = s.id
     left join sector_breadth sb on (sb.sector_code = s.code or sb.group_code = s.code)
     where s.is_active = true
     order by s.name asc`,
    [asOf],
  );

  return {
    asOfDate: asOf,
    items: rows.map((r) => {
      const adv = parseInt(r.advances, 10);
      const dec = parseInt(r.declines, 10);
      const adRatio = dec > 0 ? (adv / dec).toFixed(6) : adv > 0 ? (adv / 1).toFixed(6) : null;
      return {
        sectorCode: r.sectorCode,
        sectorName: r.sectorName,
        advanceDeclineRatio: adRatio,
        averageChangePct: r.avgChangePct ? Number(r.avgChangePct).toFixed(6) : null,
        positiveBreadthPct: r.positiveBreadthPct ? Number(r.positiveBreadthPct).toFixed(6) : null,
      };
    }),
  };
}
