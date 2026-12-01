-- TradeSoft Trading Performance Intelligence: trade audit schema (Phase 1).

create schema if not exists trd;        -- trading performance and audit

create table trd.trade_import_batch (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references iam.app_user(id) on delete cascade,
  source_kind       text not null default 'CSV',
  original_filename text not null,
  sha256            bytea not null,
  byte_size         bigint not null,
  broker_hint       text,
  status            text not null default 'RECEIVED',
  total_rows        integer not null default 0,
  accepted_rows     integer not null default 0,
  rejected_rows     integer not null default 0,
  matched_trades    integer not null default 0,
  unmatched_rows    integer not null default 0,
  error_summary     jsonb,
  received_at       timestamptz not null default now(),
  started_at        timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint ck_trd_batch_status check (status in
    ('RECEIVED','VALIDATING','VALIDATED','PROCESSING','COMPLETED',
     'VALIDATION_FAILED','PROCESSING_FAILED','RECONCILIATION_FAILED')),
  constraint ck_trd_batch_counts check (
    total_rows >= 0 and accepted_rows >= 0 and rejected_rows >= 0
    and accepted_rows + rejected_rows = total_rows)
);
create unique index uq_trd_batch_sha_user on trd.trade_import_batch (user_id, sha256);
create index ix_trd_batch_user on trd.trade_import_batch (user_id, received_at desc);

create table trd.raw_trade_row (
  id                bigint generated always as identity primary key,
  batch_id          uuid not null references trd.trade_import_batch(id) on delete cascade,
  row_number        integer not null,
  raw_row           jsonb not null,
  parse_status      text not null default 'PENDING',
  error_code        text,
  error_message     text,
  created_at        timestamptz not null default now(),
  constraint uq_trd_raw_row unique (batch_id, row_number),
  constraint ck_trd_raw_parse_status check (parse_status in ('PENDING','ACCEPTED','REJECTED'))
);
create index ix_trd_raw_batch on trd.raw_trade_row (batch_id, parse_status);

create table trd.normalized_trade_leg (
  id                uuid primary key default gen_random_uuid(),
  batch_id          uuid not null references trd.trade_import_batch(id) on delete cascade,
  raw_row_id        bigint references trd.raw_trade_row(id) on delete cascade,
  user_id           uuid not null references iam.app_user(id) on delete cascade,
  instrument_symbol text not null,
  instrument_id     uuid references ref.instrument(id) on delete set null,
  side              text not null,
  quantity          numeric(18,4) not null,
  price             numeric(18,4) not null,
  trade_timestamp   timestamptz not null,
  session_date      date,
  brokerage         numeric(18,4) not null default 0,
  taxes             numeric(18,4) not null default 0,
  other_charges     numeric(18,4) not null default 0,
  setup_code        text,
  notes             text,
  created_at        timestamptz not null default now(),
  constraint ck_trd_leg_side check (side in ('BUY','SELL'))
);
create index ix_trd_leg_batch on trd.normalized_trade_leg (batch_id);
create index ix_trd_leg_user_ts on trd.normalized_trade_leg (user_id, trade_timestamp);

create table trd.completed_trade (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references iam.app_user(id) on delete cascade,
  batch_id            uuid references trd.trade_import_batch(id) on delete set null,
  instrument_symbol   text not null,
  instrument_id       uuid references ref.instrument(id) on delete set null,
  entry_leg_id        uuid references trd.normalized_trade_leg(id) on delete set null,
  exit_leg_id         uuid references trd.normalized_trade_leg(id) on delete set null,
  side                text not null,
  quantity            numeric(18,4) not null,
  entry_price         numeric(18,4) not null,
  exit_price          numeric(18,4) not null,
  entry_timestamp     timestamptz not null,
  exit_timestamp      timestamptz not null,
  holding_minutes     integer,
  gross_pnl           numeric(18,4) not null,
  charges             numeric(18,4) not null default 0,
  net_pnl             numeric(18,4) not null,
  r_multiple          numeric(18,6),
  initial_risk        numeric(18,4),
  setup_code          text,
  is_partial_exit     boolean not null default false,
  calculation_version text not null default 'v1',
  created_at          timestamptz not null default now(),
  constraint ck_trd_trade_side check (side in ('LONG','SHORT'))
);
create index ix_trd_trade_user on trd.completed_trade (user_id, entry_timestamp);
create index ix_trd_trade_setup on trd.completed_trade (user_id, setup_code);

create table trd.setup (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references iam.app_user(id) on delete cascade,
  code        text not null,
  name        text not null,
  description text,
  created_at  timestamptz not null default now(),
  constraint uq_trd_setup_user_code unique (user_id, code)
);

create table trd.edge_audit (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references iam.app_user(id) on delete cascade,
  batch_id            uuid references trd.trade_import_batch(id) on delete set null,
  trade_count         integer not null,
  win_count           integer not null,
  loss_count          integer not null,
  win_rate            numeric(9,4),
  avg_win             numeric(18,4),
  avg_loss            numeric(18,4),
  expectancy          numeric(18,4),
  profit_factor       numeric(18,6),
  payoff_ratio        numeric(18,6),
  max_drawdown        numeric(18,4),
  avg_r               numeric(18,6),
  consecutive_losses  integer,
  recovery_factor     numeric(18,6),
  confidence_level    text not null default 'LOW',
  calculation_version text not null default 'v1',
  computed_at         timestamptz not null default now(),
  report_json         jsonb not null default '{}'
);
create index ix_trd_audit_user on trd.edge_audit (user_id, computed_at desc);