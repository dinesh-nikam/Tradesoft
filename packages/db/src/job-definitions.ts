// 03 §5.3: the single catalogue of core job definitions. The worker and the scheduler both build their
// registry from here, so a schedule can never name a job type one process knows and the other does not.
import { analyticsJobs } from './analytics/handlers.ts';
import { backtestExecuteJob, backtestSweepJob } from './backtest/jobs.ts';
import { canonicalJobs } from './canonical/handlers.ts';
import { executionDailyAttributionJob, executionPremarketReadinessJob } from './execution/jobs.ts';
import { ingestionJobs } from './ingestion/handlers.ts';
import { jobRegistry, type JobRegistry } from './jobs.ts';
import { evaluateAlertSignalsJob } from './trades/alert-signals.ts';

/** Every job type a core process can execute. `ops.send_email` belongs to the worker's mail transport. */
export const CORE_JOB_TYPES = [
  'alerts.evaluate_signals',
  'analytics.compute_breadth',
  'analytics.compute_indicator_snapshot',
  'analytics.compute_indicators',
  'analytics.compute_renko',
  'analytics.compute_rs',
  'analytics.cross_check_external',
  'backtest.execute',
  'backtest.sweep',
  'execution.daily_attribution',
  'execution.premarket_readiness',
  'group.materialise_dynamic',
  'ingestion.parse_validate',
  'ingestion.persist_bars',
  'ingestion.reconcile',
  'marketdata.compute_52w_stats',
  'marketdata.derive_timeframes',
  'marketdata.rebuild_adjustments',
  'marketdata.refresh_daily_snapshot',
  'scanner.execute',
] as const;

export function coreJobDefinitions(options: { importRoot: string }) {
  return [
    ...ingestionJobs({ importRoot: options.importRoot }).jobs,
    ...canonicalJobs().jobs,
    ...analyticsJobs().jobs,
    backtestExecuteJob(),
    backtestSweepJob(),
    executionDailyAttributionJob(),
    executionPremarketReadinessJob(),
    evaluateAlertSignalsJob(),
  ];
}

export function coreJobRegistry(options: { importRoot: string }): JobRegistry {
  return jobRegistry(...coreJobDefinitions(options));
}

/** True when a job type in `ops.job_schedule` has a definition a worker can claim. */
export function isCoreJobType(type: string): boolean {
  return (CORE_JOB_TYPES as readonly string[]).includes(type);
}
