-- TradeSoft: provider-independent agent registry, approved tools, durable workflows, structured reports,
-- usage accounting, and audit links. Existing ai.research_* and bt.* remain the deterministic anchors.
-- 0031 is occupied by the concurrent scheduled-jobs migration, so this is the next sequential version.

-- --------------------------------------------------------------------------------------- registry

create table ai.agent_squad (
  id          uuid primary key default gen_random_uuid(),
  code        text not null,
  name        text not null,
  description text not null,
  created_at  timestamptz not null default now(),
  constraint uq_agent_squad_code unique (code),
  constraint ck_agent_squad_code check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  constraint ck_agent_squad_name check (char_length(name) between 1 and 128),
  constraint ck_agent_squad_description check (char_length(description) between 1 and 2000)
);

create table ai.ai_model_provider (
  id                      uuid primary key default gen_random_uuid(),
  code                    text not null,
  name                    text not null,
  adapter_kind            text not null,
  health_state            text not null default 'UNKNOWN',
  endpoint_host           text,
  capability_schema_version text not null,
  last_checked_at         timestamptz,
  created_at              timestamptz not null default now(),
  constraint uq_ai_model_provider_code unique (code),
  constraint ck_ai_model_provider_code check (code in ('OPENAI','ANTHROPIC','GEMINI','LOCAL')),
  constraint ck_ai_model_provider_adapter check (adapter_kind in
    ('OPENAI_COMPATIBLE','ANTHROPIC_MESSAGES','GEMINI_GENERATE')),
  constraint ck_ai_model_provider_health check (health_state in ('UNKNOWN','HEALTHY','DEGRADED','UNAVAILABLE')),
  constraint ck_ai_model_provider_endpoint check (endpoint_host is null or endpoint_host !~* '://|[?&](key|token|secret)=')
);

create table ai.ai_model_configuration (
  id                    uuid primary key default gen_random_uuid(),
  provider_id           uuid not null references ai.ai_model_provider(id) on delete restrict,
  model_code            text not null,
  model_version         text not null,
  capabilities          text[] not null,
  context_window        integer not null,
  max_output_tokens     integer not null,
  pricing_version       text not null,
  input_price_per_million numeric(18,6),
  output_price_per_million numeric(18,6),
  currency              text,
  timeout_ms            integer not null,
  max_retries           integer not null default 1,
  is_enabled            boolean not null default true,
  created_at            timestamptz not null default now(),
  constraint uq_ai_model_configuration unique (provider_id, model_code, model_version),
  constraint ck_ai_model_configuration_model check (char_length(model_code) between 1 and 128),
  constraint ck_ai_model_configuration_version check (char_length(model_version) between 1 and 64),
  constraint ck_ai_model_configuration_capabilities check (
    cardinality(capabilities) between 1 and 16
    and capabilities <@ array['STRUCTURED_OUTPUT','TOOL_USE','VISION','LONG_CONTEXT']::text[]),
  constraint ck_ai_model_configuration_context check (context_window > 0 and max_output_tokens > 0),
  constraint ck_ai_model_configuration_limits check (timeout_ms between 1000 and 900000 and max_retries between 0 and 5),
  constraint ck_ai_model_configuration_prices check (
    (input_price_per_million is null) = (output_price_per_million is null)),
  constraint ck_ai_model_configuration_nonnegative check (
    (input_price_per_million is null or input_price_per_million >= 0)
    and (output_price_per_million is null or output_price_per_million >= 0)),
  constraint ck_ai_model_configuration_currency check (
    (input_price_per_million is null and currency is null)
    or (input_price_per_million is not null and currency = 'USD'))
);

create table ai.agent (
  id                uuid primary key default gen_random_uuid(),
  squad_id          uuid not null references ai.agent_squad(id) on delete restrict,
  code              text not null,
  name              text not null,
  description       text not null,
  status            text not null default 'DRAFT',
  current_version_id uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint uq_agent_code unique (code),
  constraint ck_agent_code check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  constraint ck_agent_name check (char_length(name) between 1 and 128),
  constraint ck_agent_description check (char_length(description) between 1 and 4000),
  constraint ck_agent_status check (status in ('DRAFT','REGISTERED','ACTIVE','DISABLED','ARCHIVED')),
  constraint ck_agent_current_version check (
    (status = 'DRAFT' and current_version_id is null)
    or (status <> 'DRAFT' and current_version_id is not null))
);

create table ai.agent_version (
  id                      uuid primary key default gen_random_uuid(),
  agent_id                uuid not null references ai.agent(id) on delete restrict,
  version                 integer not null,
  definition_hash         text not null,
  provider_id             uuid not null references ai.ai_model_provider(id) on delete restrict,
  model_configuration_id  uuid not null references ai.ai_model_configuration(id) on delete restrict,
  capability_schema_version text not null,
  prompt_version          text not null,
  input_schema            jsonb not null,
  output_schema           jsonb not null,
  timeout_ms              integer not null,
  max_retries             integer not null,
  max_concurrency         integer not null,
  max_depth               integer not null,
  max_tasks               integer not null,
  max_cost                numeric(12,6) not null,
  currency                text not null default 'USD',
  created_at              timestamptz not null default now(),
  constraint uq_agent_version unique (agent_id, version),
  constraint uq_agent_version_agent_id unique (agent_id, id),
  constraint ck_agent_version_number check (version >= 1),
  constraint ck_agent_version_hash check (definition_hash ~ '^[a-f0-9]{64}$'),
  constraint ck_agent_version_schemas check (jsonb_typeof(input_schema) = 'object' and jsonb_typeof(output_schema) = 'object'),
  constraint ck_agent_version_limits check (
    timeout_ms between 1000 and 900000 and max_retries between 0 and 5
    and max_concurrency between 1 and 20 and max_depth between 1 and 3
    and max_tasks between 1 and 20 and max_cost > 0 and max_cost <= 5.000000),
  constraint ck_agent_version_currency check (currency = 'USD')
);

alter table ai.agent
  add constraint fk_agent_current_version foreign key (id, current_version_id)
  references ai.agent_version(agent_id, id) on delete restrict;

create table ai.agent_capability (
  agent_version_id uuid not null references ai.agent_version(id) on delete cascade,
  code             text not null,
  description      text not null,
  parameters       jsonb not null default '{}',
  created_at       timestamptz not null default now(),
  primary key (agent_version_id, code),
  constraint ck_agent_capability_code check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  constraint ck_agent_capability_parameters check (jsonb_typeof(parameters) = 'object')
);

create table ai.agent_permission (
  agent_version_id uuid not null references ai.agent_version(id) on delete cascade,
  permission       text not null,
  primary key (agent_version_id, permission),
  constraint ck_agent_permission_code check (permission ~ '^[a-z][a-z0-9]*(:[a-z0-9]+)+$')
);

create table ai.agent_configuration (
  agent_version_id uuid not null references ai.agent_version(id) on delete cascade,
  key              text not null,
  value            jsonb not null,
  created_at       timestamptz not null default now(),
  primary key (agent_version_id, key),
  constraint ck_agent_configuration_key check (key ~ '^[a-z][A-Za-z0-9_.-]{1,63}$')
);

-- --------------------------------------------------------------------------------------- tools

create table ai.agent_tool_definition (
  id                  uuid primary key default gen_random_uuid(),
  code                text not null,
  version             integer not null default 1,
  description         text not null,
  input_schema        jsonb not null,
  output_schema       jsonb not null,
  required_permissions text[] not null,
  timeout_ms          integer not null,
  rate_limit_policy   jsonb not null,
  idempotency_policy  text not null,
  audit_policy        text not null,
  error_contract      jsonb not null,
  implementation_kind text not null,
  is_enabled          boolean not null default true,
  created_at          timestamptz not null default now(),
  constraint uq_agent_tool_definition unique (code, version),
  constraint ck_agent_tool_code check (code in (
    'get_market_overview','get_instrument_data','get_historical_candles','calculate_indicators',
    'calculate_renko','get_sector_breadth','compare_relative_strength','execute_scanner',
    'get_scanner_results','run_backtest','get_strategy_performance','get_market_data_health')),
  constraint ck_agent_tool_schemas check (jsonb_typeof(input_schema) = 'object' and jsonb_typeof(output_schema) = 'object'),
  constraint ck_agent_tool_permissions check (cardinality(required_permissions) between 1 and 16),
  constraint ck_agent_tool_timeout check (timeout_ms between 1000 and 900000),
  constraint ck_agent_tool_rate_limit check (jsonb_typeof(rate_limit_policy) = 'object'),
  constraint ck_agent_tool_idempotency check (idempotency_policy in ('SAFE_RETRY','RESOURCE_BACKED')),
  constraint ck_agent_tool_audit check (audit_policy in ('ALL_INVOCATIONS','MUTATIONS_AND_FAILURES')),
  constraint ck_agent_tool_error check (jsonb_typeof(error_contract) = 'object'),
  constraint ck_agent_tool_implementation check (implementation_kind in ('STORED_READ','DETERMINISTIC_ENGINE','PERSISTED_RUN'))
);

create table ai.agent_tool_grant (
  agent_version_id uuid not null references ai.agent_version(id) on delete cascade,
  tool_definition_id uuid not null references ai.agent_tool_definition(id) on delete restrict,
  parameter_scope   jsonb not null default '{}',
  created_at        timestamptz not null default now(),
  primary key (agent_version_id, tool_definition_id),
  constraint ck_agent_tool_grant_scope check (jsonb_typeof(parameter_scope) = 'object')
);

-- --------------------------------------------------------------------------------------- workflows

create table ai.agent_workflow (
  id              uuid primary key default gen_random_uuid(),
  code            text not null,
  version         integer not null,
  name            text not null,
  description     text not null,
  status          text not null default 'DRAFT',
  definition      jsonb not null,
  budget          jsonb not null,
  definition_hash text not null,
  created_by      uuid not null references iam.app_user(id) on delete restrict,
  created_at      timestamptz not null default now(),
  published_at    timestamptz,
  constraint uq_agent_workflow unique (code, version),
  constraint ck_agent_workflow_code check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  constraint ck_agent_workflow_status check (status in ('DRAFT','PUBLISHED','ARCHIVED')),
  constraint ck_agent_workflow_definition check (jsonb_typeof(definition) = 'object'),
  constraint ck_agent_workflow_budget check (jsonb_typeof(budget) = 'object'),
  constraint ck_agent_workflow_hash check (definition_hash ~ '^[a-f0-9]{64}$'),
  constraint ck_agent_workflow_published check (
    (status = 'PUBLISHED' and published_at is not null)
    or (status = 'DRAFT' and published_at is null)
    or status = 'ARCHIVED')
);

create table ai.agent_workflow_step (
  workflow_id uuid not null references ai.agent_workflow(id) on delete cascade,
  step_key    text not null,
  kind        text not null,
  config      jsonb not null,
  position    integer not null,
  timeout_ms  integer not null,
  max_retries integer not null,
  primary key (workflow_id, step_key),
  constraint ck_agent_workflow_step_key check (step_key ~ '^[A-Za-z][A-Za-z0-9_.-]{0,63}$'),
  constraint ck_agent_workflow_step_kind check (kind in ('AGENT','TOOL','CONDITION')),
  constraint ck_agent_workflow_step_config check (jsonb_typeof(config) = 'object'),
  constraint ck_agent_workflow_step_position check (position >= 0),
  constraint ck_agent_workflow_step_timeout check (timeout_ms between 1000 and 900000),
  constraint ck_agent_workflow_step_retries check (max_retries between 0 and 5)
);

create table ai.agent_workflow_dependency (
  workflow_id        uuid not null,
  step_key           text not null,
  depends_on_step_key text not null,
  primary key (workflow_id, step_key, depends_on_step_key),
  constraint fk_agent_workflow_dependency_step foreign key (workflow_id, step_key)
    references ai.agent_workflow_step(workflow_id, step_key) on delete cascade,
  constraint fk_agent_workflow_dependency_parent foreign key (workflow_id, depends_on_step_key)
    references ai.agent_workflow_step(workflow_id, step_key) on delete cascade,
  constraint ck_agent_workflow_dependency_no_self check (step_key <> depends_on_step_key)
);

-- --------------------------------------------------------------------------------------- executions

create table ai.agent_execution (
  id                      uuid primary key default gen_random_uuid(),
  workflow_id             uuid not null references ai.agent_workflow(id) on delete restrict,
  workflow_version        integer not null,
  initiated_by            uuid not null references iam.app_user(id) on delete restrict,
  parent_execution_id     uuid references ai.agent_execution(id) on delete restrict,
  status                  text not null default 'QUEUED',
  deadline                timestamptz not null,
  budget                  jsonb not null,
  idempotency_key         text,
  fingerprint             text not null,
  remote_outcome_state    text not null default 'NOT_APPLICABLE',
  cancellation_requested_at timestamptz,
  created_at              timestamptz not null default now(),
  started_at              timestamptz,
  completed_at            timestamptz,
  constraint uq_agent_execution_workflow_id unique (id, workflow_id),
  constraint ck_agent_execution_status check (status in
    ('QUEUED','RUNNING','CANCELLING','CANCELLED','SUCCEEDED','FAILED','PARTIAL','RECONCILIATION_REQUIRED')),
  constraint ck_agent_execution_budget check (jsonb_typeof(budget) = 'object'),
  constraint ck_agent_execution_fingerprint check (fingerprint ~ '^[a-f0-9]{64}$'),
  constraint ck_agent_execution_remote check (remote_outcome_state in ('NOT_APPLICABLE','PENDING','SETTLED','UNKNOWN')),
  constraint ck_agent_execution_reconciliation check (
    status <> 'RECONCILIATION_REQUIRED' or remote_outcome_state = 'UNKNOWN'),
  constraint ck_agent_execution_cancelled_remote check (
    status <> 'CANCELLED' or remote_outcome_state in ('NOT_APPLICABLE','SETTLED','UNKNOWN')),
  constraint ck_agent_execution_terminal check (
    (status in ('CANCELLED','SUCCEEDED','FAILED','PARTIAL')) = (completed_at is not null)),
  constraint ck_agent_execution_started check (
    (status = 'QUEUED' and started_at is null)
    or status = 'CANCELLED'
    or (status not in ('QUEUED', 'CANCELLED') and started_at is not null))
);

-- A partial unique index cannot be expressed as a table constraint.
create unique index uq_agent_execution_idempotency
  on ai.agent_execution (workflow_id, idempotency_key)
  where idempotency_key is not null;

create table ai.agent_execution_step (
  execution_id uuid not null references ai.agent_execution(id) on delete cascade,
  workflow_id  uuid not null,
  step_key     text not null,
  status       text not null default 'PENDING',
  attempt_count integer not null default 0,
  input        jsonb not null default '{}',
  output       jsonb,
  error        jsonb,
  started_at   timestamptz,
  ended_at     timestamptz,
  primary key (execution_id, step_key),
  constraint fk_agent_execution_step_workflow foreign key (execution_id, workflow_id)
    references ai.agent_execution(id, workflow_id) on delete cascade,
  constraint fk_agent_execution_step_definition foreign key (workflow_id, step_key)
    references ai.agent_workflow_step(workflow_id, step_key) on delete restrict,
  constraint ck_agent_execution_step_status check (status in
    ('PENDING','READY','RUNNING','RETRY_WAIT','SUCCEEDED','FAILED','SKIPPED','CANCELLED')),
  constraint ck_agent_execution_step_attempts check (attempt_count >= 0),
  constraint ck_agent_execution_step_input check (jsonb_typeof(input) = 'object'),
  constraint ck_agent_execution_step_output check (output is null or jsonb_typeof(output) = 'object'),
  constraint ck_agent_execution_step_error check (error is null or jsonb_typeof(error) = 'object'),
  constraint ck_agent_execution_step_times check (
    (started_at is null and ended_at is null)
    or (started_at is not null and ended_at is null)
    or (started_at is not null and ended_at is not null and ended_at >= started_at))
);
create index ix_agent_execution_step_status on ai.agent_execution_step (execution_id, status);

create table ai.agent_execution_event (
  id          uuid primary key default gen_random_uuid(),
  execution_id uuid not null references ai.agent_execution(id) on delete cascade,
  sequence    integer not null,
  type        text not null,
  payload     jsonb not null default '{}',
  actor_id    uuid references iam.app_user(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint uq_agent_execution_event unique (execution_id, sequence),
  constraint ck_agent_execution_event_sequence check (sequence >= 1),
  constraint ck_agent_execution_event_type check (type ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  constraint ck_agent_execution_event_payload check (jsonb_typeof(payload) = 'object')
);
create index ix_agent_execution_event_execution on ai.agent_execution_event (execution_id, sequence);

create table ai.agent_message (
  id                      uuid primary key default gen_random_uuid(),
  schema_version          integer not null default 1,
  workflow_id             uuid not null references ai.agent_workflow(id) on delete restrict,
  execution_id            uuid references ai.agent_execution(id) on delete cascade,
  source_agent_version_id uuid not null references ai.agent_version(id) on delete restrict,
  destination_agent_version_id uuid references ai.agent_version(id) on delete restrict,
  type                    text not null,
  correlation_id          uuid not null,
  causation_id            uuid,
  payload                 jsonb not null,
  created_at              timestamptz not null default now(),
  constraint ck_agent_message_version check (schema_version = 1),
  constraint ck_agent_message_type check (type in ('TASK_REQUEST','FACT_BUNDLE','INTERPRETATION','TASK_RESULT','ERROR')),
  constraint ck_agent_message_payload check (jsonb_typeof(payload) = 'object')
);
create index ix_agent_message_execution on ai.agent_message (execution_id, created_at);
create index ix_agent_message_correlation on ai.agent_message (correlation_id);

-- --------------------------------------------------------------------------------------- traces

create table ai.tool_invocation (
  id                    uuid primary key default gen_random_uuid(),
  execution_id          uuid not null references ai.agent_execution(id) on delete cascade,
  step_key              text not null,
  tool_definition_id    uuid not null references ai.agent_tool_definition(id) on delete restrict,
  actor_id              uuid not null references iam.app_user(id) on delete restrict,
  agent_version_id      uuid not null references ai.agent_version(id) on delete restrict,
  authorization_decision text not null,
  argument_digest       text not null,
  result_digest         text,
  rate_limit_bucket     text not null,
  idempotency_key       text,
  outcome               text not null,
  latency_ms            integer,
  audit_event_id        bigint,
  audit_event_occurred_at timestamptz,
  error                 jsonb,
  created_at            timestamptz not null default now(),
  constraint fk_tool_invocation_step foreign key (execution_id, step_key)
    references ai.agent_execution_step(execution_id, step_key) on delete cascade,
  constraint fk_tool_invocation_audit foreign key (audit_event_occurred_at, audit_event_id)
    references audit.audit_event(occurred_at, id) on delete restrict,
  constraint ck_tool_invocation_authorization check (authorization_decision in
    ('ALLOWED','ACTOR_FORBIDDEN','AGENT_FORBIDDEN','SCOPE_FORBIDDEN')),
  constraint ck_tool_invocation_digests check (
    argument_digest ~ '^[a-f0-9]{64}$' and (result_digest is null or result_digest ~ '^[a-f0-9]{64}$')),
  constraint ck_tool_invocation_outcome check (outcome in
    ('SUCCEEDED','FAILED','TIMED_OUT','RATE_LIMITED','REJECTED','UNKNOWN')),
  constraint ck_tool_invocation_latency check (latency_ms is null or latency_ms >= 0),
  constraint ck_tool_invocation_audit_pair check (
    (audit_event_id is null) = (audit_event_occurred_at is null)),
  constraint ck_tool_invocation_error check (error is null or jsonb_typeof(error) = 'object')
);
create index ix_tool_invocation_execution on ai.tool_invocation (execution_id, created_at);
create index ix_tool_invocation_tool on ai.tool_invocation (tool_definition_id, created_at);
create unique index uq_tool_invocation_idempotency on ai.tool_invocation (execution_id, tool_definition_id, idempotency_key)
  where idempotency_key is not null;

create table ai.provider_attempt (
  id                    uuid primary key default gen_random_uuid(),
  execution_id          uuid not null references ai.agent_execution(id) on delete cascade,
  step_key              text not null,
  provider_id           uuid not null references ai.ai_model_provider(id) on delete restrict,
  model_configuration_id uuid not null references ai.ai_model_configuration(id) on delete restrict,
  attempt_number        integer not null,
  request_hash          text not null,
  outcome               text not null,
  input_tokens          integer not null default 0,
  output_tokens         integer not null default 0,
  cost                  numeric(18,6),
  currency              text,
  latency_ms            integer not null,
  provider_request_id   text,
  redacted_error        jsonb,
  started_at            timestamptz not null default now(),
  completed_at          timestamptz,
  constraint fk_provider_attempt_step foreign key (execution_id, step_key)
    references ai.agent_execution_step(execution_id, step_key) on delete cascade,
  constraint uq_provider_attempt unique (execution_id, step_key, attempt_number),
  constraint ck_provider_attempt_number check (attempt_number >= 1),
  constraint ck_provider_attempt_hash check (request_hash ~ '^[a-f0-9]{64}$'),
  constraint ck_provider_attempt_outcome check (outcome in
    ('SUCCEEDED','FAILED_RETRYABLE','FAILED_PERMANENT','UNKNOWN')),
  constraint ck_provider_attempt_tokens check (input_tokens >= 0 and output_tokens >= 0),
  constraint ck_provider_attempt_cost check (
    (cost is null and currency is null) or (cost is not null and cost >= 0 and currency = 'USD')),
  constraint ck_provider_attempt_latency check (latency_ms >= 0),
  constraint ck_provider_attempt_error check (redacted_error is null or jsonb_typeof(redacted_error) = 'object'),
  constraint ck_provider_attempt_times check (completed_at is null or completed_at >= started_at)
);
create index ix_provider_attempt_execution on ai.provider_attempt (execution_id, outcome);
create index ix_provider_attempt_provider_time on ai.provider_attempt (provider_id, started_at desc);

-- --------------------------------------------------------------------------------------- reports and usage

create table ai.agent_research_report (
  id               uuid primary key default gen_random_uuid(),
  execution_id     uuid not null references ai.agent_execution(id) on delete restrict,
  question         text not null,
  scope            jsonb not null,
  data_provenance  jsonb not null,
  methodology      jsonb not null,
  indicators       jsonb not null default '[]',
  findings         jsonb not null,
  evidence         jsonb not null,
  conflicts        text[] not null default '{}',
  risks            text[] not null,
  confidence       jsonb not null,
  limitations      text[] not null,
  execution_ids    uuid[] not null,
  research_run_id  uuid references ai.research_run(id) on delete restrict,
  backtest_run_id  uuid references bt.run(id) on delete restrict,
  markdown         text not null,
  created_at       timestamptz not null default now(),
  constraint ck_agent_report_question check (char_length(question) between 3 and 4000),
  constraint ck_agent_report_objects check (
    jsonb_typeof(scope) = 'object' and jsonb_typeof(data_provenance) = 'array'
    and jsonb_typeof(methodology) = 'object' and jsonb_typeof(indicators) = 'array'
    and jsonb_typeof(findings) = 'array' and jsonb_typeof(evidence) = 'array'
    and jsonb_typeof(confidence) = 'object'),
  constraint ck_agent_report_arrays check (
    cardinality(execution_ids) between 1 and 1000
    and cardinality(risks) between 1 and 100
    and cardinality(limitations) between 1 and 100),
  constraint ck_agent_report_confidence check (
    confidence->>'methodology' = 'categorical-v1'
    and confidence->>'level' in ('HIGH','MEDIUM','LOW')),
  constraint ck_agent_report_markdown check (char_length(markdown) between 1 and 1000000)
);
create index ix_agent_report_execution on ai.agent_research_report (execution_id, created_at);
create index ix_agent_report_research on ai.agent_research_report (research_run_id);
create index ix_agent_report_backtest on ai.agent_research_report (backtest_run_id);

create table ai.ai_usage_record (
  id                    uuid primary key default gen_random_uuid(),
  provider_id           uuid not null references ai.ai_model_provider(id) on delete restrict,
  model_configuration_id uuid not null references ai.ai_model_configuration(id) on delete restrict,
  execution_id          uuid not null references ai.agent_execution(id) on delete restrict,
  provider_attempt_id   uuid not null references ai.provider_attempt(id) on delete restrict,
  input_tokens          integer not null,
  output_tokens         integer not null,
  total_tokens          integer not null,
  cost                  numeric(18,6),
  currency              text,
  recorded_at           timestamptz not null default now(),
  constraint uq_ai_usage_attempt unique (provider_attempt_id),
  constraint ck_ai_usage_tokens check (
    input_tokens >= 0 and output_tokens >= 0 and total_tokens = input_tokens + output_tokens),
  constraint ck_ai_usage_cost check (
    (cost is null and currency is null) or (cost is not null and cost >= 0 and currency = 'USD'))
);
create index ix_ai_usage_provider_time on ai.ai_usage_record (provider_id, recorded_at desc);
create index ix_ai_usage_execution on ai.ai_usage_record (execution_id, recorded_at);

create table ai.agent_audit_log (
  id                      uuid primary key default gen_random_uuid(),
  execution_id            uuid references ai.agent_execution(id) on delete restrict,
  agent_id                uuid references ai.agent(id) on delete restrict,
  agent_version_id        uuid references ai.agent_version(id) on delete restrict,
  action                  text not null,
  audit_event_occurred_at timestamptz not null,
  audit_event_id          bigint not null,
  created_at              timestamptz not null default now(),
  constraint fk_agent_audit_event foreign key (audit_event_occurred_at, audit_event_id)
    references audit.audit_event(occurred_at, id) on delete restrict,
  constraint ck_agent_audit_action check (action ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$')
);
create index ix_agent_audit_execution on ai.agent_audit_log (execution_id, created_at);
create index ix_agent_audit_agent on ai.agent_audit_log (agent_id, created_at);

create index ix_agent_squad_status on ai.agent (squad_id, status);
create index ix_agent_status_created on ai.agent (status, created_at desc);
create index ix_agent_execution_status_created on ai.agent_execution (status, created_at desc);
create index ix_agent_execution_workflow on ai.agent_execution (workflow_id, workflow_version, created_at desc);
create index ix_agent_execution_parent on ai.agent_execution (parent_execution_id) where parent_execution_id is not null;
create index ix_agent_workflow_status on ai.agent_workflow (status, code, version);

-- --------------------------------------------------------------------------------------- immutability

create function ai.agent_version_immutable() returns trigger
language plpgsql
as $$
begin
  raise exception 'agent versions are immutable';
end;
$$;
create trigger trg_agent_version_immutable before update or delete on ai.agent_version
  for each row execute function ai.agent_version_immutable();

create function ai.agent_workflow_published_immutable() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.published_at is not null then
      raise exception 'published workflows cannot be deleted';
    end if;
    return old;
  end if;
  if old.published_at is not null and (
    new.code is distinct from old.code
    or new.version is distinct from old.version
    or new.name is distinct from old.name
    or new.description is distinct from old.description
    or new.definition is distinct from old.definition
    or new.budget is distinct from old.budget
    or new.definition_hash is distinct from old.definition_hash
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or new.published_at is distinct from old.published_at) then
    raise exception 'published workflow definitions are immutable';
  end if;
  return new;
end;
$$;
create trigger trg_agent_workflow_published_immutable before update or delete on ai.agent_workflow
  for each row execute function ai.agent_workflow_published_immutable();

create function ai.agent_workflow_step_published_immutable() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from ai.agent_workflow w
       where w.id = new.workflow_id and w.published_at is not null
    ) then
      raise exception 'published workflow steps are immutable';
    end if;
    return new;
  end if;
  if exists (
    select 1 from ai.agent_workflow w
     where w.id = old.workflow_id and w.published_at is not null
  ) then
    raise exception 'published workflow steps are immutable';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
create trigger trg_agent_workflow_step_published_immutable before insert or update or delete on ai.agent_workflow_step
  for each row execute function ai.agent_workflow_step_published_immutable();

create function ai.agent_workflow_dependency_published_immutable() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from ai.agent_workflow w
       where w.id = new.workflow_id and w.published_at is not null
    ) then
      raise exception 'published workflow dependencies are immutable';
    end if;
    return new;
  end if;
  if exists (
    select 1 from ai.agent_workflow w
     where w.id = old.workflow_id and w.published_at is not null
  ) then
    raise exception 'published workflow dependencies are immutable';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
create trigger trg_agent_workflow_dependency_published_immutable before insert or update or delete on ai.agent_workflow_dependency
  for each row execute function ai.agent_workflow_dependency_published_immutable();

create function ai.agent_execution_event_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'agent execution events are append-only';
end;
$$;
create trigger trg_agent_execution_event_append_only before update or delete on ai.agent_execution_event
  for each row execute function ai.agent_execution_event_append_only();

-- --------------------------------------------------------------------------------------- permissions

insert into iam.permission (code, description) values
  ('agent:read', 'Read agent registry, workflows, executions, tools, providers, and models'),
  ('agent:write', 'Create, version, activate, disable, and archive agents'),
  ('agent:execute', 'Execute approved agent workflows'),
  ('agent:cancel', 'Request cancellation of agent workflow executions'),
  ('ai:usage:read', 'Read AI provider token and cost usage')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ADMIN', 'agent:read'),
    ('ADMIN', 'agent:write'),
    ('ADMIN', 'agent:execute'),
    ('ADMIN', 'agent:cancel'),
    ('ADMIN', 'ai:usage:read'),
    ('ANALYST', 'agent:read'),
    ('ANALYST', 'agent:execute'),
    ('ANALYST', 'ai:usage:read'),
    ('VIEWER', 'agent:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;

-- --------------------------------------------------------------------------------------- providers and models

insert into ai.ai_model_provider (code, name, adapter_kind, health_state, endpoint_host, capability_schema_version)
values
  ('OPENAI', 'OpenAI', 'OPENAI_COMPATIBLE', 'UNKNOWN', 'api.openai.com', 'provider-capabilities-v1'),
  ('ANTHROPIC', 'Anthropic', 'ANTHROPIC_MESSAGES', 'UNKNOWN', 'api.anthropic.com', 'provider-capabilities-v1'),
  ('GEMINI', 'Google Gemini', 'GEMINI_GENERATE', 'UNKNOWN', 'generativelanguage.googleapis.com', 'provider-capabilities-v1'),
  ('LOCAL', 'Local OpenAI-compatible model', 'OPENAI_COMPATIBLE', 'UNKNOWN', null, 'provider-capabilities-v1')
on conflict (code) do nothing;

insert into ai.ai_model_configuration (
  provider_id, model_code, model_version, capabilities, context_window, max_output_tokens,
  pricing_version, input_price_per_million, output_price_per_million, currency, timeout_ms, max_retries, is_enabled
)
select p.id, m.model_code, m.model_version, m.capabilities, m.context_window, m.max_output_tokens,
       'catalog-2026-11-29', m.input_price, m.output_price,
       case when m.input_price is null and m.output_price is null then null else 'USD' end,
       60000, 1, m.is_enabled
  from ai.ai_model_provider p
  join (values
    ('OPENAI', 'gpt-4.1-mini', '2025-04-14', array['STRUCTURED_OUTPUT','TOOL_USE','LONG_CONTEXT']::text[], 1047576, 32768, 0.400000, 0.800000, true),
    ('ANTHROPIC', 'claude-3-5-haiku-latest', '2025-10-01', array['STRUCTURED_OUTPUT','TOOL_USE','LONG_CONTEXT']::text[], 200000, 8192, 0.800000, 4.000000, true),
    ('GEMINI', 'gemini-2.0-flash', '2025-02-05', array['STRUCTURED_OUTPUT','TOOL_USE','LONG_CONTEXT']::text[], 1048576, 8192, 0.100000, 0.400000, true),
    ('LOCAL', 'local-default', '1', array['STRUCTURED_OUTPUT']::text[], 32768, 8192, null, null, false)
  ) as m(provider_code, model_code, model_version, capabilities, context_window, max_output_tokens, input_price, output_price, is_enabled)
    on m.provider_code = p.code
on conflict (provider_id, model_code, model_version) do nothing;

-- --------------------------------------------------------------------------------------- approved tools

insert into ai.agent_tool_definition (
  code, version, description, input_schema, output_schema, required_permissions,
  timeout_ms, rate_limit_policy, idempotency_policy, audit_policy, error_contract, implementation_kind
)
values
  ('get_market_overview', 1, 'Read the stored market dashboard overview.',
   '{"type":"object","properties":{"groupCode":{"type":"string"},"asOf":{"type":"string","format":"date"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['dashboard:read'], 10000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('get_instrument_data', 1, 'Read stored reference and market-data facts for an instrument.',
   '{"type":"object","required":["instrumentId"],"properties":{"instrumentId":{"type":"string","format":"uuid"},"symbol":{"type":"string"},"exchangeCode":{"type":"string"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['marketdata:read'], 10000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('get_historical_candles', 1, 'Read stored canonical candles with timeframe and session provenance.',
   '{"type":"object","required":["instrumentId","timeframe","from","to"],"properties":{"instrumentId":{"type":"string","format":"uuid"},"timeframe":{"type":"string"},"from":{"type":"string","format":"date"},"to":{"type":"string","format":"date"},"limit":{"type":"integer","minimum":1,"maximum":5000}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['chart:read'], 15000, '{"scope":"ACTOR","limit":60,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('calculate_indicators', 1, 'Read or deterministically calculate supported indicators using existing engines.',
   '{"type":"object","required":["instrumentId","timeframe","indicators"],"properties":{"instrumentId":{"type":"string","format":"uuid"},"timeframe":{"type":"string"},"indicators":{"type":"array","minItems":1,"items":{"type":"string"}},"from":{"type":"string","format":"date"},"to":{"type":"string","format":"date"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['analytics:read'], 30000, '{"scope":"AGENT","limit":30,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'DETERMINISTIC_ENGINE'),
  ('calculate_renko', 1, 'Read or deterministically calculate Renko bricks with supported sizes.',
   '{"type":"object","required":["instrumentId","timeframe","brickPct"],"properties":{"instrumentId":{"type":"string","format":"uuid"},"timeframe":{"type":"string"},"brickPct":{"type":"string"},"priceSource":{"type":"string","enum":["CLOSE","HIGH_LOW"]}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['analytics:read'], 30000, '{"scope":"AGENT","limit":30,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'DETERMINISTIC_ENGINE'),
  ('get_sector_breadth', 1, 'Read stored market and sector breadth snapshots.',
   '{"type":"object","properties":{"groupCode":{"type":"string"},"asOf":{"type":"string","format":"date"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['breadth:read'], 10000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('compare_relative_strength', 1, 'Read or deterministically calculate the stored relative-strength matrix.',
   '{"type":"object","required":["baseInstrumentId","comparisonInstrumentIds","timeframe"],"properties":{"baseInstrumentId":{"type":"string","format":"uuid"},"comparisonInstrumentIds":{"type":"array","minItems":1,"items":{"type":"string","format":"uuid"}},"timeframe":{"type":"string"},"asOf":{"type":"string","format":"date"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['rs:read'], 30000, '{"scope":"AGENT","limit":30,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'DETERMINISTIC_ENGINE'),
  ('execute_scanner', 1, 'Execute an approved stored scanner through the existing scanner path.',
   '{"type":"object","required":["scannerId"],"properties":{"scannerId":{"type":"string","format":"uuid"},"asOf":{"type":"string","format":"date"},"parameters":{"type":"object"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['scanner:execute'], 60000, '{"scope":"ACTOR","limit":10,"windowSeconds":60}'::jsonb,
   'RESOURCE_BACKED', 'MUTATIONS_AND_FAILURES', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'PERSISTED_RUN'),
  ('get_scanner_results', 1, 'Read stored scanner run results.',
   '{"type":"object","required":["scannerRunId"],"properties":{"scannerRunId":{"type":"string","format":"uuid"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['scanner:read'], 10000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('run_backtest', 1, 'Delegate a backtest to the existing deterministic backtest execution path.',
   '{"type":"object","required":["instrumentId","from","to","initialCapital"],"properties":{"strategyId":{"type":"string","format":"uuid"},"strategy":{"type":"object"},"instrumentId":{"type":"string","format":"uuid"},"timeframe":{"type":"string"},"from":{"type":"string","format":"date"},"to":{"type":"string","format":"date"},"initialCapital":{"type":"string"},"positionSizePct":{"type":"string"},"costs":{"type":"object"},"allowShort":{"type":"boolean"},"executionDelayBars":{"type":"integer"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['backtest:write','backtest:read'], 300000, '{"scope":"ACTOR","limit":5,"windowSeconds":60}'::jsonb,
   'RESOURCE_BACKED', 'MUTATIONS_AND_FAILURES', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'PERSISTED_RUN'),
  ('get_strategy_performance', 1, 'Read stored backtest performance, trades, and equity summaries.',
   '{"type":"object","required":["runId"],"properties":{"runId":{"type":"string","format":"uuid"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['backtest:read'], 15000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ'),
  ('get_market_data_health', 1, 'Read stored freshness, job, and quarantine facts without mutation.',
   '{"type":"object","properties":{"exchangeCode":{"type":"string"},"asOf":{"type":"string","format":"date"}},"additionalProperties":false}'::jsonb,
   '{"type":"object","required":["data","provenance","asOf"],"properties":{"data":{"type":"object"},"provenance":{"type":"array","minItems":1},"asOf":{"type":["string","null"]}},"additionalProperties":false}'::jsonb,
   array['dashboard:read'], 10000, '{"scope":"ACTOR","limit":120,"windowSeconds":60}'::jsonb,
   'SAFE_RETRY', 'ALL_INVOCATIONS', '{"code":"TOOL_EXECUTION_FAILED","message":"The tool could not complete","retryable":true,"details":{}}'::jsonb, 'STORED_READ')
on conflict (code, version) do nothing;

-- --------------------------------------------------------------------------------------- squads and agents

insert into ai.agent_squad (code, name, description) values
  ('MARKET_RESEARCH', 'Market Research', 'Market structure, trend, technical, sector, relative-strength, regime, and report research.'),
  ('QUANTITATIVE_RESEARCH', 'Quantitative Research', 'Deterministic strategy, indicator, scanner, signal-validation, and optimization research.'),
  ('DATA_INTELLIGENCE', 'Data Intelligence', 'Market-data coverage, quality, exchange integration, instrument discovery, and reconciliation.'),
  ('BACKTESTING_VALIDATION', 'Backtesting and Strategy Validation', 'Backtesting, performance, risk, walk-forward, and portfolio-simulation validation.'),
  ('EXECUTION_INTEGRATIONS', 'Execution and Integrations', 'Read-only brokerage facts, portfolio monitoring, simulation, execution monitoring, and integration health.')
on conflict (code) do nothing;

insert into ai.agent (squad_id, code, name, description, status)
select s.id, a.code, a.name, a.description, 'DRAFT'
  from (values
    ('MARKET_RESEARCH', 'MARKET_RESEARCH', 'Market Research', 'Builds deterministic market overview and breadth findings from stored facts.', 'INITIAL', 'market_research', 'MARKET', array['dashboard:read','breadth:read']::text[], array['get_market_overview','get_sector_breadth']::text[], array['MARKET_OVERVIEW','BREADTH_ANALYSIS']::text[]),
    ('MARKET_RESEARCH', 'MARKET_TREND', 'Market Trend', 'Classifies stored market trend and breadth without inventing prices.', 'EXPANSION', null, null, array['dashboard:read','breadth:read']::text[], array['get_market_overview','get_sector_breadth']::text[], array['TREND_CLASSIFICATION']::text[]),
    ('MARKET_RESEARCH', 'TECHNICAL_ANALYSIS', 'Technical Analysis', 'Classifies stored indicator and trend state for instruments.', 'EXPANSION', null, 'TECHNICAL', array['analytics:read','chart:read']::text[], array['get_historical_candles','calculate_indicators']::text[], array['TECHNICAL_CLASSIFICATION']::text[]),
    ('MARKET_RESEARCH', 'SECTOR_ROTATION', 'Sector Rotation', 'Ranks stored sector breadth and relative performance.', 'EXPANSION', null, 'SECTOR', array['breadth:read','rs:read']::text[], array['get_sector_breadth','compare_relative_strength']::text[], array['SECTOR_ROTATION']::text[]),
    ('MARKET_RESEARCH', 'RELATIVE_STRENGTH', 'Relative Strength', 'Reads and interprets the deterministic relative-strength matrix.', 'EXPANSION', null, 'RELATIVE_STRENGTH', array['rs:read']::text[], array['compare_relative_strength']::text[], array['RELATIVE_STRENGTH']::text[]),
    ('MARKET_RESEARCH', 'MARKET_REGIME', 'Market Regime', 'Classifies market regime from stored breadth and indicator evidence.', 'EXPANSION', null, null, array['dashboard:read','breadth:read','analytics:read']::text[], array['get_market_overview','get_sector_breadth','calculate_indicators']::text[], array['REGIME_CLASSIFICATION']::text[]),
    ('MARKET_RESEARCH', 'RESEARCH_REPORT', 'Research Report', 'Synthesizes structured findings with provenance and limitations.', 'EXPANSION', null, null, array['research:read']::text[], array[]::text[], array['REPORT_SYNTHESIS']::text[]),
    ('QUANTITATIVE_RESEARCH', 'QUANT_STRATEGY', 'Quant Strategy', 'Evaluates bounded deterministic strategy hypotheses with scanners and backtests.', 'EXPANSION', null, null, array['scanner:execute','backtest:write','backtest:read']::text[], array['execute_scanner','run_backtest']::text[], array['STRATEGY_RESEARCH']::text[]),
    ('QUANTITATIVE_RESEARCH', 'INDICATOR_RESEARCH', 'Indicator Research', 'Researches stored indicator behavior through deterministic engines.', 'EXPANSION', null, null, array['analytics:read']::text[], array['calculate_indicators']::text[], array['INDICATOR_RESEARCH']::text[]),
    ('QUANTITATIVE_RESEARCH', 'SCANNER_RESEARCH', 'Scanner Research', 'Executes approved scanners and interprets stored results.', 'EXPANSION', null, 'SCANNER', array['scanner:execute','scanner:read']::text[], array['execute_scanner','get_scanner_results']::text[], array['SCANNER_RESEARCH']::text[]),
    ('QUANTITATIVE_RESEARCH', 'SIGNAL_VALIDATION', 'Signal Validation', 'Validates stored signals against scanner and backtest evidence.', 'EXPANSION', null, null, array['scanner:read','backtest:read']::text[], array['get_scanner_results','get_strategy_performance']::text[], array['SIGNAL_VALIDATION']::text[]),
    ('QUANTITATIVE_RESEARCH', 'STRATEGY_OPTIMIZATION', 'Strategy Optimization', 'Performs bounded deterministic backtest evaluations without live execution.', 'EXPANSION', null, null, array['backtest:write','backtest:read']::text[], array['run_backtest','get_strategy_performance']::text[], array['BOUNDED_OPTIMIZATION']::text[]),
    ('DATA_INTELLIGENCE', 'MARKET_DATA', 'Market Data', 'Reads stored instrument and historical market-data coverage.', 'EXPANSION', null, null, array['marketdata:read','chart:read']::text[], array['get_instrument_data','get_historical_candles']::text[], array['MARKET_DATA_COVERAGE']::text[]),
    ('DATA_INTELLIGENCE', 'DATA_QUALITY', 'Data Quality', 'Reports stored freshness, job, quarantine, and dataset-quality facts without mutation.', 'INITIAL', 'data_quality', 'DATA_QUALITY', array['dashboard:read','marketdata:read']::text[], array['get_market_data_health']::text[], array['DATA_QUALITY']::text[]),
    ('DATA_INTELLIGENCE', 'EXCHANGE_INTEGRATION', 'Exchange Integration', 'Reads authorized exchange integration health without credentials or mutation.', 'EXPANSION', null, null, array['dashboard:read']::text[], array['get_market_data_health']::text[], array['EXCHANGE_HEALTH']::text[]),
    ('DATA_INTELLIGENCE', 'INSTRUMENT_DISCOVERY', 'Instrument Discovery', 'Discovers instruments through stored reference reads only.', 'EXPANSION', null, null, array['marketdata:read']::text[], array['get_instrument_data']::text[], array['INSTRUMENT_DISCOVERY']::text[]),
    ('DATA_INTELLIGENCE', 'DATA_RECONCILIATION', 'Data Reconciliation', 'Reads stored quarantine and correction facts without applying corrections.', 'EXPANSION', null, null, array['dashboard:read','marketdata:read']::text[], array['get_market_data_health','get_instrument_data']::text[], array['RECONCILIATION_ANALYSIS']::text[]),
    ('BACKTESTING_VALIDATION', 'BACKTESTING_VALIDATION', 'Backtesting Validation', 'Runs or reads deterministic backtests with full engine and bias provenance.', 'INITIAL', 'backtesting_validation', 'BACKTEST', array['backtest:write','backtest:read']::text[], array['run_backtest','get_strategy_performance']::text[], array['BACKTEST_VALIDATION']::text[]),
    ('BACKTESTING_VALIDATION', 'STRATEGY_PERFORMANCE', 'Strategy Performance', 'Reads stored strategy performance, trade, and equity summaries.', 'EXPANSION', null, null, array['backtest:read']::text[], array['get_strategy_performance']::text[], array['PERFORMANCE_ANALYSIS']::text[]),
    ('BACKTESTING_VALIDATION', 'RISK_ANALYSIS', 'Risk Analysis', 'Analyzes stored backtest and portfolio-risk results.', 'EXPANSION', null, null, array['backtest:read']::text[], array['get_strategy_performance']::text[], array['RISK_ANALYSIS']::text[]),
    ('BACKTESTING_VALIDATION', 'WALK_FORWARD_VALIDATION', 'Walk-Forward Validation', 'Runs bounded deterministic backtest partitions for walk-forward validation.', 'EXPANSION', null, null, array['backtest:write','backtest:read']::text[], array['run_backtest','get_strategy_performance']::text[], array['WALK_FORWARD']::text[]),
    ('BACKTESTING_VALIDATION', 'PORTFOLIO_SIMULATION', 'Portfolio Simulation', 'Runs deterministic portfolio simulations without broker order capability.', 'EXPANSION', null, null, array['backtest:write','backtest:read']::text[], array['run_backtest','get_strategy_performance']::text[], array['PORTFOLIO_SIMULATION']::text[]),
    ('EXECUTION_INTEGRATIONS', 'BROKER_INTEGRATION', 'Broker Integration', 'Reads authorized broker integration facts; live order placement is prohibited.', 'EXPANSION', null, null, array['dashboard:read']::text[], array['get_market_data_health']::text[], array['BROKER_HEALTH_READ']::text[]),
    ('EXECUTION_INTEGRATIONS', 'PORTFOLIO_MONITORING', 'Portfolio Monitoring', 'Reads stored portfolio and position facts.', 'EXPANSION', null, null, array['dashboard:read']::text[], array['get_market_overview']::text[], array['PORTFOLIO_MONITORING']::text[]),
    ('EXECUTION_INTEGRATIONS', 'ORDER_SIMULATION', 'Order Simulation', 'Produces paper or simulation outputs only; no broker order tool exists.', 'EXPANSION', null, null, array['backtest:write','backtest:read']::text[], array['run_backtest']::text[], array['ORDER_SIMULATION']::text[]),
    ('EXECUTION_INTEGRATIONS', 'EXECUTION_MONITORING', 'Execution Monitoring', 'Reads stored integration and job health.', 'EXPANSION', null, null, array['dashboard:read']::text[], array['get_market_data_health']::text[], array['EXECUTION_HEALTH']::text[]),
    ('EXECUTION_INTEGRATIONS', 'INTEGRATION_MANAGEMENT', 'Integration Management', 'Reads non-secret integration health and configuration facts.', 'EXPANSION', null, null, array['dashboard:read']::text[], array['get_market_data_health']::text[], array['INTEGRATION_HEALTH']::text[])
  ) as a(squad_code, code, name, description, stage, handler_code, research_agent_code, permissions, tools, capabilities)
  join ai.agent_squad s on s.code = a.squad_code
on conflict (code) do nothing;

insert into ai.agent_version (
  agent_id, version, definition_hash, provider_id, model_configuration_id,
  capability_schema_version, prompt_version, input_schema, output_schema,
  timeout_ms, max_retries, max_concurrency, max_depth, max_tasks, max_cost, currency
)
select a.id, 1,
       encode(sha256(convert_to(a.code || ':v1:' || a.description, 'UTF8')), 'hex'),
       p.id, m.id, 'agent-capabilities-v1', 'agent-prompt-v1',
       '{"type":"object","properties":{"question":{"type":"string","minLength":3,"maxLength":4000},"asOf":{"type":["string","null"]},"instrumentIds":{"type":"array","items":{"type":"string","format":"uuid"}},"timeframes":{"type":"array","items":{"type":"string"}},"parameters":{"type":"object"}},"additionalProperties":false}'::jsonb,
       '{"type":"object","required":["facts","findings","confidence","limitations"],"properties":{"facts":{"type":"array"},"findings":{"type":"array"},"confidence":{"type":"object"},"limitations":{"type":"array"}},"additionalProperties":false}'::jsonb,
       60000, 1, 2, 3, 20, 5.000000, 'USD'
  from ai.agent a
  join ai.ai_model_provider p on p.code = 'OPENAI'
  join ai.ai_model_configuration m on m.provider_id = p.id and m.model_code = 'gpt-4.1-mini'
on conflict (agent_id, version) do nothing;

update ai.agent a
   set current_version_id = v.id,
       status = 'REGISTERED',
       updated_at = now()
  from ai.agent_version v
 where v.agent_id = a.id and v.version = 1 and a.current_version_id is null;

insert into ai.agent_capability (agent_version_id, code, description, parameters)
select v.id, c.code, c.code || ' capability for ' || a.code || '.', '{}'::jsonb
  from ai.agent a
  join ai.agent_version v on v.agent_id = a.id and v.version = 1
  join (values
    ('MARKET_RESEARCH', 'MARKET_OVERVIEW'), ('MARKET_RESEARCH', 'BREADTH_ANALYSIS'),
    ('MARKET_TREND', 'TREND_CLASSIFICATION'),
    ('TECHNICAL_ANALYSIS', 'TECHNICAL_CLASSIFICATION'),
    ('SECTOR_ROTATION', 'SECTOR_ROTATION'),
    ('RELATIVE_STRENGTH', 'RELATIVE_STRENGTH'),
    ('MARKET_REGIME', 'REGIME_CLASSIFICATION'),
    ('RESEARCH_REPORT', 'REPORT_SYNTHESIS'),
    ('QUANT_STRATEGY', 'STRATEGY_RESEARCH'),
    ('INDICATOR_RESEARCH', 'INDICATOR_RESEARCH'),
    ('SCANNER_RESEARCH', 'SCANNER_RESEARCH'),
    ('SIGNAL_VALIDATION', 'SIGNAL_VALIDATION'),
    ('STRATEGY_OPTIMIZATION', 'BOUNDED_OPTIMIZATION'),
    ('MARKET_DATA', 'MARKET_DATA_COVERAGE'),
    ('DATA_QUALITY', 'DATA_QUALITY'),
    ('EXCHANGE_INTEGRATION', 'EXCHANGE_HEALTH'),
    ('INSTRUMENT_DISCOVERY', 'INSTRUMENT_DISCOVERY'),
    ('DATA_RECONCILIATION', 'RECONCILIATION_ANALYSIS'),
    ('BACKTESTING_VALIDATION', 'BACKTEST_VALIDATION'),
    ('STRATEGY_PERFORMANCE', 'PERFORMANCE_ANALYSIS'),
    ('RISK_ANALYSIS', 'RISK_ANALYSIS'),
    ('WALK_FORWARD_VALIDATION', 'WALK_FORWARD'),
    ('PORTFOLIO_SIMULATION', 'PORTFOLIO_SIMULATION'),
    ('BROKER_INTEGRATION', 'BROKER_HEALTH_READ'),
    ('PORTFOLIO_MONITORING', 'PORTFOLIO_MONITORING'),
    ('ORDER_SIMULATION', 'ORDER_SIMULATION'),
    ('EXECUTION_MONITORING', 'EXECUTION_HEALTH'),
    ('INTEGRATION_MANAGEMENT', 'INTEGRATION_HEALTH')
  ) as c(agent_code, code) on c.agent_code = a.code
on conflict (agent_version_id, code) do nothing;

insert into ai.agent_permission (agent_version_id, permission)
select v.id, p.permission
  from ai.agent a
  join ai.agent_version v on v.agent_id = a.id and v.version = 1
  join (values
    ('MARKET_RESEARCH', 'dashboard:read'), ('MARKET_RESEARCH', 'breadth:read'),
    ('MARKET_TREND', 'dashboard:read'), ('MARKET_TREND', 'breadth:read'),
    ('TECHNICAL_ANALYSIS', 'analytics:read'), ('TECHNICAL_ANALYSIS', 'chart:read'),
    ('SECTOR_ROTATION', 'breadth:read'), ('SECTOR_ROTATION', 'rs:read'),
    ('RELATIVE_STRENGTH', 'rs:read'),
    ('MARKET_REGIME', 'dashboard:read'), ('MARKET_REGIME', 'breadth:read'), ('MARKET_REGIME', 'analytics:read'),
    ('RESEARCH_REPORT', 'research:read'),
    ('QUANT_STRATEGY', 'scanner:execute'), ('QUANT_STRATEGY', 'backtest:write'), ('QUANT_STRATEGY', 'backtest:read'),
    ('INDICATOR_RESEARCH', 'analytics:read'),
    ('SCANNER_RESEARCH', 'scanner:execute'), ('SCANNER_RESEARCH', 'scanner:read'),
    ('SIGNAL_VALIDATION', 'scanner:read'), ('SIGNAL_VALIDATION', 'backtest:read'),
    ('STRATEGY_OPTIMIZATION', 'backtest:write'), ('STRATEGY_OPTIMIZATION', 'backtest:read'),
    ('MARKET_DATA', 'marketdata:read'), ('MARKET_DATA', 'chart:read'),
    ('DATA_QUALITY', 'dashboard:read'), ('DATA_QUALITY', 'marketdata:read'),
    ('EXCHANGE_INTEGRATION', 'dashboard:read'),
    ('INSTRUMENT_DISCOVERY', 'marketdata:read'),
    ('DATA_RECONCILIATION', 'dashboard:read'), ('DATA_RECONCILIATION', 'marketdata:read'),
    ('BACKTESTING_VALIDATION', 'backtest:write'), ('BACKTESTING_VALIDATION', 'backtest:read'),
    ('STRATEGY_PERFORMANCE', 'backtest:read'),
    ('RISK_ANALYSIS', 'backtest:read'),
    ('WALK_FORWARD_VALIDATION', 'backtest:write'), ('WALK_FORWARD_VALIDATION', 'backtest:read'),
    ('PORTFOLIO_SIMULATION', 'backtest:write'), ('PORTFOLIO_SIMULATION', 'backtest:read'),
    ('BROKER_INTEGRATION', 'dashboard:read'),
    ('PORTFOLIO_MONITORING', 'dashboard:read'),
    ('ORDER_SIMULATION', 'backtest:write'), ('ORDER_SIMULATION', 'backtest:read'),
    ('EXECUTION_MONITORING', 'dashboard:read'),
    ('INTEGRATION_MANAGEMENT', 'dashboard:read')
  ) as p(agent_code, permission) on p.agent_code = a.code
on conflict (agent_version_id, permission) do nothing;

insert into ai.agent_tool_grant (agent_version_id, tool_definition_id, parameter_scope)
select v.id, t.id, '{}'::jsonb
  from ai.agent a
  join ai.agent_version v on v.agent_id = a.id and v.version = 1
  join (values
    ('MARKET_RESEARCH', 'get_market_overview'), ('MARKET_RESEARCH', 'get_sector_breadth'),
    ('MARKET_TREND', 'get_market_overview'), ('MARKET_TREND', 'get_sector_breadth'),
    ('TECHNICAL_ANALYSIS', 'get_historical_candles'), ('TECHNICAL_ANALYSIS', 'calculate_indicators'),
    ('SECTOR_ROTATION', 'get_sector_breadth'), ('SECTOR_ROTATION', 'compare_relative_strength'),
    ('RELATIVE_STRENGTH', 'compare_relative_strength'),
    ('MARKET_REGIME', 'get_market_overview'), ('MARKET_REGIME', 'get_sector_breadth'), ('MARKET_REGIME', 'calculate_indicators'),
    ('QUANT_STRATEGY', 'execute_scanner'), ('QUANT_STRATEGY', 'run_backtest'),
    ('INDICATOR_RESEARCH', 'calculate_indicators'),
    ('SCANNER_RESEARCH', 'execute_scanner'), ('SCANNER_RESEARCH', 'get_scanner_results'),
    ('SIGNAL_VALIDATION', 'get_scanner_results'), ('SIGNAL_VALIDATION', 'get_strategy_performance'),
    ('STRATEGY_OPTIMIZATION', 'run_backtest'), ('STRATEGY_OPTIMIZATION', 'get_strategy_performance'),
    ('MARKET_DATA', 'get_instrument_data'), ('MARKET_DATA', 'get_historical_candles'),
    ('DATA_QUALITY', 'get_market_data_health'),
    ('EXCHANGE_INTEGRATION', 'get_market_data_health'),
    ('INSTRUMENT_DISCOVERY', 'get_instrument_data'),
    ('DATA_RECONCILIATION', 'get_market_data_health'), ('DATA_RECONCILIATION', 'get_instrument_data'),
    ('BACKTESTING_VALIDATION', 'run_backtest'), ('BACKTESTING_VALIDATION', 'get_strategy_performance'),
    ('STRATEGY_PERFORMANCE', 'get_strategy_performance'),
    ('RISK_ANALYSIS', 'get_strategy_performance'),
    ('WALK_FORWARD_VALIDATION', 'run_backtest'), ('WALK_FORWARD_VALIDATION', 'get_strategy_performance'),
    ('PORTFOLIO_SIMULATION', 'run_backtest'), ('PORTFOLIO_SIMULATION', 'get_strategy_performance'),
    ('BROKER_INTEGRATION', 'get_market_data_health'),
    ('PORTFOLIO_MONITORING', 'get_market_overview'),
    ('ORDER_SIMULATION', 'run_backtest'),
    ('EXECUTION_MONITORING', 'get_market_data_health'),
    ('INTEGRATION_MANAGEMENT', 'get_market_data_health')
  ) as g(agent_code, tool_code) on g.agent_code = a.code
  join ai.agent_tool_definition t on t.code = g.tool_code and t.version = 1
on conflict (agent_version_id, tool_definition_id) do nothing;

insert into ai.agent_configuration (agent_version_id, key, value)
select v.id, x.key, x.value
  from ai.agent a
  join ai.agent_version v on v.agent_id = a.id and v.version = 1
  cross join lateral (values
    ('implementationStage', to_jsonb(case when a.code in ('MARKET_RESEARCH','DATA_QUALITY','BACKTESTING_VALIDATION') then 'INITIAL' else 'EXPANSION' end)),
    ('providerOptional', 'true'::jsonb),
    ('deterministicFactsRequired', 'true'::jsonb),
    ('liveOrderPlacement', 'false'::jsonb),
    ('handlerCode', case
      when a.code = 'MARKET_RESEARCH' then '"market_research"'::jsonb
      when a.code = 'DATA_QUALITY' then '"data_quality"'::jsonb
      when a.code = 'BACKTESTING_VALIDATION' then '"backtesting_validation"'::jsonb
      else null end),
    ('researchAgentCode', case
      when a.code = 'MARKET_RESEARCH' then '"MARKET"'::jsonb
      when a.code = 'DATA_QUALITY' then '"DATA_QUALITY"'::jsonb
      when a.code = 'BACKTESTING_VALIDATION' then '"BACKTEST"'::jsonb
      when a.code = 'TECHNICAL_ANALYSIS' then '"TECHNICAL"'::jsonb
      when a.code = 'SECTOR_ROTATION' then '"SECTOR"'::jsonb
      when a.code = 'RELATIVE_STRENGTH' then '"RELATIVE_STRENGTH"'::jsonb
      when a.code = 'SCANNER_RESEARCH' then '"SCANNER"'::jsonb
      else null end)
  ) as x(key, value)
where x.value is not null
on conflict (agent_version_id, key) do nothing;

-- --------------------------------------------------------------------------------------- initial workflows
-- Seed workflows only when an app user already exists. A fresh database migrates successfully without
-- inventing a system principal; deployments that need the built-in workflows seed them after provisioning
-- their first real operator. This preserves the non-null created_by audit link.

insert into ai.agent_workflow (code, version, name, description, status, definition, budget, definition_hash, created_by, published_at)
select w.code, 1, w.name, w.description, 'DRAFT',
       jsonb_build_object(
         'code', w.code,
         'name', w.name,
         'description', w.description,
         'steps', jsonb_build_array(jsonb_build_object(
           'key', w.step_key,
           'kind', 'AGENT',
           'agentCode', w.agent_code,
           'input', '{}'::jsonb,
           'dependsOn', '[]'::jsonb,
           'timeoutMs', 60000,
           'maxRetries', 1)),
         'budget', jsonb_build_object(
           'maxDepth', 3,
           'maxTasks', 20,
           'maxDurationMs', 900000,
           'maxCost', '5.000000',
           'currency', 'USD')),
       jsonb_build_object('maxDepth', 3, 'maxTasks', 20, 'maxDurationMs', 900000, 'maxCost', '5.000000', 'currency', 'USD'),
       encode(sha256(convert_to(w.code || ':v1', 'UTF8')), 'hex'),
       u.id, null
  from (values
    ('MARKET_RESEARCH_DAILY', 'Market Research Daily', 'Runs deterministic market research over stored facts.', 'market_research', 'MARKET_RESEARCH'),
    ('DATA_QUALITY_DAILY', 'Data Quality Daily', 'Runs deterministic data-quality analysis over stored facts.', 'data_quality', 'DATA_QUALITY'),
    ('BACKTEST_VALIDATION_MANUAL', 'Backtesting Validation', 'Runs or reads a deterministic backtest with provenance.', 'backtest_validation', 'BACKTESTING_VALIDATION')
  ) as w(code, name, description, step_key, agent_code)
  cross join lateral (
    select id from iam.app_user order by created_at, id limit 1
  ) u
on conflict (code, version) do nothing;

insert into ai.agent_workflow_step (workflow_id, step_key, kind, config, position, timeout_ms, max_retries)
select w.id, x.step_key, 'AGENT', jsonb_build_object('agentCode', x.agent_code, 'input', '{}'::jsonb), 0, 60000, 1
  from ai.agent_workflow w
  join (values
    ('MARKET_RESEARCH_DAILY', 'market_research', 'MARKET_RESEARCH'),
    ('DATA_QUALITY_DAILY', 'data_quality', 'DATA_QUALITY'),
    ('BACKTEST_VALIDATION_MANUAL', 'backtest_validation', 'BACKTESTING_VALIDATION')
  ) as x(workflow_code, step_key, agent_code) on x.workflow_code = w.code and w.version = 1
on conflict (workflow_id, step_key) do nothing;

update ai.agent_workflow
   set status = 'PUBLISHED', published_at = now()
 where code in ('MARKET_RESEARCH_DAILY', 'DATA_QUALITY_DAILY', 'BACKTEST_VALIDATION_MANUAL')
   and version = 1
   and status = 'DRAFT'
   and published_at is null;

-- --------------------------------------------------------------------------------------- grants

grant usage on schema ai to tradesoft_app;
grant select, insert, update, delete on all tables in schema ai to tradesoft_app;
grant usage, select on all sequences in schema ai to tradesoft_app;

grant usage on schema ai to tradesoft_readonly;
grant select on all tables in schema ai to tradesoft_readonly;

alter default privileges in schema ai
  grant select, insert, update, delete on tables to tradesoft_app;
alter default privileges in schema ai grant usage, select on sequences to tradesoft_app;
alter default privileges in schema ai grant select on tables to tradesoft_readonly;
