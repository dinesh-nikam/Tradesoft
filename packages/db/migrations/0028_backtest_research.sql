-- TradeSoft: backtesting (04 §8.6) and the deterministic research layer (04 §10).
-- Two new schemas rather than columns on `an`: a backtest run is a reproducible experiment with its
-- own inputs, trades and equity curve, and a research run is an auditable orchestration record.
-- Neither reads or writes `md.market_bar`; both are downstream consumers of stored analytics.

create schema bt;
create schema ai;

-- --------------------------------------------------------------------------------------- strategies

create table bt.strategy (
  id             uuid primary key default gen_random_uuid(),
  code           text not null,
  name           text not null,
  description    text not null default '',
  spec           jsonb not null,
  spec_version   integer not null default 1,
  owner_user_id  uuid references iam.app_user(id) on delete cascade,
  is_shared      boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint ck_bt_strategy_code check (code ~ '^[A-Za-z0-9_.-]{1,64}$'),
  constraint ck_bt_strategy_spec_version check (spec_version >= 1),
  constraint ck_bt_strategy_spec_object check (jsonb_typeof(spec) = 'object')
);
-- A user owns one strategy per code; system strategies (no owner) have one row per code.
create unique index uq_bt_strategy_owner_code on bt.strategy (owner_user_id, code)
  where owner_user_id is not null;
create unique index uq_bt_strategy_system_code on bt.strategy (code) where owner_user_id is null;
create index ix_bt_strategy_owner on bt.strategy (owner_user_id, updated_at desc);

-- ----------------------------------------------------------------------------------------------- runs

create table bt.run (
  id                uuid primary key default gen_random_uuid(),
  strategy_id       uuid references bt.strategy(id) on delete set null,
  strategy_code     text not null,
  strategy_spec     jsonb not null,
  instrument_id     uuid not null references ref.instrument(id) on delete cascade,
  timeframe         text not null references ref.timeframe(code) on delete restrict,
  from_date         date not null,
  to_date           date not null,
  config            jsonb not null,
  engine_version    text not null,
  status            text not null default 'PENDING',
  initial_capital   numeric(20,4) not null,
  final_equity      numeric(20,4),
  metrics           jsonb,
  error             jsonb,
  requested_by      uuid references iam.app_user(id) on delete set null,
  idempotency_key   text,
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  constraint ck_bt_run_status check (status in ('PENDING','RUNNING','COMPLETED','FAILED')),
  constraint ck_bt_run_dates check (to_date >= from_date),
  constraint ck_bt_run_capital check (initial_capital > 0),
  constraint ck_bt_run_final check (final_equity is null or final_equity >= 0)
);
create unique index uq_bt_run_idempotency on bt.run (idempotency_key) where idempotency_key is not null;
create index ix_bt_run_strategy on bt.run (strategy_id, created_at desc);
create index ix_bt_run_instrument on bt.run (instrument_id, from_date desc);
create index ix_bt_run_recent on bt.run (created_at desc);

create table bt.trade (
  run_id             uuid not null references bt.run(id) on delete cascade,
  seq                integer not null,
  side               text not null,
  entry_bucket       timestamptz not null,
  entry_session_date date not null,
  entry_price        numeric(18,4) not null,
  entry_index        integer not null,
  exit_bucket        timestamptz not null,
  exit_session_date  date not null,
  exit_price         numeric(18,4) not null,
  exit_index         integer not null,
  quantity           numeric(20,4) not null,
  gross_pnl          numeric(20,4) not null,
  costs              numeric(20,4) not null,
  net_pnl            numeric(20,4) not null,
  return_pct         numeric(12,4) not null,
  holding_bars       integer not null,
  entry_reason       text not null,
  exit_reason        text not null,
  primary key (run_id, seq),
  constraint ck_bt_trade_side check (side in ('LONG','SHORT')),
  constraint ck_bt_trade_quantity check (quantity > 0),
  constraint ck_bt_trade_exit_reason check (exit_reason in ('SIGNAL','STOP_LOSS','TARGET','MAX_BARS','END_OF_DATA')),
  constraint ck_bt_trade_cost check (costs >= 0),
  constraint ck_bt_trade_order check (exit_index >= entry_index)
);
create index ix_bt_trade_run_net on bt.trade (run_id, net_pnl);

create table bt.equity_point (
  run_id         uuid not null references bt.run(id) on delete cascade,
  seq            integer not null,
  bucket_start   timestamptz not null,
  equity         numeric(20,4) not null,
  cash           numeric(20,4) not null,
  position_value numeric(20,4) not null,
  in_market      boolean not null,
  primary key (run_id, seq),
  constraint ck_bt_equity_seq check (seq >= 1)
);

-- -------------------------------------------------------------------------------------------- research

create table ai.research_run (
  id               uuid primary key default gen_random_uuid(),
  question         text not null,
  status           text not null,
  agents           text[] not null,
  plan_rationale   text[] not null default '{}',
  as_of            date,
  engine_version   text not null,
  requested_by     uuid references iam.app_user(id) on delete set null,
  error            jsonb,
  created_at       timestamptz not null default now(),
  completed_at     timestamptz,
  idempotency_key  text,
  constraint ck_ai_run_status check (status in ('COMPLETED','FAILED')),
  constraint ck_ai_run_question check (char_length(question) between 3 and 4000),
  constraint ck_ai_run_agents check (array_length(agents, 1) between 1 and 7)
);
create unique index uq_ai_run_idempotency on ai.research_run (idempotency_key)
  where idempotency_key is not null;
create index ix_ai_run_recent on ai.research_run (created_at desc);

create table ai.research_finding (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid not null references ai.research_run(id) on delete cascade,
  position     integer not null,
  agent_code   text not null,
  title        text not null,
  summary      text not null,
  bullets      text[] not null default '{}',
  metrics      jsonb not null default '{}',
  confidence   text not null,
  created_at   timestamptz not null default now(),
  constraint uq_ai_finding unique (run_id, agent_code),
  constraint ck_ai_finding_agent check (agent_code in
    ('MARKET','SECTOR','TECHNICAL','SCANNER','RELATIVE_STRENGTH','BACKTEST','DATA_QUALITY')),
  constraint ck_ai_finding_confidence check (confidence in ('HIGH','MEDIUM','LOW')),
  constraint ck_ai_finding_metrics_object check (jsonb_typeof(metrics) = 'object')
);
create index ix_ai_finding_run on ai.research_finding (run_id, position);

create table ai.research_citation (
  id           uuid primary key default gen_random_uuid(),
  finding_id   uuid not null references ai.research_finding(id) on delete cascade,
  tool         text not null,
  dataset      text not null,
  as_of        timestamptz,
  computed_at  timestamptz
);
create index ix_ai_citation_finding on ai.research_citation (finding_id);

create table ai.research_report (
  run_id      uuid primary key references ai.research_run(id) on delete cascade,
  headline    text not null,
  markdown    text not null,
  conflicts   text[] not null default '{}',
  created_at  timestamptz not null default now()
);

-- ------------------------------------------------------------------------------ access control (06 §7)

insert into iam.permission (code, description) values
  ('backtest:read', 'Read saved strategies, backtest runs, trades and equity curves'),
  ('backtest:write', 'Create strategies and execute backtests'),
  ('research:read', 'Read research runs and generated reports'),
  ('research:write', 'Execute research runs')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ADMIN', 'backtest:read'),
    ('ADMIN', 'backtest:write'),
    ('ADMIN', 'research:read'),
    ('ADMIN', 'research:write'),
    ('ANALYST', 'backtest:read'),
    ('ANALYST', 'backtest:write'),
    ('ANALYST', 'research:read'),
    ('ANALYST', 'research:write'),
    ('VIEWER', 'backtest:read'),
    ('VIEWER', 'research:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;

grant usage on schema bt, ai to tradesoft_app;
grant select, insert, update, delete on all tables in schema bt, ai to tradesoft_app;
grant usage, select on all sequences in schema bt, ai to tradesoft_app;

grant usage on schema bt, ai to tradesoft_readonly;
grant select on all tables in schema bt, ai to tradesoft_readonly;

alter default privileges in schema bt, ai
  grant select, insert, update, delete on tables to tradesoft_app;
alter default privileges in schema bt, ai grant usage, select on sequences to tradesoft_app;
alter default privileges in schema bt, ai grant select on tables to tradesoft_readonly;
