# 10 — Agent Orchestration Platform

## 1. Scope and safety boundary

TradeSoft's agent platform manages versioned analytical agents, approved tools, provider-independent model adapters, durable workflows, executions, research reports, usage, and audit evidence. It is an analytical control plane, not an autonomous trading system.

The following boundaries are mandatory:

- Agents never receive a PostgreSQL client, SQL executor, arbitrary script runner, or unrestricted database credentials.
- Every tool invocation is schema-validated and authorized twice: the initiating actor must hold the tool's current permissions, and the pinned agent version must hold the exact tool grant and parameter scope.
- Provider API keys are worker-only mounted secrets. They are never stored in agent configuration, returned by the API, written to reports, or exposed to the browser.
- Provider selection is exact and capability-aware. The runtime never silently substitutes another provider or model when capabilities, structured-output guarantees, or pricing would materially change.
- Financial calculations remain deterministic engine or stored-read operations. Model output is interpretation and cannot alter facts, indicator values, execution decisions, or confidence evidence.
- No agent may place, route, sign, or independently execute a financial transaction. Live order placement remains disabled until a separately approved brokerage integration, authorization model, risk controls, and compliance review exist.
- Agents cannot recursively create unlimited agents or workflows. Child executions are bounded by the platform depth, task, duration, and cost limits.
- Critical execution inputs and outputs are structured and versioned. Free-form natural language is not an execution instruction or a source of financial calculations.

## 2. Package ownership

| Package | Responsibility |
| --- | --- |
| `packages/contracts` | Zod wire contracts, versioned messages, approved tool catalogue, provider ports, lifecycle/workflow/execution/report schemas |
| `packages/domain` | Pure lifecycle, DAG, condition, readiness, budget, confidence, and message-routing policy |
| `packages/engines` | Pure deterministic financial calculations and golden-testable outputs |
| `packages/db` | SQL access, migration runner, repositories, tool authorization/rate limiting/idempotency/audit, durable execution state, transactional queue |
| `apps/worker` | Provider adapters, in-process tool executors, durable `agent.execute` job, cancellation and deadline propagation |
| `apps/api` | Authenticated REST surface, Zod validation, Problem Details, conditional requests, audit of operator actions |
| `apps/web` | Ten real-data dashboard pages, permission-gated navigation, structured workflow editing and execution monitoring |

`domain` and `engines` remain pure and deterministic. Clocks, randomness, network calls, and persistence are injected or owned outside those packages.

## 3. Registry, versions, and lifecycle

The registry is organized into five squads and 27 seeded agents:

1. Market Research — 7 agents.
2. Quantitative Research — 5 agents.
3. Data Intelligence — 5 agents.
4. Backtesting and Strategy Validation — 5 agents.
5. Execution and Integrations — 5 agents.

Every agent version pins its provider, model configuration, adapter kind, capability schema version, prompt version, input/output schemas, permissions, tool grants, configuration, and resource limits. Published definitions are immutable; a definition change creates a new version.

Lifecycle:

```text
DRAFT -> REGISTERED -> ACTIVE -> DISABLED -> ARCHIVED
```

Only `ACTIVE` agents are eligible for new execution. `DISABLED` and `ARCHIVED` agents fail closed. Activation is an explicit operator action after the agent's acceptance tests pass; migration seeding does not activate agents.

Optimistic concurrency uses the agent's millisecond `updated_at` value as an ETag. Mutating routes require `If-Match`; a missing header is `PRECONDITION_REQUIRED`, and a stale or malformed value is `PRECONDITION_FAILED`.

## 4. Approved tool boundary

The v1 catalogue contains exactly twelve tools:

| Tool | Permission | Execution policy |
| --- | --- | --- |
| `get_market_overview` | `dashboard:read` | Stored read |
| `get_instrument_data` | `marketdata:read` | Stored reference/market read |
| `get_historical_candles` | `chart:read` | Stored canonical candles |
| `calculate_indicators` | `analytics:read` | Stored deterministic analytics or queued computation |
| `calculate_renko` | `analytics:read` | Stored deterministic analytics or queued computation |
| `get_sector_breadth` | `breadth:read` | Stored breadth/sector snapshots |
| `compare_relative_strength` | `rs:read` | Stored deterministic RS data or queued computation |
| `execute_scanner` | `scanner:execute` | Persisted scanner run with idempotency |
| `get_scanner_results` | `scanner:read` | Stored run/results |
| `run_backtest` | `backtest:write`, `backtest:read` | Existing deterministic backtest service with resource-backed idempotency |
| `get_strategy_performance` | `backtest:read` | Stored backtest metrics/trades/equity |
| `get_market_data_health` | `dashboard:read` | Stored freshness/job/quarantine facts |

There is no SQL, shell, ingestion mutation, credential, broker-order, or live-order tool. Unknown, disabled, or archived tools fail closed.

The dispatcher performs these steps for every invocation:

1. Resolve the enabled tool definition and the pinned agent version.
2. Parse arguments with the tool's Zod schema and enforce field, size, enum, and date bounds.
3. Verify the actor's current permissions and the agent version's exact grant and parameter scope.
4. Apply shared atomic rate-limit buckets through `ops.rate_limit_counter`.
5. Apply the tool's idempotency policy and durable invocation record.
6. Enforce timeout and remaining execution budget.
7. Normalize failures to the structured tool error contract.
8. Record validated output, provenance, latency, digests, and audit linkage.

Derived analytics are computed asynchronously by existing jobs and read from stored results. The API and agent dispatcher do not calculate indicators, Renko, RS, breadth, or similar analytics synchronously.

## 5. Workflows and durable executions

Workflow definitions are validated as directed acyclic graphs. Step keys are unique; dependencies must exist; self-dependencies and cycles are rejected. Conditions are structured `ALWAYS`, `STEP_STATUS`, `ALL_OF`, or `ANY_OF` expressions.

Steps are one of:

- `AGENT`: invokes a pinned executable agent version with structured input.
- `TOOL`: invokes one approved tool in the context of a required pinned `agentCode`.
- `CONDITION`: controls downstream readiness without performing I/O.

Execution creation atomically persists the execution, all step rows, the queued event, and the `agent.execute` job. Idempotent replay returns the original execution and job; reuse of the same key with a different request fingerprint is rejected.

The worker claims ready steps in bounded parallel batches. A step becomes ready only after all dependencies are `SUCCEEDED` or `SKIPPED`. A false condition is explicitly marked `SKIPPED`; it is never left pending. Completed steps are not re-executed after recovery.

Budgets are mandatory and bounded by the platform maxima:

| Budget | Maximum |
| --- | --- |
| Depth | 3 |
| Tasks | 20 |
| Duration | 900,000 ms |
| Cost | USD 5.000000 |

Budget checks occur before dispatch and before starting another attempt. Unknown provider pricing is not treated as zero: if the remaining budget cannot be evaluated safely, further provider spend is blocked and the execution requires operator review.

Cancellation is durable. The API records `CANCELLING`; the worker polls cancellation state and composes it into the `AbortSignal` passed to provider and tool calls. Cancellation prevents new steps and interrupts in-flight external calls where the provider supports abort. A process crash after an external request but before a durable outcome produces `UNKNOWN`, not an automatic retry.

## 6. Provider abstraction

Supported provider codes are `OPENAI`, `ANTHROPIC`, `GEMINI`, and `LOCAL`. Adapter kinds are `OPENAI_COMPATIBLE`, `ANTHROPIC_MESSAGES`, and `GEMINI_GENERATE`; local models use the OpenAI-compatible adapter only when explicitly enabled.

Each adapter:

- Sends a versioned system prompt and structured prompt.
- Requests schema-constrained structured output.
- Enforces timeout and abort signals.
- Normalizes token usage and decimal USD cost.
- Classifies retryable, permanent, and unknown outcomes.
- Redacts secrets and sensitive provider error details.
- Records a durable `UNKNOWN` attempt before external I/O and finalizes it exactly once afterward.

The provider registry resolves the exact provider/model/version and required capabilities. Missing configuration, ambiguous selection, and capability mismatch are errors; there is no silent fallback.

## 7. Messages and confidence

Messages are schema-versioned and use explicit types: `TASK_REQUEST`, `FACT_BUNDLE`, `INTERPRETATION`, `TASK_RESULT`, and `ERROR`. Fact values are typed decimals, integers, booleans, categories, or objects. Raw free-form fact strings and execution keys such as `sql`, `script`, `command`, `expression`, `naturalLanguage`, and `freeForm` are rejected in task inputs/results.

Confidence uses the documented `categorical-v1` methodology and only `HIGH`, `MEDIUM`, or `LOW`:

- `HIGH` requires complete, fresh, consistent, deterministic evidence.
- Partial, unknown, or non-deterministic evidence downgrades to `MEDIUM`.
- Insufficient, stale, or conflicted evidence downgrades to `LOW`.
- Model interpretation cannot raise confidence above the evidence level.

Numeric confidence percentages are not accepted.

## 8. Research reports and provenance

Agent reports persist the question, scope, data provenance, methodology version and steps, deterministic inputs, indicators, findings, supporting/conflicting evidence, conflicts, risks, confidence reasons, limitations, execution IDs, optional research/backtest run links, and Markdown.

Reports link to the exact execution and, where applicable, `ai.research_run` and `bt.run`. Evidence identifies dataset, source, as-of time, computation time, and record count. Reports without provenance, evidence, risks, or limitations are rejected.

The existing deterministic research and backtest APIs remain compatible. Generic agent executions may link to their outputs without changing legacy synchronous response contracts.

## 9. Persistence and audit

Migration `0032_agent_orchestration.sql` creates the normalized `ai` registry, workflow, execution, message, tool invocation, provider attempt, report, usage, and audit-link tables. It also seeds permissions, providers/models, the twelve tools, five squads, 27 registered agents, and three initial workflows.

`audit.audit_event` remains the authoritative hash-chained audit stream. `ai.agent_audit_log` and tool/provider records link to the corresponding audit event; they do not replace it. Audit links preserve both the bigint event ID and occurrence timestamp required by the composite foreign key.

Execution events are append-only and sequence-numbered. Published workflow definitions and completed execution evidence are immutable.

## 10. Retention and operations

Retention is policy-driven and must be dry-run before deletion:

- Execution steps/events and tool/provider attempts: operational retention window configured by policy.
- Research reports and provenance: retained with their linked execution/research/backtest evidence.
- Usage records: retained for billing/audit analysis according to policy.
- Audit events and audit links: seven-year audit preservation; audit-linked records are never purged ahead of the audit anchor.
- Provider prompts/outputs: retained only as required for reproducibility and redacted of secrets.

The operations runbook `docs/runbooks/agent-orchestration.md` covers provider secret mounting and rotation, unknown-outcome reconciliation, cancellation, and retention dry runs.

## 11. Acceptance gates

The platform is not complete until all of the following are demonstrated against current code and real backend data:

1. Registry lists five squads and 27 versioned agents.
2. Actor permissions and pinned agent tool grants are both enforced.
3. Unknown tools, invalid arguments, disabled agents, and archived agents fail closed.
4. Provider failures are classified, retried only when safe, and reconciled when unknown.
5. Outputs are structured, versioned, and schema-validated.
6. Research reports contain provenance, evidence, methodology, conflicts, risks, limitations, and categorical confidence.
7. Idempotency prevents duplicate executions, tool side effects, and backtests.
8. Workflow steps, events, attempts, cancellation, partial results, and child executions are observable.
9. Token and decimal USD cost usage is tracked, including unknown-cost records.
10. Agent, workflow, provider, model, tool, prompt, and execution versions are traceable.
11. Disabled and archived agents cannot start new work.
12. Failed workflows recover without duplicating completed work or unsafe external effects.
13. A negative test proves no SQL, arbitrary script, broker-order, live-order, or financial-transaction tool exists.
14. The initial Market Research, Data Quality, and Backtesting Validation agents pass independent acceptance tests before activation.
15. All ten dashboard pages use real API data and handle permission-denied, empty, error, stale, failed, partial, and cancelled states.
