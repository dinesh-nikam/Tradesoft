import type pg from 'pg';
import { DomainError } from '@tradesoft/domain';
import { dynamicGroupRule, type DynamicGroupRule } from '@tradesoft/contracts';

/**
 * Compiles a dynamic group rule into a safe SQL WHERE predicate and parameter list.
 */
export function compileDynamicRule(
  rule: DynamicGroupRule,
  asOfDate: string,
  startParamIdx = 1,
): { sql: string; params: unknown[] } {
  let paramIdx = startParamIdx;
  const params: unknown[] = [];
  const clauses: string[] = [];

  for (const pred of rule.predicates) {
    switch (pred.type) {
      case 'EXCHANGE': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.exchange);
        clauses.push(`i.exchange_id in (select id from ref.exchange where code = ${p1})`);
        break;
      }
      case 'SECTOR': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.sectorCode);
        const pDate = `$${paramIdx++}`;
        params.push(asOfDate);
        clauses.push(
          `exists (select 1 from ref.instrument_sector_membership ism
             join ref.sector s on s.id = ism.sector_id
            where ism.instrument_id = i.id
              and s.code = ${p1}
              and ism.effective_from <= ${pDate}::date
              and (ism.effective_to is null or ism.effective_to > ${pDate}::date))`,
        );
        break;
      }
      case 'INDEX': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.indexSymbol);
        const pDate = `$${paramIdx++}`;
        params.push(asOfDate);
        clauses.push(
          `exists (select 1 from ref.index_membership im
             join ref.instrument idx on idx.id = im.index_instrument_id
            where im.member_instrument_id = i.id
              and idx.symbol = ${p1}
              and im.effective_from <= ${pDate}::date
              and (im.effective_to is null or im.effective_to > ${pDate}::date))`,
        );
        break;
      }
      case 'INSTRUMENT_TYPE': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.instrumentType);
        clauses.push(`i.instrument_type = ${p1}`);
        break;
      }
      case 'STATUS': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.status);
        clauses.push(`i.status = ${p1}`);
        break;
      }
      case 'SYMBOL_IN': {
        const p1 = `$${paramIdx++}`;
        params.push(pred.symbols);
        clauses.push(`i.symbol = any(${p1}::text[])`);
        break;
      }
      case 'SYMBOL_PREFIX': {
        const p1 = `$${paramIdx++}`;
        params.push(`${pred.prefix}%`);
        clauses.push(`i.symbol like ${p1}`);
        break;
      }
      default: {
        throw new DomainError('GROUP_DYNAMIC_RULE_INVALID', `Unknown predicate type`);
      }
    }
  }

  const joinOperator = rule.combinator === 'OR' ? ' or ' : ' and ';
  const sql = clauses.length > 0 ? `(${clauses.join(joinOperator)})` : 'true';

  return { sql, params };
}

/**
 * Resolves the dynamic rule of a group as of a given date (04 §6.6, E10.3).
 * Returns the matching instrument IDs without mutating membership.
 */
export async function resolveDynamicGroup(
  c: pg.ClientBase,
  groupId: string,
  asOfDate: string,
): Promise<string[]> {
  const { rows } = await c.query<{
    id: string;
    isDynamic: boolean;
    dynamicRule: unknown;
  }>(
    `select id, is_dynamic as "isDynamic", dynamic_rule as "dynamicRule"
       from ref.market_group
      where id = $1`,
    [groupId],
  );

  if (rows.length === 0) {
    throw new DomainError('GROUP_NOT_FOUND', `Group ${groupId} not found`);
  }

  const group = rows[0]!;
  if (!group.isDynamic || !group.dynamicRule) {
    throw new DomainError('GROUP_DYNAMIC_RULE_INVALID', `Group is not a dynamic group or has no rule`);
  }

  const parsed = dynamicGroupRule.safeParse(group.dynamicRule);
  if (!parsed.success) {
    throw new DomainError(
      'GROUP_DYNAMIC_RULE_INVALID',
      `Dynamic rule does not compile: ${parsed.error.message}`,
    );
  }

  const compiled = compileDynamicRule(parsed.data, asOfDate, 1);
  const params = [...compiled.params];

  const hasExplicitStatus = parsed.data.predicates.some((p) => p.type === 'STATUS');
  let statusFilter = '';
  if (!hasExplicitStatus) {
    const nextIdx = params.length + 1;
    params.push(asOfDate);
    statusFilter = `and i.status = 'ACTIVE' and (i.delisting_date is null or i.delisting_date > $${nextIdx}::date) and not i.is_synthetic`;
  }

  const querySql = `select distinct i.id::text as id
                      from ref.instrument i
                     where ${compiled.sql} ${statusFilter}
                     order by 1`;

  const { rows: result } = await c.query<{ id: string }>(querySql, params);
  return result.map((r) => r.id);
}

/**
 * Materialises the dynamic group's membership into ref.market_group_member as of a given date (03 §5.3, E10.3).
 * Takes an advisory transaction lock so concurrent materialisations queue cleanly.
 * Membership changes take effect strictly on asOfDate, preserving prior history.
 */
export async function materialiseDynamicGroup(
  c: pg.ClientBase,
  groupId: string,
  asOfDate: string,
): Promise<{ added: number; removed: number; total: number }> {
  // Advisory lock per group
  await c.query(`select pg_advisory_xact_lock(ops.lock_key_64('group:' || $1))`, [groupId]);

  const targetIds = await resolveDynamicGroup(c, groupId, asOfDate);
  const targetIdSet = new Set(targetIds);

  // Load currently active members as of asOfDate
  const { rows: activeRows } = await c.query<{
    instrumentId: string;
    addedOn: string;
  }>(
    `select instrument_id::text as "instrumentId", added_on::text as "addedOn"
       from ref.market_group_member
      where group_id = $1
        and added_on <= $2::date
        and (removed_on is null or removed_on > $2::date)`,
    [groupId, asOfDate],
  );

  const activeIdSet = new Set(activeRows.map((r) => r.instrumentId));

  // Removals: active on asOfDate, but not in targetIdSet
  let removedCount = 0;
  for (const row of activeRows) {
    if (!targetIdSet.has(row.instrumentId)) {
      // Soft-close membership at asOfDate
      await c.query(
        `update ref.market_group_member
            set removed_on = $2::date
          where group_id = $1
            and instrument_id = $3
            and added_on = $4::date`,
        [groupId, asOfDate, row.instrumentId, row.addedOn],
      );
      removedCount++;
    }
  }

  // Additions: in targetIdSet, but not currently active on asOfDate
  let addedCount = 0;
  for (const id of targetIds) {
    if (!activeIdSet.has(id)) {
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on, removed_on)
         values ($1, $2, $3::date, null)
         on conflict (group_id, instrument_id, added_on)
         do update set removed_on = null`,
        [groupId, id, asOfDate],
      );
      addedCount++;
    }
  }

  return { added: addedCount, removed: removedCount, total: targetIds.length };
}
