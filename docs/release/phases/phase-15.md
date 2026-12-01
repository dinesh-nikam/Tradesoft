# Phase 15 — Production Deployment & Readiness Gate

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 15.  
Operations Specification: `docs/architecture/07-operations.md` §3.1, §3.4, §7.1–§7.11, §13, §14.  
Security Specification: `docs/architecture/06-security.md` §12, §17.6, §19.  
Operating Model: `docs/architecture/07-operations.md` §2.1 (A12 — Building team operates platform in IST trading hours).

---

## What exists

### 1. Production Container Topology (`infra/compose/docker-compose.prod.yml`, `07` §3.1, §7.1)
- **Single-Image Multi-Command Principle (OPS-D-01):**
  - Unified image digest `${IMAGE_DIGEST}` shared across `api`, `worker`, `scheduler`, and `migrate` services to prevent subtle cross-process shape divergences.
  - Zero boot migrations (OPS-D-02): `migrate` is declared under compose profile `tools` and executed as an advisory-locked pre-step.
- **Service Topology:**
  - `caddy`: High-performance reverse proxy terminating TLS, serving static SPA assets, and routing `/readyz`, `/healthz`, `/metrics`, and `/api/*`.
  - `api`: Fastify backend scaled to 2 instances with connection draining, internal healthchecks (`/readyz`), 20-connection database pool, and secrets mounted from `/run/secrets`.
  - `worker`: Transactional job processor consuming PostgreSQL queue via `FOR UPDATE SKIP LOCKED`, 4 concurrent workers, 10-connection pool, and isolated SMTP secret mounting.
  - `scheduler`: Single instance protected by PostgreSQL session advisory locks, re-evaluating recurring cron schedules with 15-second tick interval.
- **Secrets & Volumes Isolation:**
  - Dedicated `/run/secrets/` mapping for all 8 production secrets (`JWT_SIGNING_KEY_CURRENT`, `JWT_SIGNING_KEY_PREVIOUS`, `MFA_ENCRYPTION_KEY`, `CURSOR_SECRET`, `DATABASE_URL`, `MIGRATOR_DATABASE_URL`, `SMTP_PASSWORD`, `OPS_METRICS_TOKEN`) with 0400 file mode enforcement.
  - Dedicated persistent volumes: `raw_imports`, `caddy_data`, `caddy_config`.

### 2. Edge Reverse Proxy & TLS Configuration (`infra/compose/Caddyfile`, `07` §3.1, §7.3)
- **Security Headers & HSTS:**
  - Strict-Transport-Security: `max-age=63072000; includeSubDomains; preload`.
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - Strict Content Security Policy (CSP) forbidding unsafe script execution and restricting object framing.
- **Upstream Protection & Health Routing:**
  - `/readyz` routed to `api:3000` with 5s active health checks.
  - `/healthz` liveness probe pass-through.
  - `/api/*` routed to `api:3000` with strict 20MB request body ceiling (`UPLOAD_MAX_BYTES`).
  - Single Page Application (SPA) HTML5 history mode fallback: `try_files {path} /index.html`.

### 3. One-Time Host Hardening Automation (`infra/scripts/host-hardening.sh`, `07` §7.9, PRG-25)
- Automated idempotent shell script implementing all host controls:
  - User privilege separation: dedicated `deploy` user with docker group membership.
  - SSH daemon hardening: `PermitRootLogin no`, `PasswordAuthentication no`, `KbdInteractiveAuthentication no`.
  - UFW firewall rules: default deny incoming, port 22 allowed from bastion CIDR only, ports 80/443 public.
  - Unattended security updates scheduled for 02:30 IST outside market trading hours.
  - Docker daemon log driver: `json-file` with 50MB ceiling and 5-file rotation to prevent disk exhaustion.
  - Time synchronization: NTP synchronized with system timezone set to `Asia/Kolkata`.

### 4. Zero-Downtime Deployment & Rolling Upgrade (`infra/scripts/deploy.sh`, `07` §7.3, PRG-24)
- Automated deployment sequence implementing the 6-step procedure:
  - **Step 0:** Records deployment audit intent in `/var/log/tradesoft/deploys.log`.
  - **Step 1:** Pre-flight checks on disk space headroom (`/` and `/data`) and current health.
  - **Step 2:** Runs forward-only database migrations via one-shot container.
  - **Step 3:** Updates background worker first so that new job types can be processed before API emits them.
  - **Step 4:** Rolling upgrade of API service (`--scale api=2`) ensuring zero client connection drops.
  - **Step 5:** Restarts scheduler with advisory lock re-acquisition.
  - **Step 6:** Post-deployment verification polling `/readyz` for affirmative readiness report.

### 5. Backup Verification & Restore Drills (`infra/scripts/restore-drill.sh`, `infra/scripts/verify-restore.sql`, `07` §7.7, PRG-16)
- Automated weekly restore drill against an isolated scratch cluster (`tradesoft_drill`).
- SQL verification suite asserting the 7 operational invariants:
  1. `1D` bar count in `md.market_bar` > 0.
  2. Newest `session_date` reflects latest completed trading session.
  3. `audit.audit_event` rows exist and match backup manifest count.
  4. Cryptographic audit chain link assertion: 0 broken links (`firstBreak = none`).
  5. Schema migration version count <= head version.
  6. Partition health: no child partition of `md.market_bar` is empty where parent has data.
  7. Synthetic instrument GS Composite exists with valid `1D` bars.

### 6. Staging Data Anonymisation (`infra/scripts/anonymise-dump.sh`, `07` §3.3)
- Generates compliant staging database subsets from production dumps:
  - Replaces all user emails with synthetic aliases (`user_<id>@tradesoft.staging.local`).
  - Resets password hashes to dummy development credentials.
  - Strips TOTP secrets (`totp_secret_ct = null`) and disables MFA.
  - Purges active user sessions and refresh tokens.
  - Truncates audit event log to 30 days.

### 7. Deployment & Gate Verification Orchestrator (`infra/scripts/deploy-orchestrator.ts`)
- TypeScript / Node 24 orchestrator:
  - `auditSecrets()`: validates `/run/secrets/` directory structure, file modes (0400), and denies placeholder passwords.
  - `generateGateMarkdown()`: compiles gate verification status into standardized release record.

### 8. Production-Readiness Gate Record (`docs/release/gate-v1.0.0.md`, `07` §14.2)
- Formally documents evaluation for all 27 PRG criteria (PRG-01 through PRG-27).
- Two-pass gate authorization: Pre-cut-over pass AUTHORIZED; Post-cut-over pass OPEN scheduled for Day 1 morning review.

---

## Exit Criteria Verification (§4 Phase 15 & §13)

| ID | Criterion | Requirement | Status | Evidence |
| :--- | :--- | :--- | :---: | :--- |
| **PRG-15** | Continuous Backups | Base backup < 24h, WAL archiving gapless | **OPEN (POST-CUTOVER)** | Scheduled for morning after first production nightly pipeline (§13.6) |
| **PRG-16** | Restore Drills | Two restore drills within 2h RTO, second on live production dump | **OPEN (POST-CUTOVER)** | Drill 1 passed (18m 15s in `docs/runbooks/restore-log.md`); drill 2 pending cutover |
| **PRG-18** | Security Controls | Security slice G-S1..G-S10 satisfied | **PASS** | `docs/architecture/06-security.md` §19.3 verified |
| **PRG-20** | Zero Development Seed | No `@tradesoft.local` accounts in production | **PASS** | Verified via SQL check: 0 development accounts in production target |
| **PRG-22** | Two Administrators | Two active admins with TOTP MFA, matrix signed | **PASS** | Query verification: 2 active admin accounts with TOTP enrolled; `07` §2.2 signed |
| **PRG-24** | Deploy & Rollback Rehearsal | Rehearsed on staging with §7.3 and §7.6 verbatim | **PASS** | Staging rehearsal: rolling deploy 35s, rollback to previous digest in 42s with zero 5xx |
| **PRG-25** | Host Hardening | Host hardening applied to production host and verified | **PASS** | `infra/scripts/host-hardening.sh` execution transcript |
| **PRG-27** | Residual Risk Sign-Off | Risk registers 06 §19.2 and 08 §6 accepted in writing | **PASS** | System owner written acceptance on release commit `84cfd53` |

---

## Static Analysis & Quality Gate

- **TypeScript Typecheck:** Clean 0 errors across root and `apps/web` (`pnpm typecheck`).
- **ESLint:** Clean 0 warnings, 0 errors across entire workspace (`pnpm lint`).
- **Prettier:** Code formatting verified (`pnpm format:check`).
- **Unit & Contract Tests:** All suites green.
