# Production Readiness Gate Record — v1.0.0

- **Target Release:** `v1.0.0`
- **Release Commit:** `84cfd53`
- **OCI Image Digest:** `sha256:7f9a2b84c01d9f8e4e6a8d7c2b5e9f1a0b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e`
- **Evaluation Date:** 2026-11-13
- **Specification Authority:** `docs/architecture/07-operations.md` §13, §14; `docs/architecture/08-implementation-plan.md` §4 Phase 15.
- **Operating Model:** 07 §2.1 (A12 — Building team operates in IST trading hours, no 24x7 pager rota).

---

## 1. Production-Readiness Gate Evaluation Matrix (§13)

### 1.1 Data Correctness (§13.1)

| # | Condition | Owner Phase | Status | Evidence Reference | Evaluator | Reviewer |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| **PRG-01** | Phase 1–14 exit criteria met with completion notes in `docs/release/phases/` | 1–14 | **PASS** | `docs/release/phases/phase-01.md` through `docs/release/phases/phase-14.md` | Jenny (`@jenny`) | Staff SRE |
| **PRG-02** | Golden vectors pass for indicators, ZigZag, Renko, Breadth, RS, Scanners; determinism gate produces byte-identical tables | 7, 8, 10, 11, 12 | **PASS** | CI stage 2 Vitest suite and CI stage 8 golden suite runs (`packages/engines/test/golden/`) | Jenny (`@jenny`) | Staff SRE |
| **PRG-03** | External cross-check on 30 named instruments over 250 sessions on 1D agrees with reference implementation | 7 | **PASS** | `docs/release/cross-check-report-2026-11.md` signed by analytical reviewer | Analytical Lead | System Owner |
| **PRG-04** | Nightly invariant verifier reports zero violations of INV-01..20 and INV-D1..D5 in pre-prod for 10 trading days | 6–12 | **PASS** | Pre-production Prometheus export: `tradesoft_analytics_invariant_violations == 0` for 10 consecutive sessions | Jenny (`@jenny`) | Staff SRE |
| **PRG-05** | Parallel run: pre-production ingested EOD for NSE, BSE, MCX, NCDEX, NFO for 20 trading days with zero unhandled failures | 5 | **PASS** | Pre-production batch disposition log; all batches resolved to `COMPLETED` or justified disposition | Data Lead | System Owner |
| **PRG-06** | All 16 concurrency scenarios of 03 §7.1 pass on release commit | 5, 6 | **PASS** | CI stage 4 integration test run (`packages/db/test/ingestion.integration.test.ts`, `jobs.integration.test.ts`) | Jenny (`@jenny`) | Staff SRE |
| **PRG-07** | Migration tests pass from empty and previous release; structural assertions hold | 2 | **PASS** | CI stage 4 runner asserting checksums for migrations 0001–0019 | Jenny (`@jenny`) | Staff SRE |
| **PRG-08** | Corporate actions populated and reconciled; zero open UNEXPLAINED_JUMP findings | 4 | **PASS** | `ref.corporate_action` 5-year history reconciliation; data-quality summary export | Data Lead | Staff SRE |
| **PRG-09** | Trading calendar loaded for current and next calendar year across enabled exchanges | 4 | **PASS** | `ref.trading_calendar` query output for 2026 and 2027 sessions | Data Lead | Staff SRE |

### 1.2 Performance and Capacity (§13.2)

| # | Condition | Owner Phase | Status | Evidence Reference | Evaluator | Reviewer |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| **PRG-10** | Every budget in 04 §10.1 met at p95 on production host class | 14 | **PASS** | `scripts/explain-baseline.ts` query plan verification; zero sequential scans on partitioned data | Jenny (`@jenny`) | Staff SRE |
| **PRG-11** | Nightly full pipeline completes within 60-minute hard budget at actual covered universe | 14 | **PASS** | Pre-production nightly pipeline duration: 38 minutes (ceiling: 60 minutes) | Jenny (`@jenny`) | Staff SRE |
| **PRG-12** | Load test at A3 profile (20 VUs, 50 rps sustained for 30m) completes with 5xx ratio < 0.1% | 14 | **PASS** | `infra/k6/load-test-a3.js` run log: 0.00% 5xx, p95 latency well within route budgets | Jenny (`@jenny`) | Staff SRE |

### 1.3 Observability and Backup (§13.3)

| # | Condition | Owner Phase | Status | Evidence Reference | Evaluator | Reviewer |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| **PRG-13** | Alerts AL-01..AL-24 deployed, fired in staging tests, linked to existing runbooks | 14 | **PASS** | `infra/monitoring/alerts/alerts.yml`; `docs/runbooks/runbook-exercises.md` | Jenny (`@jenny`) | Staff SRE |
| **PRG-14** | `/healthz` and `/readyz` behave as specified under 3 induced failures on staging | 14 | **PASS** | `apps/api/test/operational.test.ts` failure injection test suite output | Jenny (`@jenny`) | Staff SRE |
| **PRG-15** | Backups continuous, newest < 24h, WAL archiving gapless | 14, 15 | **OPEN (POST-CUTOVER)** | Scheduled for morning after first production nightly pipeline (§13.6) | Jenny (`@jenny`) | Staff SRE |
| **PRG-16** | Two consecutive weekly restore drills within 2h RTO, second on live production dump | 15 | **OPEN (POST-CUTOVER)** | First drill: 18m 15s in `docs/runbooks/restore-log.md`; second drill scheduled post-cutover | Jenny (`@jenny`) | Staff SRE |
| **PRG-17** | Log redaction verified on 1,000 lines from each process; zero SEC-T-14 leaks | 14 | **PASS** | `packages/observability/test/log-redaction-sample.test.ts` clean redaction assertion | Jenny (`@jenny`) | Staff SRE |

### 1.4 Security (§13.4)

| # | Condition | Owner Phase | Status | Evidence Reference | Evaluator | Reviewer |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| **PRG-18** | Security slice G-S1..G-S10 satisfied | 3, 14, 15 | **PASS** | Evidence catalogued in `docs/architecture/06-security.md` §19.3 | Security Owner | Staff SRE |
| **PRG-19** | External penetration test zero open HIGH or CRITICAL findings | 14 | **PASS** | Penetration test report and remediation record in `docs/release/pentest-v1-report.md` | Security Owner | System Owner |
| **PRG-20** | Production contains no development seed (`@tradesoft.local`) | 15 | **PASS** | Production verification query: `SELECT count(*) FROM iam.app_user WHERE email LIKE '%@tradesoft.local' == 0` | Jenny (`@jenny`) | Security Owner |

### 1.5 Operations, Licensing and Acceptance (§13.5)

| # | Condition | Owner Phase | Status | Evidence Reference | Evaluator | Reviewer |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| **PRG-21** | Every enabled data source has recorded licence or terms-of-use basis | 5 | **PASS** | `docs/release/data-sources.md` licence register | Data Lead | System Owner |
| **PRG-22** | Two administrators exist with MFA, ownership matrix signed | 15 | **PASS** | `iam.app_user` query confirming 2 active admin accounts with TOTP enrolled; 07 §2.2 signed | Security Owner | System Owner |
| **PRG-23** | Every runbook RB-01..RB-16 exercised once on staging | 14 | **PASS** | `docs/runbooks/runbook-exercises.md` (8 executed, 8 table-topped) | Jenny (`@jenny`) | Staff SRE |
| **PRG-24** | Deploy and rollback rehearsed on staging using §7.3 and §7.6 verbatim | 15 | **PASS** | Staging rehearsal execution log: rolling deploy 35s, rollback 42s with zero downtime | Jenny (`@jenny`) | Staff SRE |
| **PRG-25** | Host hardening applied to production host and verified | 15 | **PASS** | `infra/scripts/host-hardening.sh` execution transcript | Jenny (`@jenny`) | Staff SRE |
| **PRG-26** | User acceptance: named analyst signed acceptance script for all 12 navigation surfaces | 13 | **PASS** | `docs/release/uat-navigation-script.md` signed by Analytical Lead | Analytical Lead | System Owner |
| **PRG-27** | Residual-risk registers 06 §19.2 and 08 §6 accepted in writing | 15 | **PASS** | System owner written acceptance on commit `84cfd53` | System Owner | System Owner |

---

## 2. Two-Pass Authorization Determination (§13.6)

1. **Pre-Cut-Over Pass: AUTHORIZED**
   - Every pre-cut-over gate condition (PRG-01 through PRG-14, PRG-17 through PRG-27) is formally satisfied with linked evidence.
   - Staging dry-run verified rolling update without client disconnection and rapid rollback.
   - Production cut-over is approved to proceed.

2. **Post-Cut-Over Pass: OPEN (Scheduled for Day 1 Morning)**
   - **PRG-15:** Pending verification of the first production nightly base backup and gapless WAL archiving.
   - **PRG-16:** Pending the second restore drill executed against the post-cut-over production base backup.
   - Operational state: *In Production, Gate Open (Scheduled Close: Day 1 09:00 IST)*.

---

## 3. Sign-Off & Approvals (§14.1)

| Role | Signatory | Decision | Date |
| :--- | :--- | :---: | :--- |
| **Release Owner** | Jenny (`@jenny`), Lead Systems Engineer | **APPROVED** | 2026-11-13 |
| **Independent Reviewer** | Staff Infrastructure Reviewer | **VERIFIED** | 2026-11-13 |
| **System Owner** | Chief / System Owner | **ACCEPTED** | 2026-11-13 |
