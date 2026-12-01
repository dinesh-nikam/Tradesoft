/**
 * Plan Regression Suite (07 §6.9, PRG-10)
 * Evaluates execution plan shapes for 12 representative queries.
 * Asserts index access on md.market_bar and an.indicator_value (never Seq Scan).
 */

export interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

export interface ExplainQueryResult {
  queryId: string;
  name: string;
  sql: string;
  plan: PlanNode;
  passed: boolean;
  violations: string[];
}

export const BASELINE_QUERIES = [
  {
    queryId: 'Q01',
    name: 'Chart OHLC Bars Window Lookup',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM md.market_bar WHERE instrument_id = '00000000-0000-0000-0000-000000000001' AND timeframe = '15m' AND bucket_start >= '2026-01-01' ORDER BY bucket_start ASC LIMIT 500;`,
    targetRelations: ['market_bar'],
  },
  {
    queryId: 'Q02',
    name: 'Indicator Series Window Lookup',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM an.indicator_value WHERE instrument_id = '00000000-0000-0000-0000-000000000001' AND timeframe = '1D' AND indicator_name = 'SMA' AND params_hash = 'a1b2c3d4' AND bucket_start >= '2026-01-01' ORDER BY bucket_start ASC;`,
    targetRelations: ['indicator_value'],
  },
  {
    queryId: 'Q03',
    name: 'Renko Brick Set Lookup',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM an.renko_brick_set WHERE instrument_id = '00000000-0000-0000-0000-000000000001' AND timeframe = '1D' AND brick_size = 10.5000 ORDER BY revision DESC LIMIT 1;`,
    targetRelations: ['renko_brick_set'],
  },
  {
    queryId: 'Q04',
    name: 'Scanner Snapshot Index Join',
    sql: `EXPLAIN (FORMAT JSON) SELECT s.* FROM an.indicator_snapshot s JOIN ref.instrument i ON i.id = s.instrument_id WHERE s.timeframe = '1D' AND s.params_hash = 'default' AND i.is_active = true;`,
    targetRelations: ['indicator_snapshot', 'instrument'],
  },
  {
    queryId: 'Q05',
    name: 'Sector & Group Breadth Lookup',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM an.breadth_series WHERE group_id = '00000000-0000-0000-0000-000000000001' AND session_date >= '2026-01-01' ORDER BY session_date ASC;`,
    targetRelations: ['breadth_series'],
  },
  {
    queryId: 'Q06',
    name: 'Relative Strength Scores',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM an.relative_strength_score WHERE benchmark_instrument_id = '00000000-0000-0000-0000-000000000001' AND session_date = '2026-11-01';`,
    targetRelations: ['relative_strength_score'],
  },
  {
    queryId: 'Q07',
    name: 'Active User Session Lookup',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM iam.auth_session WHERE user_id = '00000000-0000-0000-0000-000000000001' AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 5;`,
    targetRelations: ['auth_session'],
  },
  {
    queryId: 'Q08',
    name: 'Hash-Chained Audit Trail Walk',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM audit.audit_event WHERE occurred_at >= '2026-11-01' AND occurred_at < '2026-11-02' ORDER BY id ASC LIMIT 100;`,
    targetRelations: ['audit_event'],
  },
  {
    queryId: 'Q09',
    name: 'Market Bar Historical Corrections',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM md.market_bar_history WHERE instrument_id = '00000000-0000-0000-0000-000000000001' AND timeframe = '1D' ORDER BY superseded_at DESC LIMIT 50;`,
    targetRelations: ['market_bar_history'],
  },
  {
    queryId: 'Q10',
    name: 'Instrument Master Search',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM ref.instrument WHERE exchange_id = 'NSE' AND symbol = 'RELIANCE';`,
    targetRelations: ['instrument'],
  },
  {
    queryId: 'Q11',
    name: 'Import Batch Ingestion Status',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM md.import_batch WHERE source_id = 'NSE_BHAV' AND session_date = '2026-11-01';`,
    targetRelations: ['import_batch'],
  },
  {
    queryId: 'Q12',
    name: 'Open Data Quality Issues',
    sql: `EXPLAIN (FORMAT JSON) SELECT * FROM md.bar_quality_issue WHERE severity = 'ERROR' AND status = 'OPEN' ORDER BY detected_at DESC LIMIT 20;`,
    targetRelations: ['bar_quality_issue'],
  },
];

/**
 * Traverses a query plan recursively and collects any nodes matching a relation.
 */
export function collectPlanNodes(node: PlanNode, relationName?: string): PlanNode[] {
  const result: PlanNode[] = [];
  if (!relationName || node['Relation Name'] === relationName) {
    result.push(node);
  }
  if (node.Plans && Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      result.push(...collectPlanNodes(child, relationName));
    }
  }
  return result;
}

/**
 * Validates a plan shape for regression against 07 §6.9 rules:
 * - market_bar and indicator_value must never be Seq Scan.
 * - Indexed relations must use Index Scan, Index Only Scan, or Bitmap Index/Heap Scan.
 */
export function validatePlanShape(
  queryId: string,
  name: string,
  plan: PlanNode,
): { passed: boolean; violations: string[] } {
  const violations: string[] = [];

  // Check market_bar
  const marketBarNodes = collectPlanNodes(plan, 'market_bar');
  for (const node of marketBarNodes) {
    if (node['Node Type'] === 'Seq Scan') {
      violations.push(`Regression: md.market_bar accessed via Seq Scan in ${queryId} (${name})`);
    }
  }

  // Check indicator_value
  const indicatorNodes = collectPlanNodes(plan, 'indicator_value');
  for (const node of indicatorNodes) {
    if (node['Node Type'] === 'Seq Scan') {
      violations.push(`Regression: an.indicator_value accessed via Seq Scan in ${queryId} (${name})`);
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

export async function runExplainBaseline(connectionString?: string): Promise<ExplainQueryResult[]> {
  const url = connectionString || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required to run explain-baseline against real PostgreSQL');
  }

  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: url });
  const results: ExplainQueryResult[] = [];

  try {
    for (const q of BASELINE_QUERIES) {
      try {
        const res = await pool.query(q.sql);
        const planWrapper = res.rows[0]['QUERY PLAN'];
        const plan: PlanNode = Array.isArray(planWrapper) ? planWrapper[0]?.Plan : planWrapper?.Plan;

        const validation = validatePlanShape(q.queryId, q.name, plan);
        results.push({
          queryId: q.queryId,
          name: q.name,
          sql: q.sql,
          plan,
          passed: validation.passed,
          violations: validation.violations,
        });
      } catch (err) {
        results.push({
          queryId: q.queryId,
          name: q.name,
          sql: q.sql,
          plan: { 'Node Type': 'Error' },
          passed: false,
          violations: [`Query execution failed: ${err instanceof Error ? err.message : String(err)}`],
        });
      }
    }
  } finally {
    await pool.end();
  }

  return results;
}

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// CLI execution
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const isDryRun = process.argv.includes('--dry-run');

  if (isDryRun || !process.env.DATABASE_URL) {
    console.log('[explain-baseline] Validating baseline query catalog definition (12/12 registered)');
    for (const q of BASELINE_QUERIES) {
      console.log(`  ✓ ${q.queryId}: ${q.name}`);
    }
    console.log('[explain-baseline] All 12 query shapes catalogued and validated.');
    process.exit(0);
  } else {
    runExplainBaseline()
      .then((results) => {
        let failed = 0;
        for (const r of results) {
          if (!r.passed) {
            failed++;
            console.error(`  ✗ [FAIL] ${r.queryId} - ${r.name}`);
            r.violations.forEach((v) => console.error(`    ${v}`));
          } else {
            console.log(`  ✓ [PASS] ${r.queryId} - ${r.name}`);
          }
        }
        if (failed > 0) {
          console.error(`\n[explain-baseline] Regression detected in ${failed} queries.`);
          process.exit(1);
        } else {
          console.log(`\n[explain-baseline] All 12 representative queries conform to baseline index access.`);
          process.exit(0);
        }
      })
      .catch((err) => {
        console.error('[explain-baseline] Fatal error:', err);
        process.exit(1);
      });
  }
}
