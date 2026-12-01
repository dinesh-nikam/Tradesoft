// 07 §4.4: Complete Prometheus metrics catalogue with strict cardinality discipline,
// declared histogram buckets, and exposition generation.

export type MetricType = 'counter' | 'gauge' | 'histogram';

export interface MetricDefinition {
  name: string;
  type: MetricType;
  help: string;
  labelNames?: readonly string[];
  buckets?: readonly number[];
}

export type LabelValues = Record<string, string | number>;

export class Counter {
  readonly #name: string;
  readonly #help: string;
  readonly #labelNames: readonly string[];
  readonly #values = new Map<string, number>();

  constructor(def: MetricDefinition) {
    this.#name = def.name;
    this.#help = def.help;
    this.#labelNames = def.labelNames ?? [];
  }

  get name(): string {
    return this.#name;
  }

  get help(): string {
    return this.#help;
  }

  inc(labelsOrAmount?: LabelValues | number, amount = 1): void {
    let lbl: LabelValues = {};
    let val = amount;
    if (typeof labelsOrAmount === 'number') {
      val = labelsOrAmount;
    } else if (labelsOrAmount) {
      lbl = labelsOrAmount;
    }
    const key = this.#serializeLabels(lbl);
    this.#values.set(key, (this.#values.get(key) ?? 0) + val);
  }

  get(labels: LabelValues = {}): number {
    return this.#values.get(this.#serializeLabels(labels)) ?? 0;
  }

  reset(): void {
    this.#values.clear();
  }

  collect(): { labels: LabelValues; value: number }[] {
    const results: { labels: LabelValues; value: number }[] = [];
    for (const [key, value] of this.#values) {
      results.push({ labels: this.#deserializeLabels(key), value });
    }
    return results;
  }

  #serializeLabels(labels: LabelValues): string {
    if (this.#labelNames.length === 0) return '';
    return this.#labelNames.map((name) => `${name}="${labels[name] ?? ''}"`).join(',');
  }

  #deserializeLabels(key: string): LabelValues {
    if (!key) return {};
    const obj: LabelValues = {};
    const matches = key.matchAll(/([a-zA-Z0-9_]+)="([^"]*)"/g);
    for (const match of matches) {
      obj[match[1]!] = match[2]!;
    }
    return obj;
  }
}

export class Gauge {
  readonly #name: string;
  readonly #help: string;
  readonly #labelNames: readonly string[];
  readonly #values = new Map<string, number>();

  constructor(def: MetricDefinition) {
    this.#name = def.name;
    this.#help = def.help;
    this.#labelNames = def.labelNames ?? [];
  }

  get name(): string {
    return this.#name;
  }

  get help(): string {
    return this.#help;
  }

  set(labelsOrValue: LabelValues | number, value?: number): void {
    let lbl: LabelValues = {};
    let val = 0;
    if (typeof labelsOrValue === 'number') {
      val = labelsOrValue;
    } else {
      lbl = labelsOrValue;
      val = value ?? 0;
    }
    const key = this.#serializeLabels(lbl);
    this.#values.set(key, val);
  }

  inc(labelsOrAmount?: LabelValues | number, amount = 1): void {
    let lbl: LabelValues = {};
    let val = amount;
    if (typeof labelsOrAmount === 'number') {
      val = labelsOrAmount;
    } else if (labelsOrAmount) {
      lbl = labelsOrAmount;
    }
    const key = this.#serializeLabels(lbl);
    this.#values.set(key, (this.#values.get(key) ?? 0) + val);
  }

  dec(labelsOrAmount?: LabelValues | number, amount = 1): void {
    this.inc(labelsOrAmount, -amount);
  }

  get(labels: LabelValues = {}): number {
    return this.#values.get(this.#serializeLabels(labels)) ?? 0;
  }

  reset(): void {
    this.#values.clear();
  }

  collect(): { labels: LabelValues; value: number }[] {
    const results: { labels: LabelValues; value: number }[] = [];
    for (const [key, value] of this.#values) {
      results.push({ labels: this.#deserializeLabels(key), value });
    }
    return results;
  }

  #serializeLabels(labels: LabelValues): string {
    if (this.#labelNames.length === 0) return '';
    return this.#labelNames.map((name) => `${name}="${labels[name] ?? ''}"`).join(',');
  }

  #deserializeLabels(key: string): LabelValues {
    if (!key) return {};
    const obj: LabelValues = {};
    const matches = key.matchAll(/([a-zA-Z0-9_]+)="([^"]*)"/g);
    for (const match of matches) {
      obj[match[1]!] = match[2]!;
    }
    return obj;
  }
}

interface HistogramState {
  count: number;
  sum: number;
  bucketCounts: number[];
}

export class Histogram {
  readonly #name: string;
  readonly #help: string;
  readonly #labelNames: readonly string[];
  readonly #buckets: readonly number[];
  readonly #states = new Map<string, HistogramState>();

  constructor(def: MetricDefinition) {
    this.#name = def.name;
    this.#help = def.help;
    this.#labelNames = def.labelNames ?? [];
    this.#buckets = [...(def.buckets ?? [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10])].sort(
      (a, b) => a - b,
    );
  }

  get name(): string {
    return this.#name;
  }

  get help(): string {
    return this.#help;
  }

  get buckets(): readonly number[] {
    return this.#buckets;
  }

  observe(labelsOrValue: LabelValues | number, value?: number): void {
    let lbl: LabelValues = {};
    let val = 0;
    if (typeof labelsOrValue === 'number') {
      val = labelsOrValue;
    } else {
      lbl = labelsOrValue;
      val = value ?? 0;
    }
    const key = this.#serializeLabels(lbl);
    let state = this.#states.get(key);
    if (!state) {
      state = {
        count: 0,
        sum: 0,
        bucketCounts: new Array(this.#buckets.length).fill(0),
      };
      this.#states.set(key, state);
    }

    state.count++;
    state.sum += val;
    for (let i = 0; i < this.#buckets.length; i++) {
      if (val <= this.#buckets[i]!) {
        const current = state.bucketCounts[i] ?? 0;
        state.bucketCounts[i] = current + 1;
      }
    }
  }

  get(labels: LabelValues = {}): HistogramState | undefined {
    return this.#states.get(this.#serializeLabels(labels));
  }

  reset(): void {
    this.#states.clear();
  }

  collect(): { labels: LabelValues; state: HistogramState }[] {
    const results: { labels: LabelValues; state: HistogramState }[] = [];
    for (const [key, state] of this.#states) {
      results.push({ labels: this.#deserializeLabels(key), state });
    }
    return results;
  }

  #serializeLabels(labels: LabelValues): string {
    if (this.#labelNames.length === 0) return '';
    return this.#labelNames.map((name) => `${name}="${labels[name] ?? ''}"`).join(',');
  }

  #deserializeLabels(key: string): LabelValues {
    if (!key) return {};
    const obj: LabelValues = {};
    const matches = key.matchAll(/([a-zA-Z0-9_]+)="([^"]*)"/g);
    for (const match of matches) {
      obj[match[1]!] = match[2]!;
    }
    return obj;
  }
}

// 07 §4.4 declared buckets
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.4, 0.75, 1, 2.5, 5,
] as const;

export const JOB_DURATION_BUCKETS = [0.1, 0.5, 1, 5, 15, 30, 60, 300, 900, 1800] as const;

export const DB_POOL_WAIT_BUCKETS = [0.001, 0.005, 0.025, 0.1, 0.5, 1, 5] as const;
export const DB_QUERY_DURATION_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5] as const;
export const INGESTION_BATCH_BUCKETS = [0.1, 0.5, 1, 5, 15, 30, 60, 120] as const;
export const SCANNER_RUN_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5] as const;
export const SCANNER_ROWS_BUCKETS = [100, 500, 2000, 10000, 50000, 200000, 1000000, 5000000] as const;
export const HTTP_BODY_BYTES_BUCKETS = [
  1024, 4096, 16384, 65536, 262144, 1048576, 5242880, 20971520,
] as const;

export class MetricsRegistry {
  readonly #counters = new Map<string, Counter>();
  readonly #gauges = new Map<string, Gauge>();
  readonly #histograms = new Map<string, Histogram>();

  registerCounter(def: MetricDefinition): Counter {
    const c = new Counter(def);
    this.#counters.set(def.name, c);
    return c;
  }

  registerGauge(def: MetricDefinition): Gauge {
    const g = new Gauge(def);
    this.#gauges.set(def.name, g);
    return g;
  }

  registerHistogram(def: MetricDefinition): Histogram {
    const h = new Histogram(def);
    this.#histograms.set(def.name, h);
    return h;
  }

  getCounter(name: string): Counter | undefined {
    return this.#counters.get(name);
  }

  getGauge(name: string): Gauge | undefined {
    return this.#gauges.get(name);
  }

  getHistogram(name: string): Histogram | undefined {
    return this.#histograms.get(name);
  }

  resetAll(): void {
    for (const c of this.#counters.values()) c.reset();
    for (const g of this.#gauges.values()) g.reset();
    for (const h of this.#histograms.values()) h.reset();
  }

  /**
   * Generates standard Prometheus exposition text format (07 §4.4, text/plain; version=0.0.4).
   */
  exportPrometheusText(): string {
    const lines: string[] = [];

    // Counters
    for (const [name, counter] of this.#counters) {
      lines.push(`# HELP ${name} ${counter.help}`);
      lines.push(`# TYPE ${name} counter`);
      const samples = counter.collect();
      if (samples.length === 0) {
        lines.push(`${name} 0`);
      } else {
        for (const sample of samples) {
          const lblStr = formatLabels(sample.labels);
          lines.push(`${name}${lblStr} ${sample.value}`);
        }
      }
    }

    // Gauges
    for (const [name, gauge] of this.#gauges) {
      lines.push(`# HELP ${name} ${gauge.help}`);
      lines.push(`# TYPE ${name} gauge`);
      const samples = gauge.collect();
      if (samples.length === 0) {
        lines.push(`${name} 0`);
      } else {
        for (const sample of samples) {
          const lblStr = formatLabels(sample.labels);
          lines.push(`${name}${lblStr} ${sample.value}`);
        }
      }
    }

    // Histograms
    for (const [name, histogram] of this.#histograms) {
      lines.push(`# HELP ${name} ${histogram.help}`);
      lines.push(`# TYPE ${name} histogram`);
      const samples = histogram.collect();
      if (samples.length === 0) {
        for (const b of histogram.buckets) {
          lines.push(`${name}_bucket{le="${b}"} 0`);
        }
        lines.push(`${name}_bucket{le="+Inf"} 0`);
        lines.push(`${name}_sum 0`);
        lines.push(`${name}_count 0`);
      } else {
        for (const sample of samples) {
          const baseLabels = sample.labels;
          for (let i = 0; i < histogram.buckets.length; i++) {
            const b = histogram.buckets[i]!;
            const count = sample.state.bucketCounts[i]!;
            const bucketLabels = { ...baseLabels, le: String(b) };
            lines.push(`${name}_bucket${formatLabels(bucketLabels)} ${count}`);
          }
          const infLabels = { ...baseLabels, le: '+Inf' };
          lines.push(`${name}_bucket${formatLabels(infLabels)} ${sample.state.count}`);
          lines.push(`${name}_sum${formatLabels(baseLabels)} ${sample.state.sum.toFixed(6)}`);
          lines.push(`${name}_count${formatLabels(baseLabels)} ${sample.state.count}`);
        }
      }
    }

    return lines.join('\n') + '\n';
  }
}

function formatLabels(labels: LabelValues): string {
  const keys = Object.keys(labels);
  if (keys.length === 0) return '';
  const parts = keys.map((k) => `${k}="${labels[k]}"`);
  return `{${parts.join(',')}}`;
}

// -------------------------------------------------------------------------------------------------
// Canonical Metrics Catalogue Instance (07 §4.4)
// -------------------------------------------------------------------------------------------------

export const metrics = new MetricsRegistry();

// 1. HTTP Metrics
export const httpRequestsTotal = metrics.registerCounter({
  name: 'tradesoft_http_requests_total',
  type: 'counter',
  help: 'Total HTTP requests partitioned by method, route template, and status class',
  labelNames: ['method', 'route', 'status_class'],
});

export const httpRequestDurationSeconds = metrics.registerHistogram({
  name: 'tradesoft_http_request_duration_seconds',
  type: 'histogram',
  help: 'HTTP request latency in seconds against 05 §15 budgets',
  labelNames: ['method', 'route'],
  buckets: HTTP_DURATION_BUCKETS,
});

export const httpRequestBodyBytes = metrics.registerHistogram({
  name: 'tradesoft_http_request_body_bytes',
  type: 'histogram',
  help: 'HTTP request body size in bytes',
  labelNames: ['route'],
  buckets: HTTP_BODY_BYTES_BUCKETS,
});

export const httpInFlight = metrics.registerGauge({
  name: 'tradesoft_http_in_flight',
  type: 'gauge',
  help: 'Current in-flight HTTP requests saturation before latency degrades',
});

// 2. Authentication & Authorization Metrics
export const authzUnprotectedRoutes = metrics.registerGauge({
  name: 'tradesoft_authz_unprotected_routes',
  type: 'gauge',
  help: 'Number of unprotected routes detected; must be 0 (06 G-S5)',
});
authzUnprotectedRoutes.set(0);

export const authFailuresTotal = metrics.registerCounter({
  name: 'tradesoft_auth_failures_total',
  type: 'counter',
  help: 'Total authentication failures by reason',
  labelNames: ['reason'],
});

export const authTokenReuseTotal = metrics.registerCounter({
  name: 'tradesoft_auth_token_reuse_total',
  type: 'counter',
  help: 'Refresh token reuse attempts and outcomes (06 SEC-D-04)',
  labelNames: ['outcome'],
});

export const rateLimitDegradedTotal = metrics.registerCounter({
  name: 'tradesoft_rate_limit_degraded_total',
  type: 'counter',
  help: 'Fail-open rate limiting events during database or storage degraded states (05 §9.3)',
  labelNames: ['bucket_class'],
});

// 3. Database Metrics
export const dbPoolInUse = metrics.registerGauge({
  name: 'tradesoft_db_pool_in_use',
  type: 'gauge',
  help: 'Active PostgreSQL pool connections in use (RB-02)',
  labelNames: ['process'],
});

export const dbPoolWaitSeconds = metrics.registerHistogram({
  name: 'tradesoft_db_pool_wait_seconds',
  type: 'histogram',
  help: 'Time spent waiting for a free database connection from the pool',
  labelNames: ['process'],
  buckets: DB_POOL_WAIT_BUCKETS,
});

export const dbQueryDurationSeconds = metrics.registerHistogram({
  name: 'tradesoft_db_query_duration_seconds',
  type: 'histogram',
  help: 'Statement duration for fixed set of named statements',
  labelNames: ['statement'],
  buckets: DB_QUERY_DURATION_BUCKETS,
});

export const dbTransactionRetriesTotal = metrics.registerCounter({
  name: 'tradesoft_db_transaction_retries_total',
  type: 'counter',
  help: 'Transaction serialization retries or deadlocks',
  labelNames: ['reason'],
});

// 4. Job & Queue Metrics
export const jobQueueDepth = metrics.registerGauge({
  name: 'tradesoft_job_queue_depth',
  type: 'gauge',
  help: 'Current queue depth by queue and job status (RB-08)',
  labelNames: ['queue', 'status'],
});

export const jobDurationSeconds = metrics.registerHistogram({
  name: 'tradesoft_job_duration_seconds',
  type: 'histogram',
  help: 'Duration of completed background jobs by job type',
  labelNames: ['job_type'],
  buckets: JOB_DURATION_BUCKETS,
});

export const jobFailuresTotal = metrics.registerCounter({
  name: 'tradesoft_job_failures_total',
  type: 'counter',
  help: 'Job execution failures by job type and attempt class',
  labelNames: ['job_type', 'attempt_class'],
});

export const jobDeadLetterTotal = metrics.registerCounter({
  name: 'tradesoft_job_dead_letter_total',
  type: 'counter',
  help: 'Jobs moved to dead-letter queue after exhausting retry policy (03 §5.4)',
  labelNames: ['job_type'],
});

export const jobReclaimedTotal = metrics.registerCounter({
  name: 'tradesoft_job_reclaimed_total',
  type: 'counter',
  help: 'Jobs reclaimed by reaper due to crashed worker or lock expiry',
  labelNames: ['job_type'],
});

export const outboxBacklogAgeSeconds = metrics.registerGauge({
  name: 'tradesoft_outbox_backlog_age_seconds',
  type: 'gauge',
  help: 'Age in seconds of the oldest un-dispatched outbox event (03 §5.3)',
});

export const schedulerHeartbeatAgeSeconds = metrics.registerGauge({
  name: 'tradesoft_scheduler_heartbeat_age_seconds',
  type: 'gauge',
  help: 'Age in seconds of the latest scheduler heartbeat (RB-05)',
});

export const schedulerFiresTotal = metrics.registerCounter({
  name: 'tradesoft_scheduler_fires_total',
  type: 'counter',
  help: 'Scheduler tick outcomes by schedule code',
  labelNames: ['schedule_code', 'result'],
});

// 5. Ingestion & Pipeline Metrics
export const pipelineLagSeconds = metrics.registerGauge({
  name: 'tradesoft_pipeline_lag_seconds',
  type: 'gauge',
  help: 'Derivation lag in seconds per analytical dataset against freshness SLO (07 §4.9)',
  labelNames: ['dataset'],
});

export const watermarkLagSeconds = metrics.registerGauge({
  name: 'tradesoft_watermark_lag_seconds',
  type: 'gauge',
  help: 'Watermark lag per dataset and timeframe',
  labelNames: ['dataset', 'timeframe'],
});

export const ingestionBatchDurationSeconds = metrics.registerHistogram({
  name: 'tradesoft_ingestion_batch_duration_seconds',
  type: 'histogram',
  help: 'Duration of ingestion stages in seconds',
  labelNames: ['stage'],
  buckets: INGESTION_BATCH_BUCKETS,
});

export const ingestionBarsTotal = metrics.registerCounter({
  name: 'tradesoft_ingestion_bars_total',
  type: 'counter',
  help: 'Total processed market bars by outcome (ACCEPTED, REJECTED, QUARANTINED)',
  labelNames: ['outcome'],
});

export const ingestionSourceAgeSeconds = metrics.registerGauge({
  name: 'tradesoft_ingestion_source_age_seconds',
  type: 'gauge',
  help: 'Vendor source feed age in seconds',
  labelNames: ['source_code'],
});

export const reconciliationFailuresTotal = metrics.registerCounter({
  name: 'tradesoft_reconciliation_failures_total',
  type: 'counter',
  help: 'Reconciliation rule failure count by rule code (RB-04)',
  labelNames: ['code'],
});

export const dataQualityOpenIssues = metrics.registerGauge({
  name: 'tradesoft_data_quality_open_issues',
  type: 'gauge',
  help: 'Open data quality findings by severity and code',
  labelNames: ['severity', 'code'],
});

export const analyticsInvariantViolations = metrics.registerGauge({
  name: 'tradesoft_analytics_invariant_violations',
  type: 'gauge',
  help: 'Unresolved analytics invariant violations; must be 0 (04 §11.3, AL-09)',
  labelNames: ['invariant'],
});

// 6. Analytics & Scanner Metrics
export const scannerRunDurationSeconds = metrics.registerHistogram({
  name: 'tradesoft_scanner_run_duration_seconds',
  type: 'histogram',
  help: 'Scanner run duration in seconds by outcome (OK, TIMEOUT, ERROR)',
  labelNames: ['outcome'],
  buckets: SCANNER_RUN_BUCKETS,
});

export const scannerRowsExamined = metrics.registerHistogram({
  name: 'tradesoft_scanner_rows_examined',
  type: 'histogram',
  help: 'Rows examined per scanner query execution for regression detection (07 §4.7 AL-16)',
  buckets: SCANNER_ROWS_BUCKETS,
});

// 7. Audit & Integrity Metrics
export const auditChainVerifyFailuresTotal = metrics.registerCounter({
  name: 'tradesoft_audit_chain_verify_failures_total',
  type: 'counter',
  help: 'Audit chain hash verification failures; must be 0 (06 §14, RB-10)',
  labelNames: ['range_class'],
});

export const auditEventsTotal = metrics.registerCounter({
  name: 'tradesoft_audit_events_total',
  type: 'counter',
  help: 'Total audit events emitted by action class',
  labelNames: ['action_class'],
});

// 8. Storage, Database Runway & System Metrics
export const diskFreeBytes = metrics.registerGauge({
  name: 'tradesoft_disk_free_bytes',
  type: 'gauge',
  help: 'Available filesystem space in bytes per mount point (RB-07)',
  labelNames: ['mount'],
});

export const pgDatabaseSizeBytes = metrics.registerGauge({
  name: 'tradesoft_pg_database_size_bytes',
  type: 'gauge',
  help: 'Total PostgreSQL database size in bytes against capacity plan (02 §12)',
});

export const pgPartitionRunwayMonths = metrics.registerGauge({
  name: 'tradesoft_pg_partition_runway_months',
  type: 'gauge',
  help: 'Partition runway remaining in months per partitioned table (AL-13)',
  labelNames: ['table'],
});

export const backupAgeSeconds = metrics.registerGauge({
  name: 'tradesoft_backup_age_seconds',
  type: 'gauge',
  help: 'Age of latest verified backup in seconds by kind (BASE, WAL_ARCHIVE, ANCHOR)',
  labelNames: ['kind'],
});

export const walArchiveFailuresTotal = metrics.registerCounter({
  name: 'tradesoft_wal_archive_failures_total',
  type: 'counter',
  help: 'PostgreSQL WAL archiving failure count; must be 0 (07 §4.4)',
});

export const mailQueueOldestAgeSeconds = metrics.registerGauge({
  name: 'tradesoft_mail_queue_oldest_age_seconds',
  type: 'gauge',
  help: 'Age in seconds of the oldest pending email job in queue (AL-18)',
});

export const processResidentMemoryBytes = metrics.registerGauge({
  name: 'tradesoft_process_resident_memory_bytes',
  type: 'gauge',
  help: 'Resident set memory size in bytes for process leak detection (AL-23)',
});

// -------------------------------------------------------------------------------------------------
// Short Names Mapping (07 §4.4 Table)
// -------------------------------------------------------------------------------------------------
export const shortMetrics = {
  authz_unprotected_routes: authzUnprotectedRoutes,
  job_failures_total: jobFailuresTotal,
  job_dead_letter_total: jobDeadLetterTotal,
  rate_limit_degraded: rateLimitDegradedTotal,
  scanner_run_duration: scannerRunDurationSeconds,
  ingestion_bars_total: ingestionBarsTotal,
};
