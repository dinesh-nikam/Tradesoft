# TradeSoft — API Audit (Phase 0)

- **Audit date:** 2026-11-29
- **Scope:** `apps/api/src/*.ts` (15 route modules + platform), `packages/contracts`
- **Result:** 154 endpoint declarations statically inventoried, **all** carrying an explicit access declaration. **21 of them are not registered** and therefore return 404 in the running application.

## 1. How the inventory was produced

A read-only scan matched every `app.get|post|put|patch|delete('…')` in `apps/api/src/routes*.ts`, then read the adjacent `config` object to capture its permission. It also cross-checked every `api.request(...)` call in `apps/web/src` against the registered paths (see §6).

No HTTP request was made: the API requires PostgreSQL to start, and none is available on this host (`/readyz` checks DB, schema version, import volume).

## 2. Registration reality

`apps/api/src/app.ts`:

```ts
import { registerRoutes } from './routes.ts';
// import { registerAdminRoutes } from './routes-admin.ts'; // disabled for now
…
registerRoutes(app, deps);
// registerAdminRoutes(app, deps); // disabled for now
registerReferenceRoutes(app, deps);
…
```

**Consequence:** 133 declarations are served; the 21 declarations in `routes-admin.ts` are not. The boot-time "every route declares access" invariant passes because those routes are never registered at all — the safety net cannot see them.

### 2.1 The 21 unreachable endpoints

| Method | Path | Declared permission | What breaks |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/meta` | authenticated | build/version metadata |
| POST | `/api/v1/auth/password/change` | `auth:self:manage` | in-app password change |
| DELETE | `/api/v1/auth/mfa` | `auth:self:manage` | disable MFA |
| GET | `/api/v1/auth/sessions` | `auth:self:manage` | active sessions |
| DELETE | `/api/v1/auth/sessions` | `auth:self:manage` | revoke all sessions |
| DELETE | `/api/v1/auth/sessions/:sessionId` | `auth:self:manage` | revoke one session |
| GET | `/api/v1/users/:id` | `user:read` | user detail |
| PATCH | `/api/v1/users/:id` | `user:write` | edit user |
| POST | `/api/v1/users/:id/deactivate` | `user:deactivate` | deactivate user |
| PUT | `/api/v1/users/:id/roles` | `user:write` | role assignment |
| POST | `/api/v1/users/:id/password-reset` | `user:write` | admin reset |
| GET | `/api/v1/roles/:id` | `role:read` | role detail |
| PUT | `/api/v1/roles/:id/permissions` | `role:write` | role matrix editing |
| GET | `/api/v1/admin/jobs/:id` | `job:read` | job detail |
| GET | `/api/v1/admin/jobs/:id/attempts` | `job:read` | attempt history |
| GET | `/api/v1/admin/job-schedules` | `job:read` | schedule visibility |
| PATCH | `/api/v1/admin/job-schedules/:id` | `settings:write` | schedule editing |
| GET | `/api/v1/admin/settings` | `settings:read` | settings screen |
| PUT | `/api/v1/admin/settings/:key` | `settings:write` | settings edit |
| GET | `/api/v1/admin/audit-events` | `audit:read` | audit log screen |
| GET | `/api/v1/admin/security-events` | `security:read` | security event screen |

## 3. Registered surface by module

| Module | Endpoints | Domain |
| :--- | ---: | :--- |
| `routes-reference.ts` | 34 | exchanges, calendars, timeframes, instruments, aliases, sector memberships, sectors, groups, corporate actions |
| `routes-trades.ts` | 24 | trade import, audit, portfolio risk, alerts, journal, insider, analyst context, MFE, P&L calendar, anomalies, cohorts |
| `routes-scanners.ts` | 14 | conditions, scanner CRUD/clone/validate, runs, results, CSV, cancel |
| `routes-ingestion.ts` | 11 | sources, uploads, corrections, batches, rejects, reconcile, reprocess |
| `routes-backtest.ts` | 7 | strategies, runs, run trades, equity |
| `routes-analytics.ts` | 5 | indicators (series/latest), zigzag, renko, renko sets |
| `routes-saved-views.ts` | 5 | saved views CRUD |
| `routes-research.ts` | 5 | agents, runs, findings |
| `routes-breadth.ts` | 4 | breadth, breadth latest, sector performance, group materialise |
| `routes-dashboard.ts` | 4 | dashboard, freshness, quotes, legacy scanner run |
| `routes-market-data.ts` | 4 | bars, latest bars, snapshots, 52-week stats |
| `routes-charts.ts` | 2 | composite chart payload, CSV export |
| `routes-rs.ts` | 2 | RS matrix, compute |
| `routes.ts` | 12 + 10 auth | health, ready, metrics, users (list/create), permissions, roles (list), API keys, jobs (list), audit verify; `/auth/{login,signup,refresh,logout,me,password/forgot,password/reset,mfa/enroll,mfa/confirm,mfa/verify}` |

Total served: **133** (including the 10 auth routes declared with a template prefix and 4 operational routes).

## 4. Access model

- Every route declares `config.public`, `config.authenticated` or `config.permission`.
- `server` enforces in `preHandler`: bearer/JWT or API key → permission set → required permission; denial writes `audit.security_event` and returns `AUTHZ_FORBIDDEN` / `AUTHZ_SCOPE_INSUFFICIENT`.
- Rate limit per principal: 300 reads / 60 writes per minute, per process.
- Responses: RFC-7807-style problem objects via `sendProblem`; `cache-control: no-store` by default; security headers on every response.
- `/metrics` is declared public but guarded inside the handler by `OPS_METRICS_TOKEN`; a wrong or missing token returns 404 (not 401), which is the correct choice for a hidden endpoint.

## 5. Master-requirement endpoint mapping

The Master Execution Requirements name a shape of API that differs in places from what exists. Both are functional; the differences matter for any client written against the requirement text.

| Required path | Actual implementation | Classification |
| :--- | :--- | :--- |
| `GET /markets` | `GET /instruments` + `GET /market/quotes` | PARTIALLY_IMPLEMENTED (name/shape differ) |
| `GET /market-data/candles` | `GET /market-data/bars` | PARTIALLY_IMPLEMENTED (renamed) |
| `GET /market-data/imports`, `/imports/:id` | `GET /ingestion/batches`, `/ingestion/batches/:id` | PARTIALLY_IMPLEMENTED (renamed) |
| `GET /charts/candles` | `GET /charts/:instrumentId` (bars + indicators + renko + snapshot) | IMPLEMENTED (composite payload instead of separate) |
| `GET /charts/renko` | `GET /instruments/:id/renko`, `/renko/sets` | IMPLEMENTED |
| `GET /charts/indicators` | `GET /instruments/:id/indicators` | IMPLEMENTED |
| `GET /charts/volume` | included in chart payload (`volume` per bar) | IMPLEMENTED |
| `GET /indicators/*` (catalogue) | none — indicator set is fixed and versioned | NOT_IMPLEMENTED |
| `GET /sectors/{id}/performance` | `GET /sectors/performance` (query-parameter scoped) | PARTIALLY_IMPLEMENTED |
| `GET /sectors/{id}/breadth` | none | NOT_IMPLEMENTED |
| `GET /sectors/rankings` | none | NOT_IMPLEMENTED |
| `GET /rs-matrix/compare`, `/rankings`, `/leaders`, `/laggards` | `GET /rs/matrix`, `POST /rs/compute` | PARTIALLY_IMPLEMENTED |
| `GET /dashboard/overview` | `GET /dashboard` | IMPLEMENTED (renamed) |
| `GET /dashboard/market-movers` | `GET /dashboard?limitMovers=8` embeds movers | PARTIALLY_IMPLEMENTED |
| `GET /dashboard/sector-overview` | none | NOT_IMPLEMENTED |
| `GET /dashboard/data-health` | `GET /dashboard/freshness` | PARTIALLY_IMPLEMENTED |
| `GET /health`, `/ready` | `GET /healthz`, `/readyz` | IMPLEMENTED (renamed) |
| `GET /system/status` | none | NOT_IMPLEMENTED |
| `POST /scanners/{id}/run` | `POST /scanners/:id/runs` | IMPLEMENTED (nested resource) |
| `GET /scanners/{id}/results` | `GET /scanner-runs/:id/results` | IMPLEMENTED |

Additional endpoints beyond the requirement (bonus surface): backtests (7), research (5), saved views (5), cohorts (4), anomalies, insider, journal chart, group materialise, corrections.

## 6. Frontend → API contract mismatches

Every `api.request('<METHOD>', '<path>')` in `apps/web/src` was matched against the registered route table. Confirmed mismatches (excluding string-concatenation artefacts):

| Frontend call | Screen | Backend | Effect |
| :--- | :--- | :--- | :--- |
| `GET /admin/audit-events` | Audit | not registered | 404, empty audit table |
| `GET /admin/security-events` | Audit | not registered | 404 |
| `GET /admin/jobs/:id` | Jobs | not registered | 404, detail drawer empty |
| `GET /admin/jobs/:id/attempts` | Jobs | not registered | 404 |
| `GET /users/:id` | Users | not registered | 404, user drawer empty |
| `GET /admin/settings`, `PUT /admin/settings/:key` | Settings | not registered | 404, settings read-only/broken |
| `GET /meta` | shell | not registered | missing build/version display |
| `GET /auth/sessions`, `POST /auth/password/change`, `DELETE /auth/mfa` | account UI | not registered | account management unavailable |

The remaining 56 distinct frontend calls resolve to registered routes.

## 7. Gaps and risks

| ID | Severity | Finding | Evidence |
| :--- | :--- | :--- | :--- |
| API-01 | **Critical** | 21 endpoints unregistered, including all audit/settings/admin-detail reads | `apps/api/src/app.ts:4,38` |
| API-02 | High | No OpenAPI/schema publication; clients rely on hand-written types | no spec file; `packages/contracts` is a single module |
| API-03 | High | Contract tests cover 3 shapes only | `pnpm test:contract` → 3 passed |
| API-04 | Medium | Duplicate/legacy scanner execution path `GET /scanners/run` | `routes-dashboard.ts:309` |
| API-05 | Medium | Two bar read models with different limits and pagination | `routes-charts.ts`, `routes-market-data.ts` |
| API-06 | Medium | Rate limits are per process, not shared | `platform.ts` `MemoryLimiter` |
| API-07 | Medium | `md.dashboard_cache` unused → dashboard recomputes on every poll | `routes-dashboard.ts` |
| API-08 | Low | Missing required endpoints for sector breadth/rankings, RS compare/rankings/leaders, data health, system status | §5 |
| API-09 | Low | `/metrics` public declaration hides the token check from the boot-time route audit | `routes.ts:298` |
| API-10 | Info | All routes declare access; `onReady` guard is genuinely enforced | `platform.ts` |

## 8. Appendix — full inventory (method, path, access, module)

`AUTH` = authenticated without a specific permission; `PUBLIC` = unauthenticated.

```
routes-admin.ts — NOT REGISTERED (21)
GET    /api/v1/meta                                       AUTH
POST   /api/v1/auth/password/change                       auth:self:manage
DELETE /api/v1/auth/mfa                                   auth:self:manage
GET    /api/v1/auth/sessions                              auth:self:manage
DELETE /api/v1/auth/sessions                              auth:self:manage
DELETE /api/v1/auth/sessions/:sessionId                   auth:self:manage
GET    /api/v1/users/:id                                  user:read
PATCH  /api/v1/users/:id                                  user:write
POST   /api/v1/users/:id/deactivate                       user:deactivate
PUT    /api/v1/users/:id/roles                            user:write
POST   /api/v1/users/:id/password-reset                   user:write
GET    /api/v1/roles/:id                                  role:read
PUT    /api/v1/roles/:id/permissions                      role:write
GET    /api/v1/admin/jobs/:id                             job:read
GET    /api/v1/admin/jobs/:id/attempts                    job:read
GET    /api/v1/admin/job-schedules                        job:read
PATCH  /api/v1/admin/job-schedules/:id                    settings:write
GET    /api/v1/admin/settings                             settings:read
PUT    /api/v1/admin/settings/:key                        settings:write
GET    /api/v1/admin/audit-events                         audit:read
GET    /api/v1/admin/security-events                      security:read

routes-analytics.ts (5)
GET  /api/v1/instruments/:id/indicators                   analytics:read
GET  /api/v1/instruments/:id/indicators/latest            analytics:read
GET  /api/v1/instruments/:id/zigzag                       analytics:read
GET  /api/v1/instruments/:id/renko                        analytics:read
GET  /api/v1/instruments/:id/renko/sets                   analytics:read

routes-backtest.ts (7)
GET  /api/v1/backtests/strategies                         backtest:read
POST /api/v1/backtests/strategies                         backtest:write
POST /api/v1/backtests/runs                               backtest:write
GET  /api/v1/backtests/runs                               backtest:read
GET  /api/v1/backtests/runs/:id                           backtest:read
GET  /api/v1/backtests/runs/:id/trades                    backtest:read
GET  /api/v1/backtests/runs/:id/equity                    backtest:read

routes-breadth.ts (4)
GET  /api/v1/breadth                                      breadth:read
GET  /api/v1/breadth/latest                               breadth:read
GET  /api/v1/sectors/performance                          sector:read
POST /api/v1/groups/:id/materialise                       group:write

routes-charts.ts (2)
GET  /api/v1/charts/:instrumentId                         chart:read
GET  /api/v1/charts/:instrumentId/export                  chart:read

routes-dashboard.ts (4)
GET  /api/v1/dashboard                                    dashboard:read
GET  /api/v1/dashboard/freshness                          dashboard:read
GET  /api/v1/market/quotes                                instrument:read
GET  /api/v1/scanners/run                                 scanner:read

routes-ingestion.ts (11)
GET   /api/v1/ingestion/sources                           ingestion:read
POST  /api/v1/ingestion/sources                           settings:write
PATCH /api/v1/ingestion/sources/:id                       settings:write
POST  /api/v1/ingestion/uploads                           ingestion:submit
POST  /api/v1/market-data/corrections                     marketdata:correct
GET   /api/v1/ingestion/batches                           ingestion:read
GET   /api/v1/ingestion/batches/:id                       ingestion:read
GET   /api/v1/ingestion/batches/:id/rejects               ingestion:read
GET   /api/v1/ingestion/batches/:id/rejects.csv           ingestion:read
POST  /api/v1/ingestion/batches/:id/reconcile             ingestion:reconcile
POST  /api/v1/ingestion/batches/:id/reprocess             ingestion:retry

routes-market-data.ts (4)
GET /api/v1/market-data/bars                              marketdata:read
GET /api/v1/market-data/bars/latest                       marketdata:read
GET /api/v1/market-data/snapshots                         marketdata:read
GET /api/v1/instruments/:id/statistics/52w                marketdata:read

routes-reference.ts (34)
GET    /api/v1/exchanges                                  exchange:read
GET    /api/v1/exchanges/:id                              exchange:read
POST   /api/v1/exchanges                                  settings:write
GET    /api/v1/exchanges/:id/calendar                     exchange:read
PUT    /api/v1/exchanges/:id/calendar/:sessionDate        calendar:write
GET    /api/v1/timeframes                                 exchange:read
GET    /api/v1/instruments                                instrument:read
POST   /api/v1/instruments                                instrument:write
GET    /api/v1/instruments/:id                            instrument:read
PATCH  /api/v1/instruments/:id                            instrument:write
GET    /api/v1/instruments/:id/aliases                    instrument:read
POST   /api/v1/instruments/:id/aliases                    instrument:write
DELETE /api/v1/instruments/:id/aliases/:aliasId           instrument:write
GET    /api/v1/instruments/:id/sector-memberships         sector:read
POST   /api/v1/instruments/:id/sector-memberships         sector:write
POST   /api/v1/instruments/:id/sector-memberships/:sectorId/close  sector:write
GET    /api/v1/instruments/:id/members                    instrument:read
POST   /api/v1/instruments/:id/members                    instrument:write
POST   /api/v1/instruments/:id/members/:memberId/close    instrument:write
GET    /api/v1/sectors                                    sector:read
POST   /api/v1/sectors                                    sector:write
PATCH  /api/v1/sectors/:id                                sector:write
GET    /api/v1/groups                                     group:read
POST   /api/v1/groups                                     group:write
GET    /api/v1/groups/:id                                 group:read
PATCH  /api/v1/groups/:id                                 group:write
DELETE /api/v1/groups/:id                                 group:write
GET    /api/v1/groups/:id/members                         group:read
POST   /api/v1/groups/:id/members                         group:write
POST   /api/v1/groups/:id/members/remove                  group:write
POST   /api/v1/groups/:id/resolve                         group:read
GET    /api/v1/corporate-actions                          instrument:read
POST   /api/v1/corporate-actions                          instrument:write
DELETE /api/v1/corporate-actions/:id                      instrument:write

routes-research.ts (5)
GET  /api/v1/research/agents                              research:read
POST /api/v1/research/runs                                research:write
GET  /api/v1/research/runs                                research:read
GET  /api/v1/research/runs/:id                            research:read
GET  /api/v1/research/agents/:code                        research:read

routes-rs.ts (2)
GET  /api/v1/rs/matrix                                    rs:read
POST /api/v1/rs/compute                                   rs:read

routes-saved-views.ts (5)
GET    /api/v1/saved-views                                AUTH
POST   /api/v1/saved-views                                AUTH
GET    /api/v1/saved-views/:id                            AUTH
PUT    /api/v1/saved-views/:id                            AUTH
DELETE /api/v1/saved-views/:id                            AUTH

routes-scanners.ts (14)
GET  /api/v1/scanner-conditions                           scanner:read
POST /api/v1/scanners/validate                            scanner:write
GET  /api/v1/scanners                                     scanner:read
POST /api/v1/scanners                                     scanner:write
GET  /api/v1/scanners/:id                                 scanner:read
PUT  /api/v1/scanners/:id                                 scanner:write
DELETE /api/v1/scanners/:id                               scanner:write
POST /api/v1/scanners/:id/clone                           scanner:write
POST /api/v1/scanners/:id/runs                            scanner:execute
GET  /api/v1/scanner-runs                                 scanner:read
GET  /api/v1/scanner-runs/:id                             scanner:read
GET  /api/v1/scanner-runs/:id/results                     scanner:read
GET  /api/v1/scanner-runs/:id/results.csv                 scanner:read
POST /api/v1/scanner-runs/:id/cancel                      scanner:execute

routes-trades.ts (24)
POST   /api/v1/trades/import                              trade:write
POST   /api/v1/trades/audit                               trade:write
GET    /api/v1/trades/audit/latest                        trade:read
POST   /api/v1/trades/import-broker                       trade:write
GET    /api/v1/portfolio/risk                             trade:read
POST   /api/v1/alerts                                     alert:write
GET    /api/v1/alerts                                     alert:read
DELETE /api/v1/alerts/:id                                 alert:write
GET    /api/v1/alerts/events                              alert:read
POST   /api/v1/journal                                    journal:write
GET    /api/v1/journal                                    journal:read
GET    /api/v1/journal/chart/:tradeId                     journal:read
PATCH  /api/v1/journal/:id                                journal:write
POST   /api/v1/insider                                    insider:write
GET    /api/v1/insider                                    insider:read
GET    /api/v1/analyst/context                            analyst:read
POST   /api/v1/trades/enrich-mfe                          trade:write
GET    /api/v1/trades/pnl-calendar                        trade:read
GET    /api/v1/anomalies                                  trade:read
GET    /api/v1/trades                                     trade:read
GET    /api/v1/cohorts                                    coach:read
POST   /api/v1/cohorts                                    coach:write
POST   /api/v1/cohorts/:id/members                        coach:write
GET    /api/v1/cohorts/:id/report                         coach:read

routes.ts (12 literal + 10 auth)
GET    /healthz                                           PUBLIC
GET    /readyz                                            PUBLIC
GET    /metrics                                           PUBLIC (token-checked in handler)
GET    /api/v1/users                                      user:read
POST   /api/v1/users                                      user:write
GET    /api/v1/permissions                                role:read
GET    /api/v1/roles                                      role:read
GET    /api/v1/api-keys                                   apikey:manage
POST   /api/v1/api-keys                                   apikey:manage
DELETE /api/v1/api-keys/:id                               apikey:manage
GET    /api/v1/admin/jobs                                 job:read
GET    /api/v1/admin/audit-events/verify                  audit:read
POST   /api/v1/auth/login                                 PUBLIC
POST   /api/v1/auth/signup                                PUBLIC
POST   /api/v1/auth/refresh                               PUBLIC
POST   /api/v1/auth/logout                                PUBLIC
GET    /api/v1/auth/me                                    AUTH
POST   /api/v1/auth/password/forgot                       PUBLIC
POST   /api/v1/auth/password/reset                        PUBLIC
POST   /api/v1/auth/mfa/enroll                            PUBLIC (token or single-use challenge)
POST   /api/v1/auth/mfa/confirm                           PUBLIC
POST   /api/v1/auth/mfa/verify                            PUBLIC
```
