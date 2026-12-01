import type {
  ScannerAllowedTimeframe,
  ScannerConditionTree,
  ScannerLogicalNode,
  ScannerNode,
  ScannerUniverse,
} from './types.ts';
import { SCANNER_CONDITION_REGISTRY, type BindCollector, type ConditionCompileContext } from './registry.ts';
import { validateConditionTree, validateUniverse } from './validator.ts';

export interface CompileScannerOptions {
  universe: ScannerUniverse;
  timeframe: ScannerAllowedTimeframe;
  conditions: ScannerConditionTree;
  parameters?: Record<string, unknown>;
  asOf?: Date | string;
  limit?: number;
  skipValidation?: boolean;
}

export interface CompiledScanner {
  sql: string;
  params: unknown[];
  usedIndexes: string[];
  warnings: string[];
  displayColumns: string[];
}

export class SqlBindCollector implements BindCollector {
  private readonly _params: unknown[] = [];

  add(value: unknown): string {
    this._params.push(value);
    return `$${this._params.length}`;
  }

  get params(): unknown[] {
    return this._params;
  }
}

export function compileScanner(options: CompileScannerOptions): CompiledScanner {
  const { universe, timeframe, conditions, parameters = {}, asOf, limit, skipValidation = false } = options;

  // 1. Validation (unless explicitly bypassed by fuzzer / internal callers)
  if (!skipValidation) {
    validateUniverse(universe);
    validateConditionTree(conditions, timeframe);
  }

  const binds = new SqlBindCollector();
  const warnings: string[] = [];
  const usedIndexes: string[] = ['ix_indicator_snapshot_scan'];
  const displayColumnsSet = new Set<string>(['close', 'volume']);

  // Check if MTF snapshot join is needed
  let mtfTimeframe: ScannerAllowedTimeframe | null = null;
  function findMtf(node: ScannerNode): void {
    if ('op' in node && Array.isArray((node as ScannerLogicalNode).children)) {
      for (const child of (node as ScannerLogicalNode).children) {
        findMtf(child);
      }
      return;
    }
    const leaf = node as Record<string, unknown>;
    if (leaf.type === 'MTF_ALIGN') {
      mtfTimeframe = String(leaf.other_timeframe ?? '1W') as ScannerAllowedTimeframe;
    } else if (typeof leaf.timeframe === 'string' && leaf.timeframe !== timeframe) {
      mtfTimeframe = leaf.timeframe as ScannerAllowedTimeframe;
    }
  }
  findMtf(conditions.root);

  // 2. Universe Joins & Filters
  const universeJoins: string[] = [];
  const universeWheres: string[] = [];

  const asOfDate = asOf
    ? asOf instanceof Date
      ? asOf
      : new Date(asOf)
    : new Date('9999-12-31T23:59:59.999Z');
  const asOfParam = binds.add(asOfDate.toISOString());

  if (universe.type === 'GROUP') {
    const codeParam = binds.add(universe.code);
    universeJoins.push(`
      join ref.market_group_member gm
        on gm.instrument_id = s.instrument_id
       and gm.group_id = (select mg.id from ref.market_group mg where mg.code = ${codeParam})
       and gm.added_on <= ${asOfParam}::date
       and (gm.removed_on is null or gm.removed_on > ${asOfParam}::date)
    `);
  } else if (universe.type === 'INDEX') {
    const symbolParam = binds.add(universe.symbol);
    universeJoins.push(`
      join ref.index_membership im
        on im.instrument_id = s.instrument_id
       and im.index_instrument_id = (select idx.id from ref.instrument idx where idx.symbol = ${symbolParam})
       and im.effective_from <= ${asOfParam}::date
       and (im.effective_to is null or im.effective_to > ${asOfParam}::date)
    `);
  } else if (universe.type === 'INSTRUMENTS') {
    const idsParam = binds.add(universe.ids);
    universeWheres.push(`s.instrument_id = any(${idsParam}::uuid[])`);
  } else if (universe.type === 'ALL') {
    const exchParam = binds.add(universe.exchange);
    const typeParam = binds.add(universe.instrumentType);
    universeWheres.push(`i.exchange_id = (select ex.id from ref.exchange ex where ex.code = ${exchParam})`);
    universeWheres.push(`i.instrument_type = ${typeParam}`);
  }

  // Active instruments only
  universeWheres.push(`i.status = 'ACTIVE'`);

  // Exclude synthetics unless explicitly opted in
  const includeSynthetic = universe.includeSynthetic === true;
  const includeSynthParam = binds.add(includeSynthetic);
  universeWheres.push(`(i.is_synthetic = false or ${includeSynthParam}::boolean = true)`);

  // Base snapshot timeframe
  const tfParam = binds.add(timeframe);
  universeWheres.push(`s.timeframe = ${tfParam}`);

  // MTF join
  if (mtfTimeframe) {
    const mtfTfParam = binds.add(mtfTimeframe);
    universeJoins.push(`
      left join an.indicator_snapshot mtf
        on mtf.instrument_id = s.instrument_id
       and mtf.timeframe = ${mtfTfParam}
    `);
    warnings.push(`Multi-timeframe condition joins secondary snapshot on ${mtfTimeframe}`);
  }

  // 3. Compile Condition Tree
  function compileNode(node: ScannerNode): string {
    if ('op' in node && Array.isArray((node as ScannerLogicalNode).children)) {
      const logical = node as ScannerLogicalNode;
      const childSqls = logical.children.map((c: ScannerNode) => compileNode(c));
      const opStr = logical.op === 'OR' ? ' or ' : ' and ';
      return `(${childSqls.join(opStr)})`;
    }

    const leaf = node as Record<string, unknown>;
    const type = String(leaf.type);
    const def = SCANNER_CONDITION_REGISTRY[type];
    if (!def) {
      throw new Error(`Registry condition definition missing: ${type}`);
    }

    // Register display columns
    for (const col of def.displayColumns) {
      displayColumnsSet.add(col);
    }

    // Merge default params, stored node params, and runtime parameters
    const mergedParams: Record<string, unknown> = {
      ...def.fixedParams,
      ...leaf,
      ...parameters,
    };

    const ctx: ConditionCompileContext = {
      binds,
      params: mergedParams,
      baseTableAlias: 's',
      instrumentTableAlias: 'i',
      mtfTableAlias: 'mtf',
      ...(leaf.timeframe ? { conditionTimeframe: leaf.timeframe as ScannerAllowedTimeframe } : {}),
    };

    const fragment = def.compile(ctx);
    return `(${fragment})`;
  }

  const conditionsSql = compileNode(conditions.root);

  // 4. Assemble SELECT columns for matched values JSON
  const displayColumns = Array.from(displayColumnsSet);
  const jsonPairs: string[] = [];
  for (const col of displayColumns) {
    jsonPairs.push(`'${col}', s.${col}::text`);
  }
  const jsonExpr = `jsonb_build_object(${jsonPairs.join(', ')})`;

  // 5. Final SQL Assembly
  const whereClauses = [...universeWheres, conditionsSql];
  const limitClause = typeof limit === 'number' && limit > 0 ? `limit ${binds.add(limit)}` : '';

  const sql = `
select
  s.instrument_id,
  i.symbol,
  i.name as instrument_name,
  e.code as exchange_code,
  row_number() over (order by s.close desc, i.symbol asc) as rank,
  ${jsonExpr} as values
from an.indicator_snapshot s
join ref.instrument i on i.id = s.instrument_id
join ref.exchange e on e.id = i.exchange_id
${universeJoins.join('\n')}
where ${whereClauses.join(' and ')}
order by rank asc
${limitClause}
  `.trim();

  return {
    sql,
    params: binds.params,
    usedIndexes,
    warnings,
    displayColumns,
  };
}
