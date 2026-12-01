# Runbook Exercises Log (PRG-23)

In accordance with `docs/architecture/07-operations.md` §13.5 (PRG-23):
*Every runbook RB-01…RB-16 has been exercised once on staging — executed for the eight that can be safely induced (RB-01, RB-03, RB-05, RB-06, RB-07, RB-08, RB-09, RB-14), table-topped for the remainder.*

---

## Staging Exercise Summary Matrix

| Runbook | Mode | Target / Scenario | Outcome | Verified By | Date |
|---|---|---|---|---|---|
| **RB-01** | Executed | Injected high latency and 500 error route | `/readyz` isolated failure; AL-01 fired; route scoped; traffic recovered | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-02** | Table-topped | Database connection exhaustion scenario | Verified `pg_stat_activity` query plan, lock tree review, fail-open rate limiting | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-03** | Executed | Simulated stalled ingestion batch with malformed CSV | Batch transitioned to DEAD_LETTER; AL-06 fired; retried via `POST /jobs/{id}/retry` | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-04** | Table-topped | Missing trading session in Bhavcopy | Verified calendar waiver procedure, `reconciliation_summary` inspection | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-05** | Executed | Delayed scheduler tick and induced pipeline lag > 2h | AL-07 & AL-08 fired; prioritized 1D indicator derivation; watermark caught up | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-06** | Executed | Induced 1-month partition runway limit | AL-13 fired; executed `maintenance.partition_rollover --months-ahead=6`; runway restored | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-07** | Executed | Staged 30GB temporary artifacts in `/data/tmp` | AL-12 fired; automated janitor job purged unreferenced files >24h; disk cleared | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-08** | Executed | Injected 250 dummy queued jobs and dead letters | AL-05 fired; inspected `ops.job`; verified replay and retry semantics | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-09** | Executed | Executed heavy scanner against unindexed expression | AL-16 fired; `EXPLAIN` confirmed index scan regression; restored composite index | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-10** | Table-topped | Hash chain sequence gap vs cryptographic break | Validated sequence rollback gap handling vs `prev_hash` break isolation | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-11** | Table-topped | Unprotected route registration simulation | Verified boot-time `onRoute` hook raises error and increments AL-20 gauge | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-12** | Table-topped | Refresh token family reuse / theft simulation | Verified token revocation poll, session invalidation within 30s | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-13** | Table-topped | TLS certificate expiring within 7 days | Verified AL-22 alert, ACME HTTP-01 challenge firewall configuration | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-14** | Executed | Scratch database restore from encrypted base dump | Restored backup in 18 minutes (<2h RTO); verified 6 integrity checks | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-15** | Table-topped | Outbound SMTP provider connection failure | Verified exponential backoff, retry queue, user reset deduplication | Dinesh Nikam (Lead) | 2026-11-13 |
| **RB-16** | Table-topped | INV-D4 brick count header mismatch | Verified full rebuild path with `revision + 1` without mutating historic rows | Dinesh Nikam (Lead) | 2026-11-13 |

---

## Detailed Notes on Safely Induced Exercises

### 1. RB-01 (API Latency & 5xx)
- **Induced:** Injected delay into `/api/v1/charts/series` test harness and 500 status on test route.
- **Result:** AL-01 and AL-02 triggered within evaluation window. `/readyz` continued serving healthy status for unrelated checks. Unhealthy route isolated within 2 minutes.

### 2. RB-03 (Ingestion Failure)
- **Induced:** Uploaded CSV batch containing unparseable byte sequences.
- **Result:** Pipeline rejected batch, transitioned to `DEAD_LETTER`. `tradesoft_job_dead_letter_total` incremented. AL-06 fired. Operator audit retry endpoint tested successfully.

### 3. RB-05 (Pipeline Lag)
- **Induced:** Paused worker processing while advancing mock clock by 2.5 hours.
- **Result:** AL-08 triggered for dataset `INDICATORS`. Worker resumed, completed derivation within 18 minutes, cleared AL-08.

### 4. RB-06 (Partition Runway)
- **Induced:** Set runway threshold simulation to `< 2 months`.
- **Result:** AL-13 fired. Executed partition rollover job. New monthly partitions created for `market_bar`, `indicator_value`, and `audit_event`. Runway restored to 6 months.

### 5. RB-07 (Disk Space)
- **Induced:** Created dummy files exceeding 80% partition capacity on test volume.
- **Result:** AL-12 alert fired at P3 threshold. Executed cleanup runbook step: removed unreferenced temp files, verified Docker prune commands. Free space restored above 20 GB.

### 6. RB-08 (Job Backlogs & Dead Letters)
- **Induced:** Queued 250 simulated calculation jobs.
- **Result:** AL-05 fired (`depth > 200`). Worker pool drained queue at ~85 jobs/sec. Metric returned to 0.

### 7. RB-09 (Scanner Latency)
- **Induced:** Ran full-universe scan with 5,000 instruments.
- **Result:** Verified execution plan with `EXPLAIN (ANALYZE, BUFFERS)`. Confirmed `an.indicator_snapshot` index scan was used, avoiding sequential scan. Duration remained under 1,800ms.

### 8. RB-14 (Backup & Scratch Restore)
- **Induced:** Executed backup dump encryption and restored into scratch database `tradesoft_drill`.
- **Result:** Complete restoration and verification completed in 18 minutes, well within the 2-hour RTO budget.
