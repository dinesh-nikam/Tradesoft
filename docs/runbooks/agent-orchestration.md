# Agent Orchestration Runbook

Operational procedures for the agent control plane described in
`docs/architecture/10-agent-orchestration.md`. Use this runbook for provider credential
changes, executions stuck in `RECONCILIATION_REQUIRED`, cancellation requests, and retention
reviews. It does not authorise live order placement or direct edits to `ai` evidence tables.

Apply the core rules in `docs/runbooks/README.md`: capture evidence before restarting, never
delete evidence to silence an alert, and record the time and action as you go.

## 1. Provider secrets: mounting and rotation

Provider credentials are worker-only mounted secrets. They are never stored in agent
configuration, returned by the API, written to reports, or exposed to the browser.

### Mounting

- Mount each secret as a file under the worker's secrets directory (`/run/secrets` in
  production, configurable through `LoadOptions.secretsDir`). The file name is the secret
  name; the value is the trimmed file body.
- Worker provider secret names: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`,
  `LOCAL_API_KEY`. All are optional. The worker starts without them; deterministic INITIAL
  agents do not require a provider.
- In production, `packages/config` refuses provider keys supplied through the environment and
  refuses documented placeholder values. Only secret files are accepted.
- Provider endpoints and model choices come from worker configuration
  (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GEMINI_BASE_URL`, `LOCAL_BASE_URL`) and from the
  enabled rows in `ai.ai_model_configuration`. `LOCAL` also requires
  `LOCAL_AI_ENABLED=true`; a local base URL without that flag is not registered.
- Never place a provider key in `ai.agent_configuration`, a workflow definition, an execution
  input, a report, a log line, or a support ticket. `Secret` values serialise as `[secret]`.

### Rotation

1. Record the change ticket, worker instance(s), provider code, and the models affected.
2. Write the new value to a temporary file in the same secrets directory, owned by the worker
   user and mode `0400`. Validate the value length and that it is not a documented placeholder.
3. Atomically replace the mounted file (`mv` within the same filesystem), so no reader can see
   a partial value.
4. Roll the worker with a planned restart. The worker reads mounted secrets once at startup and
   builds the provider registry from enabled model configurations; a running process will not
   pick up a replaced file.
5. Confirm the worker starts cleanly and that the provider registry contains the expected
   model codes. A missing optional credential is not a startup failure; a provider-backed
   execution that selects an unregistered provider fails closed with a provider-selection
   error.
6. Run one bounded provider-backed execution in a non-production environment, or inspect the
   next scheduled execution in production. Confirm provider attempt usage is recorded and no
   secret appears in logs, errors, audit rows, or reports.
7. Revoke the previous credential at the provider after the new credential is confirmed.

If a credential is believed compromised, follow `RB-12` first: contain and revoke, then rotate.
Do not remove audit evidence or execution attempts.

## 2. Unknown provider outcome and reconciliation

An execution reaches `RECONCILIATION_REQUIRED` with `remoteOutcomeState = UNKNOWN` when an
external provider request may have completed but no durable outcome was recorded. A crash
after the request, a timeout with an ambiguous provider response, or an interrupted process
can produce this state. The runtime never retries an unknown external effect automatically.

### Detect and contain

1. List the affected executions through `GET /api/v1/agent-executions?status=RECONCILIATION_REQUIRED`
   as a principal holding `agent:read`.
2. Open `GET /api/v1/agent-executions/{id}`. Record the execution status, workflow version,
   step states, and provider attempts. Preserve the detail response with the incident record.
3. Do not request cancellation as a way to clear the state. Cancellation is for work that
   should stop; it does not resolve whether an external request took effect.
4. Do not re-run the workflow with the same idempotency key. That is a replay of the original
   request, not a new attempt.

### Reconcile

1. Use the provider attempt metadata (provider, model, request hash, redacted error, timestamps)
   and the provider's own request identifiers or console to determine whether the external
   request completed.
2. If the provider confirms the request did **not** take effect, the execution may be replaced
   with a new execution using a new idempotency key and the same approved workflow version.
   Record the original execution ID and the provider evidence in the change ticket.
3. If the provider confirms the request **did** take effect, treat the result as an externally
   completed step. Do not resubmit it. Escalate to the platform owner to record the reconciled
   outcome through a reviewed repository change; the runtime has no HTTP route for arbitrary
   result injection.
4. If the provider cannot determine the outcome, leave the execution in
   `RECONCILIATION_REQUIRED`. It is terminal by design until an operator resolves it. Alert on
   the count and age of these executions rather than forcing a retry.

### Recovery rules

- `recoverAgentExecutionSteps` recovers interrupted step claims when the worker resumes an
  execution; it does not override a terminal `RECONCILIATION_REQUIRED` state.
- `finalizeAgentExecution` requires `remoteOutcomeState = UNKNOWN` for
  `RECONCILIATION_REQUIRED`. Do not bypass that invariant.
- Completed steps are not re-executed. Any corrective action must preserve execution events,
  provider attempts, tool invocations, and audit links.

## 3. Cancellation

Cancellation is durable and audited; it is not a process kill.

1. Confirm the execution is not already terminal (`SUCCEEDED`, `FAILED`, `PARTIAL`, `CANCELLED`,
   or `RECONCILIATION_REQUIRED`).
2. As a principal holding `agent:cancel`, call
   `POST /api/v1/agent-executions/{id}/cancel` with `{ "reason": "..." }`. The reason is
   required, trimmed, and limited to 1000 characters.
3. The API records the request and audits `agent_execution.cancellation_requested`. A queued
   execution becomes `CANCELLED`; a running execution becomes `CANCELLING`.
4. The worker polls cancellation state, stops claiming new steps, and aborts in-flight provider
   and tool calls where the adapter supports abort. Confirm the terminal state through
   `GET /api/v1/agent-executions/{id}`.
5. Do not delete queued jobs, execution events, or tool invocations to accelerate cancellation.
   If an execution remains `CANCELLING`, capture worker logs and provider attempt state, then
   follow the job/worker runbooks. A crash after an external request still produces `UNKNOWN`
   rather than a silent retry.

## 4. Retention dry run

Retention is policy-driven and must be dry-run before any deletion. There is no automated purge
endpoint in the agent platform; deletion requires a reviewed maintenance change. The following
tables hold operational evidence:

- `ai.agent_execution_step`, `ai.agent_execution_event`, `ai.agent_message`
- `ai.tool_invocation`, `ai.provider_attempt`, `ai.agent_audit_log`
- `ai.agent_research_report`
- `ai.ai_usage_record`
- linked `audit.audit_event` rows and the composite audit links

Dry-run procedure:

1. Obtain the approved retention window for each table from the current retention policy. Do
   not invent a window during an incident.
2. In a read-only transaction, count candidates older than the approved cutoff and compare with
   the previous dry run. Example shape, with the cutoff and policy predicate substituted:

   ```sql
   begin transaction read only;
   select 'ai.agent_execution_step' as relation, count(*) as candidates
     from ai.agent_execution_step
    where started_at < :cutoff;
   select 'ai.provider_attempt' as relation, count(*) as candidates
     from ai.provider_attempt
    where started_at < :cutoff;
   rollback;
   ```

3. Exclude anything linked to an audit anchor or to a research report, execution, or backtest
   that must remain reproducible. Audit events and their links have seven-year preservation and
   are never purged ahead of the audit anchor.
4. Record counts, cutoff, policy version, operator, and approver in the retention log. If counts
   differ materially from the prior run, stop and explain the difference before deleting.
5. Execute deletion only through the reviewed maintenance procedure for the approved policy.
   Never delete `audit.audit_event`, execution events needed by an open incident, or evidence
   for a `RECONCILIATION_REQUIRED` execution.

## 5. Escalation evidence to capture

For any agent incident, capture:

- execution ID, workflow code/version, agent code/version, and status history;
- step keys and states, including `SKIPPED`, `FAILED`, and `CANCELLING` steps;
- provider attempts with redacted errors and request hashes, never raw credentials or prompts
  containing secrets;
- tool invocation outcomes, rate-limit responses, idempotency keys, and audit references;
- the exact API requests and timestamps used for cancellation or reconciliation decisions.

Store the evidence with the incident record. Do not paste secrets, provider API keys, or full
prompt bodies into tickets.
