-- 0036: Autonomous Trading Lifecycle, Shadow Execution, SEBI-2026 Compliance & Attribution
create schema if not exists strat;

-- Strategy deployment lifecycle & graduation funnel state
create table strat.deployment (
  id                       uuid primary key default gen_random_uuid(),
  strategy_code            text not null,
  strategy_name            text not null,
  instrument_id            uuid not null references ref.instrument(id) on delete restrict,
  segment                  text not null,
  stage                    text not null default 'RESEARCH_DRAFT',
  capital_multiplier       numeric(9,4) not null default 0,
  max_allocation_inr       numeric(20,4) not null,
  expected_max_drawdown_pct numeric(9,4) not null,
  current_drawdown_pct     numeric(9,4) not null default 0,
  oos_net_sharpe           numeric(18,8),
  oos_profit_factor        numeric(18,8),
  dsr_p_value              numeric(9,6),
  oos_trades               integer not null default 0,
  shadow_trades            integer not null default 0,
  shadow_trading_days      integer not null default 0,
  shadow_slippage_ratio    numeric(18,8),
  signal_parity_pct        numeric(9,4),
  canary_trades            integer not null default 0,
  rolling_10_slippage_ratio numeric(18,8),
  rolling_10_win_rate_pct  numeric(9,4),
  expected_win_rate_pct    numeric(9,4),
  assumed_slippage_bps     numeric(9,4) not null default 5,
  algo_id                  text not null,
  correlation_group        text not null default 'DEFAULT',
  last_transition_reason   text,
  created_by               uuid references iam.app_user(id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint uq_strat_deployment_code unique (strategy_code),
  constraint ck_strat_deployment_stage check (stage in (
    'RESEARCH_DRAFT','WFO_VERIFIED','SHADOW_LIVE','CANARY_LIVE',
    'PRODUCTION_LIVE','PAUSED_DRAWDOWN_LOCK','RETIRED'
  )),
  constraint ck_strat_deployment_segment check (segment in (
    'NSE_EQUITY_DELIVERY','BSE_EQUITY_DELIVERY',
    'NSE_EQUITY_INTRADAY','BSE_EQUITY_INTRADAY',
    'NFO_FUTURES','NFO_OPTIONS','MCX_FUTURES','MCX_OPTIONS'
  )),
  constraint ck_strat_deployment_multiplier check (capital_multiplier >= 0 and capital_multiplier <= 1),
  constraint ck_strat_deployment_max_alloc check (max_allocation_inr > 0),
  constraint ck_strat_deployment_expected_dd check (expected_max_drawdown_pct > 0)
);
create index idx_strat_deployment_stage on strat.deployment (stage, updated_at desc);

create table strat.deployment_transition (
  id                uuid primary key default gen_random_uuid(),
  deployment_id     uuid not null references strat.deployment(id) on delete cascade,
  from_stage        text not null,
  to_stage          text not null,
  reason            text not null,
  actor_user_id     uuid references iam.app_user(id) on delete set null,
  metrics_snapshot  jsonb not null default '{}',
  created_at        timestamptz not null default now()
);
create index idx_strat_transition_dep on strat.deployment_transition (deployment_id, created_at desc);

-- Extend exec.order with SEBI algo tagging, deployment linkage & arrival price
alter table exec.order
  add column if not exists algo_id text,
  add column if not exists deployment_id uuid references strat.deployment(id) on delete set null,
  add column if not exists arrival_price numeric(20,6),
  add column if not exists segment text,
  add column if not exists parent_basket_id uuid,
  add column if not exists is_exit_priority boolean not null default false;

create index if not exists idx_exec_order_deployment on exec.order (deployment_id, created_at desc)
  where deployment_id is not null;

-- Shadow order & fill simulation ledger
create table exec.shadow_order (
  shadow_order_id        uuid primary key default gen_random_uuid(),
  deployment_id          uuid references strat.deployment(id) on delete cascade not null,
  principal_id           uuid references iam.app_user(id) on delete cascade not null,
  instrument_id          uuid references ref.instrument(id) on delete cascade not null,
  exchange               text not null,
  side                   text not null,
  order_type             text not null,
  quantity               numeric(20,6) not null,
  arrival_price          numeric(20,6) not null,
  l1_bid_price           numeric(20,6) not null,
  l1_ask_price           numeric(20,6) not null,
  simulated_fill_price   numeric(20,6) not null,
  slippage_bps           numeric(12,4) not null,
  assumed_slippage_bps   numeric(12,4) not null,
  implementation_shortfall numeric(20,6) not null,
  signal_parity_matched  boolean not null default true,
  status                 text not null default 'FILLED',
  session_date           date not null,
  created_at             timestamptz not null default now()
);
create index idx_exec_shadow_order_dep on exec.shadow_order (deployment_id, session_date desc);

-- Multi-leg paired basket execution tracking
create table exec.multi_leg_basket (
  basket_id          uuid primary key default gen_random_uuid(),
  client_basket_key  text not null,
  principal_id       uuid not null references iam.app_user(id) on delete cascade,
  strategy_id        text,
  leg_count          integer not null,
  status             text not null default 'PENDING',
  hedge_recovery_ms  integer,
  failure_reason     text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint uq_exec_basket_principal_key unique (principal_id, client_basket_key),
  constraint ck_exec_basket_status check (status in (
    'PENDING','HEDGED','PARTIAL_RECOVERY','FLATTENED','FAILED'
  ))
);

-- Pre-market SEBI session & TOTP verification ledger
create table exec.broker_session (
  session_id         uuid primary key default gen_random_uuid(),
  broker_adapter_id  text not null,
  session_date       date not null,
  egress_ip          text not null,
  status             text not null,
  verified_at        timestamptz not null default now(),
  error_message      text,
  constraint uq_exec_broker_session_day unique (broker_adapter_id, session_date),
  constraint ck_exec_broker_session_status check (status in ('READY','FAILED','STALE'))
);

-- Daily post-market trade & friction attribution
create table exec.trade_attribution (
  id                       uuid primary key default gen_random_uuid(),
  session_date             date not null,
  strategy_code            text not null,
  deployment_id            uuid references strat.deployment(id) on delete set null,
  instrument_id            uuid not null references ref.instrument(id) on delete cascade,
  segment                  text not null,
  side                     text not null,
  quantity                 numeric(20,6) not null,
  arrival_price            numeric(20,6) not null,
  fill_price               numeric(20,6) not null,
  exit_price               numeric(20,6) not null,
  gross_alpha              numeric(20,4) not null,
  implementation_shortfall numeric(20,4) not null,
  stt                      numeric(20,4) not null,
  exchange_txn             numeric(20,4) not null,
  sebi                     numeric(20,4) not null,
  stamp_duty               numeric(20,4) not null,
  gst                      numeric(20,4) not null,
  brokerage                numeric(20,4) not null,
  statutory_friction       numeric(20,4) not null,
  net_realized_alpha       numeric(20,4) not null,
  source_fill_ref          text,
  created_at               timestamptz not null default now(),
  constraint ck_exec_attr_side check (side in ('BUY','SELL'))
);
create unique index uq_exec_attr_fill_ref on exec.trade_attribution (source_fill_ref)
  where source_fill_ref is not null;
create index idx_exec_attr_session on exec.trade_attribution (session_date desc, strategy_code);

-- Permissions for execution, strategy graduation, and kill-switch control
insert into iam.permission (code, description) values
  ('execution:read', 'View orders, positions, shadow metrics, and PnL attribution'),
  ('execution:write', 'Place and cancel orders and manage strategy execution'),
  ('strategy:promote', 'Promote or demote strategies across the graduation funnel'),
  ('killswitch:manage', 'Engage or disengage trading kill-switches')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ADMIN', 'execution:read'),
    ('ADMIN', 'execution:write'),
    ('ADMIN', 'strategy:promote'),
    ('ADMIN', 'killswitch:manage'),
    ('ANALYST', 'execution:read'),
    ('ANALYST', 'strategy:promote'),
    ('VIEWER', 'execution:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;

-- Schema grants
grant usage on schema strat to tradesoft_app;
grant select, insert, update, delete on all tables in schema strat to tradesoft_app;
grant usage, select on all sequences in schema strat to tradesoft_app;
grant usage on schema strat to tradesoft_readonly;
grant select on all tables in schema strat to tradesoft_readonly;
alter default privileges in schema strat
  grant select, insert, update, delete on tables to tradesoft_app;
alter default privileges in schema strat grant usage, select on sequences to tradesoft_app;
alter default privileges in schema strat grant select on tables to tradesoft_readonly;

-- Scheduled jobs: 08:45 IST pre-market readiness & 15:45 IST post-market attribution
insert into ops.job_schedule (code, job_type, queue, cron, timezone, payload, is_enabled, next_run_at)
values
  ('execution.premarket_readiness.daily', 'execution.premarket_readiness', 'default', '45 8 * * 1-5', 'Asia/Kolkata', '{}'::jsonb, true, null),
  ('execution.daily_attribution.eod', 'execution.daily_attribution', 'analytics', '45 15 * * 1-5', 'Asia/Kolkata', '{}'::jsonb, true, null)
on conflict (code) do nothing;
