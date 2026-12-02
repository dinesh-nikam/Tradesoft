-- 0035: OMS Execution Schema - core tables
create schema if not exists exec;

create table exec.order (
  order_id               uuid primary key default gen_random_uuid(),
  parent_order_id        uuid references exec.order(order_id) on delete set null,
  principal_id           uuid references iam.app_user(id) on delete cascade not null,
  strategy_id            text null,
  instrument_id          uuid references ref.instrument(id) on delete cascade not null,
  exchange               text not null,
  side                   text not null,
  order_type             text not null,
  product_type           text not null,
  quantity               numeric(20,6) not null,
  filled_quantity        numeric(20,6) default 0 not null,
  remaining_quantity     numeric(20,6) not null,
  limit_price            numeric(20,6) null,
  trigger_price          numeric(20,6) null,
  average_fill_price     numeric(20,6) null,
  status                 text not null default 'CREATED',
  idempotency_key        text not null,
  request_fingerprint    text not null,
  broker_adapter_id      text not null,
  broker_order_id        text null,
  rejection_code         text null,
  rejection_reason       text null,
  risk_snapshot_json     jsonb not null default '{}',
  version                integer not null default 1,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint ck_exec_order_status check (status in (
    'CREATED','RISK_APPROVED','RISK_REJECTED','SUBMITTING','OPEN','PARTIAL_FILL',
    'FILLED','CANCEL_PENDING','CANCELLED','BROKER_REJECTED','EXPIRED'
  ))
);
create unique index uq_exec_order_principal_idem on exec.order (principal_id, idempotency_key);
create unique index uq_exec_order_broker_id on exec.order (broker_adapter_id, broker_order_id) where broker_order_id is not null;
create index idx_exec_order_working on exec.order (principal_id, instrument_id) where status in ('RISK_APPROVED','SUBMITTING','OPEN','PARTIAL_FILL','CANCEL_PENDING');

-- exec.fill: one row per broker fill notification.
create table exec.fill (
  fill_id                uuid primary key default gen_random_uuid(),
  order_id               uuid references exec.order(order_id) on delete cascade not null,
  broker_fill_id         text not null,
  fill_qty               numeric(20,6) not null,
  fill_price             numeric(20,6) not null,
  fill_timestamp         timestamptz not null default now(),
  raw_payload_hash       text not null,
  created_at             timestamptz not null default now(),
  constraint uq_exec_fill_order_broker unique (order_id, broker_fill_id)
);

-- exec.position: (principal_id, instrument_id, product_type) composite PK.
create table exec.position (
  principal_id           uuid not null references iam.app_user(id) on delete cascade,
  instrument_id          uuid not null references ref.instrument(id) on delete cascade,
  product_type           text not null,
  net_qty                numeric(20,6) not null default 0,
  buy_qty                numeric(20,6) not null default 0,
  sell_qty               numeric(20,6) not null default 0,
  avg_buy_price          numeric(20,6) not null default 0,
  avg_sell_price         numeric(20,6) not null default 0,
  realized_pnl           numeric(20,6) not null default 0,
  updated_at             timestamptz not null default now(),
  constraint pk_exec_position primary key (principal_id, instrument_id, product_type)
);

-- exec.risk_policy: persistent risk configuration per principal.
create table exec.risk_policy (
  policy_id              uuid primary key default gen_random_uuid(),
  principal_id           uuid references iam.app_user(id) on delete cascade not null,
  max_order_qty          numeric(20,6) not null,
  max_order_notional     numeric(20,6) not null,
  max_price_deviation_bps numeric(9,4) not null,
  max_position_qty       numeric(20,6) not null,
  max_underlying_notional numeric(20,6) not null,
  max_daily_loss         numeric(20,6) not null,
  max_open_orders_per_instrument integer not null default 10,
  allowed_exchanges      text[] not null default '{}',
  allow_market_orders_on_derivatives boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create unique index uq_exec_risk_policy_principal on exec.risk_policy (principal_id);

-- exec.kill_switch: persistent kill-switch state across process restarts.
create table exec.kill_switch (
  kill_switch_id         uuid primary key default gen_random_uuid(),
  scope                  text not null,
  principal_id           uuid null references iam.app_user(id) on delete cascade,
  strategy_id            text null,
  engaged                boolean not null default false,
  reason                 text not null,
  engaged_at             timestamptz null,
  disengaged_at          timestamptz null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint ck_exec_kill_switch_scope check (scope in ('GLOBAL','PRINCIPAL','STRATEGY'))
);

grant usage on schema exec to tradesoft_app;
grant select, insert, update, delete on all tables in schema exec to tradesoft_app;
grant usage, select on all sequences in schema exec to tradesoft_app;

grant usage on schema exec to tradesoft_readonly;
grant select on all tables in schema exec to tradesoft_readonly;

alter default privileges in schema exec
  grant select, insert, update, delete on tables to tradesoft_app;
alter default privileges in schema exec grant usage, select on sequences to tradesoft_app;
alter default privileges in schema exec grant select on tables to tradesoft_readonly;
