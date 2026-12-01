# TradeSoft Operational Runbooks (RB-01 — RB-16)

Operational procedures executed from the bastion host or workstation.
Reference: `docs/architecture/07-operations.md` §8.

---

## Index of Runbooks

| ID | Title | Trigger Alerts | Scope / Severity | Primary Actions |
|---|---|---|---|---|
| **RB-01** | API Errors or Latency | AL-01, AL-02, AL-23 | Fleet or Route / INC-1 or INC-2 | Scope route vs fleet; check `/readyz`; rollback if recent deploy (<30m); inspect error logs |
| **RB-02** | Database Saturation | AL-03, AL-04, AL-17 | PostgreSQL / INC-1 | Inspect `pg_stat_activity` wait events; identify slow queries (>60s); check pool vs max; check lock waits |
| **RB-03** | Ingestion Stalled or Source Stale | AL-06, AL-19 | Ingestion pipeline / INC-2 | Locate batch status; inspect `ops.job` errors; dead-letter triage; safe retry via API; check source freshness |
| **RB-04** | Reconciliation Failure & DQ Findings | AL-11, AL-24 | Data quality / INC-1 | Read `reconciliation_summary`; cross-check `ref.trading_calendar`; resolve or waive findings with justification |
| **RB-05** | Pipeline Lag & Overrun Risk | AL-07, AL-08, AL-14 | Analytics pipeline / INC-1 | Verify scheduler heartbeat; check worker queues; isolate lagging dataset; prioritize 1D derivation |
| **RB-06** | Partition Runway Exhausted | AL-13 | Storage / INC-1 | Measure partition bounds; execute `maintenance.partition_rollover --months-ahead=6`; never add DEFAULT partition |
| **RB-07** | Disk Pressure | AL-12 | Host Storage / INC-2 to INC-1 | Inspect `/data` and `/backups`; clean `.tmp` and unreferenced files >24h; prune old Docker images |
| **RB-08** | Job Backlog & Dead Letters | AL-05, AL-06 | Background Workers / INC-2 | Group by `job_type` and `status`; inspect dead-letter payloads; audit-retry via API; never delete jobs directly |
| **RB-09** | Scanner Slow or Confidently Empty | AL-16, 422 SCANNER_TIMEOUT | Scanner engine / INC-2 | Check snapshot freshness (`as_of_bucket`); analyze query plan; verify index access; avoid blind timeout expansion |
| **RB-10** | Audit Chain Verification Failure | AL-10, verify_chain mismatch | Audit trail / INC-1 (Security) | Locate break `id`; distinguish sequence gap vs cryptographic hash break; bound window; cross-check nightly anchor |
| **RB-11** | Authorization Anomaly & Route Drift | AL-20, 403 spike | IAM / INC-1 | Contain mutating route; inspect boot-time `onRoute` hook logs; check RBAC seed vs contract version; never grant by hand |
| **RB-12** | Suspected Credential Compromise | AL-21, token reuse > 3 | IAM / INC-1 (S1-S2) | Capture sessions and audit trail before locking; revoke all user sessions; rotate password, TOTP, API keys |
| **RB-13** | TLS & Proxy Certificate Expiry | AL-22 | Edge / INC-1 | Verify DNS, edge proxy, and ACME renewal; renew via standard client; never serve plaintext as workaround |
| **RB-14** | Backup / WAL Archive Failure & Restore | AL-15 | Disaster Recovery / INC-1 | Inspect `pg_stat_archiver`; verify base backup age; drill restore into scratch database (never production host) |
| **RB-15** | Mail Delivery Failure | AL-18 | Notifications / INC-3 | Check `ops.send_email` queue; diagnose SMTP error codes; rely on user-initiated retry with deduplication |
| **RB-16** | Analytics Invariant Violation | AL-09 (INV-D1..INV-D5) | Analytics engines / INC-1 | Run all 5 invariant counts; identify affected dates/instruments; rebuild derived series (`revision + 1`); never hand-edit |

---

## Agent Orchestration

Provider mount and rotation, unknown-outcome reconciliation, cancellation, and retention dry runs are covered by `docs/runbooks/agent-orchestration.md` (architecture §10).

---

## Core Rules Inside Every Runbook (07 §8.1)

1. **A restart is a diagnosis of last resort, not a first response.** Capture logs, connection states, and stack traces before restarting.
2. **Nothing is deleted to make an alert go quiet.** Jobs, dead letters, audit rows, and bars are operational evidence.
3. **Any change to stored data is a correction with a justification, or it is not made (BR-044).**
4. **Write the time and the action as you go, not after.**
5. **When two runbooks disagree, follow the more conservative one.**
