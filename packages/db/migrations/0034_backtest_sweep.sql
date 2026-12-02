-- TradeSoft: backtest parameter sweep (K-3, ADR-022 follow-up).
-- `bt.sweep` holds the canonical sweep spec and progress counters. Each expanded
-- combination becomes a `bt.run` row with `sweep_id` and `combination_index`.
-- The sweep job is enqueued into `ops.job` within the same transaction.

create table bt.sweep (
  id               uuid primary key default gen_random_uuid(),
  strategy_id      uuid references bt.strategy(id) on delete set null,
  strategy_code    text not null,
  strategy_spec    jsonb not null,
  instrument_id    uuid not null references ref.instrument(id) on delete cascade,
  timeframe        text not null references ref.timeframe(code) on delete restrict,
  from_date        date not null,
  to_date          date not null,
  initial_capital  numeric(20,4) not null,
  position_size_pct numeric(9,4),
  costs            jsonb not null default '{}',
  allow_short      boolean not null default false,
  execution_delay_bars integer not null default 1,
  dimensions       jsonb not null,
  max_combinations integer not null default 500,
  total_runs       integer not null default 0,
  completed_runs   integer not null default 0,
  failed_runs      integer not null default 0,
  cancelled_runs   integer not null default 0,
  status           text not null default 'QUEUED',
  idempotency_key  text,
  request_fingerprint text not null,
  requested_by     uuid references iam.app_user(id) on delete set null,
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  completed_at     timestamptz,
  constraint ck_bt_sweep_status check (status in ('QUEUED','RUNNING','COMPLETED','FAILED','CANCELLED')),
  constraint ck_bt_sweep_dates check (to_date >= from_date),
  constraint ck_bt_sweep_capital check (initial_capital > 0),
  constraint ck_bt_sweep_max_combinations check (max_combinations between 1 and 500),
  constraint ck_bt_sweep_progress check (completed_runs + failed_runs + cancelled_runs <= total_runs)
);
create unique index uq_bt_sweep_idempotency on bt.sweep (idempotency_key) where idempotency_key is not null;
create index ix_bt_sweep_status on bt.sweep (status, created_at desc);
create index ix_bt_sweep_instrument on bt.sweep (instrument_id, created_at desc);

-- Child runs link back to their sweep. One row per grid combination.
alter table bt.run
  add column sweep_id uuid references bt.sweep(id) on delete cascade,
  add column combination_index integer;

create index ix_bt_run_sweep on bt.run (sweep_id, combination_index) where sweep_id is not null;
create unique index uq_bt_run_sweep_combination on bt.run (sweep_id, combination_index)
  where sweep_id is not null;

-- Access control
insert into iam.permission (code, description) values
  ('backtest:sweep:read', 'Read backtest sweep progress and results'),
  ('backtest:sweep:write', 'Create and cancel backtest sweeps'),
  ('backtest:sweep:cancel', 'Cancel a running backtest sweep')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ADMIN', 'backtest:sweep:read'),
    ('ADMIN', 'backtest:sweep:write'),
    ('ADMIN', 'backtest:sweep:cancel'),
    ('ANALYST', 'backtest:sweep:read'),
    ('ANALYST', 'backtest:sweep:write'),
    ('ANALYST', 'backtest:sweep:cancel'),
    ('VIEWER', 'backtest:sweep:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;

grant usage on schema bt to tradesoft_app;
grant select, insert, update, delete on all tables in schema bt to tradesoft_app;
grant usage, select on all sequences in schema bt to tradesoft_app;

grant usage on schema bt to tradesoft_readonly;
grant select on all tables in schema bt to tradesoft_readonly;

alter default privileges in schema bt
  grant select, insert, update, delete on tables to tradesoft_app;
alter default privileges in schema bt grant usage, select on sequences to tradesoft_app;
alter default privileges in schema bt grant select on tables to tradesoft_readonly;
