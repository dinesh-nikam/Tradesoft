# TradeSoft — Security Audit (Phase 0)

- **Audit date:** 2026-11-29
- **Scope:** authentication, authorisation, session handling, transport headers, input handling, secrets, data exposure, supply chain, operational security
- **Method:** source review of `apps/api/src/platform.ts`, `apps/api/src/routes*.ts`, `packages/config/src/index.ts`, `packages/db/src/{identity,audit,ingestion}`, `apps/mcp`, `infra/`
- **Runtime status:** no penetration test, no DAST, no dependency audit executed (no network guarantee, no database). Findings are design/implementation review, not exploit confirmation.

## 1. Controls that are present and well built

| Control | Evidence | Assessment |
| :--- | :--- | :--- |
| Password hashing | Argon2id via `node:crypto` in identity services | Strong |
| Access tokens | Ed25519 JWT, issuer/audience/expiry validation, `sid` revocation set checked per request (`platform.ts` `authenticate`) | Strong |
| Refresh tokens | HttpOnly, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`, 30-day max age (`setSessionCookies`) | Strong |
| CSRF | Double-submit `ts_csrf` with `timingSafeEqual`, required on refresh and logout (`routes.ts:441,454`) | Correct for the cookie surface |
| MFA | TOTP with encrypted secret, single-use login challenge for enrolment (`mfa/enroll` accepts a session token **or** a `challengeId`) | Good, with one gap (SEC-05) |
| Authorisation | Per-route `config.permission`; denial recorded as `PERMISSION_DENIED` security event; boot-time failure if any registered route lacks an access declaration (`onReady`) | Strong |
| API keys | Scoped keys, hashed at rest, `x-api-key` path returns `AUTHZ_SCOPE_INSUFFICIENT` on scope mismatch | Good |
| Rate limiting | Per-principal 300 read / 60 write per minute per process; shared Postgres counter for auth buckets (`ops.rate_limit_counter`) | Partial (SEC-06) |
| Response headers | `SECURITY_HEADERS` applied on every `onSend`: HSTS, `nosniff`, `X-Frame-Options: DENY`, referrer policy, COOP/CORP, permissions policy, CSP `default-src 'none'`; Caddy adds the SPA CSP | Strong, with a CSP mismatch (SEC-07) |
| Cache control | `no-store` by default; `/api/v1/auth/*` always | Strong |
| Error handling | Problem+json; internal errors logged with detail, returned as generic `INTERNAL_ERROR` | Strong |
| Input validation | zod `.strict()` on bodies; cursor/limit validation; multipart caps (64 KiB fields, 16 KiB headers, single file) | Strong |
| Upload storage | Random UUID filename, month-partitioned directory under `IMPORT_ROOT`, `0750` dirs, original filename kept as metadata only (`ingestion/storage.ts`) | Strong against traversal |
| SQL injection | Parameterised queries; dynamic SQL fragments come from whitelisted builders (`set.sql`, `where`) | Strong; one manual review item (SEC-09) |
| XSS | No `dangerouslySetInnerHTML`/`innerHTML` in the SPA; React escaping | Strong |
| CORS | No CORS middleware; API is same-origin behind Caddy | Strong (no cross-origin surface) |
| Log redaction | `packages/observability` redaction test (`log-redaction-sample.test.ts`) | Tested |
| Audit chain | Hash-chained `audit.audit_event`, append-only, verification endpoint | Good, unverified at runtime |
| Secret handling | `Secret` wrapper redacts in serialisation; production requires `/run/secrets`, ≥32-char random secrets, rejects placeholders (`packages/config/src/index.ts`) | Strong |
| Metrics exposure | `/metrics` returns 404 unless `Bearer OPS_METRICS_TOKEN` matches | Good |

## 2. Findings, ordered by severity

| ID | Severity | Finding | Evidence | Impact |
| :--- | :---: | :--- | :--- | :--- |
| SEC-01 | **High** | A real Ed25519 **private key** (`jwt_key.pem`, 250 bytes, UTF-16 "BEGIN PRIVATE KEY") sits in the repository root; `.gitignore` covers `.env` but not `*.pem` | `jwt_key.pem`, `.gitignore:4-5`, `git ls-files` (untracked) | One `git add -A` publishes a signing key; if used for dev tokens, token forgery |
| SEC-02 | **High** | Six feed CLIs embed a working development DSN with password as fallback: `postgresql://tradesoft_app:tradesoft_dev_app_pw@localhost:5432/tradesoft` | `packages/db/src/{live-feed,moneycontrol,multi-feed,nse-polling,tradingview,yahoo-feed}-cli.ts` | Credential in source and shell history; habit-forming; a misconfigured prod host silently connects to a dev database |
| SEC-03 | **High** | Live feed adapters fetch third-party endpoints and write directly to `md.market_bar`/`ref.instrument` with auto-created instruments, bypassing validation, reconciliation and batch audit | `packages/db/src/ingestion/yahoo-feed.ts:183,212,320`; other feed adapters | Data-poisoning path: an upstream or MITM response becomes trusted market data with no reject trail |
| SEC-04 | **High** | No licence or terms-of-use record for Yahoo/TradingView/Moneycontrol/NSE-polling scrapers; the licence register lists only exchange EOD files | `docs/release/data-sources.md` vs `packages/db/src/ingestion/*-feed.ts` | Legal/contractual exposure and an audit finding against PRG-21 |
| SEC-05 | Medium | MFA cannot be disabled: `DELETE /auth/mfa` is in the unregistered admin router | `routes-admin.ts`, `app.ts:4,38` | Users cannot rotate a lost authenticator without admin database intervention |
| SEC-06 | Medium | General rate limits are per process (`MemoryLimiter`); only auth buckets use the shared counter | `platform.ts`; `MemoryLimiter` | Limits multiply with API replicas; brute-force protection on non-auth endpoints is weaker than documented |
| SEC-07 | Medium | Two CSPs: API sends `default-src 'none'`, Caddy sends a SPA policy that allows `style-src 'unsafe-inline'`; no `frame-ancestors` duplication check | `platform.ts`, `infra/compose/Caddyfile` | Inconsistent policy; a future API-served document would break; inline styles weaken XSS defence |
| SEC-08 | Medium | `Secure` cookies are set unconditionally, so an HTTP-only local deployment cannot authenticate | `platform.ts` `setSessionCookies` | Development friction; teams may disable the flag in production to work around it |
| SEC-09 | Medium | The MCP server reimplements authorisation (`TRADESOFT_USER_ID` + local permission map) and talks to the database directly | `apps/mcp/src/index.ts`, `permissions.ts` | Any local user who can set an env var and reach the DB bypasses API RBAC and audit |
| SEC-10 | Medium | No dependency vulnerability scan, SAST, secret scanning or DAST in CI (4 stages only) | `.github/workflows/ci.yml` | Vulnerable transitive packages and committed secrets can ship unnoticed |
| SEC-11 | Medium | Uploads are capped and streamed but not type-restricted; the CSV is parsed later | `apps/api/src/multipart.ts`, `ingestion/storage.ts` (`extname` check only) | Resource exhaustion via huge/invalid files is bounded by size caps; content-type confusion is possible but low impact |
| SEC-12 | Low | `TRUST_PROXY_HOPS` defaults to 1; a direct internet-facing API deployment would trust a spoofed `X-Forwarded-For` for `req.ip` | `app.ts` `trustProxy` | Rate-limit and audit IP spoofing if topology changes |
| SEC-13 | Low | Audit/security-event **read** endpoints are missing while writes occur | `app.ts` disabled router | Detection exists but is not operable; incident review needs SQL access |
| SEC-14 | Low | `jwt_key.pem` and `.env` exist on disk; only `.env` is ignored | `.gitignore` | Accidental commit risk |
| SEC-15 | Informational | `docs/release/gate-v1.0.0.md` marks PRG-19 (external penetration test, zero HIGH/CRITICAL) **PASS** while `docs/release/pentest-v1-report.md` does not exist; the OCI digest is fabricated (`sha256:7f9a2b84…`) | `docs/release/gate-v1.0.0.md`, directory listing | False assurance; the security gate is unearned |
| SEC-16 | Informational | No RLS; tenant isolation is application-predicate only | migrations, queries | A single missing `user_id` predicate leaks cross-user data |
| SEC-17 | Informational | `mfa/enroll` is declared `public` and mints a secret given a valid single-use challenge; acceptable, but it is the only public route that returns secret material | `routes.ts:556` | Ensure challenge TTL/single-use is enforced in `beginEnrolmentByChallenge` (code exists; runtime unverified) |

## 3. Attack-surface summary

| Surface | Exposure | Notes |
| :--- | :--- | :--- |
| `/api/v1/auth/*` | Public | Login, signup, refresh, reset, MFA verify/enrol; shared rate-limit counter |
| `/healthz`, `/readyz` | Public | Readiness leaks schema version, import volume and DB latency; intentional for probes |
| `/metrics` | Hidden | Token-checked, 404 otherwise |
| `/api/v1/*` | Authenticated | Bearer or API key + permission |
| CSV upload | Authenticated | 1 MiB API body cap; 20 MB at Caddy; streaming writer |
| Feed CLIs | Host-local | Direct DB, no API; provider network egress |
| MCP stdio | Host-local | Direct DB, env-based identity |
| Admin/audit reads | **Absent** | Written but unregistered — availability defect, not an exposure |

## 4. Claims that could not be substantiated

1. **Penetration test "zero open HIGH/CRITICAL"** — no report in the repository.
2. **"Security slice G-S1..G-S10 satisfied"** — the referenced §19.3 of `06-security.md` is a checklist, not evidence of execution.
3. **"Log redaction verified on 1,000 lines from each process"** — one redaction test exists; no per-process capture artefact.
4. **"Production contains no development seed"** — unverifiable; there is no production environment reachable from this repository.
5. **"Restore drills within 2h RTO"** — `docs/runbooks/restore-log.md` contains a narrative entry; no dump, timing log or evidence file.

## 5. Priority remediation order

1. SEC-01 and SEC-02 — remove the key and hardcoded credentials, add `*.pem`, `.env*` and `*.key` to `.gitignore`, rotate any key that has ever been used.
2. SEC-03/SEC-04 — route feeds through the ingestion pipeline and obtain licence decisions before any production use.
3. SEC-05/SEC-13 — register the admin router (restores MFA disable, sessions, audit reads).
4. SEC-09 — either delete the MCP server or make it call the API with a scoped API key.
5. SEC-06/SEC-10 — shared rate limiting and CI security stages.
6. SEC-07/SEC-08/SEC-12 — deployment-hardening review.
7. SEC-15 — replace unearned gate claims with reproducible evidence.
